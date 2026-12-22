#!/usr/bin/env node
// The scale- and offset-stable regression metrics (Rust: agreement.rs) and
// RPD through the public API (web/patworks.js) on the built modules:
// pw.evaluate, pw.evaluateMetric, pw.rpd, pw.regressionStatistics,
// fitted.predictionDiagnostics' and CLS's predictionMetrics, pw.screenPLS,
// scoring "rpd" of cross-validation and the searches, pw.summarizeWorkflow.
//
// 1. PATworks' own cases, metrics_patworks.json sections "agreement" and
//    "rpd" (tools/extract_metrics_fixtures.py: MetricScaleStabilityTest,
//    NumericalSentinelTest, RPDTest, RPDStagesTest), with PATworks'
//    tolerances and error ids. RPDTest's and RPDStagesTest's workflow cases
//    use the same formulas for X and y (sin and cos of this platform).
// 2. metrics_reference.json section "exact" (tools/make_metrics_reference.py:
//    rational arithmetic on the stored doubles).
// 3. The API's own contract: units and offsets through screenPLS and
//    evaluate, options, errors.
//
//   node tools/check_metrics.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const revive = (key, value) => (value === "Infinity" ? Infinity : value === null && key !== "weights" ? NaN : value);
const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"), revive);
const patworks = fixture("metrics_patworks.json");
const reference = fixture("metrics_reference.json");

let failures = 0;
let checks = 0;
const check = (what, ok, detail = "") => {
  checks++;
  if (!ok) failures++;
  if (!ok || process.env.VERBOSE) console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}`);
/** MATLAB verifyEqual of two numbers: NaN equals NaN, within absTol or relTol. */
const equal = (a, e, absTol = 0, relTol = 0) => (Number.isNaN(e) ? Number.isNaN(a) : a === e || Math.abs(a - e) <= absTol || Math.abs(a - e) <= relTol * Math.abs(e));
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
const column = (rows, j) => rows.map((row) => row[j]);
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v) => Math.sqrt(v.reduce((t, x) => t + (x - mean(v)) ** 2, 0) / (v.length - 1));
const rmse = (y, p) => Math.sqrt(mean(y.map((v, i) => (p[i] - v) ** 2)));
/** A dataset of the columns `X` (rows of numbers) and `y`. */
const dataset = (X, y, extra = {}) =>
  new pw.Dataset({
    name: "check",
    axis: Float64Array.from(X[0], (_, j) => j + 1),
    axisName: "x",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(X.flat()),
    y: Float64Array.from(y),
    ids: y.map((_, i) => `r${i}`),
    roles: y.map(() => "calibration"),
    sourceRows: y.map((_, i) => i),
    ...extra,
  });
const index = (n, f) => Array.from({ length: n }, (_, k) => f(k + 1));

section("Scale and offset stability (MetricScaleStabilityTest, NumericalSentinelTest)");
const EVALUATED = ["mse", "rmse", "mae", "r2", "sep", "slope", "syx"];
for (const c of patworks.agreement) {
  const cols = c.truth[0].length;
  const weights = c.weights ?? undefined;
  const bad = [];
  const report = weights ? null : (await pw.regressionStatistics(c.truth, c.prediction)).summary;
  for (const [metric, k] of Object.entries(c.checks)) {
    const see = (route, a, j) => {
      if (!equal(a, k.expected[j], k.absTol, k.relTol)) bad.push(`${route} ${metric}[${j}] ${a} vs ${k.expected[j]}`);
    };
    const matrix = EVALUATED.includes(metric) && !c.reportOnly ? await pw.evaluateMetric(metric, c.truth, c.prediction, { weights, vectorAsSamples: false }) : null;
    for (let j = 0; j < cols; j++) {
      const truth = column(c.truth, j);
      if (matrix) see("evaluateMetric", matrix.perOutput[j], j);
      if (!c.reportOnly && metric !== "intercept") {
        const data = dataset(truth.map(() => [0]), truth);
        see("evaluate", (await pw.evaluate(data, { ids: data.ids, values: Float64Array.from(column(c.prediction, j)) }, weights ? { weights } : {}))[metric], j);
      }
      const constant = truth.every((v) => v === truth[0]);
      if (report && metric !== "mse" && (c.reportOnly || !(constant && metric === "r2"))) see("regressionStatistics", report[j][metric], j);
    }
  }
  check(c.name, !bad.length, bad.join("; "));
}

section("Rational arithmetic (metrics_reference.json, exact)");
{
  // As tests/metrics_reference.rs: 1e-13 of the largest term of each statistic.
  let worst = 0;
  for (const c of reference.exact) {
    const data = dataset(c.truth.map(() => [0]), c.truth);
    const s = await pw.evaluate(data, { ids: data.ids, values: Float64Array.from(c.prediction) }, c.weights ? { weights: c.weights } : {});
    const e = c.expected;
    const size = { r2: Math.max(1, Math.abs(e.r2)), bias: e.mae, syx: Math.max(e.syx, Math.min(e.sep, Math.abs(e.slope) * e.referenceSD)) };
    for (const key of Object.keys(e)) {
      if (key === "intercept") continue;
      if (e[key] === 0 || !Number.isFinite(e[key])) worst = Math.max(worst, equal(s[key], e[key]) ? 0 : Infinity);
      else worst = Math.max(worst, Math.max(0, Math.abs(s[key] - e[key]) - 5e-324) / (size[key] ?? Math.abs(e[key])));
    }
    const shares = s.rows.reduce((t, r) => t + r.squaredErrorShare, 0);
    check(`${c.name}: squared-error shares sum to 1`, Math.abs(shares - 1) < 1e-12, String(shares));
  }
  check(`evaluate = exact arithmetic (${reference.exact.length} cases, worst ${worst.toExponential(1)} <= 1e-13)`, worst <= 1e-13);
}

section("RPD (RPDTest, RPDStagesTest)");
for (const c of patworks.rpd) {
  const options = { weights: c.weights ?? undefined };
  const direct = await outcome(() => pw.evaluateMetric(c.metric, c.truth, c.prediction, options));
  const wrapped = await outcome(() => pw.rpd(c.truth, c.prediction, { ...options, denominator: c.metric === "rpdsep" ? "sep" : "rmse" }));
  if (c.error) {
    check(`${c.name}: ${c.error}`, [direct, wrapped].every((r) => r.error?.message.includes(c.error)), direct.error?.message ?? "no error");
    continue;
  }
  const bad = [];
  for (const [key, e] of Object.entries(c.expected)) {
    for (const [route, r] of [["evaluateMetric", direct], ["rpd", wrapped]]) {
      if (route === "rpd" && key === "label") continue; // rpd() asks for "rpd"
      const a = r.value?.[key];
      const ok = typeof e === "string" ? a === e : Array.isArray(e) ? e.every((v, j) => equal(a?.[j], v, c.absTol, c.relTol)) : equal(a, e, c.absTol, c.relTol);
      if (!ok) bad.push(`${route} ${key} ${a} vs ${e} ${r.error?.message ?? ""}`);
    }
  }
  check(c.name, !bad.length, bad.join("; "));
}
{
  // RPDTest.oneImplementationAcrossEntryPoints.
  const y = index(25, (i) => [5 + Math.sin(i / 4), 100 * Math.cos(i / 6)]);
  const p = y.map(([a, b], k) => [a + 0.1 * Math.cos(3 * (k + 1)), b + 2 * Math.sin(5 * (k + 1))]);
  const d = await pw.rpd(y, p);
  const s = (await pw.regressionStatistics(y, p)).summary;
  check("evaluateMetric and regressionStatistics share RPD and its SD", s.every((row, j) => equal(row.rpd, d.perOutput[j], 0, 4 * Number.EPSILON) && equal(row.referenceSD, d.referenceSD[j], 0, 4 * Number.EPSILON)));
  const row = await pw.rpd([[1, 2, 3]], [[2, 3, 4]]);
  const kept = await pw.rpd([[1, 2, 3]], [[2, 3, 4]], { vectorAsSamples: false });
  check("vectorAsSamples: one row is three samples, or one sample of three responses", row.value === 1 && row.sampleCount === 3 && kept.sampleCount === 1 && kept.perOutput.length === 3 && kept.perOutput.every(Number.isNaN) && kept.predictionError.every(Number.isNaN));
  const infinite = (await pw.regressionStatistics([1, 2, 3], [1, 2, 3], { cohorts: ["Infinity", "Infinity", "Infinity"] })).summary[0];
  check('an exact cohort named "Infinity": rpd is a number, the name stays text', infinite.rpd === Infinity && infinite.cohort === "Infinity" && infinite.referenceSD === 1);
  // Infinite numbers of every table are numbers; labels "Infinity" stay text.
  const named = { cohorts: Array(6).fill("Infinity"), conditions: Array(6).fill("Infinity"), responseNames: ["Infinity"] };
  const large = await pw.regressionStatistics([1, 1, 2, 2, 3, 3].map((v) => v * 1e160), [1.1, 1.2, 2.3, 1.8, 3.1, 2.7].map((v) => v * 1e160), { specimenIds: ["a", "a", "b", "b", "c", "c"], ...named });
  const [repeat] = large.repeatability; // sum of squares 0.21e320, 3 degrees of freedom
  check("repeatability in units of 1e160: withinSumSquares is the number Infinity, pooledSd finite", repeat.withinSumSquares === Infinity && equal(repeat.pooledSd, Math.sqrt(0.21 / 3) * 1e160, 0, 1e-14), JSON.stringify([typeof repeat.withinSumSquares, repeat.pooledSd]));
  const far = await pw.regressionStatistics([-1.5e308, 1e308, 1e308, 1e308], [1.5e308, 1e308, 1.5e308, 1.5e308], { specimenIds: ["Infinity", "b", "c", "c"], cohorts: Array(4).fill("Infinity"), responseNames: ["Infinity"] });
  const [first, , last] = far.specimenMeans;
  check("specimenMeans beyond the double range: residual and meanPrediction are the number Infinity", first.residual === Infinity && first.meanPrediction === 1.5e308 && last.meanPrediction === Infinity, JSON.stringify([typeof first.residual, typeof last.meanPrediction]));
  check('labels "Infinity" of both tables stay text', [repeat.cohort, repeat.condition, repeat.response, first.cohort, first.specimenId, first.response].every((v) => v === "Infinity"));
  const LABELS = ["cohort", "batch", "response", "metric", "specimenId", "condition"];
  const texts = [large, far].flatMap((r) => ["summary", "byBatch", "intervals", "specimenSummary", "specimenMeans", "repeatability"].flatMap((table) => (r[table] ?? []).flatMap((row) => Object.keys(row).filter((key) => !LABELS.includes(key) && typeof row[key] !== "number").map((key) => `${table}.${key}`))));
  check("no other column of any table is text", !texts.length, texts.join());
  const errors = [
    ["INVALID_OPTION", () => pw.rpd([1, 2], [1, 3], { denominator: "mae" })],
    ["INVALID_OPTION", () => pw.evaluateMetric("accuracy", [1, 2], [1, 3])],
    ["INVALID_OPTION", () => pw.evaluateMetric("rmse", [1, 2], [1, 3], { weight: [1, 1] })],
    ["INVALID_OPTION", () => pw.evaluateMetric("rmse", [1, 2], [1, 3], { weights: [1, -1] })],
    ["UNKNOWN_METRIC", () => pw.evaluateMetric("rpdx", [1, 2], [1, 3])],
    ["SHAPE_MISMATCH", () => pw.evaluateMetric("rmse", [1, 2, 3], [1, 3])],
  ];
  for (const [code, run] of errors) {
    const r = await outcome(run);
    check(`${run.toString().slice(6)}: ${code}`, r.error?.code === code, `${r.error?.code} ${r.error?.message}`);
  }
}

section("scoring \"rpd\" and summarizeWorkflow (RPDTest, RPDStagesTest)");
{
  // RPDTest.pooledScoreUsesAllPredictedRows, on this port's folds.
  const X = index(42, (i) => [Math.sin(i / 3), Math.cos(i / 4), Math.sin(i / 7)]);
  const data = dataset(X, X.map(([a, b, c], k) => 1 + a + 2 * b + 3 * c + 0.01 * Math.cos(k + 1)));
  const template = (components = 2) => pw.pipeline(pw.pls({ components }));
  const y = Array.from(data.y);
  const search = await pw.gridSearch(({ components }) => template(components), pw.parameterGrid({ components: [1, 2, 3] }), data, { method: "venetian", folds: 4, scoring: "rpd" });
  const bestCV = await pw.crossValidate(template(search.bestCandidate?.components ?? search.bestParameters?.components ?? 3), data, { method: "venetian", folds: 4 });
  const expected = sd(y) / rmse(y, Array.from(bestCV.predictions.values));
  check("gridSearch scoring rpd: maximized, = SD / RMSE of the held-out predictions", search.direction === "maximize" && equal(search.bestScore, expected, 0, 1e-12), `${search.direction} ${search.bestScore} vs ${expected}`);

  // RPDStagesTest.repeatedPartialCVUsesThePooledPairs.
  const Z = index(30, (k) => [Math.sin(k), Math.cos(k / 2), k / 30]);
  const z = Z.map(([a, b, c], i) => 10 + a + 2 * b - c + 0.1 * Math.sin((i + 1) / 2));
  const all = dataset(Z, z);
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a - 1 + k); // 1-based, inclusive
  const splits = [
    { trainIndices: range(5, 30), testIndices: range(1, 4) },
    { trainIndices: [0, 1, ...range(10, 30)], testIndices: range(3, 9) },
  ];
  const cv = await pw.crossValidate(template(), all, { splits, scoring: "RPDCV" });
  const fitted = await template().fit(all);
  const testRows = range(11, 15);
  const external = dataset(testRows.map((i) => Z[i]), testRows.map((i) => 0.1 * z[i]));
  const { summary, json } = await pw.summarizeWorkflow(fitted, all, { crossValidation: cv, test: external });
  const [a, b, c] = [summary.performance.calibration, summary.performance.crossValidation, summary.performance.externalTest];
  const pooled = [...range(1, 4), ...range(3, 9)].map((i) => z[i]);
  check("labels RPDC, RPDCV, RPDP; denominator rmse", [a.rpdLabel, b.rpdLabel, c.rpdLabel].join() === "RPDC,RPDCV,RPDP" && [a, b, c].every((s) => s.rpdDenominator === "rmse"));
  check("11 pooled pairs of repeated partial splits, their SD", b.numSamples === 11 && equal(b.referenceSD, sd(pooled), 0, 1e-12));
  check("RPDCV = the pooled score", equal(b.rpd, cv.pooledScore, 0, 1e-12) && equal(b.rpd, sd(pooled) / b.rmse, 0, 1e-12), `${b.rpd} vs ${cv.pooledScore}`);
  check("RPDC and RPDP use their own rows' SD", equal(a.rpd, sd(z) / a.rmse, 0, 1e-12) && equal(c.rpd, sd(Array.from(external.y)) / c.rmse, 0, 1e-12) && a.numSamples === 30 && c.numSamples === 5);
  check("the summary names PATworks 432f9a3; its JSON has the same RPD", summary.toolbox.includes("432f9a3") && JSON.parse(json).performance.crossValidation.rpd === b.rpd);
  const bare = (await pw.summarizeWorkflow(fitted, all)).summary.performance;
  check("without cross-validation or test no ratio is invented", bare.calibration.rpdLabel === "RPDC" && !Object.keys(bare.crossValidation).length && !Object.keys(bare.externalTest).length);
  fitted.dispose();

  // RPDStagesTest.exactOutOfFoldFitCannotBeRankedByRPD: exact 1-NN twins.
  const twins = [1, 2, 3, 4, 1, 2, 3, 4];
  const exact = dataset(twins.map((v) => [v]), twins.map((v) => 10 * v));
  const folds = [0, 0, 1, 1, 2, 2, 2, 2];
  const nn = () => pw.pipeline(pw.knnRegression({ neighbors: 1 }));
  const exactSplits = [0, 1, 2].map((f) => ({ trainIndices: folds.flatMap((v, i) => (v === f ? [] : [i])), testIndices: folds.flatMap((v, i) => (v === f ? [i] : [])) }));
  for (const aggregation of ["pooled", "mean-fold"]) {
    const r = await outcome(() => pw.crossValidate(nn(), exact, { splits: exactSplits, scoring: "rpd", aggregation }));
    check(`an infinite RPD is refused (${aggregation}): InvalidScore, "zero error"`, r.error?.details?.id === "patworks:modelSelection:InvalidScore" && r.error.message.includes("zero error"), r.error?.message ?? `score ${r.value?.score}`);
    const s = await outcome(() => pw.gridSearch(nn, [{}], exact, { foldIds: folds, scoring: "rpd", aggregation, errorAction: "error" }));
    check(`gridSearch refuses it too (${aggregation})`, s.error?.message.includes("zero error"), s.error?.message ?? `score ${s.value?.bestScore}`);
  }
  check('scoring "rmse" of the same is 0', (await pw.crossValidate(nn(), exact, { splits: exactSplits, scoring: "rmse" })).score === 0);
}

section("screenPLS (MetricScaleStabilityTest's screening cases, own data)");
{
  // MATLAB's data come from randn; these are sines. A power of two scales
  // the PLS predictions exactly, so every column must scale with it.
  const X = index(30, (i) => index(6, (j) => Math.sin(1.7 * i * j + j) + 0.3 * Math.cos(i * (j + 0.5))));
  const y = X.map((r, i) => r[0] - 2 * r[1] + 0.5 * r[2] + r[5] + 0.3 * Math.sin(11 * (i + 1)));
  const screen = (response, counts = [1, 3]) => pw.screenPLS({ stage: [null] }, counts, dataset(X, response), { method: "venetian", folds: 5, rmsecvTolerance: "1se", refit: false });
  const base = await screen(y);
  for (const k of [-565, 531]) {
    const s = 2 ** k;
    const r = await outcome(() => screen(y.map((v) => s * v)));
    const bad = [];
    base.models.forEach((m, i) => {
      const other = r.value?.models[i];
      for (const key of ["rmsec", "rmsecv", "biasCV", "sepCV", "syxCV"]) if (!equal(other?.[key], s * m[key], 1e-12 * s, 1e-12)) bad.push(`${key} ${other?.[key]} vs ${s * m[key]}`);
      for (const key of ["ratio", "r2Cal", "r2CV", "slopeCV"]) if (!equal(other?.[key], m[key], 1e-12)) bad.push(`${key} ${other?.[key]} vs ${m[key]}`);
    });
    if (!equal(r.value?.thresholds.rmsecvStandardError, s * base.thresholds.rmsecvStandardError, 0, 1e-12)) bad.push("standard error");
    if (r.value?.bestModelId !== base.bestModelId) bad.push("best model");
    check(`units 2^${k}: every column scales`, !bad.length, r.error?.message ?? bad.join("; "));
  }
  for (const s of [1, 1e-170, 1e160]) {
    const r = await outcome(() => screen(X.map(() => s * 98.6), [1]));
    const m = r.value?.models[0];
    check(`constant reference ${s} x 98.6: no R2, slope or Syx, finite RMSE`, m && [m.r2Cal, m.r2CV, m.slopeCV, m.syxCV].every(Number.isNaN) && [m.rmsec, m.rmsecv].every(Number.isFinite), r.error?.message ?? JSON.stringify(m));
  }
}

section("Beer, SNV + PLS4");
{
  // sd and rmse above are the definitions; the RMSEP is the README's.
  const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
  const test = beer.role("test");
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(beer.role("calibration"));
  const predicted = await fitted.predict(test);
  const s = await pw.evaluate(test, predicted);
  const [y, p] = [Array.from(test.y), Array.from(predicted.values)];
  check("RMSEP 0.7921665930", s.rmse.toFixed(10) === "0.7921665930");
  check("RPDP = SD / RMSEP, rpdsep = SD / SEP", equal(s.rpd, sd(y) / rmse(y, p), 0, 1e-14) && equal(s.rpdsep, sd(y) / sd(y.map((v, i) => p[i] - v)), 0, 1e-14) && equal(s.referenceSD, sd(y), 0, 1e-14), `${s.rpd} ${s.rpdsep}`);
  const d = await fitted.predictionDiagnostics(test);
  check("predictionDiagnostics metrics carry referenceSD and rpd", d.metrics.rpd === s.rpd && d.metrics.referenceSD === s.referenceSD, JSON.stringify(d.metrics));
  console.log(`    RPDP ${s.rpd.toFixed(4)} (SD ${s.referenceSD.toFixed(4)} % Plato), SD/SEP ${s.rpdsep.toFixed(4)}`);
  fitted.dispose();
}

console.log(`\n${checks - failures} of ${checks} checks passed${failures ? `, ${failures} FAILED` : ""}.`);
process.exit(failures ? 1 : 0);
