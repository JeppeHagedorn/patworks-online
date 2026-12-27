#!/usr/bin/env node
// The searches through the public API: what they gave before a list of splits
// could be given to them, and what they give with one.
//
//   node tools/check_searches.mjs                       the check
//   node tools/check_searches.mjs --show="grid, plain"  one held result in full, to compare with another version
//   node tools/check_searches.mjs --write               hold the results that are not in the file yet
//
// The first part holds the bits of every search with folds, as they were
// before the searches moved to web/refits.js and took `splits`
// (tools/fixtures/searches_frozen.json): each result by the number that
// decides, as the 16 hexadecimal digits of its 64 bits, and by a SHA-256 of
// everything in it. --write never changes what is held. The data are those of
// check_contract.mjs (contract_data.json, 36 rows of 40 variables): stored
// numbers, as Math.exp may differ between engines.
//
// Exits non-zero on any failure.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const FROZEN = `${root}tools/fixtures/searches_frozen.json`;
const args = process.argv.slice(2);
const show = args.find((arg) => arg.startsWith("--show="))?.slice(7);
const write = args.includes("--write");
for (const arg of args) if (arg !== "--write" && !arg.startsWith("--show=")) throw new Error(`Unknown option ${arg} (--write, --show=<result>).`);
const wasm = (name) => readFileSync(`${root}web/pkg/${name}_bg.wasm`);
await pw.load({ module: wasm("patworks_wasm"), extra: wasm("patworks_extra"), more: wasm("patworks_more") });
await pw.loadExtras();

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const t0 = performance.now();

// ------------------------------------------------------------ the data

const data = JSON.parse(readFileSync(`${root}tools/fixtures/contract_data.json`, "utf8"));
const n = data.y.length;
const p = data.axis.length;
const all = [...Array(n).keys()];
const study = new pw.Dataset({
  name: "searches",
  axis: Float64Array.from(data.axis),
  axisName: "Wavelength",
  axisUnit: "nm",
  responseName: "Moisture",
  responseUnit: "%",
  X: Float64Array.from(data.X.flat()),
  y: Float64Array.from(data.y),
  ids: all.map((i) => `S${i + 1}`),
  roles: all.map(() => "calibration"),
  sourceRows: all.slice(),
  classes: all.map((i) => ["a", "b", "c"][Math.min(2, Math.floor((3 * [...data.y].sort((s, t) => s - t).indexOf(data.y[i])) / n))]),
  className: "Kind",
});
const lots = all.map((i) => `lot ${Math.floor(i / 4)}`);
const grouped = new pw.Dataset({ ...study, groups: lots, groupName: "Lot" });
const two = new pw.Dataset({ ...study, y: undefined, responseName: undefined, responseUnit: undefined, Y: Float64Array.from(all.flatMap((i) => [data.y[i], study.X[i * p + 7]])), responseNames: ["Moisture", "Band"], responseUnits: ["%", "%"] });
const lacking = new pw.Dataset({ ...study, y: study.y.map((v, i) => (i === 3 || i === 17 ? NaN : v)) });
const gapped = new pw.Dataset({ ...study, X: study.X.map((v, k) => (data.gaps.some(([i, j]) => i * p + j === k) ? NaN : v)) });

const P = (...steps) => pw.pipeline(...steps);
const folds = { foldIds: all.map((i) => i % 4) };
const named = { foldIds: all.map((i) => `fold ${(i * 7) % 5}`) };
const weights = all.map((i) => 1 + (i % 3));
const mae = (y, predicted) => y.reduce((sum, v, i) => sum + Math.abs(v - predicted[i]), 0) / y.length;
const smooth = ({ window, components }) => P(pw.snv(), pw.savgol({ window, polyOrder: 2, derivative: 1 }), pw.pls({ components }));
const scatter = ({ components }) => P(pw.msc(), pw.pls({ components }));
const windows = { window: [5, 7, 9], components: [1, 2, 3, 4] };
const counts = { components: [1, 2, 3, 4] };
const recipes = [[], [pw.snv()], [pw.msc()]];

// ------------------------------------------------------------ what is held

const inner = (settings = counts, more = {}) => (train, design) => pw.gridSearch(scatter, settings, train, { ...design, ...more });
const HELD = {
  "grid, plain": () => pw.gridSearch(smooth, windows, study, folds),
  "grid, steps that learn": () => pw.gridSearch(scatter, counts, study, { method: "venetian", folds: 5 }),
  "grid, shuffled folds": () => pw.gridSearch(scatter, counts, study, { method: "kfold", folds: 5, seed: 7 }),
  "grid, blocks": () => pw.gridSearch(scatter, counts, study, { method: "contiguous", folds: 3 }),
  "grid, folds by name": () => pw.gridSearch(scatter, counts, study, named),
  "grid, whole groups": () => pw.gridSearch(scatter, counts, grouped, { method: "groups" }),
  "grid, groups cut": () => pw.gridSearch(scatter, counts, grouped, folds),
  "grid, a count too many": () => pw.gridSearch(scatter, { components: [2, 39] }, study, folds),
  "grid, r2": () => pw.gridSearch(smooth, windows, study, { ...folds, scoring: "r2" }),
  "grid, mean of folds": () => pw.gridSearch(smooth, windows, study, { ...folds, aggregation: "mean-fold" }),
  "grid, weights": () => pw.gridSearch(scatter, counts, study, { ...folds, weights }),
  "grid, a function": () => pw.gridSearch(scatter, counts, study, { ...folds, scoring: mae, direction: "minimize" }),
  "grid, pcr and mlr": () => pw.gridSearch(({ k }) => (k ? P(pw.snv(), pw.pcr({ components: k })) : P(pw.selectFeatures({ features: [3, 12, 25] }), pw.mlr())), { k: [0, 2, 3] }, study, folds),
  "grid, a selector": () => pw.gridSearch(({ threshold }) => P(pw.foldPLSSelector({ method: "vip", threshold }), pw.pls({ components: 2 })), { threshold: [0.8, 1] }, study, folds),
  "grid, a refitted model": () => pw.gridSearch(({ k }) => P(pw.snv(), pw.huberPls({ components: k })), { k: [1, 2] }, study, folds),
  "grid, an imputer": () => pw.gridSearch(({ k }) => P(pw.fittedImputerStep(), pw.pls({ components: k })), { k: [1, 2] }, gapped, folds),
  "grid, two responses": () => pw.gridSearch(scatter, counts, two, folds),
  "grid, references left out": () => pw.gridSearch(({ k }) => P(pw.snv(), pw.pls({ components: k, missingY: "omit" })), { k: [1, 2, 3] }, lacking, folds),
  "random": () => pw.randomSearch(smooth, windows, study, { ...folds, numCandidates: 5, seed: 17 }),
  "random, folds drawn": () => pw.randomSearch(smooth, windows, study, { method: "kfold", folds: 4, splitSeed: 5, numCandidates: 4 }),
  "PLS path": () => pw.plsPathSearch(recipes, [1, 2, 3, 4], study, folds),
  "PLS path, a tolerance": () => pw.plsPathSearch(recipes, [1, 2, 3, 4], study, { ...folds, scoreTolerance: 0.05 }),
  "PLS path, groups": () => pw.plsPathSearch(recipes, [1, 2, 3], grouped, { method: "groups", groups: true }),
  "PLS path, two responses": () => pw.plsPathSearch(recipes, [1, 2, 3], two, folds),
  "PLS-DA path": () => pw.plsdaPathSearch(recipes, [1, 2, 3], study, folds),
  "PLS-DA path, blocks in time": async () => pw.plsdaPathSearch(recipes, [1, 2], study, { splits: await pw.makeSplits(n, { method: "time", numFolds: 3, initialTrainSize: 18 }) }),
  "crossValidate, repeats": async () => pw.crossValidate(scatter({ components: 3 }), study, { splits: await pw.makeSplits(n, { numFolds: 4, numRepeats: 3 }) }),
  "crossValidate, hold-outs": async () => pw.crossValidate(scatter({ components: 3 }), study, { splits: await pw.makeSplits(n, { method: "holdout", numRepeats: 3 }), scoring: "r2" }),
  "crossValidate, a partition of classes": async () => pw.crossValidate(P(pw.snv(), pw.plsda({ components: 2 })), study, { splits: await pw.makeSplits(n, { numFolds: 4 }) }),
  "crossValidate, neighbours": () => pw.crossValidate(P(pw.msc(), pw.knn({ neighbors: 3 })), study, folds),
  "permutation, plain": () => pw.permutationTest(smooth({ window: 7, components: 2 }), study, { cv: folds, numPermutations: 9 }),
  "permutation, steps that learn": () => pw.permutationTest(scatter({ components: 2 }), study, { cv: { ...folds, scoring: "r2" }, numPermutations: 9, exchangeabilityBlocks: lots }),
  "permutation, a selector": () => pw.permutationTest(P(pw.foldPLSSelector({ method: "vip", threshold: 1 }), pw.pls({ components: 2 })), study, { cv: folds, numPermutations: 5 }),
  "permutation, a refitted model": () => pw.permutationTest(P(pw.snv(), pw.huberPls({ components: 2 })), study, { cv: folds, numPermutations: 3 }),
  "permutation, a function with a regression score": () => pw.permutationTest((d) => pw.crossValidate(scatter({ components: 2 }), d, { ...folds, scoring: "rmse" }), study, { numPermutations: 9 }),
  "permutation, a function with a bare number": () => pw.permutationTest((d) => mae(d.y, study.y), study, { numPermutations: 9, direction: "minimize" }),
  "permutation, classes made from y": () =>
    pw.permutationTest(
      (d) => {
        const middle = [...study.y].sort((a, b) => a - b)[n / 2];
        return pw.crossValidate(P(pw.snv(), pw.plsda({ components: 2 })), new pw.Dataset({ ...d, classes: Array.from(d.y, (v) => (v < middle ? "low" : "high")) }), folds);
      },
      study,
      { numPermutations: 9 },
    ),
  "nested": () => pw.nestedValidate(inner(), study, folds),
  "nested, blocks inside": () => pw.nestedValidate(inner(), study, { ...folds, inner: { method: "contiguous", folds: 4 }, scoring: "mae" }),
  "nested, whole groups": () => pw.nestedValidate(inner(), grouped, { method: "groups" }),
  "nested, two responses": () => pw.nestedValidate(inner(), two, folds),
  "nested, own inner folds": () => pw.nestedValidate(inner(), study, { ...folds, innerSplits: (train) => train.ids.map((_, i) => i % 3) }),
  "intervals": () => pw.intervalPLSSearch(study, { width: 10, components: [1, 2, 3], ...folds }),
  "intervals, two recipes": () => pw.intervalPLSSearch(study, { width: 8, step: 4, components: [1, 2], preprocessingCandidates: [[pw.snv()], [pw.msc()]], foldIds: folds.foldIds.map((f) => f + 1), scoring: "r2", aggregation: "mean-fold" }),
  "intervals together, forward": () => pw.multiIntervalPLSSearch(study, { width: 10, components: [1, 2, 3], ...folds }),
  "intervals together, backward": () => pw.multiIntervalPLSSearch(study, { width: 10, components: [1, 2], strategy: "backward", ...folds }),
  "intervals together, all": () => pw.multiIntervalPLSSearch(study, { width: 10, components: [1, 2], strategy: "exhaustive", maxIntervals: 2, ...folds }),
  "screen": () => pw.screenPLS({ scatter: [null, pw.snv(), pw.msc()], smooth: [null, pw.savgol({ window: 7, polyOrder: 2, derivative: 1 })] }, [1, 2, 3], study, folds),
  "screen, classes": () => pw.screenPLSDA({ scatter: [null, pw.snv(), pw.msc()] }, [1, 2, 3], study, folds),
};

const bits = new DataView(new ArrayBuffer(8));
const hexOf = (v) => (bits.setFloat64(0, v), bits.getBigUint64(0).toString(16).padStart(16, "0"));
/** Everything in a result as text, numbers by their bits, a fitted model by its class and what it describes; times left out. */
function textOf(value, seen = new Set()) {
  if (typeof value === "number") return hexOf(value);
  if (value === null || typeof value !== "object") return typeof value === "function" ? "function" : String(JSON.stringify(value));
  if (seen.has(value)) return "again";
  seen.add(value);
  try {
    if (Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))) return `[${Array.from(value, (v) => textOf(v, seen)).join()}]`;
    const name = value.constructor?.name ?? "";
    if (/^Fitted/.test(name)) return `${name}(${[value.describe?.(), value.coef, value.intercept].map((part) => textOf(part ?? null, seen)).join()})`;
    return `${name === "Object" ? "" : name}{${Object.keys(value).filter((key) => key !== "seconds").sort().map((key) => `${key}:${textOf(value[key], seen)}`).join()}}`;
  } finally {
    seen.delete(value);
  }
}
/** What decides in a result: its best or only score, or the p-value and the statistic. */
const decides = (r) => Object.fromEntries(["bestScore", "score", "rmse", "pValue", "observedStatistic", "bestIndex"].filter((key) => typeof r[key] === "number").map((key) => [key, [hexOf(r[key]), r[key]]]));

console.log("\nWhat the searches gave before they took splits\n");
{
  const file = existsSync(FROZEN) ? JSON.parse(readFileSync(FROZEN, "utf8")) : { about: "What the searches of the public API give with folds, as it was before they moved to web/refits.js and took a list of splits. Written by node tools/check_searches.mjs --write, which adds results and never changes one; the script says how to read it.", results: {} };
  if (show !== undefined) {
    console.log(textOf(await HELD[show]()));
    process.exit(0);
  }
  for (const [name, run] of Object.entries(HELD)) {
    const result = await run();
    const now = { ...decides(result), sha256: createHash("sha256").update(textOf(result)).digest("hex") };
    if (!file.results[name] && write) file.results[name] = now;
    const held = file.results[name];
    check(name, JSON.stringify(now) === JSON.stringify(held), `${JSON.stringify(now)}\n         held: ${JSON.stringify(held)}`);
  }
  const gone = Object.keys(file.results).filter((name) => !HELD[name]);
  check(`${Object.keys(HELD).length} results, none of those held left out`, !gone.length, gone.join(", "));
  if (write) writeFileSync(FROZEN, `${JSON.stringify(file, null, 1)}\n`);
}

// ------------------------------------------------------------ lists of splits

const fixture = (name) => JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/${name}.json`, "utf8"));
const upstream = fixture("searches_patworks");
const reference = fixture("searches_reference");
const apart = (a, b) => (a.length === b.length ? Array.from(a).reduce((worst, v, i) => Math.max(worst, Number.isNaN(v) && Number.isNaN(b[i]) ? 0 : Math.abs(v - b[i])), 0) : Infinity);
const within = (what, value, limit) => check(`${what}: ${value.toExponential(1)} (limit ${limit})`, value <= limit);
const alike = (a, b) => a.length === b.length && a.length > 0 && a.every((v, i) => Object.is(v, b[i]));
const refusal = async (run) => {
  try {
    await run();
    return "it ran";
  } catch (error) {
    return `${error.code} ${error.details?.id ?? ""}: ${error.message}`;
  }
};
/** What was held out, one split after the other. */
const heldOf = (result) => Array.from((result.bestCV ?? result).pooledPredictions.values);
const small = (X, y) =>
  new pw.Dataset({ name: "small", axis: Float64Array.from(X[0], (_, j) => j), axisName: "variable", axisUnit: "index", X: Float64Array.from(X.flat()), ids: X.map((_, i) => `r${i + 1}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), ...y });

/**
 * One regression template for each way a search cross-validates: the engine's
 * loop, with steps that learn and without, and the refit of every split, for
 * a chain with a selector (whose folds have a loop of their own in the engine),
 * another model, gaps, missing references and several responses.
 */
const LOOPS = {
  "row by row, engine": [() => smooth({ window: 7, components: 3 }), study],
  "steps that learn, engine": [() => scatter({ components: 3 }), study],
  "PCR, engine": [() => P(pw.msc(), pw.pcr({ components: 2 })), study],
  "a selector": [() => P(pw.foldPLSSelector({ method: "vip", threshold: 0.8 }), pw.pls({ components: 2 })), study],
  "another model": [() => P(pw.msc(), pw.huberPls({ components: 2 })), study],
  "an ensemble": [() => pw.predictionEnsemble([scatter({ components: 2 }), P(pw.snv(), pw.pls({ components: 3 }))]), study],
  "gaps": [() => P(pw.fittedImputerStep(), pw.pls({ components: 2 })), gapped],
  "missing references": [() => P(pw.msc(), pw.pls({ components: 2, missingY: "omit" })), lacking],
  "two responses": [() => scatter({ components: 3 }), two],
};
const DESIGNS = Object.fromEntries(Object.entries(reference.designs).map(([name, { splits }]) => [name, splits]));

/** What a search over one or more templates must give on a list of splits: `search(templates, data, options)` gives gridSearch's result. `takes`: the ways it has. */
async function onSplits(search, takes = () => true) {
  for (const [loop, [make, d]] of Object.entries(LOOPS).filter(([, [make]]) => takes(make()))) {
    const q = d.responseNames.length;
    const one = (options) => search([make()], d, { refit: false, ...options });
    let worst = 0;
    let shown = true;
    for (const splits of Object.values(DESIGNS)) {
      for (const scoring of [{}, { scoring: "r2" }, { scoring: "mae", aggregation: "mean-fold", weights: all.map((i) => 1 + (i % 2)) }]) {
        const found = await one({ splits, ...scoring });
        const cv = await pw.crossValidate(make(), d, { splits, ...scoring });
        worst = Math.max(worst, apart(heldOf(found), heldOf(cv)), Math.abs(found.bestScore - cv.score), apart(found.bestCV.foldScores, cv.foldScores), Math.abs(found.bestCV.pooledScore - cv.pooledScore), Math.abs(found.bestCV.meanScore - cv.meanScore));
        shown &&= ["method", "numSplits", "isPartition", "foldIds"].every((key) => found[key] === cv[key]) && JSON.stringify([found.splits, found.testCounts, found.bestCV.pooledSampleIndices, found.bestCV.unscoredIds]) === JSON.stringify([cv.splits, cv.testCounts, cv.pooledSampleIndices, cv.unscoredIds]) && found.numFolds === splits.length;
        shown &&= (found.bestCV.predictions === null) === (cv.predictions === null) && found.bestCV.splitPredictions.every((part, k) => alike(part.ids, cv.splitPredictions[k].ids));
      }
    }
    within(`${loop}: one candidate is crossValidate() of it, on four lists`, worst, 1e-12);
    check(`${loop}: and says the same of the splits`, shown);

    // Each repeat by itself, as fold ids.
    const repeats = DESIGNS.repeats;
    const together = heldOf(await one({ splits: repeats }));
    let same = true;
    for (let r = 0; r < 5; r++) {
      const own = repeats.slice(5 * r, 5 * r + 5);
      const foldIds = all.map((i) => own.findIndex((s) => s.testIndices.includes(i)));
      const alone = (await one({ foldIds })).bestCV.predictions.values;
      same &&= alike(own.flatMap((s) => s.testIndices).flatMap((i) => Array.from(alone.slice(i * q, (i + 1) * q))), together.slice(r * n * q, (r + 1) * n * q));
    }
    check(`${loop}: each of five repeats is that repeat alone, to the bit`, same);

    // Nothing of a row reaches the splits whose lists do not have it.
    let still = true;
    for (const name of ["time", "own lists"]) {
      const splits = DESIGNS[name];
      const before = await one({ splits });
      for (const [k, { trainIndices, testIndices }] of splits.entries()) {
        const X = Float64Array.from(d.X);
        const Y = Float64Array.from(d.Y);
        for (const i of all) {
          if (trainIndices.includes(i)) continue;
          for (let j = 0; j < q; j++) if (!Number.isNaN(Y[i * q + j])) Y[i * q + j] = 50 + i * (j + 1);
          if (!testIndices.includes(i)) for (let j = 0; j < p; j++) X[i * p + j] = 1 + ((7 * i + 5 * j) % 11);
        }
        const changed = new pw.Dataset({ ...d, X, ...(q > 1 ? { y: undefined, responseName: undefined, responseUnit: undefined, Y, responseNames: d.responseNames, responseUnits: d.responseUnits } : { y: Y }) });
        const after = await search([make()], changed, { splits, refit: false });
        still &&= alike(Array.from(after.bestCV.splitPredictions[k].values), Array.from(before.bestCV.splitPredictions[k].values));
      }
    }
    check(`${loop}: a split's predictions do not change with the rows outside it, nor with the references it holds out`, still);
  }
}

/** gridSearch() of templates by their place. */
const grid = (templates, d, options) => pw.gridSearch(({ k }) => templates[k], { k: templates.map((_, k) => k) }, d, options);

console.log(`\nPATworks' tests of splits (${upstream.patworksCommit.slice(0, 7)})\n`);
{
  const { regressionData, twoResponses } = upstream;
  const d = small(regressionData.X, { y: Float64Array.from(regressionData.y) });
  for (const name of ["holdout", "repeatedRows"]) {
    const { splits, components, testCounts, recoversWithin } = upstream[name];
    const { bestCV, isPartition, testCounts: counts, bestScore } = await pw.gridSearch(({ k }) => P(pw.meanCenter(), pw.pls({ components: k })), { k: [1, components] }, d, { splits });
    check(`${name}: no partition, no predictions by row, and how often each row is held out`, !isPartition && bestCV.predictions === null && alike(counts, testCounts), counts.join());
    within(`${name}: ${components} components recover the response of each split`, Math.max(bestScore, ...bestCV.splitPredictions.map((part, k) => apart(part.values, splits[k].testIndices.map((i) => regressionData.y[i])))), recoversWithin);
  }
  const { splits, components, testCounts } = upstream.partialRows;
  const both = small(twoResponses.X, { Y: Float64Array.from(twoResponses.Y.flat()), responseNames: ["a", "b"], responseUnits: ["", ""] });
  const found = await pw.gridSearch(({ k }) => P(pw.pls({ components: k })), { k: components }, both, { splits, refit: false });
  check("partialRows, two responses: the counts, and the rows of each split", alike(found.testCounts, testCounts) && found.bestCV.predictions === null && found.bestCV.splitPredictions.every((part, k) => alike(part.ids, splits[k].testIndices.map((i) => `r${i + 1}`))));
  const path = await pw.plsPathSearch([[]], components, both, { splits, refit: false });
  check("partialRows, plsPathSearch(): the counts and the rows of each split, and no prediction by row", !path.isPartition && path.bestCV.predictions === null && alike(path.testCounts, testCounts) && JSON.stringify(path.splits.map((s) => s.testIndices)) === JSON.stringify(splits.map((s) => s.testIndices)));
  within("partialRows: plsPathSearch() is gridSearch(): the mean scores, and what the second split predicts", Math.max(apart(path.results.map((r) => r.meanScore), found.results.map((r) => r.meanScore)), apart(path.bestCV.splitPredictions[1].values, found.bestCV.splitPredictions[1].values)), 2e-12);
  const { oneRow, withoutWeight, leaveOneOut } = upstream;
  const single = await pw.plsPathSearch([[]], oneRow.components, both, { splits: oneRow.splits, refit: false });
  const [last] = single.bestCV.splitPredictions;
  within("oneRow: two responses of one row score the mean of their errors", Math.abs(single.bestScore - (Math.abs(last.values[0] - twoResponses.Y[17][0]) + Math.abs(last.values[1] - twoResponses.Y[17][1])) / 2), oneRow.within);
  const unweighed = await refusal(() => pw.plsPathSearch([[]], withoutWeight.components, small(twoResponses.X, { y: Float64Array.from(twoResponses.Y, (row) => row[0]) }), { splits: withoutWeight.splits, weights: withoutWeight.weights, scoring: () => 1, direction: "minimize", aggregation: "mean-fold", errorAction: "error" }));
  check("withoutWeight: a split without weight has no mean", unweighed.includes(withoutWeight.error), unweighed);
  const loo = small(leaveOneOut.X, { y: Float64Array.from(leaveOneOut.y) });
  const alone = await pw.plsPathSearch([[]], leaveOneOut.components, loo, { splits: await pw.makeSplits(loo, { method: "loo" }), scoring: "r2", aggregation: "pooled" });
  check("leaveOneOut: no mean of the folds, and the same number of components", alone.results.every((r) => Number.isNaN(r.meanScore)) && alone.bestNumComponents === leaveOneOut.bestNumComponents);
  within("leaveOneOut: pooled R2", Math.abs(alone.bestScore - leaveOneOut.bestScore), leaveOneOut.within);
  const design = await pw.makeSplits(study, { numFolds: upstream.direction.numFolds });
  const directed = (direction) => pw.gridSearch(scatter, { components: upstream.direction.components }, study, { splits: design, direction });
  const said = await refusal(() => directed("maximize"));
  check("direction: against the metric that \"auto\" chose, refused", said.startsWith(`DIRECTION_CONFLICT ${upstream.direction.maximize}: `), said);
  check("direction: with it, taken", (await directed("minimize")).direction === upstream.direction.minimize);
}

console.log("\ngridSearch on splits: formulas in NumPy, and scikit-learn's GridSearchCV\n");
{
  const steps = { snv: pw.snv, msc: pw.msc };
  const grids = Object.entries(steps).flatMap(([step]) => reference.components.map((components) => ({ step, components })));
  const factory = ({ step, components }) => P(steps[step](), pw.pls({ components }));
  for (const [name, { splits, testCounts, candidates, gridSearchCV }] of Object.entries(reference.designs)) {
    const runs = { rmse: {}, r2: { scoring: "r2" }, weighted: { weights: reference.weights } };
    const worst = { pooled: 0, mean: 0, folds: 0 };
    for (const [key, options] of Object.entries(runs)) {
      const { results, testCounts: counts } = await pw.gridSearch(factory, grids, study, { splits, refit: false, ...options });
      if (!alike(counts, testCounts)) worst.pooled = Infinity;
      results.forEach((row, k) => {
        const expected = candidates[k][key];
        worst.pooled = Math.max(worst.pooled, Math.abs(row.score - expected.pooled));
        worst.mean = Math.max(worst.mean, Math.abs(row.meanScore - expected.mean));
        worst.folds = Math.max(worst.folds, apart(row.foldScores, expected.folds));
      });
    }
    within(`${name}, ${splits.length} splits: RMSE, R2 and weighted RMSE of ${grids.length} candidates, pooled, their means and each split's`, Math.max(...Object.values(worst)), 1e-11);
    const mean = await pw.gridSearch(factory, grids, study, { splits, aggregation: "mean-fold", refit: false });
    within(`${name}: the mean over the splits against GridSearchCV`, apart(mean.results.map((row) => row.score), gridSearchCV.mean), 1e-11);
    check(`${name}: and the same choice`, mean.bestIndex === gridSearchCV.bestIndex && mean.bestIndex === mean.results.findIndex((row) => row.rank === 1));
    const best = await pw.gridSearch(factory, grids, study, { splits, refit: false });
    within(`${name}: the predictions of the best`, apart(heldOf(best), candidates[best.bestIndex].predictions), 1e-11);
  }
}

console.log("\ngridSearch on splits: every way it cross-validates\n");
await onSplits(grid);

console.log("\ngridSearch on splits: folds, time, groups and edges\n");
{
  // Folds given as splits are the folds.
  const design = await pw.makeSplits(study, { numFolds: 4, seed: 11 });
  let same = true;
  for (const [make, d] of Object.values(LOOPS)) {
    const [ids, list, plain] = [await grid([make()], d, { foldIds: design.foldIds }), await grid([make()], d, { splits: design }), await grid([make()], d, { splits: design.splits })];
    const { numSplits, splits, testCounts, isPartition, bestCV: { splitPredictions, pooledPredictions, pooledSampleIndices, splits: _, testCounts: tested, isPartition: once, ...bestCV }, ...rest } = list;
    same &&= textOf({ ...rest, bestCV }) === textOf(ids) && textOf(plain) === textOf(list) && isPartition && once && numSplits === 4 && [...testCounts, ...tested].every((c) => c === 1);
    same &&= splitPredictions.every((part, k) => alike(part.ids, splits[k].testIndices.map((i) => d.ids[i]))) && alike(pooledSampleIndices, splits.flatMap((s) => s.testIndices));
    const q = d.responseNames.length;
    same &&= alike(Array.from(pooledPredictions.values), pooledSampleIndices.flatMap((i) => Array.from(ids.bestCV.predictions.values.slice(i * q, (i + 1) * q))));
  }
  check("folds given as splits give what their fold ids give, bit for bit, and the splits beside it", same);
  // Every row held out once, but not trained on all others: no folds, and predictions by row all the same.
  const gappedBlocks = [0, 1, 2].map((k) => ({ trainIndices: all.filter((i) => Math.floor(i / 12) !== k && i % 12 !== 0), testIndices: all.filter((i) => Math.floor(i / 12) === k).reverse() }));
  const blocks = await pw.gridSearch(scatter, counts, study, { splits: gappedBlocks });
  check("every row held out once, trained on part of the others: predictions by row", blocks.isPartition && blocks.foldIds === null && blocks.method === "splits" && alike(blocks.bestCV.predictions.ids, study.ids) && gappedBlocks.every(({ testIndices }, k) => testIndices.every((i, j) => Object.is(blocks.bestCV.predictions.values[i], blocks.bestCV.splitPredictions[k].values[j]))));

  // Rows that do not stand in the order of time.
  const measured = all.map((i) => (i * 23) % n);
  const dated = new pw.Dataset({ ...study, samples: [{ name: "measured", values: measured }] });
  const time = await pw.makeSplits(dated, { method: "time", numFolds: 4, initialTrainSize: 20, testSize: 4, orderBy: "measured" });
  const forward = await pw.gridSearch(scatter, counts, dated, { splits: time });
  check("time: the latest training row of every split comes before its earliest test row", forward.splits.every(({ trainIndices, testIndices }) => Math.max(...trainIndices.map((i) => measured[i])) < Math.min(...testIndices.map((i) => measured[i]))) && forward.splits.length === 4);
  const sorted = study.take(all.slice().sort((a, b) => measured[a] - measured[b]));
  const inOrder = await pw.gridSearch(scatter, counts, sorted, { splits: await pw.makeSplits(n, { method: "time", numFolds: 4, initialTrainSize: 20, testSize: 4 }) });
  within("time: the same as with the rows sorted by hand", Math.max(apart(heldOf(forward), heldOf(inOrder)), apart(forward.results.map((r) => r.score), inOrder.results.map((r) => r.score))), 1e-12);
  check("a design with its rows' groups cut says how many splits do", (await pw.gridSearch(scatter, counts, grouped, { splits: DESIGNS["hold-outs"] })).warnings.some((text) => /^3 of 3 splits put rows of one Lot in training and test, so this estimate is optimistic for new groups\.$/.test(text)));

  // The score of a pool by hand, with a function too.
  const sse = (y, predicted) => y.reduce((sum, v, i) => sum + (v - predicted[i]) ** 2, 0);
  for (const [name, splits] of Object.entries(DESIGNS)) {
    const { bestCV } = await pw.gridSearch(scatter, counts, study, { splits });
    const truth = bestCV.pooledSampleIndices.map((i) => study.y[i]);
    const asked = await pw.gridSearch(scatter, counts, study, { splits, scoring: sse, direction: "minimize" });
    const total = sse(asked.bestCV.pooledSampleIndices.map((i) => study.y[i]), heldOf(asked));
    within(`${name}: the pooled score is the metric over all that was held out, a function's too`, Math.max(Math.abs(bestCV.score - Math.sqrt(sse(truth, heldOf({ bestCV })) / truth.length)), Math.abs(asked.bestScore - total)), 1e-12);
    check(`${name}: ... which chooses as the RMSE does`, asked.bestIndex === (await pw.gridSearch(scatter, counts, study, { splits, refit: false })).bestIndex);
  }

  // One split; rows never held out, and three times.
  const early = all.slice(0, 20);
  const single = await pw.gridSearch(scatter, counts, study, { splits: [{ trainIndices: early, testIndices: [30, 21] }] });
  check("one split is enough", single.numSplits === 1 && single.results.every((r) => r.status === "passed" && r.foldScores.length === 1) && alike(single.bestCV.pooledPredictions.ids, ["S31", "S22"]));
  const often = await pw.gridSearch(scatter, counts, study, { splits: [[30, 31], [30, 33], [32, 30]].map((testIndices) => ({ trainIndices: early, testIndices })) });
  check("a row held out three times counts three times, one never held out not at all", often.testCounts[30] === 3 && often.testCounts[35] === 0 && often.bestCV.pooledPredictions.values.length === 6);
  const short = await pw.gridSearch(scatter, { components: [2, 7, 5, 6] }, study, { splits: [{ trainIndices: all.slice(0, 6), testIndices: [7, 8] }, { trainIndices: all.slice(0, 18), testIndices: [20] }] });
  check("a count above the shortest training list fails alone, and says why", short.results.map((r) => r.status).join() === "passed,failed,passed,passed" && short.results[1].errorId === "patworks:regression:TooManyComponents" && /smallest training set has 6 samples; choose at most 6/.test(short.results[1].errorMessage), short.results[1].errorMessage);
  const none = all.map((i) => (i === 7 || i === 8 ? 0 : 1));
  const splits = [{ trainIndices: early.slice(9), testIndices: [7, 8] }, { trainIndices: early, testIndices: [20, 21] }];
  const pooled = await pw.gridSearch(scatter, counts, study, { splits, weights: none });
  check("a split without weight: NaN beside a pooled score", pooled.results.every((r) => Number.isNaN(r.foldScores[0]) && Number.isFinite(r.score)));
  const unweighted = await refusal(() => pw.gridSearch(scatter, counts, study, { splits, weights: none, aggregation: "mean-fold" }));
  check("... and an error for the mean of the splits", /^NO_SUCCESSFUL_CANDIDATES .*Every test split needs positive total weight/.test(unweighted), unweighted);

  // What fails in a split names it, in the engine and where it is refitted; a row in no list does not count.
  const flat = new pw.Dataset({ ...study, X: study.X.map((v, k) => (Math.floor(k / p) === 34 ? 1 : v)) });
  const without = [{ trainIndices: early, testIndices: [22, 23] }];
  const among = await pw.gridSearch(({ components }) => P(pw.snv(), pw.msc(), pw.pls({ components })), counts, flat, { splits: without, refit: false });
  check("a flat spectrum in no list stops no candidate", among.results.every((r) => r.status === "passed"), among.results[0].errorMessage);
  for (const [name, make] of Object.entries({ engine: () => P(pw.msc(), pw.snv(), pw.pls({ components: 2 })), "a refit": () => P(pw.msc(), pw.snv(), pw.huberPls({ components: 2 })) })) {
    const said = await refusal(() => grid([make()], flat, { splits: [...without, { trainIndices: early, testIndices: [34, 33] }], errorAction: "error" }));
    check(`a flat spectrum in the second list (${name}): refused by the name of the row`, /^FLAT_SPECTRUM .*S35/.test(said), said);
  }
  const one = new pw.Dataset({ ...study, X: study.X.map((v, k) => (k < 6 * p ? study.X[k % p] : v)) });
  const still = [...without, { trainIndices: all.slice(0, 6), testIndices: [34] }];
  for (const [name, make] of Object.entries({ engine: () => P(pw.pcr({ components: 2 })), "a refit": () => pw.predictionEnsemble([P(pw.pcr({ components: 2 })), P(pw.pcr({ components: 1 }))]) })) {
    const said = await refusal(() => grid([make()], one, { splits: still, errorAction: "error" }));
    check(`one spectrum six times as the second training list (${name}): the split is named`, /Split 2 of 2: /.test(said), said);
  }

  // A figure of what was held out needs one prediction for each sample.
  const figure = await refusal(async () => pw.plots.predicted((await pw.gridSearch(scatter, counts, study, { splits: DESIGNS.repeats })).bestCV, study));
  check("a figure of repeated predictions says that the samples have several", /tested 36 samples more than once/.test(figure), figure);
  const drawn = await refusal(async () => pw.plots.predicted(blocks.bestCV, study));
  check("... and draws those of a design that holds each out once", drawn === "it ran", drawn);

  // The designs that are refused.
  const time1 = DESIGNS.time;
  const refused = {
    "splits and folds": [{ splits: time1, folds: 5 }, "INVALID_SPLIT patworks:modelSelection:AmbiguousSplits: "],
    "splits and fold ids": [{ splits: time1, ...folds }, "INVALID_SPLIT patworks:modelSelection:AmbiguousSplits: "],
    "no split at all": [{ splits: [] }, "INVALID_SPLIT patworks:modelSelection:InvalidSplits: "],
    "a row on both sides": [{ splits: [{ trainIndices: [0, 1, 2], testIndices: [2] }] }, "INVALID_SPLIT patworks:modelSelection:InvalidSplits: "],
    "a row twice": [{ splits: [{ trainIndices: [0, 1, 1], testIndices: [2] }] }, "INVALID_SPLIT patworks:modelSelection:InvalidSplits: "],
    "a row that is not there": [{ splits: [{ trainIndices: [0, 1, n], testIndices: [2] }] }, "INVALID_SPLIT patworks:modelSelection:InvalidSplits: "],
    "groups cut by splits": [{ splits: time1, groups: all.map((i) => i % 5) }, "GROUP_LEAKAGE patworks:modelSelection:GroupLeakage: Split 1 "],
    "groups of no name": [{ ...folds, groups: "" }, "INVALID_OPTION "],
    "groups cut by folds": [{ ...folds, groups: lots }, "GROUP_LEAKAGE patworks:modelSelection:GroupLeakage: Split 1 "],
  };
  for (const [name, [options, words]] of Object.entries(refused)) {
    const said = await refusal(() => pw.gridSearch(scatter, counts, study, options));
    check(`${name}: refused`, said.startsWith(words), said);
  }
  const whole = await pw.makeSplits(grouped, { method: "group", numFolds: 3, groups: true, numRepeats: 2 });
  const kept = await pw.gridSearch(scatter, counts, grouped, { splits: whole, groups: true });
  check("whole groups held out twice, their groups asked for: taken, without a warning", kept.numSplits === 6 && kept.testCounts.every((c) => c === 2) && !kept.warnings.length, kept.warnings.join(" "));
  check("... and with folds of whole groups", (await pw.gridSearch(scatter, counts, grouped, { method: "groups", groups: true })).method === "groups");

  // randomSearch draws and hands on.
  const every = await pw.randomSearch(smooth, windows, study, { splits: DESIGNS.repeats, numCandidates: 12, refit: false });
  const list = await pw.gridSearch(smooth, windows, study, { splits: DESIGNS.repeats, refit: false });
  check("randomSearch() of every candidate is the grid", every.results.every((row) => Object.is(row.score, list.results[every.candidateIndices[row.candidate]].score)) && every.bestScore === list.bestScore && every.numSplits === 25);
  const both = await refusal(() => pw.randomSearch(smooth, windows, study, { splits: time1, splitSeed: 5 }));
  check("randomSearch() with splits and splitSeed: refused by that name", /AmbiguousSplits: .*split options \(splitSeed\)/.test(both), both);
}

console.log("\nplsPathSearch on splits\n");
{
  const recipes = [[pw.snv()], [pw.msc()]];
  const { components } = reference;
  let others = 0;
  for (const [name, { splits, candidates, gridSearchCV }] of Object.entries(reference.designs)) {
    const pooled = await pw.plsPathSearch(recipes, components, study, { splits, refit: false });
    const mean = await pw.plsPathSearch(recipes, components, study, { splits, refit: false, aggregation: "mean-fold" });
    within(`${name}: the RMSE of every recipe and number of components, in NumPy and by GridSearchCV`, Math.max(apart(pooled.results.map((r) => r.score), candidates.map((c) => c.rmse.pooled)), apart(mean.results.map((r) => r.score), gridSearchCV.mean)), 1e-11);
    // A tolerance, from 2 components on: the fewest with a score as near to the best (in two of the four designs another than the best).
    const rows = candidates.map((c) => ({ ...c, score: c.rmse.pooled })).filter((c) => c.components > 1);
    const place = (c) => rows.indexOf(c);
    const lowest = (list) => list.reduce((best, c) => (c.score < best.score ? c : best));
    const [top, fewest] = [lowest(rows), lowest(rows.filter((c) => c.components === 2))];
    const near = await pw.plsPathSearch(recipes, components.slice(1), study, { splits, refit: false, scoreTolerance: 1.001 * (fewest.score - top.score) });
    check(`${name}: with a tolerance the fewest components, of the recipes with these the best`, near.optimalIndex === place(top) && near.bestIndex === place(fewest) && near.bestScore === near.results[near.bestIndex].score && near.optimalScore === near.results[near.optimalIndex].score);
    within(`${name}: ... and its held-out predictions, of every split`, Math.max(apart(heldOf(near), fewest.predictions), Math.abs(near.bestCV.score - fewest.score)), 1e-11);
    others += top !== fewest;
  }
  check("... which was another than the best in two designs", others === 2);
  await onSplits(([template], d, options) => pw.plsPathSearch([template.steps.slice(0, -1)], [template.steps.at(-1).components], d, options), (template) => template.steps?.at(-1).op === "pls1" && template.steps.at(-1).missingY !== "omit");

  const design = await pw.makeSplits(study, { numFolds: 4, seed: 11 });
  const [ids, list] = [await pw.plsPathSearch(recipes, components, study, { foldIds: design.foldIds, scoreTolerance: 0.05 }), await pw.plsPathSearch(recipes, components, study, { splits: design, scoreTolerance: 0.05 })];
  const { splits: _, testCounts: _t, numSplits, isPartition, bestCV: { splitPredictions, pooledPredictions, pooledSampleIndices, splits: _s, testCounts: _c, isPartition: _p, ...bestCV }, ...rest } = list;
  check("folds given as splits give what their fold ids give, bit for bit", textOf({ ...rest, bestCV }) === textOf(ids) && isPartition && numSplits === 4);
  const short = await pw.plsPathSearch([[]], [2, 7, 5], study, { splits: [{ trainIndices: all.slice(0, 6), testIndices: [7, 8] }, { trainIndices: all.slice(0, 18), testIndices: [20] }] });
  check("a count above the shortest training list fails alone", short.results.map((r) => r.status).join() === "passed,failed,passed" && short.results[1].errorId === "patworks:regression:TooManyComponents", short.results[1].errorMessage);
  const refused = {
    "splits and folds": [{ splits: design, folds: 5 }, "INVALID_SPLIT patworks:modelSelection:AmbiguousSplits: "],
    "groups cut by splits": [{ splits: DESIGNS.time, groups: all.map((i) => i % 5) }, "GROUP_LEAKAGE patworks:modelSelection:GroupLeakage: Split 1 "],
    "groups cut by folds": [{ ...folds, groups: lots }, "GROUP_LEAKAGE patworks:modelSelection:GroupLeakage: Split 1 "],
  };
  for (const [name, [options, words]] of Object.entries(refused)) {
    const said = await refusal(() => pw.plsPathSearch(recipes, components, study, options));
    check(`${name}: refused`, said.startsWith(words), said);
  }
}

console.log(`\n(${((performance.now() - t0) / 1000).toFixed(1)} s)`);
console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks of the searches passed");
process.exit(failures ? 1 : 0);
