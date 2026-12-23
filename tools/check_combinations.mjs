#!/usr/bin/env node
// A learned step before a model it was once refused with, through the public
// API and the built modules, on every such kind of pair:
//   - against NumPy (tools/make_combinations_reference.py), whose steps and
//     models are written from the papers;
//   - every fold against the pipeline refitted by hand (difference 0);
//   - no held-out row reaches the fit of its own fold.
//
//   node tools/check_combinations.mjs
//
// Exits non-zero on any failure. That every step before every model answers
// as declared is tools/check_contract.mjs's work.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const read = (path) => JSON.parse(readFileSync(root + path, "utf8"));
const reference = read("crates/patworks-core/tests/fixtures/combinations_reference.json");
const { X, y, axis, external, pure } = read("tools/fixtures/contract_data.json");
const n = y.length;
const data = (change = (v) => v) =>
  new pw.Dataset({
    name: "contract", X: Float64Array.from(X.flatMap(change)), y: Float64Array.from(y), axis: Float64Array.from(axis), axisName: "x", axisUnit: "nm", responseName: "y", responseUnit: "",
    ids: y.map((_, i) => "r" + i), roles: y.map(() => "calibration"), sourceRows: y.map((_, i) => i),
    groups: y.map((_, i) => "g" + Math.floor(i / 6)), groupName: "GroupLabels", classes: y.map((_, i) => (i % 2 ? "b" : "a")), className: "class",
  });
const full = data();
const foldIds = y.map((_, i) => 1 + (Math.floor(i / 6) % 3));

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}\n`);
/** Largest absolute difference; Infinity when a length or a NaN differs. */
const apart = (a, b) => (a.length !== b.length ? Infinity : Array.from(a).reduce((w, v, i) => (v === b[i] ? w : Number.isNaN(v - b[i]) ? Infinity : Math.max(w, Math.abs(v - b[i]))), 0));
const within = (what, w, limit) => check(`${what}: max difference ${w.toExponential(2)} (limit ${limit.toExponential(0)})`, w <= limit);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const outputs = (r) => Array.from(r.values ?? r.labels);
const byHand = async (make) => {
  const out = [];
  for (const f of [1, 2, 3]) {
    const test = foldIds.flatMap((v, i) => (v === f ? [i] : []));
    const fitted = await make().fit(full.take(foldIds.flatMap((v, i) => (v === f ? [] : [i]))));
    outputs(await fitted.predict(full.take(test))).forEach((v, j) => (out[test[j]] = v));
    fitted.dispose();
  }
  return out;
};

// ------------------------------------------------------------ orthogonal filters

section("Orthogonal filters before knnRegression(), cls() and pacls()");
const FILTERS = {
  OSC: () => pw.osc({ numComponents: 1 }), OPLSFilter: () => pw.oplsFilter({ numComponents: 1 }), DirectOrthogonalization: () => pw.directOrthogonalization({ numComponents: 1 }),
  EPO: () => pw.epo({ xExternal: external }), GLSW: () => pw.glsw({ xExternal: external }), "GLSW(grouped)": () => pw.glsw({ mode: "grouped" }),
};
const REGRESSORS = {
  knnRegression: () => pw.knnRegression({ neighbors: 3 }), cls: () => pw.cls({ algorithm: "ls" }), pacls: () => pw.pacls({ numResidualComponents: 1 }),
  "cls(library)": () => pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" }), "pacls(library)": () => pw.pacls({ pureSpectra: pure, component: 0, numResidualComponents: 1 }),
};
for (const [model, last] of Object.entries(REGRESSORS)) {
  for (const [step, first] of Object.entries(FILTERS)) {
    const make = () => pw.pipeline(first(), last());
    const cv = outputs((await pw.crossValidate(make(), full, { foldIds })).predictions);
    within(`${step} before ${model}, held-out predictions, NumPy`, apart(cv, reference.filters[`${step} | ${model}`]), 1e-9);
    check("    ... and every fold by hand, bit for bit", same(cv, await byHand(make)));
  }
}
{
  // The rows of fold 1 are 100 times as intense: the pipelines of folds 2 and 3 see it, that of fold 1 must not.
  const moved = data((row, i) => (foldIds[i] === 1 ? row.map((v) => 100 * v) : row));
  const kept = data((row, i) => (foldIds[i] === 1 ? X[0] : row));
  const run = async (d) => outputs((await pw.crossValidate(pw.pipeline(pw.osc({ numComponents: 1 }), pw.knnRegression({ neighbors: 3 })), d, { foldIds })).predictions);
  const [a, b] = [await run(moved), await run(kept)];
  const first = await pw.pipeline(pw.osc({ numComponents: 1 }), pw.knnRegression({ neighbors: 3 })).fit(full.take(foldIds.flatMap((v, i) => (v === 1 ? [] : [i]))));
  const rows = foldIds.flatMap((v, i) => (v === 1 ? [i] : []));
  check("held-out spectra reach their own fold's filter in no way", same(rows.map((i) => a[i]), outputs(await first.predict(moved.take(rows)))) && same(rows.map((i) => b[i]), outputs(await first.predict(kept.take(rows)))));
  first.dispose();
}
{
  const singletons = { xExternal: external, externalSampleIDs: external.map((_, i) => `s${i}`) };
  for (const last of [REGRESSORS.knnRegression, REGRESSORS.cls]) {
    const fitted = await pw.pipeline(pw.epo(singletons), last()).fit(full);
    check(`${fitted.modelType}: fitted.filters and fitted.warnings say what the filter learned`, fitted.filters.length === 1 && fitted.filters[0].kind === "EPO" && fitted.warnings.some((w) => /SingletonGroups/.test(w)), JSON.stringify(fitted.warnings));
    fitted.dispose();
  }
}

console.log(failures ? `\n${failures} failure(s)\n` : "\nThe combinations hold.\n");
process.exit(failures ? 1 : 0);
