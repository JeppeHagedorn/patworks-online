#!/usr/bin/env node
// The selection workflows of web/patworks.js end to end, through the built
// WebAssembly modules: pw.covSel / covSelSelector, recursivePLS /
// recursivePLSSelector, plsSelectionWorkflow, selectionStability,
// sampleParameters, randomSearch, nextReferenceSample, selectAssayBatch,
// screeningPlan and screenPLS, against
//   - the cases of PATworks' MATLAB tests
//     (tools/extract_selection_workflow_fixtures.py ->
//     crates/patworks-core/tests/fixtures/selection_workflows_patworks.json),
//     with their tolerances and error identifiers; the screens' checks run on
//     beer (the tests' spectra are MATLAB randn), and
//   - an independent NumPy / SciPy / ikpls recomputation on beer
//     (tools/make_selection_workflow_reference.py ->
//     selection_workflows_reference.json),
// then the per-fold refits of the new selector steps, screenPLS against
// pw.crossValidate, and the refusals.
//
//   node tools/check_selection_workflows.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const upstream = fixture("selection_workflows_patworks.json");
const reference = fixture("selection_workflows_reference.json");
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
  const a = Array.from(actual, num);
  const e = Array.from(expected, num);
  if (a.length !== e.length) return Infinity;
  let w = 0;
  for (let i = 0; i < e.length; i++) {
    if (Number.isNaN(e[i]) || Number.isNaN(a[i])) {
      if (!(Number.isNaN(e[i]) && Number.isNaN(a[i]))) return Infinity;
      continue;
    }
    if (e[i] === a[i]) continue;
    w = Math.max(w, Math.abs(a[i] - e[i]) / Math.max(1, Math.abs(e[i])));
  }
  return w;
};
const within = (what, actual, expected, limit) => {
  const w = worst(actual, expected);
  check(`${what}: max difference ${w.toExponential(2)} (limit ${limit.toExponential(0)})`, w <= limit);
  return w;
};
const same = (what, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(what, a === e, `got ${a.slice(0, 300)}\n         expected ${e.slice(0, 300)}`);
};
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
  check(`${what} refused${id ? ` (${id})` : code ? ` (${code})` : ""}`, ok, error ? `${error.code}: ${error.message}` : "no error");
};
/** A dataset from rows of numbers (columns of an axis 1..p unless given). */
const dataset = (rows, y, { axis, groups = null } = {}) => {
  const p = rows[0].length;
  return new pw.Dataset({
    name: "fixture",
    axis: Float64Array.from(axis ?? Array.from({ length: p }, (_, j) => j + 1)),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(rows.flat()),
    y: Float64Array.from(y),
    ids: y.map((_, i) => `R${i + 1}`),
    roles: y.map(() => "calibration"),
    sourceRows: y.map((_, i) => i),
    source: {},
    groups,
  });
};
const rowsOf = (d) => Array.from({ length: d.rows }, (_, i) => Array.from(d.X.subarray(i * d.cols, (i + 1) * d.cols)));
const withX = (d, X) => new pw.Dataset({ ...d, X: Float64Array.from(X.flat()) });
const snvRows = (d) => rowsOf(d).map((r) => {
  const m = r.reduce((t, v) => t + v, 0) / r.length;
  const s = Math.sqrt(r.reduce((t, v) => t + (v - m) ** 2, 0) / r.length);
  return r.map((v) => (v - m) / s);
});
const timings = [];
const timed = async (what, run) => {
  const t0 = performance.now();
  const out = await run();
  timings.push(`${what} ${(performance.now() - t0).toFixed(0)} ms`);
  return out;
};

// ================================================================ CovSel
console.log("CovSel: PATworks' tests (Hadamard design)");
for (const c of upstream.covSel) {
  const d = dataset(c.X, c.Y.map((r) => r[0]), { axis: c.axis });
  const run = () => pw.covSel(d, { ...c.options, responses: c.Y });
  if (c.error) {
    await fails(`PATworks ${c.name}`, run, { id: c.error });
    continue;
  }
  const r = await run();
  same(`PATworks ${c.name}: selection order ${JSON.stringify(c.expect.order)}`, r.selectionOrder, c.expect.order);
  if (c.expect.contributions) within(`PATworks ${c.name}: contributions`, r.contributions.flatMap((v) => Array.from(v)), c.expect.contributions.flat(), c.expect.tolerance);
  if (c.expect.responseScale) within(`PATworks ${c.name}: response scale std(Y)`, r.responseScale, c.expect.responseScale, c.expect.tolerance);
  if (c.expect.axisKept) same(`PATworks ${c.name}: kept axis`, Array.from(r.axis), c.expect.axisKept);
  if (c.expect.contributionZero) check(`PATworks ${c.name}: a zero weight contributes 0`, r.contributions[c.expect.contributionZero[0]][c.expect.contributionZero[1]] === 0);
}
{
  const c = upstream.covSel[0];
  // One response: H(:,2) + H(:,3), so both bands carry covariance.
  const d = dataset(c.X, c.Y.map((r) => r[0] + r[1]), { axis: c.axis });
  const fitted = await pw.pipeline(pw.covSelSelector({ topK: 2 }), pw.pls({ components: 1 })).fit(d);
  same("as a pipeline step (y = H(:,2) + H(:,3)): keeps columns 0 and 2, selectors give the order", [fitted.selectors[0].columns, fitted.selectors[0].selectionOrder], [[0, 2], [0, 2]]);
}

console.log("\nCovSel: independent reference (beer, least-squares projector)");
for (const c of reference.covSel) {
  const d = c.snv ? withX(cal, snvRows(cal)) : cal;
  const r = await pw.covSel(d, { ...c.options, responses: c.responses });
  same(`${c.name}: order (smallest relative gap to the runner-up ${c.expect.relativeGap.toExponential(1)})`, r.selectionOrder, c.expect.order);
  // Gram-Schmidt updates against a fresh least-squares projection on
  // collinear spectra: 1e-9 of the first step's contribution.
  const scale = Math.max(...c.expect.contributions[0]);
  const diff = Math.max(...r.contributions.flatMap((row, k) => Array.from(row, (v, j) => Math.abs(v - c.expect.contributions[k][j]) / scale)));
  check(`${c.name}: contributions within 1e-9 of the first step's (${diff.toExponential(2)})`, diff <= 1e-9);
  within(`${c.name}: response scale`, r.responseScale, c.expect.responseScale, 1e-14);
}

// ================================================================ rPLS
console.log("\nRecursivePLSSelector");
for (const c of upstream.recursivePLS) {
  const d = dataset(c.X, c.y);
  const run = () => pw.recursivePLS(d, c.options);
  if (c.error) {
    await fails(`PATworks ${c.name}`, run, { id: c.error });
    continue;
  }
  const r = await run();
  within(`PATworks ${c.name}: weight path [ones; w; w2/max(w2)]`, r.weightPath.flatMap((v) => Array.from(v)), c.expect.weightPath.flat(), c.expect.tolerance);
  same(`PATworks ${c.name}: support = last weights >= 0.1`, r.support, c.expect.support);
}
for (const c of reference.recursivePLS) {
  const d = c.snv ? withX(cal, snvRows(cal)) : cal;
  const r = await pw.recursivePLS(d, c.options);
  // Weights are in [0, 1]; IKPLS against NIPALS over up to 8 rounds.
  within(`reference ${c.name}: ${c.expect.weightPath.length - 1} rounds of weights`, r.weightPath.flatMap((v) => Array.from(v)), c.expect.weightPath.flat(), 1e-9);
  same(`reference ${c.name}: support (closest weight ${c.expect.thresholdMargin.toExponential(1)} from the threshold)`, r.support, c.expect.support);
  check(`reference ${c.name}: converged ${c.expect.converged}`, r.converged === c.expect.converged);
}

// ================================================================ fold refits
console.log("\nThe new selector steps are refitted in every training fold");
for (const [name, step] of [["covSelSelector({ topK: 12 })", pw.covSelSelector({ topK: 12 })], ["recursivePLSSelector({ maxIterations: 4 })", pw.recursivePLSSelector({ maxIterations: 4 })]]) {
  const template = pw.pipeline(pw.snv(), step, pw.pls({ components: 3 }));
  const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
  const manual = new Float64Array(cal.rows);
  for (let f = 0; f < 5; f++) {
    const train = [];
    const held = [];
    for (let i = 0; i < cal.rows; i++) (i % 5 === f ? held : train).push(i);
    const fitted = await template.fit(cal.take(train));
    const p = await fitted.predict(cal.take(held));
    held.forEach((i, k) => (manual[i] = p.values[k]));
  }
  within(`${name}: crossValidate equals fitting each training fold alone`, cv.predictions.values, manual, 1e-12);
}

// gridSearch and randomSearch take candidates with selector steps (through
// crossValidate's chain route), mixed with candidates without: each
// candidate's held-out predictions equal crossValidate's on the same folds.
{
  console.log("\ngridSearch and randomSearch over selector steps");
  const factory = (s) =>
    s.kind === "covsel" ? pw.pipeline(pw.snv(), pw.covSelSelector({ topK: s.k }), pw.pls({ components: 2 }))
      : s.kind === "rpls" ? pw.pipeline(pw.recursivePLSSelector({ maxIterations: s.k }), pw.pls({ components: 2 }))
        : s.kind === "fold" ? pw.pipeline(pw.foldPLSSelector({ method: "vip", supportModel: pw.pls({ components: 2 }), topK: s.k }), pw.pls({ components: 2 }))
          : pw.pipeline(pw.snv(), pw.pls({ components: s.k }));
  const candidates = [{ kind: "covsel", k: 5 }, { kind: "plain", k: 2 }, { kind: "rpls", k: 3 }, { kind: "covsel", k: 20 }, { kind: "fold", k: 30 }, { kind: "plain", k: 4 }];
  const split = { method: "venetian", folds: 5 };
  const search = await pw.gridSearch(factory, candidates, cal, split);
  same("gridSearch over selector and plain candidates: every candidate passes", search.results.map((r) => r.status), candidates.map(() => "passed"));
  const direct = [];
  for (const c of candidates) direct.push(await pw.crossValidate(factory(c), cal, split));
  within("gridSearch: each candidate's score is crossValidate's RMSECV", search.results.map((r) => r.score), direct.map((d) => d.rmse), 1e-12);
  within("gridSearch: the best candidate's held-out predictions are crossValidate's", search.bestCV.predictions.values, direct[search.bestIndex].predictions.values, 0);
  const random = await pw.randomSearch(factory, candidates, cal, { ...split, numCandidates: 3, seed: 7 });
  within("randomSearch over selector candidates: scores are crossValidate's", random.results.map((r) => r.score), random.candidateIndices.map((k) => direct[k].rmse), 1e-12);
  const refit = await random.bestEstimator.predict(cal);
  const alone = await (await factory(candidates[random.bestOriginalIndex]).fit(cal)).predict(cal);
  within("randomSearch: bestEstimator is the best candidate refitted on all rows", refit.values, alone.values, 0);
}

// permutationTest of a template with a selector step that reads the response:
// every shuffle refits the chain per training fold on the shuffled
// responses, so its statistics equal the function workflow's, which
// cross-validates a dataset holding the shuffled responses.
{
  console.log("\npermutationTest over selector steps");
  const cv = { method: "venetian", folds: 5 };
  for (const [name, template] of [
    ["covSelSelector", pw.pipeline(pw.snv(), pw.covSelSelector({ topK: 5 }), pw.pls({ components: 2 }))],
    ["recursivePLSSelector", pw.pipeline(pw.recursivePLSSelector({ maxIterations: 3 }), pw.pls({ components: 2 }))],
    ["foldPLSSelector", pw.pipeline(pw.foldPLSSelector({ method: "vip", supportModel: pw.pls({ components: 2 }), topK: 30 }), pw.pls({ components: 2 }))],
  ]) {
    const perm = await pw.permutationTest(template, cal, { cv, numPermutations: 3, seed: 11 });
    const workflow = async (d) => ({ score: (await pw.crossValidate(template, d, cv)).rmse, scoring: "rmse" });
    const alone = await pw.permutationTest(workflow, cal, { numPermutations: 3, seed: 11 });
    within(`permutationTest of a ${name} template: observed and shuffled RMSECV equal cross-validating each shuffled dataset`,
      [perm.observedStatistic, ...perm.nullStatistics], [alone.observedStatistic, ...alone.nullStatistics], 1e-12);
    check(`permutationTest of a ${name} template: scored by RMSE, minimized`, perm.scoring.toLowerCase() === "rmse" && perm.direction === "minimize", `${perm.scoring} ${perm.direction}`);
  }
}

// ================================================================ PLS selection
console.log("\nplsSelectionWorkflow");
for (const c of upstream.plsSelectionWorkflow) {
  if (c.error && !c.columns) {
    await fails(`PATworks ${c.name}`, () => pw.plsSelectionWorkflow(c.options), { id: c.error });
  } else if (c.error) {
    const d = dataset(rowsOf(cal).map((r) => r.slice(0, c.columns)), Array.from(cal.y));
    await fails(`PATworks ${c.name}`, () => pw.plsSelectionWorkflow(c.options)(d), { id: c.error });
  } else {
    const r = await pw.plsSelectionWorkflow(c.options)(cal);
    if (c.expect.selected) check(`PATworks ${c.name}: ${c.expect.selected} kept on beer`, r.selectedIndices.length === c.expect.selected);
    if (c.expect.meanSquare) {
      const ms = r.featureScores.reduce((t, v) => t + v * v, 0) / r.featureScores.length;
      check(`PATworks ${c.name}: mean(VIP^2) = 1 (${Math.abs(ms - 1).toExponential(1)}, limit 1e-10)`, Math.abs(ms - 1) <= c.expect.tolerance);
      same(`PATworks ${c.name}: support = VIP > 1`, r.supportMask, Array.from(r.featureScores, (v) => v > 1));
    }
  }
}
await fails("PATworks rejects Method=\"loadings\"", () => pw.plsSelectionWorkflow({ method: "loadings" }), { code: "INVALID_OPTION" });
await fails("PATworks rejects NumComponents=0", () => pw.plsSelectionWorkflow({ numComponents: 0 }), { code: "INVALID_OPTION" });
await fails("PATworks rejects Scale=1", () => pw.plsSelectionWorkflow({ scale: 1 }), { code: "INVALID_OPTION" });
for (const c of reference.plsSelectionWorkflow) {
  const r = await pw.plsSelectionWorkflow(c.options)(cal);
  // PATworksSelectionWorkflowTest's own tolerance: 1e-8 of the largest score.
  const scale = Math.max(...c.expect.scores.map(Math.abs));
  const diff = Math.max(...Array.from(r.featureScores, (v, j) => Math.abs(v - c.expect.scores[j]) / scale));
  check(`reference ${c.name}: scores within 1e-8 of the largest (${diff.toExponential(2)})`, diff <= 1e-8);
  same(`reference ${c.name}: selection (relative margin ${c.expect.relativeGap.toExponential(1)})`, r.supportMask, c.expect.support);
}

// ================================================================ stability
console.log("\nselectionStability");
const selectors = {
  // selected=logical([ismember(1,context.TrainIndices),ismember(4,context.TrainIndices),true]);
  fixedSelection: (_, c) => [c.trainIndices.includes(0), c.trainIndices.includes(3), true],
  // assert(... context.SampleWeights == TrainIndices, y == 100 + TrainIndices); selected=2;
  inspectContext: (train, c) => {
    if (!c.trainIndices.every((r, k) => c.weights[k] === r + 1 && train.y[k] === 101 + r)) throw new Error("context does not match the rows");
    return [1];
  },
  // [~,selected]=max(var(X,0,1));
  largestVariance: (train) => {
    let best = 0;
    let bestVar = -Infinity;
    for (let j = 0; j < train.cols; j++) {
      const v = Array.from({ length: train.rows }, (_, i) => train.X[i * train.cols + j]);
      const m = v.reduce((t, x) => t + x, 0) / v.length;
      const s = v.reduce((t, x) => t + (x - m) ** 2, 0) / (v.length - 1);
      if (s > bestVar) [best, bestVar] = [j, s];
    }
    return [best];
  },
  allFeatures: (train) => Array(train.cols).fill(true),
  noFeatures: (train) => Array(train.cols).fill(false),
  badSupport: () => [true, false, true],
  sometimesFails: (_, c) => {
    if (c.trainIndices.includes(3)) throw Object.assign(new Error("Controlled resample failure."), { details: { id: "patworks:test:RejectedResample" } });
    return [0];
  },
  randomError: () => {
    throw Object.assign(new Error("Controlled random callback failure."), { details: { id: "patworks:test:RandomError" } });
  },
};
for (const c of upstream.selectionStability) {
  const d = dataset(c.X, c.y, { axis: c.axis, groups: c.groups ? c.groups.map(String) : null });
  const options = { ...c.options, ...(c.weights ? { weights: c.weights } : {}), ...(c.groups ? { groups: true } : {}) };
  const run = () => pw.selectionStability(selectors[c.selector.name], d, options);
  if (c.error) {
    await fails(`PATworks ${c.name}`, run, { id: c.error });
    continue;
  }
  const r = await run();
  const e = c.expect;
  if (e.supports) same(`PATworks ${c.name}: supports`, r.supports.map((m) => Array.from(m)), e.supports);
  if (e.frequency) within(`PATworks ${c.name}: selection frequency`, r.selectionFrequency, e.frequency, e.tolerance ?? 0);
  if (e.meanJaccard !== undefined) within(`PATworks ${c.name}: mean pairwise Jaccard`, [r.meanPairwiseJaccard], [e.meanJaccard], e.tolerance ?? 0);
  if (e.stable) same(`PATworks ${c.name}: stable indices`, r.stableIndices, e.stable);
  if (e.successful !== undefined) check(`PATworks ${c.name}: ${e.successful} successful`, r.successfulResamples === e.successful);
  if (e.trainIndices) same(`PATworks ${c.name}: train indices`, r.trainIndices, e.trainIndices);
  if (e.valid) same(`PATworks ${c.name}: valid resamples`, r.validResamples, e.valid);
  if (e.failure1) check(`PATworks ${c.name}: failure identifier`, r.failures[1].identifier === e.failure1);
  if (e.sameSupports) {
    const again = await pw.selectionStability(selectors[c.selector.name], dataset(c.X2, c.y), options);
    same(`PATworks ${c.name}: unseen rows cannot change the selection`, again.supports.map((m) => Array.from(m)), r.supports.map((m) => Array.from(m)));
  }
  if (e.groupsPerResample) {
    const g = c.groups;
    const whole = r.trainIndices.every((rows) => {
      const kept = new Set(rows.map((i) => g[i]));
      return kept.size === e.groupsPerResample && rows.length === g.filter((x) => kept.has(x)).length;
    });
    check(`PATworks ${c.name}: every subsample holds ${e.groupsPerResample} whole groups`, whole);
    const again = await run();
    same(`PATworks ${c.name}: reproducible`, again.trainIndices, r.trainIndices);
  }
}
{
  const ref = reference.selectionStability;
  const sel = pw.plsSelectionWorkflow(ref.workflow);
  const r = await timed("selectionStability (15 subsamples of beer, VIP top 40)", () => pw.selectionStability(sel, cal, { numResamples: ref.numResamples, seed: ref.seed, bandGroups: ref.bands }));
  same("reference: the subsamples (first 30 of argsort(rand(1, 40)), ascending)", r.trainIndices, ref.expect.trainIndices);
  same(`reference: every selection (smallest top-40 margin ${ref.expect.minRelativeGap.toExponential(1)})`, r.supports.map((m) => Array.from(m, Boolean)), ref.expect.supports);
  within("reference: frequencies", r.selectionFrequency, ref.expect.frequency, 1e-15);
  within("reference: Jaccard matrix", r.pairwiseJaccard.flatMap((v) => Array.from(v)), ref.expect.jaccard.flat(), 1e-15);
  within("reference: mean Jaccard and Nogueira's stability", [r.meanPairwiseJaccard, r.chanceAdjustedStability], [ref.expect.meanJaccard, ref.expect.chanceAdjusted], 1e-14);
  within("reference: band frequencies and their stability", [...r.bands.map((b) => b.selectionFrequency), r.bandChanceAdjustedStability], [...ref.expect.bandFrequency, ref.expect.bandChanceAdjusted], 1e-14);
}

// ================================================================ draws
console.log("\nsampleParameters and randomSearch");
const valuesOf = (list, key) => list.map((s) => s[key]);
for (const c of upstream.sampleParameters) {
  const run = () => pw.sampleParameters(c.descriptors, { numCandidates: c.numCandidates, seed: c.seed });
  if (c.kind === "error") {
    await fails(`PATworks ${c.name}`, run, { id: c.error });
  } else if (c.kind === "replay") {
    const first = await run();
    const again = await run();
    const other = await pw.sampleParameters(c.descriptors, { numCandidates: c.numCandidates, seed: c.otherSeed });
    check(`PATworks ${c.name}: same seed, same draws; another seed, others; ${c.numCandidates} settings`, JSON.stringify(first) === JSON.stringify(again) && JSON.stringify(first) !== JSON.stringify(other) && first.length === c.numCandidates);
  } else if (c.kind === "ranges") {
    const a = await run();
    const comps = valuesOf(a, "Components");
    const lambda = valuesOf(a, "Lambda");
    const shift = valuesOf(a, "Shift");
    const meanLog = lambda.reduce((t, v) => t + Math.log10(v), 0) / lambda.length;
    check(`PATworks ${c.name}: integers 1..4 all drawn, bounds kept, |mean(log10(lambda))| = ${Math.abs(meanLog).toFixed(3)} < 0.3`,
      comps.every((v) => Number.isInteger(v) && v >= 1 && v <= 4) && JSON.stringify([...new Set(comps)].sort()) === "[1,2,3,4]" &&
      lambda.every((v) => v >= 1e-3 && v <= 1e3) && shift.every((v) => v >= -2 && v <= 3) && a.every((s) => ["a", "b"].includes(s.Scheme)) && Math.abs(meanLog) < 0.3);
  } else if (c.kind === "objects") {
    const a = await run();
    same(`PATworks ${c.name}: both settings objects drawn`, [...new Set(a.map((s) => s.Settings.Window))].sort((x, y) => x - y), [7, 11]);
  } else if (c.kind === "search") {
    const candidates = await run();
    const d = dataset(c.X, c.y);
    const result = await pw.gridSearch((s) => pw.pipeline(pw.pls({ components: s.Components })), candidates, d, { method: "venetian", folds: c.folds });
    check(`PATworks ${c.name}: every sampled setting passes, best RMSECV ${result.bestScore.toExponential(1)} < 1e-10`, result.results.every((r) => r.status === "passed") && result.bestScore < c.expect.bestScoreBelow && result.bestEstimator !== null);
  }
}
for (const c of reference.draws.sampleParameters) {
  const a = await pw.sampleParameters(c.descriptors, { numCandidates: c.numCandidates, seed: c.seed });
  // MATLAB's rand stream is NumPy's RandomState: integers and categories
  // exactly; exp/log of the log-uniform setting to an ulp.
  same(`reference ${c.numCandidates} settings from seed ${c.seed}: integers and categories`, a.map((s) => [s.Components, s.Scheme]), c.expect.map((s) => [s.Components, s.Scheme]));
  within(`reference ${c.numCandidates} settings from seed ${c.seed}: uniform and log-uniform values`, a.flatMap((s) => [s.Shift, s.Lambda]), c.expect.flatMap((s) => [s.Shift, s.Lambda]), 1e-15);
}
for (const c of reference.draws.randomSearch) {
  const d = dataset(rowsOf(cal).map((r) => r.slice(0, 50)), Array.from(cal.y));
  const candidates = Array.from({ length: c.n }, (_, k) => ({ components: (k % 3) + 1 }));
  const r = await pw.randomSearch((s) => pw.pipeline(pw.pls({ components: s.components })), candidates, d, { numCandidates: c.k, seed: c.seed, refit: false });
  same(`reference: ${c.k} of ${c.n} candidates from seed ${c.seed}`, r.candidateIndices, c.expect);
}
for (const c of upstream.randomSearch) {
  const d = dataset(c.X, c.y);
  const factory = (s) => pw.pipeline(pw.meanCenter(), pw.pls({ components: s.Components }));
  const candidates = c.components.map((Components) => ({ Components }));
  const run = () => pw.randomSearch(factory, candidates, d, { ...c.options, method: "venetian", folds: c.folds });
  if (c.error) {
    await fails(`PATworks ${c.name}`, run, { id: c.error });
    continue;
  }
  const first = await run();
  const second = await run();
  check(`PATworks ${c.name}: reproducible, ${new Set(first.candidateIndices).size} distinct, bestOriginalIndex = candidateIndices(bestIndex), equal scores`,
    JSON.stringify(first.candidateIndices) === JSON.stringify(second.candidateIndices) && new Set(first.candidateIndices).size === 3 &&
    first.bestOriginalIndex === first.candidateIndices[first.bestIndex] && first.results.every((row, k) => row.meanScore === second.results[k].meanScore));
}
for (const c of reference.draws.stabilityResamples) {
  const n = c.units.length;
  const groups = c.units.every((u, i) => u === i) ? null : c.units.map((u) => `G${u}`);
  const d = dataset(Array.from({ length: n }, (_, i) => [i, 1]), Array.from({ length: n }, (_, i) => i), { groups });
  const r = await pw.selectionStability(selectors.allFeatures, d, { numResamples: c.numResamples, sampleFraction: c.sampleFraction, seed: c.seed, groups: groups !== null });
  same(`reference: ${c.numResamples} subsamples of ${Math.max(...c.units) + 1} units (fraction ${c.sampleFraction}, seed ${c.seed})`, r.trainIndices, c.expect);
}

// ================================================================ acquisition
console.log("\nnextReferenceSample");
for (const c of upstream.nextReferenceSample) {
  if (c.plsQueries) {
    const q = c.plsQueries;
    const fitLine = async (X, y, pool) => {
      const fitted = await pw.pipeline(pw.pls({ components: 1 })).fit(dataset(X.map((v) => [v]), y));
      return (await fitted.predict(dataset(pool.map((v) => [v]), pool.map(() => 0)))).values;
    };
    const first = await pw.nextReferenceSample(q.X, q.y, q.pool, await fitLine(q.X, q.y, q.pool));
    const X2 = [...q.X, q.pool[first.rows[0]]];
    const y2 = [...q.y, q.assayed];
    const pool2 = q.pool.filter((_, i) => i !== first.rows[0]);
    const next = await pw.nextReferenceSample(X2, y2, pool2, await fitLine(X2, y2, pool2));
    check(`PATworks ${c.name}: first ${first.rows[0]} (expected ${c.expect.first}), then the candidate at ${pool2[next.rows[0]]}`, first.rows[0] === c.expect.first && pool2[next.rows[0]] === c.expect.nextValue);
    continue;
  }
  const [xc, yc, xp, pp] = c.args.map((a) => a.map(num));
  const run = () => pw.nextReferenceSample(xc, yc, xp, pp, c.options);
  if (c.error) {
    await fails(`PATworks ${c.name}`, run, { id: c.error });
    continue;
  }
  const r = await run();
  const e = c.expect;
  same(`PATworks ${c.name}: rows ${JSON.stringify(e.rows)}`, r.rows, e.rows);
  if (e.poolUnit) same(`PATworks ${c.name}: ranking order`, r.ranking.map((x) => x.poolUnit), e.poolUnit);
  if (e.score) same(`PATworks ${c.name}: scores`, r.ranking.map((x) => x.score), e.score);
  if (e.limiting) same(`PATworks ${c.name}: limiting calibration`, r.ranking.map((x) => x.limitingCalibrationId), e.limiting);
  if (e.productIsScore) check(`PATworks ${c.name}: score = predictor x response distance`, r.ranking.every((x) => x.predictorDistance * x.responseDistance === x.score));
  if (e.selectedId) check(`PATworks ${c.name}: selected ${e.selectedId}`, r.selectedId === e.selectedId);
  if (e.scanCount) same(`PATworks ${c.name}: scan counts`, r.ranking.map((x) => x.scanCount), e.scanCount);
  if (e.predicted) same(`PATworks ${c.name}: specimen predictions`, r.ranking.map((x) => x.predicted), e.predicted);
  if (e.limitingId) same(`PATworks ${c.name}: limiting specimen ids`, r.ranking.map((x) => x.limitingCalibrationId), e.limitingId);
  if (e.specimenId) same(`PATworks ${c.name}: specimen ids`, r.ranking.map((x) => x.specimenId), e.specimenId);
  if (e.topTieCount) check(`PATworks ${c.name}: ${e.topTieCount} tied at the top`, r.topTieCount === e.topTieCount);
}
{
  const a = reference.nextReferenceSample;
  for (const c of a.cases) {
    const r = await pw.nextReferenceSample(a.xCal, Array.from(cal.y), a.xPool, a.predicted, { method: c.method, ...(c.poolGroups ? { poolGroups: c.poolGroups, calibrationGroups: c.calibrationGroups } : {}) });
    same(`reference ${c.name}: chosen rows and ranking order`, [r.rows, r.ranking.map((x) => x.poolUnit)], [c.expect.rows, c.expect.poolUnit]);
    same(`reference ${c.name}: limiting calibration specimens and scan counts`, [r.ranking.map((x) => (c.calibrationGroups ? c.calibrationGroups.indexOf(x.limitingCalibrationId) : x.limitingCalibrationId)), r.ranking.map((x) => x.scanCount)], [c.expect.limiting, c.expect.scanCount]);
    // The scaled norm of spectralDistance against numpy.linalg.norm.
    within(`reference ${c.name}: scores, distances and specimen predictions`, r.ranking.flatMap((x) => [x.score, x.predictorDistance, x.responseDistance, x.predicted]), c.expect.score.flatMap((s, k) => [s, c.expect.predictorDistance[k], c.expect.responseDistance[k], c.expect.predicted[k]]), 1e-13);
  }
}

console.log("\nselectAssayBatch");
for (const c of upstream.selectAssayBatch) {
  const d = dataset(c.X, c.y);
  const r = await pw.selectAssayBatch(d, c.pool, c.ids, c.options);
  check(`PATworks ${c.name}: ${new Set(r.ids).size} distinct specimens, ${r.ranking.length} ranking rows, chosen ids ranked`, new Set(r.ids).size === c.expect.distinct && r.ranking.length === c.expect.rankingRows && r.ids.every((id) => r.ranking.some((x) => x.id === id)));
}
await fails("PATworks: a batch larger than the specimens", () => pw.selectAssayBatch(dataset(upstream.selectAssayBatch[0].X, upstream.selectAssayBatch[0].y), upstream.selectAssayBatch[0].pool, ["A", "A", "B", "C"], { batchSize: 4 }), { id: "patworks:modelSelection:Size" });
await fails("PATworks: one id per candidate", () => pw.selectAssayBatch(dataset(upstream.selectAssayBatch[0].X, upstream.selectAssayBatch[0].y), upstream.selectAssayBatch[0].pool, ["A", "B"]), { id: "patworks:modelSelection:Pool" });
for (const c of reference.selectAssayBatch) {
  const calibration = c.snv ? withX(cal, snvRows(cal)) : cal;
  const pool = c.snv ? withX(test, snvRows(test)) : test;
  const r = await pw.selectAssayBatch(calibration, pool, c.ids, { batchSize: c.batchSize, ...(c.noise ? { noise: c.noise } : {}) });
  same(`reference ${c.name}: chosen specimens, clusters, selection`, [r.ids, r.ranking.map((x) => x.cluster), r.ranking.map((x) => x.selected)], [c.expect.ids, c.expect.cluster, c.expect.selected]);
  // Squared distances by |a|^2 + |b|^2 - 2 a.b (PATworks) against explicit
  // differences: cancellation of about eps |x|^2 / d^2.
  within(`reference ${c.name}: predictive variances and silhouettes`, r.ranking.flatMap((x) => [x.predictiveVariance, x.silhouette]), c.expect.predictiveVariance.flatMap((v, k) => [v, c.expect.silhouette[k]]), 1e-9);
}

// ================================================================ plans
console.log("\nscreeningPlan");
{
  const P = upstream.screening;
  const named = pw.screeningPlan({ Smoothing: [null, pw.stepGrid(pw.savgol, { window: [7, 11], polyOrder: 2, derivative: 1 })], Scatter: [null, pw.snv(), pw.msc()] });
  check(`PATworks named stages: ${named.length} rows (expected ${P.named.rows})`, named.length === P.named.rows);
  same("PATworks named stages: Scatter labels in option order", named.stageLabels.Scatter, P.named.scatterLabels);
  same("PATworks named stages: grid order, the first stage fastest", named.slice(0, 3).map((r) => r.Smoothing), P.named.smoothingFirst3);
  same("PATworks named stages: recipes of rows 0 and 4", [named[0].recipe, named[4].recipe], [P.named.recipe0, P.named.recipe4]);
  same("PATworks named stages: steps of row 5 (stage order, the window-11 filter and SNV)", [Object.keys(named[5].steps), named[5].steps.Smoothing.window, named[5].steps.Scatter.op], [["Smoothing", "Scatter"], P.named.row5Window, "snv"]);
  const cellPlan = pw.screeningPlan([[null, pw.snv()], [pw.meanCenter()]]);
  same("PATworks a list of stages is named stage1, stage2", [Object.keys(cellPlan[0]).slice(0, 2), cellPlan.length], [["stage1", "stage2"], P.named.cellRows]);

  const stages = { Smoothing: [null, pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), pw.savgol({ window: 9, polyOrder: 2, derivative: 2 })], Scatter: [null, pw.snv(), pw.snv()], Scaling: [pw.meanCenter(), pw.standardScale()] };
  check(`PATworks the repeated SNV is listed once: ${pw.screeningPlan(stages).length} rows`, pw.screeningPlan(stages).length === P.exclude.full);
  const byLabel = pw.screeningPlan(stages, { exclude: (c) => c.Scatter === "None" && c.Scaling === "AutoScale" });
  check(`PATworks exclude by label: ${byLabel.length} rows`, byLabel.length === P.exclude.byLabel && !byLabel.some((r) => r.Scatter === "None" && r.Scaling === "AutoScale"));
  const bySetting = pw.screeningPlan(stages, { exclude: (c, s) => s.Smoothing !== null && s.Smoothing.derivative === 2 });
  check(`PATworks exclude by setting: ${bySetting.length} rows`, bySetting.length === P.exclude.bySetting && !bySetting.some((r) => r.recipe.includes("D=2")));
  const namedLabels = pw.screeningPlan(stages, { labels: { Smoothing: ["none", "d1", "d2"] } });
  same("PATworks given labels", [namedLabels.stageLabels.Smoothing, namedLabels.find((r) => r.Smoothing === "d2" && r.Scatter === "SNV" && r.Scaling === "MeanCenter").recipe], [["none", "d1", "d2"], P.exclude.namedRecipe]);
  const suffixed = pw.screeningPlan([[pw.foldPLSSelector({ supportModel: pw.pls({ components: 2 }) }), pw.foldPLSSelector({ supportModel: pw.pls({ components: 3 }) })]]);
  same("PATworks different steps with one generated label get a suffix", suffixed.stageLabels.stage1, P.exclude.suffixed);

  const sg = pw.stepGrid(pw.savgol, { window: [5, 7, 9, 11, 13, 15], polyOrder: 2, derivative: [0, 1, 2] });
  const errorRuns = {
    reserved: () => pw.screeningPlan({ RMSECV: [null, pw.snv()] }),
    labelCount: () => pw.screeningPlan([[null, pw.snv()]], { labels: [["a", "b", "c"]] }),
    duplicateLabel: () => pw.screeningPlan([[pw.snv(), pw.msc()]], { labels: [["a", "a"]] }),
    emptyPlan: () => pw.screeningPlan([[null, pw.snv()]], { exclude: () => true }),
    badExclude: () => pw.screeningPlan([[null, pw.snv()]], { exclude: 1 }),
    maxPipelines: () => pw.screeningPlan([sg, sg], { maxPipelines: 10 }),
    fittedTemplate: async () => pw.screeningPlan([[null, await pw.pipeline(pw.msc(), pw.pls({ components: 1 })).fit(cal)]]),
  };
  for (const c of P.errors) await fails(`PATworks plan error ${c.case}`, errorRuns[c.case], { id: c.error });
  await pw.loadExtras();
  const a = pw.screeningPlan([sg, sg], { mode: "random", numPipelines: P.random.rows, seed: P.random.seed });
  const b = pw.screeningPlan([sg, sg], { mode: "random", numPipelines: P.random.rows, seed: P.random.seed });
  check(`PATworks random plans: ${a.length} distinct rows, reproducible`, a.length === P.random.rows && new Set(a.map((r) => r.recipe)).size === P.random.rows && JSON.stringify(a.map((r) => r.recipe)) === JSON.stringify(b.map((r) => r.recipe)));
  same("an empty stage means skip; one that flattens to nothing is refused", [pw.screeningPlan({ a: [], b: [pw.snv()] }).map((r) => r.recipe)], [["SNV"]]);
  await fails("a stage of only empty lists", () => pw.screeningPlan({ a: [[]] }), { id: "patworks:modelSelection:EmptyStage" });
  // describeScreeningStep labels a logical Features "IndexSel" (isnumeric
  // fails), numeric runs "Interval[...]".
  const mask = Array.from({ length: 10 }, (_, j) => j >= 3 && j <= 5);
  same("labels: IndexSelector of a boolean mask is IndexSel, of contiguous indices Interval, of others IndexSel(n vars)",
    [pw.screeningPlan([[pw.selectFeatures({ features: mask })]])[0].stage1, pw.screeningPlan([[pw.selectFeatures({ features: [3, 4, 5] })]])[0].stage1, pw.screeningPlan([[pw.selectFeatures({ features: [3, 5] })]])[0].stage1],
    ["IndexSel", "Interval[3:5]", "IndexSel(2 vars)"]);
  same("labels: CovSel(5) is a selection", [pw.screeningPlan([[pw.covSelSelector({ topK: 5 })]])[0].stage1], ["CovSel(5)"]);
}

// ================================================================ screens
console.log("\nscreenPLS: PATworks' screen checks, on beer");
const rmsecvOf = async (pipeline, split) => (await pw.crossValidate(pipeline, cal, split)).rmse;
{
  const split = { method: "venetian", folds: 4 };
  const stages = { Smoothing: [null, pw.savgol({ window: 7, polyOrder: 2, derivative: 1 })], Scatter: [null, pw.snv(), pw.msc()], Scaling: [pw.meanCenter(), pw.standardScale()] };
  const res = await timed("screenPLS 12 pipelines x 3 LV (beer, 4 folds)", () => pw.screenPLS(stages, [1, 2, 3], cal, split));
  check(`namedScreen: ${res.numPipelines} pipelines (expected 12)`, res.numPipelines === 12);
  same("namedScreen: the first columns", Object.keys(res.models[0]).slice(0, 6), ["modelId", "pipelineId", "Smoothing", "Scatter", "Scaling", "recipe"]);
  check("namedScreen: the summary warns that the best score is optimistic", res.summary.includes("nestedValidate"));
  let w = 0;
  for (const id of [0, 7, 19, 35]) {
    const row = res.models[id];
    const steps = Object.values(res.plan[row.pipelineId].steps).filter((s) => s !== null);
    const cv = await rmsecvOf(pw.pipeline(...steps, pw.pls({ components: row.numComponents })), split);
    w = Math.max(w, Math.abs(row.rmsecv - cv) / cv);
  }
  check(`namedScreen: RMSECV of models 0, 7, 19, 35 equals crossValidate's pooled RMSE (${w.toExponential(1)}, limit 1e-12)`, w <= 1e-12);

  const scatter = [pw.snv(), pw.msc()];
  const windows = pw.intervalSteps(cal, { width: 300 });
  const first = pw.screeningPlan({ Scatter: scatter, Window: windows }, { axis: cal.axis }).map((r) => ({ ...r, Order: "scatter first" }));
  const second = pw.screeningPlan({ Window: windows, Scatter: scatter }, { axis: cal.axis }).map((r) => ({ ...r, Order: "window first" }));
  const plan = [...first, ...second];
  const ordered = await pw.screenPLS(plan, [1, 2], cal, split);
  check(`orders: ${ordered.numPipelines} pipelines with an Order column`, ordered.numPipelines === plan.length && ordered.models.every((m) => m.Order !== undefined));
  w = 0;
  for (const id of [0, 3, plan.length, 2 * plan.length - 1]) {
    const row = ordered.models[id];
    const p = plan[row.pipelineId];
    const steps = Object.values(p.steps).filter((s) => s !== null);
    check(`orders: model ${id} applies ${row.Order === "window first" ? "the window" : "scatter correction"} first`, (steps[0].op === "IndexSelector") === (row.Order === "window first"));
    w = Math.max(w, Math.abs(row.rmsecv - (await rmsecvOf(pw.pipeline(...steps, pw.pls({ components: row.numComponents })), split))) / row.rmsecv);
  }
  check(`orders: RMSECV equals crossValidate (${w.toExponential(1)}, limit 1e-12)`, w <= 1e-12);
  const sub = await pw.screenPLS(second, [1, 2], cal, split);
  check(`orders: an edited plan screens exactly its ${sub.numPipelines} rows`, sub.numPipelines === second.length && sub.models.every((m) => m.Order === "window first"));
  const drawn = await pw.screenPLS(plan, [1, 2], cal, { ...split, mode: "random", numPipelines: 3, seed: 4 });
  check(`orders: a random draw of 3 plan rows`, drawn.numPipelines === 3);
  const clash = plan.map((r, k) => (k === 0 ? { ...r, steps: { ...r.steps, Scatter: pw.vectorNormalize() } } : r));
  await fails("orders: one label for two steps", () => pw.screenPLS(clash, [1, 2], cal, split), { id: "patworks:modelSelection:AmbiguousPlanLabel" });
  await fails("orders: exclude given with a plan", () => pw.screenPLS(plan, [1, 2], cal, { ...split, exclude: () => false }), { id: "patworks:modelSelection:PlanOptions" });
}
{
  const split = { method: "venetian", folds: 5 };
  const stages = { Scatter: [null, pw.snv(), pw.msc()] };
  const fewest = await pw.screenPLS(stages, [1, 2, 3, 4, 5, 6], cal, { ...split, rmsecvTolerance: 0.5, maxRatio: 10 });
  const lowest = await pw.screenPLS(stages, [1, 2, 3, 4, 5, 6], cal, { ...split, rmsecvTolerance: 0.5, maxRatio: 10, choose: "lowest-rmsecv" });
  const sweet = fewest.models.filter((m) => m.inSweetSpot);
  const chosen = fewest.models[fewest.bestModelId];
  const minLV = Math.min(...sweet.map((m) => m.numComponents));
  check(`choose: fewest components picks ${chosen.numComponents} LV, the fewest in the sweet spot, with the lowest RMSECV there, rank 1`,
    chosen.numComponents === minLV && chosen.rmsecv === Math.min(...sweet.filter((m) => m.numComponents === minLV).map((m) => m.rmsecv)) && chosen.rank === 1);
  check("choose: lowest RMSECV picks the sweet spot's lowest, rank 1; same sweet spot", lowest.models[lowest.bestModelId].rmsecv === Math.min(...sweet.map((m) => m.rmsecv)) && lowest.models[lowest.bestModelId].rank === 1 && JSON.stringify(fewest.models.map((m) => m.inSweetSpot)) === JSON.stringify(lowest.models.map((m) => m.inSweetSpot)));
  check("choose: the refitted estimator has the chosen count", fewest.bestEstimator.components === chosen.numComponents);
  const se = await pw.screenPLS(stages, [1, 2, 3, 4, 5, 6], cal, { ...split, rmsecvTolerance: "1se" });
  const minRow = se.models[se.minRmsecvModelId];
  const cv = await pw.crossValidate(pw.pipeline(...Object.values(se.plan[minRow.pipelineId].steps).filter((s) => s !== null), pw.pls({ components: minRow.numComponents })), cal, split);
  const foldRmse = Array.from({ length: 5 }, (_, f) => {
    const rows = [...Array(cal.rows).keys()].filter((i) => i % 5 === f);
    return Math.sqrt(rows.reduce((t, i) => t + (cv.predictions.values[i] - cal.y[i]) ** 2, 0) / rows.length);
  });
  const mean = foldRmse.reduce((t, v) => t + v, 0) / 5;
  const expected = Math.sqrt(foldRmse.reduce((t, v) => t + (v - mean) ** 2, 0) / 4) / Math.sqrt(5);
  within("1se: standard error of the fold RMSEs (PATworks RelTol 1e-10)", [se.thresholds.rmsecvStandardError], [expected], 1e-10);
  within("1se: limit and tolerance (PATworks RelTol 1e-12)", [se.thresholds.rmsecvLimit, se.thresholds.rmsecvTolerance], [minRow.rmsecv + expected, expected / minRow.rmsecv], 1e-12);
  const inLimit = se.models.map((m) => m.status === "passed" && m.rmsecv <= se.thresholds.rmsecvLimit && m.ratio <= se.thresholds.maxRatio);
  if (inLimit.some(Boolean)) same("1se: the sweet spot is the models within the limit and ratio", se.models.map((m) => m.inSweetSpot), inLimit);
  else check("1se: no model meets the ratio, so the sweet spot is the Pareto models within the limit", se.models.every((m) => m.inSweetSpot === (m.isPareto && m.rmsecv <= se.thresholds.rmsecvLimit)));
  await fails("tolerance \"2se\"", () => pw.screenPLS(stages, [1, 2], cal, { rmsecvTolerance: "2se" }), { id: "patworks:modelSelection:InvalidRMSECVTolerance" });
}
{
  const split = { method: "venetian", folds: 4 };
  const selector = pw.intervalPLSSelector({ strategy: "single", width: 100, components: [1, 2], numFolds: 3 });
  const res = await timed("screenPLS with an interval PLS selector stage (4 pipelines x 2 LV)", () => pw.screenPLS({ Scatter: [null, pw.snv()], Wavelengths: [null, selector] }, [1, 2], cal, { ...split, labels: { Wavelengths: ["Full", "iPLS"] } }));
  same("interval selector: labels", res.stageLabels.Wavelengths, ["Full", "iPLS"]);
  let w = 0;
  for (const row of res.models.filter((m) => m.Wavelengths === "iPLS")) {
    const steps = Object.values(res.plan[row.pipelineId].steps).filter((s) => s !== null);
    w = Math.max(w, Math.abs(row.rmsecv - (await rmsecvOf(pw.pipeline(...steps, pw.pls({ components: row.numComponents })), split))) / row.rmsecv);
  }
  check(`interval selector: refitted per fold, RMSECV equals crossValidate (${w.toExponential(1)})`, w <= 1e-12);
  const covsel = await pw.screenPLS({ Wavelengths: [null, pw.covSelSelector({ topK: 5 })] }, [1, 2], cal, split);
  check("CovSel stage: labelled CovSel(5), every model passes", covsel.stageLabels.Wavelengths.includes("CovSel(5)") && covsel.models.every((m) => m.status === "passed"));
  const emptyStages = { Scatter: [null, pw.snv()], Wavelengths: [null, pw.foldPLSSelector({ method: "sr", threshold: 1e6 })] };
  const empty = await pw.screenPLS(emptyStages, [1, 2], cal, { ...split, labels: { Wavelengths: ["Full", "SR"] } });
  check("empty selection: its pipelines fail with NoVariablesSelected, the others pass",
    empty.models.every((m) => (m.Wavelengths === "SR" ? m.status === "failed" && m.errorId === "patworks:modelSelection:NoVariablesSelected" : m.status === "passed")));
  {
    // errorAction "error" rethrows the first failure as it happens (runScreen
    // stops there), typed as its own error: SNV of one variable is flat.
    const flatStages = { a: [pw.selectFeatures({ features: [0] }), pw.selectFeatures({ features: [0, 1, 2] })], b: [pw.snv(), null] };
    const done = [];
    const error = await thrown(() => pw.screenPLS(flatStages, [1, 2], cal, { ...split, errorAction: "error", onProgress: (p) => p.stage === "pipeline" && done.push(p.done) }));
    check("errorAction \"error\": the screen stops at the first failing pipeline, which fails as FLAT_SPECTRUM with its PATworks id",
      error?.code === "FLAT_SPECTRUM" && error.details?.id === "patworks:preprocessing:FlatSpectrum" && JSON.stringify(done) === "[1]", `${error?.code} ${JSON.stringify(error?.details)}; progress ${JSON.stringify(done)}`);
  }
  await fails("empty selection with errorAction \"error\"", () => pw.screenPLS(emptyStages, [1, 2], cal, { ...split, errorAction: "error" }), { id: "patworks:modelSelection:NoVariablesSelected" });
}

console.log("\nscreenPLS: independent reference (beer, 5 venetian folds)");
const refStages = {
  scatter: [null, pw.snv(), pw.msc()],
  derivative: [null, pw.savgol({ window: 11, polyOrder: 2, derivative: 1 }), pw.savgol({ window: 15, polyOrder: 2, derivative: 2 })],
  scaling: [pw.meanCenter(), pw.standardScale()],
};
for (const c of reference.screenPLS) {
  const stages = c.stages === "scatter x selection" ? { scatter: [null, pw.snv()], selection: [null, pw.foldPLSSelector({ topK: 100 })] } : refStages;
  const options = { method: "venetian", folds: c.folds };
  if (c.options.choose) options.choose = c.options.choose;
  if (c.options.tolerance !== undefined) options.rmsecvTolerance = c.options.tolerance;
  if (c.options.max_ratio !== undefined) options.maxRatio = c.options.max_ratio;
  if (c.options.top_k !== undefined) options.topK = c.options.top_k;
  if (c.weighted) options.weights = c.weights;
  const res = await timed(`screenPLS ${c.name} (${c.recipes.length} pipelines x ${c.components.length} LV)`, () => pw.screenPLS(stages, c.components, cal, options));
  same(`${c.name}: recipes in grid order`, res.plan.map((r) => r.recipe), c.recipes);
  const e = c.expect.models;
  same(`${c.name}: status and component counts`, res.models.map((m) => [m.status, m.numComponents]), e.map((m) => [m.status, m.numComponents]));
  const keys = ["rmsec", "rmsecv", "ratio", "r2Cal", "r2CV", "biasCV", "sepCV", "syxCV", "slopeCV"];
  const passed = e.map((m, i) => (m.status === "passed" ? i : -1)).filter((i) => i >= 0);
  // IKPLS here and in ikpls, SciPy's Savitzky-Golay, MSC by lstsq: the
  // statistics agree to rounding; 1e-10 leaves room for biases near zero
  // (absolute below 1).
  within(`${c.name}: RMSEC, RMSECV, ratio, R², bias, SEP, Syx, slope of ${passed.length} models`, passed.flatMap((i) => keys.map((k) => res.models[i][k])), passed.flatMap((i) => keys.map((k) => e[i][k])), 1e-10);
  same(`${c.name}: variables kept`, passed.map((i) => res.models[i].numVariables), passed.map((i) => e[i].numVariables));
  same(`${c.name}: Pareto front, sweet spot and ranks`, res.models.map((m) => [m.isPareto, m.inSweetSpot, m.rank]), e.map((m) => [m.isPareto, m.inSweetSpot, m.rank]));
  same(`${c.name}: best model ${c.expect.best} and lowest-RMSECV model ${c.expect.minRmsecvModel}`, [res.bestModelId, res.minRmsecvModelId], [c.expect.best, c.expect.minRmsecvModel]);
  within(`${c.name}: RMSECV limit and tolerance`, [res.thresholds.rmsecvLimit, res.thresholds.rmsecvTolerance], [c.expect.limit, c.expect.tolerance], 1e-10);
  // std(foldRMSE, 'omitnan') / sqrt(nnz(isfinite(foldRMSE))): with weight on
  // one fold only, MATLAB's std of one value is 0, so the limit is the minimum.
  if (c.options.tolerance === "1se") within(`${c.name}: RMSECV standard error`, [res.thresholds.rmsecvStandardError], [c.expect.standardError], 1e-10);
  // runScreen.m: unique([ranked(1:min(TopK, end)); find(isPareto)], 'stable').
  same(`${c.name}: elite pool of the top ${c.options.top_k ?? 25} ranked and the Pareto models (${c.expect.eliteIds.length} ids, in order)`, Array.from(res.elitePool.modelIds), c.expect.eliteIds);
  check(`${c.name}: one support mask and one set of held-out predictions per elite model`, res.elitePool.supportMasks.length === c.expect.eliteIds.length && res.elitePool.outOfFoldPredictions.length === c.expect.eliteIds.length);
  if (c.stages === "scatter x selection") {
    const elite = res.elitePool;
    const modelsWithSelector = elite.modelIds.filter((id) => res.models[id].selection !== "None");
    check(`${c.name}: elite pool support masks are the calibration selections (${modelsWithSelector.length} with VIP top 100)`,
      modelsWithSelector.every((id) => elite.supportMasks[elite.modelIds.indexOf(id)].reduce((t, v) => t + v, 0) === 100 &&
        JSON.stringify([...elite.supportMasks[elite.modelIds.indexOf(id)].keys()].filter((j) => elite.supportMasks[elite.modelIds.indexOf(id)][j])) === JSON.stringify(e[id].support)));
  }
  const best = res.models[res.bestModelId];
  const refit = await res.bestEstimator.predict(test);
  const steps = Object.values(res.plan[best.pipelineId].steps).filter((s) => s !== null);
  const direct = await (await pw.pipeline(...steps, pw.pls({ components: best.numComponents })).fit(cal)).predict(test);
  within(`${c.name}: bestEstimator is the rank-1 pipeline refitted on all rows`, refit.values, direct.values, 0);
}

// ================================================================ refusals
console.log("\nRefusals");
await fails("duplicate component counts", () => pw.screenPLS({ s: [pw.snv()] }, [2, 2], cal), { id: "patworks:modelSelection:DuplicateComponents" });
await fails("components in modelOptions", () => pw.screenPLS({ s: [pw.snv()] }, [1, 2], cal, { modelOptions: { numComponents: 2 } }), { id: "patworks:modelSelection:PathModelOptions" });
await fails("a model as a stage option", () => pw.screenPLS({ s: [pw.pls({ components: 2 })] }, [1], cal), { id: "patworks:modelSelection:InvalidScreeningStep" });
await fails("an unknown option", () => pw.screenPLS({ s: [pw.snv()] }, [1], cal, { foo: 1 }), { code: "INVALID_OPTION" });
await fails("more LVs than any fold supports", async () => {
  const r = await pw.screenPLS({ s: [pw.selectFeatures({ features: [0, 1] })] }, [3], cal, { errorAction: "error" });
  return r;
}, { id: "patworks:regression:TooManyComponents" });
await fails("covSel: TopK above min(p, n - 1)", () => pw.covSel(cal, { topK: 40 }), { id: "patworks:featureSelection:CovSelRank" });
await fails("covSel: one weight per response", () => pw.covSel(cal, { responseWeights: [1, 2] }), { id: "patworks:featureSelection:CovSelWeights" });
await fails("recursivePLS: threshold above 1", () => pw.recursivePLS(cal, { threshold: 2 }), { code: "INVALID_OPTION" });
await fails("recursivePLS: more LVs than rows - 1", () => pw.recursivePLS(cal.take([0, 1, 2]), { numComponents: 3 }), { id: "patworks:featureSelection:Rank" });
await fails("selectionStability: indices beyond the variables", () => pw.selectionStability(() => [cal.cols], cal, { numResamples: 2 }), { id: "patworks:modelSelection:StabilitySupport" });
// Masks as Uint8Array (as this section returns them) are masks, not the
// indices {0, 1}; a 0/1 mask in a plain number array is ambiguous and is
// refused (MATLAB refuses a numeric 0/1 vector: values below 1).
{
  const cols = Array.from({ length: 10 }, (_, k) => 100 + k);
  const asBool = await pw.selectionStability(() => Array.from({ length: cal.cols }, (_, j) => j >= 100 && j < 110), cal, { numResamples: 3 });
  const asU8 = await pw.selectionStability(() => { const m = new Uint8Array(cal.cols); cols.forEach((j) => (m[j] = 1)); return m; }, cal, { numResamples: 3 });
  const asIdx = await pw.selectionStability(() => cols, cal, { numResamples: 3 });
  const asObj = await pw.selectionStability(() => { const m = new Uint8Array(cal.cols); cols.forEach((j) => (m[j] = 1)); return { supportMask: m }; }, cal, { numResamples: 3 });
  for (const [name, r] of [["Uint8Array mask", asU8], ["0-based indices", asIdx], ["{ supportMask: Uint8Array }", asObj]]) {
    same(`selectionStability: a ${name} reads as the boolean mask (stableIndices)`, Array.from(r.stableIndices), Array.from(asBool.stableIndices));
    same(`selectionStability: a ${name} reads as the boolean mask (selectedCounts)`, Array.from(r.selectedCounts), [10, 10, 10]);
  }
}
await fails("selectionStability: a 0/1 mask as a plain number array (ambiguous)", () => pw.selectionStability(() => Array.from({ length: cal.cols }, (_, j) => (j >= 100 && j < 110 ? 1 : 0)), cal, { numResamples: 2 }), { id: "patworks:modelSelection:StabilitySupport" });
{
  // supportMask: mask(unique(value)) = true, so a repeated index counts once.
  const repeated = await pw.selectionStability(() => [3, 5, 3, 5], cal, { numResamples: 2 });
  same("selectionStability: repeated indices count once, as PATworks' unique (selectedCounts, stableIndices)", [Array.from(repeated.selectedCounts), Array.from(repeated.stableIndices)], [[2, 2], [3, 5]]);
}
await fails("selectionStability: a plain number array of length p of only 1s (ambiguous)", () => pw.selectionStability(() => new Array(cal.cols).fill(1), cal, { numResamples: 2 }), { id: "patworks:modelSelection:StabilitySupport" });
await fails("randomSearch: more draws than candidates", () => pw.randomSearch(() => pw.pipeline(pw.pls({ components: 1 })), [{}, {}], cal, { numCandidates: 3 }), { id: "patworks:modelSelection:InvalidCandidateCount" });

console.log("\nWith the main line's selectors, filters, smoothers, regressors and workflows (merge of w7-workflows)");
{
  const P = (...s) => pw.pipeline(...s);
  const tryRun = async (run) => {
    try {
      return { value: await run() };
    } catch (error) {
      return { error };
    }
  };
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
  const external = Array.from({ length: 6 }, (_, i) => Array.from(test.X.subarray(i * test.cols, (i + 1) * test.cols)));
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${i % 8}`) });
  for (const [label, template, data] of [
    ["OSC, covSelSelector, PLS", P(pw.osc({ numComponents: 1 }), pw.covSelSelector({ topK: 20 }), pw.pls({ components: 3 })), cal],
    ["covSelSelector, EPO, PLS", P(pw.covSelSelector({ topK: 20 }), pw.epo({ xExternal: external }), pw.pls({ components: 3 })), cal],
    ["GLSW (grouped), recursivePLSSelector, PLS", P(pw.glsw({ mode: "grouped", alpha: 0.1 }), pw.recursivePLSSelector({ maxIterations: 3 }), pw.pls({ components: 3 })), grouped],
    ["CARSSelector (grouped), covSelSelector, PLS", P(pw.carsSelector({ numIterations: 10, groupField: "group" }), pw.covSelSelector({ topK: 2 }), pw.pls({ components: 2 })), grouped],
    ["SNIPBaseline, covSelSelector, huberPls", P(pw.snipBaseline({ maxHalfWidth: 40 }), pw.covSelSelector({ topK: 20 }), pw.huberPls({ components: 3 })), cal],
    ["recursivePLSSelector, knnRegression", P(pw.recursivePLSSelector({ maxIterations: 3 }), pw.knnRegression({ neighbors: 3 })), cal],
  ]) {
    const cv = await tryRun(() => pw.crossValidate(template, data, { method: "venetian", folds: 5 }));
    const by = cv.value ? await byFold(template, data) : null;
    check(`${label}: crossValidate = fit per fold + predict`, !!by && worst(cv.value.predictions.values, by) <= 1e-10, cv.error?.message ?? "differs");
  }
  const stability = await tryRun(() => pw.selectionStability(pw.plsSelectionWorkflow({ topK: 30 }), cal, { numResamples: 5 }));
  check("selectionStability of a plsSelectionWorkflow selector (the main line's chain binding)", !!stability.value, stability.error?.message);
  const screen = await tryRun(() => pw.screenPLS({ baseline: [null, pw.snipBaseline({ maxHalfWidth: 40 })], filter: [null, pw.osc({ numComponents: 1 })] }, [1, 2], cal, { method: "venetian", folds: 4 }));
  check("screenPLS with SNIPBaseline and OSC stages: every model passes", !!screen.value && screen.value.models.every((m) => Number.isFinite(m.rmsecv)), screen.error?.message);
  for (const [what, step] of [
    ["EPO", pw.epo({ xExternal: external })],
    ["GLSW (grouped)", pw.glsw({ mode: "grouped" })],
    ["CARSSelector (grouped)", pw.carsSelector({ numIterations: 10, groupField: "group" })],
  ]) {
    const design = { method: "venetian", folds: 4 };
    const screened = await tryRun(() => pw.screenPLS({ a: [null, step] }, [1, 2], grouped, design));
    const byCount = [];
    for (const components of [1, 2]) byCount.push((await pw.crossValidate(P(step, pw.pls({ components })), grouped, design)).rmsecv.at(-1));
    const apart = screened.value ? Math.max(...screened.value.models.slice(2).map((m, k) => Math.abs(m.rmsecv - byCount[k]))) : Infinity;
    check(`screenPLS with ${what}: the RMSECV of crossValidate at each count`, apart <= 1e-12, screened.error?.message ?? `difference ${apart}`);
  }
  for (const [what, run, code, names] of [
    ["a plsda() pipeline with covSelSelector", async () => P(pw.covSelSelector(), pw.plsda({ components: 2 })), "UNSUPPORTED_PIPELINE", ["CovSelSelector", "plsda()"]],
    ["bootstrapPLS with covSelSelector", () => pw.bootstrapPLS(P(pw.covSelSelector({ topK: 20 }), pw.pls({ components: 3 })), cal, { numBootstraps: 50 }), null, ["CovSelSelector"]],
    ["selectSamples with recursivePLSSelector", () => pw.selectSamples(cal, { count: 20, steps: [pw.recursivePLSSelector()] }), "INVALID_OPTION", ["RecursivePLSSelector", "learns from the reference values"]],
    ["batchMonitor with covSelSelector", async () => pw.batchMonitor({ preprocessing: [pw.covSelSelector()] }), "UNSUPPORTED_PIPELINE", ["CovSelSelector", "batchMonitor()"]],
  ]) {
    const r = await tryRun(run);
    check(`${what}: refused (${code ?? "typed"}) naming ${names.join(" and ")}`, r.error instanceof pw.PatworksError && (!code || r.error.code === code) && names.every((n) => r.error.message.includes(n)), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
  }
}

console.log(`\nTimings (WebAssembly under Node): ${timings.join("; ")}`);
console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll selection-workflow checks passed.");
process.exit(failures ? 1 : 0);
