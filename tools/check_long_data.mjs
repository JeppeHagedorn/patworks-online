#!/usr/bin/env node
// Data with many rows: every way through the API that spread an array as long
// as the data into the arguments of a function (Math.max(...foldIds),
// order.push(...rows)) ended in "Maximum call stack size exceeded" from about
// 1.2e5 rows here, and from 65,536 in Safari.
//
// 1. The calls themselves with 150,000 rows of three variables, and one with
//    150,000 variables. Where the number is known without the call, it is
//    compared; the others have their own checks on data of ordinary size.
// 2. The source of web/: a call with a spread among its arguments (push,
//    Math.max, replaceChildren, append, concat, splice, String.fromCharCode
//    and any other), and f.apply(of, list), of anything not listed here as
//    short. A new one fails until it is a loop (greatest() and least() of
//    web/fit-core.js, setOptions() of web/curation.js) or is listed with its bound.
//    What strings, templates, comments and regular expressions hold is not
//    taken for code around it; the scripts that the page gives out, which are
//    strings and templates, are read as code of their own.
//
//   node tools/check_long_data.mjs
//
// Exits non-zero on any failure.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { componentLimit } from "../web/analysis.js";
import { mapLayout } from "../web/batch-card.js";
import { codeOf } from "./js_source.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
await pw.loadExtras();

let failures = 0;
let count = 0;
const check = (what, ok, detail = "") => {
  count++;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
/** The call ends in a result for which `right` holds. */
const runs = async (what, call, right) => {
  try {
    const got = await call();
    check(what, right(got), "a wrong result");
  } catch (error) {
    check(what, false, `${error.name}: ${error.message}`.slice(0, 200));
  }
};

// ------------------------------------------------------- many rows, then many variables

console.log("\nCalls with 150,000 rows");
const n = 150000;
const p = 3;
let state = 1;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const X = Float64Array.from({ length: n * p }, (_, i) => 1 + random() + (i % p) * 0.3);
const y = Float64Array.from({ length: n }, (_, i) => 2 * X[i * p] + X[i * p + 1] + 0.01 * random());
const all = Array.from({ length: n }, (_, i) => i);
const rows = (X, y, cols, more = {}) =>
  new pw.Dataset({
    name: "long", X, y, axis: Float64Array.from({ length: cols }, (_, k) => k + 1), axisName: "x", axisUnit: "", responseName: "y", responseUnit: "",
    ids: Array.from(y, (_, i) => `r${i}`), roles: Array(y.length).fill("calibration"), sourceRows: Array.from(y, (_, i) => i), ...more,
  });
const data = rows(X, y, p);
const labelled = rows(X, y, p, { classes: all.map((i) => (X[i * p] > 1.5 ? "high" : "low")), groups: all.map((i) => `g${i % 5}`) });
const pls = (components = 1) => pw.pipeline(pw.pls({ components }));
const two = { folds: 2 };
const good = (v) => Number.isFinite(v) && v >= 0 && v < 1;

/** The model fitted on the first thousand rows. */
const first = all.slice(0, 1000);
const early = await pls().fit(rows(X.slice(0, 1000 * p), y.slice(0, 1000), p));
const answer = await early.predict(data);
const predicted = answer.values ?? answer;
const cv = await pw.crossValidate(pls(), data, two);
await runs("crossValidate with one split: the RMSE of the rows held out", () => pw.crossValidate(pls(), data, { splits: [{ trainIndices: first, testIndices: all.slice(1000) }] }), (r) => {
  const rmse = Math.sqrt(all.slice(1000).reduce((sum, i) => sum + (predicted[i] - y[i]) ** 2, 0) / (n - 1000));
  return Math.abs((r.rmse ?? r.score) - rmse) <= 1e-12;
});
await runs("crossValidate: CLS", () => pw.crossValidate(pw.pipeline(pw.cls({ algorithm: "ls" })), data, two), (r) => r.numFolds === 2);
await runs("crossValidate: Huber PLS", () => pw.crossValidate(pw.pipeline(pw.huberPls({ components: 1 })), data, two), (r) => r.numFolds === 2);
await runs("crossValidate: LDA", () => pw.crossValidate(pw.pipeline(pw.discriminantAnalysis()), labelled, two), (r) => r.numFolds === 2);
const grid = (template, study, options) => pw.gridSearch(({ k }) => template(k), [{ k: 1 }], study, { ...two, ...options });
await runs("gridSearch: the RMSE of crossValidate", () => grid(pls, data), (r) => Math.abs(r.bestScore - cv.rmse) <= 1e-12);
await runs("gridSearch, the mean of the folds", () => grid(pls, data, { scoring: "mae", aggregation: "mean-fold" }), (r) => good(r.bestScore));
await runs("nestedValidate", () => pw.nestedValidate((train, inner) => pw.gridSearch(({ k }) => pls(k), [{ k: 1 }], train, inner), data, { folds: 2, numInnerFolds: 2 }), () => true);
await runs("plsPathSearch", () => pw.plsPathSearch([[]], [1], data, two), () => true);
await runs("plsdaPathSearch", () => pw.plsdaPathSearch([[]], [1], labelled, two), () => true);
await runs("permutationTest", () => pw.permutationTest(pls(), data, { numPermutations: 1, cv: two }), (r) => r.nullStatistics.length === 1);
await runs("screenPLS", () => pw.screenPLS({ a: [null] }, [1], data, two), () => true);
await runs("screenPLSDA", () => pw.screenPLSDA({ a: [null] }, [1], labelled, two), () => true);
const fitted = await pls().fit(data);
await runs("sampleDiagnostics with rows outside the training rows", () => early.sampleDiagnostics(data, { trainingRows: data.ids.slice(0, 1000) }), (r) => (r.rows?.length ?? r.ids?.length) === n);
await runs("challengeModel with a channel declared not required", async () => {
  const model = await pw.pipeline(pw.selectFeatures({ features: [1, 2] }), pw.pls({ components: 1 })).fit(data);
  return pw.challengeModel(model, data, "offset", [0, 1], { limit: 10, requiredChannels: [1, 2] });
}, () => true);
await runs("stack: every row keeps its own record", () => {
  const source = (name) => ({ spectra: all.map((i) => ({ file: `${name}${i}` })) });
  const part = (name, more) => rows(X, y, p, { ids: all.map((i) => `${name}${i}`), ...more });
  return pw.datasets.stack([part("a", { source: source("a") }), part("b", {})]);
}, (d) => d.rows === 2 * n && d.source.spectra[d.sourceRows[n - 1]].file === `a${n - 1}` && d.source.spectra[d.sourceRows[2 * n - 1]] === null);

// A group for each row: what takes the rows of each group from all of them would take minutes.
await runs("plots.spectra: a group for each of 150,000 spectra", () => pw.plots.spectra(rows(X, y, p), { colorBy: "id" }), ({ info, legend }) => info.numDrawn === 200 && legend.some(({ label }) => label === `Other (${n - 7} groups)`));
await runs("... and the mean of each", () => pw.plots.spectra(rows(X, y, p), { colorBy: "id", summary: "mean" }), ({ info, tables }) => info.numDrawn === 200 && tables[0].columns[0].values.length === n);

const latent = { transformLatent: () => ({ scores: X }), scores: X, numComponentsFitted: p, trainIds: all.map((i) => `r${i}`) };
await runs("plots.scores: 150,000 samples, a group for each", () => pw.plots.scores(latent, rows(X, y, p), { colorBy: "id", components: [1, 2] }), ({ panels, tables }) => panels[0].marks.at(-1).x.length === 20000 && tables[0].columns[1].values.length === n);
await runs("... with ellipses around two halves", () => pw.plots.scores(latent, { colorBy: all.map((i) => `half ${i % 2}`), ellipse: "group" }), ({ info }) => info.ellipses.length === 2 && info.ellipses[0].n === n / 2);
await runs("plots.predicted: 150,000 samples of two sets", () => pw.plots.predicted(early, rows(X, y, p, { roles: all.map((i) => (i % 2 ? "test" : "calibration")) })), ({ info, tables }) => info.metrics.length === 2 && info.metrics[1].n === n / 2 && tables[0].columns[3].values.length === n);

const quarters = [0, 1, 2, 3].map((k) => ({ trainIndices: all.filter((i) => i % 4 !== k), testIndices: all.filter((i) => i % 4 === k) }));
await runs("plots.splits and cvSchemes: 150,000 samples, a group for each two", async () => [await pw.plots.splits(quarters, n, { groupBy: all.map((i) => i >> 1) }), await pw.plots.cvSchemes(n, { quarters }, { groupBy: all.map((i) => i >> 1) })], ([a, b]) => a.info.sharedGroups.join() === [1, 1, 1, 1].map(() => n / 4).join() && b.info.sharedGroups[0] === n / 2 && b.tables[0].matrix.values.length === n);
await runs("... a fold for each of them is refused, before the memory is full", () => pw.plots.splits(all).then(() => "drawn", (error) => error.code), (code) => code === "BUDGET_EXCEEDED");
const many = all.map((k) => ({ modelId: k, recipe: "r", stage: `s${k % 5}`, numComponents: (k % 9) + 1, numVariables: 3, rmsec: 1, rmsecv: 1 + random(), ratio: 1 + random(), isPareto: k % 1000 === 0, inSweetSpot: false, status: "passed" }));
const large = { models: many, stageNames: ["stage"], stageLabels: { stage: ["s0", "s1", "s2", "s3", "s4"] }, bestModelId: 7, thresholds: { maxRatio: 1.25, rmsecvLimit: 1.05 } };
await runs("plots.screening and searchPath: 150,000 models", async () => [await pw.plots.screening(large), await pw.plots.searchPath(large)], ([a, b]) => a.info.numModels === n && a.panels[0].marks.at(-2).x.length === 20000 && b.info.numModels === n);

await runs("plots.embedding: 150,000 samples in two groups", () => pw.plots.embedding({ X, rows: n, cols: p }, { colorBy: all.map((i) => `half ${i % 2}`) }), ({ panels, tables }) => panels[0].marks[0].x.length === 20000 && tables[0].columns[1].values.length === n);
await runs("plots.effects: 150,000 samples, with a line and a value each", () => pw.plots.effects({ grid: [0, 1], partialDependence: [1, 2], ice: { X: Float64Array.from({ length: 2 * n }, random), rows: n, cols: 2 }, feature: 0, referenceCount: n }, rows(X, y, p)), ({ info, tables }) => info.numICE === 200 && tables[1].columns[0].values.length === n);
const pixels = { scores: { X: y, rows: n, cols: 1 }, classifications: all.map((i) => [i % 100 ? "clutter" : "detected"]), targetNames: ["one"], qResiduals: y, qLimit: 1, imageSize: null };
await runs("plots.targetDetection: 150,000 spectra, and as an image", async () => [await pw.plots.targetDetection(pixels), await pw.plots.targetDetection({ ...pixels, imageSize: [500, n / 500] })], ([a, b]) => a.info.counts.detected === n / 100 && a.panels[0].marks.at(-1).x.length === n / 100 && b.panels[1].marks[0].codes.length === n);
const level = { condition: "all", bias: 0, futureLower: NaN, futureUpper: NaN, projectedLower: NaN, projectedUpper: NaN };
await runs("plots.methodPerformance: 150,000 results at a level each", () => pw.plots.methodPerformance({ agreement: [level], levels: all.map((i) => ({ ...level, reference: i })), precision: [], reports: all.map((i) => ({ condition: "all", role: "validation", reportId: i, reference: i, error: 1 })), options: { scansPerResult: 1, coverage: 0.95, confidence: 0.95 }, conclusion: "" }), ({ tables }) => tables[2].columns[1].values.length === n);
{
  const many = rows(X, y, p);
  const statistics = await pw.regressionStatistics(y, y.map((v, i) => v + Math.sin(i)), { cohorts: all.map((i) => (i % 2 ? "a" : "b")), batches: all.map((i) => `batch ${i}`) });
  await runs("plots.residuals: 150,000 samples, a group for each", () => pw.plots.residuals(early, many, { colorBy: "id", limits: true, addConfidenceBand: true }), ({ info, tables }) => info.n === n && tables[0].columns[0].values.length === n);
  await runs("... and of statistics with a batch for each", () => pw.plots.residuals(statistics), ({ panels, info }) => panels.length === 2 && info.batchNames.length === n);
  await runs("plots.blandAltman: 150,000 samples", () => pw.plots.blandAltman(early, many), ({ info }) => info.n === n);
  await runs("plots.qq: 150,000 samples with the band", () => pw.plots.qq(early, many, { addConfidenceBand: true }), ({ info, tables }) => info.n === n && tables[0].columns.length === 6);
  await runs("plots.residualDistribution: 150,000 samples", () => pw.plots.residualDistribution(early, many), ({ info }) => info.n === n);
  await runs("plots.intervals: 150,000 samples", () => pw.plots.intervals(early, many, { lower: y.map((v) => v - 1), upper: y.map((v) => v + 1) }), ({ info }) => info.n === n && info.coverage === 1);
  await runs("plots.intervals: what propagateSpectralUncertainty() gives of 150,000 samples, a row each", () => { const each = (by) => Array.from(y, (v) => Float64Array.of(v + by)); return pw.plots.intervals({ ids: many.ids, nominalPrediction: each(0), intervalLower: each(-1), intervalUpper: each(1), confidence: 0.95, responseNames: [many.responseName] }, many); }, ({ info }) => info.n === n && info.coverage === 1);
  await runs("plots.innerRelation: 150,000 samples", () => pw.plots.innerRelation(early, many, { colorBy: "id" }), ({ info }) => info.numSamples === n);
  const own = all.map((i) => (i < 1000 ? "calibration" : "test"));
  const study = rows(X, y, p, { roles: own });
  await runs("plots.outlierMap: 150,000 samples, a group for each", () => pw.plots.outlierMap(early, many, { colorBy: "id" }), ({ panels, tables }) => panels[0].marks.at(-1).x.length === 20000 && tables[0].columns[1].values.length === n);
  await runs("... of a PCA of all", async () => pw.plots.outlierMap(await pw.pca({ numComponents: 2 }).fit(many), many), ({ tables }) => tables[0].columns[1].values.length === n);
  await runs("plots.distances: 150,000 samples", () => pw.plots.distances(early, many, { statistic: "q", colorBy: "id" }), ({ panels, tables }) => panels[0].marks[0].to.length === 20000 && tables[0].columns[2].values.length === n);
  await runs("... Cook's distance of so many", async () => pw.plots.distances(await pls().fit(many), many, { statistic: "cooks" }), ({ tables }) => tables[0].columns[2].values.length === n);
  await runs("plots.latentDiagnostics: 150,000 samples", () => pw.plots.latentDiagnostics(early, many), ({ tables }) => tables[0].columns[3].values.length === n);
  await runs("plots.regressionInfluence: 150,000 samples", async () => pw.plots.regressionInfluence(await pls().fit(many), many), ({ tables }) => tables[0].columns[2].values.length === n);
  await runs("plots.outlierTriage: 150,000 samples", () => pw.plots.outlierTriage(early, study), ({ tables }) => tables[0].columns[2].values.length === n);
  await runs("plots.influence: 150,000 samples", () => pw.plots.influence(early, many, { samples: [n] }), ({ tables, info }) => tables[0].columns[2].values.length === n && info.samples[0].row === n);
  await runs("plots.mccvOutliers: 150,000 samples", () => pw.plots.mccvOutliers({ rows: all.map((i) => ({ id: `r${i}`, category: i % 9 ? "inlier" : "joint-outlier", testCount: 3, meanAbsError: 1 + (i % 7), meanSignedError: 0, errorSD: 1 + (i % 5), sampleRMSE: 1 })), meanCutoff: 6, sdCutoff: 4, numResamples: 20, sampleFraction: 0.8, pooledRMSE: 1, failedSplits: 0 }), ({ info }) => info.numShown === n);
  const pairs = all.map((i) => ({ id: `r${i}`, split: i + 1, response: "y", observed: y[i], predictionA: y[i] + 1, predictionB: y[i] + Math.sin(i), weight: 1, included: true }));
  const compared = { modelNames: ["a", "b"], appearances: pairs, summary: [{ response: "y", pairs: n, rmseA: 1, rmseB: 0.7, deltaRMSE: -0.3 }] };
  await runs("plots.comparison: 150,000 samples", () => pw.plots.comparison(compared), ({ tables }) => tables[0].columns[3].values.length === n);
  await runs("... each a split of its own", () => pw.plots.comparison(compared, { view: "groups" }), ({ tables }) => tables[0].columns[4].values.length === n);
  await runs("plots.permutation: 150,000 shuffles", () => pw.plots.permutation({ observedStatistic: -1, nullStatistics: y, direction: "minimize" }), ({ info }) => info.numPermutations === n);
  const kinds = rows(X, y, p, { classes: all.map((i) => ["a", "b", "c"][i % 3]) });
  await runs("plots.classScores: 150,000 samples", async () => pw.plots.classScores(await pw.pipeline(pw.plsda({ components: 1 })).fit(kinds), kinds), ({ tables }) => tables[0].columns[2].values.length === n);
  await runs("... of SIMCA, and plots.confusion", async () => { const simca = await pw.pipeline(pw.simca({ components: 1 })).fit(kinds); return [await pw.plots.classScores(simca, kinds), await pw.plots.confusion(simca, kinds)]; }, ([a, b]) => a.tables[0].columns[2].values.length === n && b.info.numSamples === n);
  await runs("plots.detectionPerformance: 150,000 rows", async () => pw.plots.detectionPerformance(await pw.detectionPerformance(all.map((i) => i % 2 === 0), y)), ({ tables }) => tables[2].columns[0].values.length === n);
  for (const chart of ["ewma", "shewhart"]) await runs(`plots.trajectory: 150,000 samples, ${chart}`, () => pw.plots.trajectory(y, { chart }), ({ tables }) => tables[0].columns.at(-1).values.length === n);
  await runs("... in 50,000 batches", () => pw.plots.trajectory(y, study.withSamples([{ name: "Batch", values: all.map((i) => `b${i % 50000}`) }]), { groupBy: "Batch", chart: "cusum" }), ({ info }) => info.groups.length === 50000);
  await runs("plots.residualControlChart: 150,000 checks", () => pw.plots.residualControlChart(pw.residualControlChart().fit(y.slice(0, 50)).update(y)), ({ tables }) => tables[0].columns[2].values.length === n);
  await runs("plots.transfer: 150,000 samples", async () => [await pw.plots.transfer(study, many), await pw.plots.transfer(study, many, many, { view: "spectra" })], ([a, b]) => a.info.numPairs === n && b.tables[0].columns[1].values.length === 3 * n);
  const many2 = all.map((i) => ({ a: i % 7, b: i % 5 }));
  const factors = pw.doe.factorSchema(["a", "b"], { bounds: [[0, 6], [0, 4]] });
  await runs("plots.designSpace: 150,000 runs", async () => pw.plots.designSpace(many2, await pw.doe.fitResponseSurface(factors, many2, Array.from(y))), ({ tables, info }) => info.numPoints === 35 && tables[0].columns[0].values.length === n);
  await runs("plots.landscape: 400 x 375 values, every other one marked", () => pw.plots.landscape({ X: y, rows: 400, cols: 375 }, { contours: 3, mask: Uint8Array.from(all, (i) => i % 2) }), ({ info }) => info.numMasked === n / 2);
  await runs("plots.challenge: 150,000 sizes", () => pw.plots.challenge({ summary: all.map((i) => ({ severity: i - 75000, status: i % 2 ? "fail" : "pass", detection: ["detected", "silent"][(i >> 1) % 2], criterionValue: i, criterionMean: i, numAbstained: i % 3, numRepeats: 1, failureRate: 0, alarmRate: 0, t2AlarmRate: 0, qAlarmRate: 0, coverage: 1 })), design: { study: "challengeModel", criterion: "MaxRMSEP", limit: 1, disturbance: "gain", confidence: 0.95, numSamples: 1 }, passingRange: [0, 1], diagnosticsAvailable: true }), ({ info }) => info.numFailed === n / 2);
}

console.log("\nCalls with 150,000 variables");
const wide = rows(Float64Array.from({ length: 4 * n }, random), Float64Array.of(1, 2, 3, 4), n);
await runs("summarizeWorkflow: the span of the axis", async () => pw.summarizeWorkflow(await pls().fit(wide), wide), (r) => JSON.stringify(r).includes(`[1,${n}]`));

await runs("plots.spectra: four spectra over 150,000 variables", () => pw.plots.spectra(wide, { colorBy: "response" }), ({ info, panels }) => info.numDrawn === 4 && panels[0].x.domain.join() === `1,${n}`);
const shape = Float64Array.from({ length: 2 * n }, random);
const long = { transformLatent: async (d) => ({ scores: Float64Array.from({ length: 2 * d.rows }, (_, k) => (k % 3) - 1) }), scores: Float64Array.of(1, 2, -1, 0, 3, -1, -3, -1), numComponentsFitted: 2, trainIds: ["a", "b", "c", "d"], loadings: shape, axis: wide.axis, explainedVarianceRatio: [0.6, 0.3] };
await runs("plots.loadings and the map: 150,000 variables", async () => [await pw.plots.loadings(long, wide), await pw.plots.loadingsHeatmap(long)], ([a, b]) => a.panels[0].marks.at(-1).y.length === 2 * n && b.tables[0].matrix.values.length === 2 * n);
await runs("... every second of them", async () => pw.plots.loadings({ ...long, loadings: shape.slice(0, n), outputAxis: wide.axis.filter((_, j) => j % 2 === 0), keptColumns: all.filter((j) => j % 2 === 0) }, wide), ({ panels }) => panels[0].marks.at(-1).x.length === n - 1);
await runs("plots.correlation, correlationLoadings and biplot", async () => [await pw.plots.correlation(wide), await pw.plots.correlationLoadings(long, wide), await pw.plots.biplot(long, wide, { maxVariables: "all" })], ([a, b, c]) => a.tables[0].columns[1].values.length === n && b.info.numOuter > 0 && c.info.selected.length === n);

const line = { ...long, coef: shape.slice(0, n), intercept: 1, steps: [{ op: "pls1" }], modelType: "pls1", components: 1, vip: async () => ({ scores: shape.slice(n) }) };
await runs("plots.coefficients and importance", async () => [await pw.plots.coefficients(line, wide), await pw.plots.importance(line, wide)], ([a, b]) => a.panels[0].marks.at(-1).y.length === n && b.tables[0].columns[1].values.length === n);
await runs("plots.contributions", async () => pw.plots.contributions(await pw.pca({ numComponents: 1 }).fit(wide), wide, { row: 2 }), ({ info, tables }) => info.top5.length === 5 && tables[0].columns[1].values.length === n);
await runs("plots.stability and regions, every other variable chosen", async () => [await pw.plots.stability(Float64Array.from(all, (j) => j % 2), wide, { threshold: 0.5 }), await pw.plots.regions(all.map((j) => j % 2 === 0), wide)], ([a, b]) => a.info.numStable === n / 2 && b.info.regions.length === n / 2);
const estimate = (shift) => ({ rows: n, cols: 1, values: shape.slice(0, n).map((v) => v + shift) });
await runs("plots.preprocessing and pipeline: a step that learns", async () => { const model = await pw.pipeline(pw.meanCenter(), pw.pls({ components: 1 })).fit(wide); return [await pw.plots.preprocessing(model, wide), await pw.plots.pipeline(model, wide)]; }, ([a, b]) => a.tables[1].matrix.values.length === 4 * n && b.tables[0].columns[3].values.at(-1) === n);
await runs("plots.bootstrap: every other variable of 150,000 clear of zero or not", () => pw.plots.bootstrap({ type: "PLS", numComponents: 1, confidence: 0.95, method: "percentile", keptColumns: all, featureAxis: wide.axis, vip: { original: estimate(1), lower: estimate(0.5), upper: estimate(1.5) } }, wide, { bands: "pointwise" }), ({ info, tables }) => info.numSignificant[0] > 0 && tables[0].columns[1].values.length === n);
await runs("plots.shapley: the importance of 150,000 variables, one by one and in two groups", async () => { const ofAll = { meanImportance: shape.slice(0, n), standardDeviation: shape.slice(n), groups: all.map((j) => [j]), groupNames: all.map((j) => `group_${j + 1}`), metric: "rmse", baselineScore: 1, axis: wide.axis }; return [await pw.plots.shapley(ofAll, wide), await pw.plots.shapley(ofAll, { layout: "bars" }), await pw.plots.shapley({ ...ofAll, groups: [0, 1].map((k) => all.filter((j) => j % 2 === k)), groupNames: ["even", "odd"], meanImportance: [1, 2], standardDeviation: [0, 0] })]; }, ([a, b, c]) => a.panels[0].marks[1].y.length === n && b.panels[0].marks[1].to.length === 40 && c.panels[0].marks[0].to.length === n);
await runs("plots.multiwayLoadings: a mode of 150,000 entries", () => pw.plots.multiwayLoadings({ model: "PARAFAC", numComponents: 2, sampleMode: 1, modeSizes: [2, n, 2], factors: [null, { X: shape, rows: n, cols: 2, labels: null }, null] }), ({ tables }) => tables[0].matrix.values.length === 2 * n);

console.log("\nThe page");
await runs("the component limit of 150,000 folds of a row each", () => componentLimit(all, p), (limit) => limit === p);
await runs("the map of 150,000 batches", () => mapLayout(all.map((i) => ({ set: i % 2 ? "test" : "cal", rows: 1, excluded: 0, parts: [[i % 5, 1]] })), 600), (map) => map.columns.length + map.tests.length === n);

// ------------------------------------------------------------------------- the source

console.log("\nThe source of web/");
/** Spreads that stay short whatever the data: by file, what is spread, and what bounds it. */
const SHORT = {
  "analysis.js": { "asScored(t, labels)": "the true labels and the assigned ones: two lists", labels: "the same two lists" },
  "app.js": {
    "keys.flatMap((key) => [readRecord(key)?.curation, key === info().key ? state.curationLog : curationRecords.get(key)?.log])": "two logs per split of a file",
    "choices.map(([value, text]) => new Option(text, value))": "the ways to give batches", "rules.map(([value, text]) => new Option(text, value))": "the rules for a number of components",
    "options.map(([value, text]) => new Option(text, value))": "the ways to give classes",
    "Array.from({ length: state.recipe?.model.components ?? MAX_COMPONENTS }, (_, k) => new Option(String(k + 1), String(k + 1)))": "numbers of components",
    'recipe.words.map((text) => line("li", { textContent: text }))': "the steps of a recipe", '(recipe.stored ? [line("p", { className: "hint", textContent: recipe.stored })] : [])': "one line", '(ofGaps ? [line("p", { className: "hint", textContent: ofGaps })] : [])': "one line",
    "withBatches(header, rows)": "a header and its rows: two lists", args: "the arguments a chart gives",
    '(marks.length ? [" ", short] : [])': "two parts", "(late || again ? [warning()] : [])": "one part",
    "engine.waiting.keys()": "the calls sent to the worker and not answered",
    "(given?.spelling ?? [])": "warnings about names",
    "pw.groupSpellingWarnings({ groupName: name }, all.sizes.map(([label]) => label))": "warnings about names",
    "(unit ? [`rmse_every_batch_equal${tag}`, `rmse_mean_of_batches${tag}`] : [])": "two column names",
    "extent(outcomes.map((set) => residuals[set].y)).map(Math.abs)": "a range: two ends",
    "files.map((file) => file.name)": "at most two files",
  },
  "batch-card.js": { "apply: given": "a method of the page, not Function.apply", children: "the parts of the card, as written there", marks: "the marks of a pattern" },
  "columns-card.js": { children: "the parts of the list, as written there", "column.uses.map((use) => new Option(USES[use], use))": "at most six uses of a column" },
  "samples-card.js": {
    children: "the parts of an element: at most 50 lines, or a cell for each of at most 60 columns", parts: "at most eight values, and what the grey is", keys: "at most three",
    options: "at most 60 columns", // (the list of the columns takes no more)
  },
  "classify.js": { items: "a key per class", "withBatches(header, rows)": "a header and its rows: two lists" },
  "contract.js": { "steps.map((s) => order.indexOf(s[key]))": "the steps of a pipeline", of: "the arguments of a rule" },
  "curation.js": {
    summary: "the parts of a sentence",
    'logList(state.curationLog, (entry) => curationLogText(entry, shortTime), "curation")': "a list of one page, and its buttons",
  },
  "library.js": {
    "one.parts.map(([weight, its]) => weight * match(its, word, loose))": "the names, the search words and the sentence of an entry: three",
    'children.filter((child) => child !== null && child !== "")': "the parts of an element, as written there",
    "choices.values()": "the stages, and All",
    'more.flatMap(({ n, s, r }) => [make("dt", {}, n), make("dd", {}, `${statusText(s)}${r ? `: ${inWords(r)}` : ""}${/[.]$/.test(r ?? "") ? "" : "."}`)])': "what else PATworks has: two parts each, of 174",
    listed: "the methods of the engine, 211 entries", parts: "the parts of an entry, as written there",
    "placeButton(byName.get(name))": "a word and a button",
    'options.map(optionText).flatMap(([option, facts, text]) => [make("dt", {}, make("code", {}, option), facts ? ` ${facts}` : ""), make("dd", {}, text)])': "the options of a method",
    "more.see.map((other) => button(byName.get(other).t, () => showEntry(other)))": "the methods an entry names to compare with",
  },
  "log-entries.js": { a: "a range: two ends", b: "a range: two ends", r: "a range: two ends", "entry.range": "a range: two ends" },
  "log-views.js": {
    parts: "the parts of a sentence, and the lines of one page of a log", "parts.splice(0)": "the parts of a sentence",
    'logList(state.exposures, blindLogText, "blind")': "the lines of one page of a log",
  },
  "model-checks-worker.js": { counts: "numbers of components", "job.components": "numbers of components" },
  "model-checks.js": {
    counts: "the bars of a histogram, at most 40",
    "best.map((b) => (Number.isFinite(b.value) ? b.value : 0))": "the intervals of a chart",
    curve: "a value per number of components", rmsecv: "a value per number of components",
    "Array.from(ipls.rmsecv[k]).filter(Number.isFinite)": "a value per number of components",
    values: "two ends per interval chosen", "w.span": "a range: two ends",
    "all.flatMap((row) => row.result.rmsecv)": "a value per candidate and number of components",
    "all.map((row) => row.choice.rmsecv)": "a value per candidate",
    '${model.cvCode}${excluded.length ? ", excludedFeatures" : ""}': "options, in an object of a script",
  },
  "monitor.js": {
    'parts.filter((p) => p !== null && p !== undefined && p !== "").map((p) => (typeof p === "string" ? document.createTextNode(p) : p))': "the parts of a sentence",
    'items.map((parts) => { const li = document.createElement("li"); say(li, parts); return li; })': "a sentence per limit or note",
    "tokens.filter(isPreprocessToken).map((token) => { const option = new Option(capital(describePreprocess(token)), token); option.selected = token === chosen; return option; })": "the choices of preprocessing",
    '(ordered ? [node("td", r.orderKind === "column" && r.sequence.orderColumn.kind === "number" ? sig(Number(r.orderText[i]), 6) : r.orderText[i])] : [])': "one cell",
    '(r.withReferences ? [node("td", sig(r.references[i], 4)), node("td", sig(r.residuals[i], 3))] : [])': "two cells",
    '(r.gaps ? [node("td", rowGaps(r, i))] : [])': "one cell",
    "Array.from({ length: 10 }, (_, k) => new Option(String(k + 1), String(k + 1), k === 3, k === 3))": "ten options",
    '(filled.count && filled.by === "line" ? [`const fill = async (d) => (await pw.fittedImputer({ strategy: "interpolate" }).fit(d)).transform(d);`, `const study = await fill(opened${within});`] : [`const study = opened${within};`])': "one or two lines of code",
    "seq.lines": "lines of code",
    "(withRefs ? [ `const known = [...seq.ids.keys()].filter((i) => Number.isFinite(seq.y[i]));`, `if (known.length >= 2) {`, ` const [s] = (await pw.regressionStatistics(known.map((i) => seq.y[i]), known.map((i) => predicted[i]))).summary;`, ` print(\\`RMSEP \\${s.rmse.toFixed(4)}, bias \\${s.bias.toFixed(4)}, SEP \\${s.sep.toFixed(4)}, R² \\${s.r2.toFixed(4)}, RPDP (SD/RMSE) \\${s.rpd.toFixed(4)}\\`);`, `}`, ] : [])": "lines of code",
  },
  "opus.js": { "apply: bytes.subarray(k, Math.min(end, k + 8192))": "at most 8192 bytes" },
  "prep-card.js": { "values.map((value) => new Option(label(value), String(value)))": "the choices of a control" },
  "recipe-card.js": {
    'Object.values(SAYS).filter((said) => said !== words).map((said) => { const room = line("i"); room.dataset.room = said; return room; })': "the sentences of the card",
    'next.notes.map((note) => line("li", { textContent: placedText(note) }))': "sentences about a recipe",
    "design.notes": "sentences about a recipe", "design.unused": "sentences about a recipe",
    "r.notes.filter((note) => !/^(It names no window|It records no folds|Its author had seen)/.test(note))": "sentences about a recipe",
  },
  "recipe-fit.js": { "p.classes.map((_, j) => (j === k ? -Infinity : at(p.probabilities, j)))": "a value per class" },
  "recipe-views.js": { nodes: "what a line held, as written in the page" },
  "records.js": { curations: "the stored logs of a study" },
  "report-models.js": {
    "stepsOf(member, within(group, `member ${k + 1}`))": "the steps of one member of an ensemble",
    "stepsOf(innerOf(fitted), group)": "the steps of a model",
    "stable([cal, test ?? null, options])": "three arguments",
    own: "three arguments",
  },
  "responses.js": {
    'emStages(this, model).flatMap((stage) => stage.warning(""))': "a warning per step",
    "[truth, predicted].map((list) => Float64Array.from(list, (row) => row[j]))": "references and predictions: two lists", "pair.map((matrix) => column(matrix, q, j))": "references and predictions: two lists",
    '(counts ? ["it and bestComponents", "rmsePerResponse and bestComponentsPerResponse have each by itself"] : ["it", "rmsePerResponse has each by itself"])': "two texts",
    found: "the numbers, codes and text of a result: three", "found.map((list) => list[j])": "the numbers, codes and text of a result: three",
    given: "the arguments of a call", "apply: given": "the arguments of a call", partition: "the arguments of a call", list: "a value per number of components",
  },
  "script-worker.js": { "NAMES.map((name) => cell[name])": "the names a script can use" },
  "split-card.js": { children: "the parts of the card, as written there", "apply: { blind, reason, confirmSeen, file, said }": "a method of the page, not Function.apply" },
  "validation-studies.js": { engineArgs: "the arguments of a call", reads: "the arguments of a call" },
  "families.js": { "(handle.rowWarnings ?? [])": "a warning per step", "saidOf(handle, dataset)": "at most a warning per step" },
  "impute.js": { where: "a place and a fold" },
  "patworks.js": {
    copies: "the arguments of a call", held: "the arguments of a call",
    given: "the arguments of a call", args: "the arguments of a call", rest: "the arguments of a call", "apply: args": "the arguments of a call", "apply: copies": "the arguments of a call",
    "apply: args.map((value) => stable(value))": "the arguments of a call", refit: "the arguments of a call", reads: "the arguments of a call",
    "apply: bytes.subarray(i, i + 8192)": "at most 8192 bytes", "apply: dataset.rows": "a method of the engine, not Function.apply",
    'emStages(this, model).flatMap((stage) => stage.warning(""))': "a warning per step", told: "a warning per step", where: "a place and a fold",
    "em.warnings.map((text) => `Weight of member ${k + 1}: ${text}`)": "a warning per step and fold",
    "warnings.map((text) => `The reference rows: ${text}`)": "the warnings of one prediction",
    "unstable(this.maxStableComponents, components)": "one warning at most",
    "warning(`cross-validation fold ${k + 1} of ${numFolds}`)": "a warning per step",
    "texts.map((text) => `Cross-validation fold ${k + 1} of ${numFolds}: ${text}`)": "the warnings of one prediction",
    "interpolation(dataset.y, out.rmsec[0])": "one warning at most",
    "groupSpellingWarnings(dataset, names)": "warnings about names",
    window: "a range: two ends", pair: "a range: two ends",
    "GROUP_CENTER_CHOICES.mode": "the values of an option", "GROUP_CENTER_CHOICES.unseenGroup": "the values of an option",
    "this.appliedRegularization": "a number per class",
    links: "the files of a report", w: "a weight per member of an ensemble", cvErrors: "an error per member of an ensemble",
  },
  "studies.js": {
    "fitWarnings(model, `outer fold ${k + 1} of ${plan.numFolds}`)": "a warning per step",
    '(plan.splits ? severalPart.now.unlearned(dataset, plan.splits) : [])': "one text",
    "said.warnings": "one text",
    '(apart?.mixedUnits(dataset, o, "The score is the mean RMSE", "it", "pw.evaluate(data, nested.predictions) has each by itself") ?? [])': "one text",
    given: "the arguments of a call", nuisance: "the arguments of a call", rule: "the arguments of a call",
    "step.steps": "the steps of a chain",
    "(predictions.warnings ?? []).map((text) => `Outer fold ${k + 1} of ${plan.numFolds}: ${text}`)": "the warnings of one prediction",
  },
  "refits.js": {
    "em.warnings": "a warning per step and fold", "groupSpellingWarnings(dataset, plan.names)": "warnings about names",
    components: "numbers of components", given: "the arguments of a call", reads: "the arguments of a call",
    'emWarnings(bestEstimator, "the refit on all rows")': "a warning per step", 'fitWarnings(bestEstimator, "the refit on all rows")': "a warning per step",
    "em.warnings.map((text) => `Candidate ${k}: ${text}`)": "a warning per step and fold",
  },
  // The part files of the later families (docs/ADDING_A_FAMILY.md), each under its name.
  // ---- envelope
  // ---- robust
  // ---- explain
  // ---- impute
  // ---- svm
  "svm.js": { "shared(step)": "the options of a machine", "unfinishedDoubt(worst, options)": "one warning or none" },
  // ---- projection
  // ---- maps
  // ---- multiway
  "multiway.js": {
    "own.given": "the arguments of a call", given: "the arguments of a call",
    "nplsWarnings(steps[steps.length - 1], this.details)": "one or two warnings",
  },
  // ---- imaging
  "imaging.js": {
    "m.engine": "the matrices, vectors and limits of a target model: seven arrays",
    "apply: x.rows": "a method of the engine, not Function.apply", "apply: pixels.length": "a method of the engine, not Function.apply",
  },
  // ---- trees
  // ---- regression
  // ---- plots
  "plots.js": {
    seen: "an estimate and its intervals: a few lists, not their values", quota: "a number for each of at most 1000 groups (maxLines)", "legendOf(groups, lineOf(colours), label)": "seven groups, the others and the missing", "legendOf(colour.groups, lineOf(colours))": "seven groups, the others and the missing",
    "legendOf(colour.groups, (group) => styles.get(group))": "nine groups, the others and the missing",
    "(rangeOf(...finite) ?? [])": "a range: two ends", finite: "two lists, not their values", "finite.map((list) => list.filter((v) => v > 0))": "the same",
    "Array.from({ length: cols }, (_, a) => T[i * cols + a] - model.centroids[k * cols + a])": "a number for each component",
    'legendOf(colour.groups, (group) => styles.get(group), colour.kind === "none" ? (group) => `${group} (n = ${count(group)})` : undefined)': "nine groups, the others and the missing",
    "warnings.filter((text) => !notes.includes(text))": "a warning per step", "rangeOf(x).map(Math.abs)": "a range: two ends",
    center: "the two coordinates of a point", "(found.warnings ?? [])": "a warning per step",
    "curves.map((curve) => curve.x)": "an ellipse for each of nine groups", "curves.map((curve) => curve.y)": "an ellipse for each of nine groups",
    'marks.flatMap(({ mark, y, low, high }) => (mark === "lines" ? [y] : mark === "band" ? [low, high] : []))': "the lists of a few marks, not their values",
    "given.map((value) => stable(value))": "the arguments of a call",
    "(spans ?? [])": "two lists, not their values", "(signed ? [signedMean] : [])": "one list, not its values", "(map.warnings ?? [])": "a few warnings", "drawn.map((i) => all.slice(i * m, (i + 1) * m))": "a list for each of at most 1000 lines (maxICE)",
    'marks.filter(({ mark }) => mark === "lines").map(({ y }) => y)': "the lists of a few marks, not their values", "curves.map(({ x }) => x)": "a list for each effect that is drawn, not its values", "curves.map(({ y }) => y)": "a list for each effect that is drawn, not its values",
    "two.map(([key]) => key)": "two names", "rangeOf(one.values)": "a range: two ends", "sets.map(([, values]) => values)": "two lists, not their values",
    "sets.map(([label, , colour, shape, told]) => ({ label: `Predictions, ${label.toLowerCase()} (${told})`, colour, shape }))": "two entries", "[0, 1].map((k) => Float64Array.from(pairs, (pair) => pair[k]))": "two lists, not their values",
    "(told.length > LIMITS.card ? [...told.slice(0, LIMITS.card - 1), `and ${told.length - LIMITS.card + 1} more responses, in the table of the errors`] : told)": "the lines of a card",
    more: "the name of an option and an identifier", '[statistics.lower[0], statistics.upper[0]].map((at) => ({ mark: "rule", axis: "y", at, colour: "limit", dash: true }))': "two limits",
    "differences.map((one) => one.missing)": "before and after", "bands.flatMap(({ low, high }) => [low, high])": "four lists, not their values", "drawn.map((i) => all.subarray(i * cols, (i + 1) * cols))": "at most 200 spectra, not their values",
    "(valid ? [out] : [])": "one list, not its values",
    crossed: "the two sides of a square that a line crosses", lists: "the few lists of a range, not their values", "dataFirst(surface, options)": "the arguments of a call", "contourMarks(xs, ys, values, grid.levels)": "a mark for each of about eight lines",
    "(range ?? [0]).map(Math.abs)": "a range: two ends", range: "the same", edges: "the places of columns and of rows: two lists",
    values: "a spectrum for each of six sources, not its values", sds: "the same", changes: "the same",
    "excluded.marks": "one mark", "excluded.legend": "one entry", colours: "nine groups, the others and the missing", "blocks.flatMap(({ explained, cumulative }) => [explained, cumulative])": "four lists, not their values",
    "(rangeOf(reference) ?? [0]).map(Math.abs)": "a range: two ends", "limits.map((value) => ({ mark: \"rule\", axis: \"y\", at: value, colour: \"limit\", dash: true }))": "two limits",
    "drawn.notes": "a few sentences", "drawn.notes.map((text) => `${wanted[k]}: ${text}`)": "a few sentences", "(limits ?? [])": "the two edges of a band",
    "rangeOf(a).map(Math.abs)": "a range: two ends", said: "a few sentences, or the names of options of a step", "left.notes": "a few sentences",
    "sets.slice(0, LIMITS.card - 1).map(({ set, correlation, rmse, n: count }) => `${set}: r ${numberText(correlation)} · RMSE of u ${numberText(rmse)} · n = ${count}`)": "at most three lines of a card",
  },
  "figure.js": {
    ends: "the two ends of a line", '(Array.isArray(m.shape) ? ["shape"] : [])': "one word", '(m.strong ? ["strong"] : [])': "one word", "row.map(({ height }) => height)": "the panels beside each other",
    'inRoom(c, this.ticks("x").map(({ text }) => text), this.nameRoom()).map((name) => c.measureText(name).width)': "the same", "ticks.map(Math.abs)": "the ticks of an axis", 'this.ticks("y").map(({ text }) => c.measureText(text).width)': "the ticks of an axis", over: "the ticks of an axis",
    '(name ? [element("div", "tip-title", name)] : [])': "one part", panels: "at most 12 panels", "tables.map((table) => tableOf(table, tables.length > 1))": "the tables of a figure",
    'told.map(([label, value, whole = true]) => { const line = element("div", "tip-row"); line.append(element("span", "", label), element("strong", whole ? "number" : "", value)); return line; })': "the columns of a table beside its wide part",
  },
  "script-cell.js": { "draw()": "a figure, or a sentence and the first of its numbers" },
  // ----
  "stages.js": { children: "the parts of an element, as written there", items: "the stages of a group", "tabs.values()": "the groups of the stages", "lists.values()": "the groups of the stages" },
};
/** Functions whose arguments are few whatever the data: what they take. */
const FEW = { pipeline: "the steps of a pipeline", padded: "a range: two ends", axisRange: "a range: two ends", axis: "a range: two ends", spacing: "a range: two ends", range: "a range: two ends", AsyncFunction: "the names a script can use" };
/** The lists among the arguments of the calls in `source`: { found: [{ line, of }], problem }. */
function spreadsIn(source) {
  const { code: whole, text: said, held, problem } = codeOf(source);
  const found = new Map(); // by where they are
  const look = (code, text, from, script) => {
    const add = (at, of) => found.set(from + at, { line: source.slice(0, from + at).split("\n").length, of });
    /** Where the argument that begins at `at` ends: at the comma or closing bracket after it. */
    const endOf = (at) => {
      let to = at;
      for (let depth = 0; to < code.length && !(depth === 0 && ",)]}".includes(code[to])); to++) depth += "([{".includes(code[to]) ? 1 : ")]}".includes(code[to]) ? -1 : 0;
      return to;
    };
    const argument = (at) => text.slice(at, endOf(at)).trim().replace(/\s+/g, " ");
    // A spread directly between the brackets of a call: f(...list), f(a, ...list), new F(...list). (In a list or an object it takes no stack.)
    for (const m of code.matchAll(script ? /\.\.\.(?=[\w$([{])/g : /\.\.\./g)) {
      let open = m.index - 1;
      for (let depth = 0; open >= 0 && !(depth === 0 && "([{".includes(code[open])); open--) depth += ")]}".includes(code[open]) ? 1 : "([{".includes(code[open]) ? -1 : 0;
      const callee = code[open] === "(" ? /([\w$]+|[)\]])\s*(?:\?\.)?\s*$/.exec(code.slice(Math.max(0, open - 60), open))?.[1] : null;
      // (The bracket can be in another line of the script.)
      if (!callee && !(script && open < 0)) continue;
      let end = open + 1;
      for (let depth = 1; end < code.length && depth; end++) depth += "([{".includes(code[end]) ? 1 : ")]}".includes(code[end]) ? -1 : 0;
      // (Not the parameters of a function that is being defined.)
      if (!Object.hasOwn(FEW, callee) && !/^\s*(=>|\{)/.test(code.slice(end, end + 8))) add(m.index, argument(m.index + 3));
    }
    // The same with f.apply(of, list).
    for (const m of code.matchAll(/\.apply\(/g)) {
      const list = endOf(m.index + m[0].length);
      if (code[list] === ",") add(m.index, `apply: ${argument(list + 1)}`);
    }
  };
  look(whole, said, 0, false);
  // The scripts that the page gives out are strings and templates: each read as code of its own. (Most hold none, and need not add up.)
  for (const [from, to] of held) {
    const script = source.slice(from, to).replace(/\\([\s\S])/g, (_, c) => (c === "n" ? "  " : ` ${c}`));
    if (!/\.\.\.|\.apply\(/.test(script)) continue;
    const { code, text } = codeOf(script);
    look(code, text, from, true);
  }
  return { found: [...found].sort(([a], [b]) => a - b).map(([, one]) => one), problem };
}
// Brackets that are not code hide no spread, and make none.
for (const [what, source, wanted] of [
  ["a string", 'list.push("2) the ids", ...ids); list.push(\'(\', "\\")", ...more);', ["ids", "more"]],
  ["a template", "list.push(`2) ${name(\")\")} (`, ...ids); list.push(`${`)${[1].length}`}`, ...more);", ["ids", "more"]],
  ["a comment", "list.push(1, // 2) the ids: g(...a)\n  /* ) */ ...ids);", ["ids"]],
  ["a regular expression", "list.push(/[/)]\\)/g.test(name), ...ids); if (a) /\\(/.exec(b); list.push(a / 2, (b) / 3, c[0] / 4, i++ / 5, `)` / 6, ...more); /g(...a)/.test(b);", ["ids", "more"]],
  ["a script in a string or a template", 'run("print(\\"(\\"); Math.min(...ids)"); run(`print("2) ${name}"); Math.max(...more)`, `f(`, `  ...rest`, `)`, `(so on ...)`);', ["ids", "more", "rest"]],
]) {
  const { found, problem } = spreadsIn(source);
  check(`the rule below reads ${what} as such`, !problem && JSON.stringify(found.map(({ of }) => of)) === JSON.stringify(wanted), problem || JSON.stringify(found));
}
const spreads = [];
const unread = [];
for (const file of readdirSync(root + "web").filter((name) => name.endsWith(".js")).sort()) {
  const { found, problem } = spreadsIn(readFileSync(root + "web/" + file, "utf8"));
  if (problem) unread.push(`web/${file}, ${problem}`);
  spreads.push(...found.map((one) => ({ file, ...one })));
}
check("every file is read to its end, and its brackets match", !unread.length, unread.join("\n         "));
const unknown = spreads.filter(({ file, of }) => !Object.hasOwn(SHORT[file] ?? {}, of));
check(`each of the ${spreads.length} lists given as the arguments of a call is of something short`, spreads.length > 0 && !unknown.length, unknown.map((s) => `web/${s.file}:${s.line} ...${s.of}`).join("\n         "));
const gone = Object.entries(SHORT).flatMap(([file, list]) => Object.keys(list).filter((of) => !spreads.some((s) => s.file === file && s.of === of)).map((of) => `${file}: ${of}`));
check("and the list names nothing that is gone", !gone.length, gone.join("\n         "));

console.log(`\n${count - failures} of ${count} checks passed${failures ? `, ${failures} FAILED` : ""}.`);
process.exit(failures ? 1 : 0);
