#!/usr/bin/env node
// Limits that are order statistics, distances of classes and neighbours close
// together, small error rates, extreme units and limits that are undefined,
// through the public API (web/patworks.js) on the built WebAssembly modules.
//
// A coverage of 0.55 over 99 scores is the 55th of them, since 55/100 is 0.55.
// 0.55 * 100 is 55.000000000000007 in a double, and its ceiling, 56, was the
// rank before (PATworks before 1.2.0 and this port).
//
// 1. PATworks b882c28 (ranks_patworks.json, tools/extract_ranks_fixtures.py):
//    the ranks of splitConformal() and batchMonitor(), PLS-DA classes close
//    together and far from the mean of the scores, and limitOfDetection()
//    with error rates down to 1e-20; the neighbours of stored rows and beside
//    a very distant row; randomizationTest() and the Q limits in units of
//    1e-200 to 1e200; the warnings of diagnostics() for an undefined limit.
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

console.log("Neighbours close together");
{
  const c = patworks.neighbours;
  const stored = data(c.stored, c.y);
  const template = pw.pipeline(pw.knnRegression({ neighbors: c.k, distanceWeight: "inverse" }));
  const fitted = await template.fit(stored);
  const own = await fitted.neighbors(stored);
  check("every stored row is its own nearest neighbour, at distance 0", c.y.every((_, i) => own.index[i * c.k] === i && own.distance[i * c.k] === 0));
  check("and decides alone with inverse distances", apart((await fitted.predict(stored)).values, c.y) === 0);
  // The models keep the rows about their mean, here 1.7e9, as PATworks does: a
  // value is rounded to 2^-23 there, a difference to twice that. PATworks'
  // 1e-14 is asked of the search itself (ranks_reference.rs).
  const rounding = 2 ** -22;
  const query = data(c.query, [0, 0]);
  const far = await pw.pipeline(pw.knnRegression({ neighbors: 2 })).fit(data(c.x, [0, 1, 2, 3, 4, 0]));
  const near = await far.neighbors(query);
  check("beside a row at 1e10: the two nearest", apart(Array.from(near.index, (k) => k + 1), c.index.flat()) === 0, String(near.index));
  close("beside a row at 1e10: their distances", near.distance, c.distance.flat(), rounding);
  const vote = await pw.pipeline(pw.knn({ neighbors: 1 })).fit(data(c.x, c.x.map(() => 0), { classes: c.x.map((_, i) => `row ${i + 1}`) }));
  check("knn(): the class of the nearest row", (await vote.predict(query)).labels.join() === "row 5,row 2", String((await vote.predict(query)).labels));
  const inverse = await pw.pipeline(pw.knnRegression({ neighbors: 2, distanceWeight: "inverse" })).fit(data(c.x, [0, 1, 2, 3, 4, 0]));
  close("inverse distances beside a row at 1e10: linear interpolation", (await inverse.predict(query)).values, [3.8, 1.25], rounding);
}

console.log("randomizationTest() in extreme units");
{
  const c = patworks.randomization;
  const zero = new Float64Array(c.rows);
  for (const loss of ["squared", "absolute"]) {
    for (const unit of c.units) {
      const r = await pw.randomizationTest(zero, zero, new Float64Array(c.rows).fill(unit), { loss });
      check(`${loss} errors of ${unit}: p = 2/64, score B = ${unit}`, r.pValue === c.pValue && Math.abs(r.scoreB / unit - 1) <= c.relTol && r.scoreA === 0, `p ${r.pValue}, score ${r.scoreB}`);
    }
  }
  const [at, expected] = c.difference;
  const r = await pw.randomizationTest(zero, zero, new Float64Array(c.rows).fill(c.units[at]));
  check(`difference ${expected}`, Math.abs(r.difference / expected - 1) <= c.relTol && Math.abs(Math.max(...r.null) / expected - 1) <= c.relTol, String(r.difference));
}

console.log("Q limits in extreme units");
{
  const c = patworks.qLimits;
  const pcr = pw.pipeline(pw.pcr({ components: c.components }));
  const times = (rows, unit) => rows.map((r) => r.map((v) => v * unit));
  for (const unit of c.units) {
    const fitted = await pcr.fit(data(times(c.X, unit), [3, -3, 0, 0]));
    const d = await fitted.diagnostics(data(times(c.rows, unit), [0, 0]));
    const off = Math.max(Math.abs(d.limits.q / unit ** 2 / c.jackson - 1), Math.abs(d.limits.qChiSquare / unit ** 2 / c.box - 1));
    check(`Jackson-Mudholkar and chi-square in units of ${unit} (${off.toExponential(1)})`, off <= c.relTol, `${d.limits.q} and ${d.limits.qChiSquare}`);
    check(`the rows beyond in units of ${unit}, and no warning`, d.rows.every((r, i) => r.qRatio > 1 === c.beyond[i]) && d.warnings === undefined, JSON.stringify(d.rows));
  }
}

console.log("Undefined limits in diagnostics()");
{
  const c = patworks.undefined;
  const of = async (step, rows, y, query) => (await pw.pipeline(step).fit(data(rows, y))).diagnostics(query && data(query, query.map(() => 0)));
  const says = (what, d, ...expected) => {
    const want = expected.map((text) => `${text} (${c.id})`);
    check(`${what}: ${want.length ? expected.join(" | ") : "no warning"}`, JSON.stringify(d.warnings ?? []) === JSON.stringify(want), JSON.stringify(d.warnings));
  };
  const left = "1 component leaves no residual variation in the 4 calibration rows";
  for (const step of [pw.pcr({ components: 1 }), pw.pls({ components: 1 })]) {
    const d = await of(step, c.line, [1, 2, 3, 4], c.row);
    close(`${step.op}: Q of a row off the line (PATworks)`, [d.rows[0].q], [c.q], c.absTol);
    says(`${step.op}, rows on a line`, d, `The Q limit is undefined: ${left}, so no sample is flagged by Q.`, `DModX is undefined: ${left}, so its values mean nothing.`);
    check(`${step.op}: the flags stay as they were`, d.rows[0].beyond === false && Number.isNaN(d.limits.q));
    says(`${step.op}, defined limits`, await of(step, c.defined, [1, 2, 3, 4], c.row));
  }
  const three = [[0, 0, 1], [1, 0, 2], [0, 1, 1.2]];
  const residue = "2 components leave no residual variation in the 3 calibration rows";
  const [q, dmodx] = [`The Q limit is undefined: ${residue}, so no sample is flagged by Q.`, "The DModX limit is undefined: the 3 calibration rows leave no degree of freedom beside 2 components, so no sample is beyond it."];
  says("3 rows, 2 components, a new row", await of(pw.pls({ components: 2 }), three, [0, 1, 3], c.row.map((r) => [...r, 1])), q, dmodx);
  says("3 rows, 2 components, the calibration rows", await of(pw.pls({ components: 2 }), three, [0, 1, 3]), "The T² limit is undefined: the 3 calibration rows are too few for 2 components, so no sample is flagged by T².", q, dmodx);
  says(
    "as many components as variables",
    await of(pw.pls({ components: 2 }), [[0, 0], [1, 0], [0, 1], [2, 1.1], [1, 3]], [1, 2, 3, 4, 1]),
    "The Q limit is undefined: 2 components leave no residual variation in the 5 calibration rows, so no sample is flagged by Q.",
    "The DModX limit is undefined: 2 components describe all 2 variables, so no sample is beyond it.",
  );
  says("a constant response", await of(pw.pls({ components: 1 }), c.defined, [2, 2, 2, 2]), "The T² limit is undefined: no component could be extracted, so no sample is flagged by T².");
}

console.log(failures ? `\n${failures} of ${count} checks failed.` : `\nExact ranks, distances, small error rates, extreme units and undefined limits: ${count} checks passed.`);
process.exit(failures ? 1 : 0);
