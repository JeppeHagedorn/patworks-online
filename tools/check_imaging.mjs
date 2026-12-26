#!/usr/bin/env node
// The detection functions (web/imaging.js; spectral_similarity.rs in the
// engine's third module) through the public API.
//
//   node tools/check_imaging.mjs
//
// Their numbers against what PATworks' own tests state
// (imaging_patworks.json, tools/extract_imaging_fixtures.py; their
// tolerances) and an independent calculation in NumPy and SciPy
// (imaging_reference.json, tools/make_imaging_reference.py). Then what every
// function must do (tools/family_checks.mjs), and what is refused.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, called } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}imaging_patworks.json`);
const reference = json(`${fixtures}imaging_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const [cal, test] = [beer.role("calibration"), beer.role("test")];
/** The largest difference of two lists; null and NaN must stand in the same places. */
const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => (Number.isNaN(v) ? (b[i] === null ? worst : Infinity) : b[i] === null ? Infinity : Math.max(worst, Math.abs(v - b[i]))), 0) : Infinity);
/** Spectra as a dataset: `rows` of numbers, on the axis 0, 1, ... */
const datasetOf = (name, rows, axis = rows[0].map((_, j) => j)) =>
  new pw.Dataset({ name, axis: Float64Array.from(axis), axisName: "variable", axisUnit: "index", X: Float64Array.from(rows.flat()), y: new Float64Array(rows.length).fill(NaN), ids: rows.map((_, i) => `${name}${i}`), roles: Array(rows.length).fill("calibration"), sourceRows: rows.map((_, i) => i) });

console.log(`\nspectralSimilarity(): PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
const CODES = { SimilarityWidth: "SHAPE_MISMATCH", SimilarityClutter: "INVALID_OPTION", SingularClutter: "SINGULAR" };
for (const { name, X, targets, options, clutter, scores, tolerance, center, undefinedSamples, undefinedTargets, error } of upstream.similarity) {
  const run = () => pw.spectralSimilarity(X, targets, { ...options, ...(clutter ? { clutter } : {}) });
  if (error) {
    const said = await refusal(run);
    check(`${name}: refused, ${error}`, said.startsWith(`${CODES[error.split(":")[2]]} ${error}: `), said);
    continue;
  }
  const found = await run();
  within(name, apart(Array.from(found.scores.X), scores.flat()), tolerance);
  check("... with its shape, method and the method's centre", found.scores.rows === X.length && found.scores.cols === targets.length && found.method === (options?.method ?? "sam") && (!center || apart(Array.from(found.center), center) <= 1e-14), JSON.stringify(found));
  if (undefinedSamples) check("... and the spectra without a direction", JSON.stringify([found.undefinedSamples, found.undefinedTargets]) === JSON.stringify([undefinedSamples, undefinedTargets]));
}

console.log("\n... and the calculation on the covariance itself, NumPy and SciPy\n");
const { scene } = reference;
const position = Array.from({ length: cal.cols }, (_, j) => -1 + (2 * j) / (cal.cols - 1));
const mean = position.map((_, j) => cal.ids.reduce((sum, _, i) => sum + cal.X[i * cal.cols + j], 0) / cal.rows);
const library = datasetOf("target", [mean.map((m, j) => m + 0.05 * Math.exp(-(((position[j] - 0.2) / 0.1) ** 2))), Array.from(cal.X.subarray(7 * cal.cols, 8 * cal.cols)), position], cal.axis);
for (const { data, method, regularization, scores } of reference.similarity) {
  const [X, targets, clutter] = data === "beer" ? [test, library, cal] : [scene.X, scene.targets, scene.clutter];
  const found = await pw.spectralSimilarity(X, targets, { method, clutter, regularization });
  within(`${data}, ${method}, ridge ${regularization}`, apart(Array.from(found.scores.X), scores.flat()), 1e-10);
}
{
  const first = async (options) => {
    const { scores } = await pw.spectralSimilarity(scene.X, scene.targets, options);
    const cosines = Array.from({ length: scores.rows }, (_, i) => scores.X[i * scores.cols]);
    const planted = Math.min(...scene.planted.map((i) => cosines[i]));
    return planted - Math.max(...cosines.filter((_, i) => !scene.planted.includes(i)));
  };
  const [sam, gsam, ace] = [await first(), await first({ method: "gsam", clutter: scene.clutter }), await first({ method: "ace", clutter: scene.clutter })];
  check("6 % of a target: GSAM and ACE put all 6 planted pixels above the 66 others, SAM does not", gsam > 0 && ace > 0 && sam < 0, `${sam} ${gsam} ${ace}`);
}

await called("spectralSimilarity()", (d) => pw.spectralSimilarity(d, d.take([0, 3]), { method: "ace", clutter: d }), { data: cal });
{
  const found = await pw.spectralSimilarity(test, library);
  check("a dataset's ids stand with the scores", found.ids.join() === test.ids.join() && found.targetIds.join() === "target0,target1,target2", `${found.ids} ${found.targetIds}`);
  check("plain rows have none", (await pw.spectralSimilarity([[1, 2]], { X: [2, 1], rows: 1, cols: 2 })).ids === null);
  check('"sam" does not look at the clutter, as in PATworks', (await refusal(() => pw.spectralSimilarity([[1, 2]], [[2, 1]], { clutter: [[NaN]] }))) === "no error");
  check("PATworks' names of the options are taken", (await pw.spectralSimilarity([[1, 2]], [[2, 1]], { Method: "GSAM", Clutter: [[1, 2], [2, 2]], Regularization: 0.1 })).method === "gsam");

  console.log("\nWhat is refused\n");
  const shifted = new pw.Dataset({ ...library, axis: Float64Array.from(library.axis, (v) => v + 1) });
  const gap = cal.take([0, 1, 2]);
  gap.X[cal.cols + 3] = NaN;
  for (const [what, run, code, says] of [
    ["a method it does not have", () => pw.spectralSimilarity([[1, 2]], [[2, 1]], { method: "rx" }), "INVALID_OPTION", '"sam", "gsam", "ace"'],
    ["a ridge below 0", () => pw.spectralSimilarity([[1, 2]], [[2, 1]], { regularization: -1 }), "INVALID_OPTION", "regularization"],
    ["an option it does not have", () => pw.spectralSimilarity([[1, 2]], [[2, 1]], { background: [] }), "INVALID_OPTION", "background"],
    ["a clutter of one spectrum", () => pw.spectralSimilarity([[1, 2]], [[2, 1]], { method: "ace", clutter: [[1, 2]] }), "INVALID_OPTION patworks:detection:SimilarityClutter", "at least two rows"],
    ["a clutter of another width", () => pw.spectralSimilarity([[1, 2]], [[2, 1]], { method: "ace", clutter: [[1, 2, 3], [1, 2, 4]] }), "INVALID_OPTION patworks:detection:SimilarityClutter", "2 x 3"],
    ["targets on another axis", () => pw.spectralSimilarity(test, shifted), "AXIS_MISMATCH", "The targets"],
    ["a clutter on another axis", () => pw.spectralSimilarity(test, library, { method: "gsam", clutter: shifted }), "AXIS_MISMATCH", "The clutter"],
    ["a sample with a gap, by its id", () => pw.spectralSimilarity(gap, library), "NON_FINITE", cal.ids[1]],
    ["a row with a gap, by its number", () => pw.spectralSimilarity([[1, 2], [1, NaN]], [[2, 1]]), "NON_FINITE", "row 1"],
    ["no targets", () => pw.spectralSimilarity([[1, 2]], []), "EMPTY", "The targets"],
    ["one spectrum that is not in a list of rows", () => pw.spectralSimilarity([[1, 2]], [2, 1]), "SHAPE_MISMATCH", "The targets"],
  ]) {
    const said = await refusal(run);
    check(what, said.startsWith(code) && said.includes(says), said);
  }
}

finish("Detection checks passed.");
