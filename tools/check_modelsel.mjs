#!/usr/bin/env node
// The model-selection completions of web/patworks.js end to end, through the
// built WebAssembly modules: pw.makeSplits (every design), predefined
// foldIds and any design (`splits`) in crossValidate, plsPathSearch with a
// score tolerance, plsdaPathSearch with callbacks, partial splits, Groups
// and smoother candidates, nestedValidate's innerSplits and inner labels,
// screenPLS's groups and stepChain options, selectionStability's metadata,
// and summarizeWorkflow (with the wave-8 merge routes: GroupCenter in
// screenPLS and the diagnostics, fitted selectors refused), against
//   - the cases of PATworks' MATLAB tests (tools/extract_modelsel_fixtures.py
//     -> crates/patworks-core/tests/fixtures/modelsel_patworks.json), with
//     their error identifiers, exact designs and the demo's RMSEs, and
//   - an independent NumPy / ikpls recomputation
//     (tools/make_modelsel_reference.py -> modelsel_reference.json):
//     shuffled designs on MATLAB's mt19937ar stream, cross-validation of
//     designs that are not partitions, a path search with a tolerance, and
//     the demo's designs;
// then the agreement of the new routes with the existing ones.
//
//   node tools/check_modelsel.mjs
//
// Tolerances: designs are integers and compared exactly. RMSEs from PLS fits
// differ from ikpls (another PLS algorithm, other summation order) by
// rounding only: 1e-9 relative, PATworks' own RelTol for the demo's RMSEs
// against its NumPy reference. Scores computed by two routes of the port
// from the same predictions agree to 1e-12.
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { atStart, saidBy, without } from "./later_parts.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const upstream = fixture("modelsel_patworks.json");
const reference = fixture("modelsel_reference.json");
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");
const test = beer.role("test");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const rel = (a, b) => Math.abs(a - b) / Math.max(1, Math.abs(b));
const thrown = async (run) => {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
};
const nanify = (v) => (Array.isArray(v) ? v.map(nanify) : v === null ? NaN : v);
const options = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, nanify(v)]));
const dataset = (rows, y, extra = {}) => {
  const p = rows[0].length;
  return new pw.Dataset({
    name: "fixture",
    axis: Float64Array.from({ length: p }, (_, j) => j + 1),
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
    groups: null,
    ...extra,
  });
};
const tests = (design) => design.splits.map((s) => s.testIndices);
const t0 = performance.now();

console.log("makeSplits: PATworks' invalid settings");
for (const c of upstream.errors) {
  const error = await thrown(() => pw.makeSplits(c.n, options(c.options)));
  check(`${c.name}: ${c.id}`, error?.details?.id === c.id, error ? `${error.code}: ${error.message}` : "no error");
}

console.log("makeSplits: PATworks' exact designs");
for (const c of upstream.designs) {
  const d = await pw.makeSplits(c.n, options(c.options));
  let ok = true;
  const at = (map, get) => Object.entries(map ?? {}).every(([k, v]) => same(get(d.splits[Number(k)]), v));
  if (Array.isArray(c.tests)) ok &&= same(tests(d), c.tests);
  else ok &&= at(c.tests, (s) => s.testIndices);
  ok &&= at(c.trains, (s) => s.trainIndices);
  ok &&= at(c.gaps, (s) => s.gapIndices);
  if (c.testCounts) ok &&= same(d.testCounts, c.testCounts);
  if (c.repeats) ok &&= same(d.splits.map((s) => s.repeat), c.repeats) && same(d.splits.map((s) => s.fold), c.folds);
  if (c.sameAs) ok &&= same(tests(await pw.makeSplits(c.sameAs.n, c.sameAs.options)), tests(d));
  check(`${c.name}`, ok, JSON.stringify(tests(d)));
}

console.log("makeSplits: PATworks' structural checks");
for (const c of upstream.splitChecks) {
  let ok = true;
  if (c.kind === "seeds") {
    const [a, b, other] = await Promise.all(c.seeds.map((seed) => pw.makeSplits(c.n, { seed })));
    ok = same(a, b) && !same(a, other) && a.splits.length === c.count;
  } else {
    const d = await pw.makeSplits(c.n, options(c.options));
    const overlap = d.splits.every((s) => !s.trainIndices.some((i) => s.testIndices.includes(i)));
    ok &&= overlap;
    if (c.count) ok &&= d.splits.length === c.count;
    if (c.coverage) ok &&= d.testCounts.every((v) => v === c.coverage);
    if (c.testSize) ok &&= d.splits.every((s) => s.testIndices.length === c.testSize);
    const groups = c.options.groups;
    if (c.kind === "groups" || c.groups) {
      const g = groups ?? c.groups;
      ok &&= d.splits.every((s) => !s.trainIndices.some((i) => s.testIndices.some((j) => g[j] === g[i])));
      if (c.maxSpread) {
        const sizes = d.splits.map((s) => s.testIndices.length);
        ok &&= Math.max(...sizes) - Math.min(...sizes) <= c.maxSpread;
      }
      if (c.testGroups) ok &&= d.splits.every((s) => new Set(s.testIndices.map((i) => g[i])).size === c.testGroups && new Set(s.trainIndices.map((i) => g[i])).size === c.trainGroups);
    }
    if (c.kind === "classes") {
      const classes = [...new Set(c.labels)];
      ok &&= d.splits.every((s) => classes.every((k) => s.testIndices.filter((i) => c.labels[i] === k).length === c.testPerClass && s.trainIndices.filter((i) => c.labels[i] === k).length === c.trainPerClass));
    }
    if (c.kind === "locks") ok &&= Object.entries(c.lockedIn).every(([k, rows]) => rows.every((r) => d.splits[Number(k)].testIndices.includes(r))) && d.splits.every((s) => s.testIndices.length > 0);
  }
  check(c.name, ok);
}

console.log("makeSplits: the independent NumPy designs (MATLAB's mt19937ar stream)");
for (const c of reference.designs) {
  const d = await pw.makeSplits(c.n, c.options);
  const ok = same(d.splits.map((s) => [s.trainIndices, s.testIndices]), c.splits.map((s) => [s.train, s.test]));
  check(`${c.name}: the same ${c.splits.length} splits`, ok, JSON.stringify(tests(d).slice(0, 2)));
}

console.log("crossValidate of any design (PATworks' cases)");
for (const c of upstream.cases) {
  if (c.kind === "cvMasks") {
    const r = await pw.crossValidate(pw.pipeline(pw.pls({ components: c.components })), dataset(c.X, c.y), { splits: c.splits, scoring: "rmse" });
    check(c.name, r.isPartition === c.isPartition && same(r.testCounts, c.testCounts) && same(r.splits[0].testIndices, c.testIndices) && r.predictions === null);
  } else if (c.kind === "cvRepeated") {
    const d = dataset(c.X, c.y);
    const r = await pw.crossValidate(pw.pipeline(pw.pls({ components: c.components })), d, { splits: await pw.makeSplits(d.rows, c.design), scoring: "rmse" });
    check(c.name, !r.isPartition && same(r.testCounts, c.testCounts) && r.splitPredictions.length === c.splitPredictions && r.predictions === null);
  } else if (c.kind === "cvInvalid") {
    const d = dataset(c.X, c.y);
    for (const [name, split] of Object.entries(c.splits)) {
      const error = await thrown(() => pw.crossValidate(pw.pipeline(pw.pls({ components: c.components })), d, { splits: [split] }));
      check(`${c.name}, ${name}: ${c.id}`, error?.details?.id === c.id, error?.message ?? "no error");
    }
  } else if (c.kind === "textFolds") {
    const r = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), dataset(c.X, c.y), { foldIds: c.foldIds });
    check(c.name, same(r.foldIds.flatMap((f, i) => (f === 0 ? [i] : [])), c.fold0Test) && r.numFolds === 3);
  }
}

console.log("crossValidate of designs that are not partitions (NumPy, beer, PLS 4)");
for (const c of reference.cv) {
  const design = await pw.makeSplits(cal.rows, c.options);
  const r = await pw.crossValidate(pw.pipeline(pw.pls({ components: c.components })), cal, { splits: design });
  const pooled = r.isPartition ? r.rmse : r.pooledScore;
  const fold = r.isPartition ? null : r.foldScores;
  const worst = Math.max(rel(pooled, c.pooledRmse), ...(fold ? fold.map((v, k) => rel(v, c.foldRmse[k])) : [0]));
  check(`${c.name}: pooled RMSE ${pooled.toFixed(6)}, max difference ${worst.toExponential(2)} (limit 1e-9)`, worst <= 1e-9);
}

console.log("the demo's designs (PATworks' DemoNumbersTest and NumPy)");
{
  const c = upstream.cases.find((x) => x.kind === "demo");
  const r = reference.demo;
  const d = dataset(r.X, r.y);
  const locks = r.y.map((_, i) => (i === 0 ? 3 : 0));
  const blinds = await pw.makeSplits(d.rows, { method: "venetian", numFolds: 3, labels: r.material, groups: r.specimen, foldIds: locks });
  check("blinds: PATworks' test rows of every fold", same(blinds.splits.map((s) => s.testIndices.slice().sort((a, b) => a - b)), c.blindsTests));
  check("blinds: NumPy's design", same(blinds.splits.map((s) => s.testIndices), r.blinds.map((s) => s.test)));
  const cv = await pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), d, { foldIds: blinds.foldIds });
  const foldRmse = blinds.splits.map((s) => Math.sqrt(s.testIndices.reduce((t, i) => t + (cv.predictions.values[i] - r.y[i]) ** 2, 0) / s.testIndices.length));
  const meanFold = foldRmse.reduce((t, v) => t + v, 0) / 3;
  check(`blinds pooled RMSE ${cv.rmse} vs PATworks ${c.pooledRmse}: ${rel(cv.rmse, c.pooledRmse).toExponential(2)} (RelTol ${c.relTol})`, rel(cv.rmse, c.pooledRmse) <= c.relTol);
  check(`blinds mean fold RMSE vs PATworks: ${rel(meanFold, c.meanFoldRmse).toExponential(2)}`, rel(meanFold, c.meanFoldRmse) <= c.relTol);
  check("blinds pooled RMSE vs NumPy", rel(cv.rmse, r.pooledRmse) <= 1e-9);
  const forward = await pw.makeSplits(d.rows, { method: "group-time", groups: r.specimen, numFolds: 3, initialTrainSize: 5, testSize: 2, gap: 1 });
  check("forward windows: PATworks' training and test rows", same(forward.splits.map((s) => s.trainIndices), c.forwardTrains) && same(forward.splits.map((s) => s.testIndices), c.forwardTests));
  const fcv = await pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), d, { splits: forward });
  check(`forward pooled RMSE ${fcv.pooledScore} vs PATworks ${c.forwardRmse}: ${rel(fcv.pooledScore, c.forwardRmse).toExponential(2)}`, rel(fcv.pooledScore, c.forwardRmse) <= c.relTol && same(fcv.testCounts.filter((v) => v > 0).length, 12));
}

console.log("plsPathSearch");
{
  const p = reference.path;
  const r = await pw.plsPathSearch([[], [pw.snv()]], p.components, cal, { method: "venetian", folds: 5 });
  const worst = Math.max(...r.results.map((row, k) => rel(row.score, p.rows[k].rmsecv)));
  check(`RMSECV of 2 recipes x 5 counts vs NumPy: ${worst.toExponential(2)} (limit 1e-9)`, worst <= 1e-9);
  check("the optimal row", r.optimalIndex === p.optimalIndex && r.bestIndex === p.optimalIndex);
  const t = await pw.plsPathSearch([[], [pw.snv()]], p.components, cal, { method: "venetian", folds: 5, scoreTolerance: p.tolerance });
  check(`scoreTolerance ${p.tolerance}: the fewest components within it, refitted`, t.bestIndex === p.bestIndex && t.optimalIndex === p.optimalIndex && t.bestEstimator.components === p.rows[p.bestIndex].components && t.bestCV.score === t.bestScore);
  for (const c of upstream.cases) {
    const sub = cal.take([...Array(36).keys()]);
    if (c.kind === "toleranceTie") {
      const args = { foldIds: c.foldIds, scoring: () => 1, direction: "maximize", refit: false };
      const old = await pw.plsPathSearch([[]], c.components, sub, args);
      const simple = await pw.plsPathSearch([[]], c.components, sub, { ...args, scoreTolerance: 0 });
      check(`${c.name} (PATworks): first on ties without, fewest with tolerance 0`, old.bestNumComponents === c.withoutTolerance && simple.optimalIndex === c.optimalIndexWithZero && simple.bestNumComponents === 1);
    } else if (c.kind === "toleranceSimpler") {
      const r2 = await pw.plsPathSearch([[]], c.components, sub, { foldIds: c.foldIds, scoreTolerance: c.tolerance, scoring: "rmse", aggregation: "pooled" });
      const ordinary = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), sub, { foldIds: c.foldIds });
      check(`${c.name} (PATworks): ${r2.bestNumComponents} component, refitted, its CV that of crossValidate`, r2.bestNumComponents === c.bestNumComponents && r2.bestEstimator.components === 1 && rel(r2.bestScore, ordinary.rmse) <= 1e-12);
    } else if (c.kind === "pathR2") {
      const r3 = await pw.plsPathSearch([[]], c.components, dataset(c.X, c.y), { method: "loo", scoring: "r2", aggregation: "pooled" });
      check(`${c.name} (PATworks): best score 1 within ${c.tolerance}, ${c.bestNumComponents} components, fold scores undefined`, Math.abs(r3.bestScore - c.bestScore) <= c.tolerance && r3.bestNumComponents === c.bestNumComponents && r3.results.every((row) => Number.isNaN(row.meanScore)));
    }
  }
  const leak = await thrown(() => pw.plsPathSearch([[]], [1, 2], cal, { method: "venetian", folds: 5, groups: cal.ids.map((_, i) => Math.floor(i / 2)) }));
  check("groups split by a fold: GROUP_LEAKAGE (patworks:modelSelection:GroupLeakage)", leak?.code === "GROUP_LEAKAGE" && leak.details.id === "patworks:modelSelection:GroupLeakage");
}

console.log("plsdaPathSearch");
{
  for (const c of upstream.cases.filter((x) => x.kind.startsWith("plsda"))) {
    const d = dataset(c.X, c.y, { classes: c.y.map(String), className: "class" });
    if (c.kind === "plsdaPartial") {
      const r = await pw.plsdaPathSearch([[]], c.components, d, { splits: c.splits, refit: false });
      check(`${c.name} (PATworks): test counts, no out-of-fold predictions, no estimator`, !r.isPartition && same(r.testCounts, c.testCounts) && r.bestPredictions === null && r.bestEstimator === null && r.bestSplitPredictions.length === 2);
    } else if (c.kind === "plsdaInfeasible") {
      const design = await pw.makeSplits(d.rows, { ...c.design, labels: c.y });
      const r = await pw.plsdaPathSearch([[]], c.components, d, { foldIds: design.foldIds });
      const viaSplits = await pw.plsdaPathSearch([[]], c.components, d, { splits: design });
      check(`${c.name} (PATworks): status ${r.results.map((x) => x.status).join(", ")}`, same(r.results.map((x) => x.status), c.status) && r.results[1].errorId === c.errorId && same(viaSplits.results.map((x) => x.selectionScore), r.results.map((x) => x.selectionScore)));
    } else if (c.kind === "plsdaScoring") {
      const error = await thrown(() => pw.plsdaPathSearch([[]], c.components, d, { method: "venetian", folds: 3, scoring: c.scoring }));
      check(`${c.name} (PATworks): ${c.id}`, error?.message.includes(c.id));
    }
  }
  // A classification of beer that is not trivially separable.
  const cls = pw.datasets.withClasses(cal, cal.ids.map((_, i) => ((i * 7) % 3 === 0 ? "a" : "b")));
  const cands = [[], [pw.snv()]];
  const weights = cal.ids.map((_, i) => 1 + (i % 4));
  for (const [what, extra] of [["unweighted", {}], ["weighted", { weights }]]) {
    for (const aggregation of ["pooled", "mean-fold"]) {
      const engine = await pw.plsdaPathSearch(cands, [1, 2, 3, 6], cls, { method: "venetian", folds: 4, aggregation, ...extra });
      const callback = await pw.plsdaPathSearch(cands, [1, 2, 3, 6], cls, {
        method: "venetian",
        folds: 4,
        aggregation,
        ...extra,
        scoring: (t, p, w) => pw.balancedAccuracy(t, p, w ? { weights: w } : {}),
        direction: "maximize",
      });
      const worst = Math.max(...engine.results.map((r, k) => Math.abs(r.selectionScore - callback.results[k].selectionScore)));
      check(`a callback equals the named metric (${what}, ${aggregation}): ${worst.toExponential(2)} (limit 1e-12), same ranks`, worst <= 1e-12 && same(engine.results.map((r) => r.rank), callback.results.map((r) => r.rank)) && engine.bestIndex === callback.bestIndex);
    }
  }
  const stratified = await pw.makeSplits(cls.rows, { method: "stratified", labels: true, numFolds: 4 }).catch((e) => e);
  check("makeSplits labels: true needs a dataset", stratified instanceof pw.PatworksError && stratified.code === "INVALID_OPTION");
  const s2 = await pw.makeSplits(cls, { method: "stratified", labels: true, numFolds: 4 });
  const viaFolds = await pw.plsdaPathSearch(cands, [1, 2], cls, { foldIds: s2.foldIds });
  const viaSplits = await pw.plsdaPathSearch(cands, [1, 2], cls, { splits: s2 });
  check("stratified folds as foldIds and as splits: the same search", same(viaFolds.results.map((r) => r.selectionScore), viaSplits.results.map((r) => r.selectionScore)) && viaSplits.isPartition);
  const smoother = pw.gaussianSmoother({ sigma: 2 });
  const sm = await pw.plsdaPathSearch([[smoother]], [1, 2, 3], cls, { method: "venetian", folds: 4 });
  const cv = await pw.crossValidate(pw.pipeline(smoother, pw.plsda({ components: 3 })), cls, { method: "venetian", folds: 4 });
  const worst = Math.max(...sm.results.map((r, a) => Math.abs(r.selectionScore - cv.scores[a])));
  check(`a smoother candidate refitted per fold equals crossValidate of its plsda() pipeline: ${worst.toExponential(2)} (limit 1e-12)`, worst <= 1e-12 && sm.bestEstimator !== null);
  const leak = await thrown(() => pw.plsdaPathSearch(cands, [1], cls, { method: "venetian", folds: 4, groups: cls.ids.map((_, i) => Math.floor(i / 2)) }));
  check("groups split by a fold: GROUP_LEAKAGE", leak?.code === "GROUP_LEAKAGE");
  const dir = await thrown(() => pw.plsdaPathSearch(cands, [1], cls, { method: "venetian", folds: 4, scoring: () => 1 }));
  check("a callback without direction: MISSING_DIRECTION", dir?.code === "MISSING_DIRECTION");
  const sel = await thrown(() => pw.plsdaPathSearch([[pw.covSelSelector({ topK: 5 })]], [1], cls, { method: "venetian", folds: 4 }));
  check("selector candidates that learn from a response stay refused (PATworks' selectors refuse class labels): UNSUPPORTED_PIPELINE", sel?.code === "UNSUPPORTED_PIPELINE", sel?.message);
  const spa = await pw.plsdaPathSearch([[pw.spaSelector({ numVariables: 5 })]], [1, 2, 3], cls, { method: "venetian", folds: 4 });
  const spaCV = await pw.crossValidate(pw.pipeline(pw.spaSelector({ numVariables: 5 }), pw.plsda({ components: 3 })), cls, { method: "venetian", folds: 4 });
  check("spaSelector, which learns none, is a candidate: its scores are those of crossValidate", spa.results.every((r, a) => r.selectionScore === spaCV.scores[a]));
}

console.log("nestedValidate: innerSplits and inner labels");
{
  const c = upstream.cases.find((x) => x.kind === "nestedInner");
  const d = dataset(Array.from({ length: c.n }, (_, i) => [i + 1]), Array.from({ length: c.n }, (_, i) => (i + 1) ** 2), { groups: c.groups.map(String), groupName: "specimen" });
  const outer = await pw.makeSplits(c.n, { ...c.outer, groups: c.groups });
  const search = (train, inner) => pw.gridSearch(() => pw.pipeline(pw.pls({ components: 1 })), [{}], train, inner);
  const r = await pw.nestedValidate(search, d, { foldIds: outer.foldIds, inner: { method: c.inner.method, folds: c.inner.numFolds, labels: c.labels } }).catch((e) => e);
  let ok = !(r instanceof Error);
  if (ok) {
    const fold = r.outerFolds[c.outerFold];
    const train = outer.splits[c.outerFold].trainIndices;
    const expected = await pw.makeSplits(train.length, { method: "venetian", numFolds: 2, groups: train.map((i) => c.groups[i]), labels: train.map((i) => c.labels[i]) });
    ok = same(fold.innerFoldIds, expected.foldIds) && same(fold.inner.foldIds, expected.foldIds);
  }
  check(`${c.name} (PATworks): the inner design is makeSplits of the training rows' groups and labels`, ok, r instanceof Error ? r.message : "");
  const fixed = await pw.nestedValidate(search, cal, { method: "venetian", folds: 3, innerSplits: (train) => pw.makeSplits(train.rows, { method: "contiguous", numFolds: 3 }) });
  const viaInner = await pw.nestedValidate(search, cal, { method: "venetian", folds: 3, inner: { method: "contiguous", folds: 3 } });
  check("innerSplits returning contiguous folds equals inner { method: \"contiguous\" }", rel(fixed.score, viaInner.score) <= 1e-12 && same(fixed.outerFolds.map((f) => f.innerFoldIds), viaInner.outerFolds.map((f) => f.innerFoldIds)));
  const hold = await pw.nestedValidate(search, cal, { method: "venetian", folds: 3, innerSplits: (train) => pw.makeSplits(train.rows, { method: "holdout" }) });
  const alike = await pw.nestedValidate(search, cal, { method: "venetian", folds: 3, inner: { method: "holdout" } });
  check("an inner holdout (not a partition) reaches the search as splits, by a function or by inner", hold.outerFolds.every(({ innerFoldIds, innerSplits, search: { method, numSplits } }) => innerFoldIds === null && innerSplits.length === 1 && method === "splits" && numSplits === 1) && alike.outerFolds.every(({ innerSplits: [{ trainIndices, testIndices }], trainIds }) => testIndices.length === Math.round(trainIds.length / 5) && trainIndices.length + testIndices.length === trainIds.length));
  const both = await thrown(() => pw.nestedValidate(search, cal, { innerSplits: () => [], inner: { folds: 2 } }));
  check("innerSplits with inner: NESTED_INNER_DESIGN", both?.code === "NESTED_INNER_DESIGN");
  const notFn = await thrown(() => pw.nestedValidate(search, cal, { innerSplits: 3 }));
  check("innerSplits not a function: patworks:modelSelection:NestedInnerFactory", notFn?.details?.id === "patworks:modelSelection:NestedInnerFactory");
  const short = await thrown(() => pw.nestedValidate(search, cal, { inner: { labels: [1, 2] } }));
  check("inner labels not one per row: NESTED_INNER_DESIGN", short?.code === "NESTED_INNER_DESIGN");
  const groupsInner = await thrown(() => pw.nestedValidate(search, cal, { inner: { groups: cal.ids } }));
  check("inner groups: NESTED_INNER_DESIGN", groupsInner?.code === "NESTED_INNER_DESIGN");
}

console.log("screenPLS and screeningPlan: groups and stepChain");
{
  const c = upstream.cases.find((x) => x.kind === "chainLabel");
  const chain = pw.stepChain(pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), pw.snv());
  const plan = pw.screeningPlan({ prep: [null, chain] });
  check(`${c.name} (PATworks): label "${plan[1].prep}"`, plan[1].prep === c.label && plan[1].recipe === c.label);
  const screen = await pw.screenPLS({ prep: [null, chain] }, [2, 3], cal);
  const direct = await pw.crossValidate(pw.pipeline(pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), pw.snv(), pw.pls({ components: 3 })), cal, { method: "venetian", folds: 5 });
  const model = screen.models.find((m) => m.recipe === c.label && m.numComponents === 3);
  check(`a chain option screens as its steps: RMSECV ${rel(model.rmsecv, direct.rmse).toExponential(2)} (limit 1e-12)`, rel(model.rmsecv, direct.rmse) <= 1e-12);
  const groups = cal.ids.map((_, i) => Math.floor(i / 3));
  const g = await pw.screenPLS({ prep: [null, pw.snv()] }, [2, 3], cal, { groups });
  const design = await pw.makeSplits(cal.rows, { method: "venetian", numFolds: 5, groups });
  check("groups: venetian folds over whole groups by default (runScreen)", same(g.foldIds, design.foldIds));
  const leak = await thrown(() => pw.screenPLS({ prep: [null] }, [2], cal, { groups, method: "venetian", folds: 5 }));
  check("groups split by given folds: GROUP_LEAKAGE", leak?.code === "GROUP_LEAKAGE");
  const bad = await thrown(() => pw.stepChain(pw.pls({ components: 2 })));
  check("stepChain of a model: refused", bad?.details?.id === "patworks:modelSelection:InvalidScreeningStep");
}

console.log("selectionStability: metadata and sampleMetadata");
{
  const seen = [];
  const r = await pw.selectionStability((train, context) => {
    seen.push(context.sampleMetadata.tag.every((tag, k) => tag === train.ids[k]) && context.metadata.note === "x");
    return [0, 1];
  }, cal, { numResamples: 3, metadata: { note: "x", xAxis: Array.from(cal.axis) }, sampleMetadata: { tag: cal.ids } });
  check("sampleMetadata sliced to every subset, metadata passed on, xAxis kept", seen.length === 3 && seen.every(Boolean) && same(r.xAxis, Array.from(cal.axis)));
  for (const [what, o, id] of [
    ["overlapping names", { metadata: { a: 1 }, sampleMetadata: { a: cal.ids } }, "patworks:modelSelection:MetadataOverlap"],
    ["a field without one row per sample", { sampleMetadata: { a: [1, 2] } }, "patworks:modelSelection:SampleMetadataSize"],
    ["an xAxis of the wrong length", { metadata: { xAxis: [1, 2] } }, "patworks:modelSelection:StabilityAxis"],
  ]) {
    const error = await thrown(() => pw.selectionStability(() => [0], cal, { numResamples: 2, ...o }));
    check(`${what}: ${id}`, error?.details?.id === id);
  }
}

console.log("summarizeWorkflow");
{
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
  const fitted = await template.fit(cal);
  const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
  const { summary, json } = await pw.summarizeWorkflow(fitted, cal, { test, crossValidation: cv });
  check(`external test RMSEP ${summary.performance.externalTest.rmse.toFixed(10)} (examples/beer_snv_pls4: 0.7921665930)`, summary.performance.externalTest.rmse.toFixed(10) === "0.7921665930");
  check("cross-validation entry: the pooled RMSECV of crossValidate", summary.performance.crossValidation.pooledScore === cv.rmse && summary.performance.crossValidation.numFolds === 5);
  const diag = await fitted.sampleDiagnostics(cal, { trainingRows: cal.ids });
  const ids = (a) => diag.rows.filter((r) => r.archetype === a).map((r) => r.id);
  check("outlier triage: the archetypes of sampleDiagnostics", summary.outlierTriage.available && same(summary.outlierTriage.influentialAssaySuspects.ids, ids("influential-assay-suspect")) && same(summary.outlierTriage.goodLeverageAnchors.ids, ids("good-leverage")));
  check("JSON text parses back", JSON.parse(json).schemaVersion === "patworks.workflowSummary.v1");
  const c = upstream.cases.find((x) => x.kind === "summaryWarning");
  const bare = await pw.summarizeWorkflow(fitted, cal);
  check(`${c.name} (PATworks): ${c.code}`, bare.summary.warnings.some((w) => w.code === c.code) && !summary.warnings.some((w) => w.code === c.code));
  const small = await pw.pipeline(pw.pls({ components: 4 })).fit(cal.take([...Array(12).keys()]));
  const s3 = await pw.summarizeWorkflow(small, cal.take([...Array(12).keys()]));
  check("12 rows for 4 components: HighComplexityRatio", s3.summary.warnings.some((w) => w.code === "patworks:diagnostics:HighComplexityRatio"));
  const notFitted = await thrown(() => pw.summarizeWorkflow(template, cal));
  check("a template: patworks:diagnostics:NotFitted", notFitted?.details?.id === "patworks:diagnostics:NotFitted");
}

console.log("summarizeWorkflow of every kind of model");
{
  const near = [cal, test].map((d) => d.window(1150, 1250));
  const kinds = (d) => pw.datasets.withClasses(d, (row) => (row.reference < 11 ? "low" : "high"));
  const round = (shares) => Array.from(shares, (v) => Math.round(1e6 * v) / 1e4);
  const code = (w) => w.code.split(":").pop();
  /** The model's part of the summary, and whether its errors are those of evaluate() on the same rows. */
  const told = async (template, [own, fresh] = near) => {
    const fitted = await template.fit(own);
    const { summary, json } = await pw.summarizeWorkflow(fitted, own, { test: fresh });
    const [a, b] = await Promise.all([own, fresh].map(async (d) => pw.evaluate(d, await fitted.predict(d))));
    const { calibration, externalTest } = summary.performance;
    const right = summary.model.task === "regression" ? calibration.rmse === a.rmse && externalTest.rmse === b.rmse : [[calibration, a], [externalTest, b]].every(([one, e]) => one.accuracy === e.accuracy && one.balancedAccuracy === e.balancedAccuracy);
    return { fitted, summary, right: right && JSON.parse(json).model.estimator === fitted.modelType, ...summary.model };
  };
  const components = 3;
  // [the model, NumComponents, the Algorithm]: PATworks' properties of these names, and none where the class has none.
  const regression = [
    [pw.pls({ components }), 3, "1"], [pw.pcr({ components }), 3, ""], [pw.mlr(), null, ""], [pw.knnRegression({ neighbors: 3 }), null, ""], [pw.huberPls({ components }), 3, ""], [pw.kernelPls({ components }), 3, ""],
    [pw.locallyWeightedPls({ components }), 3, ""], [pw.lssvm(), null, ""], [pw.sport({ views: [[], [pw.snv()]], components: [1, 1] }), null, ""], [pw.sport({ views: [[]], components: [2] }), 2, ""], [pw.cls(), 1, "cnnls"], [pw.pacls(), 1, ""],
    [pw.robustPls({ numComponents: 3 }), 3, ""], [pw.predictorEnvelope({ dimension: 1 }), null, ""], [pw.svr(), null, ""], [pw.randomForestRegressor({ numTrees: 10 }), null, ""], [pw.gaussianProcess(), null, ""],
  ];
  const classification = [[pw.plsda({ components }), 3, "1"], [pw.plsda({ components, algorithm: 2 }), 3, "2"], [pw.simca({ components: 2 }), 2, ""], [pw.simca({ components: [2, 1] }), null, ""], [pw.knn({ neighbors: 3 }), null, ""], [pw.svmda(), null, ""], [pw.randomForestClassifier({ numTrees: 10 }), null, ""]];
  for (const [task, models] of Object.entries({ regression, classification })) {
    for (const [model, count, algorithm] of models) {
      const told_ = await told(pw.pipeline(pw.snv(), pw.meanCenter(), model), task === "regression" ? near : near.map(kinds)).catch((e) => e);
      const { fitted, summary, right } = told_;
      const ok = right && told_.task === task && told_.numComponents === count && told_.algorithm === algorithm && told_.modeledFeatureCount === near[0].cols && told_.numSteps === 3 && summary.outlierTriage.available === (model.op === "pls1") && (told_.explainedXVariancePct.length > 0) === ["pls1", "pcr", "plsda"].includes(model.op) && (told_.explainedYVariancePct.length > 0) === ["pls1", "plsda"].includes(model.op) && (told_.maxStableComponents !== null) === ["pls1", "pcr", "plsda"].includes(model.op);
      check(`${task}, ${model.op}${Array.isArray(model.components) ? " (a count each)" : ""}: task, components, algorithm, and the errors of evaluate()`, ok, told_ instanceof Error ? told_.stack : JSON.stringify({ right, ...summary.model, steps: undefined }));
      fitted?.dispose();
    }
  }
  // The shares per component: the fitted model's own, which other checks hold to NumPy, in % to 4 decimals.
  for (const [model, x, y] of [[pw.pls({ components }), "explainedX", "explainedY"], [pw.plsda({ components }), "explainedX", "explainedY"], [pw.pcr({ components }), "explainedVarianceRatio", null]]) {
    const one = await told(pw.pipeline(pw.snv(), model), near.map(kinds));
    const [ofX, ofY] = [round(one.fitted[x]), y ? round(one.fitted[y]) : []];
    const sum = (list) => list.reduce((t, v) => t + v, 0);
    check(`${model.op}: explained variance per component and together, ${ofX.join(", ")} % of X, ${ofY.join(", ") || "none"} of y`, same(one.explainedXVariancePct, ofX) && same(one.explainedYVariancePct, ofY) && one.cumulativeXVariancePct === sum(ofX) && one.cumulativeYVariancePct === sum(ofY) && ofX.length === 3 && sum(ofX) > 50 && sum(ofX) <= 100.0001);
    one.fitted.dispose();
  }
  // A strict simca() gives some samples no class: wrong, and counted.
  const simca = await told(pw.pipeline(pw.snv(), pw.simca({ components: 1, predictionRule: "strict" })), near.map(kinds));
  const { labels } = await simca.fitted.predict(near[1]);
  const none = labels.filter((l) => l === null).length;
  const { externalTest } = simca.summary.performance;
  const truth = kinds(near[1]).classes;
  check(`simca(): ${none} of ${labels.length} test samples in no class, which count as wrong`, none > 0 && externalTest.notAssigned === none && externalTest.accuracy === labels.filter((l, i) => l === truth[i]).length / labels.length);
  // PLS-DA: the stable components, and what the guards say of them.
  const single = await pw.pipeline(pw.plsda({ components: 2 })).fit(pw.datasets.withClasses(near[0], () => "beer"));
  const alone = await pw.summarizeWorkflow(single, pw.datasets.withClasses(near[0], () => "beer"));
  check("plsda() of one class: no stable component, and the warning UnstableLatentComponents", alone.summary.model.maxStableComponents === 0 && alone.summary.warnings.map(code).includes("UnstableLatentComponents"), JSON.stringify(alone.summary.warnings));
  // crossValidate of a classifier beside it.
  const template = pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 }));
  const cv = await pw.crossValidate(template, kinds(near[0]), { method: "venetian", folds: 5 });
  const withCV = (await pw.summarizeWorkflow(await template.fit(kinds(near[0])), kinds(near[0]), { crossValidation: cv })).summary;
  check("a classifier with its cross-validation: the pooled score, its metric, no MissingValidationCohort", withCV.performance.crossValidation.pooledScore === cv.score && withCV.performance.crossValidation.metric === cv.scoring && withCV.performance.crossValidation.numFolds === 5 && !withCV.warnings.map(code).includes("MissingValidationCohort"), JSON.stringify(withCV.performance.crossValidation));
  // What is no fitted pipeline that predicts numbers or classes.
  const pls = pw.pipeline(pw.pls({ components: 2 }));
  const fitted = await pls.fit(near[0]);
  for (const [what, make] of [
    ["fitted pca()", () => pw.pca({ numComponents: 2 }).fit(near[0])],
    ["a model of several blocks", () => pw.multiBlockRegressor({ estimator: pls }).fit({ low: near[0], high: near[0] })],
    ["a rotated model", () => pw.orthomax(fitted)],
    ["a one-class machine, which gives neither", () => pw.pipeline(pw.oneClassSvm()).fit(near[0])],
    ["nothing", () => undefined],
  ]) {
    const error = await thrown(async () => pw.summarizeWorkflow(await make(), near[0]));
    check(`${what}: patworks:diagnostics:NotFitted`, error?.code === "INVALID_OPTION" && error.details?.id === "patworks:diagnostics:NotFitted", error?.message);
  }
  // What is around other models is one step, whose metrics are those of what it predicts.
  const around = {
    PredictionEnsemble: await pw.predictionEnsemble([pls, pw.pipeline(pw.snv(), pw.pls({ components: 1 }))]).fit(near[0]),
    BiasCorrectedRegressor: await pw.biasCorrected(fitted).fit(near[1]),
    SplitConformalRegressor: await pw.splitConformal(pls).fit(near[0]),
  };
  for (const [name, model] of Object.entries(around)) {
    const { summary } = await pw.summarizeWorkflow(model, near[0], { test: near[1] });
    const scores = await pw.evaluate(near[1], await model.predict(near[1]));
    const { model: m, performance: { externalTest: t }, outlierTriage } = summary;
    check(`${name}: one step, no components, no triage, the errors of evaluate()`, same([m.topLevelClass, m.estimator, m.task, m.algorithm, m.numSteps, m.steps, m.numComponents, m.maxStableComponents, m.modeledFeatureCount, m.explainedXVariancePct, outlierTriage], [name, name, "regression", "", 1, [{ index: 0, op: name, role: "estimator" }], null, null, near[0].cols, [], { available: false }]) && [["rmse", "rmse"], ["r2", "r2"], ["bias", "bias"], ["sep", "sep"]].every(([a, b]) => Math.abs(t[a] - scores[b]) <= 1e-12 * Math.max(1, Math.abs(scores[b]))), JSON.stringify([m, outlierTriage, t, scores]));
    model.dispose();
    const gone = await thrown(() => pw.summarizeWorkflow(model, near[0]));
    check("... disposed: STALE_HANDLE", gone?.code === "STALE_HANDLE", gone?.message);
  }
  fitted.dispose();
  const gone = await thrown(() => pw.summarizeWorkflow(fitted, near[0]));
  check("a disposed model: STALE_HANDLE", gone?.code === "STALE_HANDLE", gone?.message);
}

console.log("makeSplits: options");
{
  const error = await thrown(() => pw.makeSplits(10, { method: "kfold", numFolds: 2.5 }));
  check("numFolds 2.5: INVALID_SPLIT", error?.code === "INVALID_SPLIT");
  const alias = await thrown(() => pw.makeSplits(4, { method: "stratified", labels: [1, 1, 2, 2], classes: [1, 2, 1, 2] }));
  check("labels and classes that differ: patworks:arguments:AliasConflict", alias?.details?.id === "patworks:arguments:AliasConflict");
  const caps = await pw.makeSplits(12, { Method: "contiguous", NumFolds: 3 });
  check("MATLAB's capitals accepted", caps.splits.length === 3 && caps.isPartition);
  const both = await thrown(() => pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), cal, { foldIds: caps.foldIds, folds: 3 }));
  check("foldIds with folds: INVALID_SPLIT", both?.code === "INVALID_SPLIT");
  const hold = await pw.makeSplits(cal.rows, { method: "holdout" });
  const notPartition = await thrown(() => pw.gridSearch(() => pw.pipeline(pw.pls({ components: 2 })), [{}], cal, { foldIds: hold }));
  check("a holdout as foldIds: INVALID_SPLIT (patworks:modelSelection:InvalidSplits)", notPartition?.details?.id === "patworks:modelSelection:InvalidSplits");
  const k = await pw.makeSplits(cal.rows, { numFolds: 4, seed: 9 });
  const grid = await pw.gridSearch((p) => pw.pipeline(pw.pls({ components: p.a })), pw.parameterGrid({ a: [2, 3] }), cal, { foldIds: k.foldIds });
  const direct = await pw.crossValidate(pw.pipeline(pw.pls({ components: grid.bestParameters.a })), cal, { foldIds: k.foldIds });
  check("gridSearch on makeSplits folds equals crossValidate on them", rel(grid.bestScore, direct.rmse) <= 1e-12 && grid.method === "foldIds");
}

console.log("review round 1: partitions scored as asked, fold numbering, inner locks, runCVFolds errors");
{
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 3 }));
  const d = await pw.makeSplits(cal.rows, { numFolds: 5 });
  check("makeSplits without numFolds reports the 5 folds drawn", (await pw.makeSplits(10, {})).numFolds === 5 && (await pw.makeSplits(10, { method: "holdout" })).numFolds === null);
  // A partition given scoring, aggregation or weights is scored as asked (runCVFolds).
  const plain = await pw.crossValidate(template, cal, { foldIds: d.foldIds });
  const err = Array.from(plain.predictions.values, (v, i) => Math.abs(v - cal.y[i]));
  const mae = err.reduce((t, v) => t + v, 0) / err.length;
  const byFold = d.splits.map((s) => s.testIndices.reduce((t, i) => t + err[i], 0) / s.testIndices.length);
  const w = cal.ids.map((_, i) => 1 + (i % 3));
  const wmae = err.reduce((t, v, i) => t + w[i] * v, 0) / w.reduce((t, v) => t + v, 0);
  const m = await pw.crossValidate(template, cal, { splits: d, scoring: "mae" });
  const mf = await pw.crossValidate(template, cal, { splits: d, scoring: "mae", aggregation: "mean-fold" });
  const mw = await pw.crossValidate(template, cal, { splits: d, scoring: "mae", weights: w });
  check(
    `a partition with scoring "mae": the MAE of its out-of-fold predictions, ${rel(m.score, mae).toExponential(2)} (limit 1e-12)`,
    m.scoring === "mae" && rel(m.score, mae) <= 1e-12 && m.isPartition && rel(m.predictions.values[7], plain.predictions.values[7]) <= 1e-12,
  );
  check("... mean-fold: the mean of the split MAEs; weights: the weighted MAE", rel(mf.score, byFold.reduce((t, v) => t + v, 0) / byFold.length) <= 1e-12 && rel(mw.score, wmae) <= 1e-12);
  // Fold numbering: fold k of a design is split k (resolveSplits: Splits order; numeric FoldIDs sorted).
  const r = await pw.crossValidate(template, cal, { splits: d });
  check("crossValidate({ splits }) of a partition: result.foldIds[i] = k exactly when splits[k] tests row i", same(r.foldIds, d.foldIds) && r.splits.every((s, k) => same(s.testIndices, r.foldIds.flatMap((f, i) => (f === k ? [i] : [])))));
  const sorted = await pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), cal, { foldIds: cal.ids.map((_, i) => (i < 20 ? 7 : 3)) });
  check("numeric foldIds coded by sorted value: fold 0 holds the rows with id 3", same(sorted.foldIds.slice(0, 21), [...Array(20).fill(1), 0]));
  const cls = pw.datasets.withClasses(cal, cal.ids.map((_, i) => ((i * 7) % 3 === 0 ? "a" : "b")));
  const design = await pw.makeSplits(cls, { method: "stratified", labels: true, numFolds: 4, seed: 11 });
  const engine = await pw.plsdaPathSearch([[]], [1, 2], cls, { splits: design });
  const callback = await pw.plsdaPathSearch([[]], [1, 2], cls, { splits: design, scoring: (t, p) => pw.balancedAccuracy(t, p), direction: "maximize" });
  check("plsdaPathSearch({ splits }): the same fold order on the engine and refit routes", engine.results.every((row, k) => row.foldScores.every((v, f) => Math.abs(v - callback.results[k].foldScores[f]) <= 1e-12)));
  const one = await thrown(() => pw.crossValidate(template, cal, { foldIds: cal.ids.map(() => 1) }));
  check("foldIds with one fold: patworks:modelSelection:InvalidFolds", one?.details?.id === "patworks:modelSelection:InvalidFolds", one?.message);
  const amb = await thrown(() => pw.crossValidate(template, cal, { splits: d, foldIds: d.foldIds }));
  check("splits with foldIds: patworks:modelSelection:AmbiguousSplits", amb?.details?.id === "patworks:modelSelection:AmbiguousSplits", amb?.message);
  const clsWeights = await pw.crossValidate(pw.pipeline(pw.plsda({ components: 2 })), cls, { splits: design, weights: w });
  const clsWant = pw.balancedAccuracy(cls.classes, clsWeights.predictions.labels, { weights: w });
  check(`a classifier partition with weights: the weighted balanced accuracy, ${rel(clsWeights.score, clsWant).toExponential(2)} (limit 1e-12)`, rel(clsWeights.score, clsWant) <= 1e-12);
  // runCVFolds' scoreFold errors in the split loop.
  const hold = await pw.makeSplits(cal.rows, { method: "holdout", numRepeats: 2 });
  const zero = cal.ids.map((_, i) => (hold.splits[0].testIndices.includes(i) ? 0 : 1));
  const zw = await thrown(() => pw.crossValidate(template, cal, { splits: hold, weights: zero, aggregation: "mean-fold" }));
  check("mean-fold with a split of zero weight: patworks:modelSelection:InvalidWeights", zw?.details?.id === "patworks:modelSelection:InvalidWeights", zw?.message);
  // r2 of one test row is undefined (PATworks' evaluate: NaN for fewer than two samples; a constant truth gives 0).
  const all = [...Array(cal.rows).keys()];
  const single = [{ trainIndices: all.slice(1), testIndices: [0] }, { trainIndices: all.slice(4), testIndices: [1, 2, 3] }];
  const r2 = await thrown(() => pw.crossValidate(template, cal, { splits: single, scoring: "r2", aggregation: "mean-fold" }));
  check("mean-fold r2 of a one-row split: patworks:modelSelection:InvalidScore", r2?.details?.id === "patworks:modelSelection:InvalidScore", r2?.message);
  // nestedValidate: inner.foldIds without a method are kfold locks (buildInnerSplits' default).
  const search = (train, inner) => pw.gridSearch(() => pw.pipeline(pw.pls({ components: 1 })), [{}], train, inner);
  const locks = cal.ids.map((_, i) => (i < 6 ? (i % 2) + 1 : 0));
  const bare = await pw.nestedValidate(search, cal, { method: "venetian", folds: 3, inner: { foldIds: locks } });
  const kfold = await pw.nestedValidate(search, cal, { method: "venetian", folds: 3, inner: { method: "kfold", foldIds: locks } });
  const asFolds = bare.outerFolds.some((f) => f.innerFoldIds.every((v) => v <= 1));
  check("inner.foldIds alone: locks on PATworks' default kfold, not fixed folds", same(bare.outerFolds.map((f) => f.innerFoldIds), kfold.outerFolds.map((f) => f.innerFoldIds)) && !asFolds);
  // selectionStability: the dataset's axis by default (unwrapData's XAxis).
  let seen = null;
  const st = await pw.selectionStability((train, context) => ((seen = context.metadata.xAxis), [0, 1]), cal, { numResamples: 2 });
  check("selectionStability without metadata.xAxis: xAxis is the dataset's axis, in context.metadata too", same(st.xAxis, Array.from(cal.axis)) && same(Array.from(seen), Array.from(cal.axis)));
  // screenPLS's leakage message names only what screenPLS takes.
  const leak = await thrown(() => pw.screenPLS({ prep: [null] }, [2], cal, { groups: cal.ids.map((_, i) => Math.floor(i / 3)), method: "venetian", folds: 5 }));
  check("screenPLS GROUP_LEAKAGE names foldIds, not splits", leak?.code === "GROUP_LEAKAGE" && /as foldIds\./.test(leak.message) && !/splits\./.test(leak.message), leak?.message);
}

console.log("review round 2: cls/pacls designs, one partition shape for RMSE, typed inner fold ids, paired evidence");
{
  const d = await pw.makeSplits(cal.rows, { numFolds: 5 });
  const mae = (truth, values, rows) => rows.reduce((t, i) => t + Math.abs(values[i] - truth[i]), 0) / rows.length;
  const all = [...Array(cal.rows).keys()];
  // cls() pipelines predict one value per row: scored as regression templates.
  const clsT = pw.pipeline(pw.cls());
  const plainCls = await pw.crossValidate(clsT, cal, { foldIds: d.foldIds });
  const clsMae = await pw.crossValidate(clsT, cal, { splits: d, scoring: "mae" });
  const want = mae(cal.y, plainCls.predictions.values, all);
  check(`cls() partition with scoring "mae": the MAE of its out-of-fold predictions, ${rel(clsMae.score, want).toExponential(2)} (limit 1e-12)`, clsMae.scoring === "mae" && rel(clsMae.score, want) <= 1e-12);
  const clsMf = await pw.crossValidate(clsT, cal, { splits: d, scoring: "mae", aggregation: "mean-fold" });
  const byFold = d.splits.map((s) => mae(cal.y, plainCls.predictions.values, s.testIndices));
  check("cls() partition, mean-fold MAE: the mean of the split MAEs", rel(clsMf.score, byFold.reduce((t, v) => t + v, 0) / byFold.length) <= 1e-12);
  const hold = await pw.makeSplits(cal.rows, { method: "holdout", numRepeats: 2 });
  const clsHold = await pw.crossValidate(clsT, cal, { splits: hold });
  const s0 = hold.splits[0];
  const f0 = await clsT.fit(cal.take(s0.trainIndices));
  const p0 = (await f0.predict(cal.take(s0.testIndices))).values;
  f0.dispose();
  const r0 = Math.sqrt(s0.testIndices.reduce((t, i, k) => t + (p0[k] - cal.y[i]) ** 2, 0) / s0.testIndices.length);
  check(`cls() holdout design: refitted per split, split 1 RMSE ${rel(clsHold.foldScores[0], r0).toExponential(2)} from a direct fit (limit 1e-12)`, !clsHold.isPartition && clsHold.splitPredictions.length === 2 && rel(clsHold.foldScores[0], r0) <= 1e-12);
  // scoring "rmse" spelled out keeps crossValidate's result (rmsecv, components), with the score fields added.
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 3 }));
  const plain = await pw.crossValidate(template, cal, { splits: d });
  const spelled = await pw.crossValidate(template, cal, { splits: d, scoring: "rmse" });
  const foldRmse = d.splits.map((s) => Math.sqrt(s.testIndices.reduce((t, i) => t + (plain.predictions.values[i] - cal.y[i]) ** 2, 0) / s.testIndices.length));
  check(
    'a partition with scoring "rmse": the plain result (rmsecv, components) with score = rmse and the split RMSEs',
    same(Array.from(spelled.rmsecv), Array.from(plain.rmsecv)) && spelled.components === plain.components && spelled.score === plain.rmse && spelled.scoring === "rmse" && spelled.foldScores.every((v, k) => rel(v, foldRmse[k]) <= 1e-12),
  );
  // innerSplits may return typed fold ids.
  const search = (train, inner) => pw.gridSearch(() => pw.pipeline(pw.pls({ components: 1 })), [{}], train, inner);
  const asArray = await pw.nestedValidate(search, cal, { folds: 3, innerSplits: (tr) => Array.from({ length: tr.rows }, (_, i) => i % 2) });
  const asTyped = await pw.nestedValidate(search, cal, { folds: 3, innerSplits: (tr) => Uint32Array.from({ length: tr.rows }, (_, i) => i % 2) });
  check("innerSplits returning a Uint32Array of fold ids: the same as an Array", same(asTyped.outerFolds.map((f) => f.innerFoldIds), asArray.outerFolds.map((f) => f.innerFoldIds)) && rel(asTyped.rmse ?? asTyped.score, asArray.rmse ?? asArray.score) === 0);
  // pairedModelComparison of a design that is not a partition: what each run says of itself.
  const holdA = await pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), cal, { splits: hold });
  const holdB = await pw.crossValidate(pw.pipeline(pw.pls({ components: 3 })), cal, { splits: hold });
  const { summary } = await pw.pairedModelComparison(cal, holdA, holdB);
  check("pairedModelComparison of holdout results: the scores of both", rel(summary[0].rmseA, holdA.pooledScore) <= 1e-12 && rel(summary[0].rmseB, holdB.pooledScore) <= 1e-12, JSON.stringify(summary));
  const pe = await thrown(() => pw.pairedModelComparison(cal, { ...holdA, pooledPredictions: undefined }, holdB));
  check("... PAIR_EVIDENCE without its pooled predictions", pe?.code === "PAIR_EVIDENCE", pe?.message);
}

console.log("wave-8 merge: GroupCenter, fitted selectors and the algorithm across routes");
{
  // GroupCenter (w8-prep) in screenPLS (the screen passes the rows' groups,
  // sliced per fold) and through the fitted pipeline's diagnostics (they
  // code the rows' groups as predict does); VIPSelector / SRSelector refused
  // by screenPLS as by the other searches; summarizeWorkflow's Algorithm.
  const g = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => "g" + (i % 4)) });
  const kf = await pw.makeSplits(g.rows, { numFolds: 4 });
  for (const mode of ["centroid", "within"]) {
    const gc = () => pw.groupCenterStep({ mode });
    const screen = await pw.screenPLS({ a: [gc()] }, [3], g, { foldIds: kf.foldIds, errorAction: "error" }).catch((e) => ({ models: [{ status: e.message }] }));
    const cv = await pw.crossValidate(pw.pipeline(gc(), pw.pls({ components: 3 })), g, { foldIds: kf.foldIds });
    check(`screenPLS GroupCenter ${mode}: the RMSECV of crossValidate on the same folds (${cv.rmse.toFixed(6)})`, screen.models[0].status === "passed" && rel(screen.models[0].rmsecv, cv.rmse) <= 1e-12, `${screen.models[0].rmsecv} vs ${cv.rmse}`);
  }
  const noGroups = await thrown(() => pw.screenPLS({ a: [pw.groupCenterStep()] }, [3], cal, { foldIds: kf.foldIds, errorAction: "error" }));
  check("screenPLS GroupCenter without groups: MissingGroupLabels", /MissingGroupLabels/.test(`${noGroups?.details?.id} ${noGroups?.message}`), noGroups?.message);
  const fp = await pw.pipeline(pw.pls({ components: 3 })).fit(cal);
  for (const [name, step] of [["VIPSelector", pw.vipSelector(fp)], ["SRSelector", pw.srSelector(fp)]]) {
    for (const [how, stage] of [["bare", step], ["in a stepChain", pw.stepChain(pw.snv(), step)]]) {
      const e = await thrown(() => pw.screenPLS({ a: [stage] }, [3], cal, { foldIds: kf.foldIds }));
      check(`screenPLS ${name} ${how}: patworks:modelSelection:FittedTemplate, as crossValidate`, e?.details?.id === "patworks:modelSelection:FittedTemplate" && e?.code === "CV_FAILED", e?.message);
    }
  }
  // Mode "within" diagnostics: the same as a pls() fitted on the data group-centred by hand.
  const means = new Map();
  g.groups.forEach((k, i) => {
    const m = means.get(k) ?? { n: 0, s: new Float64Array(g.cols) };
    m.n++;
    for (let j = 0; j < g.cols; j++) m.s[j] += g.X[i * g.cols + j];
    means.set(k, m);
  });
  const Xc = Float64Array.from(g.X, (v, t) => v - means.get(g.groups[Math.floor(t / g.cols)]).s[t % g.cols] / means.get(g.groups[Math.floor(t / g.cols)]).n);
  const byHand = new pw.Dataset({ ...g, X: Xc });
  const within = await pw.pipeline(pw.groupCenterStep({ mode: "within" }), pw.pls({ components: 3 })).fit(g);
  const plain = await pw.pipeline(pw.pls({ components: 3 })).fit(byHand);
  const worst = (a, b) => Math.max(...Array.from(a, (v, i) => Math.abs(v - b[i]) / Math.max(1, Math.abs(b[i]))));
  const leverage = (d) => (d.rows ?? []).flatMap((r) => [r.leverage, r.q, r.studentizedResidual]);
  const [da, db] = [await within.sampleDiagnostics(g).catch((e) => e), await plain.sampleDiagnostics(byHand)];
  check("GroupCenter within: sampleDiagnostics as on the data centred by hand (1e-9)", leverage(da).length === 3 * g.rows && leverage(da).every(Number.isFinite) && worst(leverage(da), leverage(db)) <= 1e-9);
  const [ta, tb] = [await within.transform(g).catch((e) => e), await plain.transform(byHand)];
  const flatOf = (t) => Float64Array.from(t.scores ?? t.X ?? t);
  check("GroupCenter within: transform() as on the data centred by hand (1e-9)", flatOf(ta).length === 3 * g.rows && worst(flatOf(ta), flatOf(tb)) <= 1e-9);
  const [sa, sb] = [await within.score(g).catch((e) => e), await plain.score(byHand)];
  check("GroupCenter within: score() as on the data centred by hand (1e-9)", Number.isFinite(sa) && rel(sa, sb) <= 1e-9);
  for (const m of ["predictionDiagnostics", "studentizedResiduals", "latentDiagnostics"]) {
    const e = await thrown(() => within[m](g));
    check(`GroupCenter within: ${m}() runs on the dataset's groups`, e === null, e?.message);
  }
  const lod = await thrown(() => pw.limitOfDetection(within, g));
  check("GroupCenter within: limitOfDetection runs on the dataset's groups", lod === null, lod?.message);
  const summary = await pw.summarizeWorkflow(within, g).catch((e) => e);
  check("GroupCenter within: summarizeWorkflow's outlier triage available", summary.summary.outlierTriage.available === true && !summary.summary.warnings.some((w) => w.code === "patworks:diagnostics:TriageFailed"), JSON.stringify(summary.summary.outlierTriage).slice(0, 200));
  const lost = await thrown(() => within.sampleDiagnostics(cal));
  check("GroupCenter within, rows without groups: MissingGroupLabels", /MissingGroupLabels/.test(`${lost?.details?.id} ${lost?.message}`), lost?.message);
  // summarizeWorkflow's Algorithm, as string(finalEst.Algorithm) in summarizeWorkflow.m.
  const algorithms = {};
  for (const a of ["ikpls1", "ikpls2", "simpls", "dspls"]) algorithms[a] = (await pw.summarizeWorkflow(await pw.pipeline(pw.pls({ components: 3, algorithm: a })).fit(cal), cal)).summary.model.algorithm;
  algorithms.pcr = (await pw.summarizeWorkflow(await pw.pipeline(pw.pcr({ components: 3 })).fit(cal), cal)).summary.model.algorithm;
  check(`summarizeWorkflow model.algorithm: ${JSON.stringify(algorithms)}`, same(algorithms, { ikpls1: "1", ikpls2: "2", simpls: "simpls", dspls: "dspls", pcr: "" }));
  // The selector refusal of the plsda routes names PATworks' reason (they do refit smoothers).
  const cls2 = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => (i % 2 ? "a" : "b")) });
  const sel = await thrown(() => pw.plsdaPathSearch([[pw.foldPLSSelector({ method: "vip", threshold: 1 })]], [1, 2], cls2, { folds: 4 }));
  const smooth = await thrown(() => pw.plsdaPathSearch([[pw.gaussianSmoother({})]], [1, 2], cls2, { folds: 4 }));
  check("plsdaPathSearch selector refusal: class labels, not \"plain preprocessing only\" (smoothers run there)", sel?.code === "UNSUPPORTED_PIPELINE" && /class labels/.test(sel.message) && !/plain preprocessing/.test(sel.message) && smooth === null, sel?.message);
}

{
  console.log("\nThe file of the searches and the bootstraps\n");
  check("web/refits.js is not among the files that patworks.js starts with", atStart().has("fit-core.js") && !atStart().has("refits.js"), [...atStart()].join(", "));
  const said = await without("refits.js", (away) => Promise.all([away.gridSearch(null, [], null), away.randomSearch(null, [], null), away.intervalPLSSearch(null), away.multiIntervalPLSSearch(null), away.plsPathSearch([[]], [1], null), away.plsdaPathSearch([[]], [1], null), away.bootstrapPLS(null, null), away.bootstrapPCA(1, null)].map(saidBy)));
  check("where it does not load, each of its eight functions is LOAD_FAILED", said.length === 8 && said.every((words) => words.startsWith("LOAD_FAILED: The searches, and what is fitted many times or of several blocks did not load; is the device offline?")), said.join(" | "));
  // What moved there later: the cross-validations of its own loop, the scores of classes and the models of named blocks.
  const moved = await without("refits.js", async (away) => {
    const rows = Array.from({ length: 8 }, (_, i) => i);
    const data = new away.Dataset({ ids: rows.map(String), axis: [1, 2, 3], X: rows.flatMap((i) => [i, i % 3, (i * i) % 5]), y: rows, classes: rows.map((i) => (i % 2 ? "a" : "b")), className: "c" });
    const cv = (model) => away.crossValidate(away.pipeline(model), data, { folds: 2 });
    return Promise.all([cv(away.plsda({ components: 1 })), cv(away.knn({ neighbors: 1 })), cv(away.knnRegression({ neighbors: 1 })), cv(away.lssvm()), away.evaluate(data, { ids: data.ids, labels: data.classes }), away.multiBlockRegressor().fit({ a: data })].map(saidBy));
  });
  check("... and so each of the cross-validations, scores and models that are in it too", moved.length === 6 && moved.every((words) => words.startsWith("LOAD_FAILED: The searches, and what")), moved.join(" | "));
}

console.log(`\n(${((performance.now() - t0) / 1000).toFixed(1)} s)`);
console.log(failures ? `\n${failures} check(s) FAILED` : "\nall model-selection completion checks passed");
process.exit(failures ? 1 : 0);
