#!/usr/bin/env node
// Maps of the samples: pw.trustworthiness() through the public API: embedding.rs
// in the engine's third module, web/maps.js.
//
//   node tools/check_maps.mjs
//
// The numbers against what PATworks' own tests state (maps_patworks.json,
// tools/extract_maps_fixtures.py; their tolerances) and scikit-learn's
// (maps_reference.json, tools/make_maps_reference.py); then what is refused, and
// that a long run says how far it is and can be ended.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, step, called } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}maps_patworks.json`);
const reference = json(`${fixtures}maps_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const cal = beer.role("calibration");

const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const datasetOf = (rows) => new pw.Dataset({ name: "rows", axis: Float64Array.from(rows[0], (_, j) => 100 + j), axisName: "variable", axisUnit: "", X: Float64Array.from(rows.flat()), y: Float64Array.from(rows, () => NaN), classes: null, ids: rows.map((_, i) => `s${i}`), roles: rows.map(() => "calibration"), sourceRows: rows.map((_, i) => i) });
const small = datasetOf(upstream.embeddingData);
/** The engine's objects of one class that are made and not freed while `run` runs. */
const glue = await import(new URL("web/pkg/patworks_more.js", root).href);
async function left(name, run) {
  const c = glue[name];
  const { __wrap: wrap } = c;
  const { free } = c.prototype;
  let open = 0;
  c.__wrap = (ptr) => (open++, wrap(ptr));
  c.prototype.free = function () {
    open--;
    return free.call(this);
  };
  try {
    await run();
  } finally {
    c.__wrap = wrap;
    c.prototype.free = free;
  }
  return open;
}
/** What onProgress is told by `run(onProgress)`, and that it can end it. */
async function progressHolds(name, className, stages, run) {
  const told = [];
  let inside = 0;
  await run(async (event) => {
    inside++;
    await new Promise((resolve) => setTimeout(resolve, 0));
    told.push(event);
    inside--;
  });
  const order = told.map((event) => event.stage).filter((stage, i, list) => stage !== list[i - 1]);
  const rising = told.every((event, i) => event.done >= 0 && event.done <= event.total && (told[i - 1]?.stage !== event.stage || event.done >= told[i - 1].done));
  check(`${name}: onProgress hears of ${stages.join(", ")}, in order (${told.length} calls), each awaited`, JSON.stringify(order) === JSON.stringify(stages) && rising && inside === 0, JSON.stringify(told.slice(0, 5)));
  let calls = 0;
  let ended;
  const open = await left(className, async () => {
    ended = await refusal(() => run(() => {
      if (++calls === 2) throw Object.assign(new Error("enough"), { code: "MINE" });
    }));
  });
  check("... what it throws ends the run, and the engine's object is freed", ended === "MINE: enough" && calls === 2 && open === 0, `${ended}, ${calls} calls, ${open} left`);
  const wrong = await refusal(() => run("loud"));
  check("... and it must be a function", wrong.startsWith("INVALID_OPTION") && wrong.includes("onProgress"), wrong);
}

// ---------------------------------------------------------------- trustworthiness

console.log("\nTrustworthiness: PATworks' own tests\n");
{
  const t = upstream.trustworthiness;
  const hand = await pw.trustworthiness(t.byHand.X, t.byHand.map, { numNeighbors: 1 });
  within("four points by hand: 0.5, and continuity 0.5", Math.max(Math.abs(hand.value - 0.5), Math.abs(hand.continuity - 0.5)), t.byHand.limit);
  check("a number for a number", hand.numNeighbors === 1 && hand.numSamples === 4 && typeof hand.value === "number");
  const { X, rotation, scale, numNeighbors, limit, unrelated, random } = t.copy;
  const turned = X.map((row) => rotation[0].map((_, j) => scale * row.reduce((sum, v, k) => sum + v * rotation[k][j], 0)));
  const copy = await pw.trustworthiness(X, turned, { numNeighbors });
  within("a turned copy: 1, for each number of neighbours", Math.max(...[...copy.value, ...copy.continuity].map((v) => Math.abs(v - 1))), limit);
  within("a map of something else: about 0.508", Math.abs((await pw.trustworthiness(X, unrelated)).value - random.value), random.limit);
  const d = t.definition;
  const literal = await pw.trustworthiness(d.X, d.map, { numNeighbors: d.numNeighbors });
  within("the definition, term by term", Math.max(apart(literal.value, d.value), apart(literal.continuity, d.continuity)), d.limit);

  for (const [name, run, expected] of [
    ["another number of samples", () => pw.trustworthiness(d.X, d.map.slice(0, 5)), `SHAPE_MISMATCH ${t.errors.rows}`],
    ["neighbours of half the samples", () => pw.trustworthiness(d.X, d.map, { numNeighbors: 20 }), `INVALID_OPTION ${t.errors.neighbors}`],
    ["half a neighbour", () => pw.trustworthiness(d.X, d.map, { numNeighbors: 2.5 }), `INVALID_OPTION ${t.errors.neighbors}`],
    ["a map without await", () => pw.trustworthiness(small, pw.pca({ numComponents: 2 }).fit(small)), "INVALID_OPTION: "],
    ["samples in another order", () => pw.trustworthiness(small, { ids: small.ids.slice().reverse(), scores: small.X.slice(0, 2 * small.rows), columns: 2 }), `SHAPE_MISMATCH ${t.errors.rows}`],
    ["a value that is no number", () => pw.trustworthiness([[1], [NaN], [2]], [[1], [2], [3]], { numNeighbors: 1 }), "NON_FINITE"],
  ]) {
    const answer = await refusal(run);
    check(`${name} is refused`, answer.startsWith(expected), answer);
  }
  const large = datasetOf(reference.data.clusters);
  await progressHolds("trustworthiness()", "TrustRun", ["ranks"], (onProgress) => {
    const big = Array.from({ length: 1600 }, (_, i) => [Math.sin(i), Math.cos(3 * i)]);
    return pw.trustworthiness(big, big, { onProgress });
  });
  await called("trustworthiness()", (d) => pw.trustworthiness(d, { X: large.X.slice(0, 80), rows: 40 }, { numNeighbors: [3, 5] }), { data: cal });
}

// ---------------------------------------------------------------- the same as scikit-learn's

const spectra = await (await pw.fitSteps([pw.snv()], beer)).transform(beer);
const sets = { clusters: datasetOf(reference.data.clusters), curve: datasetOf(reference.data.curve), beer: spectra };
console.log("\nTrustworthiness as scikit-learn's: a map of two principal components\n");
for (const [name, data] of Object.entries(sets)) {
  const { scores } = await (await pw.pca({ numComponents: 2 }).fit(data)).transform(data);
  const { value, continuity } = await pw.trustworthiness(data, { X: scores, rows: data.rows }, { numNeighbors: [5, 10] });
  within(`${name}: 5 and 10 neighbours, and continuity`, Math.max(apart(value, reference.trust[name][0]), apart(continuity, reference.trust[name][1])), 1e-12);
}

finish("Trustworthiness: all checks passed.");
