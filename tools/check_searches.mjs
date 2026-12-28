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
const mean2 = (y, predicted) => y.reduce((sum, v, i) => sum + (v - predicted[i]) ** 2, 0) / y.length;
const all42 = [...Array(42).keys()];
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
/** A result as it was held: since pairedModelComparison() pairs repeats, a list of splits keeps the repeat and fold that makeSplits() gave each. */
const asHeld = (r) => (r.splits?.some((split) => "repeat" in split) ? { ...r, splits: r.splits.map(({ repeat: _, fold: __, ...split }) => split) } : r);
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
    // The path searches have told the recipes they tried (`candidates`) only since the figures of pw.plots read them: these
    // are looked at by themselves, and everything else bit for bit.
    const { candidates, ...rest } = await run();
    const isPath = /^PLS(-DA)? path/.test(name);
    const result = isPath ? rest : { ...rest, ...(candidates !== undefined && { candidates }) };
    if (isPath) check(`${name}: the recipes stand in the places that its results name`, Array.isArray(candidates) && candidates.every(Array.isArray) && [...new Set(result.results.map(({ candidate }) => candidate))].sort((a, b) => a - b).join() === [...candidates.keys()].join() && JSON.stringify(candidates[result.bestCandidate].map(({ op }) => op)) === JSON.stringify((result.bestSteps ?? result.bestEstimator.steps).map(({ op }) => op).slice(0, candidates[result.bestCandidate].length)), JSON.stringify(candidates));
    const now = { ...decides(result), sha256: createHash("sha256").update(textOf(asHeld(result))).digest("hex") };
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
  for (const [loop, [make, d]] of Object.entries(LOOPS).filter(([, [make, d]]) => takes(make(), d))) {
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

console.log("\ncrossValidate of classifiers on splits\n");
/** Classifiers for each way their steps and models are fitted, with the names they have in the reference. */
const LABELLING = {
  plsda: () => P(pw.snv(), pw.plsda({ components: 3 })),
  knn: () => P(pw.snv(), pw.knn({ neighbors: 5, distanceWeight: "inverse" })),
  lda: () => P(pw.snv(), pw.discriminantAnalysis({ regularization: 0.1 })),
  "plsda, steps that learn": () => P(pw.msc(), pw.plsda({ components: 2 })),
  "simca, strict": () => P(pw.snv(), pw.simca({ components: 1 })),
  "simca, the nearest": () => P(pw.msc(), pw.simca({ components: 1, predictionRule: "mostprobable" })),
  svmda: () => P(pw.snv(), pw.standardScale(), pw.svmda()),
};
{
  check("the classes of the reference", alike(study.classes, reference.classes));
  for (const name of ["knn", "lda", "plsda"]) {
    let [labels, worst] = [true, 0];
    for (const { splits, classifiers } of Object.values(reference.designs)) {
      const expected = classifiers[name];
      const accuracy = await pw.crossValidate(LABELLING[name](), study, { splits, scoring: "accuracy" });
      const { pooledScore: balanced } = await pw.crossValidate(LABELLING[name](), study, { splits, scoring: "balancedAccuracy", aggregation: "mean-fold" });
      labels &&= alike(accuracy.pooledPredictions.labels, expected.labels);
      const { metrics } = accuracy;
      worst = Math.max(worst, Math.abs(accuracy.score - expected.accuracy), Math.abs(balanced - expected.balancedAccuracy), Math.abs(metrics.balancedAccuracy - expected.balancedAccuracy), Math.abs(metrics.mcc - expected.mcc), apart(accuracy.foldScores, expected.folds), Math.abs(accuracy.meanScore - expected.folds.reduce((a, b) => a + b) / splits.length));
    }
    check(`${name}: the held-out labels of four designs, in Python`, labels);
    within(`${name}: accuracy, balanced accuracy and MCC of scikit-learn`, worst, 1e-12);
  }
  const lists = (p) => ["labels", "strict", "nearest", "membership", "rejected", "ambiguous"].map((key) => p[key] ?? null);
  const text = (p, at = [...p.labels.keys()]) => JSON.stringify(lists(p).map((list) => list && at.map((k) => list[k])));
  for (const [name, make] of Object.entries(LABELLING)) {
    // By hand: the training rows of each split fitted, its test rows predicted. membership in the classes of all rows.
    let same = true;
    for (const splits of Object.values(DESIGNS)) {
      const cv = await pw.crossValidate(make(), study, { splits });
      const { classes } = cv.pooledPredictions;
      for (const [k, { trainIndices, testIndices }] of splits.entries()) {
        const fitted = await make().fit(study.take(trainIndices));
        const said = await fitted.predict(study.take(testIndices));
        const membership = said.membership?.map((row) => classes.map((c) => said.classes.includes(c) && row[said.classes.indexOf(c)]));
        same &&= text(cv.splitPredictions[k]) === text({ ...said, membership }) && alike(cv.splitPredictions[k].ids, testIndices.map((i) => study.ids[i]));
        fitted.dispose();
      }
      const whole = cv.splitPredictions.flatMap((part) => part.labels);
      same &&= alike(cv.pooledPredictions.labels, whole) && alike(cv.pooledSampleIndices, splits.flatMap((s) => s.testIndices)) && cv.predictions === null && cv.foldIds === null;
      const truth = cv.pooledSampleIndices.map((i) => study.classes[i]);
      const share = whole.filter((label, k) => label === truth[k]).length / whole.length;
      const recalls = [...new Set(truth)].map((c) => whole.filter((label, k) => truth[k] === c && label === c).length / truth.filter((t) => t === c).length);
      const balanced = recalls.reduce((a, b) => a + b) / recalls.length;
      same &&= Math.abs(cv.metrics.accuracy - share) < 1e-15 && Math.abs(cv.metrics.balancedAccuracy - balanced) < 1e-15 && cv.score === cv.metrics[name.startsWith("plsda") ? "balancedAccuracy" : "accuracy"] && cv.score === cv.pooledScore;
      if (name.startsWith("simca")) same &&= cv.notAssigned === whole.filter((label) => label === null).length && cv.rejected === cv.pooledPredictions.rejected.filter(Boolean).length && cv.ambiguous === cv.pooledPredictions.ambiguous.filter(Boolean).length;
    }
    check(`${name}: every split is a fit by hand on its training rows, on four lists, and the scores are counted from the labels`, same);

    // Each repeat by itself, as fold ids.
    const repeats = DESIGNS.repeats;
    const together = (await pw.crossValidate(make(), study, { splits: repeats })).pooledPredictions;
    let alone = true;
    for (let r = 0; r < 5; r++) {
      const own = repeats.slice(5 * r, 5 * r + 5);
      const { predictions } = await pw.crossValidate(make(), study, { foldIds: all.map((i) => own.findIndex((s) => s.testIndices.includes(i))) });
      alone &&= text(predictions, own.flatMap((s) => s.testIndices)) === text(together, all.map((k) => r * n + k));
    }
    check(`${name}: each of five repeats is that repeat alone`, alone);

    // Nothing of a row reaches the splits whose lists do not have it, nor the class of a held-out row its prediction.
    let still = true;
    for (const design of ["time", "own lists"]) {
      const splits = DESIGNS[design];
      const before = await pw.crossValidate(make(), study, { splits });
      for (const [k, { trainIndices, testIndices }] of splits.entries()) {
        const X = Float64Array.from(study.X, (v, at) => {
          const i = Math.floor(at / p);
          return trainIndices.includes(i) || testIndices.includes(i) ? v : 1 + ((7 * i + 5 * (at % p)) % 11);
        });
        const changed = new pw.Dataset({ ...study, X, classes: study.classes.map((c, i) => (trainIndices.includes(i) ? c : "abc"[("abc".indexOf(c) + 1 + (i % 2)) % 3])) });
        still &&= text((await pw.crossValidate(make(), changed, { splits })).splitPredictions[k]) === text(before.splitPredictions[k]);
      }
    }
    check(`${name}: a split's labels do not change with the rows outside it, nor with the classes it holds out`, still);
  }

  // Folds given as splits; every row once, trained on part of the others.
  const design = await pw.makeSplits(study, { method: "stratified", labels: true, numFolds: 4, seed: 11 });
  let same = true;
  for (const make of Object.values(LABELLING)) {
    for (const scoring of [{}, { scoring: "accuracy" }, { aggregation: "mean-fold", weights }]) {
      const ids = await pw.crossValidate(make(), study, { foldIds: design.foldIds, ...scoring });
      const { splits, testCounts, isPartition, numSplits, splitPredictions, pooledPredictions, pooledSampleIndices, ...rest } = await pw.crossValidate(make(), study, { splits: design, ...scoring });
      same &&= textOf(rest) === textOf(ids) && isPartition && testCounts.every((c) => c === 1);
      if (Object.keys(scoring).length) same &&= numSplits === 4 && splitPredictions.every((part, k) => text(part) === text(ids.predictions, splits[k].testIndices)) && text(pooledPredictions) === text(ids.predictions, pooledSampleIndices);
    }
  }
  check("folds given as splits give what their fold ids give, and with a scoring option the labels of each split", same);
  const parts = [0, 1, 2].map((k) => ({ trainIndices: all.filter((i) => Math.floor(i / 12) !== k && i % 12 !== 0), testIndices: all.filter((i) => Math.floor(i / 12) === k).reverse() }));
  const once = await pw.crossValidate(LABELLING["simca, strict"](), study, { splits: parts });
  check("every row held out once, trained on part of the others: labels by row", once.isPartition && once.method === "splits" && alike(once.predictions.ids, study.ids) && parts.every(({ testIndices }, k) => text(once.predictions, testIndices) === text(once.splitPredictions[k])));

  // Weights, a function, one split, a class that a split did not learn.
  const { splits } = await pw.makeSplits(study, { method: "holdout", numRepeats: 3, labels: true });
  const weighed = await pw.crossValidate(LABELLING.knn(), study, { splits, weights });
  const at = weighed.pooledSampleIndices;
  const right = weighed.pooledPredictions.labels.map((label, k) => Number(label === study.classes[at[k]]) * weights[at[k]]);
  within("weights count in the accuracy of all that was held out", Math.abs(weighed.score - right.reduce((a, b) => a + b) / at.reduce((sum, i) => sum + weights[i], 0)), 1e-15);
  const wrong = await pw.crossValidate(LABELLING.knn(), study, { splits, scoring: (truth, labels) => truth.filter((c, k) => c !== labels[k]).length });
  check("a function counts the wrong labels of every split and of all", wrong.scoring === "custom" && wrong.score === wrong.foldScores.reduce((a, b) => a + b) && wrong.score === Math.round(at.length * (1 - wrong.metrics.accuracy)));
  const byClass = all.slice().sort((a, b) => study.classes[a].localeCompare(study.classes[b]));
  const early = [{ trainIndices: byClass.slice(0, 20), testIndices: byClass.slice(20, 28) }, { trainIndices: byClass.slice(4), testIndices: byClass.slice(0, 4) }];
  const unseen = await pw.crossValidate(LABELLING.knn(), study, { splits: early });
  check("a split that never saw a class of its test rows: predicted by the others, counted as wrong, and said", unseen.warnings.join().includes("1 of 2 splits test samples of a class that is not among their training samples (split 1: c), which no model can predict.") && unseen.splitPredictions[0].labels.every((label) => label !== "c"), unseen.warnings.join(" "));
  const lone = await refusal(() => pw.crossValidate(LABELLING.lda(), study, { splits: [splits[0], { trainIndices: byClass.slice(0, 9), testIndices: [byClass[20]] }] }));
  check("a split of one class, for a model that needs two: refused, the split named", /Split 2 of 2: /.test(lone), lone);
  const none = await refusal(() => pw.crossValidate(LABELLING.knn(), study, { splits, weights: all.map((i) => Number(!splits[0].testIndices.includes(i))), aggregation: "mean-fold" }));
  check("a split without weight has no mean", none.includes("patworks:modelSelection:InvalidWeights"), none);
  const plain = await refusal(() => pw.crossValidate(LABELLING.knn(), new pw.Dataset({ ...study, classes: null }), { splits }));
  check("a dataset without classes is refused", plain.startsWith("NO_CLASSES "), plain);
  const values = await refusal(() => pw.crossValidate(LABELLING.knn(), study, { splits, scoring: "rmse" }));
  check("a metric of values is refused", values.startsWith("INVALID_OPTION "), values);
  const paired = await refusal(() => pw.pairedClassifierComparison(weighed, weighed, { dataset: study }));
  check("pairedClassifierComparison() says that hold-outs have no fold for each row", /PairEvidence: .*holdout, repeated or time splits/.test(paired), paired);
  check("no reference values are needed", (await pw.crossValidate(LABELLING.plsda(), new pw.Dataset({ ...study, y: study.y.map(() => NaN) }), { splits })).numSplits === 3);

  // PATworks' default score of a classifier, on its folds as splits.
  const accuracy = fixture("cv_patworks").cases.find((c) => c.name === "the default score of a classifier is the pooled accuracy");
  const ids = accuracy.foldIds;
  const own = small(accuracy.X, { y: new Float64Array(ids.length), classes: accuracy.classes, className: "class" });
  const thirds = [...new Set(ids)].map((id) => ({ trainIndices: ids.flatMap((v, i) => (v === id ? [] : [i])), testIndices: ids.flatMap((v, i) => (v === id ? [i] : [])) }));
  const scored = await pw.crossValidate(P(pw.standardScale(), pw.plsda({ components: accuracy.components })), own, { splits: [...thirds, thirds[0]], scoring: "accuracy" });
  check(`${accuracy.name}, with one of the splits twice`, scored.score === scored.pooledPredictions.labels.filter((label, k) => label === own.classes[scored.pooledSampleIndices[k]]).length / (ids.length + thirds[0].testIndices.length) && scored.testCounts[thirds[0].testIndices[0]] === 2, String(scored.score));

  // Gaps, filled from the training rows of each split.
  const blank = new pw.Dataset({ ...gapped, classes: study.classes, className: "Kind" });
  const filled = await pw.imputedCrossValidate(LABELLING.plsda(), blank, { splits });
  const first = await pw.crossValidate(P(pw.fittedImputerStep(), ...LABELLING.plsda().steps), blank, { splits });
  const byHand = [];
  for (const { trainIndices, testIndices } of splits) {
    const [train, test] = [blank.take(trainIndices), blank.take(testIndices)];
    const mean = [...Array(p).keys()].map((j) => {
      const column = trainIndices.map((i) => blank.X[i * p + j]).filter((v) => !Number.isNaN(v));
      return column.reduce((a, b) => a + b) / column.length;
    });
    const fill = (d) => new pw.Dataset({ ...d, X: d.X.map((v, k) => (Number.isNaN(v) ? mean[k % p] : v)) });
    byHand.push(...(await (await LABELLING.plsda().fit(fill(train))).predict(fill(test))).labels);
  }
  check("imputedCrossValidate: the labels of gaps filled by hand with the means of the training rows", alike(filled.pooledPredictions.labels, byHand) && alike(first.pooledPredictions.labels, byHand) && filled.imputer.strategy === "mean");
}

console.log("\ngroups of crossValidate\n");
{
  const { X, y, groups, design, error } = upstream.groups;
  const d = small(X, { y: Float64Array.from(y) });
  const said = await refusal(async () => pw.crossValidate(P(pw.pls({ components: 1 })), d, { splits: await pw.makeSplits(d, design), groups }));
  check("PATworks' test: groups cut by a design are refused", said.startsWith(`GROUP_LEAKAGE ${error}: Split 1 `), said);
  const routes = { ...Object.fromEntries(Object.entries(LOOPS).map(([name, [make, data]]) => [name, [make, data]])), plsda: [LABELLING.plsda, study], knn: [LABELLING.knn, study], "cls()": [() => P(pw.cls()), study], "neighbours' mean": [() => P(pw.knnRegression({ neighbors: 3 })), study] };
  const wrong = [];
  for (const [name, [make, data]] of Object.entries(routes)) {
    const lotted = new pw.Dataset({ ...data, ...(data.responseNames.length > 1 ? { y: undefined, responseName: undefined, responseUnit: undefined } : {}), groups: lots, groupName: "Lot" });
    const whole = all.map((i) => Math.floor(i / 4) % 3);
    for (const [cut, kept] of [[folds, { foldIds: whole }], [{ splits: DESIGNS.repeats }, { splits: await pw.makeSplits(lotted, { method: "group", groups: true, numFolds: 3, numRepeats: 2 }) }], [{ splits: await pw.makeSplits(n, { numFolds: 4 }) }, { method: "groups" }]]) {
      for (const g of [true, lots]) {
        const refused = await refusal(() => pw.crossValidate(make(), lotted, { ...cut, groups: g }));
        if (!refused.startsWith("GROUP_LEAKAGE patworks:modelSelection:GroupLeakage: ")) wrong.push(`${name}: ${refused}`);
      }
      if (textOf(await pw.crossValidate(make(), lotted, { ...kept, groups: true })) !== textOf(await pw.crossValidate(make(), lotted, kept))) wrong.push(`${name}: ${Object.keys(kept)} changes with groups`);
    }
  }
  check(`${Object.keys(routes).length} kinds of templates, fold ids and lists: groups that are cut are refused, whole ones change nothing`, !wrong.length, wrong.slice(0, 4).join("\n         "));
  const nobody = await refusal(() => pw.crossValidate(scatter({ components: 2 }), study, { ...folds, groups: true }));
  check("groups: true without groups in the dataset: refused", nobody.startsWith("INVALID_OPTION "), nobody);
  const loo = fixture("cv_patworks").cases.find((c) => c.kind === "imputedLoo");
  const holes = small(loo.X.map((row) => row.map((v) => v ?? NaN)), { y: Float64Array.from(loo.y) });
  const ids = loo.y.map((_, i) => `sample-${i + 1}`);
  const both = [{}, { groups: ids }].map((more) => pw.imputedCrossValidate(P(pw.pls({ components: loo.components })), holes, { foldIds: loo.foldIds, ...loo.options, ...more }));
  check("imputedCrossValidate: every row its own group, as in PATworks' test, changes nothing", textOf(await both[0]) === textOf(await both[1]));
  const cut = await refusal(() => pw.imputedCrossValidate(P(pw.pls({ components: 1 })), holes, { method: "venetian", folds: 3, groups: ids.map((_, i) => i % 5) }));
  check("... and one that cuts groups is refused", cut.startsWith("GROUP_LEAKAGE "), cut);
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

console.log("\ngridSearch and randomSearch of classifiers\n");
{
  const labels = (r) => (r.bestCV ?? r).pooledPredictions.labels;
  const lists = (p) => JSON.stringify(["ids", "labels", "strict", "nearest", "membership", "rejected", "ambiguous", "classes", "className", "components", "model"].map((key) => p?.[key] ?? null));
  const bare = new pw.Dataset({ ...study, y: study.y.map(() => NaN) });
  const factories = {
    knn: (neighbors) => P(pw.snv(), pw.knn({ neighbors, distanceWeight: "inverse" })),
    lda: (regularization) => P(pw.snv(), pw.discriminantAnalysis({ regularization })),
    plsda: (components) => P(pw.snv(), pw.plsda({ components })),
  };
  // Four settings each, on the four lists, against GridSearchCV; and the first of the highest is chosen.
  for (const [name, make] of Object.entries(factories)) {
    let [worst, chosen, others] = [0, true, 0];
    for (const { splits, classifierGrids } of Object.values(reference.designs)) {
      for (const scoring of ["accuracy", "balancedAccuracy"]) {
        const expected = classifierGrids[name][scoring];
        const found = await pw.gridSearch(({ s }) => make(s), { s: reference.settings[name] }, study, { splits, scoring, aggregation: "mean-fold", refit: false });
        worst = Math.max(worst, apart(found.results.map((r) => r.score), expected));
        const highest = Math.max(...expected);
        chosen &&= found.bestIndex === expected.findIndex((v) => highest - v < 1e-12) && found.results[found.bestIndex].rank === 1 && found.direction === "maximize";
        others += found.bestIndex > 0;
      }
    }
    within(`${name}: accuracy and balanced accuracy of four settings on four lists, by GridSearchCV`, worst, 1e-12);
    check(`${name}: the first of the highest is chosen${others ? `, which is another than the first of all ${others} times of 8` : ""}`, chosen);
  }

  // One candidate against crossValidate(), which for plsda() on folds is another way: one fit for all counts, in the engine.
  for (const [name, make] of Object.entries(LABELLING)) {
    const wrong = [];
    for (const [design, options] of Object.entries({ ...Object.fromEntries(Object.entries(DESIGNS).map(([key, splits]) => [key, { splits }])), folds, "folds by name": named, "folds as splits": { splits: await pw.makeSplits(study, { numFolds: 4, seed: 11 }) } })) {
      for (const scoring of [{ scoring: "accuracy" }, { scoring: "balancedAccuracy", weights }, { scoring: "accuracy", aggregation: "mean-fold" }, { scoring: (truth, said, w) => truth.reduce((sum, c, i) => sum + (c !== said[i]) * (w?.[i] ?? 1), 0), direction: "minimize", weights }]) {
        const one = await pw.gridSearch(() => make(), [{}], study, { ...options, ...scoring, refit: false });
        const { direction: _, ...asked } = scoring;
        const cv = await pw.crossValidate(make(), study, { ...options, ...asked });
        const own = one.bestCV;
        const same =
          one.bestScore === cv.score && one.scoring === cv.scoring && (cv.pooledScore === undefined || Object.is(own.pooledScore, cv.pooledScore ?? NaN)) && (!cv.foldScores || alike([own.meanScore, ...own.foldScores], [cv.meanScore, ...cv.foldScores])) && lists(own.predictions) === lists(cv.predictions) &&
          (!options.splits || (lists(own.pooledPredictions) === lists(cv.pooledPredictions) && own.splitPredictions.every((part, k) => lists(part) === lists(cv.splitPredictions[k])) && alike(own.pooledSampleIndices, cv.pooledSampleIndices))) &&
          ["accuracy", "balancedAccuracy", "mcc"].every((key) => !cv.metrics || Object.is(own.metrics[key], cv.metrics[key])) && ["notAssigned", "rejected", "ambiguous", "model"].every((key) => own[key] === cv[key]) &&
          JSON.stringify(one.foldIds) === JSON.stringify(cv.foldIds) && one.numFolds === (cv.numFolds ?? cv.numSplits) && one.method === cv.method;
        if (!same) wrong.push(`${design}, ${scoring.scoring}: ${one.bestScore} and ${cv.score}`);
      }
    }
    check(`${name}: one candidate is crossValidate() of it, its labels, scores and counts, on four lists and three kinds of folds`, !wrong.length, wrong.slice(0, 3).join("\n         "));
  }

  // The fit on all rows, the default measure, the draw, and that no reference value is read.
  for (const [name, make] of Object.entries(LABELLING)) {
    const search = await pw.gridSearch(({ k }) => [make, factories.knn][k](k ? 3 : undefined), { k: [0, 1] }, study, folds);
    const best = await [make, () => factories.knn(3)][search.bestIndex]().fit(study);
    const text = lists(await best.predict(study));
    const without = await pw.gridSearch(({ k }) => [make, factories.knn][k](k ? 3 : undefined), { k: [0, 1] }, bare, folds);
    check(`${name} and knn(): the accuracy by default, the best fitted on all rows, the same without reference values`, search.scoring === "accuracy" && search.direction === "maximize" && lists(await search.bestEstimator.predict(study)) === text && lists(await without.bestEstimator.predict(study)) === text && alike(without.results.map((r) => r.score), search.results.map((r) => r.score)));
    for (const fitted of [best, search.bestEstimator, without.bestEstimator]) fitted.dispose();
  }
  const { bestIndex } = await pw.gridSearch(({ k }) => factories.plsda([2, 2, 1][k]), { k: [0, 1, 2] }, study, { ...folds, scoring: "accuracy", refit: false });
  check("of two alike the earlier", bestIndex !== 1);
  // Folds where two numbers of neighbours have as many right labels, and scores with another last digit.
  const tied = [];
  for (const [seed, options] of [[5, { scoring: "balancedAccuracy" }], [10, { scoring: "balancedAccuracy" }], [18, { aggregation: "mean-fold" }], [29, { scoring: "balancedAccuracy" }], [5, { scoring: pw.balancedAccuracy, direction: "maximize" }]]) {
    const { results, bestIndex: chosen } = await pw.gridSearch(({ s }) => P(pw.snv(), pw.knn({ neighbors: s })), { s: [1, 2, 3, 4, 5, 6, 7, 8] }, study, { method: "kfold", folds: 5, seed, refit: false, ...options });
    const scores = results.map((r) => r.score);
    const like = scores.flatMap((v, k) => (v > Math.max(...scores) - 1e-12 ? [k] : []));
    tied.push([new Set(like.map((k) => scores[k])).size > 1, chosen === like[0], alike(like.map((k) => results[k].rank), like.map((_, k) => k + 1))]);
  }
  check("... also where their scores differ in the last digit alone, and the ranks follow", tied.flat().every(Boolean), JSON.stringify(tied));
  // Numbers of components of plsda() that are right equally often, whose balanced accuracy has two last digits, the higher one later: every route takes the first.
  {
    const levels = [...study.y].sort((a, b) => a - b);
    const quarters = new pw.Dataset({ ...study, classes: Array.from(study.y, (v) => "abcd"[Math.floor(levels.indexOf(v) / 9)]) });
    const upTo8 = [1, 2, 3, 4, 5, 6, 7, 8];
    const kept = {};
    for (const seed of [4, 60]) {
      const split = { method: "kfold", folds: 5, seed };
      const made = (...before) => P(...before, pw.snv(), pw.plsda({ components: 8 }));
      const { foldIds } = await pw.crossValidate(made(), quarters, split);
      const twice = [...Array(10).keys()].map((k) => ({ trainIndices: all.filter((i) => foldIds[i] !== k % 5), testIndices: all.filter((i) => foldIds[i] === k % 5) }));
      const byCount = async (...given) => ((cv) => [Array.from(cv.scores), cv.bestComponents - 1])(await pw.crossValidate(...given));
      const byPath = async (options) => ((path) => [path.results.map((r) => r.selectionScore), path.bestIndex, path.optimalIndex, path.results.map((r) => r.rank)])(await pw.plsdaPathSearch([[pw.snv()]], upTo8, quarters, { refit: false, ...options }));
      const routes = {
        "crossValidate()": await byCount(made(), quarters, split),
        "... with weights": await byCount(made(), quarters, { ...split, weights: all.map(() => 2) }),
        "... refitted, behind an imputer": await byCount(made(pw.pcaImputerStep({ numComponents: 1 })), quarters, split),
        "plsdaPathSearch()": await byPath(split),
        "... refitted, on splits": await byPath({ splits: twice }),
        "... with a function": await byPath({ ...split, scoring: pw.balancedAccuracy, direction: "maximize" }),
        "... with a tolerance of 0": await byPath({ ...split, scoreTolerance: 0 }),
      };
      const grid = await pw.gridSearch(({ k }) => P(pw.snv(), pw.plsda({ components: k })), { k: upTo8 }, quarters, { ...split, scoring: "balancedAccuracy", refit: false });
      routes["gridSearch()"] = [grid.results.map((r) => r.score), grid.bestIndex, grid.bestIndex, grid.results.map((r) => r.rank)];
      for (const [route, [scores, first, optimal = first, ranks = upTo8]] of Object.entries(routes)) {
        const top = Math.max(...scores);
        (kept[route] ??= []).push(scores.length === 8 && scores[0] < top && top - scores[0] < 1e-12 && first === 0 && optimal === 0 && alike(ranks, upTo8));
      }
    }
    check("of numbers of components that are right equally often the first, whatever the last digit, in every route", Object.keys(kept).length === 8 && Object.values(kept).flat().every(Boolean), JSON.stringify(kept));
  }
  const drawn = await pw.randomSearch(({ s }) => factories.knn(s), { s: [1, 3, 5, 7, 9] }, study, { splits: DESIGNS.repeats, numCandidates: 5, refit: false });
  const listed = await pw.gridSearch(({ s }) => factories.knn(s), { s: [1, 3, 5, 7, 9] }, study, { splits: DESIGNS.repeats, refit: false });
  check("randomSearch() of every candidate is the grid", drawn.results.every((row) => Object.is(row.score, listed.results[drawn.candidateIndices[row.candidate]].score)) && drawn.bestScore === listed.bestScore && drawn.scoring === "accuracy" && drawn.bestCV.metrics.accuracy === drawn.bestScore);
  const pair = new pw.Dataset({ ...two, classes: study.classes, className: "Kind" });
  const several = await pw.gridSearch(({ s }) => factories.knn(s), { s: [1, 3, 5] }, pair, { ...folds, refit: false });
  check("data with two responses: labels all the same, and no word of units", several.bestCV.predictions.labels.length === n && !several.warnings.length && several.bestScore === (await pw.gridSearch(({ s }) => factories.knn(s), { s: [1, 3, 5] }, study, { ...folds, refit: false })).bestScore);
  const filled = await pw.gridSearch(({ em }) => (em ? P(pw.plsda({ components: 2, missingX: "em" })) : P(pw.fittedImputerStep(), pw.plsda({ components: 2 }))), { em: [true, false] }, new pw.Dataset({ ...gapped, classes: study.classes }), { ...folds, refit: false });
  check("spectra with gaps, filled in every fold by a step or by plsda() itself", filled.results.every((r) => r.status === "passed"), filled.results.map((r) => r.errorMessage).join());

  // Nothing of a row reaches a split whose lists do not have it, nor the class of a held-out row its label; each repeat is that repeat alone.
  for (const [name, make] of Object.entries(LABELLING)) {
    const run = (d, options) => pw.gridSearch(() => make(), [{}], d, { ...options, scoring: () => 1, direction: "maximize", refit: false });
    let still = true;
    for (const design of ["time", "own lists"]) {
      const splits = DESIGNS[design];
      const { splitPredictions: before } = (await run(study, { splits })).bestCV;
      for (const [k, { trainIndices, testIndices }] of splits.entries()) {
        const X = Float64Array.from(study.X, (v, at) => (trainIndices.includes(Math.floor(at / p)) || testIndices.includes(Math.floor(at / p)) ? v : 1 + ((7 * at) % 11)));
        const changed = new pw.Dataset({ ...study, X, classes: study.classes.map((c, i) => (trainIndices.includes(i) ? c : "abc"[("abc".indexOf(c) + 1 + (i % 2)) % 3])) });
        still &&= alike((await run(changed, { splits })).bestCV.splitPredictions[k].labels, before[k].labels);
      }
    }
    const { repeats } = DESIGNS;
    const together = labels(await run(study, { splits: repeats }));
    let alone = true;
    for (let r = 0; r < 5; r++) {
      const own = repeats.slice(5 * r, 5 * r + 5);
      const { predictions } = (await run(study, { foldIds: all.map((i) => own.findIndex((s) => s.testIndices.includes(i))) })).bestCV;
      alone &&= alike(own.flatMap((s) => s.testIndices).map((i) => predictions.labels[i]), together.slice(r * n, (r + 1) * n));
    }
    check(`${name}: a split's labels depend on its own lists alone, and each of five repeats is that repeat alone`, still && alone, `${still} ${alone}`);
  }

  // PATworks' tests.
  const { classesByFold: byFold, irisByMcc, svmda } = upstream;
  const own = (X, classes) => small(X, { y: new Float64Array(X.length).fill(NaN), classes, className: "class" });
  const unseen = await pw.gridSearch(({ k }) => P(pw.plsda({ components: k })), { k: byFold.components }, own(byFold.X, byFold.classes), { foldIds: byFold.foldIds, scoring: byFold.scoring });
  check("ParallelSearchTest: every fold holds out the class that it did not learn: score 0 for every count, the first is taken and fitted", unseen.results.every((r) => r.score === byFold.score && r.status === "passed") && unseen.bestIndex === 0 && (await unseen.bestEstimator.predict(own(byFold.X, byFold.classes))).labels.length === 18);
  const { iris } = fixture("plsda_reference");
  const flowers = own(iris.X, iris.labels);
  const mcc = await pw.gridSearch(({ k }) => P(pw.plsda({ components: k })), { k: irisByMcc.components }, flowers, { foldIds: iris.labels.map((_, i) => 1 + (i % irisByMcc.numFolds)), scoring: "MCC", refit: false });
  check("ClassificationMetricsTest: MCC is maximized, and the best score is the highest", mcc.direction === irisByMcc.direction && mcc.scoring === "mcc" && mcc.bestScore === Math.max(...mcc.results.map((r) => r.score)));
  within("... of iris with 1 to 3 components, by scikit-learn", apart(mcc.results.map((r) => r.score), reference.iris.mcc), 1e-12);
  const blobs = own(all.slice(0, 30).map((i) => [(i < 15 ? -1 : 1) + Math.round(6 * Math.sin(5 * i)) / 10, (i < 15 ? -0.5 : 0.5) + Math.round(6 * Math.sin(3 * i + 1)) / 10]), all.slice(0, 30).map((i) => (i < 15 ? "a" : "b")));
  const machines = await pw.gridSearch((s) => P(pw.svmda({ ...svmda.options, ...s })), svmda.grid, blobs, { foldIds: blobs.ids.map((_, i) => i % svmda.numFolds), scoring: svmda.scoring, errorAction: "error" });
  check("SVMFamilyTest: nu and the kernel scale of svmda(), four candidates (on two clouds of our own)", machines.results.length === svmda.candidates && machines.results.every((r) => r.score > 0.8) && "nu" in machines.bestParameters, machines.results.map((r) => r.score).join());

  // What fails, and what is refused.
  const mixed = ({ k }) => (k ? factories.knn(k) : P(pw.pls({ components: 2 })));
  const grid = (make, k, d, options = {}) => pw.gridSearch(make, { k }, d, { ...folds, ...options });
  const says = {
    "values and classes by \"auto\"": [() => grid(mixed, [0, 3], study), 'MIXED_SCORING patworks:modelSelection:MixedScoring: Scoring="auto" chose different metrics'],
    "values and classes by a function": [() => grid(mixed, [0, 3], study, { scoring: () => 1, direction: "minimize" }), "MIXED_SCORING patworks:modelSelection:MixedScoring: A scoring function would"],
    "the accuracy to be minimized": [() => grid(mixed, [3], study, { direction: "minimize" }), 'DIRECTION_CONFLICT patworks:modelSelection:DirectionConflict: Scoring="auto" chose "accuracy"'],
    "a direction of no name": [() => grid(mixed, [3], study, { direction: "up" }), "INVALID_OPTION : direction of gridSearch"],
    "no classes": [() => grid(mixed, [3], new pw.Dataset({ ...study, classes: null })), "NO_SUCCESSFUL_CANDIDATES patworks:modelSelection:NoSuccessfulCandidates: All 1 candidates failed. First failure [NO_CLASSES]: A classifier needs"],
    "a measure of values": [() => grid(mixed, [3], study, { scoring: "rmse" }), "NO_SUCCESSFUL_CANDIDATES patworks:modelSelection:NoSuccessfulCandidates: All 1 candidates failed. First failure [INVALID_OPTION]: scoring must be a classification metric"],
    "no reference values, for a regression": [() => grid(mixed, [0], bare), "NON_FINITE MATLAB:validators:mustBeFinite: "],
    "classes for a one-class model": [() => grid(() => P(pw.oneClassSvm()), [1], study), "NO_SUCCESSFUL_CANDIDATES patworks:modelSelection:NoSuccessfulCandidates: All 1 candidates failed. First failure [INVALID_ESTIMATOR]: A search"],
  };
  for (const [name, [run, words]] of Object.entries(says)) {
    const said = await refusal(run);
    check(`${name}: refused`, said.startsWith(words), said);
  }
  const values = await grid(mixed, [0, 3], study, { scoring: "rmse", refit: false });
  check("with a measure of values named, the classifier among regressions fails alone", values.results.map((r) => r.status).join() === "passed,failed" && values.bestCV.predictions.values.length === n);
  const constant = own(blobs.ids.map((_, i) => [i % 3, (i * 7) % 5]), blobs.classes.map((_, i) => (i % 5 ? "many" : "few")));
  const undefinedMcc = await grid(({ k }) => P(pw.knn({ neighbors: k })), [1, 19], constant, { foldIds: blobs.ids.map((_, i) => i % 3), scoring: "mcc", refit: false });
  check("one class for every row has no MCC: such a candidate fails alone", undefinedMcc.results[1].status === "failed" && undefinedMcc.results[1].errorId === "patworks:modelSelection:InvalidScore" && undefinedMcc.results[0].status === "passed", JSON.stringify(undefinedMcc.results.map((r) => [r.score, r.errorMessage])));
  const byClass = all.slice().sort((a, b) => study.classes[a].localeCompare(study.classes[b]));
  const early = await pw.gridSearch(() => factories.knn(3), [{}], study, { splits: [{ trainIndices: byClass.slice(0, 20), testIndices: byClass.slice(20, 28) }] });
  check("a split that never saw a class of its test rows is said", early.warnings.join().includes("1 of 1 splits test samples of a class that is not among their training samples (split 1: c)"), early.warnings.join());
  const loose = await grid(() => LABELLING["simca, strict"](), [1], study, { refit: false });
  const plain = await pw.crossValidate(LABELLING["simca, strict"](), study, folds);
  check("what crossValidate() warns of is said of the best candidate", plain.warnings.every((text) => loose.warnings.some((said) => said.endsWith(text))) && loose.warnings.length === plain.warnings.length, loose.warnings.join());
  const lotted = await refusal(() => grid(mixed, [3], grouped, { groups: true }));
  check("folds that cut groups are refused for a classifier too", lotted.startsWith("GROUP_LEAKAGE "), lotted);
}

console.log("\npermutationTest on splits and of classifiers\n");
{
  const { orders, designs } = reference.permutations;
  const pValue = (r) => (1 + Array.from(r.nullStatistics).filter((v) => (r.direction === "maximize" ? v >= r.observedStatistic : v <= r.observedStatistic)).length) / (1 + r.nullStatistics.length);
  const statistics = (r) => [r.observedStatistic, ...r.nullStatistics];
  const templates = { pls: () => P(pw.snv(), pw.pls({ components: 3 })), knn: LABELLING.knn, lda: LABELLING.lda, plsda: LABELLING.plsda };
  for (const [design, expected] of Object.entries(designs)) {
    for (const [name, make] of Object.entries(templates)) {
      const found = await pw.permutationTest(make(), study, { cv: { splits: DESIGNS[design] }, permutations: orders });
      within(`${design}, ${name}: the statistic and those of six given orders, in Python`, apart(statistics(found), expected[name]), name === "pls" ? 1e-11 : 1e-12);
      check(`${design}, ${name}: measure, direction and p`, found.scoring === { pls: "rmse", plsda: "balancedAccuracy" }[name] || (!["pls", "plsda"].includes(name) && found.scoring === "accuracy"), found.scoring);
      check(`${design}, ${name}: p counted by hand`, found.pValue === pValue(found) && found.pValue === (1 + expected[name].slice(1).filter((v) => (name === "pls" ? v <= expected[name][0] : v >= expected[name][0] - 1e-12)).length) / 7, String(found.pValue));
    }
  }

  // Every statistic is a crossValidate() by itself, of the classes or the references in that order.
  const order = orders[0];
  const reordered = (d) => new pw.Dataset({ ...d, classes: order.map((i) => d.classes[i]) });
  const error = (truth, said) => truth.filter((c, i) => c !== said[i]).length;
  for (const [name, make] of Object.entries(LABELLING)) {
    let ran = 0;
    const wrong = [];
    for (const [design, options] of Object.entries({ ...Object.fromEntries(Object.entries(DESIGNS).map(([key, splits]) => [key, { splits }])), folds, "folds by name": named, "random folds": { method: "kfold", folds: 4, seed: 3 } })) {
      for (const [scoring, direction] of [[{}], [{ scoring: "accuracy", aggregation: "mean-fold" }], [{ scoring: "balancedAccuracy", weights }], [{ scoring: error }, "minimize"]]) {
        const cv = { ...options, ...scoring };
        // (Shuffled classes can leave a split too few of one for simca().)
        const known = (text) => (/^[A-Z_]+ patworks:classification:ClassSamples: /.test(text) ? text.replace("Shuffle 1 of 1: ", "") : text);
        let [found, own] = ["", ""];
        const failed = await refusal(async () => (found = statistics(await pw.permutationTest(make(), study, { cv, permutations: [order], direction })).map(hexOf).join()));
        const score = async (d) => hexOf((await pw.crossValidate(make(), d, cv)).score);
        const alone = await refusal(async () => (own = [await score(study), await score(reordered(study))].join()));
        if (found !== own || known(failed) !== known(alone) || (!found && !failed.includes("Shuffle 1 of 1: "))) wrong.push(`${design}, ${JSON.stringify(scoring)}: ${found || failed}, not ${own || alone}`);
        ran += Boolean(found);
      }
    }
    check(`${name}: the statistic is crossValidate()'s score, and so is that of the classes in another order, on four lists and three kinds of folds`, !wrong.length && ran >= (name.startsWith("simca") ? 12 : 28), [`${ran} ran`, ...wrong].slice(0, 3).join("\n         "));
  }
  for (const [name, [make, d]] of Object.entries(LOOPS).filter(([name]) => name !== "missing references")) {
    const q = d.responseNames.length;
    const Y = Float64Array.from(order.flatMap((i) => Array.from(d.Y.slice(i * q, (i + 1) * q))));
    const moved = new pw.Dataset({ ...d, ...(q > 1 ? { y: undefined, responseName: undefined, responseUnit: undefined, Y, responseNames: d.responseNames, responseUnits: d.responseUnits } : { y: Y }) });
    let worst = 0;
    for (const splits of Object.values(DESIGNS)) {
      for (const cv of [{ splits }, { splits, scoring: "r2" }, { splits, scoring: "mae", aggregation: "mean-fold", weights: all.map((i) => 1 + (i % 2)) }]) {
        const found = await pw.permutationTest(make(), d, { cv, permutations: [order] });
        worst = Math.max(worst, apart(statistics(found), [(await pw.crossValidate(make(), d, cv)).score, (await pw.crossValidate(make(), moved, cv)).score]));
      }
    }
    within(`${name}: the same of the reference values, on four lists`, worst, 1e-12);
  }

  // A function: what it reads decides what must be shuffled.
  const cv = { ...folds };
  const bare = new pw.Dataset({ ...study, y: study.y.map(() => NaN) });
  const vote = (d) => pw.crossValidate(LABELLING.plsda(), d, folds);
  const settings = { numPermutations: 19, seed: 7, returnPermutations: true };
  const template = await pw.permutationTest(LABELLING.plsda(), study, { ...settings, cv });
  const drawn = await pw.permutationTest(scatter({ components: 2 }), study, { ...settings, cv });
  check("the orders of a seed are the same for classes as for references", JSON.stringify(template.permutations) === JSON.stringify(drawn.permutations) && template.numPermutations === 19 && template.pValue === pValue(template));
  const alikeTo = (r) => alike(statistics(r), statistics(template)) && r.pValue === template.pValue && r.direction === "maximize" && !r.warnings.length;
  check("a function that cross-validates a classifier: the classes move, and it gives what the pipeline gives", alikeTo(await pw.permutationTest(vote, study, settings)));
  check("... of data without reference values", alikeTo(await pw.permutationTest(vote, bare, settings)));
  check('... and with shuffle: "classes"', alikeTo(await pw.permutationTest(vote, study, { ...settings, shuffle: "classes" })));
  const saw = [];
  await pw.permutationTest((d) => (saw.push([d.y, d.classes]), { score: saw.length, scoring: "mcc" }), study, { permutations: [order] });
  check("classes and references move in the same order", alike(Array.from(saw[1][0]), order.map((i) => study.y[i])) && alike(saw[1][1], order.map((i) => study.classes[i])) && alike(saw[0][1], study.classes));
  for (const [what, options, moves] of [["values", {}, [true, false]], ["y", { shuffle: "y" }, [true, false]], ["classes", { shuffle: "classes" }, [false, true]]]) {
    const seen = [];
    await pw.permutationTest((d) => (seen.push([d.y, d.classes]), { score: seen.length, scoring: what === "values" ? "rmse" : "accuracy" }), study, { permutations: [order], ...options });
    check(`${what === "values" ? "a score of values" : `shuffle: "${what}"`}: ${moves[0] ? "the references" : "the classes"} alone move`, alike(Array.from(seen[1][0]), Array.from(study.y)) === !moves[0] && alike(seen[1][1], study.classes) === !moves[1]);
  }
  const deaf = await pw.permutationTest(vote, study, { ...settings, shuffle: "y" });
  check("references shuffled for a function that reads the classes: p is 1, and it is said", deaf.pValue === 1 && /^No shuffle of the reference values changed the statistic, so p is 1 whatever the data say\. .*shuffle: "classes"/.test(deaf.warnings.join()), deaf.warnings.join());
  const same = await pw.permutationTest(vote, study, { permutations: [all] });
  check("an order that changes nothing is no reason to say so", same.pValue === 1 && !same.warnings.length, same.warnings.join());

  // One answer for every sample: p is 1, which is right, and said.
  const uneven = new pw.Dataset({ ...study, classes: all.map((i) => (i % 4 ? "many" : "few")) });
  const largest = await pw.permutationTest(P(pw.knn({ neighbors: 25 })), uneven, { cv, numPermutations: 19 });
  check("25 neighbours always name the larger class: p is 1, with a warning and no error", largest.observedStatistic === 0.75 && largest.pValue === 1 && /^No shuffle of the classes changed the statistic.*largest class/.test(largest.warnings.join()), largest.warnings.join());

  // A shuffle with as many right labels counts, whatever the last digit of its score: with classes of one size the balanced accuracy is the accuracy.
  for (const seed of [9, 31, 59]) {
    let a = seed;
    const random = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
    const classes = all.map((i) => "abc"[i % 3]);
    const noisy = new pw.Dataset({ ...study, classes, X: study.X.map((_, k) => random() + 0.2 * (k % p < 3 && "abc"[k % p] === classes[Math.floor(k / p)] ? 1 : 0)) });
    const pair = () => P(pw.plsda({ components: 2 }));
    const [balanced, share, ofFunction, ownScore] = [
      await pw.permutationTest(pair(), noisy, { numPermutations: 99, cv: { folds: 5 } }),
      await pw.permutationTest(pair(), noisy, { numPermutations: 99, cv: { folds: 5, scoring: "accuracy" } }),
      await pw.permutationTest((d) => pw.crossValidate(pair(), d, { folds: 5 }), noisy, { numPermutations: 99 }),
      await pw.permutationTest(pair(), noisy, { numPermutations: 99, cv: { folds: 5, scoring: pw.balancedAccuracy }, direction: "maximize" }),
    ];
    check(`three classes of 12, data ${seed}: p by the balanced accuracy is p by the accuracy, ${share.pValue}`, balanced.scoring === "balancedAccuracy" && [balanced, ofFunction, ownScore].every((r) => r.pValue === share.pValue), [balanced, ofFunction, ownScore].map((r) => r.pValue).join());
  }
  const digits = [0.1 + 0.2, 0.3, 0.2, 0.4];
  const byDigits = async (scoring) => {
    let k = 0;
    return (await pw.permutationTest(() => ({ score: digits[k++], scoring }), study, { permutations: [order, order, order] })).extremeCount;
  };
  check("... and a score of values is compared to the last digit, as before", (await byDigits("accuracy")) === 2 && (await byDigits("r2")) === 1);
  let turn = 0;
  const level = await pw.permutationTest(() => ({ score: turn++ % 2 ? 0.3 : 0.1 + 0.2, scoring: "accuracy" }), study, { permutations: [order, order, order] });
  check("... and shuffles that differ in it alone changed nothing", level.pValue === 1 && level.warnings.length === 1);

  // Whole groups take their class along; blocks keep theirs.
  const ofLots = new pw.Dataset({ ...grouped, classes: all.map((i) => (Math.floor(i / 4) % 2 ? "odd" : "even")) });
  const orderly = [];
  await pw.permutationTest((d) => (orderly.push(d.classes), { score: orderly.length, scoring: "accuracy" }), ofLots, { groups: true, numPermutations: 9 });
  check("groups: true: the four rows of a lot keep one class", orderly.length === 10 && orderly.every((classes) => all.every((i) => classes[i] === classes[i - (i % 4)])) && new Set(orderly.map(String)).size > 5);
  const within4 = await pw.permutationTest(LABELLING.knn(), study, { cv, exchangeabilityBlocks: lots, numPermutations: 5, returnPermutations: true });
  check("exchangeabilityBlocks: classes move within them alone", within4.numExchangeabilityBlocks === 9 && within4.permutations.every((rows) => rows.every((row, i) => lots[row] === lots[i])));
  const lotwise = await pw.permutationTest(LABELLING.knn(), ofLots, { cv: { method: "groups", groups: true }, groups: true, numPermutations: 5 });
  check("cv: folds of whole groups, which groups: true there asks for", lotwise.observedStatistic === (await pw.crossValidate(LABELLING.knn(), ofLots, { method: "groups" })).score && !lotwise.warnings.length);

  // A search in a function: its fitted pipelines are freed.
  const fitted = [];
  const chosen = async (d) => {
    const search = await pw.gridSearch(({ k }) => [LABELLING.plsda, LABELLING.knn, LABELLING.svmda][k](), { k: [0, 1, 2] }, d, folds);
    fitted.push(search.bestEstimator);
    return { ...search, score: search.bestScore };
  };
  const searched = await pw.permutationTest(chosen, study, { numPermutations: 9 });
  check(`a search over three classifiers in every shuffle, p ${searched.pValue}: every one it fitted is freed`, fitted.length === 10 && fitted.every((one) => one.model === null) && new Set(fitted.map((one) => one.modelType)).size > 1 && searched.scoring === "accuracy" && !searched.warnings.length, fitted.map((one) => `${one.modelType} ${one.model === null}`).join());

  // What the folds say of the data, and what a shuffle can do.
  const strict = await pw.permutationTest(LABELLING["simca, strict"](), study, { cv, numPermutations: 3 });
  check("the warnings of crossValidate() are given once", JSON.stringify(strict.warnings) === JSON.stringify((await pw.crossValidate(LABELLING["simca, strict"](), study, folds)).warnings) && strict.warnings.length === 1, strict.warnings.join());
  const byClass = all.slice().sort((a, b) => study.classes[a].localeCompare(study.classes[b]));
  const early = await pw.permutationTest(LABELLING.knn(), study, { cv: { splits: [{ trainIndices: byClass.slice(0, 20), testIndices: byClass.slice(20, 28) }] }, numPermutations: 3 });
  check("... that of a class which a split did not learn too", early.warnings.join().includes("(split 1: c)"), early.warnings.join());
  const hasty = await pw.permutationTest(P(pw.snv(), pw.svmda({ maxIterations: 20 })), study, { cv, numPermutations: 3 });
  check("a solver that stops too early is said of the data and of the shuffles", hasty.warnings.length === 2 && /^In cross-validation folds/.test(hasty.warnings[0]) && /^With the classes shuffled, 3 times: /.test(hasty.warnings[1]), hasty.warnings.join("\n         "));
  const few = study.take(all.slice(0, 12));
  const rare = new pw.Dataset({ ...few, classes: few.ids.map((_, i) => (i < 2 ? "few" : "many")) });
  const swapped = few.ids.map((_, i) => ({ 1: 4, 4: 1 })[i] ?? i);
  const said = await refusal(() => pw.permutationTest(P(pw.discriminantAnalysis({ regularization: 0.5 })), rare, { cv: { foldIds: few.ids.map((_, i) => i % 4) }, permutations: [few.ids.map((_, i) => i), swapped] }));
  check("a shuffle that leaves a fold without a class, for a model that needs two: refused, the shuffle and the fold named", /: Shuffle 2 of 2: Fitting without /.test(said), said);
  const flat = new pw.Dataset({ ...study, X: study.X.map((v, k) => (Math.floor(k / p) === 34 ? 1 : v)) });
  const without = [{ trainIndices: all.slice(0, 20), testIndices: [22, 23] }, { trainIndices: all.slice(5, 25), testIndices: [30, 26] }];
  for (const [name, make] of Object.entries({ "the engine": () => smooth({ window: 7, components: 2 }), "a refit": LABELLING.knn })) {
    const [there, out] = [await pw.permutationTest(make(), flat, { cv: { splits: without }, permutations: [order] }), await pw.permutationTest(make(), study, { cv: { splits: without }, permutations: [order] })];
    check(`a flat spectrum in no list changes nothing (${name})`, alike(statistics(there), statistics(out)));
  }
  const gaps = await pw.permutationTest(P(pw.fittedImputerStep(), pw.plsda({ components: 2 })), new pw.Dataset({ ...gapped, classes: study.classes }), { cv, numPermutations: 3 });
  check("gaps that the first step fills", gaps.nullStatistics.length === 3 && Number.isFinite(gaps.observedStatistic));
  const pair = await pw.permutationTest(LABELLING.knn(), new pw.Dataset({ ...two, classes: study.classes }), { cv, permutations: [order] });
  check("two responses beside the classes are not read", alike(statistics(pair), statistics(await pw.permutationTest(LABELLING.knn(), bare, { cv, permutations: [order] }))) && !pair.warnings.length);

  const knn = LABELLING.knn;
  const says = {
    "shuffle with a pipeline": [() => pw.permutationTest(knn(), study, { shuffle: "y" }), "INVALID_OPTION : shuffle is for a workflow that is a function"],
    "shuffle of no name": [() => pw.permutationTest(vote, study, { shuffle: "both" }), "INVALID_OPTION : shuffle must be"],
    "shuffled classes of data without": [() => pw.permutationTest(vote, new pw.Dataset({ ...study, classes: null }), { shuffle: "classes" }), 'NO_CLASSES : shuffle: "classes" needs'],
    "a classifier on data without classes": [() => pw.permutationTest(knn(), new pw.Dataset({ ...study, classes: null })), "NO_CLASSES : permutationTest of a classifier needs"],
    "a reference value missing": [() => pw.permutationTest(vote, new pw.Dataset({ ...lacking, classes: study.classes })), 'NON_FINITE patworks:modelSelection:ResponseSize: Y must contain finite responses or labels in sample rows. Or shuffle the classes: { shuffle: "classes" }.'],
    "a measure of values": [() => pw.permutationTest(knn(), study, { cv: { ...folds, scoring: "rmse" } }), "INVALID_OPTION : scoring must be a classification metric"],
    "the accuracy to be minimized": [() => pw.permutationTest(knn(), study, { cv, direction: "minimize" }), "DIRECTION_CONFLICT patworks:modelSelection:DirectionConflict: "],
    "a function without a direction": [() => pw.permutationTest(knn(), study, { cv: { ...folds, scoring: error } }), "MISSING_DIRECTION "],
    "splits and folds": [() => pw.permutationTest(knn(), study, { cv: { splits: DESIGNS.time, folds: 5 } }), "INVALID_SPLIT patworks:modelSelection:AmbiguousSplits: "],
    "groups cut by splits": [() => pw.permutationTest(knn(), grouped, { cv: { splits: DESIGNS.repeats, groups: true } }), "GROUP_LEAKAGE patworks:modelSelection:GroupLeakage: Split 1 "],
    "a one-class model": [() => pw.permutationTest(P(pw.oneClassSvm()), study), "INVALID_OPTION : permutationTest() scores predicted values or classes"],
    "a fitted classifier": [async () => pw.permutationTest(await knn().fit(study), study), "INVALID_OPTION : permutationTest needs a workflow: a pipeline template"],
  };
  for (const [name, [run, words]] of Object.entries(says)) {
    const text = await refusal(run);
    check(`${name}: refused`, text.startsWith(words), text);
  }
}

console.log("\nnestedValidate on splits and of classifiers\n");
/** The settings of the grids in Python, for each kind of model, with the inner folds by place among the training rows. */
const byPlace = (train) => train.ids.map((_, i) => i % 3);
const SEARCHES = {
  pls: [(k) => P(pw.snv(), pw.pls({ components: reference.components[k] })), {}],
  knn: [(k) => P(pw.snv(), pw.knn({ neighbors: reference.settings.knn[k], distanceWeight: "inverse" })), {}],
  lda: [(k) => P(pw.snv(), pw.discriminantAnalysis({ regularization: reference.settings.lda[k] })), {}],
  plsda: [(k) => P(pw.snv(), pw.plsda({ components: reference.settings.plsda[k] })), {}],
};
/** A search over templates, for nestedValidate(). */
const among = (templates, more = {}) => (train, design) => grid(templates(), train, { ...design, ...more });
const freed = (nested) => nested.outerFolds.forEach(({ search }) => search.bestEstimator?.dispose());
{
  const four = (make) => () => [0, 1, 2, 3].map(make);
  for (const [name, [make]] of Object.entries(SEARCHES)) {
    let [choices, held, worst] = [true, name === "pls" ? 0 : true, 0];
    for (const { splits, nested } of Object.values(reference.designs)) {
      const expected = nested[name];
      const r = await pw.nestedValidate(among(four(make), { aggregation: "mean-fold" }), study, { splits, innerSplits: byPlace });
      choices &&= alike(r.outerFolds.map((fold) => fold.bestIndex), expected.chosen);
      if (name === "pls") held = Math.max(held, apart(r.pooledPredictions.values, expected.predictions));
      else held &&= alike(r.pooledPredictions.labels, expected.predictions);
      worst = Math.max(worst, Math.abs(r.score - expected.pooled), apart(r.foldScores, expected.folds), Math.abs(r.meanScore - expected.folds.reduce((a, b) => a + b) / splits.length));
      choices &&= r.scoring === (name === "pls" ? "rmse" : "accuracy") && r.predictions === null && r.foldIds === null && r.numSplits === splits.length && alike(r.pooledSampleIndices, splits.flatMap((s) => s.testIndices));
      freed(r);
    }
    check(`${name}: what the inner folds choose in every split of four designs is GridSearchCV's choice`, choices);
    if (name === "pls") within("pls: the held-out predictions of the chosen models", held, 1e-11);
    else check(`${name}: the labels of the chosen models`, held);
    within(`${name}: the scores, pooled, their mean and each split's`, worst, name === "pls" ? 1e-11 : 1e-12);
  }

  // A search with one setting is a cross-validation of it.
  const rows = (p) => (p.values ? Array.from(p.values) : p.labels);
  for (const [name, [make, d]] of [...Object.entries(LOOPS), ...Object.entries(LABELLING).map(([name, make]) => [name, [make, study]])]) {
    if (name === "missing references") continue; // (its score needs one of every row, below)
    let [worst, shown] = [0, true];
    for (const splits of Object.values(DESIGNS)) {
      const metric = make().steps?.at(-1).op === "plsda" ? "balancedAccuracy" : undefined;
      for (const more of [{ scoring: metric }, { scoring: metric ? "accuracy" : LABELLING[name] ? "balancedAccuracy" : "mae", aggregation: "mean-fold", weights: all.map((i) => 1 + (i % 2)) }]) {
        const r = await pw.nestedValidate(async (train) => ({ bestEstimator: await make().fit(train) }), d, { splits, ...more });
        const cv = await pw.crossValidate(make(), d, { splits, ...more });
        worst = Math.max(worst, ...["score", "pooledScore", "meanScore"].map((key) => Math.abs(r[key] - cv[key])), apart(r.foldScores, cv.foldScores));
        shown &&= alike(rows(r.pooledPredictions), rows(cv.pooledPredictions)) && r.splitPredictions.every((part, k) => alike(rows(part), rows(cv.splitPredictions[k])) && alike(part.ids, cv.splitPredictions[k].ids));
        shown &&= ["method", "numSplits", "isPartition", "foldIds", "scoring", "aggregation", "predictions", "components", "model", "notAssigned", "rejected", "ambiguous", "splits", "testCounts", "pooledSampleIndices", "metrics"].every((key) => (d === study && LABELLING[name]) || !["components", "model"].includes(key) ? textOf(r[key]) === textOf(cv[key]) : true);
        freed(r);
      }
    }
    within(`${name}: a search with one setting has the scores of crossValidate() of it, on four lists`, worst, 1e-12);
    check(`${name}: and its predictions, to the bit, and says the same of the splits`, shown);
  }

  // Nothing that a split does not list reaches its search, its model or its predictions.
  for (const [name, make] of [["pls", SEARCHES.pls[0]], ["knn", SEARCHES.knn[0]], ["components behind MSC", (k) => scatter({ components: k + 1 })]]) {
    let still = true;
    for (const design of ["time", "own lists"]) {
      const splits = DESIGNS[design];
      const run = (d) => pw.nestedValidate(among(four(make)), d, { splits, innerSplits: byPlace });
      const before = await run(study);
      for (const [k, { trainIndices, testIndices }] of splits.entries()) {
        const X = Float64Array.from(study.X, (v, at) => ([...trainIndices, ...testIndices].includes(Math.floor(at / p)) ? v : 1 + ((3 * at) % 11)));
        const y = study.y.map((v, i) => (trainIndices.includes(i) ? v : 50 + i));
        const classes = study.classes.map((c, i) => (trainIndices.includes(i) ? c : "abc"[("abc".indexOf(c) + 1 + (i % 2)) % 3]));
        const after = await run(new pw.Dataset({ ...study, X, y, classes }));
        still &&= textOf([after.outerFolds[k].search.results, after.outerFolds[k].bestIndex]) === textOf([before.outerFolds[k].search.results, before.outerFolds[k].bestIndex]) && alike(rows(after.splitPredictions[k]), rows(before.splitPredictions[k]));
      }
    }
    check(`${name}: a split's search, choice and predictions do not change with the rows outside it, nor with what it holds out`, still);
  }

  // Each of five repeats by itself, as fold ids; and folds given as splits.
  for (const name of ["pls", "plsda"]) {
    const search = among(four(SEARCHES[name][0]));
    const together = await pw.nestedValidate(search, study, { splits: DESIGNS.repeats, innerSplits: byPlace });
    let same = true;
    for (let r = 0; r < 5; r++) {
      const own = DESIGNS.repeats.slice(5 * r, 5 * r + 5);
      const alone = await pw.nestedValidate(search, study, { foldIds: all.map((i) => own.findIndex((s) => s.testIndices.includes(i))), innerSplits: byPlace });
      same &&= alike(own.flatMap((s) => s.testIndices).map((i) => rows(alone.predictions)[i]), rows(together.pooledPredictions).slice(r * n, (r + 1) * n));
    }
    check(`${name}: each of five repeats is that repeat alone`, same);
    const design = await pw.makeSplits(study, { numFolds: 4, seed: 5 });
    const byIds = await pw.nestedValidate(search, study, { foldIds: design.foldIds });
    const { splits, testCounts, isPartition, numSplits, splitPredictions, pooledPredictions, pooledSampleIndices, ...rest } = await pw.nestedValidate(search, study, { splits: design });
    check(`${name}: folds given as splits give what their fold ids give, and the predictions of each split`, textOf(rest) === textOf(byIds) && isPartition && numSplits === 4 && testCounts.every((c) => c === 1) && splitPredictions.every((part, k) => alike(rows(part), splits[k].testIndices.map((i) => rows(byIds.predictions)[i]))) && alike(rows(pooledPredictions), pooledSampleIndices.map((i) => rows(byIds.predictions)[i])));
  }

  // Labels are counted, and the classes alone are needed.
  const bare = new pw.Dataset({ ...study, y: study.y.map(() => NaN) });
  const vote = among(four(SEARCHES.knn[0]));
  const byFold = await pw.nestedValidate(vote, study, folds);
  const right = byFold.predictions.labels.map((label, i) => label === study.classes[i]);
  check("folds: labels in the order of the rows, the score their share of right ones, and the three measures", byFold.score === right.filter(Boolean).length / n && byFold.metrics.accuracy === byFold.score && byFold.metrics.mcc === pw.matthewsCorrelation(study.classes, byFold.predictions.labels) && byFold.model === "knn" && alike(byFold.predictions.ids, study.ids) && !("splitPredictions" in byFold));
  check("no reference values are needed", textOf((await pw.nestedValidate(vote, bare, folds)).predictions) === textOf(byFold.predictions));
  check("... nor read where one is missing", textOf((await pw.nestedValidate(vote, new pw.Dataset({ ...lacking, classes: study.classes }), folds)).predictions) === textOf(byFold.predictions));
  const labelled = new pw.Dataset({ ...two, classes: study.classes });
  check("... nor of two responses", textOf((await pw.nestedValidate(vote, labelled, folds)).predictions) === textOf(byFold.predictions));
  const wrong = await pw.nestedValidate(vote, study, { ...folds, scoring: (truth, labels) => truth.filter((c, k) => c !== labels[k]).length });
  check("a function counts the wrong labels", wrong.scoring === "custom" && wrong.score === right.filter((ok) => !ok).length && wrong.score === wrong.foldScores.reduce((a, b) => a + b));
  const byPath = await pw.nestedValidate((train, design) => pw.plsdaPathSearch(recipes, [1, 2, 3], train, design), study, folds);
  check('plsdaPathSearch() as the search: "auto" is the balanced accuracy that it compares', byPath.scoring === "balancedAccuracy" && byPath.score === byPath.metrics.balancedAccuracy && byPath.outerFolds.every((fold) => fold.search.bestEstimator.modelType === "plsda"));
  const kinds = [LABELLING.plsda, LABELLING["simca, strict"], LABELLING.knn, LABELLING.svmda];
  const mixed = await pw.nestedValidate(async (train, design, { fold }) => ({ bestEstimator: await kinds[fold]().fit(train) }), study, folds);
  check("a classifier of another kind in every fold: labels together, no model named", mixed.predictions.labels.length === n && !("model" in mixed) && !("components" in mixed) && !("notAssigned" in mixed) && !mixed.predictions.membership && mixed.scoring === "accuracy");
  const strict = await pw.nestedValidate(among(() => [1, 2].map((components) => P(pw.snv(), pw.simca({ components })))), study, { ...folds, inner: { method: "stratified", labels: study.classes } });
  check("simca(): its lists, and how many rows no class or several accept", strict.predictions.membership.length === n && strict.notAssigned === strict.predictions.labels.filter((l) => l === null).length && strict.rejected + strict.ambiguous === strict.notAssigned && (strict.notAssigned <= n / 2 || strict.warnings.some((text) => text.includes("are not assigned out of fold"))));
  const byClass = all.slice().sort((a, b) => study.classes[a].localeCompare(study.classes[b]));
  const early = await pw.nestedValidate(vote, study, { splits: [{ trainIndices: byClass.slice(0, 20), testIndices: byClass.slice(20, 28) }] });
  check("one split alone, which never saw a class of its test rows: said", early.numSplits === 1 && early.warnings.join().includes("1 of 1 splits test samples of a class that is not among their training samples (split 1: c)"), early.warnings.join());

  // Weights: a split without any has no score where all are pooled, and none may be so in a mean.
  const first = DESIGNS.time[0].testIndices;
  const zero = all.map((i) => Number(!first.includes(i)));
  const spared = await pw.nestedValidate(inner(), study, { splits: DESIGNS.time, weights: zero });
  check("a split without weight: no score of its own, and not in the pooled one", Number.isNaN(spared.foldScores[0]) && Number.isFinite(spared.score) && Math.abs(spared.score - Math.sqrt(spared.pooledSampleIndices.reduce((sum, row, k) => sum + zero[row] * (spared.pooledPredictions.values[k] - study.y[row]) ** 2, 0) / 18)) < 1e-12);
  const none = await refusal(() => pw.nestedValidate(inner(), study, { splits: DESIGNS.time, weights: zero, aggregation: "mean-fold" }));
  check("... and no mean of the splits", !none.startsWith("it ran"), none);

  // With the functions that take its result.
  const fitted = [];
  const whole = await pw.permutationTest(async (d) => {
    const r = await pw.nestedValidate(among(() => [LABELLING.knn(), LABELLING.plsda()]), d, { splits: DESIGNS.time });
    fitted.push(...r.outerFolds.map(({ search }) => search.bestEstimator));
    return r;
  }, study, { numPermutations: 5 });
  check("permutationTest() of a nested validation of classifiers: the classes move, and its models are freed", new Set(whole.nullStatistics).size > 1 && whole.scoring === "accuracy" && fitted.length === 24 && fitted.every((one) => one.model === null));
  const plain = await pw.crossValidate(LABELLING.plsda(), study, folds);
  const mcnemar = await pw.pairedClassifierComparison(plain, byFold, { dataset: study });
  const only = (a, b) => all.filter((i) => a.predictions.labels[i] === study.classes[i] && b.predictions.labels[i] !== study.classes[i]).length;
  check("pairedClassifierComparison() takes it beside a cross-validation on the same folds", mcnemar.summary.onlyACorrect === only(plain, byFold) && mcnemar.summary.onlyBCorrect === only(byFold, plain), JSON.stringify(mcnemar.summary));
  const again = await pw.nestedValidate(inner(), study, { splits: DESIGNS.repeats });
  const twiceOver = await pw.pairedModelComparison(study, again, again);
  check("repeats: pairedModelComparison() pairs every appearance, and says that these are not as many samples", twiceOver.summary[0].pairs === again.pooledSampleIndices.length && twiceOver.summary[0].deltaRMSE === 0 && twiceOver.warnings.join().includes("tested more than once"));
  for (const [name, run] of Object.entries({ "a figure": () => pw.plots.predicted(again, study) })) {
    const said = await refusal(run);
    check(`repeats: ${name} says that a row has several predictions`, /does not test every row once|more than once/.test(said), said);
  }

  // PATworks' tests.
  const t = upstream.nested;
  const cosines = small(t.data.X, { y: Float64Array.from(t.data.y) });
  const centred = () => t.data.components.map((k) => P(pw.standardScale({ withStd: false }), pw.pls({ components: k })));
  const at = (ids, k) => ({ trainIndices: ids.flatMap((v, i) => (v === k ? [] : [i])), testIndices: ids.flatMap((v, i) => (v === k ? [i] : [])) });
  const outer = [0, 1, 2].map((k) => at(t.data.folds, k));
  const altered = small(t.data.X, { y: Float64Array.from(t.data.y, (v, i) => v + (outer[0].testIndices.includes(i) ? t.oneSplit.perturbBy : 0)) });
  const [was, now] = [await pw.nestedValidate(among(centred), cosines, { splits: [outer[0]] }), await pw.nestedValidate(among(centred), altered, { splits: [outer[0]] })];
  within("oneSplit: other references of its test rows change no choice and no prediction, and the score", now.outerFolds[0].bestIndex === was.outerFolds[0].bestIndex && now.score !== was.score ? apart(now.splitPredictions[0].values, was.splitPredictions[0].values) : Infinity, t.oneSplit.within);
  const twice = await pw.nestedValidate(among(centred), cosines, { splits: [outer[0], outer[0]] });
  check("twice: no partition, no prediction by row, and every appearance", !twice.isPartition && twice.predictions === null && alike(twice.pooledSampleIndices, [...outer[0].testIndices, ...outer[0].testIndices]));
  const waves = small(t.partial.X, { y: Float64Array.from(t.partial.y), classes: t.textClasses.classes, className: "class" });
  const seen = [];
  const partial = await pw.nestedValidate((train, design, context) => (seen.push(context), among(() => [1, 2].map((k) => P(pw.pls({ components: k }))))(train, design)), waves, { splits: t.partial.splits, weights: t.partial.weights });
  check("partial: the held-out rows in the order given, the training rows' ids and weights with them", !partial.isPartition && partial.predictions === null && alike(partial.pooledSampleIndices, t.partial.pooledRows) && seen.every((context, k) => alike(context.trainIds, t.partial.splits[k].trainIndices.map((i) => `r${i + 1}`)) && alike(Array.from(context.weights), t.partial.splits[k].trainIndices.map((i) => t.partial.weights[i]))));
  const text = await pw.nestedValidate(among(() => [1, 2].map((k) => P(pw.plsda({ components: k })))), waves, { splits: [0, 1, 2].map((k) => at(t.textClasses.folds, k)), scoring: t.textClasses.scoring });
  check("textClasses: labels stay text, one for each row", text.predictions.labels.length === 24 && text.pooledPredictions.labels.every((label) => typeof label === "string") && text.scoring === t.textClasses.scoring);
  const followed = await pw.nestedValidate(among(() => [1, 2].map((k) => P(pw.pls({ components: k }))), { scoring: t.innerMetric.scoring }), study, { splits: await pw.makeSplits(study, { numFolds: 3 }) });
  within("innerMetric: the metric of the search is the outer one", followed.scoring === t.innerMetric.scoring ? Math.abs(followed.pooledScore - mae(study.y, Array.from(followed.predictions.values))) : Infinity, t.innerMetric.within);
  const run = small(t.paired.X, { y: Float64Array.from(t.paired.y) });
  const splits = await pw.makeSplits(run, t.paired.design);
  const compared = await pw.pairedModelComparison(run, await pw.crossValidate(P(pw.pls({ components: 1 })), run, { splits }), await pw.nestedValidate(among(() => [P(pw.pls({ components: 1 }))]), run, { splits, numInnerFolds: 2 }));
  within("paired: a nested validation of one setting and its cross-validation", Math.abs(compared.summary[0]?.deltaRMSE ?? compared.summary.deltaRMSE), t.paired.within);

  const knn = LABELLING.knn;
  const swaps = (a, b) => async (train, _, { fold }) => ({ bestEstimator: await (fold ? b : a)().fit(train) });
  const says = {
    "splits and folds": [() => pw.nestedValidate(vote, study, { splits: DESIGNS.time, folds: 5 }), "INVALID_SPLIT patworks:modelSelection:AmbiguousSplits: "],
    "splits that share a row": [() => pw.nestedValidate(vote, study, { splits: [{ trainIndices: [0, 1, 2], testIndices: [2] }] }), "INVALID_SPLIT patworks:modelSelection:InvalidSplits: "],
    "groups cut by outer splits": [() => pw.nestedValidate(inner(), grouped, { splits: DESIGNS.repeats }), "NESTED_GROUP_LEAKAGE patworks:modelSelection:NestedGroupLeakage: Training and validation rows must not share a group at either level. Hold out whole groups"],
    "a column of the model that outer splits cut": [() => pw.nestedValidate(among(() => [P(pw.carsSelector({ groupField: "Vial", numIterations: 3 }), pw.pls({ components: 1 }))]), study.withSamples([{ name: "Vial", values: all.map((i) => `v${i % 9}`) }]), { splits: DESIGNS["hold-outs"] }), "NESTED_GROUP_LEAKAGE "],
    "a classifier, then a regression": [() => pw.nestedValidate(swaps(knn, () => scatter({ components: 1 })), study, folds), "NESTED_SEARCH_RESULT patworks:modelSelection:NestedSearchResult: The search chose a regression model in outer fold 2 and a classifier before it"],
    "a regression, then a classifier": [() => pw.nestedValidate(swaps(() => scatter({ components: 1 }), knn), study, folds), "NESTED_SEARCH_RESULT patworks:modelSelection:NestedSearchResult: The search chose a classifier in outer fold 2 and a regression model before it"],
    "a one-class model": [() => pw.nestedValidate(async (train) => ({ bestEstimator: await P(pw.oneClassSvm()).fit(train) }), study, folds), "NESTED_SEARCH_RESULT patworks:modelSelection:NestedSearchResult: The search must return"],
    "a search without a refit": [() => pw.nestedValidate(among(() => [knn()], { refit: false }), study, folds), "NESTED_SEARCH_RESULT patworks:modelSelection:NestedSearchResult: The search must return"],
    "a classifier that was disposed": [() => pw.nestedValidate(async (train) => { const bestEstimator = await knn().fit(train); bestEstimator.dispose(); return { bestEstimator }; }, study, folds), "NESTED_SEARCH_RESULT "],
    "a classifier scored by values": [() => pw.nestedValidate(vote, study, { ...folds, scoring: "rmse" }), 'INVALID_OPTION : scoring "rmse" is a regression metric, and the search chose a classifier.'],
    "a regression scored by classes": [() => pw.nestedValidate(inner(), study, { ...folds, scoring: "mcc" }), 'INVALID_OPTION : scoring "mcc" is a classification metric, and the search chose a regression model.'],
    "a search that names a metric of the other kind": [() => pw.nestedValidate(async (train) => ({ bestEstimator: await knn().fit(train), scoring: "rmse" }), study, folds), 'INVALID_OPTION : The search says that it compared by "rmse"'],
    "classes asked of data without": [() => pw.nestedValidate(vote, new pw.Dataset({ ...study, classes: null }), { ...folds, scoring: "accuracy" }), 'NO_CLASSES : scoring "accuracy" of nestedValidate needs'],
    "a regression where a reference is missing": [() => pw.nestedValidate(async (train) => ({ bestEstimator: await P(pw.pls({ components: 1, missingY: "omit" })).fit(train) }), new pw.Dataset({ ...lacking, classes: study.classes }), folds), "NON_FINITE "],
    "... and by the search, which is told of all such rows": [() => pw.nestedValidate(inner(), new pw.Dataset({ ...lacking, classes: study.classes }), folds), "NON_FINITE MATLAB:validators:mustBeFinite: These rows have missing or infinite spectra or reference values: S4, S18."],
    "a training set of one row": [() => pw.nestedValidate(inner(), study, { splits: [{ trainIndices: [3], testIndices: [1, 2] }] }), "NESTED_INNER_SAMPLES "],
  };
  for (const [name, [run, words]] of Object.entries(says)) {
    const said = await refusal(run);
    check(`${name}: refused`, said.startsWith(words), said);
  }
}

console.log("\nnestedValidate: inner designs\n");
{
  /** The rows of the dataset that the inner splits of outer fold `k` hold: { trainIndices, testIndices, gapIndices? }. */
  const inRows = (d, { innerSplits, trainIds }) => innerSplits.map((split) => Object.fromEntries(Object.entries(split).map(([key, places]) => [key, places.map((place) => d.ids.indexOf(trainIds[place]))])));

  // PATworks' tests: windows in the order of the dataset, whatever the order of the outer lists.
  for (const name of ["innerTime", "innerGroupsInTime"]) {
    const { groups, trainIndices, testIndices, inner: design, first } = upstream.nested[name];
    const X = groups.map((_, i) => [i + 1]);
    const line = small(X, { y: Float64Array.from(X, ([v]) => v ** 2), groups: groups.map(String), groupName: "group" });
    const one = async (train) => ({ bestEstimator: await P(pw.pls({ components: 1 })).fit(train) });
    const { outerFolds } = await pw.nestedValidate(one, line, { splits: [{ trainIndices, testIndices }], inner: design });
    check(`${name}: the rows of the first inner split`, JSON.stringify(inRows(line, outerFolds[0])[0]) === JSON.stringify({ trainIndices: first.trainIndices, testIndices: first.testIndices, ...(first.gapIndices && { gapIndices: first.gapIndices }) }), JSON.stringify(inRows(line, outerFolds[0])[0]));
  }

  // Windows in time at both levels, of rows that do not stand in the order of time: GridSearchCV.
  const { inTime } = reference;
  const day = (place) => `2026-03-${String(1 + place).padStart(2, "0")}`;
  const dated = study.withSamples([{ name: "Measured", type: "time", values: inTime.measured.map((place) => (place < 31 ? day(place) : `2026-04-0${place - 30}`)) }]);
  const runs = await pw.makeSplits(dated, { method: "time", numFolds: 3, initialTrainSize: 18, testSize: 6, orderBy: "Measured" });
  const windowsIn = { method: "time", folds: 3, initialTrainSize: 8, gap: 1 };
  check("the outer windows are those of the reference", JSON.stringify(runs.splits) === JSON.stringify(inTime.splits));
  const place = inTime.measured;
  for (const name of ["pls", "knn"]) {
    const [make] = SEARCHES[name];
    const r = await pw.nestedValidate(among(() => [0, 1, 2, 3].map(make), { aggregation: "mean-fold" }), dated, { splits: runs, inner: windowsIn });
    const expected = inTime[name];
    check(`${name}: the choices in inner windows are GridSearchCV's`, alike(r.outerFolds.map((fold) => fold.bestIndex), expected.chosen), r.outerFolds.map((fold) => fold.bestIndex).join());
    within(`${name}: the scores, pooled and each split's`, Math.max(Math.abs(r.score - expected.pooled), apart(r.foldScores, expected.folds)), 1e-11);
    const early = ({ trainIndices, testIndices }) => Math.max(...trainIndices.map((i) => place[i])) < Math.min(...testIndices.map((i) => place[i]));
    check(`${name}: no model is judged on a row measured before one it learned, inside or outside`, r.splits.every(early) && r.outerFolds.every((fold) => inRows(dated, fold).length === 3 && inRows(dated, fold).every(early)) && r.warnings.length === 0, r.warnings.join());
    // The order comes from the outer design, or is asked for; a plain list has none.
    const asked = await pw.nestedValidate(among(() => [0, 1, 2, 3].map(make), { aggregation: "mean-fold" }), dated, { splits: runs.splits, inner: { ...windowsIn, orderBy: "Measured" } });
    check(`${name}: the same with a plain list outside and orderBy inside`, textOf(asked.outerFolds.map((fold) => fold.innerSplits)) === textOf(r.outerFolds.map((fold) => fold.innerSplits)) && asked.score === r.score);
  }
  const standing = await pw.nestedValidate(inner(), dated, { splits: runs.splits, inner: windowsIn });
  check("a plain list outside and no orderBy: the order of the dataset", standing.outerFolds.every((fold) => inRows(dated, fold).every(({ trainIndices, testIndices }) => Math.max(...trainIndices) < Math.min(...testIndices))));
  const lotsAs = study.withSamples([{ name: "Lot no", values: all.map((i) => ["1.10", "1.9", "1.2"][Math.floor(i / 12)]) }]);
  const labelled = await pw.makeSplits(lotsAs, { method: "time", numFolds: 2, initialTrainSize: 24, testSize: 6, orderBy: "Lot no", orderAs: "label" });
  const inLots = await pw.nestedValidate(inner(), lotsAs, { splits: labelled, inner: { method: "time", folds: 2, initialTrainSize: 12, testSize: 6 } });
  check("orderAs goes along: lot 1.2 before 1.9, and 1.10 last", labelled.orderAs === "label" && inRows(lotsAs, inLots.outerFolds[0])[0].trainIndices.every((i) => i >= 24) && inRows(lotsAs, inLots.outerFolds[0]).every(({ testIndices }) => testIndices.every((i) => i >= 12 && i < 24)));
  check("... and equal entries on both sides of an inner cut are said, with the outer fold", inLots.warnings.filter((text) => /^Inner folds of outer fold [12]: Split 2 \(1\.9\)/.test(text)).length === 2, inLots.warnings.join("\n         "));

  // Nothing after an outer window, and no reference of its test rows, reaches the inner design, the choice or the predictions.
  let still = true;
  const forward = (d) => pw.nestedValidate(inner(), d, { splits: runs, inner: windowsIn });
  const before = await forward(dated);
  for (const [k, { trainIndices, testIndices }] of runs.splits.entries()) {
    const X = Float64Array.from(study.X, (v, at) => ([...trainIndices, ...testIndices].includes(Math.floor(at / p)) ? v : 1 + ((3 * at) % 11)));
    const after = await forward(new pw.Dataset({ ...dated, X, y: study.y.map((v, i) => (trainIndices.includes(i) ? v : 50 + i)) }));
    still &&= textOf([after.outerFolds[k].search.results, after.outerFolds[k].innerSplits]) === textOf([before.outerFolds[k].search.results, before.outerFolds[k].innerSplits]) && alike(after.splitPredictions[k].values, before.splitPredictions[k].values);
  }
  check("no look ahead: later rows change nothing before them", still);

  // Every design of makeSplits: made on the training rows, with their groups and the outer fold's seed, and searched as if it were given by hand.
  const take = (values, rows) => rows.map((i) => values[i]);
  const DESIGNED = {
    "repeats": [study, { folds: 3, numRepeats: 2 }, () => ({ method: "kfold", numFolds: 3, numRepeats: 2 })],
    "hold-outs": [study, { method: "holdout", testFraction: 0.3, numRepeats: 4 }, () => ({ method: "holdout", testFraction: 0.3, numRepeats: 4 })],
    "hold-outs by class": [study, { method: "holdout", labels: study.classes }, (rows) => ({ method: "holdout", labels: take(study.classes, rows) })],
    "windows": [study, { method: "time" }, () => ({ method: "time", numFolds: 3 })],
    "repeats of whole groups": [grouped, { method: "groups", folds: 3, numRepeats: 2 }, (rows) => ({ method: "group", numFolds: 3, numRepeats: 2, groups: take(lots, rows) })],
    "hold-outs of whole groups": [grouped, { method: "holdout", numRepeats: 2 }, (rows) => ({ method: "holdout", numRepeats: 2, groups: take(lots, rows) })],
    "whole groups in time": [grouped, { method: "group-time", folds: 2 }, (rows) => ({ method: "group-time", numFolds: 2, groups: take(lots, rows) })],
  };
  for (const [name, [d, design, byHand]] of Object.entries(DESIGNED)) {
    const outer = d.groups ? await pw.makeSplits(d, { method: "group", numFolds: 3, groups: true }) : { splits: DESIGNS["hold-outs"] };
    const given = [];
    const r = await pw.nestedValidate((train, options) => (given.push(options), inner()(train, options)), d, { splits: outer.splits, inner: design, innerSeed: 77 });
    let same = true;
    for (const [k, fold] of r.outerFolds.entries()) {
      const rows = outer.splits[k].trainIndices;
      const made = await pw.makeSplits(rows.length, { ...byHand(rows), seed: 77 + k });
      const plain = made.splits.map(({ trainIndices, testIndices, gapIndices }) => ({ trainIndices, testIndices, ...(gapIndices && { gapIndices }) }));
      const alone = await pw.gridSearch(scatter, counts, d.take(rows), { splits: made });
      same &&= JSON.stringify(fold.innerSplits) === JSON.stringify(plain) && fold.innerFoldIds === null && JSON.stringify(given[k]) === JSON.stringify({ splits: plain }) && textOf([fold.search.results, fold.bestIndex]) === textOf([alone.results, alone.bestIndex]);
    }
    check(`${name}: makeSplits() of the training rows in every outer fold, and the choice of gridSearch() on them`, same);
  }

  // A function gives any design; what is no more than folds stays folds.
  const own = await pw.nestedValidate(inner(), study, { ...folds, innerSplits: (train) => [{ trainIndices: train.ids.map((_, i) => i).slice(9), testIndices: [2, 0, 1] }, { trainIndices: [20, 3, 7, 11, 4, 9], testIndices: [1, 2] }] });
  check("innerSplits: lists of splits in their own order", own.outerFolds.every((fold) => fold.innerFoldIds === null && alike(fold.innerSplits[0].testIndices, [2, 0, 1]) && fold.search.numSplits === 2 && alike(fold.search.testCounts.slice(0, 4), [1, 2, 2, 0])));
  const asFolds = await pw.nestedValidate(inner(), study, { ...folds, innerSplits: (train) => pw.makeSplits(train, { method: "contiguous", numFolds: 4 }) });
  const byName = await pw.nestedValidate(inner(), study, { ...folds, inner: { method: "contiguous", folds: 4 } });
  check("... and one that is no more than folds is these", asFolds.outerFolds.every((fold, k) => !("innerSplits" in fold) && alike(fold.innerFoldIds, byName.outerFolds[k].innerFoldIds) && "foldIds" in fold.inner) && asFolds.score === byName.score);

  // Blinds and blocks go by the dataset too when the outer lists do not.
  const back = all.slice(0, 27).reverse();
  for (const [method, fold] of [["contiguous", (i) => Math.floor(i / 9)], ["venetian", (i) => i % 3]]) for (const more of [{}, { labels: all.map(() => "one") }]) {
    const { outerFolds: [one] } = await pw.nestedValidate(inner(), study, { splits: [{ trainIndices: back, testIndices: all.slice(27) }], inner: { method, folds: 3, ...more } });
    check(`${method}${more.labels ? ", by makeSplits()" : ""}: folds in the order of the dataset`, alike(one.innerFoldIds, back.map(fold)), one.innerFoldIds.join());
  }

  // Data with groups: every method deals whole groups, in the order in which the dataset has them.
  {
    const outer = [2, 0, 1].map((k) => ({ trainIndices: all.filter((i) => Math.floor(i / 4) % 3 !== k).reverse(), testIndices: all.filter((i) => Math.floor(i / 4) % 3 === k) }));
    const dealt = async (options, data = grouped) => (await pw.nestedValidate(inner(), data, { splits: outer, innerSeed: 40, ...options })).outerFolds.map((fold) => fold.innerFoldIds);
    // (Each training set holds six lots of four rows; `nth` is the lot's number among them.)
    const nth = outer.map(({ trainIndices }) => trainIndices.map((i) => [...new Set(trainIndices.map((r) => Math.floor(r / 4)))].sort((a, b) => a - b).indexOf(Math.floor(i / 4))));
    const HANDS = {
      "contiguous": [{ folds: 3 }, (g) => Math.floor(g / 2)],
      "venetian": [{ folds: 3 }, (g) => g % 3],
      "venetian by blocks": [{ method: "venetian", folds: 2, blockSize: 2 }, (g) => Math.floor(g / 2) % 2],
      "loo": [{}, (g) => g],
    };
    for (const [method, [options, fold]] of Object.entries(HANDS)) {
      const ids = await dealt({ inner: { method, ...options } });
      check(`whole groups inside, ${method}`, ids.every((list, k) => new Set(list).size === new Set(nth[k].map(fold)).size && (method === "loo" ? list.every((f, i) => list.every((h, j) => (f === h) === (nth[k][i] === nth[k][j]))) : alike(list, nth[k].map(fold)))), JSON.stringify(ids[0]));
    }
    const drawn = await dealt({ inner: { method: "kfold", folds: 3 } });
    let same = true;
    for (const [k, { trainIndices }] of outer.entries()) same &&= alike(drawn[k], (await pw.makeSplits(24, { method: "group", numFolds: 3, groups: take(lots, trainIndices), seed: 40 + k })).foldIds);
    check("... kfold: the group folds of makeSplits() with the seed of the outer fold", same);
    check("... as many as numInnerFolds, and no more than there are groups", (await dealt({ inner: { method: "kfold" } })).every((ids) => new Set(ids).size === 3) && (await dealt({ inner: { method: "kfold" }, numInnerFolds: 9 })).every((ids) => new Set(ids).size === 6));
    check("... and by default one group at a time, as before", textOf(await dealt({})) === textOf(await dealt({ inner: { method: "groups" } })) && (await dealt({})).every((ids) => new Set(ids).size === 6));
    const many = await refusal(() => dealt({ inner: { method: "venetian", folds: 7 } }));
    check("... more folds than groups are refused, with the option that takes as many as there are (tried above)", /^INVALID_SPLIT patworks:modelSelection:InvalidSplitSettings: Inner design: .* This training part has 6 groups: give the number as numInnerFolds in place of folds in inner,/.test(many), many);
  }

  // Classifiers in windows, and a search that takes no such design.
  const votes = await pw.nestedValidate(among(() => [LABELLING.knn(), LABELLING.plsda()]), dated, { splits: runs, inner: windowsIn });
  check("classifiers in windows inside windows", votes.metrics.accuracy === votes.score && votes.outerFolds.every((fold) => fold.search.method === "splits") && votes.pooledPredictions.labels.length === 18);
  const path = await pw.nestedValidate((train, options) => pw.plsdaPathSearch(recipes, [1, 2], train, options), study, { ...folds, inner: { method: "holdout", numRepeats: 2 } });
  check("plsdaPathSearch() takes them", path.outerFolds.every((fold) => fold.innerSplits.length === 2 && fold.search.testCounts.reduce((a, b) => a + b) === fold.innerSplits.flatMap((split) => split.testIndices).length));
  const spread = await pw.nestedValidate((train, options) => pw.gridSearch(({ k }) => P(pw.kernelPls({ components: k })), { k: [1, 2] }, train, options), study, { ...folds, inner: { method: "holdout", numRepeats: 2 } });
  check("... and another model, refitted", Number.isFinite(spread.score));

  const says = {
    "windows that cut a group": [() => pw.nestedValidate(inner(), grouped, { method: "groups", inner: { method: "time", initialTrainSize: 10, testSize: 5, folds: 2 } }), "NESTED_GROUP_LEAKAGE patworks:modelSelection:NestedGroupLeakage: "],
    "windows that do not fit": [() => pw.nestedValidate(inner(), study, { ...folds, inner: { method: "time", initialTrainSize: 26, testSize: 3 } }), "INVALID_SPLIT patworks:modelSelection:InvalidSplitSettings: Inner design: "],
    "a share without a hold-out": [() => pw.nestedValidate(inner(), study, { ...folds, inner: { testFraction: 0.3 } }), 'NESTED_INNER_DESIGN patworks:modelSelection:NestedInnerDesign: inner.testFraction is the share that a hold-out keeps for testing: give method: "holdout"'],
    "a share beside windows": [() => pw.nestedValidate(inner(), study, { ...folds, inner: { method: "time", testFraction: 0.3 } }), "NESTED_INNER_DESIGN "],
    "a gap without time": [() => pw.nestedValidate(inner(), study, { ...folds, inner: { gap: 2 } }), "INVALID_SPLIT patworks:modelSelection:InvalidSplitSettings: Inner design: "],
    "orderBy without time": [() => pw.nestedValidate(inner(), dated, { ...folds, inner: { method: "venetian", orderBy: "Measured" } }), "INVALID_OPTION : orderBy puts the rows in order"],
    "repeats of blocks": [() => pw.nestedValidate(inner(), study, { ...folds, inner: { method: "contiguous", numRepeats: 2 } }), "INVALID_SPLIT patworks:modelSelection:InvalidSplitSettings: Inner design: "],
    "a function that gives nothing": [() => pw.nestedValidate(inner(), study, { ...folds, innerSplits: () => undefined }), "INVALID_SPLIT patworks:modelSelection:InvalidSplits: "],
    "a function whose splits share a row": [() => pw.nestedValidate(inner(), study, { ...folds, innerSplits: () => [{ trainIndices: [0, 1], testIndices: [1] }] }), "INVALID_SPLIT patworks:modelSelection:InvalidSplits: "],
    "a function's splits that cut a group": [() => pw.nestedValidate(inner(), grouped, { method: "groups", innerSplits: () => [{ trainIndices: [0, 1, 5, 6, 9, 12, 14], testIndices: [2] }] }), "NESTED_GROUP_LEAKAGE "],
    "a seed": [() => pw.nestedValidate(inner(), study, { ...folds, inner: { method: "holdout", seed: 1 } }), "NESTED_INNER_DESIGN "],
  };
  for (const [name, [run, words]] of Object.entries(says)) {
    const said = await refusal(run);
    check(`${name}: refused`, said.startsWith(words), said);
  }
}

console.log("\nThe interval searches on splits\n");
{
  const { intervals: t } = upstream;
  const recipes = { preprocessingCandidates: [[pw.snv()], [pw.msc()]] };
  const both = [pw.intervalPLSSearch, (d, options) => pw.multiIntervalPLSSearch(d, { strategy: "exhaustive", maxIntervals: 2, ...options })];

  // PATworks' tests.
  const d = small(t.data.X, { y: Float64Array.from(t.data.y) });
  const loo = { foldIds: t.leaveOneOut.foldIds, groups: t.leaveOneOut.foldIds, scoring: "r2", aggregation: "pooled" };
  const [single, several] = [await pw.intervalPLSSearch(d, { ...t.leaveOneOut.single, ...loo }), await pw.multiIntervalPLSSearch(d, { ...t.leaveOneOut.multi, ...loo })];
  check("leave-one-out by pooled R2: the best of the rows, and no mean of the folds", single.bestScore === Math.max(...single.results.map((r) => r.pooledScore)) && single.results.every((r) => Number.isNaN(r.meanScore)));
  check("... two windows together: the first and the third variable", alike(several.selected.columns, t.leaveOneOut.selected) && several.bestScore === Math.max(...several.results.filter((r) => r.status === "passed").map((r) => r.pooledScore)));
  within("... which give the response", Math.abs(several.bestScore - t.leaveOneOut.bestScore), t.leaveOneOut.within);
  for (const [name, search] of [["intervalPLSSearch()", pw.intervalPLSSearch], ["multiIntervalPLSSearch()", pw.multiIntervalPLSSearch]]) {
    const { groups, bad, width, components, error, within: limit } = t.specimens;
    const cut = await refusal(() => search(d, { width, components, foldIds: bad, groups }));
    check(`${name}: folds by name that cut a specimen are refused`, cut.startsWith(`GROUP_LEAKAGE ${error}: Split 1 `), cut);
    const kept = await search(d, { width, components, foldIds: groups, groups });
    within(`${name}: folds by the specimens' names, scored over all held out`, Math.abs(kept.bestScore - Math.sqrt(mean2(d.y, kept.bestCV.predictions.values))), limit);
    check(`${name}: ... which are numbered as they come`, alike(kept.foldIds, groups.map((g) => ["A", "B", "C"].indexOf(g))) && kept.aggregation === "pooled" && kept.method === "foldIds");
    const wave = small(all42.map((i) => all42.slice(0, 12).map((j) => Math.cos((Math.PI * (i + 0.5) * (j + 1)) / 42))), { y: Float64Array.from(all42, (i) => Math.sin(i / 5)) });
    const partial = await search(wave, { width: 4, components: [1, 2], splits: t.partial.splits });
    check(`${name}: splits that overlap: the counts, and no prediction by row`, alike(partial.testCounts, t.partial.testCounts) && partial.bestCV.predictions === null && !partial.isPartition && partial.foldIds === null && partial.method === "splits" && partial.numSplits === 2);
  }

  // The formulas in NumPy.
  for (const [name, { splits, testCounts, intervals: expected }] of Object.entries(reference.designs)) {
    const settings = { ...recipes, width: expected.width, components: expected.components, splits, refit: false };
    const runs = { rmse: {}, r2: { scoring: "r2" }, weighted: { weights: reference.weights }, mean: { aggregation: "mean-fold" } };
    let worst = 0;
    for (const [key, options] of Object.entries(runs)) worst = Math.max(worst, apart((await pw.intervalPLSSearch(study, { ...settings, ...options })).results.map((r) => r.score), expected.rows.map((r) => r[key])));
    within(`${name}, ${splits.length} splits: RMSE, R2, weighted RMSE and mean RMSE of ${expected.rows.length} windows, recipes and counts`, worst, 1e-11);
    const best = await pw.intervalPLSSearch(study, settings);
    within(`${name}: what the best predicts`, apart(heldOf(best), expected.predictions), 1e-11);
    check(`${name}: ... and how often each row was held out`, alike(best.testCounts, testCounts) && alike(best.bestCV.testCounts, testCounts) && alike(best.bestCV.pooledSampleIndices, splits.flatMap((s) => s.testIndices)));
    for (const [key, options] of [["rmse", {}], ["weighted", { weights: reference.weights }]]) {
      const { subsets, selectedIntervals } = await both[1](study, { ...settings, ...options });
      const top = expected.subsets.reduce((a, b) => (b[key] < a[key] ? b : a));
      within(`${name}: one and two windows together, ${key}`, apart(subsets.map((s) => s.score), expected.subsets.map((s) => s[key])), 1e-11);
      check(`${name}: ... and the same choice`, JSON.stringify(subsets.map((s) => s.intervals)) === JSON.stringify(expected.subsets.map((s) => s.intervals)) && alike(selectedIntervals, top.intervals), selectedIntervals.join());
    }
  }

  // The genetic search: PATworks' test, and the .m file written out in NumPy.
  {
    const { X, y, foldIds, options, atMost } = t.genetic;
    const wave = small(X, { y: Float64Array.from(y) });
    const run = (more = {}, data = wave) => pw.multiIntervalPLSSearch(data, { ...options, foldIds, ...more });
    const [first, second] = [await run(), await run()];
    check("genetic: twice the same, within its limits", textOf(first) === textOf(second) && first.evaluatedCandidates <= atMost.evaluated && first.selectedIntervals.length <= atMost.windows && first.strategy === "genetic" && first.searchSeed === 91);
    const all = await run({ strategy: "exhaustive", populationSize: undefined, numGenerations: undefined, searchSeed: undefined });
    check("... all six combinations tried: the choice of the exhaustive search", first.evaluatedCandidates === 6 && first.searchTruncated && alike(first.selectedIntervals, all.selectedIntervals) && Object.is(first.bestScore, all.bestScore) && all.searchSeed === undefined);
    const { runs, exhaustive, ...settings } = reference.genetic;
    const data = { wave: [wave, { foldIds }], study: [study, { splits: DESIGNS.repeats }] };
    for (const { data: name, options: more, intervals, scores, truncated } of runs) {
      const found = await pw.multiIntervalPLSSearch(data[name][0], { ...settings[name], ...data[name][1], strategy: "genetic", ...more, refit: false });
      const label = `genetic, ${name}, ${JSON.stringify(more).replace(/["{}]/g, "")}`;
      check(`${label}: ${intervals.length} combinations in NumPy's order`, JSON.stringify(found.subsets.map((s) => s.intervals)) === JSON.stringify(intervals) && found.searchTruncated === truncated && found.maxCandidates >= intervals.length);
      within("... and their scores", apart(found.subsets.map((s) => s.score), scores), 1e-11);
      const best = scores.indexOf((more.scoring ? Math.max : Math.min)(...scores));
      check("... and the choice", alike(found.selectedIntervals, intervals[best]));
    }
    const every = await pw.multiIntervalPLSSearch(wave, { ...settings.wave, foldIds, strategy: "exhaustive", maxCandidates: 300, refit: false });
    check(`with seed 2300 a third of ${exhaustive.count} combinations are enough to find the best`, every.evaluatedCandidates === exhaustive.count && alike(every.selectedIntervals, exhaustive.intervals) && alike((await pw.multiIntervalPLSSearch(wave, { ...settings.wave, foldIds, strategy: "genetic", refit: false })).selectedIntervals, exhaustive.intervals));
    const refused = {
      "a chance above 1": [{ mutationProbability: 1.5 }, "INVALID_OPTION patworks:modelSelection:IntervalMutation: "],
      "a population of one": [{ populationSize: 1 }, "INVALID_OPTION "],
      "no generation": [{ numGenerations: 0 }, "INVALID_OPTION "],
      "a seed below 0": [{ searchSeed: -1 }, "INVALID_OPTION "],
      "the seed of the folds beside fold ids": [{ seed: 91 }, "INVALID_SPLIT : seed deals the folds"],
      "a seed for folds that draw nothing": [{ foldIds: undefined, seed: 4 }, 'INVALID_SPLIT : seed deals the folds of method "kfold" alone, and these folds draw nothing. The genetic search draws with searchSeed.'],
      "its options with another strategy": [{ strategy: undefined }, 'INVALID_OPTION : populationSize is an option of strategy "genetic" alone; this search is "forward".'],
    };
    for (const [name, [more, words]] of Object.entries(refused)) {
      const said = await refusal(() => run(more));
      check(`genetic, ${name}: refused`, said.startsWith(words), said);
    }
  }

  {
    const plain = { width: 10, components: [1, 2], folds: 4, refit: false };
    const [given, none] = [await pw.intervalPLSSearch(study, { ...plain, scoring: null }), await pw.intervalPLSSearch(study, plain)];
    check("scoring: null is the default, as null is of the other options", given.scoring === "rmse" && given.bestScore === none.bestScore);
  }

  // One window as wide as the spectrum is the pipeline without it.
  await onSplits(async ([template], data, options) => {
    const steps = template.steps.slice(0, -1);
    const found = await pw.intervalPLSSearch(data, { width: p, components: template.steps.at(-1).components, steps, ...options });
    const { score, pooledScore, meanScore } = found.results[0];
    return { ...found, bestCV: { ...found.bestCV, score, pooledScore, meanScore } };
  }, (template, data) => data === study && template.steps?.at(-1).op === "pls1" && template.steps[0].op !== "FoldPLSSelector");

  // The windows as steps of a grid, with a function too.
  const windows = pw.intervalSteps(study, { width: 10 });
  const asGrid = (options) => pw.gridSearch(({ window, components }) => P(pw.msc(), windows[window], pw.pls({ components })), windows.flatMap((_, window) => [1, 2, 3].map((components) => ({ window, components }))), study, options);
  for (const [name, splits] of Object.entries(DESIGNS)) {
    const [found, listed] = [await pw.intervalPLSSearch(study, { width: 10, components: [1, 2, 3], steps: [pw.msc()], splits, weights }), await asGrid({ splits, weights })];
    within(`${name}: gridSearch() over intervalSteps()`, Math.max(apart(found.results.map((r) => r.score), listed.results.map((r) => r.score)), apart(heldOf(found), heldOf(listed))), 1e-12);
    check(`${name}: ... which chooses the same`, found.bestInterval === listed.bestParameters.window && found.bestComponents === listed.bestParameters.components && found.bestEstimator.steps.length === 3);
  }
  // A weight of 2 is the row held out twice over.
  {
    const { bestCV, bestScore } = await pw.intervalPLSSearch(study, { width: 10, components: 2, splits: DESIGNS.repeats, weights });
    const twice = bestCV.pooledSampleIndices.flatMap((i, k) => Array(weights[i]).fill([study.y[i], bestCV.pooledPredictions.values[k]]));
    within("whole weights are rows held out as often", Math.abs(bestScore - Math.sqrt(mean2(twice.map(([y]) => y), twice.map(([, v]) => v)))), 1e-12);
    const under = await pw.intervalPLSSearch(study, { width: 10, components: 2, splits: DESIGNS.repeats, sampleWeights: weights });
    check("sampleWeights is the same option", under.bestScore === bestScore);
  }

  for (const [which, search] of both.entries()) {
    const name = ["intervalPLSSearch()", "multiIntervalPLSSearch()"][which];
    const run = (options, data = study) => search(data, { width: 10, components: [1, 2], ...recipes, ...options });
    // Folds given as splits, and as names.
    const design = await pw.makeSplits(study, { numFolds: 4, seed: 11 });
    const [ids, list] = [await run({ foldIds: design.foldIds }), await run({ splits: design })];
    const { numSplits, splits: _s, testCounts: _c, isPartition, bestCV: { splitPredictions, pooledPredictions, pooledSampleIndices, splits: _t, testCounts: _d, isPartition: _p, ...bestCV }, ...rest } = list;
    check(`${name}: folds given as splits give what their fold ids give, bit for bit`, textOf({ ...rest, bestCV }) === textOf(ids) && isPartition && numSplits === 4 && splitPredictions.length === 4);
    const spread = await run({ foldIds: folds.foldIds.map((f) => 10 * f + 3) });
    const plain = await run(folds);
    check(`${name}: numbers in foldIds come back as they were given`, alike(spread.foldIds, folds.foldIds.map((f) => 10 * f + 3)) && spread.numFolds === 4 && Object.is(spread.bestScore, plain.bestScore));
    const byName = await run({ foldIds: folds.foldIds.map((f) => `fold ${f}`), groups: folds.foldIds });
    check(`${name}: names are the folds of these names`, textOf(byName) === textOf(plain));
    // Whole groups.
    const whole = await pw.makeSplits(grouped, { method: "group", numFolds: 3, groups: true, numRepeats: 2 });
    check(`${name}: whole groups held out twice: taken, without a warning`, !(await run({ splits: whole, groups: true }, grouped)).warnings.length);
    check(`${name}: splits that cut the dataset's groups, not asked for: a warning`, (await run({ splits: DESIGNS["hold-outs"] }, grouped)).warnings.some((text) => /^3 of 3 splits put rows of one Lot/.test(text)));
    // Weights.
    const none = all.map((i) => (i === 7 || i === 8 ? 0 : 1));
    const early = all.slice(0, 20);
    const unweighed = [{ trainIndices: early.slice(9), testIndices: [7, 8] }, { trainIndices: early, testIndices: [20, 21] }];
    const pooled = await run({ splits: unweighed, weights: none });
    check(`${name}: a split without weight: NaN beside a pooled score`, Number.isNaN(pooled.bestCV.foldScores[0]) && Number.isFinite(pooled.bestScore) && pooled.results.every((r) => Number.isNaN(r.meanScore)));
    // Time, one split, and a list whose rows are few.
    const shortest = await run({ components: [2, 7], splits: [{ trainIndices: all.slice(0, 6), testIndices: [7, 8] }, { trainIndices: early, testIndices: [20] }] });
    check(`${name}: a count above the shortest training list fails alone`, shortest.results.every((r) => (r.components === 7 ? r.errorId === "patworks:regression:TooManyComponents" : r.status === "passed")));
    check(`${name}: one split is enough`, (await run({ splits: [{ trainIndices: early, testIndices: [30, 21] }] })).bestCV.pooledPredictions.ids.join() === "S31,S22");
    // A flat spectrum in no list, and in one: only MSC behind a filter finds it in its fold.
    const flat = new pw.Dataset({ ...study, X: study.X.map((v, k) => (Math.floor(k / p) === 3 ? 1 : v)) });
    const late = [{ trainIndices: all.slice(10, 30), testIndices: [31, 30] }];
    check(`${name}: a flat spectrum in no list stops nothing`, (await run({ splits: late, refit: false }, flat)).results.every((r) => r.status === "passed"));
    const all36 = await refusal(() => run({ splits: late }, flat));
    check(`${name}: ... but the fit on all rows, which says so`, /^FLAT_SPECTRUM .*the best cannot be fitted on all samples: .*S4.* refit: false\.$/.test(all36), all36);
    const behind = { splits: [...late, { trainIndices: all.slice(10, 30), testIndices: [3] }], preprocessingCandidates: [[], [pw.savgol({ window: 5, polyOrder: 2 }), pw.msc()]], refit: false };
    const told = (await run(behind, flat)).results.filter((r) => r.status === "failed");
    check(`${name}: ... recorded by its number among all rows`, told.length > 0 && told.every((r) => /row 3 \(0-based\)/.test(r.errorMessage)), told[0]?.errorMessage);
    const named = await refusal(() => run({ ...behind, errorAction: "error" }, flat));
    check(`${name}: ... and by its name in an error`, /^FLAT_SPECTRUM .*S4/.test(named), named);
    // More fitted rows than fit in memory.
    const many = { splits: Array.from({ length: 11700 }, (_, k) => ({ trainIndices: all.filter((i) => i !== k % n), testIndices: [k % n] })), components: 1, width: p, maxIntervals: 1, refit: false };
    if (!which) delete many.maxIntervals;
    const budget = await refusal(() => run({ ...many, preprocessingCandidates: [[pw.msc()]] }));
    check(`${name}: more than 2^24 values of fitted rows are refused`, /^BUDGET_EXCEEDED .*11700 splits.* 16848000 .* 16777216 /.test(budget), budget);

    const refused = {
      "splits and folds": [{ splits: DESIGNS.time, folds: 5 }, "INVALID_SPLIT patworks:modelSelection:AmbiguousSplits: "],
      "splits and fold ids": [{ splits: DESIGNS.time, ...folds }, "INVALID_SPLIT patworks:modelSelection:AmbiguousSplits: "],
      "a row on both sides": [{ splits: [{ trainIndices: [0, 1, 2], testIndices: [2] }] }, "INVALID_SPLIT patworks:modelSelection:InvalidSplits: "],
      "repeats as fold ids": [{ foldIds: await pw.makeSplits(study, { numRepeats: 2 }) }, "INVALID_SPLIT patworks:modelSelection:InvalidSplits: "],
      "one fold by name": [{ foldIds: all.map(() => "a") }, "INVALID_SPLIT patworks:modelSelection:InvalidFolds: "],
      "a fold of half a number": [{ foldIds: all.map((i) => i / 2) }, "INVALID_SPLIT : foldIds must hold one whole number"],
      "groups cut by splits": [{ splits: DESIGNS.time, groups: all.map((i) => i % 5) }, "GROUP_LEAKAGE patworks:modelSelection:GroupLeakage: Split 1 "],
      "groups cut by folds": [{ ...folds, groups: lots }, "GROUP_LEAKAGE patworks:modelSelection:GroupLeakage: Split 1 "],
      "too few weights": [{ ...folds, weights: [1, 2] }, "INVALID_OPTION patworks:modelSelection:InvalidWeights: "],
      "weights twice": [{ ...folds, weights, sampleWeights: weights }, "INVALID_OPTION "],
      "a split without weight, by the mean": [{ splits: unweighed, weights: none, aggregation: "mean-fold", errorAction: "error" }, "INVALID_OPTION patworks:modelSelection:InvalidWeights: "],
      "no weight on what is held out": [{ splits: late, weights: all.map((i) => (i < 3 ? 1 : 0)), errorAction: "error" }, "INVALID_OPTION patworks:metrics:InvalidWeights: "],
      "a function that scores": [{ ...folds, scoring: mae, direction: "minimize" }, "INVALID_OPTION : scoring of "],
    };
    for (const [what, [options, words]] of Object.entries(refused)) {
      const said = await refusal(() => run(options));
      check(`${name}, ${what}: refused`, said.startsWith(words), said);
    }
    // Inside a nested validation, with inner folds and with inner splits.
    for (const inner of [{}, { method: "holdout", numRepeats: 2 }, { method: "time", initialTrainSize: 12, testSize: 4, folds: 2 }]) {
      const nested = await pw.nestedValidate((train, options) => run(options, train), study, { ...folds, inner });
      check(`${name}: chosen again in every outer fold, inner ${inner.method ?? "folds"}`, Number.isFinite(nested.score) && nested.outerFolds.every((fold) => (inner.method ? fold.search.numSplits === 2 && fold.innerFoldIds === null : fold.search.foldIds.length === fold.innerFoldIds.length)));
    }
  }
}

console.log("\nThe screens on splits\n");
{
  const stages = { scatter: [null, pw.snv(), pw.msc()] };
  const kinds = {
    values: [pw.screenPLS, ["rmsec", "rmsecv", "ratio", "r2Cal", "r2CV", "biasCV", "sepCV", "slopeCV", "syxCV"], "rmsecv", { rmsecvTolerance: "1se" }, "lowest-rmsecv", "rmsecvLimit"],
    classes: [pw.screenPLSDA, ["rmsec", "rmsecv", "ratio", "errorRateCal", "errorRateCV", "balancedErrorCV"], "balancedErrorCV", { errorTolerance: "1se" }, "lowest-error", "errorLimit"],
  };

  // PATworks' test: two repeats of three folds, each response by itself, then both together as there.
  const t = upstream.screen;
  const each = [];
  for (const [k, y] of t.Y.entries()) {
    const d = small(t.X, { y: Float64Array.from(y) });
    const r = await pw.screenPLS({ a: [null, pw.meanCenter()] }, t.components, d, { splits: t.splits, refit: false });
    // As many components as variables: least squares with an intercept on every training set.
    const line = (rows) => {
      const A = rows.map((i) => [1, ...t.X[i]]);
      const M = A[0].map((_, a) => [...A[0].map((_, b) => A.reduce((sum, row) => sum + row[a] * row[b], 0)), A.reduce((sum, row, j) => sum + row[a] * y[rows[j]], 0)]);
      for (let a = 0; a < 4; a++) {
        const top = M.slice(a).reduce((best, _, j) => (Math.abs(M[a + j][a]) > Math.abs(M[best][a]) ? a + j : best), a);
        [M[a], M[top]] = [M[top], M[a]];
        for (let b = 0; b < 4; b++) if (b !== a) M[b] = ((f) => M[b].map((v, c) => v - f * M[a][c]))(M[b][a] / M[a][a]);
      }
      return (i) => [1, ...t.X[i]].reduce((sum, v, a) => sum + (v * M[a][4]) / M[a][a], 0);
    };
    const held = t.splits.flatMap(({ trainIndices, testIndices }) => testIndices.map(line(trainIndices)));
    const order = t.splits.flatMap((s) => s.testIndices);
    const expected = Math.sqrt(mean2(order.map((i) => y[i]), held));
    const own = Math.sqrt(mean2(y, y.map((_, i) => i).map(line(y.map((_, i) => i)))));
    const full = r.models.filter((m) => m.numComponents === 3);
    within(`screenPLSPoolsEveryRepeatOfARepeatedDesign, response ${k + 1}: RMSECV over all 24, RMSEC`, Math.max(...full.map((m) => Math.max(Math.abs(m.rmsecv / expected - 1), Math.abs(m.rmsec / own - 1)))), t.relativeWithin);
    const last = Array(12).fill(NaN);
    order.slice(12).forEach((row, j) => (last[row] = held[12 + j]));
    within("... and in the elite pool each row's last prediction", apart(r.elitePool.outOfFoldPredictions[r.elitePool.modelIds.indexOf(full[0].modelId)], last), t.relativeWithin);
    each.push({ expected, own, last });
  }
  {
    const d = small(t.X, { Y: Float64Array.from(t.X.flatMap((_, i) => t.Y.map((y) => y[i]))), responseNames: ["y1", "y2"] });
    const r = await pw.screenPLS({ a: [null, pw.meanCenter()] }, t.components, d, { splits: t.splits, refit: false });
    const full = r.models.filter((m) => m.numComponents === 3);
    const [cv, cal] = ["expected", "own"].map((key) => (each[0][key] + each[1][key]) / 2);
    check("screenPLSPoolsEveryRepeatOfARepeatedDesign, both responses: four models, all passed", r.models.length === 4 && full.length === 2 && r.models.every((m) => m.status === "passed"));
    within("... RMSECV and RMSEC are the means over the two", Math.max(...full.map((m) => Math.max(Math.abs(m.rmsecv / cv - 1), Math.abs(m.rmsec / cal - 1)))), t.relativeWithin);
    within("... and in the elite pool a row of two for each sample, from the last repeat", apart(r.elitePool.outOfFoldPredictions[r.elitePool.modelIds.indexOf(full[0].modelId)], each[0].last.flatMap((v, i) => [v, each[1].last[i]])), t.relativeWithin);
  }

  for (const [name, { splits, testCounts, screens }] of Object.entries(reference.designs)) {
    for (const [kind, [screen, columns, , oneSE, lowest, limitKey]] of Object.entries(kinds)) {
      const e = screens[kind];
      const run = (options) => screen(stages, reference.components, study, { splits, topK: 12, refit: false, ...options });
      const plain = await run(oneSE);
      let worst = 0;
      for (const [r, expected] of [[plain, e.models], [await run({ weights: reference.weights }), e.weighted]]) {
        for (const [i, m] of r.models.entries()) for (const key of columns) if (key in expected[i]) worst = Math.max(worst, Math.abs(m[key] - expected[i][key]) / Math.max(1, Math.abs(expected[i][key])));
      }
      within(`${name}, ${screen.name}(): ${2 * 12 * columns.length} statistics in NumPy, with weights too`, worst, 1e-11);
      let same = true;
      for (const [r, expected] of [[plain, e.oneSE], [await run({ ...oneSE, weights: reference.weights }), e.weightedOneSE], [await run({ choose: lowest }), e.lowest]]) {
        same &&= alike(r.models.map((m) => m.rank), expected.rank) && Math.abs(r.thresholds[limitKey] - expected.limit) < 1e-11 && alike(r.models.flatMap((m) => (m.inSweetSpot ? [m.modelId] : [])), [...expected.sweet].sort((a, b) => a - b));
      }
      check(`${name}, ${screen.name}(): the ranks and the sweet spot, by one standard error of the splits too`, same);
      let off = 0;
      for (const [at, id] of plain.elitePool.modelIds.entries()) {
        const [got, wanted] = [Array.from(plain.elitePool.outOfFoldPredictions[at]), e.models[id].held];
        off = Math.max(off, kind === "values" ? apart(got, wanted.map((v) => v ?? NaN)) : Number(!alike(got, wanted)));
      }
      check(`${name}, ${screen.name}(): what every row was given last, and nothing for a row that was not held out`, off <= 1e-11 && plain.elitePool.modelIds.length === 12, `${off}`);
      check(`${name}, ${screen.name}(): the design in the result`, plain.method === "splits" && plain.foldIds === null && plain.numSplits === splits.length && alike(plain.testCounts, testCounts) && !plain.isPartition && plain.splits.length === splits.length);

      // The grid of the same candidates, which fits each with its own number of components, and the search over components.
      const factory = ({ step, k }) => P(...(stages.scatter[step] ? [stages.scatter[step]] : []), kind === "values" ? pw.pls({ components: k }) : pw.plsda({ components: k }));
      const grid = await pw.gridSearch(factory, [0, 1, 2].flatMap((step) => reference.components.map((k) => ({ step, k }))), study, { splits, refit: false, scoring: kind === "values" ? "rmse" : "balancedAccuracy" });
      within(`${name}, ${screen.name}(): the scores of gridSearch()`, apart(plain.models.map((m) => (kind === "values" ? m.rmsecv : 1 - m.balancedErrorCV)), grid.results.map((r) => r.score)), 1e-12);
    }
  }

  for (const [kind, [screen, , score, oneSE]] of Object.entries(kinds)) {
    const name = `${screen.name}()`;
    const run = (options, d = study, given = stages) => screen(given, [1, 2, 3], d, { topK: 9, refit: false, ...options });
    // Folds given as splits.
    const design = await pw.makeSplits(study, { method: "stratified", numFolds: 4, seed: 11, labels: study.classes });
    const [ids, { splits: _s, testCounts, isPartition, numSplits, ...list }] = [await run({ foldIds: design.foldIds }), await run({ splits: design })];
    check(`${name}: folds given as splits give what their fold ids give, bit for bit`, textOf(list) === textOf(ids) && isPartition && numSplits === 4 && testCounts.every((c) => c === 1));
    // Each repeat by itself, and steps that learn from the references or read groups.
    const twice = await pw.makeSplits(study, { method: "kfold", numFolds: 4, numRepeats: 2, seed: 5 });
    const steps = { a: kind === "values" ? [null, pw.msc(), pw.foldPLSSelector({ method: "vip", threshold: 0.8 }), pw.osc({ numComponents: 1 })] : [null, pw.msc(), pw.spaSelector({ numVariables: 12 })] };
    const both = await run({ splits: twice }, study, steps);
    const halves = [await run({ splits: twice.splits.slice(0, 4) }, study, steps), await run({ splits: twice.splits.slice(4) }, study, steps)];
    const together = (i) => (kind === "values" ? Math.sqrt(halves.reduce((sum, h) => sum + h.models[i].rmsecv ** 2, 0) / 2) : halves.reduce((sum, h) => sum + h.models[i].balancedErrorCV, 0) / 2);
    within(`${name}: two repeats are both of them together`, apart(both.models.map((m) => m[score]), both.models.map((_, i) => together(i))), 1e-12);
    const at = (r, id) => r.elitePool.outOfFoldPredictions[r.elitePool.modelIds.indexOf(id)];
    const seen = both.elitePool.modelIds.filter((id) => halves[1].elitePool.modelIds.includes(id));
    check(`${name}: ... and the elite pool has the second, bit for bit`, seen.length > 3 && seen.every((id) => alike(Array.from(at(both, id)), Array.from(at(halves[1], id)))));
    // Rows outside a split do not reach it.
    const early = [{ trainIndices: all.slice(3, 27), testIndices: [30, 28] }];
    const other = new pw.Dataset({ ...study, y: study.y.map((v, i) => (i < 27 && i > 2 ? v : v + 5)), classes: study.classes.map((c, i) => (i < 27 && i > 2 ? c : "a")) });
    const [one, moved] = [await run({ splits: early }, study, steps), await run({ splits: early }, other, steps)];
    const shared = one.elitePool.modelIds.filter((id) => moved.elitePool.modelIds.includes(id));
    check(`${name}: one split is enough, and the references of the others do not reach it`, one.numSplits === 1 && shared.length > 1 && shared.every((id) => alike(Array.from(at(one, id)), Array.from(at(moved, id)))) && one.models[0].status === "passed");
    // More fitted rows than are kept: the steps are fitted a second time.
    const long = { splits: Array.from({ length: 200 }, (_, k) => ({ trainIndices: all.filter((i) => i !== k % n), testIndices: [k % n] })) };
    const wide = new pw.Dataset({ ...study, axis: Float64Array.from({ length: 61 * p }, (_, j) => j), X: Float64Array.from({ length: 61 * p * n }, (_, at) => study.X[Math.floor(at / (61 * p)) * p + (at % p)]) });
    const many = (count) => run({ splits: long.splits.slice(0, count) }, wide, { a: [pw.msc()] });
    const [little, much] = [await many(180), await many(200)];
    const held = (r) => Array.from(at(r, r.models[0].modelId));
    check(`${name}: beyond 2^24 fitted values the same numbers (${200 * n * 61 * p} of them)`, 180 * n * 61 * p < 2 ** 24 && 200 * n * 61 * p > 2 ** 24 && alike(held(much), held(little)) && much.models.every((m) => m.status === "passed"));
    // Groups, time and what is refused.
    const whole = await pw.makeSplits(grouped, { method: "group", numFolds: 3, groups: true, numRepeats: 2 });
    check(`${name}: whole groups held out twice: taken, without a warning`, !(await run({ splits: whole, groups: true }, grouped)).warnings.length);
    check(`${name}: splits that cut the dataset's groups, not asked for: a warning`, (await run({ splits: DESIGNS["hold-outs"] }, grouped)).warnings.some((text) => /^3 of 3 splits put rows of one Lot/.test(text)));
    const short = [{ trainIndices: [0, 1, 2, 5, 6, 9], testIndices: [7, 8] }, { trainIndices: all.slice(0, 30), testIndices: [31, 33, 35] }];
    const few = await screen({ a: [null] }, [2, 7], study, { splits: short, refit: false });
    check(`${name}: a count above the shortest training list fails alone`, few.models[0].status === "passed" && few.models[1].errorId === "patworks:regression:TooManyComponents");
    const refused = {
      "splits and folds": [{ splits: DESIGNS.time, folds: 5 }, "INVALID_SPLIT patworks:modelSelection:AmbiguousSplits: "],
      "splits and splitSeed": [{ splits: DESIGNS.time, splitSeed: 5 }, "INVALID_SPLIT patworks:modelSelection:AmbiguousSplits: Supply Splits or FoldIDs and the split options (splitSeed)"],
      "a row on both sides": [{ splits: [{ trainIndices: [0, 1, 2], testIndices: [2] }] }, "INVALID_SPLIT patworks:modelSelection:InvalidSplits: "],
      "groups cut by splits": [{ splits: DESIGNS.time, groups: all.map((i) => i % 5) }, "GROUP_LEAKAGE patworks:modelSelection:GroupLeakage: Split 1 "],
      "a standard error of one split": [{ splits: early, ...oneSE }, "INVALID_SPLIT patworks:modelSelection:TooFewFolds: "],
    };
    for (const [what, [options, words]] of Object.entries(refused)) {
      const said = await refusal(() => run(options));
      check(`${name}, ${what}: refused`, said.startsWith(words), said);
    }
    const nested = await pw.nestedValidate((train, options) => screen({ a: [null, pw.snv()] }, [1, 2], train, options), study, { ...folds, inner: { method: "holdout", numRepeats: 3 } });
    check(`${name}: chosen again in every outer fold, on hold-outs inside`, Number.isFinite(nested.score) && nested.outerFolds.every((fold) => fold.search.numSplits === 3));
  }
  // A window in time that lacks a class.
  const byClass = all.slice().sort((a, b) => study.classes[a].localeCompare(study.classes[b]));
  const lacks = await refusal(() => pw.screenPLSDA(stages, [1], study, { splits: [{ trainIndices: byClass.slice(0, 20), testIndices: byClass.slice(20, 28) }], errorAction: "error" }));
  check("screenPLSDA(): a training list without one of the classes fails, and says which split", /^SCREEN_FAILED patworks:modelSelection:MissingTrainingClass: .*[Ss]plit 1 of 1: A training set lacks 1 of the 3 classes/.test(lacks), lacks);
}

console.log("\nthe fit on all rows, and what is said of these functions\n");
{
  // A flat spectrum in no list stops no candidate, but the fit on all rows.
  const flat = new pw.Dataset({ ...study, X: study.X.map((v, k) => (Math.floor(k / p) === 3 ? 1 : v)) });
  const splits = [{ trainIndices: all.slice(10, 30), testIndices: all.slice(30) }];
  const two = { "gridSearch(), values": (options) => pw.gridSearch(({ k }) => P(pw.snv(), pw.pls({ components: k })), { k: [1, 2] }, flat, options), "gridSearch(), classes": (options) => pw.gridSearch(({ k }) => P(pw.snv(), pw.knn({ neighbors: k })), { k: [1, 3] }, flat, options), "randomSearch()": (options) => pw.randomSearch(({ k }) => P(pw.snv(), pw.knn({ neighbors: k })), { k: [1, 3] }, flat, options), "plsPathSearch()": (options) => pw.plsPathSearch([[pw.snv()]], [1, 2], flat, options) };
  for (const [name, search] of Object.entries(two)) {
    const said = await refusal(() => search({ splits }));
    check(`${name}: a sample in no split that the fit on all rows cannot take: said of that fit, with the ways out`, /^FLAT_SPECTRUM .*the best cannot be fitted on all samples: .*S4.* takes the 10 samples in none of the splits too\. .*refit: false\.$/.test(said), said);
    check("... and with refit: false there is the result", (await search({ splits, refit: false })).bestEstimator === null);
  }

  // A design without fold ids is sent to what takes it.
  const often = await pw.makeSplits(study, { numRepeats: 2 });
  const sent = await refusal(() => pw.crossValidate(LABELLING.knn(), study, { foldIds: often }));
  check("a design of repeats given as foldIds: every function that takes it as splits is named", ["crossValidate", "gridSearch", "randomSearch", "plsPathSearch", "plsdaPathSearch", "nestedValidate", "permutationTest"].every((name) => sent.includes(name)) && sent.includes("the interval searches"), sent);

  // The Library sends a study of classes alone to them, and none without either.
  const { whyNot } = await import("../web/example-setup.js");
  const entries = JSON.parse(readFileSync(`${root}web/library-list.json`, "utf8"));
  const list = Array.isArray(entries) ? entries : Object.values(entries).find(Array.isArray);
  const screen = (d) => ({ cal: () => d });
  const bare = new pw.Dataset({ ...study, y: study.y.map(() => NaN) });
  for (const name of ["crossValidate", "gridSearch"]) {
    const { need } = list.find((entry) => entry.n === name);
    check(`the Library: ${name}() needs reference values or classes`, whyNot(need, screen(bare)) === "" && whyNot(need, screen(new pw.Dataset({ ...study, classes: null, className: null }))) === "" && whyNot(need, screen(new pw.Dataset({ ...bare, classes: null, className: null }))).startsWith("The study on screen has neither"), need);
  }

  // What the texts said before the searches took classifiers, here or in a family of its own.
  for (const file of ["README.md", "docs/PORTING.md", "docs/library/trees.md", "docs/library/svm.md"].filter((name) => existsSync(`${root}${name}`))) {
    const found = readFileSync(`${root}${file}`, "utf8").replace(/\s+/g, " ").match(/.{0,80}(?:take regression models only|take no classifier|refuse the classifier pipelines|refit pls\/pcr\/mlr candidates).{0,60}/g) ?? [];
    check(`${file}: nothing says that the searches take no classifiers`, !found.length, found.join("\n         "));
  }
}

console.log(`\n(${((performance.now() - t0) / 1000).toFixed(1)} s)`);
console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks of the searches passed");
process.exit(failures ? 1 : 0);
