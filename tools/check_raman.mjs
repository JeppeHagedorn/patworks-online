#!/usr/bin/env node
// Repeat scans through the public API (web/patworks.js) on the built
// WebAssembly modules: removeCosmicRays, estimateDetectorNoise,
// hampelDespike, and the pipeline steps backgroundFit, beads and vsn.
//
// 1. PATworks' own numbers (raman_patworks.json, tools/extract_raman_fixtures.py):
//    its 23 cosmic-ray situations, the four stored cases of the "ubs" rule
//    (1e-8, PATworks'), dark scans (1e-10; two by hand 1e-12), photon
//    transfer (1e-8, standard errors and statistics 1e-6), and the narrow
//    band that its test shows the Hampel filter cutting.
// 2. Independent NumPy reference (raman_reference.json,
//    tools/make_raman_reference.py): groups of 2 to 6 scans, gain and read
//    noise, negative and saturated counts; every scale, limit, event, donor
//    and replaced value at 1e-9.
// 3. What a caller relies on: the shape of the results, one group at a time
//    equal to all together, scans in another order, a falling axis, counts in
//    other units, inspect(row), detectOnly, onProgress, groups by list, by
//    name and by `true`, the record in source.repairs, warnings, every
//    refusal with its code and identifier, and a noise estimate used as
//    noiseModel, also after JSON.
// 4. Spectra with little structure, from 3,000 to 1,000,000 counts: no good
//    channel replaced and every spike found. A noise that is set too low: a
//    warning, and lists that stay short. README.md explains every reason.
// 5. backgroundFit: PATworks' five cases (1e-6 and 2 %, PATworks'), the NumPy
//    reference on noisy spectra (1e-9), in folds against each fold fitted by
//    hand, a falling axis, one spectrum at a time, a reopened recipe,
//    warnings and refusals; what a very stiff Whittaker curve loses against
//    the straight line that it then is, and what an asymmetry of 0 does on
//    noisy spectra, both as the documents say.
// 6. beads: PATworks' dense case (1e-9) and its scene, the NumPy reference
//    (pcg 1e-9; original 1e-6 at the default cutoff and 1e-9 at 0.045), the
//    same common checks as 5, the warning of weights too small for the
//    spectra, and the end of the original solver: a warning, then an error; on
//    counts, in settings where it was wrong before, it refuses, alone and in a
//    cross-validation; two spectra that pass and are off by more than 0.001,
//    so no document names a limit; the advice to divide counts by their
//    height, followed to the letter with the weights that every message names.
// 7. vsn: PATworks' constructed cases, whose answer no draw changes (1e-14
//    and 1e-12, for four seeds), its grid of candidates, the NumPy reference
//    with the same generator (couples and shares to the last digit, spectra
//    1e-10), the common checks of 5, the flat spectrum and the report of
//    normalizationReport.
//
//   node tools/check_raman.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { atStart, saidBy, without } from "./later_parts.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const t0 = performance.now();
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
await pw.loadExtras();
const load = (name) => JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const patworks = load("raman_patworks.json");
const reference = load("raman_reference.json");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
/** Faults of one case, reported in one line. */
function gather(what) {
  const faults = [];
  const same = (name, actual, expected) => {
    const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== b) faults.push(`${name}: ${a?.slice(0, 160)} for ${b?.slice(0, 160)}`);
  };
  const near = (name, actual, expected, { rel = 0, abs = 0 } = {}) => {
    const list = (v) => (typeof v === "number" || v === null ? [v ?? NaN] : Array.from(v, (x) => x ?? NaN));
    const [a, b] = [list(actual), list(expected)];
    const k = a.length !== b.length ? 0 : a.findIndex((v, i) => !(Object.is(v, b[i]) || Math.abs(v - b[i]) <= Math.max(abs, rel * Math.abs(b[i]))));
    if (k >= 0) faults.push(`${name}[${k}]: ${a[k]} for ${b[k]}`);
  };
  const is = (name, ok) => ok || faults.push(name);
  return { same, near, is, done: () => check(what, !faults.length, faults.slice(0, 4).join("\n         ")) };
}
const scans = (X, more = {}) => {
  const p = X[0].length;
  const n = X.length;
  return new pw.Dataset({
    name: "scans", X: Float64Array.from(X.flat()), y: new Float64Array(n).fill(NaN), axis: Float64Array.from({ length: p }, (_, j) => j + 1), axisName: "Raman shift", axisUnit: "cm-1", responseName: "", responseUnit: "",
    ids: X.map((_, i) => `s${i}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), source: { file: "scans.csv" }, ...more,
  });
};
const rowOf = (dataset, i) => dataset.X.subarray(i * dataset.cols, (i + 1) * dataset.cols);
/** The channels of `list` per row. */
const byRow = (n, rows, columns) => Array.from({ length: n }, (_, i) => Array.from(columns).filter((_, k) => rows[k] === i));
const reviewed = (fix, n) => Array.from({ length: n }, (_, i) => fix.events.filter((e) => e.row === i && e.reason).flatMap((e) => Array.from({ length: e.width }, (_, k) => e.first + k)));

// ----------------------------------------------------------- 1. PATworks

console.log("\nCosmic rays: PATworks' situations\n");
for (const c of patworks.cosmicRays.cases) {
  const data = scans(c.X);
  const n = data.rows;
  const fix = await pw.removeCosmicRays(data, { groups: c.groups, ...(c.scanIds ? { scanIds: c.scanIds } : {}), ...c.options });
  const e = c.expected;
  const t = gather(c.name);
  const flagged = byRow(n, fix.changes.row, fix.changes.column);
  const review = reviewed(fix, n);
  if (e.flagged) t.same("flagged", flagged, e.flagged);
  if (e.events) t.same("events", fix.events.map((v) => ({ row: v.row, first: v.first, width: v.width, reason: v.reason })), e.events);
  if (e.peaks) t.same("peaks", fix.events.map((v) => v.peak), e.peaks);
  if (e.scans) t.same("scans", fix.scans.map(({ disposition, reason }) => ({ disposition, reason })), e.scans);
  if (e.lastScan) t.same("last scan", (({ disposition, reason }) => ({ disposition, reason }))(fix.scans.at(-1)), e.lastScan);
  if (e.reviewCount !== undefined) t.same("review", fix.scans.reduce((s, v) => s + v.review, 0), e.reviewCount);
  if (e.notReviewed !== undefined) t.is("reviewed", !review.flat().includes(e.notReviewed));
  if (e.minWidth) t.is(`width ${fix.events[0].width}`, fix.events[0].width >= e.minWidth);
  if (e.eventReasons) t.same("reasons", fix.events.map((v) => v.reason), e.eventReasons);
  if (e.eventRows) t.same("rows", fix.events.map((v) => v.row), e.eventRows);
  if (e.firstChannels) t.same("first", fix.events.map((v) => v.first), e.firstChannels);
  if (e.everyReason) t.is("reasons", fix.events.length > 0 && fix.events.every((v) => v.reason === e.everyReason));
  if (e.someReason) t.is("reason", fix.events.some((v) => v.reason === e.someReason));
  e.reviewed?.forEach((list, i) => t.is(`review of row ${i}`, list.every((j) => review[i].includes(j))));
  e.mustFlag?.forEach((list, i) => t.is(`flags of row ${i}`, list.every((j) => flagged[i].includes(j))));
  e.notFlagged?.forEach((list, i) => t.is(`flags of row ${i}`, !list.some((j) => flagged[i].includes(j))));
  if (e.scale) t.near("scale", fix.scans.map((v) => v.scale), e.scale, { abs: 1e-12 });
  if (e.offset) t.near("offset", fix.scans.map((v) => v.offset), e.offset, { abs: 1e-9 });
  if (e.limit) t.near("limit", fix.inspect(0).limit, new Array(data.cols).fill(e.limit), { rel: 1e-12 });
  if (e.peakScore) t.near("score", fix.inspect(0).score[9], e.peakScore, { rel: 1e-12 });
  if (e.corrected) t.near("corrected", fix.dataset.X, e.corrected.flat(), { abs: 1e-9 });
  if (e.noiseRatio) t.is("noise ratio", fix.scans.every((v) => v.noiseRatio > e.noiseRatio[0] && v.noiseRatio < e.noiseRatio[1]));
  for (const d of e.donors ?? []) {
    const k = fix.changes.row.findIndex((row, i) => row === d.row && fix.changes.column[i] === d.column);
    t.same("donor", [fix.changes.donor[k], fix.changes.donorCount[k]], [d.donor, d.count]);
  }
  if (e.clean) {
    const off = fix.changes.row.map((row, k) => {
      const truth = e.clean.gains[row] * patworks.cosmicRays.mean[fix.changes.column[k]];
      return Math.abs(fix.changes.replacement[k] - truth) >= e.clean.maxDeviation * Math.sqrt(truth) ? 1 : 0;
    });
    t.is("a repaired value lies more than 5 standard deviations from the truth", !off.includes(1));
  }
  if (e.replacement) t.near("replacement", fix.dataset.X[e.replacement.row * data.cols + e.replacement.column], fix.scans[0].scale * e.replacement.donorValue, { rel: 1e-12 });
  t.done();
}
for (const c of patworks.cosmicRays.ubs.cases) {
  const fix = await pw.removeCosmicRays(scans(c.X), { groups: [1, 1], method: "ubs", sigNu: c.sigNu });
  const t = gather(`ubs, stored case "${c.name}"`);
  t.near("scale", fix.scans.map((v) => v.scale), c.scale, { abs: 1e-8 });
  t.near("limit", [...fix.inspect(0).limit, ...fix.inspect(1).limit], c.limit.flat(), { rel: 1e-8 });
  t.near("corrected", fix.dataset.X, c.corrected.flat(), { rel: 1e-8 });
  t.same("flagged", byRow(2, fix.changes.row, fix.changes.column), c.flagged);
  t.done();
}

console.log("\nDetector noise: PATworks' numbers\n");
const noiseOf = patworks.detectorNoise;
/** A darks estimate against its expected numbers. */
async function darks(what, X, options, e, rel) {
  const r = await pw.estimateDetectorNoise(X, options);
  const t = gather(what);
  t.near("readVariance", r.readVariance, e.readVariance, { rel });
  t.near("readVarianceSE", r.readVarianceSE, e.readVarianceSE, { rel });
  for (const key of ["nominalSE", "medianReadVariance", "consistencyConstant"]) t.near(key, r.spread[key], e[key], { rel });
  t.near("meanDark", r.meanDark, e.meanDark, { rel, abs: 1e-12 });
  t.same("flagged", r.flagged, e.flagged);
  t.same("used", [r.used, r.degreesOfFreedom], [e.used, e.degreesOfFreedom]);
  const points = r.points();
  t.same("left out", points.filter((v) => !v.used).map((v) => v.column), e.excluded);
  t.near("variance", points.map((v) => v.variance), e.channelVariance, { rel, abs: 1e-12 });
  t.is("a gain from darks", Number.isNaN(r.gain) && r.fit === null && r.curvature === null && Object.isFrozen(r));
  t.done();
  return r;
}
async function transfer(what, X, options, e, codes = null) {
  const r = await pw.estimateDetectorNoise(X, { method: "photonTransfer", ...options });
  const t = gather(what);
  t.near("gain", r.gain, e.gain, { rel: 1e-8 });
  t.near("readVariance", r.readVariance, e.readVariance, { rel: 1e-8 });
  t.near("gainSE", r.gainSE, e.gainSE, { rel: 1e-6 });
  t.near("readVarianceSE", r.readVarianceSE, e.readVarianceSE, { rel: 1e-6 });
  t.near("dispersion", r.fit.dispersion, e.dispersion, { rel: 1e-6 });
  t.near("curvature", r.curvature.zScore, e.curvatureZ, { rel: 1e-6, abs: 1e-7 });
  t.near("statistic", r.scaleCheck.statistic, e.scaleStatistic, { rel: 1e-6 });
  t.near("scales", r.scaleCheck.scales, e.scales, { rel: 1e-6, abs: 1e-12 });
  t.near("p value", r.scaleCheck.pValue, e.scalePValue, { rel: 1e-5, abs: 1e-300 });
  const points = r.points();
  t.near("fitted", points.map((v) => v.fitted), e.fitted, { rel: 1e-8 });
  t.same("left out", points.flatMap((v, k) => (v.used ? [] : [k])), e.excluded);
  t.same("used", [r.used, r.scaleCheck.degreesOfFreedom], [e.used, e.scaleDegreesOfFreedom]);
  if (codes) t.same("warnings", r.warnings.map((w) => w.split(":")[0]), codes);
  t.is("meanDark or spread of a transfer", r.meanDark === null && r.spread === null);
  t.done();
  return r;
}
const darkModel = await darks("six darks: read variance 41.990 from 794 of 800 channels", noiseOf.darks.X, {}, noiseOf.darks, 1e-10);
await darks("two darks by hand: 2.75", noiseOf.twoDarks.X, {}, noiseOf.twoDarks, 1e-12);
const common = { groups: noiseOf.groups, dark: noiseOf.trueDark };
const lit = await transfer("photon transfer: gain 2.506", noiseOf.raw, common, noiseOf.transfer, []);
const fixedModel = await transfer("photon transfer with the read variance fixed: gain 2.495", noiseOf.raw, { ...common, readVariance: noiseOf.transferFixed.fixedReadVariance }, noiseOf.transferFixed, []);
await transfer("a flickering source: gain 3.81 with its warnings", noiseOf.flickerRaw, common, noiseOf.flicker, ["Curvature", "ScaleVariation", "ReadVarianceNegative"]);

console.log("\nHampel: PATworks' band\n");
{
  const h = patworks.hampel;
  const data = scans(h.X);
  const { dataset, replaced } = await pw.hampelDespike(data);
  const step = await pw.preprocess(data, [pw.hampel()]);
  const at = replaced.find((v) => v.row === h.row && v.column === h.column);
  check(`the narrow band at channel 420 is cut by ${at?.original - at?.localMedian} counts, with ${replaced.filter((v) => v.row === 0).length} points of the scan`, at?.original - at?.localMedian > h.cutByMoreThan && replaced.filter((v) => v.row === 0).length > h.replacedMoreThan);
  check("the same spectra as the step", dataset.X.every((v, k) => Object.is(v, step.X[k])) && dataset.X !== data.X);
  for (const c of reference.hampel) {
    const r = await pw.hampelDespike(data, c.options);
    const t = gather(`every point of row ${c.row}, ${JSON.stringify(c.options)}`);
    const mine = r.replaced.filter((v) => v.row === c.row);
    t.same("columns", mine.map((v) => v.column), c.replaced.map((v) => v.column));
    for (const key of ["original", "localMedian", "robustSigma"]) t.near(key, mine.map((v) => v[key]), c.replaced.map((v) => v[key]), { rel: 1e-14 });
    t.is("id and axis", mine.every((v) => v.id === `s${c.row}` && v.axis === v.column + 1));
    t.done();
  }
  const smooth = scans([Array.from({ length: 9 }, (_, j) => j)]);
  const none = await pw.hampelDespike(smooth);
  check("nothing to replace: the same array, no copy", none.dataset.X === smooth.X && !none.replaced.length);
}

// ------------------------------------------------- 2. independent reference

console.log("\nThe independent reference\n");
for (const c of reference.cosmicRays) {
  const data = scans(c.X);
  const n = data.rows;
  const fix = await pw.removeCosmicRays(data, { groups: c.groups, ...(c.scanIds ? { scanIds: c.scanIds } : {}), ...c.options });
  const e = c.expected;
  const t = gather(`${c.name}: ${fix.events.length} events, ${fix.changes.row.length} channels repaired`);
  t.near("scale", fix.scans.map((v) => v.scale), e.scale, { rel: 1e-9 });
  t.near("offset", fix.scans.map((v) => v.offset), e.offset, { rel: 1e-9, abs: 1e-7 });
  t.near("noise ratio", fix.scans.map((v) => v.noiseRatio), e.noiseRatio, { rel: 1e-9 });
  t.same("offset fitted", fix.scans.map((v) => v.offsetFitted), e.offsetFitted);
  t.same("scans", fix.scans.map(({ disposition, reason }) => ({ disposition, reason })), e.scans);
  const name = (rows) => rows.map((row) => data.ids[row]);
  t.same("events", fix.events.map((v) => [v.row, v.first, v.last, v.peak, v.repairFirst, v.repairLast, v.reason, v.donors]), e.events.map((v) => [v.row, v.first, v.last, v.peak, v.repairFirst, v.repairLast, v.reason, name(v.donors)]));
  t.near("scores", fix.events.map((v) => v.peakScore), e.events.map((v) => v.peakScore), { rel: 1e-9 });
  t.same("review", reviewed(fix, n), e.review);
  t.same("changes", Array.from(fix.changes.row, (row, k) => [row, fix.changes.column[k], fix.changes.donor[k], fix.changes.donorCount[k]]), e.changes.map((v) => [v.row, v.column, v.donor, v.donorCount]));
  t.near("replacements", fix.changes.replacement, e.changes.map((v) => v.replacement), { rel: 1e-9 });
  for (const d of e.detail) {
    const full = fix.inspect(d.row);
    const empty = new Array(data.cols).fill(NaN);
    t.near(`limit of row ${d.row}`, full.limit, d.limit ?? empty, { rel: 1e-9 });
    t.near(`score of row ${d.row}`, full.score, d.score ?? empty, { rel: 1e-9, abs: 1e-8 });
  }
  t.done();
}
for (const c of reference.detectorNoise.darks) await darks(`darks "${c.name}"`, c.X, c.options, c.expected, 1e-10);
for (const c of reference.detectorNoise.transfer) await transfer(`photon transfer "${c.name}"`, c.X, { groups: c.groups, dark: c.dark, ...c.options }, c.expected);

// ------------------------------------------------------- 3. for the caller

console.log("\nResults, records and options\n");
const spiky = patworks.cosmicRays.cases.find((c) => c.name === "pair_with_five_spikes").X;
const triple = patworks.cosmicRays.cases.find((c) => c.name === "three_scans").X;
const listed = (fix) => Array.from(fix.changes.row, (row, k) => [row, fix.changes.column[k]]);
{
  const data = scans(spiky, { ids: ["a1", "a2"] });
  const before = data.X.slice();
  const fix = await pw.removeCosmicRays(data, { groups: ["a", "a"] });
  const t = gather("the result of a pair");
  t.same("keys", Object.keys(fix), ["dataset", "scans", "events", "changes", "thresholds", "warnings", "inspect"]);
  t.same("scan keys", Object.keys(fix.scans[0]), ["row", "id", "group", "method", "scale", "offset", "offsetFitted", "noiseRatio", "flagged", "replaced", "review", "disposition", "reason"]);
  const [first] = fix.events;
  t.same("first event", { ...first, peakScore: 0 }, { row: 0, id: "a1", group: "a", method: "pair", first: 119, last: 119, peak: 119, firstAxis: 120, lastAxis: 120, peakAxis: 120, width: 1, peakScore: 0, repairFirst: 118, repairLast: 120, action: "replaced", reason: "", donors: ["a2"] });
  t.same("counts", fix.scans.map((v) => [v.flagged, v.replaced, v.review]), [[8, 8, 0], [7, 7, 0]]);
  t.is("the input was changed", data.X.every((v, k) => v === before[k]) && fix.dataset.X !== data.X);
  const { row, column, original, replacement } = fix.changes;
  t.is("originals and replacements", row.every((r, k) => original[k] === data.X[r * data.cols + column[k]] && replacement[k] === fix.dataset.X[r * data.cols + column[k]]));
  let elsewhere = 0;
  fix.dataset.X.forEach((v, k) => (elsewhere += v !== data.X[k] ? 1 : 0));
  t.same("only the listed channels change", elsewhere, row.length);
  t.same("typed lists", Object.values(fix.changes).map((v) => v.length), new Array(7).fill(15));
  t.same("the rest of the dataset", [fix.dataset.ids, fix.dataset.roles, fix.dataset.axisUnit, fix.dataset.source.file], [data.ids, data.roles, "cm-1", "scans.csv"]);
  t.same("no warning", fix.warnings, []);
  t.same("thresholds", fix.thresholds, { method: "auto", threshold: 5, supportThreshold: 2.5, gain: 1, readVariance: 0, readNoise: 0, noiseSource: "options", width: 1, maxEventWidth: 5, maxNoiseRatio: 3, maxFlagFraction: 0.05, offset: true, saturationLevel: Infinity, detectOnly: false });
  t.done();

  const again = await pw.removeCosmicRays(fix.dataset, { groups: ["a", "a"], detectOnly: true });
  const repairs = again.dataset.source.repairs;
  check("source.repairs lists each repair, and survives JSON", repairs.length === 2 && !data.source.repairs && repairs[0].op === "removeCosmicRays" && repairs[0].replaced === 15 && repairs[0].groups === 1 && repairs[0].scans === 2 && repairs[0].review === 0 && repairs[0].options.saturationLevel === null && JSON.stringify(JSON.parse(JSON.stringify(repairs))) === JSON.stringify(repairs), JSON.stringify(repairs).slice(0, 300));
  check("nothing replaced: the same array, no copy", again.dataset.X === fix.dataset.X && again.changes.replaced.every((v) => v === 0));

  const seen = fix.inspect(1);
  const mine = Array.from(column).filter((_, k) => row[k] === 1);
  check("inspect(row) agrees with the lists", mine.length === 7 && seen.flagged.every((v, j) => v === (mine.includes(j) ? 1 : 0)) && seen.replaced.every((v, j) => v === seen.flagged[j]) && mine.every((j) => seen.replacement[j] === fix.dataset.X[data.cols + j]) && !seen.review.includes(1) && fix.events.filter((e) => e.row === 1).every((e) => seen.score[e.peak] === e.peakScore && data.X[data.cols + e.peak] > seen.limit[e.peak]));
  const late = scans(spiky);
  const pending = pw.removeCosmicRays(late, { groups: ["a", "a"] });
  late.X.fill(7);
  check("spectra changed right after the call do not reach the result", JSON.stringify(listed(await pending)) === JSON.stringify(listed(fix)));
  // A peak; a flagged channel beside a peak, which moves no summary; a channel no event is near; two signs.
  const refused = [];
  for (const [at, value] of [[[119], 1], [[341], 1], [[250], 1e-9], [[30, 31], null]]) {
    const kept = at.map((k) => data.X[k]);
    at.forEach((k) => (data.X[k] = value === null ? -data.X[k] : data.X[k] + value));
    try {
      fix.inspect(1);
      refused.push(`${at} passed`);
    } catch (error) {
      refused.push(error.code);
    }
    at.forEach((k, i) => (data.X[k] = kept[i]));
  }
  check("inspect(row) refuses spectra with any value changed since, and takes them again as they were", refused.every((v) => v === "STALE_HANDLE") && fix.inspect(1).limit.every((v, j) => v === seen.limit[j]), refused.join(", "));
}
{
  // Two groups with their rows mixed, against each group alone.
  const mixed = scans([triple[0], spiky[0], triple[1], spiky[1], triple[2]]);
  const all = await pw.removeCosmicRays(mixed, { groups: ["t", "p", "t", "p", "t"] });
  const alone = [await pw.removeCosmicRays(scans(triple), { groups: [1, 1, 1] }), await pw.removeCosmicRays(scans(spiky), { groups: [1, 1] })];
  const parts = [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2]];
  check("all groups together equal each group alone, bit for bit", parts.every(([g, i], row) => rowOf(all.dataset, row).every((v, j) => v === rowOf(alone[g].dataset, i)[j])));
  const rows = Array.from(all.changes.row);
  check("changes run by row, then channel; events by group, then scan", rows.every((r, k) => !k || r > rows[k - 1] || (r === rows[k - 1] && all.changes.column[k] > all.changes.column[k - 1])) && JSON.stringify([...new Set(all.events.map((e) => e.row))]) === "[1,3,0,2,4]");
  check("donors are rows of the dataset", all.changes.donor.every((d, k) => (d % 2 === 0) === (rows[k] % 2 === 0) && d !== rows[k]));
}
{
  const forth = await pw.removeCosmicRays(scans(triple), { groups: [1, 1, 1] });
  const back = await pw.removeCosmicRays(scans([triple[2], triple[0], triple[1]]), { groups: [1, 1, 1] });
  const t = gather("the scans in another order: the same repair");
  [2, 0, 1].forEach((from, to) => t.near(`row ${from}`, rowOf(back.dataset, to), rowOf(forth.dataset, from), { rel: 1e-10 }));
  t.done();
  const data = scans(spiky);
  const p = data.cols;
  const falling = scans(spiky.map((row) => row.slice().reverse()), { axis: data.axis.slice().reverse() });
  const [up, down] = [await pw.removeCosmicRays(data, { groups: [1, 1] }), await pw.removeCosmicRays(falling, { groups: [1, 1] })];
  const f = gather("a falling axis: the same repair, events at the same axis values");
  f.near("spectra", rowOf(down.dataset, 0).slice().reverse(), rowOf(up.dataset, 0), { rel: 1e-12 });
  f.same("peaks", down.events.filter((e) => e.row === 1).map((e) => e.peakAxis).reverse(), up.events.filter((e) => e.row === 1).map((e) => e.peakAxis));
  f.is("positions", down.events.every((e) => e.firstAxis === p - e.first && e.lastAxis === p - e.last));
  f.done();
}
{
  // An offset of 400 between the scans, in units from 1 to 10,000 counts.
  const run = (unit) => pw.removeCosmicRays(scans([spiky[0].map((v) => (v + 400) * unit), spiky[1].map((v) => v * unit)]), { groups: [1, 1], gain: unit });
  const one = await run(1);
  const t = gather("counts in other units, up to 10,000 times larger: the same flags and scores");
  for (const unit of [10, 1000, 10000]) {
    const r = await run(unit);
    t.same(`flags at ${unit}`, listed(r), listed(one));
    t.near(`scores at ${unit}`, r.inspect(0).score, one.inspect(0).score, { rel: 1e-10, abs: 1e-10 });
    t.same(`offset at ${unit}`, r.scans.map((v) => v.offsetFitted), [true, true]);
  }
  t.done();
}
{
  const plain = scans(spiky, { groups: ["x", "x"], groupName: "Sample" });
  const want = listed(await pw.removeCosmicRays(plain, { groups: ["x", "x"] }));
  const forms = [true, "Sample", [4, 4], Int32Array.of(4, 4)];
  const results = [];
  for (const groups of forms) results.push(await pw.removeCosmicRays(plain, { groups }));
  check("groups as a list, a typed array, true, or the name of the dataset's groups", results.every((r) => JSON.stringify(listed(r)) === JSON.stringify(want)) && results[0].scans[0].group === "x" && results[2].scans[0].group === "4");
  const steps = [];
  const five = scans([spiky[0], spiky[1], spiky[0], triple[0], triple[1]]);
  const watched = await pw.removeCosmicRays(five, { groups: ["b", "b", "c", "a", "a"], onProgress: async (event) => steps.push(event) });
  check("onProgress after each group", JSON.stringify(steps) === JSON.stringify([1, 2, 3].map((done) => ({ stage: "groups", done, total: 3 }))) && watched.scans[2].disposition === "incomplete" && watched.scans[2].method === "none" && Number.isNaN(watched.inspect(2).limit[0]));
  let stopped;
  await pw.removeCosmicRays(five, { groups: ["b", "b", "c", "a", "a"], onProgress: () => { throw new Error("stop"); } }).catch((error) => (stopped = error));
  check("an onProgress that throws ends the run", stopped?.message === "stop");
}
{
  const roles = await pw.removeCosmicRays(scans([...spiky, ...spiky], { roles: ["calibration", "test", "test", "test"] }), { groups: ["a", "a", "b", "b"] });
  check("a group across roles is named in a warning", roles.warnings.length === 1 && roles.warnings[0] === "Group a has scans in calibration and test: a repaired test scan then holds values of a calibration scan. Keep repeat scans in one role.", roles.warnings.join(" | "));
  const level = [new Array(40).fill(1000), new Array(40).fill(1000)];
  level[0][9] = 1500;
  const flat = await pw.removeCosmicRays(scans(level), { groups: ["a", "a"] });
  check("a flat scan: repaired through zero, and a warning says so", flat.scans.every((v) => !v.offsetFitted && v.replaced === (v.row ? 0 : 3)) && /^Group a: the offset .* the line goes through zero\. If .* a strong narrow band can be taken for a cosmic ray: look at the events there\.$/.test(flat.warnings[0]) && flat.warnings.length === 1, flat.warnings.join(" | "));
  const unasked = await pw.removeCosmicRays(scans(level), { groups: ["a", "a"], offset: false });
  check("no such warning when no offset was asked for", !unasked.warnings.length);
}
{
  const m = noiseOf.asNoiseModel;
  const raw = scans(noiseOf.raw.slice(0, 2).map((row) => row.map((v, j) => v - noiseOf.trueDark[j])));
  const X = raw.X.slice();
  X[m.replaced.row * raw.cols + m.replaced.column] += 0;
  const data = new pw.Dataset({ ...raw, X });
  const run = (options) => pw.removeCosmicRays(data, { groups: [1, 1], ...options });
  const both = [await run({ noiseModel: lit }), await run({ noiseModel: JSON.parse(JSON.stringify(lit)) }), await run({ gain: lit.gain, readVariance: lit.readVariance })];
  check("a photon-transfer estimate as noiseModel, also after JSON, is its two numbers", both.every((r) => JSON.stringify([listed(r), r.scans]) === JSON.stringify([listed(both[2]), both[2].scans])) && both[0].thresholds.noiseSource === "noiseModel (photonTransfer)" && both[2].thresholds.noiseSource === "options");
  check(`PATworks' use of it: the cosmic ray at channel ${m.replaced.column + 1} goes, noise ratio ${both[0].scans[0].noiseRatio.toFixed(3)}`, listed(both[0]).some(([r, c]) => r === m.replaced.row && c === m.replaced.column) && both[0].scans.every((v) => v.noiseRatio > m.noiseRatio[0] && v.noiseRatio < m.noiseRatio[1]));
  const unit = await run({ readVariance: fixedModel.readVariance });
  check(`with gain 1 the noise ratio is ${unit.scans[0].noiseRatio.toFixed(3)}`, unit.scans.every((v) => v.noiseRatio > m.noiseRatioWithUnitGain));
  const dark = [await run({ noiseModel: darkModel }), await run({ noiseModel: darkModel, gain: 2.5 }), await run({ noiseModel: JSON.parse(JSON.stringify(darkModel)) })];
  check("an estimate from darks leaves the gain at 1 or as given", dark[0].thresholds.gain === 1 && dark[1].thresholds.gain === 2.5 && dark[2].thresholds.gain === 1 && dark.every((r) => r.thresholds.readVariance === darkModel.readVariance && r.thresholds.noiseSource === "noiseModel (darks)"));
  const s = noiseOf.saturation;
  const cut = await pw.estimateDetectorNoise(noiseOf.raw, { method: "photonTransfer", ...common, saturationLevel: s.level });
  check("saturated channels are left out of the gain", Math.abs(cut.gain - noiseOf.truth.gain) < s.maxGainError && cut.points().some((v) => v.reason === "Saturated"));
  const raws = scans(noiseOf.raw, { groups: noiseOf.groups.map(String), groupName: "power" });
  const forms = [await pw.estimateDetectorNoise(raws, { method: "photonTransfer", groups: "power", dark: noiseOf.trueDark }), await pw.estimateDetectorNoise({ X: raws.X, rows: raws.rows, cols: raws.cols }, { method: "photonTransfer", ...common })];
  check("a dataset, a matrix and a list of rows give the same estimate", forms.every((r) => r.gain === lit.gain && r.readVariance === lit.readVariance));
}

console.log("\nLittle structure, and a noise set too low\n");
let seed = 12345;
const uniform = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const normal = () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
/** One scan of `mean(j)` counts with shot noise and a read noise of 5, `extra` times as strong. */
const scan = (p, mean, extra = 1) => Array.from({ length: p }, (_, j) => Math.round(mean(j) + extra * Math.sqrt(Math.max(mean(j), 0) + 25) * normal()));
for (const [what, powers, base, wave, offset, spike, fitted] of [
  ["100,000 counts, 1 % structure", [0.9, 1.1], 1e5, 0.005, 0, 9000, false],
  ["30,000 counts, 1 % structure", [0.9, 1.1], 3e4, 0.005, 0, 5000, false],
  ["3,000 counts, 1 % structure", [0.9, 1.1], 3e3, 0.005, 0, 1500, false],
  ["100,000 counts, level", [0.9, 1.1], 1e5, 0, 0, 9000, false],
  ["3,000 counts, level", [0.9, 1.1], 3e3, 0, 0, 1500, false],
  ["100,000 counts, 10 % structure, an offset of 30 %", [0.9, 1.1], 1e5, 0.1, 3e4, 9000, true],
  ["1,000,000 counts, 2 % structure, an offset of 30 %", [1.2, 0.5], 1e6, 0.01, 3e5, 30000, true],
  ["three scans, 3,000 counts, level", [0.8, 1, 1.2], 3e3, 0, 0, 1500, false],
  ["three scans, 100,000 counts, level", [0.8, 1, 1.2], 1e5, 0, 0, 9000, false],
]) {
  // 25 materials, each measured by powers.length scans; the first scan of each has the spike at channel 600.
  const mean = (j) => base * (1 + wave * (Math.sin(j / (fitted ? 60 : 200)) + 2 * Math.exp(-(((j - 300) / 3) ** 2))));
  const clean = Array.from({ length: 25 * powers.length }, (_, k) => scan(1000, (j) => powers[k % powers.length] * mean(j) + (k % powers.length ? 0 : offset)));
  const hit = clean.map((row, k) => (k % powers.length ? row : row.map((v, j) => (j === 600 ? v + spike : v))));
  const groups = clean.map((_, k) => Math.floor(k / powers.length));
  const before = await pw.removeCosmicRays(scans(clean), { groups, readNoise: 5 });
  const after = await pw.removeCosmicRays(scans(hit), { groups, readNoise: 5 });
  // Three channels a spike; now and then a neighbour is high enough to come along.
  const found = Array.from(after.changes.row).filter((row, k) => row % powers.length === 0 && after.changes.column[k] === 600).length;
  const named = before.warnings.some((w) => w.includes("the line goes through zero"));
  check(
    `${what}: no channel of 25 clean groups replaced, 25 of 25 spikes repaired, ${fitted ? "with the offset" : "through zero with a warning"}`,
    before.changes.row.length === 0 && found === 25 && after.changes.row.length <= 85 && named === !fitted,
    `${before.changes.row.length} replaced in clean groups, ${found} spikes found, ${after.changes.row.length} channels replaced; ${before.warnings.join(" | ")}`,
  );
}
{
  const wide = (extra) => scans(Array.from({ length: 6 }, () => scan(2000, (j) => 2000 + 500 * Math.sin(j / 50), extra)));
  const groups = [0, 0, 1, 1, 1, 2];
  const low = await pw.removeCosmicRays(wide(8), { groups });
  const right = await pw.removeCosmicRays(wide(1), { groups });
  const t = gather("a noise 8 or 2.6 times the one given: nothing repaired, at most ten events a scan, one warning");
  t.same("reasons", low.scans.map((v) => v.reason), [...new Array(5).fill("GlobalMismatch"), "IncompleteGroup"]);
  t.same("events a scan", low.scans.map((v) => low.events.filter((e) => e.row === v.row).length), [10, 10, 10, 10, 10, 0]);
  t.is("a change", low.changes.row.length === 0);
  const warned = low.warnings.filter((w) => /noise ratio/.test(w));
  t.is(`warnings ${low.warnings.join(" | ")}`, warned.length === 1 && /^5 of 6 scans differ from their group by more than the noise of gain 1 and read noise 0 \(noise ratio [78]\.\d+; the limit is 3\)/.test(warned[0]) && /the gain or the read noise is too low/.test(warned[0]));
  t.is("a warning with the right noise", !right.warnings.length);
  // A noise 2.6 to 2.8 times the one given is under the limit of 3, but refuses the scans by the share of their channels.
  for (const times of [2.6, 2.7, 2.8]) {
    const r = await pw.removeCosmicRays(scans(Array.from({ length: 2 }, () => scan(2000, (j) => 2000 + 500 * Math.sin(j / 50), times))), { groups: [0, 0] });
    const ratios = r.scans.map((v) => v.noiseRatio);
    t.is(`${times} times: ${JSON.stringify(r.scans.map((v) => [v.reason, v.noiseRatio, v.review]))} ${r.warnings.join(" | ")}`, r.scans.every((v) => v.reason === "GlobalMismatch") && ratios.every((v) => v > 1.5 && v < 3) && r.warnings.length === 1 && /^2 of 2 scans differ .*\(noise ratio 2\.\d+; the limit is 3, but more than 5 % of the channels are over the threshold\), so nothing in them was repaired\..* the gain or the read noise is too low/.test(r.warnings[0]));
  }
  // Another material in part of the scan, with the right noise: refused, and no word about the noise.
  const other = await pw.removeCosmicRays(scans([0, 1].map((k) => scan(2000, (j) => 2000 + (k && j >= 500 && j < 640 ? 400 : 0)))), { groups: [0, 0] });
  t.is(`another material in 7 % of the channels: ${JSON.stringify(other.scans.map((v) => [v.reason, v.noiseRatio]))} ${other.warnings.join(" | ")}`, other.scans.every((v) => v.reason === "GlobalMismatch" && v.noiseRatio < 1.5) && !other.warnings.some((w) => /noise ratio/.test(w)));
  for (const row of [1, 3]) {
    const full = low.inspect(row);
    const mine = low.events.filter((e) => e.row === row);
    t.is(`review of row ${row}`, low.scans[row].review === full.review.reduce((s, v) => s + v, 0) && low.scans[row].review > 3 * mine.reduce((s, e) => s + e.width, 0));
    t.is(`the highest of row ${row}`, mine.every((e, k) => !k || e.first > mine[k - 1].last));
    // Every channel over the threshold outside the listed events scores no higher than the lowest listed peak.
    const lowest = Math.min(...mine.map((e) => e.peakScore));
    t.is(`a higher event of row ${row} is left out`, full.score.every((v, j) => v <= lowest || mine.some((e) => j >= e.first && j <= e.last)));
  }
  t.done();
}
{
  const readme = readFileSync(`${root}README.md`, "utf8");
  const section = readme.slice(readme.indexOf("## Repeat scans:"), readme.indexOf("\n## ", readme.indexOf("## Repeat scans:") + 5));
  const engine = readFileSync(`${root}crates/patworks-core/src/cosmic_rays.rs`, "utf8").split("#[cfg(test)]")[0];
  const reasons = [...new Set([...engine.matchAll(/"([A-Z][a-z]+[A-Z]\w+)"/g)].map((m) => m[1])), "IncompleteGroup"];
  const missing = reasons.filter((reason) => !section.includes(`| \`${reason}\` |`));
  check(`README.md explains the ${reasons.length} reasons, and how to keep scans of one material in one fold`, reasons.length === 8 && !missing.length && section.includes('method: "groups"') && readFileSync(`${root}docs/SCRIPT_RECIPES.md`, "utf8").split("## Repeat Raman scans")[1].split("\n## ")[0].includes('method: "groups"'), missing.join(", "));
}

{
  // README's way to keep the scans of one material in one fold.
  const groups = [7, 7, 8, 8, 9, 9, 10, 10];
  const data = scans(groups.map((g, k) => scan(60, (j) => (k % 2 ? 1 : 1.1) * (2000 + 300 * g * Math.exp(-(((j - 30) / 6) ** 2))))), { y: Float64Array.from(groups) });
  const fix = await pw.removeCosmicRays(data, { groups, readNoise: 5 });
  const repaired = new pw.Dataset({ ...fix.dataset, groups: groups.map(String), groupName: "material" });
  const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 1 })), repaired, { method: "groups" });
  check("the materials as groups of the repaired dataset: one fold each", cv.foldNames.length === 4 && [7, 8, 9, 10].every((g) => cv.foldNames.includes(String(g))), JSON.stringify(cv.foldNames));
}

console.log("\nA column of the dataset as groups\n");
{
  // Six rows of two materials, in a mixed order, as a table of repeat scans gives them.
  const lines = [triple[0], spiky[0], triple[1], triple[2], spiky[1]];
  const names = ["b", "a", "b", "b", "a"];
  const text = [["SampleID", "Shift", ...lines[0].map((_, j) => j + 1)], ...lines.map((row, i) => [names[i], i < 3 ? "early" : "late", ...row])].map((row) => row.join(",")).join("\n");
  const table = pw.datasets.fromTable(text, { repeatedIds: "number" });
  const options = { gain: 1, readNoise: 5 };
  const plain = ({ dataset, ...rest }) => JSON.stringify([rest, Array.from(dataset.X), dataset.ids], (key, value) => (ArrayBuffer.isView(value) ? Array.from(value) : value));
  const byList = await pw.removeCosmicRays(table, { ...options, groups: names });
  const byName = await pw.removeCosmicRays(table, { ...options, groups: "SampleID" });
  check("groups: \"SampleID\" gives what the list of its entries gives, and something was repaired", plain(byName) === plain(byList) && byName.events.some((event) => event.action === "replaced") && table.ids.join() === "b#1,a#1,b#2,b#3,a#2", `${byName.events.length} events, ${table.ids}`);
  check("... as groups: true after withGroups()", plain(await pw.removeCosmicRays(table.withGroups("SampleID"), { ...options, groups: true })) === JSON.stringify([...JSON.parse(plain(byList))]), "");
  const mean = byName.dataset.average({ by: "SampleID" });
  const p = table.cols;
  const hand = [[0, 2, 3], [1, 4]].flatMap((rows) => Array.from({ length: p }, (_, j) => rows.reduce((sum, row) => sum + byName.dataset.X[row * p + j], 0) / rows.length));
  check("... the repaired copy keeps the columns, and average() makes one spectrum per material", mean.ids.join() === "b,a" && mean.column("NumReplicates").values.join() === "3,2" && mean.X.every((v, k) => Math.abs(v - hand[k]) <= 1e-12 * Math.max(1, Math.abs(hand[k]))), mean.ids.join());
  const level = pw.datasets.fromTable(text, { repeatedIds: "number" });
  const [named, listed] = [await pw.estimateDetectorNoise(level, { method: "photonTransfer", groups: "SampleID" }), await pw.estimateDetectorNoise(level, { method: "photonTransfer", groups: names })];
  check("estimateDetectorNoise() takes the name too", JSON.stringify(named) === JSON.stringify(listed), "");
}

console.log("\nBackgroundFit\n");
/** `X` (rows) as a study with reference values and a rising axis. */
const study = (X, more = {}) => scans(X, { y: Float64Array.from(X, (_, i) => i % 5), ...more });
const flatten = (rows) => rows.flatMap((row) => Array.from(row));
for (const c of patworks.backgroundFit) {
  const data = scans(c.X);
  const fitted = await pw.fitStep(pw.backgroundFit(c.options), data);
  const t = gather(`PATworks: ${c.name}`);
  const { scale, iterations } = await fitted.details(data);
  t.near("scale", flatten(scale), c.scale.flat(), { rel: c.relTol ?? 0, abs: c.absTol ?? 0 });
  if (c.corrected) t.near("corrected", (await fitted.transform(data)).X, c.corrected.flat(), { abs: c.absTol });
  t.is(`${iterations} rounds`, iterations.every((k) => k >= 1 && k < 50));
  t.same("warnings", fitted.warnings, []);
  t.done();
}
for (const c of reference.backgroundFit.cases) {
  const data = scans(reference.backgroundFit.X);
  const fitted = await pw.fitStep(pw.backgroundFit({ ...c.options, background: reference.backgroundFit.background }), data);
  const t = gather(`NumPy: ${c.name}`);
  const got = await fitted.details(data);
  t.near("scale", flatten(got.scale), c.expected.scale.flat(), { abs: 1e-9 });
  t.near("baseline", flatten(got.baseline), c.expected.baseline.flat(), { abs: 1e-9 });
  t.near("iterations", got.iterations, [c.expected.iterations].flat());
  const out = await fitted.transform(data);
  t.near("corrected", out.X, c.expected.corrected.flat(), { abs: 1e-9 });
  t.near("background", flatten(got.background), got.scale.flatMap((a) => reference.backgroundFit.background[0].map((_, j) => a.reduce((s, v, k) => s + v * reference.backgroundFit.background[k][j], 0))), { abs: 1e-12 });
  t.done();
}
/**
 * What every step of this kind must do, on `data`: the same in the folds of a
 * cross-validation as fitted by hand, on a falling axis, a spectrum at a time,
 * and from a reopened recipe. `make(dataset)` gives the step for that dataset.
 * Without `mirror` the step draws variables by their position: the spectra then
 * keep their order, and only the numbers of the axis fall.
 */
async function anyPipeline(name, make, data, { mirror = true } = {}) {
  const t = gather(`${name}: folds by hand, a falling axis, one spectrum at a time, a reopened recipe`);
  const model = () => pw.pls({ components: 2 });
  const pipe = pw.pipeline(make(data), pw.snv(), model());
  const cv = await pw.crossValidate(pipe, data, { method: "venetian", folds: 3 });
  const by = new Array(data.rows);
  for (const fold of new Set(cv.foldIds)) {
    const [train, test] = [true, false].map((want) => data.select(data.ids.filter((_, i) => (cv.foldIds[i] !== fold) === want)));
    const first = await pw.fitStep(make(data), train);
    const [a, b] = [await first.transform(train), await first.transform(test)];
    const fit = await pw.pipeline(pw.snv(), model()).fit(a);
    (await fit.predict(b)).values.forEach((v, k) => (by[data.ids.indexOf(test.ids[k])] = v));
  }
  t.near("held-out predictions", cv.predictions.values, by, { abs: 1e-10 });
  const whole = await pw.fitStep(make(data), data);
  const out = await whole.transform(data);
  t.is("the same axis", Array.from(out.axis).join() === Array.from(data.axis).join());
  const back = (d) => new pw.Dataset({ ...d, axis: d.axis.slice().reverse(), X: Float64Array.from(d.X, (v, k) => !mirror ? v : d.X[Math.floor(k / d.cols) * d.cols + d.cols - 1 - (k % d.cols)]) });
  const falling = back(data);
  const mirrored = await (await pw.fitStep(make(falling), falling)).transform(falling);
  t.near("a falling axis", back(mirrored).X, out.X, { abs: 1e-9 });
  for (const i of [0, data.rows - 1]) t.same(`row ${i} alone`, Array.from((await whole.transform(data.select([data.ids[i]]))).X), Array.from(rowOf(out, i)));
  const fitted = await pipe.fit(data);
  const { template: again } = pw.openRecipe(JSON.stringify(pw.recipe({ study: data, window: [data.axis[0], data.axis.at(-1)], template: pipe })));
  t.same("the reopened recipe", Array.from((await (await again.fit(data)).predict(data)).values), Array.from((await fitted.predict(data)).values));
  t.done();
}
{
  const { X, background } = reference.backgroundFit;
  const many = Array.from({ length: 12 }, (_, i) => X[i % X.length].map((v, j) => v * (1 + 0.05 * i) + 0.02 * i * background[0][j] + 0.01 * Math.sin(i * j)));
  const data = study(many);
  const own = (d) => (d.axis[0] < d.axis[1] ? background : background.map((r) => r.slice().reverse()));
  await anyPipeline("polynomial", (d) => pw.backgroundFit({ background: own(d) }), data);
  await anyPipeline("whittaker, a dataset as background", (d) => pw.backgroundFit({ background: scans(own(d), { axis: d.axis }), baseline: "whittaker", lambda: 1e5 }), data);
  // The background by itself, and as a Float64Array, a list and a dataset: one step.
  const one = [background[0], Float64Array.from(background[0]), [background[0]], scans([background[0]])];
  const made = await Promise.all(one.map(async (b) => Array.from((await (await pw.fitStep(pw.backgroundFit({ background: b }), data)).transform(data)).X).join()));
  check("one background as a list, a Float64Array, one row or a dataset: the same numbers", new Set(made).size === 1);
  const p = data.cols;
  const line = Array.from({ length: p }, (_, j) => 5 + 0.1 * j);
  const doubt = await pw.fitStep(pw.backgroundFit({ background: [line, background[0]], nonNegativeScale: false }), data);
  check("a background inside the baseline: a warning, its amount is 0", doubt.warnings.length === 1 && doubt.warnings[0].startsWith("Background 1 lies inside the baseline") && (await doubt.details(data)).scale.every((a) => a[0] === 0 && a[1] !== 0), doubt.warnings.join(" | "));
  const wide = Array.from({ length: p }, (_, j) => 5 + 0.1 * j + 1e-3 * background[0][j]);
  const little = await pw.fitStep(pw.backgroundFit({ background: wide }), data);
  check("a background almost inside it: a warning", little.warnings.length === 1 && /^Background 1 is almost a mix of the baseline: only \d\.\de-\d of it is its own, so its amount means little\.$/.test(little.warnings[0]), little.warnings.join(" | "));
  const short = await pw.fitStep(pw.backgroundFit({ background, maxIterations: 1 }), data);
  await short.transform(data.select(data.ids.slice(3)));
  check("a spectrum that stops at maxIterations is named, by its id", short.warnings.length === 1 && short.warnings[0].endsWith("in 9 of 9 spectra; the first is row s3."), short.warnings.join(" | "));
  const flat = scans([new Array(p).fill(0.1), background[0].map((v) => 0.4 + 1.3 * v)]);
  for (const baseline of ["polynomial", "whittaker"]) check(`only background and ${baseline} baseline: exactly 0`, (await (await pw.fitStep(pw.backgroundFit({ background: background[0], baseline }), flat)).transform(flat)).X.every((v) => v === 0));
  const { notes } = pw.openRecipe(JSON.stringify(pw.recipe({ study: data, window: [data.axis[0], data.axis.at(-1)], template: pw.pipeline(pw.backgroundFit({ background }), pw.pls({ components: 1 })) })));
  check("a recipe says that it holds the backgrounds", notes.some((note) => note.includes("(BackgroundFit) uses 2 spectra stored in the recipe")), notes.join(" | "));

  // What the documents say of the two settings that rounding decides.
  const said = (option) => new RegExp(`^\\| ${option}[^|]*\\| ([^|]*) \\|`, "m").exec(readFileSync(root + "docs/library/preprocessing.md", "utf8").split("## BackgroundFit")[1])[1];
  const q = 100;
  const t = Array.from({ length: q }, (_, j) => -1 + (2 * j) / (q - 1));
  const glass = t.map((v) => Math.exp(-(((v + 0.2) / 0.3) ** 2)));
  const noisy = scans([0.5, 1, 2].map((a, i) => t.map((v, j) => Math.exp(-(((v - 0.3) / 0.03) ** 2)) + a * glass[j] + 0.2 + 0.1 * v + 0.01 * Math.sin((i + 1) * j * j * 0.7))));
  const fit = async (options, data = noisy) => {
    const fitted = await pw.fitStep(pw.backgroundFit({ background: glass, ...options }), data);
    return { X: (await fitted.transform(data)).X, warnings: fitted.warnings };
  };
  const most = (a, b) => a.reduce((top, v, k) => Math.max(top, Math.abs(v - b[k])), 0);
  const thrice = scans(Array.from({ length: 3 }, (_, i) => Array.from(rowOf(noisy, i), (v) => 3 * v)));
  const moved = async (asymmetry) => most((await fit({ asymmetry }, thrice)).X.map((v) => v / 3), (await fit({ asymmetry })).X);
  const [atNone, atLittle] = [await moved(0), await moved(0.001)];
  check(`noisy spectra and the same times 3: ${atNone.toExponential(0)} apart with asymmetry 0, ${atLittle.toExponential(0)} with 0.001, and the Library says what 0 is for`, atNone > 1e-3 && atLittle < 1e-10 && said("asymmetry").includes("Exactly 0 or 1 is for spectra without noise only"), said("asymmetry"));
  const straight = await fit({ order: 1 });
  const stiff = await Promise.all([1e10, 1e12, 1e13].map((lambda) => fit({ baseline: "whittaker", lambda })));
  const lost = [1, 2].map((k) => most(stiff[k].X, straight.X));
  check(`a Whittaker curve so stiff that it is a line: off by ${lost.map((v) => v.toExponential(0))} at lambda 1e12 and 1e13, a warning says 1e-4 and 1e-3, none at 1e10, and the Library tells of it`, lost[0] > 1e-6 && lost[0] < 1e-3 && lost[1] > 1e-5 && lost[1] < 1e-2 && !stiff[0].warnings.length && [1, 2].every((k) => stiff[k].warnings[0]?.includes(`off by about ${["1e-4", "1e-3"][k - 1]} of their height`)) && said("lambda").includes("From 1e11 on it costs digits"), JSON.stringify([lost, stiff.map((v) => v.warnings)]));
}

console.log("\nBEADS\n");
const longScan = reference.beads.long.X.flat();
{
  const { dense, scene } = patworks.beads;
  const small = scene.lambdas;
  const t = gather("PATworks: the dense system of 71 points");
  const one = scans([dense.X.flat()]);
  t.near("signal", flatten((await (await pw.fitStep(pw.beads(dense.options), one)).details(one)).signal), dense.signal.flat(), { abs: dense.absTol });
  t.done();
  const { cases } = reference.beads;
  const X = reference.beads.X.flat();
  const long = { ...reference.beads.long, X: longScan };
  const root = (values) => Math.sqrt(values.reduce((s, v) => s + v * v, 0) / values.length);
  for (const solver of ["original", "pcg"]) {
    const data = scans([long.X]);
    const { baseline, signal } = await (await pw.fitStep(pw.beads({ solver, lambdas: small }), data)).details(data);
    const [offBase, offPeaks] = [root(baseline[0].map((v, j) => v - 0.6 - 0.5 * Math.sin((Math.PI * (j + 1)) / 800))), root(signal[0].map((v, j) => v - Math.exp(-(((j - 249) / 5) ** 2)) - 0.7 * Math.exp(-(((j - 519) / 8) ** 2))))];
    check(`PATworks' scene, ${solver}: baseline off by ${offBase.toFixed(4)} (< ${scene.maxBaselineError}), peaks by ${offPeaks.toFixed(4)} (< ${scene.maxSignalError})`, offBase < scene.maxBaselineError && offPeaks < scene.maxSignalError);
    for (const c of [{ name: "long", X: long.X, ...long }, ...cases.map((v) => ({ ...v, X }))]) {
      if (solver === "original" && c.options.filterOrder === 2) continue;
      const rows = scans([c.X]);
      const u = gather(`NumPy: ${c.name}, ${solver}`);
      const abs = solver === "pcg" || c.options.cutoff === 0.045 ? 1e-9 : 1e-6;
      const fitted = await pw.fitStep(pw.beads({ ...c.options, solver }), rows);
      const got = await fitted.details(rows);
      u.near("signal", flatten(got.signal), c.expected.signal.flat(), { abs });
      u.near("baseline", flatten(got.baseline), c.expected.baseline.flat(), { abs });
      u.is(`residual ${got.residual}`, got.residual.length === 1 && got.residual[0] >= 0 && got.residual[0] < 1e-5);
      u.near("corrected", (await fitted.transform(rows)).X, c.X.map((v, j) => v - got.baseline[0][j]), { abs: 1e-15 });
      u.near("denoised", (await (await pw.fitStep(pw.beads({ ...c.options, solver, output: "denoised" }), rows)).transform(rows)).X, got.signal[0]);
      u.same("warnings", fitted.warnings, []);
      u.done();
    }
  }
  const twelve = study(Array.from({ length: 12 }, (_, i) => X.map((v, j) => v * (1 + 0.05 * i) + 0.1 * (i % 5) * Math.exp(-(((j - 100) / 4) ** 2)))));
  await anyPipeline("original", () => pw.beads({ lambdas: small, cutoff: 0.045 }), twelve);
  await anyPipeline("pcg, order 2, denoised", () => pw.beads({ solver: "pcg", filterOrder: 2, lambdas: small, maxIterations: 6, output: "denoised" }), twelve);
  const pad = async (options, data) => (await pw.fitStep(pw.beads(options), data)).properties.FittedPadding;
  check("the padding: ceil(0.5 / cutoff), at most one less than the variables", (await pad({}, twelve)) === 84 && (await pad({ cutoff: 0.001 }, twelve)) === 199 && (await pad({ padding: 3 }, twelve)) === 3 && (await pad({ padding: 0 }, twelve)) === 0);
  const counts = scans(twelve.ids.map((_, i) => Array.from(rowOf(twelve, i), (v) => v * 8000)));
  const said = (await pw.fitStep(pw.beads(), counts)).warnings;
  const numbers = /^The spectra are about ([\d,]+) high and the first weight is 0\.4\. BEADS will keep part of the background in the corrected spectra\. Try lambdas: \[(\d+), (\d+), (\d+)\] with solver: "pcg", or normalise the spectra before this step, with lambdas of about 0\.04, 0\.4 and 0\.32 times their new height\.$/.exec(said[0] ?? "")?.slice(1).map((v) => Number(v.replace(",", "")));
  check(`weights of 0.4 on counts: ${said}`, said.length === 1 && [1, 10, 8].every((k, i) => Math.abs(numbers[i + 1] / (0.04 * k * numbers[0]) - 1) < 0.02));
  check("... and none with those weights, nor on spectra of height 1", !(await pw.fitStep(pw.beads({ lambdas: numbers.slice(1) }), counts)).warnings.length && !(await pw.fitStep(pw.beads(), twelve)).warnings.length);
  const { counts: large } = reference.beads;
  const raw = scans(large.X);
  const exact = await (await pw.fitStep(pw.beads({ ...large.options, solver: "pcg" }), raw)).details(raw);
  const v = gather("NumPy: counts of 11,000, pcg, to 1e-7 of the height");
  v.near("signal", flatten(exact.signal), large.expected.signal.flat(), { abs: 1e-3 });
  v.near("baseline", flatten(exact.baseline), large.expected.baseline.flat(), { abs: 1e-3 });
  v.done();
  const low = await pw.fitStep(pw.beads({ cutoff: 0.001, lambdas: small }), scans([long.X]));
  await low.transform(scans([long.X]));
  check(`the original solver at cutoff 0.001: ${low.warnings}`, low.warnings.length === 1 && /^The original solver of BEADS is off by about \de-\d of the highest value in the last round, in 1 of 1 spectra, and the rounds before it can add several times that; the first is row s0\. Use solver: "pcg"\.$/.test(low.warnings[0]));

  // Counts, with the default weights. The first four passed while only the residual of the equations was looked at, off by 0.5 to 3 % of the height.
  const far = [];
  const ends = { right: 0, refused: 0 };
  const uniform = (k) => ((Math.sin(k * 12.9898) * 43758.5453) % 1 + 1) % 1;
  for (const [height, p, cutoff, filterOrder, must] of [[3e5, 3000, 0.003, 1, true], [1e3, 1000, 0.02, 2, true], [1e4, 1000, 0.003, 1, true], [1e4, 1000, 0.02, 2, true], [1e4, 1000, 0.006, 1, false], [1, 1000, 0.006, 1, false]]) {
    const amounts = Array.from({ length: 8 }, (_, i) => uniform(i + 1));
    const data = study(amounts.map((c, i) => Array.from({ length: p }, (_, j) => {
      const noise = Math.sqrt(-2 * Math.log(1 - uniform(i * p + j + 100))) * Math.cos(2 * Math.PI * uniform(i * p + j + 50000));
      const v = height * ((0.5 + c) * Math.exp(-(((j - 0.3 * p) / 5) ** 2)) + 0.7 * Math.exp(-(((j - 0.65 * p) / 8) ** 2)) + 0.6 + 0.5 * Math.sin((Math.PI * j) / p) + 0.01 * noise);
      return height >= 1000 ? Math.round(v) : v;
    })));
    const end = async (solver, run) => run(pw.beads({ solver, cutoff, filterOrder })).then((value) => ({ value }), (error) => ({ error }));
    const alone = async (step) => (await (await pw.fitStep(step, data)).transform(data)).X;
    const folds = async (step) => (await pw.crossValidate(pw.pipeline(step, pw.meanCenter(), pw.pls({ components: 1 })), data, { folds: 4 })).rmse;
    const [right, got, inFolds] = [await end("pcg", alone), await end("original", alone), await end("original", folds)];
    const refused = (o) => o.error?.message.includes("BEADSConvergence") || o.error?.details?.id === "patworks:preprocessing:BEADSConvergence";
    const off = got.value ? got.value.reduce((most, v, k) => Math.max(most, Math.abs(v - right.value[k])), 0) / height : 0;
    if (right.error || off > 1e-3 || Boolean(got.error) !== Boolean(inFolds.error) || (got.error && !(refused(got) && refused(inFolds))) || (must && !got.error)) far.push(`height ${height}, cutoff ${cutoff}, order ${filterOrder}: off by ${off}, ${got.error?.message ?? "no error"} / ${inFolds.error?.message ?? "no error in the folds"}`);
    ends[got.error ? "refused" : "right"]++;
  }
  check(`the original solver on counts, in six settings: right to 0.001 of the height beside pcg (${ends.right}), or refused, also in a cross-validation (${ends.refused})`, !far.length && ends.right === 2, far.join("\n         "));

  // The error of the last round is not that of the answer: two spectra on counts that pass and are off by more than 0.001 beside pcg (an independent solve in more digits confirms pcg). So no document may name a limit.
  const documents = Object.fromEntries(["README.md", "docs/PORTING.md", "docs/library/preprocessing.md", "web/library-data.json", "docs/SCRIPT_RECIPES.md"].map((name) => [name, readFileSync(new URL("../" + name, import.meta.url), "utf8").replace(/\\"/g, '"').replace(/\s+/g, " ")]));
  const slope = Array.from({ length: 2000 }, (_, j) => Math.round(1e4 * (0.6 * Math.exp(-(((j - 600) / 5) ** 2)) + 0.42 * Math.exp(-(((j - 1300) / 8) ** 2)) - 0.5 - (0.5 * j) / 2000)));
  const bumps = Array.from({ length: 1000 }, (_, j) => {
    const noise = Math.sqrt(-2 * Math.log(1 - uniform(36000 + j + 100))) * Math.cos(2 * Math.PI * uniform(36000 + j + 50000));
    return Math.round(1e5 * ((0.5 + uniform(37)) * Math.exp(-(((j - 300) / 5) ** 2)) + 0.7 * Math.exp(-(((j - 650) / 8) ** 2)) + 0.6 + 0.5 * Math.sin((Math.PI * j) / 1000) + 0.01 * noise));
  });
  const passes = [];
  for (const [row, options] of [[slope, { cutoff: 0.05, filterOrder: 2, asymmetry: 50 }], [bumps, { cutoff: 0.02, filterOrder: 2 }]]) {
    const run = async (solver) => (await (await pw.fitStep(pw.beads({ ...options, solver }), scans([row]))).transform(scans([row]))).X;
    const [quick, right] = [await run("original"), await run("pcg")];
    passes.push(quick.reduce((most, v, j) => Math.max(most, Math.abs(v - right[j])), 0) / Math.max(...row.map(Math.abs)));
  }
  const limits = [["README.md", "can add several times that"], ["docs/PORTING.md", "an answer that passes can still be off by more"], ["docs/library/preprocessing.md", "at times by several times that, also without a warning"], ["web/library-data.json", "at times by several times that, also without a warning"]].filter(([name, words]) => !documents[name].includes(words) || /no spectrum that passed|stops with an error beyond that|off by more than about 0\.001/.test(documents[name])).map(([name]) => name);
  check(`original lets answers pass that are off by ${passes.map((v) => v.toPrecision(2)).join(" and ")} of the height, and no document names a limit`, passes.every((v) => v > 1e-3 && v < 0.02) && !limits.length, limits.join(", "));

  const tall = [925800, 1022912, 1133832, 1252320, 1080612, 989613];
  // The advice to divide counts by their height, followed to the letter: with the weights that the message names the peaks are those that pcg finds on the counts, to 0.005 of the height (BEADS rounds its penalties off at a fixed 0.001, which is more of a spectrum of height 1). With the defaults, or the weights of the counts, nothing is left of them, and nothing warns.
  const high = bumps.map((v) => v * 10);
  const height = Math.max(...high);
  const fit = [0.04, 0.4, 0.32].map((v) => v * height);
  const top = async (row, options) => {
    const step = await pw.fitStep(pw.beads({ ...options, output: "denoised" }), scans([row]));
    const out = (await step.transform(scans([row]))).X;
    return { peak: Math.max(...out) / Math.max(...row), warnings: step.warnings.length };
  };
  const refusalOf = async (row, options) => top(row, options).then(() => "", (error) => error.message);
  const named = (message, before) => message.slice(message.indexOf(before)).match(/0\.04, 0\.4(?:,| and) 0\.32/)?.[0].split(/,| and /).map(Number);
  const messages = [
    ["original", await refusalOf(high, { lambdas: fit }), "divide the spectra by their height"],
    ["pcg", await refusalOf(tall, { solver: "pcg", cutoff: 0.45, lambdas: [4e4, 4e5, 3.2e5] }), "Divide the spectra by their height"],
    ["fitStep", (await pw.fitStep(pw.beads(), scans([high]))).warnings[0] ?? "", "normalise the spectra before this step"],
  ];
  const wanted = await top(high, { solver: "pcg", lambdas: fit });
  const flattened = await top(high.map((v) => v / height), {});
  const wrong = [];
  for (const [who, message, before] of messages) {
    const lambdas = message.includes(before) ? named(message, before) : undefined;
    const got = await top(high.map((v) => v / height), lambdas ? { lambdas } : {});
    if (!lambdas || Math.abs(got.peak - wanted.peak) > 5e-3 || got.warnings) wrong.push(`${who}: peak ${got.peak} for ${wanted.peak}; ${message}`);
  }
  for (const name of ["README.md", "docs/library/preprocessing.md", "web/library-data.json"]) if (!/divide the spectra by their height, with `?lambdas`? of (about )?\[?0\.04, 0\.4/.test(documents[name])) wrong.push(name);
  check(`counts divided by their height as each message says: the highest peak is ${wanted.peak.toFixed(3)} of the height with pcg on the counts, and the same to 0.005 after the division (${flattened.peak.toFixed(3)} with the defaults, and ${flattened.warnings} warnings)`, !wrong.length && flattened.peak < 0.2 * wanted.peak && !flattened.warnings, wrong.join("\n         "));

  const few = (row, height) => pw.fitStep(pw.beads({ solver: "pcg", cutoff: 0.45, lambdas: [0.04, 0.4, 0.32].map((v) => v * height) }), scans([row])).then((step) => step.transform(scans([row]))).then(() => "", (error) => error.message);
  const [refusal, divided] = [await few(tall, 1e6), await few(tall.map((v) => v / 1e6), 1)];
  check("pcg refuses 6 variables near 1,000,000 counts, not divided by the height as it advises, and README.md says so", refusal.includes("Divide the spectra by their height") && !divided && documents["README.md"].includes("At that height a few spectra of 6 and of 15 variables were refused already"), `${refusal} | ${divided}`);
}

console.log("\nVSN\n");
{
  const { cases, grid } = patworks.vsn;
  for (const c of cases) {
    const t = gather(`PATworks: ${c.name}, with any seed`);
    const [data, future] = [scans(c.X), scans(c.future)];
    for (const seed of [0, 2, 9, 2300]) {
      const fitted = await pw.fitStep(pw.vsn({ ...c.options, seed }), data);
      const weights = fitted.properties.Weights;
      if (c.weights) t.near("weights", weights, c.weights, { abs: c.weightsAbsTol });
      t.is("unit weights", (c.unitWeights ?? []).every((j) => weights[j] === 1));
      t.is("zero weights", (c.zeroWeights ?? []).every((j) => weights[j] === 0));
      const out = await fitted.transform(future);
      if (c.equalRowsTol) t.near("spectra that differ in the band and in scatter alone", rowOf(out, 0).filter((_, j) => c.unitWeights.includes(j)), rowOf(out, 1).filter((_, j) => c.unitWeights.includes(j)), { abs: c.equalRowsTol });
    }
    t.done();
  }
  const { Candidates: tried } = (await pw.fitStep(pw.vsn(grid.options), scans(grid.X))).properties;
  check("PATworks: 5 orders and 7 tolerances are 35 candidates", tried.length === 35 && new Set(tried.map((c) => c.NumParameters)).size === 5);
  const { X } = reference.vsn;
  const data = scans(X);
  for (const c of reference.vsn.cases) {
    const t = gather(`NumPy: ${c.name}`);
    const fitted = await pw.fitStep(pw.vsn(c.options), data);
    const got = fitted.properties;
    t.same("couples", got.PairIndices, c.expected.pairs);
    t.same("parameters", got.NumParametersFitted, c.expected.numParameters);
    t.near("tolerance", got.ToleranceFitted, c.expected.tolerance, { rel: 1e-14 });
    t.near("shares", got.InlierProbability, c.expected.probability, { rel: 1e-15 });
    t.near("scores", got.Candidates.map((v) => v.Score), c.expected.candidates.map((v) => v.score), { rel: 1e-12, abs: 1e-15 });
    t.near("corrected", (await fitted.transform(data.select(data.ids.slice(0, 4)))).X, c.expected.corrected.flat(), { rel: 1e-10, abs: 1e-11 });
    t.done();
  }
  await anyPipeline("defaults", () => pw.vsn(), study(X), { mirror: false });
  await anyPipeline("a list to choose from", () => pw.vsn({ numParameters: [1, 2, 3], residualTolerance: "auto", numCouples: 20, numIterations: 30, seed: 1 }), study(X), { mirror: false });
  const all = await pw.fitStep(pw.vsn(), data);
  const first = data.ids.slice(0, Math.ceil(data.rows / 2));
  check("other calibration spectra, other weights: it is fitted again in each fold", JSON.stringify(all.properties.Weights) !== JSON.stringify((await pw.fitStep(pw.vsn(), data.select(first))).properties.Weights));

  // One flat spectrum: named, or zeros; and what details() says of it.
  const some = scans([X[0], X[1].map(() => 3), X[2]]);
  const zero = await pw.fitStep(pw.vsn({ zeroScale: "zero" }), data);
  const said = await zero.details(some);
  const out = await zero.transform(some);
  check('a flat spectrum with zeroScale: "zero" is zeros', rowOf(out, 1).every((v) => v === 0) && rowOf(out, 0).some((v) => v !== 0));
  check("details(): amplitude x scaledSpread is the divisor, and which are flat", JSON.stringify(said.flat) === "[false,true,false]" && Number.isNaN(said.divisor[1]) && [0, 2].every((i) => said.divisor[i] === said.amplitude[i] * said.scaledSpread[i]), JSON.stringify(said));

  // PATworks' NormalizationReportTest vsnRetainsSequentialFactorsAndFlatStatus.
  const ref = [2, 6, 3, 5, 4, 7];
  const own = scans([ref, ref.map((v) => 2 * v + 2), ref.map((v) => 3 * v - 1), ref.map((v) => 4 * v + 1)]);
  const step = pw.vsn({ numParameters: 2, numCouples: 6, numIterations: 32, residualTolerance: 1e-8, seed: 4 });
  const later = scans([...[0, 1, 2, 3].map((i) => Array.from(rowOf(own, i))), new Array(6).fill(1)]);
  const r = await pw.normalizationReport([step], later, { fitOn: own });
  const [learned, line] = [await pw.fitStep(step, own), r.scans[4]];
  const t = gather("PATworks: normalizationReport of VSN keeps both factors and says which spectrum is flat");
  t.same("the actions", r.scans.map((s) => s.action), ["divide", "divide", "divide", "divide", "reject"]);
  t.is(`the reason of the flat one: ${line.reason}`, line.needsReview && line.reason !== "");
  t.near("divisors", r.scans.slice(0, 4).map((s) => s.rawDivisor), r.scans.slice(0, 4).map((s) => s.amplitude * s.scaledSpread), { rel: 1e-14 });
  t.same("the variables with a weight", r.bandSets[0].indices, learned.properties.Weights.flatMap((w, j) => (w ? [j] : [])));
  t.near("their weights", r.bandSets[0].weights, learned.properties.Weights.filter((w) => w), {});
  t.same("the same spectra as transform()", Array.from(r.transformed.X.slice(0, 24)), Array.from((await learned.transform(own)).X));
  t.done();
  const pipe = pw.pipeline(pw.snv(), pw.vsn({ numCouples: 20, numIterations: 30 }), pw.pls({ components: 2 }));
  const fit = await pipe.fit(study(X));
  const report = await pw.normalizationReport(fit, study(X), { step: 1, fitOn: study(X) });
  const plain = await (await pw.fitSteps([pw.snv(), pw.vsn({ numCouples: 20, numIterations: 30 })], study(X))).transform(study(X));
  check("... behind another step, from a fitted pipeline: the numbers of that pipeline", report.method === "VSN" && JSON.stringify(Array.from(report.transformed.X)) === JSON.stringify(Array.from(plain.X)));
  for (const [what, run, code, words] of [
    ["... which asks for the calibration spectra", () => pw.normalizationReport(fit, study(X), { step: 1 }), "INVALID_OPTION", "fitOn"],
    ["... and refuses others", () => pw.normalizationReport(fit, study(X), { step: 1, fitOn: study(X.map((row) => row.map((v) => 1.01 * v))) }), "INVALID_OPTION", "fitOn"],
    ["... and refuses VSN before another normaliser", () => pw.normalizationReport([pw.vsn(), pw.snv()], study(X), { step: 1, fitOn: study(X) }), null, "VSN"],
  ]) {
    const error = await run().then(() => null, (e) => e);
    check(what, error !== null && (!code || error.code === code) && error.message.includes(words), `${error?.code}: ${error?.message}`);
  }
}

console.log("\nRefusals\n");
const pair = scans(spiky, { ids: ["a1", "a2"] });
const six = scans([...triple, ...triple]);
const gapped = scans([[1, NaN, 3, 4], [1, 2, Infinity, 4], [1, 2, 3, 4]], { ids: ["a1", "a2", "a3"] });
const same = (n) => new Array(n).fill("a");
const cosmic = (data, options) => () => pw.removeCosmicRays(data, options);
const estimate = (X, options) => () => pw.estimateDetectorNoise(X, options);
// Repeats whose noise falls as the counts rise: a real estimate with a negative gain.
const falls = await pw.estimateDetectorNoise([0, 1, 2, 3].map(() => scan(200, (j) => 3000 + 4000 * Math.exp(-(((j - 90) / 9) ** 2)), 0).map((v) => v + Math.sqrt(8000 - v) * normal())), { method: "photonTransfer" });
const ramp = [0, 1].map((r) => Array.from({ length: 10 }, (_, k) => 10 * k + r * (1 + (k % 3))));
for (const [what, run, code, id, words] of [
  ["no groups", cosmic(pair, {}), "INVALID_OPTION", null, "removeCosmicRays needs groups: one entry per spectrum that says which spectra are repeat scans of the same material."],
  ["no options", cosmic(pair, undefined), "INVALID_OPTION", null, "removeCosmicRays needs groups"],
  ["groups of the wrong length", cosmic(six, { groups: same(5) }), "SHAPE_MISMATCH", "CosmicRayGroups", "groups has 5 entries for 6 spectra."],
  ["an empty group", cosmic(pair, { groups: ["a", ""] }), "SHAPE_MISMATCH", "CosmicRayGroups", 'groups[1] is ""'],
  ["groups of two kinds", cosmic(pair, { groups: ["1", 1] }), "SHAPE_MISMATCH", "CosmicRayGroups", "all of the same kind"],
  ["the groups of a dataset without any", cosmic(pair, { groups: true }), "SHAPE_MISMATCH", "CosmicRayGroups", "it has no groups"],
  ["groups under another name", cosmic(scans(spiky, { groups: ["a", "a"], groupName: "Batch" }), { groups: "Sample" }), "SHAPE_MISMATCH", "CosmicRayGroups", 'its groups are named "Batch"'],
  ["a column that is not there", cosmic(pair.withSamples([{ name: "SampleID", values: ["a", "a"] }]), { groups: "Sample" }), "SHAPE_MISMATCH", "CosmicRayGroups", "it has no groups; its columns are SampleID."],
  ["a column with a missing entry", cosmic(pair.withSamples([{ name: "SampleID", values: ["a", ""] }]), { groups: "SampleID" }), "MISSING_LABEL", null, "1 row has no SampleID (a2)"],
  ["gaps", cosmic(gapped, { groups: same(3) }), "NON_FINITE", "CosmicRayNonFinite", "Spectra a1, a2 have missing or infinite values. Cut those channels first; a filled value must not be compared with a measured one."],
  ["two channels", cosmic(scans([[1, 2], [1, 2]]), { groups: same(2) }), "INVALID_OPTION", "CosmicRayChannels", "At least 3 channels are needed; there are 2."],
  ["pair with three scans", cosmic(scans(triple), { groups: same(3), method: "pair" }), "INVALID_OPTION", "CosmicRayGroupSize", 'method "pair" needs groups of 2 scans; group a has 3. Use method: "auto".'],
  ["replicates with two", cosmic(pair, { groups: same(2), method: "replicates" }), "INVALID_OPTION", "CosmicRayGroupSize", 'method "replicates" needs groups of 3 or more scans; group a has 2.'],
  ["the read noise twice", cosmic(pair, { groups: same(2), readNoise: 5, readVariance: 25 }), "INVALID_OPTION", "CosmicRayNoiseConflict", "Give the read noise once: readNoise and readVariance were both given."],
  ["noiseModel and gain", cosmic(pair, { groups: same(2), noiseModel: lit, gain: 2 }), "INVALID_OPTION", "CosmicRayNoiseConflict", "noiseModel already sets gain"],
  ["noiseModel and readNoise", cosmic(pair, { groups: same(2), noiseModel: darkModel, readNoise: 2 }), "INVALID_OPTION", "CosmicRayNoiseConflict", "noiseModel already sets readNoise"],
  ["a noiseModel of another kind", cosmic(pair, { groups: same(2), noiseModel: { gain: 2 } }), "INVALID_OPTION", "CosmicRayNoiseModel", "noiseModel must be the result of pw.estimateDetectorNoise."],
  ["a noiseModel with a negative read variance", cosmic(pair, { groups: same(2), noiseModel: { method: "photonTransfer", gain: 2, readVariance: -3 } }), "INVALID_OPTION", "CosmicRayNoiseModel", "take the read variance from dark scans"],
  [`a noiseModel with the gain ${falls.gain.toPrecision(3)}`, cosmic(pair, { groups: same(2), noiseModel: falls }), "INVALID_OPTION", "CosmicRayNoiseModel", `The gain of noiseModel is not positive (${falls.gain.toPrecision(3)}): in those scans the noise does not grow with the counts.`],
  ["ubs on negative counts", cosmic(scans(spiky.map((row) => row.map((v) => v - 9000))), { groups: same(2), method: "ubs" }), "INVALID_OPTION", "CosmicRayNegativeVariance", 'Group a: Negative counts need a read variance: method "ubs" cannot set its limit.'],
  ["repeated scanIds", cosmic(pair, { groups: same(2), scanIds: ["3", "3"] }), "INVALID_OPTION", "CosmicRayScanIDs", 'scanIds must differ inside the dataset; "3" is given twice.'],
  ["too few scanIds", cosmic(pair, { groups: same(2), scanIds: [3] }), "INVALID_OPTION", "CosmicRayScanIDs", "one text or number per spectrum (2)"],
  ["xAxis", cosmic(pair, { groups: same(2), xAxis: [1, 2] }), "INVALID_OPTION", null, "The axis is the dataset's own."],
  ["an unknown option", cosmic(pair, { groups: same(2), treshold: 4 }), "INVALID_OPTION", null, '"treshold" is not an option of removeCosmicRays'],
  ["threshold 0", cosmic(pair, { groups: same(2), threshold: 0 }), "INVALID_OPTION", null, "threshold must be over 0"],
  ["maxFlagFraction 2", cosmic(pair, { groups: same(2), maxFlagFraction: 2 }), "INVALID_OPTION", null, "maxFlagFraction must be over 0 and at most 1"],
  ["width 1.5", cosmic(pair, { groups: same(2), width: 1.5 }), "INVALID_OPTION", null, "width must be a whole number"],
  ["saturationLevel NaN", cosmic(pair, { groups: same(2), saturationLevel: NaN }), "INVALID_OPTION", null, "saturationLevel must be a number"],
  ["a plain matrix", cosmic({ X: [1], rows: 1 }, { groups: ["a"] }), "INVALID_OPTION", null, "removeCosmicRays needs a dataset."],
  ["one dark scan", estimate([[1, 2, 3]]), "SHAPE_MISMATCH", "DetectorNoiseRepeats", "At least two repeat scans are needed; there is 1."],
  ["darks with a gap", estimate(gapped), "NON_FINITE", "DetectorNoiseNonFinite", "Spectra a1, a2"],
  ["darks with groups", estimate(ramp, { groups: [1, 1] }), "INVALID_OPTION", "DetectorNoiseOption", 'groups applies to method: "photonTransfer" only.'],
  ["saturated darks", estimate(ramp, { saturationLevel: -5 }), "FIT_FAILED", "DetectorNoiseSaturated", "saturation level (-5)"],
  ["a group with one scan", estimate(ramp, { method: "photonTransfer", groups: ["low", "high"] }), "SHAPE_MISMATCH", "DetectorNoiseRepeats", "Group high has one scan; each group needs at least two."],
  ["groups for other rows", estimate(ramp, { method: "photonTransfer", groups: [1] }), "SHAPE_MISMATCH", "DetectorNoiseGroups", "groups has 1 entry for 2 spectra."],
  ["a dark of another width", estimate(ramp, { method: "photonTransfer", dark: [1, 2] }), "SHAPE_MISMATCH", "DetectorNoiseWidth", "dark has 2 values; the spectra have 10 channels."],
  ["five channels", estimate(ramp.map((r) => r.slice(0, 5)), { method: "photonTransfer" }), "FIT_FAILED", "DetectorNoiseTooFew", "At least 8 unsaturated channels are needed; 5 remain."],
  ["one level", estimate([new Array(10).fill(5), new Array(10).fill(5)], { method: "photonTransfer" }), "FIT_FAILED", "DetectorNoiseLevels", "The levels do not vary"],
  ["method \"dark\"", estimate(ramp, { method: "dark" }), "INVALID_OPTION", null, 'method must be "darks" or "photonTransfer"'],
  ["backgroundFit without a background", () => pw.fitStep(pw.backgroundFit(), pair), "INVALID_OPTION", "MissingBackground", "BackgroundFit needs the measured background"],
  ["a background of another length", () => pw.fitStep(pw.backgroundFit({ background: [1, 2, 3] }), pair), "INVALID_OPTION", "BackgroundSize", `background must have ${pair.cols} values per spectrum; it has 3. Give one row per background.`],
  ["a background of zeros", () => pw.fitStep(pw.backgroundFit({ background: new Array(pair.cols).fill(0) }), pair), "INVALID_OPTION", "BackgroundSize", "background 1 is all zeros"],
  ["a background on another axis", () => pw.fitStep(pw.backgroundFit({ background: scans(spiky, { axis: pair.axis.map((v) => v + 1) }) }), pair), "INVALID_OPTION", "BackgroundSize", "the background is on another axis"],
  ["a background with a gap", () => pw.backgroundFit({ background: gapped }), "INVALID_OPTION", null, "the background must be whole spectra. These rows have missing or infinite spectra: a1, a2."],
  ["an unknown option of backgroundFit", () => pw.backgroundFit({ indices: [1] }), "INVALID_OPTION", null, '"indices" is not an option of backgroundFit()'],
  ["asymmetry 2", () => pw.fitStep(pw.backgroundFit({ background: spiky[0], asymmetry: 2 }), pair), "INVALID_OPTION", "InvalidOption", "Asymmetry must be from 0 to 1; got 2."],
  ["backgroundFit on a gap", () => pw.fitStep(pw.backgroundFit({ background: [1, 2, 1, 3] }), gapped), "NON_FINITE", null, "a1, a2"],
  ["a background after a cut of the axis", () => pw.pipeline(pw.selectRange({ start: 1, end: 100 }), pw.backgroundFit({ background: spiky[0] }), pw.pls({ components: 1 })).fit(scans(spiky, { y: [1, 2] })), "INVALID_STEP", null, "The step before it changed the number of variables"],
  ["the original solver of BEADS at order 2", async () => (await pw.fitStep(pw.beads({ filterOrder: 2 }), scans([longScan]))).transform(scans([longScan])), "TRANSFORM_FAILED", "BEADSConvergence", 'it runs out of digits on large counts, at a low cutoff and with filter order 2. Use solver: "pcg". On large counts it also helps to divide the spectra by their height, with lambdas of about [0.04, 0.4, 0.32]: they are in the units of the spectra. (row s0)'],
  ["... in a pipeline", () => pw.pipeline(pw.beads({ filterOrder: 2 }), pw.pls({ components: 1 })).fit(scans([longScan, longScan.map((v) => 2 * v)], { y: [1, 2] })), "INVALID_STEP", null, 'Use solver: "pcg".'],
  ["BEADS on 4 variables", () => pw.fitStep(pw.beads(), scans([[1, 2, 3, 4]])), "FIT_FAILED", "TooFewFeatures", "BEADS needs at least 5 variables; there are 4."],
  ["a padding of two numbers", () => pw.fitStep(pw.beads({ padding: [1, 2] }), pair), "INVALID_OPTION", "InvalidPadding", "one whole number"],
  ["a cutoff of 0.5", () => pw.fitStep(pw.beads({ cutoff: 0.5 }), pair), "INVALID_OPTION", "InvalidOption", "over 0 and under 0.5"],
  ["an unknown option of beads", () => pw.beads({ tolerance: 1 }), "INVALID_OPTION", null, '"tolerance" is not an option of beads()'],
  ["VSN on one spectrum", () => pw.fitStep(pw.vsn(), scans([spiky[0]])), "FIT_FAILED", "VSNTooFewSamples", "two"],
  ["VSN with more parameters than variables", () => pw.fitStep(pw.vsn({ numParameters: pair.cols + 1 }), pair), "FIT_FAILED", "VSNTooFewVariables", "variables"],
  ["VSN on flat spectra", () => pw.fitStep(pw.vsn(), scans([new Array(9).fill(1), new Array(9).fill(2)])), "FIT_FAILED", "VSNNoConsensus", ""],
  ["a flat spectrum in VSN", async () => (await pw.fitStep(pw.vsn(), scans(reference.vsn.X))).transform(scans([reference.vsn.X[0], reference.vsn.X[0].map(() => 1)])), "TRANSFORM_FAILED", "VSNZeroScale", "variables of row s1 beside its baseline"],
  ["1.5 parameters", () => pw.fitStep(pw.vsn({ numParameters: 1.5 }), pair), "INVALID_OPTION", "VSNInvalidSetting", "NumParameters"],
  ["a tolerance of 0", () => pw.fitStep(pw.vsn({ residualTolerance: 0 }), pair), "INVALID_OPTION", "VSNInvalidSetting", "ResidualTolerance"],
  ["a seed of -1", () => pw.fitStep(pw.vsn({ seed: -1 }), pair), "INVALID_OPTION", "InvalidOption", "Seed"],
  ["zeroScale \"nan\"", () => pw.fitStep(pw.vsn({ zeroScale: "nan" }), pair), "INVALID_OPTION", "InvalidOption", "ZeroScale"],
  ["NJobs", () => pw.vsn({ NJobs: 4 }), "INVALID_OPTION", null, "gives the same result for every value"],
  ["an unknown option of vsn", () => pw.vsn({ order: 2 }), "INVALID_OPTION", null, '"order" is not an option of vsn()'],
  ["Hampel with an even window", () => pw.hampelDespike(pair, { window: 6 }), "INVALID_STEP", null, "Window must be odd"],
  ["Hampel with a gap", () => pw.hampelDespike(gapped), "NON_FINITE", null, "a1, a2"],
]) {
  let error = null;
  try {
    await run();
  } catch (e) {
    error = e;
  }
  const typed = error?.code === code && (id === null || error.details?.id === `patworks:preprocessing:${id}`);
  check(what, typed && error.message.includes(words), `${error?.code} ${error?.details?.id}: ${error?.message}`);
}

// ----------------------------------------------- the file of these functions

check("web/scans.js is not among the files that patworks.js starts with", atStart().has("fit-core.js") && !atStart().has("scans.js"), [...atStart()].join(", "));
{
  const said = await without("scans.js", (away) => {
    const two = new away.Dataset({ ...pair });
    return Promise.all([saidBy(away.removeCosmicRays(two, { groups: same(2) })), saidBy(away.estimateDetectorNoise(two)), saidBy(away.hampelDespike(two)), saidBy(away.pipeline(away.hampel(), away.pls({ components: 1 })).fit(new away.Dataset({ ...pair, y: [1, 2] })))]);
  });
  check("... and where it does not load that is LOAD_FAILED", said.slice(0, 3).every((words) => words.startsWith("LOAD_FAILED: The functions for repeat scans did not load; is the device offline?")), said.join(" | "));
  check("... and the Hampel filter as a step does not need it", said[3] === "done", said[3]);
}

console.log(`\n${failures ? `${failures} FAILED` : "all passed"} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
process.exit(failures ? 1 : 0);
