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

console.log(`\n(${((performance.now() - t0) / 1000).toFixed(1)} s)`);
console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks of the searches passed");
process.exit(failures ? 1 : 0);
