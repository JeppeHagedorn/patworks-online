#!/usr/bin/env node
// Limits that are order statistics, class distances and small error rates,
// through the public API (web/patworks.js) on the built WebAssembly modules.
//
// A coverage of 0.55 over 99 scores is the 55th of them, since 55/100 is 0.55.
// 0.55 * 100 is 55.000000000000007 in a double, and its ceiling, 56, was the
// rank before (PATworks before 1.2.0 and this port).
//
// 1. PATworks b882c28 (ranks_patworks.json, tools/extract_ranks_fixtures.py):
//    the ranks of splitConformal() and batchMonitor(), PLS-DA classes close
//    together and far from the mean of the scores, and limitOfDetection()
//    with error rates down to 1e-20.
// 2. SciPy (ranks_reference.json, tools/make_ranks_reference.py): the
//    multiplier of unequal and of smaller error rates.
//
//   node tools/check_ranks.mjs
//
// Exits non-zero on any failure. crates/patworks-core/tests/ranks_reference.rs
// has the same cases on the Rust core, and the unit test of columns.rs every
// rank of 2000 sizes against exact integers.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const patworks = fixture("ranks_patworks.json");
const scipy = fixture("ranks_reference.json");

let failures = 0;
let count = 0;
const check = (what, ok, detail = "") => {
  count++;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
/** The largest difference, element by element; NaN or another length never passes. */
const apart = (a, b) => (a.length === b.length ? Array.from(a).reduce((m, v, i) => (Math.abs(v - b[i]) <= m ? m : Math.abs(v - b[i])), 0) : Infinity);
const close = (what, actual, expected, tolerance) => {
  const d = apart(actual, expected);
  check(`${what} (${d.toExponential(1)})`, d <= tolerance, `difference ${d}, tolerance ${tolerance}`);
};
const data = (rows, y, more = {}) =>
  new pw.Dataset({ ids: rows.map((_, i) => `s${i + 1}`), X: Float64Array.from(rows.flat()), y: Array.from(y), axis: Float64Array.from(rows[0], (_, j) => j + 1), ...more });
const ascending = (values) => Float64Array.from(values).sort();

console.log("Ranks of a limit");
{
  const c = patworks.coverage;
  const fitted = await pw.splitConformal(pw.pipeline(pw.pls({ components: c.components }))).fitCalibration(data(c.X, c.y), data(c.Xcal, c.ycal));
  for (const [coverage, rank] of c.ranks) check(`splitConformal, 99 scores, coverage ${coverage}: rank ${rank}`, fitted.interval(coverage).quantileRank === rank, String(fitted.interval(coverage).quantileRank));
  // 68 of 100, 57 of 100 and 29 of 100: their products are rounded up as well.
  for (const percent of [7, 14, 28, 29, 55, 56, 57, 58, 68, 80, 95, 99]) check(`${percent} % of 99 scores: rank ${percent}`, fitted.interval(percent / 100).quantileRank === percent, String(fitted.interval(percent / 100).quantileRank));
  const own = patworks.ownRows;
  const monitor = await pw.batchMonitor({ numComponents: own.numComponents, confidence: own.confidence, limitMethod: "resubstitution" }).fit(own.X);
  const [q, t2] = [ascending(monitor.calibrationQ), ascending(monitor.calibrationT2)];
  check("batchMonitor, its own 100 rows, confidence 0.55: the 55th distances", monitor.qLimit === q[own.position - 1] && monitor.t2Limit === t2[own.position - 1] && q[own.position] > q[own.position - 1], `${monitor.qLimit}`);
  const held = await pw.batchMonitor({ numComponents: 1, confidence: 0.55 }).fit(own.X.slice(0, 99));
  check("batchMonitor, 99 held-out rows, confidence 0.55: the 55th distances", held.qLimit === ascending(held.limitQ)[54] && held.t2Limit === ascending(held.limitT2)[54], `${held.qLimit}`);
}

console.log("Classes close together, far from the mean of the scores");
{
  const c = patworks.classes;
  const labels = c.labels.map((k) => `class ${k}`);
  const fitted = await pw.pipeline(pw.plsda({ components: 1 })).fit(data(c.X, c.labels.map(() => 0), { classes: labels }));
  const query = data(c.query, [0]);
  const { labels: predicted, probabilities, decision } = await fitted.predict(query);
  check(`predict(): class ${c.label}`, predicted[0] === `class ${c.label}`, String(predicted));
  check("predictPath(): the same", (await fitted.predictPath(query)).labels[0][0] === `class ${c.label}`);
  close("probabilities (PATworks)", probabilities, c.probabilities, c.probabilityTol);
  close("decisions (PATworks)", decision, c.decisions, c.decisionTol);
}

console.log("Small error rates of limitOfDetection()");
{
  const c = patworks.detection;
  const rows = data(c.X, c.y);
  const fitted = await pw.pipeline(pw.mlr()).fit(rows);
  const multiplier = async (alpha, beta) => (await pw.limitOfDetection(fitted, rows, { spectralVariance: c.spectralVariance, responseVariance: c.responseVariance, multiplier: null, alpha, beta })).multiplier;
  for (const tail of c.tails) {
    const [k, want] = [await multiplier(tail, tail), scipy.multipliers.find((m) => m.alpha === tail && m.beta === tail).k];
    check(`alpha = beta = ${tail}: ${k}, SciPy`, Math.abs(k / want - 1) <= c.relTol, String(want));
  }
  for (const { alpha, beta, k } of scipy.multipliers) {
    const got = await multiplier(alpha, beta);
    check(`alpha ${alpha}, beta ${beta}: the multiplier of SciPy`, Math.abs(got / k - 1) <= 1e-14, `${got} against ${k}`);
  }
}

console.log(failures ? `\n${failures} of ${count} checks failed.` : `\nExact ranks, class distances and small error rates: ${count} checks passed.`);
process.exit(failures ? 1 : 0);
