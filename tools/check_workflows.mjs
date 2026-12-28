#!/usr/bin/env node
// The model-selection workflows of web/patworks.js end to end, through the
// built WebAssembly module: pw.parameterGrid, stepGrid, gridSearch,
// nestedValidate, permutationTest and randomizationTest against
//   - the cases of PATworks' MATLAB tests (tools/extract_workflow_fixtures.py
//     -> crates/patworks-core/tests/fixtures/workflows_patworks.json), with
//     their tolerances and error identifiers, and
//   - an independent NumPy / SciPy / ikpls recomputation on beer
//     (tools/make_workflow_reference.py -> workflows_reference.json):
//     grid searches with several scorings and weights, nested validation,
//     permutation tests (row orders on MATLAB's mt19937ar stream) and
//     randomization tests;
// then the refusals, the progress callbacks and the agreement of gridSearch
// with pw.crossValidate.
//
//   node tools/check_workflows.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { memoryBytes } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const upstream = fixture("workflows_patworks.json");
const reference = fixture("workflows_reference.json");
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");
const test = beer.role("test");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v);
/** Largest difference, absolute below 1 and relative above (NaN must match NaN). */
const worst = (actual, expected) => {
  const a = Array.from(actual);
  const e = Array.from(expected, num);
  if (a.length !== e.length) return Infinity;
  let w = 0;
  for (let i = 0; i < e.length; i++) {
    if (Number.isNaN(e[i]) || Number.isNaN(a[i])) {
      if (!(Number.isNaN(e[i]) && Number.isNaN(a[i]))) return Infinity;
      continue;
    }
    w = Math.max(w, Math.abs(a[i] - e[i]) / Math.max(1, Math.abs(e[i])));
  }
  return w;
};
const within = (what, actual, expected, limit) => {
  const w = worst(actual, expected);
  check(`${what}: max difference ${w.toExponential(2)} (limit ${limit.toExponential(0)})`, w <= limit);
};
const same = (what, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(what, a === e, `got ${a.slice(0, 300)}\n         expected ${e.slice(0, 300)}`);
};
/** The code and identifier of what `run` throws (await it), or null. */
const thrown = async (run) => {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
};
const fails = async (what, run, { code, id }) => {
  const error = await thrown(run);
  const ok = error instanceof pw.PatworksError && (!code || error.code === code) && (!id || error.details?.id === id || error.message.includes(id));
  check(`${what} refused${code ? ` (${code})` : ""}`, ok, error ? `${error.code}: ${error.message}` : "no error");
};
/** A dataset from rows of numbers. */
const dataset = (rows, y, groups = null) => {
  const X = Float64Array.from(rows.flat());
  const p = rows[0].length;
  return new pw.Dataset({
    name: "fixture",
    axis: Float64Array.from({ length: p }, (_, j) => j + 1),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X,
    y: Float64Array.from(y),
    ids: y.map((_, i) => `R${i + 1}`),
    roles: y.map(() => "calibration"),
    sourceRows: y.map((_, i) => i),
    source: {},
    groups,
  });
};
/** A pipeline from the engine's step specifications and a model. */
const template = ({ steps, model, components }) => {
  const pre = steps.map(({ step, ...options }) => (step === "SNV" ? pw.snv() : pw.step(step, options)));
  const last = model === "pls" ? pw.pls({ components }) : model === "pcr" ? pw.pcr({ components }) : pw.mlr();
  return pw.pipeline(...pre, last);
};

// ------------------------------------------------------------ parameterGrid
console.log("parameterGrid");
for (const c of upstream.gridSearch.parameterGrid) {
  if (c.error) await fails(`PATworks ${c.name}`, () => pw.parameterGrid(c.grid), { code: "INVALID_GRID", id: c.error });
  else same(`PATworks ${c.name}`, pw.parameterGrid(c.grid), c.expect);
}
reference.parameterGrid.forEach((c, k) => same(`reference grid ${k} (${c.expect.length} candidates, first key fastest)`, pw.parameterGrid(c.grid), c.expect));
await fails("a grid of 40 x 30 = 1200 combinations", () => pw.parameterGrid({ a: [...Array(40).keys()], b: [...Array(30).keys()] }), { code: "GRID_TOO_LARGE" });

// ------------------------------------------------------------ stepGrid
console.log("\nstepGrid");
const resolved = (steps) => pw.resolveSteps(steps).map(({ Window, PolyOrder, Derivative, PaddingMode }) => ({ Window, PolyOrder, Derivative, PaddingMode }));
for (const c of upstream.stepGrid) {
  const grid = { ...c.grid, ...(c.filter === "windowAbove5" ? { filter: (p) => p.Window > 5 } : {}) };
  const steps = pw.stepGrid(pw.savgol, grid);
  const r = resolved(steps);
  let ok = steps.length === c.expect.count;
  if (c.expect.windows) ok &&= r.every((s) => c.expect.windows.includes(s.Window));
  if (c.expect.polyOrders) ok &&= JSON.stringify(r.map((s) => s.PolyOrder)) === JSON.stringify(c.expect.polyOrders);
  check(`PATworks ${c.name}: ${steps.length} steps (expected ${c.expect.count})`, ok, JSON.stringify(r));
}
reference.stepGrid.forEach((c, k) => {
  same(`reference grid ${k}: ${c.expect.length} distinct filters (SciPy coefficients decide the twins)`, resolved(pw.stepGrid("SavGol", c.grid)), c.expect);
});
same("no options: the step itself", pw.stepGrid(pw.snv), [pw.snv()]);
same("an empty list gives no steps", pw.stepGrid(pw.savgol, { window: [] }), []);
await fails("a factory that is not a function", () => pw.stepGrid(42, {}), { id: "patworks:modelSelection:InvalidStepConstructor" });
await fails("a filter that is not a function", () => pw.stepGrid(pw.savgol, { window: [5, 7], filter: 3 }), { id: "patworks:modelSelection:InvalidStepFilter" });
await fails("a model step", () => pw.stepGrid(pw.mlr), { code: "INVALID_STEP" });
await fails("11 x 10 x 10 combinations", () => pw.stepGrid(pw.savgol, { window: [...Array(11).keys()], polyOrder: [...Array(10).keys()], derivative: [...Array(10).keys()] }), { code: "GRID_TOO_LARGE" });

// ------------------------------------------------------------ gridSearch: PATworks' tests
console.log("\ngridSearch: PATworks' tests (regressionData: StandardScaler(WithStd=false), PLS)");
const rd = upstream.gridSearch.regressionData;
const regression = dataset(rd.X, rd.y);
const rdSplit = { method: "venetian", folds: 3 };
check("regressionData folds are venetian 3", JSON.stringify((await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), regression, rdSplit)).foldIds) === JSON.stringify(rd.foldIds));
let calls = 0;
const componentPipeline = (p) => {
  calls++;
  if (p.Components < 1) {
    throw new pw.PatworksError("CANDIDATE_FAILURE", "Deliberate invalid candidate.", { id: "patworks:test:CandidateFailure" });
  }
  return pw.pipeline(pw.standardScale({ withStd: false }), pw.pls({ components: p.Components }));
};
const callbacks = {
  sumAbs: (t, p) => t.reduce((s, v, i) => s + Math.abs(v - p[i]), 0),
  meanAbs: (t, p) => t.reduce((s, v, i) => s + Math.abs(v - p[i]), 0) / t.length,
  weightedRmse: (t, p, w) => Math.sqrt(t.reduce((s, v, i) => s + w[i] * (v - p[i]) ** 2, 0) / w.reduce((s, v) => s + v, 0)),
};
for (const c of upstream.gridSearch.cases) {
  const candidates = c.components.map((Components) => ({ Components }));
  const options = { ...rdSplit, ...c.options };
  if (typeof options.scoring === "string" && callbacks[options.scoring]) options.scoring = callbacks[options.scoring];
  calls = 0;
  if (c.error) {
    if (c.error === "candidateFailure") {
      await fails(`${c.name} (errorAction "error")`, () => pw.gridSearch(componentPipeline, candidates, regression, options), { code: "CANDIDATE_FAILURE" });
      await fails(`${c.name} (recorded)`, () => pw.gridSearch(componentPipeline, candidates, regression, { ...options, errorAction: "record" }), { id: c.errorRecorded });
    } else {
      await fails(c.name, () => pw.gridSearch(componentPipeline, candidates, regression, options), { id: c.error });
      if (c.factoryCalls !== undefined) check(`${c.name}: the factory was called ${calls} times (expected ${c.factoryCalls})`, calls === c.factoryCalls);
    }
    continue;
  }
  const r = await pw.gridSearch(componentPipeline, candidates, regression, options);
  const e = c.expect;
  const results = [];
  if (e.bestIndex !== undefined) results.push(r.bestIndex === e.bestIndex);
  if (e.bestScoreBelow !== undefined) results.push(r.bestScore < e.bestScoreBelow);
  if (e.bestScore) results.push(Math.abs(r.bestScore - e.bestScore[0]) <= e.bestScore[1]);
  if (e.direction) results.push(r.direction === e.direction);
  if (e.meanScoreDecreases) results.push(r.results[0].meanScore > r.results[1].meanScore);
  if (e.ranks) results.push(JSON.stringify(r.results.map((row) => row.rank)) === JSON.stringify(e.ranks));
  if (e.equalMeanScores) results.push(r.results[0].meanScore === r.results[1].meanScore);
  if (e.noEstimator) results.push(r.bestEstimator === null);
  if (e.status) results.push(JSON.stringify(r.results.map((row) => row.status)) === JSON.stringify(e.status) && r.results[0].errorCode === "CANDIDATE_FAILURE");
  if (e.failedMeanScoreNaN) results.push(Number.isNaN(r.results[0].meanScore));
  if (e.refitPredictsWithin) results.push(worst((await r.bestEstimator.predict(regression)).values, rd.y) <= e.refitPredictsWithin);
  if (e.foldScoresEqualCallback) {
    const viaCallback = await pw.gridSearch(componentPipeline, candidates, regression, { ...options, scoring: callbacks[e.foldScoresEqualCallback], direction: "minimize" });
    results.push(worst(r.results[0].foldScores, viaCallback.results[0].foldScores) <= e.absTol);
    const rows = rd.foldIds.map((f, i) => (f === 0 ? i : -1)).filter((i) => i >= 0);
    const manual = callbacks.weightedRmse(rows.map((i) => rd.y[i]), rows.map((i) => r.bestCV.predictions.values[i]), rows.map((i) => options.weights[i]));
    results.push(Math.abs(r.results[0].foldScores[0] - manual) <= e.absTol);
  }
  check(`${c.name}`, results.length > 0 && results.every(Boolean), JSON.stringify({ best: r.bestIndex, score: r.bestScore, results: r.results.map(({ rank, meanScore, status }) => ({ rank, meanScore, status })) }));
  r.bestEstimator?.dispose();
}
{
  const loo = upstream.gridSearch.leaveOneOut;
  const r = await pw.gridSearch(() => pw.pipeline(pw.pls({ components: 1 })), [{}], dataset(loo.X, loo.y), { method: "loo", scoring: "r2", aggregation: "pooled" });
  check(
    "pooledLOOR2AndGridSearchUseAllPredictions: undefined fold R², pooled R² 1",
    r.results[0].foldScores.every(Number.isNaN) && Number.isNaN(r.results[0].meanScore) && Math.abs(r.bestScore - 1) <= loo.expect.score[1],
    JSON.stringify(r.results[0]),
  );
}
await fails('Scoring "auto" with direction "maximize"', () => pw.gridSearch(componentPipeline, [{ Components: 1 }], regression, { ...rdSplit, direction: "maximize" }), { code: "DIRECTION_CONFLICT" });
await fails("the slope (no direction)", () => pw.gridSearch(componentPipeline, [{ Components: 1 }], regression, { ...rdSplit, scoring: "slope" }), { code: "MISSING_DIRECTION" });
await fails('scoring "model"', () => pw.gridSearch(componentPipeline, [{ Components: 1 }], regression, { ...rdSplit, scoring: "model" }), { code: "INVALID_OPTION" });
await fails("1001 candidates", () => pw.gridSearch(componentPipeline, Array.from({ length: 1001 }, () => ({ Components: 1 })), regression, rdSplit), { code: "GRID_TOO_LARGE" });
await fails("a misspelt option", () => pw.gridSearch(componentPipeline, [{ Components: 1 }], regression, { fold: 3 }), { code: "INVALID_OPTION" });
await fails("negative weights", () => pw.gridSearch(componentPipeline, [{ Components: 1 }], regression, { ...rdSplit, weights: rd.y.map(() => -1) }), { id: "patworks:modelSelection:InvalidWeights" });
{
  const r = await pw.gridSearch((p) => (p.k === 2 ? pw.pipeline(pw.pls({ components: 9 })) : pw.pipeline(pw.pls({ components: p.k }))), [{ k: 1 }, { k: 2 }], regression, rdSplit);
  check("a count the folds cannot support fails that candidate only (COMPONENTS_UNAVAILABLE)", r.results[1].status === "failed" && r.results[1].errorCode === "COMPONENTS_UNAVAILABLE" && r.bestIndex === 0, JSON.stringify(r.results[1]));
}

// ------------------------------------------------------------ gridSearch: independent reference on beer
console.log("\ngridSearch: NumPy / SciPy / ikpls on beer");
for (const c of reference.gridSearch) {
  const templates = c.candidates.map(template);
  const indexed = templates.map((_, index) => ({ index }));
  console.log(`  ${c.name}: ${templates.length} candidates, ${c.split.method} ${c.split.folds} folds`);
  for (const s of c.scorings) {
    const options = { ...c.split, scoring: s.scoring, aggregation: s.aggregation, ...(s.weights ? { weights: s.weights } : {}) };
    const r = await pw.gridSearch((p) => templates[p.index], indexed, cal, options);
    const label = `${s.scoring} ${s.aggregation}${s.weights ? " weighted" : ""}`;
    within(`${label}: scores`, r.results.flatMap((row) => [row.score, row.pooledScore, row.meanScore, ...row.foldScores]), s.scores.flatMap((x) => [x.score, x.pooled, x.mean, ...x.folds]), 1e-11);
    same(`${label}: ranks and best candidate`, [r.bestIndex, r.results.map((row) => row.rank)], [s.bestIndex, s.ranks]);
    within(`${label}: the best candidate's out-of-fold predictions`, r.bestCV.predictions.values, c.predictions[s.bestIndex], 1e-10);
    r.bestEstimator.dispose();
  }
}
{
  // The documented call: a parameterGrid and a factory, on the first case.
  const grid = pw.parameterGrid({ window: [7, 11, 15], components: [2, 3, 4, 5, 6] });
  const factory = (p) => pw.pipeline(pw.snv(), pw.savgol({ window: p.window, polyOrder: 2, derivative: 1 }), pw.pls({ components: p.components }));
  const events = [];
  const r = await pw.gridSearch(factory, grid, cal, { method: "venetian", folds: 5, onProgress: (e) => events.push(e) });
  const expected = reference.gridSearch[0].scorings[0];
  same("parameterGrid + factory: the reference's choice", r.bestIndex, expected.bestIndex);
  check(`candidates differing in components share their folds: ${r.numCrossValidations} cross-validations for ${r.numCandidates} candidates`, r.numCrossValidations === 3);
  check(
    `progress: ${events.length} events, cross-validation then refit, done rising to total`,
    events.length === 4 && events.slice(0, 3).every((e, k) => e.stage === "cross-validation" && e.done === 5 * (k + 1) && e.total === 15) && events[3].stage === "refit",
    JSON.stringify(events),
  );
  const cv = await pw.crossValidate(factory(r.bestParameters), cal, { method: "venetian", folds: 5 });
  within("the best candidate equals pw.crossValidate of its pipeline (predictions)", r.bestCV.predictions.values, cv.predictions.values, 0);
  within("and its RMSECV", [r.bestScore], [cv.rmse], 1e-15);
  const fitted = await factory(r.bestParameters).fit(cal);
  within("bestEstimator is the best pipeline refitted on all rows (test predictions)", (await r.bestEstimator.predict(test)).values, (await fitted.predict(test)).values, 0);
  fitted.dispose();
  r.bestEstimator.dispose();
}

// ------------------------------------------------------------ nestedValidate
console.log("\nnestedValidate: PATworks' tests");
const nd = upstream.nestedValidate.data;
const nestedData = dataset(nd.X, nd.y);
const scalerPls = (p) => pw.pipeline(pw.standardScale({ withStd: false }), pw.pls({ components: p.K }));
const kGrid = nd.components.map((K) => ({ K }));
const search = (train, inner) => pw.gridSearch(scalerPls, kGrid, train, { ...inner, scoring: nd.scoring });
const outer = { method: "venetian", folds: 3 };
for (const c of upstream.nestedValidate.cases) {
  const groups = c.groups ? c.groups.map((g) => `g${g}`) : null;
  const data = groups ? dataset(nd.X, nd.y, groups) : nestedData;
  if (c.error) {
    const run =
      c.name === "requiresRefittedSearchResults"
        ? () => pw.nestedValidate((train, inner) => pw.gridSearch(scalerPls, kGrid, train, { ...inner, refit: false }), data, outer)
        : () => pw.nestedValidate(search, data, outer);
    await fails(c.name, run, { id: c.error });
    continue;
  }
  if (c.name === "outerPredictionsComeFromTheirOwnSelectedFoldModels") {
    const r = await pw.nestedValidate(search, data, { ...outer, numInnerFolds: 3 });
    const first = r.outerFolds[0];
    const own = (await first.search.bestEstimator.predict(data.select(first.testIds))).values;
    within(`${c.name}: fold 1 from its own search's model`, own, first.testIds.map((id) => r.predictions.values[data.ids.indexOf(id)]), c.expect.ownModels);
    const rmse = Math.sqrt(nd.y.reduce((s, v, i) => s + (r.predictions.values[i] - v) ** 2, 0) / nd.y.length);
    within(`${c.name}: pooledScore is the RMSE of the out-of-fold predictions`, [r.pooledScore], [rmse], c.expect.pooledIsRmse);
  } else if (c.name === "perturbingOnlyOuterTestResponsesCannotChangeInnerChoice") {
    const before = await pw.nestedValidate(search, data, outer);
    const held = new Set(before.outerFolds[0].testIds);
    const altered = dataset(nd.X, nd.y.map((v, i) => (held.has(data.ids[i]) ? v + c.expect.perturbBy : v)));
    const after = await pw.nestedValidate(search, altered, outer);
    const fold = (r) => r.outerFolds[0].testIds.map((id) => r.predictions.values[data.ids.indexOf(id)]);
    check(
      `${c.name}: the same choice and predictions for the perturbed rows, a different pooled score`,
      JSON.stringify(after.outerFolds[0].bestParameters) === JSON.stringify(before.outerFolds[0].bestParameters) && worst(fold(after), fold(before)) <= c.expect.absTol && after.pooledScore !== before.pooledScore,
    );
  } else if (c.name === "mapsInnerRowsBackToOriginalSamples") {
    const r = await pw.nestedValidate(search, data, outer);
    const f = r.outerFolds[0];
    const all = new Set([...f.trainIds, ...f.testIds]);
    check(`${c.name}: inner folds cover the outer training rows only`, f.innerFoldIds.length === f.trainIds.length && !f.trainIds.some((id) => f.testIds.includes(id)) && all.size === data.rows);
  } else if (c.name === "defaultInnerFoldsRespectGroups") {
    const r = await pw.nestedValidate(search, data, { method: "groups" });
    const f = r.outerFolds[0];
    const groupOf = (id) => groups[data.ids.indexOf(id)];
    const byFold = new Map();
    f.trainIds.forEach((id, i) => byFold.set(groupOf(id), (byFold.get(groupOf(id)) ?? new Set()).add(f.innerFoldIds[i])));
    check(`${c.name}: outer and inner folds hold out whole groups (${r.numFolds} outer, inner "${f.inner.method}")`, [...byFold.values()].every((s) => s.size === 1) && f.inner.method === "groups");
  } else if (c.name === "contextContainsOnlyOuterTrainingRows") {
    const seen = [];
    const r = await pw.nestedValidate((train, inner, context) => (seen.push(context), search(train, inner)), data, outer);
    check(`${c.name}`, seen.every((ctx, k) => JSON.stringify(ctx.trainIds) === JSON.stringify(r.outerFolds[k].trainIds) && !ctx.trainIds.some((id) => r.outerFolds[k].testIds.includes(id))));
  }
}
await fails("inner.seed (set innerSeed instead)", () => pw.nestedValidate(search, nestedData, { ...outer, inner: { seed: 1 } }), { id: "patworks:modelSelection:NestedInnerDesign" });
await fails("a search returning no fitted model", () => pw.nestedValidate(() => ({}), nestedData, outer), { id: "patworks:modelSelection:NestedSearchResult" });

console.log("\nnestedValidate: NumPy / SciPy / ikpls on beer");
for (const c of reference.nestedValidate) {
  const templates = c.candidates.map(template);
  const indexed = templates.map((_, index) => ({ index }));
  const events = [];
  const r = await pw.nestedValidate((train, inner) => pw.gridSearch((p) => templates[p.index], indexed, train, inner), cal, {
    ...c.outer,
    inner: { method: c.inner.method },
    numInnerFolds: c.inner.folds,
    onProgress: (e) => events.push(e),
  });
  same(`${c.name}: the candidate each outer fold chose`, r.outerFolds.map((f) => f.bestIndex), c.outerFolds.map((f) => f.bestIndex));
  same(`${c.name}: inner folds`, r.outerFolds.map((f) => f.innerFoldIds), c.outerFolds.map((f) => f.innerFoldIds));
  within(`${c.name}: inner selection scores`, r.outerFolds.flatMap((f) => f.search.results.map((row) => row.score)), c.outerFolds.flatMap((f) => f.innerScores), 1e-11);
  within(`${c.name}: outer predictions`, r.predictions.values, c.predictions, 1e-10);
  within(`${c.name}: pooled, mean and fold scores`, [r.pooledScore, r.meanScore, ...r.foldScores], [c.pooledScore, c.meanScore, ...c.outerFolds.map((f) => f.score)], 1e-11);
  check(`${c.name}: progress after each outer fold`, events.length === c.outer.folds && events.every((e, k) => e.stage === "outer" && e.done === k + 1));
}

// ------------------------------------------------------------ permutationTest
console.log("\npermutationTest: PATworks' tests");
const statistics = {
  dot: (d) => d.X.reduce((s, x, i) => s + x * d.y[i], 0),
  sse: (d) => d.X.reduce((s, x, i) => s + (x - d.y[i]) ** 2, 0),
  sseAsRmse: (d) => ({ score: d.X.reduce((s, x, i) => s + (x - d.y[i]) ** 2, 0), scoring: "rmse" }),
  dotAsR2: (d) => ({ score: d.X.reduce((s, x, i) => s + x * d.y[i], 0), scoring: "r2" }),
};
for (const c of upstream.permutationTest) {
  if (c.statistic === "crossValidatePls") {
    const r = await pw.permutationTest(pw.pipeline(pw.pls({ components: 1 })), dataset(c.X, c.y), { ...c.options, cv: { method: "venetian", folds: 3 } });
    const formula = (1 + r.nullStatistics.filter((v) => v <= r.observedStatistic).length) / 5;
    check(`${c.name}: direction ${r.direction}, scoring ${r.scoring}, p-value formula`, r.direction === "minimize" && r.scoring === "rmse" && Math.abs(r.pValue - formula) <= 1e-15);
    const ref = reference.permutationTest.find((x) => x.name === "patworksCrossValidateTest");
    within(`${c.name}: its 4 null values, against the reference's first 4 (seed 3)`, r.nullStatistics, ref.null.slice(0, 4), 1e-11);
    // (as the test and the header's example of permutationTest.m have it: a function that returns crossValidate's result)
    const inFunction = await pw.permutationTest((d) => pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), d, { method: "venetian", folds: 3 }), dataset(c.X, c.y), c.options);
    same(`${c.name}: a function that returns crossValidate's result as it is`, inFunction, r);
    continue;
  }
  const data = dataset(c.x.map((v) => [v]), c.y);
  let count = 0;
  const workflow = (d) => (count++, statistics[c.statistic](d));
  const options = { ...c.options, ...(c.permutations ? { permutations: c.permutations } : {}) };
  if (c.error) {
    await fails(c.name, () => pw.permutationTest(workflow, data, options), { id: c.error });
    continue;
  }
  const r = await pw.permutationTest(workflow, data, options);
  const e = c.expect;
  const ok = [];
  if (e.observed !== undefined) ok.push(r.observedStatistic === e.observed);
  if (e.null) ok.push(JSON.stringify(Array.from(r.nullStatistics)) === JSON.stringify(e.null));
  if (e.pValue !== undefined) ok.push(Math.abs(r.pValue - e.pValue) <= 1e-15);
  if (e.permutations) ok.push(JSON.stringify(r.permutations) === JSON.stringify(e.permutations));
  if (e.numEvaluations) ok.push(r.numEvaluations === e.numEvaluations);
  if (e.calls) ok.push(count === e.calls);
  if (e.direction) ok.push(r.direction === e.direction);
  if (e.scoring !== undefined) ok.push(r.scoring === e.scoring);
  if (e.repeatable) ok.push(JSON.stringify(Array.from((await pw.permutationTest(statistics[c.statistic], data, options)).nullStatistics)) === JSON.stringify(Array.from(r.nullStatistics)));
  check(c.name, ok.length > 0 && ok.every(Boolean), JSON.stringify({ observed: r.observedStatistic, null: Array.from(r.nullStatistics), p: r.pValue, direction: r.direction, scoring: r.scoring, permutations: r.permutations }));
}
await fails("100001 shuffles", () => pw.permutationTest(statistics.dot, cal, { numPermutations: 100001, direction: "maximize" }), { code: "INVALID_OPTION" });
await fails("an explicit direction against the metric", () => pw.permutationTest(statistics.sseAsRmse, dataset([[1], [2], [3]], [1, 2, 3]), { direction: "maximize", numPermutations: 2 }), { code: "DIRECTION_CONFLICT" });

console.log("\npermutationTest: NumPy / ikpls (MATLAB's mt19937ar row orders)");
for (const c of reference.permutationTest) {
  const data = c.X ? dataset(c.X, c.y) : cal;
  const steps = c.steps.map(({ step, ...options }) => (step === "SNV" ? pw.snv() : pw.step(step, options)));
  const events = [];
  const r = await pw.permutationTest(pw.pipeline(...steps, pw.pls({ components: c.components })), data, {
    numPermutations: c.numPermutations,
    seed: c.seed,
    returnPermutations: true,
    cv: c.split,
    ...(c.blocks ? { exchangeabilityBlocks: c.blocks } : {}),
    ...(c.groups ? { groups: c.groups } : {}),
    onProgress: (e) => events.push(e),
  });
  same(`${c.name}: ${c.numPermutations} row orders`, r.permutations, c.permutations);
  within(`${c.name}: observed and null RMSECV`, [r.observedStatistic, ...r.nullStatistics], [c.observed, ...c.null], 1e-11);
  same(`${c.name}: extreme count and p-value`, [r.extremeCount, r.pValue], [c.extremeCount, c.pValue]);
  check(`${c.name}: progress after each shuffle`, events.length === c.numPermutations && events.at(-1).done === c.numPermutations);
}
{
  const c = reference.permutationTest[0];
  const steps = pw.pipeline(pw.snv(), pw.pls({ components: c.components }));
  const r = await pw.permutationTest(async (d) => ({ score: (await pw.crossValidate(steps, d, c.split)).rmse, scoring: "rmse" }), cal, { numPermutations: 5, seed: c.seed });
  within("a workflow function calling pw.crossValidate gives the template's statistics", [r.observedStatistic, ...r.nullStatistics], [c.observed, ...c.null.slice(0, 5)], 1e-11);
  const whole = await pw.permutationTest((d) => pw.crossValidate(steps, d, c.split), cal, { numPermutations: 5, seed: c.seed });
  same("... and so does one that returns its result, with scoring and direction", whole, r);
  await fails("... which another direction contradicts", () => pw.permutationTest((d) => pw.crossValidate(steps, d, c.split), cal, { numPermutations: 2, direction: "maximize" }), { code: "DIRECTION_CONFLICT" });
  const splits = await pw.makeSplits(cal, { method: "kfold", numFolds: 4, numRepeats: 2 });
  const [free, named] = await Promise.all([{}, { scoring: "rmse" }].map((more) => pw.permutationTest((d) => pw.crossValidate(steps, d, { splits, ...more }), cal, { numPermutations: 3 })));
  same("... on repeated folds too", free, named);
  const { y, responseName, responseUnit, ...rest } = cal;
  const two = new pw.Dataset({ ...rest, Y: Float64Array.from(Array.from(y).flatMap((v, i) => [v, Math.sin(i)])), responseNames: ["a", "b"], responseUnits: ["", ""] });
  const [together, template] = [await pw.permutationTest((d) => pw.crossValidate(steps, d, c.split), two, { numPermutations: 3 }), await pw.permutationTest(steps, two, { numPermutations: 3, cv: c.split })];
  within("... and of two responses, the mean RMSE", [together.observedStatistic, ...together.nullStatistics], [template.observedStatistic, ...template.nullStatistics], 1e-12);
  await fails("an object without a score, by its fields", () => pw.permutationTest(() => ({ slope: 1, bias: 2 }), cal, { numPermutations: 2 }), { id: "patworks:modelSelection:InvalidScore" });
  const holed = new pw.Dataset({ ...cal, X: cal.X.map((v, i) => (i === 5 ? NaN : v)) });
  const filling = pw.pipeline(pw.pls({ components: 2, missingX: "em" }));
  const refusal = await pw.permutationTest(filling, holed, { numPermutations: 2 }).catch((error) => error);
  check('a template with missingX: "em" is refused with the way round', refusal.code === "NON_FINITE" && refusal.message.includes("is tested inside a function"), String(refusal.message));
  const filled = await pw.permutationTest((d) => pw.crossValidate(filling, d, { folds: 4 }), holed, { numPermutations: 2 });
  check("... which works", filled.scoring === "rmse" && filled.observedStatistic === (await pw.crossValidate(filling, holed, { folds: 4 })).rmse);
}

// ------------------------------------------------------------ randomizationTest
console.log("\nrandomizationTest: PATworks' tests");
for (const c of upstream.randomizationTest) {
  const columns = Array.isArray(c.y[0]) && c.y.length > 1 ? c.y[0].length : 1;
  for (let col = 0; col < columns; col++) {
    const pick = (v) => (Array.isArray(v[0]) ? (v.length === 1 ? v[0] : v.map((row) => row[col])) : v);
    const run = () => pw.randomizationTest(pick(c.y), pick(c.a), pick(c.b), c.options);
    const name = `${c.name}${columns > 1 ? ` column ${col + 1}` : ""}`;
    if (c.error) {
      await fails(name, run, { id: c.error });
      continue;
    }
    const r = await run();
    const e = c.expect;
    const tol = c.absTol;
    const ok = [];
    const at = (v) => (Array.isArray(v) ? v[col] : v);
    if (e.exact !== undefined) ok.push(r.exact === e.exact);
    for (const key of ["numUnits", "numSamples", "numPermutations"]) if (e[key] !== undefined) ok.push(r[key] === e[key]);
    for (const key of ["difference", "scoreA", "scoreB", "pValue"]) if (e[key] !== undefined) ok.push(Math.abs(r[key] - at(e[key])) <= tol);
    if (e.sortedNull) ok.push(worst(Array.from(r.null).sort((a, b) => a - b), e.sortedNull) <= tol);
    if (e.nullSize) ok.push(r.null.length === e.nullSize[0]);
    if (e.nullMean) ok.push(Math.abs(r.null.reduce((s, v) => s + v, 0) / r.null.length - e.nullMean[0]) <= e.nullMean[1]);
    if (e.nullVarRel) {
      const m = r.null.reduce((s, v) => s + v, 0) / r.null.length;
      const v = r.null.reduce((s, x) => s + (x - m) ** 2, 0) / (r.null.length - 1);
      ok.push(Math.abs(v - e.nullVarRel[0]) <= e.nullVarRel[1] * e.nullVarRel[0]);
    }
    if (e.repeatable) ok.push(JSON.stringify(Array.from((await run()).null)) === JSON.stringify(Array.from(r.null)));
    check(name, ok.length > 0 && ok.every(Boolean), JSON.stringify({ p: r.pValue, d: r.difference, a: r.scoreA, b: r.scoreB, units: r.numUnits, n: r.numPermutations }));
  }
}

console.log("\nrandomizationTest: NumPy (MATLAB's mt19937ar sign patterns) on beer, PLS 2 vs 4 LV");
const rt = reference.randomizationTest;
for (const c of rt.cases) {
  const o = c.options;
  const r = await pw.randomizationTest(rt.y, rt.a, rt.b, { ...(o.groups ? { groups: o.groups } : {}), loss: o.loss, tail: o.tail, numPermutations: o.numPermutations, seed: o.seed });
  same(`${c.name}: exact, units, patterns and p-value`, [r.exact, r.numUnits, r.numPermutations, r.pValue], [c.exact, c.numUnits, c.numPermutations, c.pValue]);
  within(`${c.name}: difference and scores`, [r.difference, r.scoreA, r.scoreB], [c.difference, c.scoreA, c.scoreB], 1e-14);
  const scale = Math.max(...c.null.map(Math.abs));
  within(`${c.name}: ${c.null.length} null values / their largest`, r.null.map((v) => v / scale), c.null.map((v) => v / scale), 1e-12);
}
{
  const m2 = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(cal);
  const m4 = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
  const p2 = await m2.predict(test);
  const p4 = await m4.predict(test);
  within("the reference's predictions are the API's PLS 2 and 4 LV", [...p2.values, ...p4.values], [...rt.a, ...rt.b], 1e-10);
  const r = await pw.randomizationTest(test, p2, p4);
  same("a dataset and two predictions give the reference's test", r.pValue, rt.cases[0].pValue);
  await fails("predictions of other rows", () => pw.randomizationTest(test, p2, { ...p4, ids: [...p4.ids].reverse() }), { code: "SHAPE_MISMATCH" });
  await fails("groups: true without groups", () => pw.randomizationTest(test, p2, p4, { groups: true }), { code: "NO_GROUPS" });
  const twice = (values) => Array.from(values, (v) => [v, v]);
  same("two responses are tested one by one", (await pw.randomizationTest(twice(test.y), twice(p2.values), twice(p4.values))).perResponse.map((one) => one.pValue), [r.pValue, r.pValue]);
  await fails("predictions of one response beside two", () => pw.randomizationTest(twice(test.y), twice(p2.values), [...p4.values]), { code: "SHAPE_MISMATCH" });
  await fails("98 patterns", () => pw.randomizationTest(test, p2, p4, { numPermutations: 98 }), { code: "INVALID_OPTION" });
  await fails('loss "huber"', () => pw.randomizationTest(test, p2, p4, { loss: "huber" }), { code: "INVALID_OPTION" });
  m2.dispose();
  m4.dispose();
}


// ------------------------------------------------------------ review fixes
console.log("\nReview fixes");
{
  // 1. A candidate whose step options are refused fails alone (PATworks'
  // constructors throw inside the factory, and ErrorAction "record" goes on).
  const grid = pw.parameterGrid({ window: [5, 7, 9], polyOrder: [2, 3, 4, 5], components: [2, 4] });
  const factory = (p) => pw.pipeline(pw.savgol({ window: p.window, polyOrder: p.polyOrder, derivative: 1 }), pw.pls({ components: p.components }));
  const split = { method: "venetian", folds: 5 };
  const r = await pw.gridSearch(factory, grid, cal, split);
  const failed = r.results.filter((row) => row.status === "failed");
  check(
    `window x polyOrder grid: the ${failed.length} candidates with polyOrder = window fail alone (INVALID_STEP)`,
    failed.length === 2 && failed.every((row) => row.parameters.window === 5 && row.parameters.polyOrder === 5 && row.errorCode === "INVALID_STEP" && row.rank === null),
    JSON.stringify(failed.map(({ parameters, errorCode }) => ({ parameters, errorCode }))),
  );
  const valid = grid.filter((p) => p.polyOrder < p.window);
  const only = await pw.gridSearch(factory, valid, cal, split);
  same("and the choice is the search of the valid candidates alone", [r.bestParameters, r.bestScore], [only.bestParameters, only.bestScore]);
  await fails('the same grid with errorAction "error"', () => pw.gridSearch(factory, grid, cal, { ...split, errorAction: "error" }), { code: "INVALID_STEP" });
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(factory, grid, train, inner), cal, { method: "venetian", folds: 4 });
  check(`nestedValidate over that grid gives a score (${nested.score.toFixed(4)})`, Number.isFinite(nested.score));
  const msc = await pw.gridSearch((p) => pw.pipeline(pw.msc(p.msc), pw.pls({ components: 3 })), [{ msc: {} }, { msc: { method: "nonsense" } }], cal, split);
  check("an MSC method the step refuses fails that candidate alone", msc.bestIndex === 0 && msc.results[1].status === "failed" && msc.results[1].errorCode === "INVALID_STEP");
  [r, only, msc].forEach((x) => x.bestEstimator.dispose());
  nested.outerFolds.forEach((f) => f.search.bestEstimator.dispose());
}
{
  // 2. A permutation test of a nested search frees each shuffle's models.
  // Both modules: the folds run in the start module, the search in the extras.
  const memory = memoryBytes;
  const factory = (p) => pw.pipeline(pw.snv(), pw.pls({ components: p.components }));
  const workflow = (d) => pw.nestedValidate((train, inner) => pw.gridSearch(factory, { components: [2, 3, 4] }, train, inner), d, { method: "venetian", folds: 4 });
  let early = 0;
  let late = 0;
  await pw.permutationTest(workflow, cal, {
    numPermutations: 40,
    onProgress: (e) => {
      if (e.done === 5) early = memory();
      late = memory();
    },
  });
  check(`WebAssembly memory stays flat over 35 shuffles of a nested search (${(early / 2 ** 20).toFixed(1)} -> ${(late / 2 ** 20).toFixed(1)} MiB)`, late - early <= 2 ** 20);
}
{
  // 3. A scoring function names no metric: an explicit direction works end to end.
  const mae = (t, p) => t.reduce((s, v, i) => s + Math.abs(v - p[i]), 0) / t.length;
  const factory = (p) => pw.pipeline(pw.snv(), pw.pls({ components: p.components }));
  const nv = (d) => pw.nestedValidate((train, inner) => pw.gridSearch(factory, { components: [2, 3] }, train, inner), d, { method: "venetian", folds: 4, scoring: mae });
  const r = await pw.permutationTest(nv, cal, { numPermutations: 3, direction: "minimize" });
  check(`a nestedValidate result scored by a function, direction "minimize": scoring "${r.scoring}", p ${r.pValue}`, r.scoring === "" && Number.isFinite(r.observedStatistic));
  await fails('the same with direction "auto"', () => pw.permutationTest(nv, cal, { numPermutations: 3 }), { code: "MISSING_DIRECTION" });
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 3 }));
  const t = await pw.permutationTest(template, cal, { numPermutations: 3, direction: "minimize", cv: { method: "venetian", folds: 5, scoring: mae } });
  const g = await pw.gridSearch(() => template, [{}], cal, { method: "venetian", folds: 5, scoring: mae, direction: "minimize", refit: false });
  within("a template scored by a function: the observed statistic is gridSearch's", [t.observedStatistic], [g.bestScore], 0);
  await fails('a template scored by a function with direction "auto"', () => pw.permutationTest(template, cal, { numPermutations: 3, cv: { scoring: mae } }), { code: "MISSING_DIRECTION" });
}
{
  // 5. The template's cross-validation warnings come back.
  const pairs = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${Math.floor(i / 2)}`), groupName: "pair" });
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 3 }));
  const r = await pw.permutationTest(template, pairs, { numPermutations: 2 });
  const cv = await pw.crossValidate(template, pairs, {});
  same("permutationTest returns crossValidate's grouped-data warning", r.warnings, cv.warnings);
}
{
  // 6. Supplied row orders are bounded like drawn ones.
  const identity = cal.ids.map((_, i) => i);
  await fails("100001 supplied row orders", () => pw.permutationTest(() => 1, cal, { direction: "minimize", permutations: Array.from({ length: 100001 }, () => identity) }), { code: "INVALID_OPTION" });
}
{
  // 7. A factory that changes its settings cannot rewrite the results.
  const r = await pw.gridSearch(
    (p) => {
      p.components = 9;
      return pw.pipeline(pw.snv(), pw.pls({ components: p.components }));
    },
    { components: [2, 3] },
    cal,
    { refit: false },
  );
  same("results keep the candidates' own settings", [r.results.map((row) => row.parameters), r.bestParameters], [[{ components: 2 }, { components: 3 }], { components: 2 }]);
  check("and keep them frozen", Object.isFrozen(r.results[0].parameters));
}

// recipe() validates its arguments with typed errors (no TypeError from study.role).
{
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 3 }));
  const window = [1100, 1600];
  const fittedTemplate = await template.fit(cal);
  for (const [what, options] of [
    ["recipe() without options", undefined],
    ['recipe() with study "beer"', { study: "beer", window, template }],
    ["recipe() with study [1, 2]", { study: [1, 2], window, template }],
    ["recipe() with study {}", { study: {}, window, template }],
    ["recipe() without a study", { window, template }],
    ["recipe() without a window", { study: cal, template }],
    ["recipe() with window [1100]", { study: cal, window: [1100], template }],
    ["recipe() with a fitted template", { study: cal, window, template: fittedTemplate }],
    ["recipe() with validation 5", { study: cal, window, template, validation: 5 }],
  ]) {
    await fails(what, () => pw.recipe(options), { code: "INVALID_OPTION" });
  }
  fittedTemplate.dispose();
  const r = pw.recipe({ study: cal, window, template });
  check("recipe() with a dataset, a window and a template still records the steps", r.schema === "patworks.recipe" && r.steps.length === 2 && r.input.window.from === 1100);
}

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall workflow checks passed");
process.exit(failures ? 1 : 0);
