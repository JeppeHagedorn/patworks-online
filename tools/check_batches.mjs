#!/usr/bin/env node
// Batches in the page (web/batches.js, csv.js readBatchTable, and analysis.js
// analyze() with folds, batches and a scoring unit handed to it):
//   - the three scores: a case worked out by hand, its larger batch
//     duplicated, and pw.evaluate(..., { by: "group" }), another
//     implementation, for every curve analyze() gives;
//   - the number of components each unit chooses on beer with made-up batches;
//   - whole-batch folds against pw.makeSplits, on random designs;
//   - which batches a split divides, or puts in calibration and test;
//   - the split map (web/batch-card.js mapLayout, batches.js batchTable)
//     against the role of every row in every fold, on random designs;
//   - labels from a table, a pattern (hostile ones in linear time) and runs;
//   - the van der Voet rule on equal-batch errors: what it tests is the
//     difference of the equal-batch mean squared errors;
//   - the comparison of preprocessing and models (Compare) in each unit: the
//     curves, counts and van der Voet choice of analyze(), and of
//     pw.crossValidate with a row's weight 1 / (rows of its batch);
//   - the readers name the columns that could hold the batches;
//   - analyze() without batches: the same bits whether the folds are named or
//     handed over, no new field, and the beer RMSEP.
//
//   node tools/check_batches.mjs
//
// Tolerances. Scores against pw.evaluate: 1e-12 relative (the same errors
// summed in another order). Counts, folds, labels, p-values: exact.
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { analyze, compareCandidate, curveVanDerVoet, candidateCurve, leaderboard, studyFromDataset } from "../web/analysis.js";
import { BATCH_UNITS, batchCodes, batchDigest, batchScores, batchSummary, batchTable, batchesFromPattern, batchesFromRuns, batchesFromTable, bestByUnit, digest32, equalBatchScales, errorsOf, leakedBatches, sharedBatches, suggestPattern, wholeBatchFolds } from "../web/batches.js";
import { mapLayout } from "../web/batch-card.js";
import { readBatchTable, readReferenceTable, readSpectraCsv } from "../web/csv.js";
import { extra, start as wasm } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail !== "" ? `\n         ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Every number of a value, for a comparison bit by bit. */
const bits = (value) => JSON.stringify(value, (key, v) => (key === "timings" || key === "settings" ? undefined : ArrayBuffer.isView(v) ? [v.constructor.name, ...Array.from(v, (x) => (Object.is(x, -0) ? "-0" : String(x)))] : v));
const rel = (a, b) => (a === b ? 0 : Math.abs(a - b) / Math.abs(b));
const refusal = (run) => {
  try {
    return `no error: ${JSON.stringify(run())}`;
  } catch (error) {
    return error.message;
  }
};
const refused = (what, run, pattern) => {
  const message = refusal(run);
  check(`refused: ${what}`, pattern.test(message) && !message.startsWith("no error"), message);
};
/** Batches B1, B2, ... of these sizes, one after another. */
const inRuns = (sizes) => sizes.flatMap((size, b) => Array(size).fill(`B${b + 1}`));
const withBatches = (data, groups) => new pw.Dataset({ ...data, groups, groupName: "batch" });
/** Park and Miller's generator: the same designs on every run. */
let seed = 1;
const random = (below) => (seed = (seed * 48271) % 2147483647) % below;

console.log("The three scores");
{
  const three = (errors, labels) => {
    const s = batchScores(errors, labels);
    return [s.batch, s.row, s.mean];
  };
  // Handoff appendix A1, item 5: errors 0 | 2, 2, 2. MSE 0 and 4; RMSE 0 and 2.
  const close = (a, b) => a.every((v, k) => Math.abs(v - b[k]) <= 1e-15);
  check("errors [0] and [2, 2, 2]: sqrt(2), sqrt(3), 1 (batch, row, mean)", close(three([0, 2, 2, 2], ["A", "B", "B", "B"]), [Math.SQRT2, Math.sqrt(3), 1]), three([0, 2, 2, 2], ["A", "B", "B", "B"]));
  check("the larger batch duplicated: only every row equal moves (1.8516)", close(three([0, 2, 2, 2, 2, 2, 2], [..."ABBBBBB"]), [Math.SQRT2, Math.sqrt(24 / 7), 1]), three([0, 2, 2, 2, 2, 2, 2], [..."ABBBBBB"]));
  check("rows of a batch need not be neighbours; codes do as well as names", same(three([2, 0, 2, 2], ["B", "A", "B", "B"]), three([2, 0, 2, 2], Uint32Array.of(0, 1, 0, 0))));
  const tiny = three([3e-200, 4e-200], ["a", "b"]);
  const huge = three([3e200, 4e200], ["a", "b"]);
  check("errors of 1e-200 and 1e200 neither vanish nor overflow", rel(tiny[0], Math.sqrt(12.5) * 1e-200) < 1e-15 && rel(huge[1], Math.sqrt(12.5) * 1e200) < 1e-15 && rel(huge[2], 3.5e200) < 1e-15, [tiny, huge]);
  check("no errors at all: 0; no rows: NaN", same(three([0, 0], ["a", "b"]), [0, 0, 0]) && three([], []).every(Number.isNaN));
  check("ties go to fewer components; each unit has its own count", same(bestByUnit({ batch: [3, 1, 1], row: [2, 2, 2], mean: [3, 2, 1] }), { batch: 2, row: 1, mean: 3 }));
  refused("errors and labels of different lengths", () => batchScores([1, 2], ["a"]), /2 errors for 1 batch labels/);
}

console.log("\nWhole-batch folds against pw.makeSplits (the engine's own whole-group designs)");
{
  let compared = 0;
  const wrong = [];
  for (let trial = 0; trial < 150; trial++) {
    const count = 2 + random(25);
    const rows = count + random(60);
    const labels = Array.from({ length: rows }, (_, i) => `b${i < count ? i : random(count)}`);
    for (let i = rows - 1; i > 0; i--) {
      const j = random(i + 1);
      [labels[i], labels[j]] = [labels[j], labels[i]];
    }
    const data = new pw.Dataset({ name: "design", axis: Float64Array.of(1), responseName: "y", responseUnit: "", X: new Float64Array(rows), y: new Float64Array(rows), ids: labels.map((_, i) => `r${i}`), roles: labels.map(() => "calibration"), groups: labels, groupName: "b", sourceRows: labels.map((_, i) => i) });
    const numFolds = 2 + random(count - 1);
    for (const method of ["venetian", "contiguous"]) {
      compared++;
      const mine = wholeBatchFolds(wasm, labels, method, numFolds);
      const theirs = (await pw.makeSplits(data, { method, groups: true, numFolds })).foldIds;
      if (!same(Array.from(mine), Array.from(theirs)) || leakedBatches(mine, labels).length) wrong.push([method, count, numFolds]);
    }
  }
  check(`${compared} random venetian and contiguous designs: the same fold for every row, no batch in two folds`, compared === 300 && !wrong.length, wrong.slice(0, 3));
  const data = withBatches(cal, inRuns([2, 3, 5, 10, 20]).reverse());
  const one = wholeBatchFolds(wasm, data.groups, "loo");
  check("one batch at a time: as many folds as batches, numbered by first appearance", same(Array.from(one), Array.from(batchCodes(data.groups).codes)) && new Set(one).size === 5);
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 6 }));
  const [mine, theirs] = [await pw.crossValidate(template, data, { foldIds: one }), await pw.crossValidate(template, data, { method: "groups" })];
  check('... with the predictions of crossValidate({ method: "groups" }), bit for bit', bits(mine.outOfFold) === bits(theirs.outOfFold));
  refused("one batch", () => wholeBatchFolds(wasm, ["a", "a"], "loo"), /at least two batches/);
  refused("more folds than batches", () => wholeBatchFolds(wasm, ["a", "b", "c"], "venetian", 4), /3 batches make 2 to 3 folds, not 4/);
  refused("shuffled batches, which pw.makeSplits makes", () => wholeBatchFolds(wasm, ["a", "b"], "kfold", 2), /not "kfold"/);
}

console.log("\nBatches on both sides");
{
  const labels = ["a", "a", "b", "b", "c", "c"];
  check("divided over folds: named in order of first appearance", same(leakedBatches([0, 1, 2, 2, 1, 0], labels), ["a", "c"]) && same(leakedBatches([0, 0, 1, 1, 0, 0], labels), []));
  check("excluded rows (fold -1) do not count", same(leakedBatches([0, -1, 1, 1, -1, -1], labels), []));
  check("row-wise venetian folds divide every batch of 5 or more rows of beer", same(leakedBatches(wasm.makeFoldIds(40, "venetian", 5, 1, 0), inRuns([1, 4, 5, 10, 20])), ["B2", "B3", "B4", "B5"]));
  check("calibration and test: the shared ones, once each", same(sharedBatches(["a", "b", "b"], ["c", "b", "a", "b"]), ["b", "a"]) && same(sharedBatches(["a"], ["b"]), []) && same(sharedBatches(["a"], []), []));
  refused("fold ids of another length", () => leakedBatches([0, 1], ["a"]), /2 fold ids for 1/);
}

console.log("\nBatches from a pattern in the sample ids");
{
  const label = (id, pattern) => {
    const r = batchesFromPattern([id], pattern);
    return r.labels ? r.labels[0] : r.unmatched.length ? "unmatched" : "ambiguous";
  };
  const cases = [
    ["Run1-S01-3", "{batch}-*", "Run1"], // {batch} stops at the separator, although *-* could stop at either
    ["Run1-S01-3", "*-{batch}-*", "S01"],
    ["Run1-S01-3", "*-*-{batch}", "3"],
    ["Run12_LotA.2_x", "Run#_{batch}_*", "LotA.2"],
    ["Run12_LotA.2_", "Run#_{batch}_*", "LotA.2"], // * may be nothing
    ["Run_LotA_x", "Run#_{batch}_*", "unmatched"], // # needs a digit
    ["run1-3", "Run#-{batch}", "unmatched"], // capitals count
    ["Batch 7 / 3", "Batch {batch} / #", "7"],
    ["A1", "{batch}", "A1"],
    ["A-1", "{batch}", "unmatched"], // the whole id
    ["", "{batch}", "unmatched"],
    ["ab12", "{batch}#", "ambiguous"], // ab1 + 2, or ab + 12
    ["S12A", "S#{batch}", "ambiguous"],
    ["a-b-a", "*{batch}*", "ambiguous"],
    ["7-7", "*{batch}*", "7"], // two ways, the same batch
    ["7-8", "*{batch}*", "ambiguous"],
    ["Gär\u0061\u0308-1", "{batch}-#", "Gär\u00e4"], // NFC
    ["批次3-01", "{batch}-#", "批次3"],
    [" B7-1 ", "{batch}-#", "B7"],
    ["a+b(1)-B2", "a+b(1)-{batch}", "B2"], // nothing here is a regular expression
    ["a.c-B2", "a?c-{batch}", "unmatched"],
  ];
  const wrong = cases.filter(([id, pattern, want]) => label(id, pattern) !== want.normalize("NFC")).map(([id, pattern, want]) => [id, pattern, want, label(id, pattern)]);
  check(`${cases.length} ids and patterns: the batch, no match, or two ways`, !wrong.length, wrong);
  check("in short: rows, batches, smallest, largest, sizes as met", same(batchSummary(["b", "a", "b"]), { rows: 3, count: 2, smallest: 1, largest: 2, sizes: [["b", 2], ["a", 1]] }));
  const mixed = batchesFromPattern(["B1-1", "x", "B2-1", "y"], "{batch}-#");
  check("ids that do not match are listed, and then there are no labels", mixed.labels === null && same(mixed.unmatched, ["x", "y"]) && same(mixed.ambiguous, []));
  refused("no {batch}", () => batchesFromPattern(["a"], "*-*"), /\{batch\} once.*0 times/);
  refused("{batch} twice", () => batchesFromPattern(["a"], "{batch}-{batch}"), /2 times/);
  refused("other braces", () => batchesFromPattern(["a"], "{Batch}-{batch}"), /Only \{batch\}/);
  refused("four wildcards", () => batchesFromPattern(["a"], "*#*#{batch}"), /At most 3/);
  refused("a pattern of 201 characters", () => batchesFromPattern(["a"], `${"a".repeat(194)}{batch}`), /201 characters/);
  const ids = (...parts) => ["B1", "B1", "B2", "B2"].map((batch, i) => parts.map((part) => (part === "batch" ? batch : part === "n" ? String(i) : part)).join(""));
  const suggested = [ids("batch", "-", "n"), ids("n", "_", "batch"), ids("Run", "n", " ", "batch", " ", "n"), ids("batch", "-S0", "n", "-1"), ids("n"), ids("n", "-x"), ids("batch", "-", "n").concat("odd"), ["a-1", "a-2"], []].map(suggestPattern);
  // (The fourth: the first token, the batch, comes before the last. "0-x", ...: "x" is one batch, "0" to "3" are four of one row.)
  check("a pattern suggested only where it fits every id, with batches of two rows or more", same(suggested, ["{batch}-*", "*_{batch}", "* {batch} *", "{batch}-*", null, null, null, null, null]), suggested);
  // What makes a backtracking matcher hang: 200 000 characters, every wildcard, no match.
  const before = performance.now();
  const hostile = [`${"a1".repeat(100000)}!`, `${"1".repeat(200000)}!`, `${"-".repeat(200000)}`];
  const outcomes = hostile.map((id) => ["*#*{batch}", "*#*{batch}-", "#*#{batch}", `*${"1".repeat(150)}*{batch}*`].map((pattern) => label(id, pattern)));
  const ms = performance.now() - before;
  const none = Array(4).fill("unmatched");
  check("hostile ids of 200 000 characters: 12 answers within 10 s", same(outcomes, [none, ["unmatched", "unmatched", "unmatched", "ambiguous"], none]) && ms < 10000, `${ms.toFixed(0)} ms, ${JSON.stringify(outcomes)}`);
}

console.log("\nBatches from runs of rows");
{
  const rows = Array.from({ length: 7 }, (_, i) => i);
  check("every 3 rows: 3, 3 and the 1 left", same(batchesFromRuns(rows, 3), ["B1", "B1", "B1", "B2", "B2", "B2", "B3"]) && same(batchesFromRuns(rows, "3"), batchesFromRuns(rows, 3)));
  check('lengths "4, 1; 2"', same(batchesFromRuns(rows, "4, 1; 2"), ["B1", "B1", "B1", "B1", "B2", "B3", "B3"]) && same(batchesFromRuns(rows, [4, 1, 2]), batchesFromRuns(rows, "4 1 2")));
  check("rows held in another order keep the file's runs", same(batchesFromRuns([6, 0, 3, 1, 2, 5, 4], 3), ["B3", "B1", "B2", "B1", "B1", "B2", "B2"]));
  // Every fourth row a test row, runs of 5: a batch crosses the split, and is found on both sides.
  const roles = Array.from({ length: 20 }, (_, i) => (i % 4 === 3 ? "test" : "calibration"));
  const labels = batchesFromRuns(roles.map((_, i) => i), 5);
  const side = (role) => labels.filter((_, i) => roles[i] === role);
  check("runs over the whole file cross into the test rows", same(sharedBatches(side("calibration"), side("test")), ["B1", "B2", "B3", "B4"]));
  refused("lengths that do not add up", () => batchesFromRuns(rows, "3, 3"), /add up to 6 rows; the file has 7/);
  refused("a run of 0 rows", () => batchesFromRuns(rows, "0"), /at least one row/);
  refused("a length that is no number", () => batchesFromRuns(rows, "3, x"), /Give the rows per batch/);
  refused("an endless length", () => batchesFromRuns(rows, `${"9".repeat(400)}, 1`), /whole numbers/);
  refused("calibration rows alone", () => batchesFromRuns([0, 1, 3], 2), /every row of the file/);
}

console.log("\nBatches from a table");
{
  const table = readBatchTable("Sample;Batch;moisture\nS1;B1;1,5\nS2;B2;2\nS3;B2;3\nS9;B9;4\n");
  check("id and batch columns by their headers", same(table, { ids: ["S1", "S2", "S3", "S9"], labels: ["B1", "B2", "B2", "B9"], lines: [2, 3, 4, 5], groupName: "Batch" }), table);
  const got = batchesFromTable(["S2", "S1", "S3"], table);
  check("every id found once; the rows for no id here are counted", same(got, { labels: ["B2", "B1", "B2"], unmatched: [], repeated: [], extra: 1 }), got);
  const missing = batchesFromTable(["S1", "S4", "S5"], table);
  check("ids the table does not have are listed, and then there are no labels", missing.labels === null && same(missing.unmatched, ["S4", "S5"]) && missing.extra === 3, missing);
  const twice = readBatchTable("id,batch\nS1,B1\nS1,B2\nS2,B1\nX,B3\nX,B4\n");
  const doubled = batchesFromTable(["S1", "S2"], twice);
  check("an id twice in the table is refused; a repeated id of no row here is not", doubled.labels === null && same(doubled.repeated, ["S1"]) && same(batchesFromTable(["S2"], twice), { labels: ["B1"], unmatched: [], repeated: [], extra: 4 }), doubled);
  check("two ids here that are one to the table are refused", same(batchesFromTable(["\u00e4", "a\u0308"], { ids: ["\u00e4"], labels: ["B1"] }).repeated, ["a\u0308"]));
  const inner = readBatchTable("id,batch\nS 1,B 1\nS  1,B  1\n");
  check("names and ids that differ in inner spaces stay apart", same(batchesFromTable(["S  1", "S 1"], inner), { labels: ["B  1", "B 1"], unmatched: [], repeated: [], extra: 0 }) && same(batchesFromPattern(["B 1-1", "B  1-1"], "B 1-{batch}").unmatched, ["B  1-1"]));
  // A wrong id column can hold one value throughout, in up to 200 000 rows. Time that
  // grows with the square of the rows takes 10 s or more for these; in proportion, 0.1 s.
  const before = performance.now();
  const many = Array(50000).fill("S1");
  const one = batchesFromTable(many, { ids: many, labels: many });
  const ms = performance.now() - before;
  check("one id in 50 000 rows of the table, and here: repeated, within 2 s", one.labels === null && one.repeated.length === 50000 && one.extra === 0 && ms < 2000, `${ms.toFixed(0)} ms`);
  check("the only other column holds the batches, whatever its header", same(readBatchTable("id,role,BatchID\nS1,test,7\n").labels, ["7"]) && same(readBatchTable("id,batch,run\nS1,a,b\n", { group: "run" }).labels, ["b"]));
  const error = (text, options) => {
    try {
      return readBatchTable(text, options);
    } catch (e) {
      return [e.code, e.details?.columns ?? e.details?.line ?? null];
    }
  };
  const errors = [
    ["id,batch,run\nS1,a,b", undefined, ["AMBIGUOUS_GROUP", ["batch", "run"]]],
    ["id,BatchID,moisture\nS1,a,1", undefined, ["AMBIGUOUS_GROUP", ["BatchID", "moisture"]]],
    ["id,batch,batch\nS1,a,b", undefined, ["AMBIGUOUS_GROUP", ["batch", "batch"]]],
    ["id,batch,batch,run\nS1,a,b,c", { group: "batch" }, ["AMBIGUOUS_GROUP", ["batch", "batch"]]],
    ["id,batch\nS1,a", { group: "lot" }, ["UNKNOWN_COLUMN", ["batch"]]],
    ["id,role\nS1,test", undefined, ["NO_BATCH_COLUMN", null]],
    ["batch,run\na,b", undefined, ["NO_ID_COLUMN", null]],
    ["id,sample,batch\na,b,c", undefined, ["AMBIGUOUS_ID", ["id", "sample"]]],
    ["id,batch\nS1,a\nS2,", undefined, ["INVALID_CSV", 3]],
    ["id,batch\n ,a", undefined, ["INVALID_CSV", 2]],
    ["id,batch\nS1", undefined, ["INVALID_CSV", 2]],
    ["id,batch", undefined, ["INVALID_CSV", null]],
    ["id,batch,400,402\nS1,a,1,2", undefined, ["SPECTRA_NOT_TABLE", 2]],
  ];
  const wrong = errors.filter(([text, options, want]) => !same(error(text, options), want)).map(([text, options, want]) => [text, want, error(text, options)]);
  check(`${errors.length} tables that cannot be used: the code, and the columns or the line`, !wrong.length, wrong);
}

console.log("\nThe digest of a design");
{
  const labels = inRuns([2, 3, 5]);
  const renamed = labels.map((name) => ({ B1: "z", B2: "a", B3: "m" })[name]);
  check("digest32 as before (FNV-1a: \"\" 811c9dc5, \"a\" e40c292c)", digest32("") === "811c9dc5" && digest32("a") === "e40c292c");
  check("8 digits, unchanged by renaming", /^[0-9a-f]{8}$/.test(batchDigest(labels)) && batchDigest(labels) === batchDigest(renamed));
  check("changed by one row in another batch, and by the design", batchDigest(labels) !== batchDigest(inRuns([3, 2, 5])) && batchDigest(labels) !== batchDigest(labels, "rows"));
}

/** The page's fit of beer with batches in the calibration rows (test rows: batches T1-T4 of 1, 3, 6 and 10 rows; were they equally large, the units would agree on RMSEP). */
const testLabels = inRuns([1, 3, 6, 10]).map((name) => name.replace("B", "T"));
const base = { first: 0, last: beer.cols, preprocess: "snv", model: "pls", cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: "auto", pcaComponents: 2 };
const beerStudy = studyFromDataset(beer);
function fit(labels, unit, settings = {}, method = "loo", folds = 5) {
  const excluded = settings.excluded ?? [];
  const { codes } = batchCodes([...labels, ...testLabels]);
  const included = labels.filter((_, i) => !excluded.includes(i));
  return analyze(wasm, beerStudy, { ...base, cv: { foldIds: wholeBatchFolds(wasm, included, method, folds) }, batches: { cal: codes.slice(0, labels.length), test: codes.slice(labels.length) }, unit, ...settings }, extra);
}

console.log("\nBeer, SNV, one made-up batch out: the components each unit chooses");
for (const [sizes, row, batch, mean] of [
  [[2, 3, 5, 10, 20], 9, 8, 9],
  [[20, 10, 5, 3, 2], 5, 10, 10],
  [[4, 4, 8, 8, 16], 8, 8, 9],
]) {
  const runs = Object.fromEntries(BATCH_UNITS.map((unit) => [unit, fit(inRuns(sizes), unit)]));
  const chosen = BATCH_UNITS.map((unit) => runs[unit].pls.numComponents);
  const listed = BATCH_UNITS.map((unit) => runs.row.units[unit].best);
  check(`batches of ${sizes.join("/")}: every row ${row}, every batch ${batch}, mean of batches ${mean}`, same(chosen, [batch, row, mean]) && same(listed, chosen) && BATCH_UNITS.every((unit) => runs[unit].cv.best === runs[unit].pls.numComponents), { chosen, listed });
}

console.log("\nanalyze() with batches against pw.evaluate");
{
  const labels = inRuns([20, 10, 5, 3, 2]);
  const data = withBatches(beer, [...labels, ...testLabels]);
  const calibration = data.role("calibration");
  const test = data.role("test");
  const NAME = { batch: "equalGroup", row: "pooled", mean: "meanGroup" };
  let worst = 0;
  const compare = async (rows, values, units, key, k) => {
    const e = (await pw.evaluate(rows, { ids: rows.ids, values }, { by: "group" })).rmseByGroup;
    for (const unit of BATCH_UNITS) worst = Math.max(worst, rel(units[unit][key][k], e[NAME[unit]]));
  };
  for (const model of ["pls", "pcr"]) {
    const r = fit(labels, "batch", { model });
    for (let k = 0; k < r.pls.maxComponents; k++) {
      await compare(calibration, r.cv.outOfFold[k], r.units, "rmsecv", k);
      await compare(calibration, r.pls.fitted[k], r.units, "rmsec", k);
      await compare(test, r.pls.predicted[k], r.units, "rmsep", k);
    }
    // The folds are those of the API's own design.
    const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw[model]({ components: r.pls.maxComponents })), calibration, { method: "groups" });
    check(`${model}: one batch out predicts as crossValidate({ method: "groups" }) (1e-12)`, r.cv.outOfFold.every((values, k) => values.every((v, i) => rel(v, cv.outOfFold[k][i]) <= 1e-12)));
  }
  check(`RMSEC, RMSECV and RMSEP of 1-10 PLS and PCR components in the three units (worst ${worst.toExponential(1)}, 1e-12)`, worst <= 1e-12);
  // Otherwise a score in the wrong unit would pass the comparison above.
  const { units } = fit(labels, "batch");
  const apart = ["rmsec", "rmsecv", "rmsep"].map((key) => Math.min(...["row", "mean"].map((unit) => rel(units[unit][key][3], units.batch[key][3])), rel(units.row[key][3], units.mean[key][3])));
  check("... which differ from each other here by more than 0.1%, far above that tolerance (4 LV)", apart.every((d) => d > 1e-3), apart);

  const [byRow, byBatch, byMean] = ["row", "batch", "mean"].map((unit) => fit(labels, unit, { numComponents: 4 }));
  const shared = ({ cv: { best, ...cv }, ...rest }) => bits({ ...rest, cv });
  check("at one count the unit changes nothing but cv.best", shared(byRow) === shared(byBatch) && shared(byRow) === shared(byMean) && same([byRow, byBatch, byMean].map((r) => r.cv.best), [5, 10, 10]));
  check("cv.rmsec, cv.rmsecv and pls.rmsep are the equal-row curves, bit for bit", byBatch.units.row.rmsec === byBatch.cv.rmsec && byBatch.units.row.rmsecv === byBatch.cv.rmsecv && same(Array.from(byBatch.units.row.rmsep), Array.from(byBatch.pls.rmsep)) && byBatch.pls.stats.crossValidation.rmse === byBatch.cv.rmsecv[3]);
  // One row out of each of the two small batches, and the 5-row batch whole.
  const excluded = [30, 31, 32, 33, 34, 35, 39];
  const kept = labels.filter((_, i) => !excluded.includes(i));
  const less = fit(labels, "batch", { excluded });
  const rows = calibration.select(calibration.ids.filter((_, i) => !excluded.includes(i)));
  const e = (await pw.evaluate(rows, { ids: rows.ids, values: less.cv.outOfFold[2].filter((_, i) => !excluded.includes(i)) }, { by: "group" })).rmseByGroup;
  check("excluded rows, a whole batch among them, are in no score and no fold", e.groups === 4 && rel(less.units.batch.rmsecv[2], e.equalGroup) <= 1e-12 && rel(less.units.mean.rmsecv[2], e.meanGroup) <= 1e-12 && new Set(kept).size === less.cv.numFolds && excluded.every((i) => less.cv.foldIds[i] === -1), e);
  const two = fit(labels, "mean", {}, "venetian", 2);
  const foldRmse = [0, 1].map((f) => Math.sqrt(labels.reduce((s, _, i) => s + (two.cv.foldIds[i] === f ? (two.cv.outOfFold[2][i] - cal.y[i]) ** 2 : 0), 0) / labels.filter((_, i) => two.cv.foldIds[i] === f).length));
  check("with several batches in a fold the mean of batch errors is not the mean over folds", rel(two.units.mean.rmsecv[2], (foldRmse[0] + foldRmse[1]) / 2) > 0.01, [two.units.mean.rmsecv[2], foldRmse]);
  const study = studyFromDataset(data.role("calibration"));
  const { codes } = batchCodes(labels);
  const alone = analyze(wasm, study, { ...base, cv: { foldIds: codes }, batches: { cal: codes, test: [] }, unit: "batch" });
  check("without test rows RMSEP is NaN in every unit", BATCH_UNITS.every((unit) => alone.units[unit].rmsep.length === 10 && alone.units[unit].rmsep.every(Number.isNaN)));

  refused("fold numbers of another length", () => fit(labels, "batch", { cv: { foldIds: [0, 1] } }), /2 fold numbers for 40 calibration rows/);
  refused("a fold without rows", () => fit(labels, "batch", { cv: { foldIds: labels.map((_, i) => (i % 2 ? 2 : 0)) } }), /fold 1 has no rows/);
  refused("a negative fold", () => fit(labels, "batch", { cv: { foldIds: labels.map((_, i) => (i % 2) - 1) } }), /not numbered/);
  refused("one fold", () => fit(labels, "batch", { cv: { foldIds: labels.map(() => 0) } }), /at least two folds/);
  refused("batches of another study", () => fit(labels, "batch", { batches: { cal: codes, test: [] } }), /40 calibration and 0 test rows; the study has 40 and 20/);
  const coded = batchCodes([...labels, ...testLabels]).codes;
  const [calCodes, testCodes] = [Array.from(coded.slice(0, 40)), Array.from(coded.slice(40))];
  refused("batch names where codes belong", () => fit(labels, "batch", { batches: { cal: labels, test: testCodes } }), /calibration row 1 is "B1", not a code/);
  refused("... for the test rows", () => fit(labels, "batch", { batches: { cal: calCodes, test: testLabels } }), /test row 1 is "T1", not a code/);
  for (const [what, code] of [["no code", undefined], ["a missing code", null], ["a number as text", "3"], ["half a code", 1.5], ["a negative code", -1], ["a code past 32 bits", 2 ** 32]]) {
    const messages = [{ cal: calCodes.with(39, code), test: testCodes }, { cal: calCodes, test: testCodes.with(19, code) }].map((batches) => refusal(() => fit(labels, "batch", { batches, excluded: [39] })));
    check(`refused: ${what}, in an excluded calibration row or a test row`, /calibration row 40 is .*not a code/.test(messages[0]) && /test row 20 is .*not a code/.test(messages[1]), messages);
  }
  refused("an unknown unit", () => fit(labels, "batches"), /Unknown scoring unit "batches"/);
  refused("a unit without batches", () => analyze(wasm, beerStudy, { ...base, unit: "row" }), /needs batches/);
}

console.log("\nThe van der Voet rule, every batch equal");
for (const sizes of [[20, 10, 5, 3, 2], [2, 3, 5, 10, 20], [20, 8, 4, 2, 2, 1, 1, 1, 1]]) {
  const labels = inRuns(sizes);
  const r = fit(labels, "batch", { numComponents: "vandervoet" });
  const v = r.cv.vanDerVoet;
  const scale = equalBatchScales(labels);
  const times = (values) => Float64Array.from(values, (value, i) => value * scale[i]);
  let worst = 0;
  const p = [];
  for (let k = 0; k < v.best; k++) {
    const t = await pw.randomizationTest(times(cal.y), times(r.cv.outOfFold[k]), times(r.cv.outOfFold[v.best]), { groups: labels, tail: "left", numPermutations: 1999, seed: 2300 });
    // The test's own statistic is the difference of the equal-batch mean squared errors; in units of the larger of the two.
    const mse = (at) => r.units.batch.rmsecv[at] ** 2;
    worst = Math.max(worst, Math.abs(t.difference - (mse(v.best) - mse(k))) / mse(k));
    p.push(t.pValue);
  }
  const accepted = p.findIndex((value) => value >= 0.05);
  check(
    `batches of ${sizes.join("/")}: from ${v.best + 1} (the lowest) to ${v.components}; the statistic is the equal-batch difference (${worst.toExponential(1)}, 1e-13)`,
    worst <= 1e-13 && v.best + 1 === r.units.batch.best && v.grouped && v.units === sizes.length && v.index === (accepted < 0 ? v.best : accepted) && same(v.pValues, p.slice(0, v.pValues.length)) && r.pls.numComponents === v.components,
    { v, p, worst },
  );
}
{
  const labels = inRuns([20, 8, 4, 2, 2, 1, 1, 1, 1]);
  const study = studyFromDataset(withBatches(beer, [...labels, ...testLabels]));
  const byRow = fit(labels, "row", { numComponents: "vandervoet" }).cv.vanDerVoet;
  const before = analyze(wasm, study, { ...base, cv: { foldIds: wholeBatchFolds(wasm, labels, "loo") }, numComponents: "vandervoet" }, extra).cv.vanDerVoet;
  check("every row equal: the rule as it is for a study with groups", same(byRow, before), [byRow, before]);
  const equal = inRuns(Array(8).fill(5));
  const [batch, row] = ["batch", "row"].map((unit) => fit(equal, unit, { numComponents: "vandervoet" }).cv.vanDerVoet);
  check("batches of one size: the same rule in both units", same(batch, row), [batch, row]);
  const single = cal.ids;
  const alone = fit(single, "batch", { numComponents: "vandervoet" }).cv.vanDerVoet;
  check("every row its own batch: the rule without groups", !alone.grouped && alone.units === 40 && same(alone, fit(single, "row", { numComponents: "vandervoet" }).cv.vanDerVoet), alone);
  refused("the mean of the batches' errors", () => fit(labels, "mean", { numComponents: "vandervoet" }), /no form for the mean/);
}

console.log("\nCompare in the chosen unit");
{
  const labels = inRuns([2, 3, 5, 10, 20]);
  const grouped = withBatches(cal, labels);
  const { codes } = batchCodes(labels);
  const foldIds = Array.from(wholeBatchFolds(wasm, labels, "loo", 5));
  for (const [kind, step] of [["pls", pw.pls({ components: 10, scale: false })], ["pcr", pw.pcr({ components: 10, scale: false, fitIntercept: true })]]) {
    const rows = {};
    for (const unit of BATCH_UNITS) {
      const row = (rows[unit] = await compareCandidate(pw, grouped, [pw.snv()], step, { foldIds }, { unit, codes }));
      const page = fit(labels, unit, { model: kind });
      const worst = Math.max(...["rmsec", "rmsecv"].flatMap((name) => row[name].map((v, k) => rel(v, page.units[unit][name][k]))));
      check(`${kind}, ${unit}: the RMSEC and RMSECV of every count, and the count chosen, are analyze()'s`, row.rmsecv.length === page.units[unit].rmsecv.length && worst <= 1e-9 && row.choices.auto.components === page.pls.numComponents, { worst, lv: [row.choices.auto.components, page.pls.numComponents] });
      check(`${kind}, ${unit}: the three RMSECVs beside the choice, and the unit's own is the one ranked`, BATCH_UNITS.every((name) => rel(row.choices.auto.units[name], page.units[name].rmsecv[page.pls.numComponents - 1]) <= 1e-9) && row.choices.auto.rmsecv === row.choices.auto.units[unit]);
      if (unit === "mean") check(`${kind}, mean: no van der Voet choice, and no rank under that rule`, row.choices.vandervoet === null && same(leaderboard([row], "vandervoet").map((r) => r.rank ?? null), [null]));
      else {
        const voet = fit(labels, unit, { model: kind, numComponents: "vandervoet" });
        check(`${kind}, ${unit}: the van der Voet choice and its p-values are analyze()'s`, row.choices.vandervoet.components === voet.pls.numComponents && same(row.choices.vandervoet.test.pValues, Array.from(voet.cv.vanDerVoet.pValues)), [row.choices.vandervoet, voet.cv.vanDerVoet]);
      }
    }
    // What the page's code writes: weights in the cross-validation.
    const weights = labels.map((label) => 1 / labels.filter((other) => other === label).length);
    const weighted = await pw.crossValidate(pw.pipeline(pw.snv(), step), grouped, { foldIds, weights });
    check(`${kind}: pw.crossValidate with weights 1 / (rows of the batch) is the equal-batch curve and count`, Math.max(...rows.batch.rmsecv.map((v, k) => rel(v, weighted.rmsecv[k]))) <= 1e-12 && weighted.bestComponents === rows.batch.choices.auto.components);
  }
  // Without batches, nothing changes: the options left out or null.
  const plain = [grouped, [pw.snv()], pw.pls({ components: 10, scale: false }), { method: "venetian", folds: 5 }];
  check("no batches given: the same bits", bits(await compareCandidate(pw, ...plain)) === bits(await compareCandidate(pw, ...plain, null)) && !("units" in (await compareCandidate(pw, ...plain)).choices.auto));
  const { cv } = await candidateCurve(pw, ...plain);
  check("... and every row equal is the plain rule by group", bits(await curveVanDerVoet(pw, grouped, cv)) === bits(await curveVanDerVoet(pw, grouped, cv, { unit: "row", codes })));
}

console.log("\nColumns that could hold the batches, named by the readers");
{
  const caught = (run) => {
    try {
      run();
      return null;
    } catch (error) {
      return [error.code, error.details];
    }
  };
  const axis = [1100, 1102, 1104, 1106, 1108, 1110];
  const csv = (...extra) => [["id", ...extra, ...axis].join(","), ...[1, 2, 3, 4].map((i) => [`s${i}`, ...extra.map((name) => (/lot|run/i.test(name) ? `L${i % 2}` : (i * 7) % 5) + (/lot|run/i.test(name) ? "" : 0.5)), ...axis.map((_, j) => (i + j) / 10)].join(","))].join("\n");
  check("a CSV with two batch columns", same(caught(() => readSpectraCsv(csv("lot", "run", "fat"))), ["AMBIGUOUS_GROUP", { columns: ["lot", "run"] }]), caught(() => readSpectraCsv(csv("lot", "run", "fat"))));
  check("a CSV with a batch column the reader does not know", same(caught(() => readSpectraCsv(csv("BatchID", "fat"))), ["AMBIGUOUS_RESPONSE", { columns: ["BatchID", "fat"] }]), caught(() => readSpectraCsv(csv("BatchID", "fat"))));
  check("... beside one it knows: that one is named too", same(caught(() => readSpectraCsv(csv("lot", "fat", "protein"))), ["AMBIGUOUS_RESPONSE", { columns: ["fat", "protein"], group: "lot" }]));
  check("a reference table: the same", same(caught(() => readReferenceTable("id,BatchID,fat\na,1,2.5\nb,1,3.5\n")), ["AMBIGUOUS_RESPONSE", { columns: ["BatchID", "fat"] }]) && same(caught(() => readReferenceTable("id,lot,fat,protein\na,1,2.5,3\nb,1,3.5,4\n")), ["AMBIGUOUS_RESPONSE", { columns: ["fat", "protein"], group: "lot" }]));
}

console.log("\nThe split map");
{
  // Against the roles of every row in every fold, counted here from their definition.
  let seed = 11;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const wrong = [];
  let divided = 0;
  for (let design = 0; design < 200; design++) {
    const n = 4 + random(60);
    const batches = 1 + random(12);
    const numFolds = 2 + random(Math.min(12, n - 2));
    const calibration = Array.from({ length: n }, () => `B${random(batches)}`);
    const test = Array.from({ length: random(20) }, () => `B${random(16)}`);
    const whole = design % 2 && new Set(calibration).size >= 2;
    const ids = whole ? wholeBatchFolds(wasm, calibration, "loo") : Uint32Array.from({ length: n }, (_, i) => i % numFolds);
    const foldIds = Array.from(ids, (id) => (random(9) ? id : -1)); // some rows excluded
    if (!foldIds.some((id) => id >= 0)) continue;
    const entries = batchTable({ calibration, foldIds, test });
    const map = mapLayout(entries, 700);
    const boxes = Object.fromEntries(Object.entries(map.paths).map(([kind, path]) => [kind, [...path.matchAll(/M([\d.]+) ([\d.]+)h([\d.]+)/g)].map((m) => m.slice(1).map(Number))]));
    const inside = (kind, y, { x, w }) => boxes[kind].filter(([left, top]) => Math.abs(top - y) <= 1.01 && left >= x - 0.06 && left < x + w - 0.06);
    const folds = [...new Set(foldIds.filter((id) => id >= 0))].sort((a, b) => a - b);
    const rowsOf = (kind, y, column) => inside(kind, y, column).reduce((sum, [, , w]) => sum + w, 0) / map.scale;
    if (!same(map.folds, folds)) wrong.push([design, "folds"]);
    folds.forEach((fold, row) => {
      const y = 18 + row * map.pitch;
      let shared = 0;
      for (const column of map.columns) {
        const mine = foldIds.filter((_, i) => calibration[i] === column.entry.batch);
        const count = { held: mine.filter((id) => id === fold).length, train: mine.filter((id) => id >= 0 && id !== fold).length, excluded: mine.filter((id) => id < 0).length };
        // (A gap of 2 px at the end of the batch, so within that of the count.)
        for (const kind of ["held", "train", "excluded"]) if (count[kind] ? Math.abs(rowsOf(kind, y, column) - count[kind]) > 2.2 / map.scale : rowsOf(kind, y, column) > 0) wrong.push([design, fold, column.entry.batch, kind, count[kind], rowsOf(kind, y, column)]);
        if (count.held && count.train) shared++;
        if (inside("both", y, column).length !== Number(count.held > 0 && count.train > 0)) wrong.push([design, fold, column.entry.batch, "outline"]);
      }
      divided += shared;
    });
    // The table: every row once, in the batches that leakedBatches and sharedBatches name.
    const cal = entries.filter((entry) => entry.set === "cal");
    const tested = entries.filter((entry) => entry.set === "test");
    const kept = calibration.filter((_, i) => foldIds[i] >= 0);
    const ok =
      same(cal.flatMap((entry) => entry.index).sort((a, b) => a - b), foldIds.flatMap((id, i) => (id < 0 ? [] : [i]))) &&
      same(cal.filter((entry) => entry.split).map((entry) => entry.batch).sort(), leakedBatches(foldIds, calibration).sort()) &&
      same(tested.filter((entry) => entry.shared).map((entry) => entry.batch), sharedBatches(kept, test)) &&
      same(tested.flatMap((entry) => entry.index).sort((a, b) => a - b), test.map((_, i) => i)) &&
      entries.every((entry) => entry.index.every((i) => (entry.set === "cal" ? calibration : test)[i] === entry.batch)) &&
      cal.reduce((sum, entry) => sum + entry.excluded, 0) === n - kept.length;
    if (!ok) wrong.push([design, "table"]);
  }
  check(`200 random designs, ${divided} batches divided by a fold: every batch's rows trained on, held out and left out in every fold; the outlines; the table`, !wrong.length && divided > 100, wrong.slice(0, 5));
  check("whole batches: a staircase", (() => {
    const labels = inRuns([2, 3, 5]);
    const map = mapLayout(batchTable({ calibration: labels, foldIds: wholeBatchFolds(wasm, labels, "loo") }), 100);
    return same(map.columns.map(({ entry, x }) => [entry.batch, entry.parts[0][0], x]), [["B1", 0, 0], ["B2", 1, 20], ["B3", 2, 50]]) && map.paths.both === "";
  })());
  const labels = inRuns([2, 3, 5, 10, 20]);
  const r = fit(labels, "batch");
  const errors = Array.from(r.y, (y, i) => r.cv.outOfFold[3][i] - y);
  const each = batchTable({ calibration: labels, foldIds: r.cv.foldIds }).map((entry) => errorsOf(errors, entry.index));
  const data = withBatches(beer, [...labels, ...testLabels]).role("calibration");
  const { byGroup } = await pw.evaluate(data, { ids: data.ids, values: r.cv.outOfFold[3] }, { by: "group" });
  const close = (a, b) => Math.abs(a - b) <= 1e-12 * Math.abs(b);
  check("RMSECV and bias of every batch: pw.evaluate's by group", same(byGroup.map((g) => g.group), ["B1", "B2", "B3", "B4", "B5"]) && each.every((e, k) => close(e.rmse, byGroup[k].rmse) && Math.abs(e.bias - byGroup[k].bias) <= 1e-12), [each, byGroup]);
  check("the errors by batch give the page's three scores", close(Math.sqrt(each.reduce((s, e) => s + e.rmse ** 2, 0) / 5), r.units.batch.rmsecv[3]) && close(each.reduce((s, e) => s + e.rmse, 0) / 5, r.units.mean.rmsecv[3]) && close(Math.sqrt(each.reduce((s, e, k) => s + [2, 3, 5, 10, 20][k] * e.rmse ** 2, 0) / 40), r.units.row.rmsecv[3]), each);
}

console.log("\nPLS-DA takes the folds");
{
  const labels = inRuns([4, 4, 8, 8, 16]);
  const classes = { model: "plsda", classes: "cut:10.6,11.5", maxComponents: 6 };
  const r = fit(labels, "batch", classes);
  const row = analyze(wasm, beerStudy, { ...base, ...classes, cv: { foldIds: wholeBatchFolds(wasm, labels, "loo") } }, extra);
  check("whole batches held out, the scores per row and without units", same(leakedBatches(r.cv.foldIds, labels), []) && r.cv.numFolds === 5 && !("units" in r) && bits(r) === bits(row));
}

console.log("\nWithout batches");
{
  const keys = ["settings", "axis", "kept", "n", "nIncluded", "nTest", "p", "X", "XTest", "y", "yTest", "excluded", "excludedNotes", "cv", "pls", "pca", "outliers", "componentLimit", "timings"];
  let equal = true;
  for (const settings of [{}, { model: "pcr" }, { numComponents: "vandervoet" }, { excluded: [3, 17] }, { model: "plsda", classes: "cut:10.6,11.5" }]) {
    const named = analyze(wasm, beerStudy, { ...base, ...settings }, extra);
    const handed = analyze(wasm, beerStudy, { ...base, ...settings, cv: { foldIds: wasm.makeFoldIds(named.nIncluded, "venetian", 5, 1, 0) } }, extra);
    equal &&= bits(named) === bits(handed) && (settings.model === "plsda" || same(Object.keys(named), keys));
  }
  check("PLS, PCR, van der Voet, exclusions, PLS-DA: folds named or handed over, the same bits; no new field", equal);
  const r = analyze(wasm, beerStudy, { ...base, numComponents: 4 });
  check("beer, 4 LV: RMSEP 0.7921665930", r.pls.rmsep[3].toFixed(10) === "0.7921665930", String(r.pls.rmsep[3]));
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nBatch checks passed.");
process.exit(failures ? 1 : 0);
