#!/usr/bin/env node
// Rotated loadings (pw.orthomax()) through the public API: rotation.rs in the
// engine's third module, web/projection.js.
//
//   node tools/check_projection.mjs
//
// The numbers against what PATworks' own tests state
// (projection_patworks.json, tools/extract_projection_fixtures.py; their
// tolerances) and independent calculations (projection_reference.json,
// tools/make_projection_reference.py says by which methods; the limits and
// what was observed are in crates/patworks-core/tests/projection.rs, which
// compares the same numbers in Rust). Then what must hold whatever the numbers
// are, and what is refused.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, called } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}projection_patworks.json`);
const reference = json(`${fixtures}projection_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const cal = beer.role("calibration");

const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
/** a (rows x k) times b (k x columns), row-major. */
const times = (a, b, k) => {
  const [rows, columns] = [a.length / k, b.length / k];
  return Float64Array.from({ length: rows * columns }, (_, at) => {
    let sum = 0;
    for (let i = 0; i < k; i++) sum += a[Math.floor(at / columns) * k + i] * b[i * columns + (at % columns)];
    return sum;
  });
};
const turnedOver = (a, k) => Float64Array.from({ length: a.length }, (_, at) => a[(at % (a.length / k)) * k + Math.floor(at / (a.length / k))]);
const offOrthogonal = (r, k) => apart(times(turnedOver(r, k), r, k), Array.from({ length: k * k }, (_, i) => Number(i % (k + 1) === 0)));

// ---------------------------------------------------------------- orthomax

console.log(`\northomax: PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
for (const { name, loadings, options, gamma, atLeast, rotated, last, sameAs, scaled, error } of upstream.rotations) {
  if (error) {
    const said = await refusal(() => pw.orthomax(loadings, options));
    check(`${name}: refused, ${error}`, said.startsWith(`INVALID_OPTION ${error}: `), said);
    continue;
  }
  const found = await pw.orthomax(loadings, options);
  const { history, information } = found;
  const criterion = (a, k) => a.reduce((sum, v) => sum + v ** 4, 0) - (gamma / loadings.length) * Array.from({ length: k }, (_, j) => a.reduce((sum, v, i) => sum + (i % k === j ? v * v : 0), 0) ** 2).reduce((x, y) => x + y);
  check(`${name}: converged, the criterion never falls`, information.converged && history.every((v, i) => i === 0 || v - history[i - 1] >= -1e-11), JSON.stringify(information));
  within(`${name}: the rotation is orthogonal`, offOrthogonal(found.rotation, found.columns), 2e-12);
  within(`${name}: rotated = loadings x rotation`, apart(found.rotated, times(loadings.flat(), found.rotation, found.columns)), 1e-13);
  if (gamma !== undefined) within(`${name}: the last criterion is that of the result`, Math.abs(history.at(-1) - criterion(found.rotated, found.columns)), 1e-11);
  if (atLeast) check(`${name}: the best of 40001 angles, to 1e-8`, history.at(-1) >= atLeast);
  if (rotated) within(`${name}: ${JSON.stringify(rotated)}`, apart(found.rotated, rotated.flat()), 1e-12);
  if (last) within(`${name}: the criterion rises to ${last}`, history.at(-1) > history[0] ? Math.abs(history.at(-1) - last) : Infinity, 2e-12);
  if (sameAs) within(`${name}: as ${JSON.stringify(sameAs)}`, apart(found.rotated, (await pw.orthomax(loadings, sameAs)).rotated), 1e-12);
  if (scaled) within(`${name}: the same loadings`, apart((await pw.orthomax(loadings.map((row) => row.map((v) => v * scaled)), options)).rotated.map((v) => v / scaled), found.rotated), 1e-12);
}

console.log("\northomax: gradient projection from 12 starts, another method\n");
const base = await pw.pca({ numComponents: 3 }).fit(cal);
const beerLoadings = { X: base.loadings, rows: cal.cols, cols: 3 };
for (const { data, method, normalize, rotated, every, criterion, startsThatReachedIt } of reference.rotations) {
  const loadings = data === "beer" ? beerLoadings : reference.table;
  const found = await pw.orthomax(loadings, { method, normalize, tolerance: 1e-15 });
  const some = found.rotated.filter((_, i) => Math.floor(i / found.columns) % every === 0);
  // (Rotated loadings of a PCA have length 1, as they had: which comes first is not the criterion's business.)
  const column = (a, j) => a.filter((_, i) => i % found.columns === j);
  const like = (j) => (data === "beer" ? [0, 1, 2] : [j]).map((other) => apart(column(some, j), column(rotated.flat(), other)));
  within(`${data}, ${method}${normalize ? ", normalised" : ""}: loadings`, Math.max(...Array.from({ length: found.columns }, (_, j) => Math.min(...like(j)))), 1e-9);
  within(`${data}, ${method}${normalize ? ", normalised" : ""}: the criterion, the highest of 12 starts (${startsThatReachedIt} reached it)`, Math.abs(found.history.at(-1) - criterion) / criterion, 1e-12);
}

const table = new pw.Dataset({ name: "table", axis: Float64Array.of(1, 2, 3, 4, 5), axisName: "factor", axisUnit: "", X: Float64Array.from(reference.table.flat()), y: new Float64Array(40).fill(NaN), ids: reference.table.map((_, i) => `v${i}`), roles: Array(40).fill("calibration"), sourceRows: reference.table.map((_, i) => i) });
await called("orthomax", ({ X, rows, cols }) => pw.orthomax({ X, rows, cols }), { data: table });

console.log("\northomax: what is said\n");
{
  const { information } = await pw.orthomax(beerLoadings, { maxIterations: 1 });
  check("a search stopped too soon says so", information.converged === false && information.iterations === 1 && information.terminationReason === "iteration-limit", JSON.stringify(information));
  for (const [options, word] of [[{ method: "promax" }, "method"], [{ gamma: "1" }, "gamma"], [{ tolerance: 0 }, "tolerance"], [{ maxIterations: 1.5 }, "maxIterations"], [{ normalize: 1 }, "normalize"], [{ numComponents: 2 }, "numComponents"]]) {
    const said = await refusal(() => pw.orthomax(beerLoadings, options));
    check(`${JSON.stringify(options)} is refused by the option's name`, said.startsWith("INVALID_OPTION") && said.includes(word) && said.includes("orthomax()"), said);
  }
  const gap = await refusal(() => pw.orthomax([[1, NaN], [0, 1]]));
  check("loadings with a gap are refused", gap.startsWith("NON_FINITE") && /finite/.test(gap), gap);
  const beyond = await refusal(() => pw.orthomax([[1.7e308, 1.7e308]], { method: "quartimax" }));
  check("a result beyond the largest number is refused", beyond.startsWith("FIT_FAILED patworks:decomposition:OrthomaxRange"), beyond);
}


finish("Rotations of loadings: all checks passed.");
