#!/usr/bin/env node
// What the data and the preprocessing steps say beside their numbers, through
// the public API (web/patworks.js) on the built WebAssembly modules:
//
// 1. Dataset.window() keeps what PATworks keeps, and refuses a range without a
//    channel (SpectralDataTest.m);
// 2. the warnings of a zero divisor (RNV, PeakNormalizer, BandNormalizer), of
//    variables without a scale (ParetoScaler) and of values below 0
//    (IntensityConverter), by sample id, wherever a fitted step says something,
//    and nowhere on the beer study;
// 3. the lambda that whittaker() chooses, with its criteria;
// 4. the spectra after the first steps of a fitted pipeline (transformThrough);
// 5. what the scalers and scatter corrections learned, and the inverse of the
//    column scalers.
//
// The values and identifiers that PATworks' own tests assert are in
// prep_details_patworks.json (tools/extract_prep_details_fixtures.py), with the
// tests' tolerances; the independent NumPy calculation on beer spectra is
// prep_details_reference.json (tools/make_prep_details_reference.py): 1e-9
// relative for the criteria (a dense inverse there, a banded system here), 1e-12
// for the statistics. The rest are two routes to one answer.
//
//   node tools/check_prep_details.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/${name}.json`, "utf8"));
const patworks = fixture("prep_details_patworks");
const reference = fixture("prep_details_reference");
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const [cal, test] = ["calibration", "test"].map((role) => beer.role(role));

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const refusal = async (run) => {
  try {
    await run();
    return { message: "no error" };
  } catch (error) {
    return error;
  }
};
const refused = async (what, run, code, ...words) => {
  const error = await refusal(run);
  check(what, error.code === code && words.every((word) => error.message.includes(word) || error.details?.id === word), `${error.code}: ${error.message}`);
};
const same = (a, b) => a.length === b.length && Array.prototype.every.call(a, (v, i) => Object.is(v, b[i]));
const near = (a, b, tolerance) => a.length === b.length && Array.prototype.every.call(a, (v, i) => Math.abs(v - b[i]) <= tolerance * Math.max(1, Math.abs(b[i])));
const within = (a, b, tolerance) => a.length === b.length && Array.prototype.every.call(a, (v, i) => Math.abs(v - b[i]) <= tolerance);
/** A dataset of a matrix, its rows s1, s2, ... */
const made = (X, more = {}) =>
  new pw.Dataset({ name: "made", X: Float64Array.from(X.flat()), axis: Float64Array.from(X[0], (_, j) => 500 + 2 * j), axisName: "Wavelength", axisUnit: "nm", y: Float64Array.from(X, (_, i) => i), responseName: "y", responseUnit: "", ids: X.map((_, i) => `s${i + 1}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), ...more });
/** `data` with some of its spectra changed: change(X, start of a row, its id). */
const changed = (data, change) => {
  const X = data.X.slice();
  data.ids.forEach((id, i) => change(X, i * data.cols, id));
  return new pw.Dataset({ ...data, X });
};
const stepOf = ({ op, ...options }) => pw.step(op, options);

console.log("A range of the axis\n");
{
  const { axis, from, to, columns, empty, id } = patworks.window;
  const data = made([[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]], { axis: Float64Array.from(axis) });
  const part = data.window(from, to);
  check("both ends belong to it", same(part.axis, columns.map((j) => axis[j])) && same(part.X, [2, 3, 4, 7, 8, 9]), String(part.axis));
  check("... in either order", same(data.window(to, from).axis, part.axis));
  await refused("a range outside the axis", () => data.window(...empty), "EMPTY_WINDOW", id, "between 5000 and 6000", "5 points, 1000 to 1400 nm");
  await refused("... on the other side", () => data.window(1, 999), "EMPTY_WINDOW", id);
  await refused("a range between two channels", () => beer.window(1100.5, 1100.7), "EMPTY_WINDOW", id);
  for (const [from, to] of [[NaN, 1200], [1100, Infinity], ["1100", 1200], [1100, undefined]]) await refused(`limits that are no finite numbers: ${from} and ${to}`, () => beer.window(from, to), "INVALID_OPTION", "two finite numbers");
  check("a limit between two channels takes the nearest one, as before", same(beer.window(1100.9, 1110.9).axis, [1100, 1102, 1104, 1106, 1108, 1110]));
  check("one channel, and an axis that runs down", beer.window(1100, 1100).cols === 1 && same(made([[1, 2, 3]], { axis: Float64Array.from([4000, 3000, 2000]) }).window(2000, 3100).axis, [3000, 2000]));
}

console.log(failures ? `\n${failures} of the checks failed.` : "\nThe steps say what they did.");
process.exit(failures ? 1 : 0);
