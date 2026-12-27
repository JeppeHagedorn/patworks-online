#!/usr/bin/env node
// The detection functions (web/imaging.js; spectral_similarity.rs, unmixing.rs,
// target_detection.rs and streaming_rx.rs in the engine's third module) through
// the public API.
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
/** Spectra as a dataset: `rows` of numbers, on the axis 0, 1, ... if not said. */
const datasetOf = (name, rows, axis = rows[0].map((_, j) => j), axisUnit = "index") =>
  new pw.Dataset({ name, axis: Float64Array.from(axis), axisName: "variable", axisUnit, X: Float64Array.from(rows.flat()), y: new Float64Array(rows.length).fill(NaN), ids: rows.map((_, i) => `${name}${i}`), roles: Array(rows.length).fill("calibration"), sourceRows: rows.map((_, i) => i) });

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
const library = datasetOf("target", [mean.map((m, j) => m + 0.05 * Math.exp(-(((position[j] - 0.2) / 0.1) ** 2))), Array.from(cal.X.subarray(7 * cal.cols, 8 * cal.cols)), position], cal.axis, cal.axisUnit);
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
  const inUnit = (axisUnit) => new pw.Dataset({ ...library, axisUnit });
  check("targets whose axis has no unit are taken", (await pw.spectralSimilarity(test, inUnit(""))).scores.X.join() === found.scores.X.join());
  const gap = cal.take([0, 1, 2]);
  gap.X[cal.cols + 3] = NaN;
  for (const [what, run, code, says] of [
    ["a method it does not have", () => pw.spectralSimilarity([[1, 2]], [[2, 1]], { method: "rx" }), "INVALID_OPTION", '"sam", "gsam", "ace"'],
    ["a ridge below 0", () => pw.spectralSimilarity([[1, 2]], [[2, 1]], { regularization: -1 }), "INVALID_OPTION", "regularization"],
    ["an option it does not have", () => pw.spectralSimilarity([[1, 2]], [[2, 1]], { background: [] }), "INVALID_OPTION", "background"],
    ["a clutter of one spectrum", () => pw.spectralSimilarity([[1, 2]], [[2, 1]], { method: "ace", clutter: [[1, 2]] }), "INVALID_OPTION patworks:detection:SimilarityClutter", "at least two rows"],
    ["a clutter of another width", () => pw.spectralSimilarity([[1, 2]], [[2, 1]], { method: "ace", clutter: [[1, 2, 3], [1, 2, 4]] }), "INVALID_OPTION patworks:detection:SimilarityClutter", "2 x 3"],
    ["targets on another axis", () => pw.spectralSimilarity(test, shifted), "AXIS_MISMATCH", "The targets"],
    ["... or in another unit", () => pw.spectralSimilarity(test, inUnit("cm-1")), "AXIS_MISMATCH", '"cm-1", the spectra in "nm"'],
    ["a clutter on another axis", () => pw.spectralSimilarity(test, library, { method: "gsam", clutter: shifted }), "AXIS_MISMATCH", "(clutter) of spectralSimilarity() are"],
    ["... or in another unit", () => pw.spectralSimilarity(test, library, { method: "gsam", clutter: inUnit("cm-1") }), "AXIS_MISMATCH", "(clutter) of spectralSimilarity() have"],
    ["a sample with a gap, by its id", () => pw.spectralSimilarity(gap, library), "NON_FINITE", cal.ids[1]],
    ["a row with a gap, by its number", () => pw.spectralSimilarity([[1, 2], [1, NaN]], [[2, 1]]), "NON_FINITE", "row 1"],
    ["no targets", () => pw.spectralSimilarity([[1, 2]], []), "EMPTY", "The targets of spectralSimilarity(): none were given."],
    ["one spectrum that is not in a list of rows", () => pw.spectralSimilarity([[1, 2]], [2, 1]), "SHAPE_MISMATCH", "The targets"],
  ]) {
    const said = await refusal(run);
    check(what, said.startsWith(code) && said.includes(says), said);
  }
}

console.log(`\nunmixSuccessiveProjection(): PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
/** The spectra that the fractions make of the pure pixels, flat by row. */
const mixed = ({ abundances: a, endmembers: e }) => Array.from({ length: a.rows * e.cols }, (_, k) => Array.from({ length: e.rows }, (_, m) => a.X[Math.floor(k / e.cols) * a.cols + m] * e.X[m * e.cols + (k % e.cols)]).reduce((x, y) => x + y));
/** The rows of a { X, rows, cols }. */
const rowsOf = ({ X, rows, cols }) => Array.from({ length: rows }, (_, i) => Array.from(X.subarray(i * cols, (i + 1) * cols)));
const together = (found) => rowsOf(found.abundances).every((row) => Number.isNaN(row[0]) || (row.every((v) => v >= 0) && Math.abs(row.reduce((x, y) => x + y) - 1) < 1e-14));
for (const { name, X, imageSize, count, mask = null, sortedPixels, reconstructionTol, withoutFractions = [], error } of upstream.unmixing) {
  const run = () => pw.unmixSuccessiveProjection(X, count, { imageSize, mask });
  if (error) {
    const said = await refusal(run);
    check(`${name}: refused, ${error}`, said.startsWith(`COMPONENTS_UNAVAILABLE ${error}: `), said);
    continue;
  }
  const found = await run();
  if (reconstructionTol) within(name, apart(mixed(found), X.flat()), reconstructionTol);
  else check(name, withoutFractions.every((i) => rowsOf(found.abundances)[i].every(Number.isNaN) && Number.isNaN(found.residual[i])));
  check("... no fraction below 0, each pixel's sum to 1, settled, the size kept", together(found) && found.converged && found.imageSize.join() === imageSize.join(), JSON.stringify(found));
  if (sortedPixels) check("... and the pure pixels are those", found.pixelIndices.slice().sort((a, b) => a - b).join() === sortedPixels.join(), found.pixelIndices.join());
}

console.log("\n... and the exact minimum, by trying every set of materials in NumPy\n");
const { image } = reference;
const pixels = datasetOf("pixel", image.noisy);
for (const { name, count, leftOut, tileSize, pixelIndices, abundances, residual, iterations, converged } of reference.unmixing) {
  const mask = leftOut.length ? pixels.ids.map((_, i) => !leftOut.includes(i)) : null;
  const found = await pw.unmixSuccessiveProjection(pixels, count, { mask, tileSize });
  const used = (list) => list.filter((_, i) => !leftOut.includes(i));
  within(`${name}: the fractions${converged ? "" : " of the last step"}`, apart(used(rowsOf(found.abundances)).flat(), abundances.flat()), 1e-7);
  within("... what they leave", apart(used(Array.from(found.residual)), residual), 1e-9);
  check(`... the same pixels, ${iterations} step${iterations === 1 ? "" : "s"}, ${converged ? "settled" : "not settled"}`, found.pixelIndices.join() === pixelIndices.join() && found.pixelIds.join() === pixelIndices.map((i) => `pixel${i}`).join() && found.iterations === iterations && found.converged === converged && together(found), JSON.stringify([found.pixelIndices, found.iterations, found.converged]));
}
{
  const found = await pw.unmixSuccessiveProjection(image.exact, 3, { imageSize: [image.height, image.width] });
  const material = found.pixelIndices.map((i) => image.shares[i].indexOf(1));
  check("without noise the three pure pixels are found", found.pixelIndices.slice().sort((a, b) => a - b).join() === image.purePixels.join(), found.pixelIndices.join());
  within("... and the fractions the image was made with", Math.max(...rowsOf(found.abundances).flatMap((row, i) => row.map((v, k) => Math.abs(v - image.shares[i][material[k]])))), 1e-7);
}

console.log("\nReal materials that look alike, or one too many: what the residual tells and converged does not\n");
{
  // 200 made-up pixels of 50 variables, a pure one of each material first; every material looks like its neighbour.
  let state = 7919;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const noise = () => Array.from({ length: 12 }, random).reduce((a, b) => a + b, -6);
  const materials = [0, 1, 2, 3].map((k) => Array.from({ length: 50 }, (_, j) => 0.2 + Math.exp(-(((j / 12.5 - k - 0.5) / 1.3) ** 2))));
  const shares = Array.from({ length: 200 }, (_, i) => {
    const parts = materials.map(() => -Math.log(random()));
    return parts.map((v, k) => (i < 4 ? Number(k === i) : v / parts.reduce((a, b) => a + b)));
  });
  const X = shares.map((row) => materials[0].map((_, j) => row.reduce((sum, share, k) => sum + share * materials[k][j], 0) + 0.001 * noise()));
  const dot = (a, b) => a.reduce((sum, v, j) => sum + v * b[j], 0);
  const [four, more, three, five] = await Promise.all([[4], [4, 5000], [3], [5, 5000]].map(([count, maxIterations = 500]) => pw.unmixSuccessiveProjection(X, count, { maxIterations })));
  const off = (found) => Math.max(...rowsOf(found.abundances).flatMap((row, i) => row.map((v, k) => Math.abs(v - shares[i][found.pixelIndices[k]]))));
  const most = (found) => Math.max(...found.residual);
  const cosine = dot(materials[0], materials[1]) / Math.hypot(...materials[0]) / Math.hypot(...materials[1]);
  check(`four, each with a cosine of ${cosine.toFixed(2)} to the next: their pure pixels are chosen, and 500 steps do not settle`, cosine.toFixed(2) === "0.88" && four.pixelIndices.toSorted().join() === "0,1,2,3" && !four.converged);
  within("... though the fractions are right by then", off(four), 0.005);
  check(`... ${more.iterations} steps settle, and change them by less than 1e-4`, more.converged && more.iterations < 1000 && apart(Array.from(more.abundances.X), Array.from(four.abundances.X)) < 1e-4, more.iterations);
  check("one of them fewer settles, and is wrong: the fractions by more than 0.5, the largest residual more than 100 times higher", three.converged && off(three) > 0.5 && most(three) > 100 * most(four), `${off(three)} ${most(three) / most(four)}`);
  check("one too many does not settle in 5000 steps either, and lowers the largest residual by less than 10 %", !five.converged && most(five) > 0.9 * most(four), most(five) / most(four));

  // The largest and the median residual with three, four and five materials, or other `counts`.
  const residuals = async (image, mask = null, counts = [3, 4, 5]) => (await Promise.all(counts.map((count) => pw.unmixSuccessiveProjection(image, count, { mask, maxIterations: 1000 })))).map(({ residual }) => {
    const sorted = Array.from(residual).filter(Number.isFinite).sort((a, b) => a - b);
    return { largest: sorted.at(-1), median: sorted[sorted.length >> 1] };
  });
  const said = (list) => list.map(({ largest, median }) => `${largest.toFixed(3)} (${median.toFixed(3)})`).join(", ");
  /** What the texts say of the right number: one fewer raises a residual clearly, one more lowers neither so. */
  const tells = ([few, right, many], which) => few[which] > 5 * right[which] && many[which] > 0.9 * right[which];
  const same = (list, which) => Math.max(...list.map((r) => r[which])) < 1.05 * Math.min(...list.map((r) => r[which]));
  for (const [what, share, first] of [["one nearly empty pixel", 0.02, 199], ["ten edge pixels at half the signal", 0.5, 190]]) {
    const image = X.map((row, i) => (i >= first ? row.map((v) => share * v) : row));
    const [all, used] = [await residuals(image), await residuals(image, image.map((_, i) => i < first))];
    check(`${what}: the largest residual is the same with three, four and five materials, and the median tells: ${said(all)}`, same(all, "largest") && tells(all, "median"));
    check(`... left out by the mask both tell: ${said(used)}`, tells(used, "largest") && tells(used, "median"));
    if (share === 0.02) check("... the numbers of README.md", said(all) === "4.237 (0.204), 4.237 (0.008), 4.237 (0.008)");
  }
  // The material that is missed when three are asked for, in five pixels only.
  const missed = [0, 1, 2, 3].find((k) => !three.pixelIndices.includes(k));
  const rare = await residuals(shares.map((row, i) => {
    const kept = row.map((v, k) => (k === missed && i >= 8 ? 0 : v));
    const total = kept.reduce((a, b) => a + b);
    return materials[0].map((_, j) => kept.reduce((sum, share, k) => sum + (share / total) * materials[k][j], 0) + 0.001 * noise());
  }));
  check(`a material in five pixels: the largest tells, and the median does not: ${said(rare)}`, tells(rare, "largest") && same(rare, "median"));
  const thick = (image, most) => image.map((row) => {
    const thickness = 1 - most + 2 * most * random();
    return row.map((v) => thickness * v);
  });
  const uneven = await residuals(thick(X, 0.2));
  check(`a thickness that changes by up to 20 %: neither tells: ${said(uneven)}`, !tells(uneven, "largest") && !tells(uneven, "median"));
  // Twelve images of two materials with ten pure pixels, and a thickness that hardly changes: what the third material asked for does in the middle one of them.
  const falls = { largest: [], median: [] };
  for (let image = 0; image < 12; image++) {
    const two = Array.from({ length: 300 }, (_, i) => (i < 10 ? i % 2 : random())).map((a) => Array.from({ length: 60 }, (_, j) => [a, 1 - a].reduce((sum, share, k) => sum + share * (0.2 + Math.exp(-((j / 30 - k - 0.5) ** 2))), 0) + 0.002 * noise()));
    const [right, many] = await residuals(thick(two, 0.02), null, [2, 3]);
    for (const which of ["largest", "median"]) falls[which].push(many[which] / right[which]);
  }
  const [largest, median] = [falls.largest, falls.median].map((list) => list.toSorted((a, b) => a - b)[6]);
  check(`one that changes by up to 2 %, two materials: a third lowers the median too (to ${median.toFixed(2)}), and by the same measure the largest not (${largest.toFixed(2)})`, median < 0.9 && largest > 0.9);
}

await called("unmixSuccessiveProjection()", (d) => pw.unmixSuccessiveProjection(d, 3), { data: pixels });
{
  const damaged = pixels.take(pixels.ids.map((_, i) => i));
  damaged.X.fill(NaN, 0, damaged.cols);
  const mask = damaged.ids.map((_, i) => i !== 0);
  const [found, bytes] = [await pw.unmixSuccessiveProjection(damaged, 3, { mask }), await pw.unmixSuccessiveProjection(damaged, 3, { mask: Uint8Array.from(mask, Number) })];
  check("a pixel that is left out may have a gap", Number.isNaN(found.residual[0]) && found.converged && found.ids.length === 48);
  check("... and 1 and 0 say the same as true and false", JSON.stringify(found) === JSON.stringify(bytes));
  check("PATworks' names of the options are taken", (await pw.unmixSuccessiveProjection(pixels, 3, { MaxIterations: 2, Tolerance: 1e-3, TileSize: 5 })).iterations === 2);

  console.log("\nWhat is refused\n");
  for (const [what, run, code, says] of [
    ["no endmember", () => pw.unmixSuccessiveProjection(pixels, 0), "INVALID_OPTION", "count"],
    ["more than the image has independent spectra", () => pw.unmixSuccessiveProjection(image.exact, 4), "COMPONENTS_UNAVAILABLE patworks:detection:Rank", "only 3 independent spectra: 4 pure ones"],
    ["two of an image with one spectrum", () => pw.unmixSuccessiveProjection(Array(5).fill([1, 2, 3]), 2), "COMPONENTS_UNAVAILABLE patworks:detection:Rank", "the same spectrum"],
    ["one of an image of zeros", () => pw.unmixSuccessiveProjection(Array(5).fill([0, 0, 0]), 1), "COMPONENTS_UNAVAILABLE patworks:detection:Rank", "0 throughout"],
    ["more than it has bands", () => pw.unmixSuccessiveProjection(pixels, 16), "COMPONENTS_UNAVAILABLE patworks:detection:Rank", "A count of 16 needs at least as many pixels in use, and as many variables; there are 48 and 15"],
    ["no pixel to use", () => pw.unmixSuccessiveProjection(pixels, 1, { mask: Array(48).fill(false) }), "COMPONENTS_UNAVAILABLE patworks:detection:Rank", "there are 0 and 15"],
    ["a mask of another length", () => pw.unmixSuccessiveProjection(pixels, 2, { mask: [true] }), "SHAPE_MISMATCH patworks:detection:Mask", "48"],
    ["an empty mask", () => pw.unmixSuccessiveProjection(pixels, 2, { mask: [] }), "SHAPE_MISMATCH patworks:detection:Mask", "48"],
    ["a mask that is no list", () => pw.unmixSuccessiveProjection(pixels, 2, { mask: true }), "INVALID_OPTION", "mask"],
    ["row numbers for a mask", () => pw.unmixSuccessiveProjection(pixels, 2, { mask: [0, 1, 2] }), "INVALID_OPTION", "entry 2"],
    ["an image of another size", () => pw.unmixSuccessiveProjection(pixels, 2, { imageSize: [6, 7] }), "SHAPE_MISMATCH patworks:detection:Cube", "[6,7]"],
    ["an image of one band", () => pw.unmixSuccessiveProjection([[1], [2]], 1), "SHAPE_MISMATCH patworks:detection:Cube", "at least 2"],
    ["no steps", () => pw.unmixSuccessiveProjection(pixels, 3, { maxIterations: 0 }), "INVALID_OPTION", "maxIterations"],
    ["a tolerance of 0", () => pw.unmixSuccessiveProjection(pixels, 3, { tolerance: 0 }), "INVALID_OPTION", "tolerance"],
    ["blocks of half a pixel", () => pw.unmixSuccessiveProjection(pixels, 3, { tileSize: 0.5 }), "INVALID_OPTION", "tileSize"],
    ["a used pixel with a gap, by its id", () => pw.unmixSuccessiveProjection(damaged, 3), "NON_FINITE", "pixel0"],
    ["... also beside a mask", () => pw.unmixSuccessiveProjection(damaged, 3, { mask: mask.map((_, i) => i !== 1) }), "NON_FINITE", "pixel0"],
  ]) {
    const said = await refusal(run);
    check(what, said.startsWith(code) && said.includes(says), said);
  }
}

console.log(`\niterativeTargetDetection(): PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
const blend = upstream.targetDetection.scene; // 192 made-up pixels; the last four hold target 1, target 2, both, and another material
const LABELS = ["clutter", "possible", "detected", "no-call"];
const calls = (found) => found.classifications.map((row) => row.join()).join(";");
const flatOf = ({ X }) => Array.from(X);
/** Row by row, the labels of the reference's texts (one per target). */
const labelled = (texts) => Array.from(texts[0], (_, i) => texts.map((text) => LABELS[text[i]]).join()).join(";");
const byName = (cases, data, name) => cases.find((c) => c.data === data && c.name === name);
{
  const { X, targets } = blend;
  const run = (options = {}, x = X, t = targets) => pw.iterativeTargetDetection(x, t, options);
  const els = await run({ method: "els" });
  const gls = await run();
  const size = [12, 16];
  // MATLAB's mask(2:3:10, 2:4:14) = false of 12 x 16 pixels, column by column.
  const mask = X.map((_, i) => !([1, 4, 7].includes(i % 12) && [1, 5, 9, 13].includes(Math.floor(i / 12))));
  const TESTS = {
    async jointContributionsMatchIndependentActiveSetOracle({ contributions, q }) {
      for (const [method, name] of [["els-gls", "one pass"], ["els", "one pass, equal weights"]]) {
        const found = await run({ clutterComponents: 1, method, maxCondition: 10, maxIterations: 1 });
        const oracle = byName(reference.targetDetection, "patworks", name);
        within(`${method}: the amounts of every set of targets`, apart(flatOf(found.contributions), oracle.contributions.flat()), contributions);
        within("... and what they leave", apart(Array.from(found.qResiduals), oracle.q), q);
        const alone = await Promise.all(targets.map((t) => run({ method, maxIterations: 1 }, X, [t])));
        const gap = Math.hypot(...alone.flatMap((one, j) => flatOf(one.contributions).map((c, i) => c - oracle.contributions[i][j])));
        check("... none below 0, and not those of each target by itself", Math.min(...flatOf(found.contributions)) >= 0 && gap > 0.05, gap);
      }
    },
    async scoreAndConcentrationAreInvariantToRowIntensity({ contributions, scores }) {
      const other = await run({ method: "els" }, X.map((row, i) => row.map((v) => v * (0.18 + ((3.4 - 0.18) * i) / 191))), targets.map((row, j) => row.map((v) => v * [3.1, 0.27][j])));
      within("every spectrum brighter or darker: the amounts", apart(flatOf(other.contributions), flatOf(els.contributions)), contributions);
      within("... and the scores", apart(flatOf(other.scores), flatOf(els.scores)), scores);
      check("... and the same calls and clutter", calls(other) === calls(els) && other.modelClutterMask.join() === els.modelClutterMask.join());
    },
    async rectangularCubeAndRegionPreserveOriginalRows({ contributions, scores }) {
      const targetNames = ["polymer A", "polymer B"];
      const image = await run({ imageSize: size, mask, targetNames });
      const used = (list) => list.filter((_, i) => mask[i]);
      const alone = await run({ targetNames }, used(X));
      within("a region of an image, as if the rest were not there: the amounts", apart(used(rowsOf(image.contributions)).flat(), flatOf(alone.contributions)), contributions);
      within("... and the scores", apart(used(rowsOf(image.scores)).flat(), flatOf(alone.scores)), scores);
      check("... the calls, the size and the names", used(image.classifications).join() === alone.classifications.join() && image.imageSize.join() === "12,16" && image.targetNames.join() === targetNames.join() && image.classifications.length === 192);
      check("... and the rest is excluded", mask.every((yes, i) => yes || (image.classifications[i].join() === "excluded,excluded" && image.pixelClass[i] === "excluded" && !image.modelClutterMask[i] && !image.clutterMask[i])));
    },
    async targetLikeAndUnmodeledPixelsTakeDifferentRoutes() {
      const strict = await run({ method: "els", highThreshold: Math.max(...flatOf(els.scores)) + 1 });
      check("a target is detected, another material is a no-call", els.classifications[188][0] === "detected" && els.classifications[189][1] === "detected" && els.classifications[191].join() === "no-call,no-call" && els.qResiduals[191] > els.qLimit);
      check("... and more than 100 pixels are clutter", els.classifications.filter((row) => row.join() === "clutter,clutter").length > 100);
      check("a higher high threshold: possible, and the same clutter", strict.classifications[188][0] === "possible" && strict.classifications[189][1] === "possible" && strict.modelClutterMask.join() === els.modelClutterMask.join());
    },
    async iterationBudgetBoundsTheReportedHistory() {
      const [one, two] = [await run({ method: "els", maxIterations: 1 }), await run({ method: "els", maxIterations: 2 })];
      check("no more passes than maxIterations, and none takes a pixel back", one.history.length === 1 && [1, 2].includes(two.history.length) && two.modelClutterMask.every((yes, i) => !yes || one.modelClutterMask[i]));
    },
    async collinearTargetLibraryIsRejected() {
      const said = await refusal(() => run({}, X, [targets[0], targets[0].map((v) => 2 * v)]));
      check("the same target twice is refused", said.startsWith("UNIDENTIFIABLE patworks:detection:UnidentifiableTargets: ") && said.includes("other targets"), said);
    },
    async wrongSpatialMaskIsRejected() {
      const said = await refusal(() => run({ imageSize: size, mask: Array(15 * 12).fill(true) }));
      check("a mask of another image is refused", said.startsWith("SHAPE_MISMATCH patworks:detection:InvalidMask: ") && said.includes("192; it has 180"), said);
    },
    async highThresholdBelowLowIsRejected() {
      const said = await refusal(() => run({ lowThreshold: 5, highThreshold: 2.5 }));
      check("a high threshold below the low one is refused", said.startsWith("INVALID_OPTION patworks:detection:InvalidThresholds: ") && said.includes("2.5 and 5"), said);
    },
    async exactBlankHasFiniteScoresAndPositiveResidualTolerance() {
      const found = await run({}, Array(12).fill([1, 2, 3, 4, 5, 6]), [[6, 1, 3, 2, 1, 3]]);
      check("12 times the same spectrum: all clutter, finite scores, a limit above 0", found.clutterMask.every(Boolean) && flatOf(found.scores).every(Number.isFinite) && found.qLimit > 0 && found.converged, JSON.stringify(found.scores));
    },
    async nullScaleRetainsNegativeBlankVariation({ all }) {
      const [target] = targets;
      const found = await run({ method: "els" }, X, [target]);
      const unit = (row) => row.map((v) => v / row.reduce((sum, w) => sum + Math.abs(w), 0));
      const [t, [b], dot] = [unit(target), found.model.clutterBasis, (u, v) => u.reduce((sum, w, j) => sum + w * v[j], 0)];
      // Least squares of a spectrum on the target and the background direction (of length 1).
      const signed = X.map(unit).map((row) => (dot(t, row) - dot(t, b) * dot(b, row)) / (dot(t, t) - dot(t, b) ** 2));
      const blank = signed.filter((_, i) => found.modelClutterMask[i]);
      const mean = blank.reduce((a, v) => a + v) / blank.length;
      const sd = Math.sqrt(blank.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (blank.length - 1));
      within("the SD and mean of the background are those of the amounts without a bound", Math.max(Math.abs(found.model.clutterSD[0] - sd), Math.abs(found.model.clutterMeanContribution[0] - mean)), all);
      within("... and an amount below 0 is 0", apart(flatOf(found.contributions), signed.map((v) => Math.max(0, v))), all);
      check("... some of the background's are below 0", Math.min(...blank) < 0);
    },
    async GLSWithUnitConditionAgreesWithOrdinaryELS({ contributions }) {
      const found = await run({ maxCondition: 1 });
      within("els-gls with maxCondition 1 is els: the amounts", apart(flatOf(found.contributions), flatOf(els.contributions)), contributions);
      check("... and the calls", calls(found) === calls(els));
    },
    async rejectFlatLibraryInClutterSubspace() {
      const said = await refusal(() => run({}, Array(10).fill([1, 2, 3, 4, 5]), [[2, 4, 6, 8, 10]]));
      check("a target that is the background is refused", said.startsWith("UNIDENTIFIABLE patworks:detection:UnidentifiableTargets: "), said);
    },
    async maskAllowsInvalidPixelsOutsideTheAnalysis() {
      const mask = X.map((_, i) => i !== 0 && i !== 2);
      const found = await run({ mask }, X.map((row, i) => (i === 0 ? row.map(() => NaN) : i === 2 ? row.map(() => 0) : row)));
      check("a pixel that is left out may have a gap or be 0 throughout", mask.every((yes, i) => (yes ? Number.isFinite(found.qResiduals[i]) : found.pixelClass[i] === "excluded" && Number.isNaN(found.qResiduals[i]))));
    },
  };
  for (const { name, tolerances } of upstream.targetDetection.tests) await TESTS[name](tolerances);
  // What an earlier pass found stays, as in PATworks: on this image two pixels with a target, which the last fit takes for background.
  const kept = await run({ clutterComponents: 2 });
  const once = await pw.applyTargetDetection(kept, X);
  const other = kept.pixelClass.flatMap((call, i) => (call === once.pixelClass[i] ? [] : [[i, call, once.pixelClass[i]].join(" ")]));
  check("a call of an earlier pass stays, and applyTargetDetection() on the same image differs there alone", other.join() === "188 possible clutter,190 possible clutter" && [188, 190].every((i) => kept.scores.X.subarray(2 * i, 2 * i + 2).every((v) => v < 2.5)) && flatOf(once.scores).join() === flatOf(kept.scores).join(), other.join());
  check("the default is els-gls, which weighs what the background varies in", gls.settings.method === "els-gls" && gls.model.whiteningFactors.length > 0 && els.model.whiteningFactors.length === 0);
}

console.log("\n... and the whole iteration with dense weights and every set of targets, NumPy and SciPy\n");
const { images } = reference;
const [first, second] = [datasetOf("first", images.first.X), datasetOf("second", images.second.X)];
/** Spectra, targets and options of a case of the reference. */
function detectionCase({ data, targets: count, options }) {
  const names = { k: "clutterComponents", condition: "maxCondition", low: "lowThreshold", high: "highThreshold", confidence: "confidence", limit: "maxIterations" };
  const given = Object.fromEntries(Object.entries(options).map(([key, value]) => (key === "weighted" ? ["method", value ? "els-gls" : "els"] : [names[key], value])));
  if (data === "patworks") return [blend.X, blend.targets.slice(0, count), given];
  if (data === "image") return [first, images.targets.slice(0, count), given];
  const X = Array.from({ length: cal.rows }, (_, i) => Array.from({ length: Math.ceil(cal.cols / 8) }, (_, j) => cal.X[i * cal.cols + 8 * j]));
  const narrow = X[0].map((_, j) => Math.exp(-(((-1 + (2 * j) / (X[0].length - 1) - 0.2) / 0.03) ** 2)));
  const sum = (row) => row.reduce((a, b) => a + b);
  for (const i of images.planted) {
    const share = (0.04 * sum(X[i])) / sum(narrow);
    X[i] = X[i].map((v, j) => v + share * narrow[j]);
  }
  return [X, [narrow], given];
}
/** The largest gaps of amounts, scores (relative to the largest) and Q (likewise). */
const gaps = (found, expected) => {
  const top = (list) => Math.max(...list.map(Math.abs));
  const scores = expected.scores.flat();
  return Math.max(apart(flatOf(found.contributions), expected.contributions.flat()), apart(flatOf(found.scores), scores) / top(scores), apart(Array.from(found.qResiduals), expected.q) / top(expected.q));
};
for (const one of reference.targetDetection) {
  const [x, targets, options] = detectionCase(one);
  const found = await pw.iterativeTargetDetection(x, targets, options);
  within(`${one.data}, ${one.name}: amounts, scores and Q`, gaps(found, one), 1e-9);
  within("... the limit of Q in every pass, the background's SD", Math.max(...found.history.map((pass, i) => Math.abs(pass.qLimit / one.history[i][3] - 1)), Math.abs(found.qLimit / one.qLimit - 1), ...one.clutterSD.map((sd, j) => Math.abs(found.model.clutterSD[j] / sd - 1))), 1e-9);
  const passes = JSON.stringify(found.history.map(({ fittedClutter, retainedClutter, noCalls }) => [fittedClutter, retainedClutter, noCalls]));
  const stopped = found.converged ? "stable" : one.stopReason;
  check(`... the same calls in ${one.history.length} pass${one.history.length > 1 ? "es" : ""}, then "${stopped}"`, calls(found) === labelled(one.calls) && passes === JSON.stringify(one.history.map((pass) => pass.slice(0, 3))) && found.modelClutterMask.flatMap((yes, i) => (yes ? [i] : [])).join() === one.clutter.join() && found.stopReason === stopped && found.finalRefit === (one.stopReason === "iteration-limit"), `${passes} ${found.stopReason} ${JSON.stringify(one.history)}`);
}
{
  // (A target in 10 % of a pixel or more: none is missed, and nothing else is taken for one.)
  const found = await pw.iterativeTargetDetection(first, images.targets, { clutterComponents: 2, imageSize: [images.height, images.width], targetNames: ["A", "B"] });
  const holds = (i) => images.first.A.includes(i) || images.first.B.includes(i);
  const called = found.pixelClass.flatMap((call, i) => (call === "detected" || call === "no-call" ? [i] : []));
  const planted = first.ids.flatMap((_, i) => (holds(i) || images.first.other.includes(i) ? [i] : []));
  check(`the made-up image: the ${planted.length} pixels that hold something, and no other, are detected or no-calls`, called.join() === planted.join(), `${called} / ${planted}`);
  check("... those of the other material are no-calls", images.first.other.every((i) => found.pixelClass[i] === "no-call"));
}

await called("iterativeTargetDetection()", (d) => pw.iterativeTargetDetection(d, images.targets, { clutterComponents: 2 }), { data: first });
{
  const targets = datasetOf("target", images.targets);
  const found = await pw.iterativeTargetDetection(first, targets, { clutterComponents: 2 });
  check("a dataset's ids stand with the pixels, and those of the targets are their names", found.ids.join() === first.ids.join() && found.targetNames.join() === "target0,target1" && found.model.targetNames.join() === "target0,target1");
  check("... and its axis in the model", found.model.axis.join() === Array.from(first.axis).join() && found.model.axisUnits === "index");
  check("rows are named Target 1 and so on, without an axis", (await pw.iterativeTargetDetection(blend.X, blend.targets)).targetNames.join() === "Target 1,Target 2");
  const named = await pw.iterativeTargetDetection(blend.X, blend.targets, { TargetNames: ["a", "b"], ClutterComponents: 1, Method: "ELS", MaxCondition: 5, LowThreshold: 2, HighThreshold: 4, Confidence: 0.99, MaxIterations: 3, Mask: null, Axis: [9, 8, 7, 6, 5, 4, 3, 2, 1, 0], AxisUnits: " nm " });
  check("PATworks' names of the options are taken", JSON.stringify(named.settings) === '{"clutterComponents":1,"method":"els","maxCondition":5,"lowThreshold":2,"highThreshold":4,"confidence":0.99,"maxIterations":3}' && named.model.axisUnits === "nm" && named.model.axis[0] === 9, JSON.stringify(named.settings));
  check("the model is plain data that JSON keeps", JSON.stringify(JSON.parse(JSON.stringify(found.model))) === JSON.stringify(found.model) && Object.isFrozen(found.model));

  const inUnit = (axisUnit) => new pw.Dataset({ ...targets, axisUnit });
  const plain = { axis: Array.from(first.axis), axisUnits: "index", clutterComponents: 2 };
  check("rows with their axis take a dataset of targets on the same one, also one without a unit", (await Promise.all([targets, inUnit("")].map((t) => pw.iterativeTargetDetection(images.first.X, t, plain)))).every((one) => calls(one) === calls(found)));

  // One unit in two spellings: a file of an instrument says "cm^-1", a person "cm-1".
  const image = (axisUnit) => new pw.Dataset({ ...first, axisUnit });
  for (const [one, ...others] of [["cm^-1", "cm-1", "cm\u207b\u00b9", "1/cm", " CM^-1 "], ["nm", "nanometers", "Nanometre"]]) {
    const taken = await Promise.all(others.flatMap((unit) => [
      pw.iterativeTargetDetection(image(one), inUnit(unit), { clutterComponents: 2 }).then((r) => calls(r) === calls(found)),
      pw.iterativeTargetDetection(images.first.X, inUnit(one), { ...plain, axisUnits: unit }).then((r) => calls(r) === calls(found)),
      pw.spectralSimilarity(image(one), inUnit(unit), { method: "gsam", clutter: image(unit) }).then(({ scores }) => scores.rows === first.rows),
      pw.applyTargetDetection({ ...found.model, axisUnits: one }, image(unit)).then((r) => r.pixelClass.length === first.rows),
      pw.applyTargetDetection({ ...found.model, axisUnits: unit.trim() }, images.first.X, { axis: plain.axis, axisUnits: one }).then((r) => r.pixelClass.length === first.rows),
    ])).then((all) => all.every(Boolean), (error) => error.message);
    check(`"${one}" is also ${others.map((unit) => `"${unit}"`).join(", ")}: between spectra, targets, clutter and model`, taken === true, taken);
  }

  console.log("\nWhat is refused\n");
  const shifted = new pw.Dataset({ ...targets, axis: Float64Array.from(targets.axis, (v) => v + 1) });
  const [gap, dark] = [NaN, 0].map((value) => {
    const damaged = first.take(first.ids.map((_, i) => i));
    damaged.X.fill(value, 0, damaged.cols);
    return damaged;
  });
  const run = (options = {}, x = blend.X, t = blend.targets) => () => pw.iterativeTargetDetection(x, t, options);
  for (const [what, call, code, says] of [
    ["a method it does not have", run({ method: "gls" }), "INVALID_OPTION", '"els", "els-gls"'],
    ["an option it does not have", run({ sink: 1 }), "INVALID_OPTION", "sink"],
    ["a condition below 1", run({ maxCondition: 0.5 }), "INVALID_OPTION", "at least 1; got 0.5"],
    ["an infinite condition", run({ maxCondition: Infinity }), "INVALID_OPTION", "maxCondition"],
    ["a confidence of 0.5", run({ confidence: 0.5 }), "INVALID_OPTION", "between 0.5 and 1"],
    ["a threshold of 0", run({ lowThreshold: 0 }), "INVALID_OPTION", "lowThreshold"],
    ["half a background direction", run({ clutterComponents: 1.5 }), "INVALID_OPTION", "clutterComponents"],
    ["no pass", run({ maxIterations: 0 }), "INVALID_OPTION", "maxIterations"],
    ["more directions than there are bands for", run({ clutterComponents: 8 }), "TOO_FEW_ROWS patworks:detection:InsufficientData", "clutterComponents 8 and 2 targets need at least 10 pixels in use and 11 variables; there are 192 and 10"],
    ["two pixels", run({}, blend.X.slice(0, 2)), "TOO_FEW_ROWS patworks:detection:InsufficientData", "at least 3 pixels"],
    ["no pixel to use", run({ mask: blend.X.map(() => false) }, blend.X, blend.targets.slice(1)), "TOO_FEW_ROWS patworks:detection:InsufficientData", "clutterComponents 1 and 1 target need at least 3 pixels in use and 3 variables; there are 0 and 10"],
    ["no spectra", run({}, []), "EMPTY", "The spectra of iterativeTargetDetection(): none were given."],
    ["more directions than the background has", run({ clutterComponents: 2 }, Array(5).fill([1, 2, 3, 4]), [[4, 1, 1, 1]]), "COMPONENTS_UNAVAILABLE patworks:detection:ClutterRank", "fewer than 2 independent directions: give a smaller clutterComponents."],
    ["a target twice, with one background direction", run({}, blend.X, [blend.targets[0], blend.targets[0]]), "UNIDENTIFIABLE patworks:detection:UnidentifiableTargets", "Leave it out. ("],
    ["... and with two", run({ clutterComponents: 2 }, blend.X, [blend.targets[0], blend.targets[0]]), "UNIDENTIFIABLE patworks:detection:UnidentifiableTargets", "Leave it out, or give a smaller clutterComponents. ("],
    ["an empty mask", run({ mask: [] }), "SHAPE_MISMATCH patworks:detection:InvalidMask", "192; it has 0"],
    ["an image of another size", run({ imageSize: [12, 15] }), "SHAPE_MISMATCH patworks:detection:Cube", "[12,15]"],
    ["targets of another width", run({}, blend.X, [[1, 2, 3]]), "SHAPE_MISMATCH patworks:detection:BandMismatch", "10 variables and the targets 3"],
    ["targets on another axis", run({}, first, shifted), "AXIS_MISMATCH", "The targets"],
    ["... also where the axis of the spectra is an option", run(plain, images.first.X, shifted), "AXIS_MISMATCH", "The targets"],
    ["targets in another unit", run({}, first, inUnit("nm")), "AXIS_MISMATCH", '"nm", the spectra in "index"'],
    ["... also where the axis of the spectra is an option", run({ ...plain, axisUnits: "cm-1" }, images.first.X, inUnit("nm")), "AXIS_MISMATCH", '"nm", the spectra in "cm-1"'],
    ["one name for two targets", run({ targetNames: ["a"] }), "INVALID_OPTION patworks:detection:InvalidNames", "2 different texts"],
    ["two names for one target", run({ targetNames: ["a", "b"] }, blend.X, blend.targets.slice(1)), "INVALID_OPTION patworks:detection:InvalidNames", 'one text, as there is one target; got "a", "b"'],
    ["the same name twice", run({ targetNames: ["a", "a"] }), "INVALID_OPTION patworks:detection:InvalidNames", 'got "a", "a"'],
    ["an empty name", run({ targetNames: ["a", " "] }), "INVALID_OPTION patworks:detection:InvalidNames", "targetNames"],
    ["an axis without its unit", run({ axis: blend.X[0].map((_, j) => j) }), "INVALID_OPTION patworks:detection:SpectralAxis", "together"],
    ["an axis that turns", run({ axis: [0, 1, 2, 3, 4, 5, 6, 7, 8, 8], axisUnits: "nm" }), "INVALID_OPTION patworks:detection:SpectralAxis", "10 numbers"],
    ["an axis beside a dataset, which has one", run({ axis: Array.from(first.axis), axisUnits: "nm" }, first, targets), "INVALID_OPTION patworks:detection:SpectralAxis", "from the dataset"],
    ["a pixel with a gap, by its id", run({}, gap, targets), "NON_FINITE", "first0"],
    ["a pixel that is 0 throughout, by its id", run({}, dark, targets), "ZERO_SPECTRUM patworks:detection:ZeroSpectrum", "first0 is 0 throughout, so it has no shape to compare; leave it out (mask)"],
    ["a target that is 0 throughout", run({}, blend.X, [blend.targets[0], Array(10).fill(0)]), "ZERO_SPECTRUM patworks:detection:ZeroSpectrum", "row 1 (from 0) is 0 throughout, so it has no shape to compare; leave it out (patworks:"],
  ]) {
    const said = await refusal(call);
    check(what, said.startsWith(code) && said.includes(says), said);
  }
}

console.log(`\napplyTargetDetection(): PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
{
  const { X, targets } = blend;
  const fit = (options, x = X) => pw.iterativeTargetDetection(x, targets, options);
  const apply = (model, x, options = {}) => pw.applyTargetDetection(model, x, options);
  const TESTS = {
    async calibratedModelMatchesJointOracleAndFinalPass({ contributions, q, scores }) {
      for (const [method, name] of [["els-gls", "one pass"], ["els", "one pass, equal weights"]]) {
        const fitted = await fit({ method, maxIterations: 1 });
        const found = await apply(fitted.model, X);
        const oracle = byName(reference.targetDetection, "patworks", name);
        within(`${method}, the image itself: the amounts of every set of targets`, apart(flatOf(found.contributions), oracle.contributions.flat()), contributions);
        within("... what they leave", apart(Array.from(found.qResiduals), oracle.q), q);
        within("... the scores of the fit", apart(flatOf(found.scores), flatOf(fitted.scores)), scores);
        const { coefficientResolution, lowThreshold, highThreshold, qLimit } = fitted.model;
        const rule = oracle.contributions.map((row, i) => row.map((c, j) => (oracle.q[i] > qLimit ? "no-call" : c <= coefficientResolution || found.scores.X[2 * i + j] <= lowThreshold ? "clutter" : found.scores.X[2 * i + j] > highThreshold ? "detected" : "possible")).join()).join(";");
        check("... the calls by the rule of one pass, and how they came about", calls(found) === rule && found.decisionMode === "calibrated" && fitted.decisionMode === "iterative-scene" && !("modelClutterMask" in found) && !("history" in found));
      }
    },
    async heldOutSpectraScoreIndependentlyOfCompanionRows({ scores, q }) {
      for (const method of ["els-gls", "els"]) {
        const fitted = await fit({ method }, X.slice(0, 180));
        const before = JSON.stringify(fitted.model);
        const held = X.slice(180);
        const found = await apply(fitted, held);
        const mask = held.map((_, i) => i !== 1);
        const turned = await apply(fitted.model, held.toReversed().map((row, i) => (i === 1 ? row.map(() => NaN) : row)), { imageSize: [3, 4], mask });
        const back = (list) => list.toReversed().filter((_, i) => i !== 10);
        const others = (list) => list.filter((_, i) => i !== 10);
        within(`${method}, the pixels in another order and one left out: the scores`, apart(back(rowsOf(turned.scores)).flat(), others(rowsOf(found.scores)).flat()), scores);
        check("... the calls and the size", back(turned.classifications).join() === others(found.classifications).join() && turned.pixelClass[1] === "excluded" && turned.imageSize.join() === "3,4");
        const single = await Promise.all(held.map((row) => apply(fitted.model, [row])));
        within("... every pixel by itself: the scores", apart(single.flatMap((one) => flatOf(one.scores)), flatOf(found.scores)), scores);
        within("... and Q", apart(single.map((one) => one.qResiduals[0]), Array.from(found.qResiduals)), q);
        check("... the calls; the other material is a no-call; the model stays as it was", single.map(calls).join(";") === calls(found) && found.pixelClass.at(-1) === "no-call" && found.qLimit === fitted.qLimit && JSON.stringify(fitted.model) === before);
      }
    },
    async axisValidationAndWhollyExcludedImages() {
      const nm = Array.from({ length: 10 }, (_, j) => 1000 - 8 * j);
      const fitted = await fit({ axis: nm, axisUnits: "nm" });
      const none = await apply(fitted, Array.from({ length: 6 }, () => Array(10).fill(NaN)), { imageSize: [2, 3], mask: Array(6).fill(false), axis: Float64Array.from(nm), axisUnits: "nm" });
      check("an image that is left out whole: every pixel is excluded", none.pixelClass.join() === Array(6).fill("excluded").join() && none.scores.rows === 6 && none.scores.cols === 2 && none.qResiduals.every(Number.isNaN));
      for (const [what, run, start] of [
        ["no axis, where the model has one", () => apply(fitted, X), "AXIS_MISMATCH patworks:detection:SpectralAxisMismatch"],
        ["the axis the other way round", () => apply(fitted, X, { axis: nm.toReversed(), axisUnits: "nm" }), "AXIS_MISMATCH patworks:detection:SpectralAxisMismatch"],
        ["another unit", () => apply(fitted, X, { axis: nm, axisUnits: "cm-1" }), "AXIS_MISMATCH patworks:detection:SpectralAxisMismatch"],
        ["fewer variables", () => apply(fitted, X.map((row) => row.slice(0, 9))), "SHAPE_MISMATCH patworks:detection:BandMismatch"],
        ["an axis with a position twice, in a fit", () => fit({ axis: [...nm.slice(0, 9), nm[8]], axisUnits: "nm" }), "INVALID_OPTION patworks:detection:SpectralAxis"],
      ]) {
        const said = await refusal(run);
        check(`${what}: refused`, said.startsWith(`${start}: `), said);
      }
    },
  };
  for (const { name, tolerances } of upstream.targetDetection.modelTests) await TESTS[name](tolerances);
}

console.log("\n... and a second image, NumPy and SciPy\n");
for (const one of reference.targetDetection.filter((c) => c.fresh)) {
  const [x, targets, options] = detectionCase(one);
  const { model } = await pw.iterativeTargetDetection(x, targets, options);
  const found = await pw.applyTargetDetection(model, second);
  within(`${one.name}: amounts, scores and Q`, gaps(found, one.fresh), 1e-9);
  check("... and the same calls", calls(found) === labelled(one.fresh.calls) && found.qLimit === model.qLimit && found.ids.join() === second.ids.join());
}
{
  const { model } = await pw.iterativeTargetDetection(first, images.targets, { clutterComponents: 2, targetNames: ["A", "B"] });
  const found = await pw.applyTargetDetection(model, second);
  const holds = (i, name) => images.second[name].includes(i);
  const clear = second.ids.flatMap((_, i) => (holds(i, "A") || holds(i, "B") || holds(i, "other") ? [i] : []));
  const named = (...calls) => second.ids.flatMap((_, i) => (calls.includes(found.pixelClass[i]) ? [i] : []));
  const beside = named("detected", "no-call").filter((i) => !clear.includes(i));
  check(`the second made-up image: the ${clear.length} pixels that hold something are detected or no-calls`, clear.every((i) => named("detected", "no-call").includes(i)), named("detected", "no-call"));
  check("... of the 122 others none is detected, and one is a no-call", second.rows - clear.length === 122 && beside.length === 1 && found.pixelClass[beside[0]] === "no-call", beside);
  const file = JSON.parse(JSON.stringify(model));
  check("a model read from JSON says the same", JSON.stringify(await pw.applyTargetDetection(file, second)) === JSON.stringify(found));

  await called("applyTargetDetection()", (d) => pw.applyTargetDetection(model, d), { data: second });
  const plain = (await pw.iterativeTargetDetection(images.first.X, images.targets, { clutterComponents: 2 })).model;
  check("a model of plain rows takes a dataset of as many variables", plain.axis === null && (await pw.applyTargetDetection(plain, second)).scores.X.join() === found.scores.X.join());

  const [firstBare, bare] = [first, second].map((d) => new pw.Dataset({ ...d, axisUnit: "" }));
  const unitless = (await pw.iterativeTargetDetection(firstBare, images.targets, { clutterComponents: 2 })).model;
  const axis = Array.from(second.axis);
  const taken = await Promise.all([pw.applyTargetDetection(unitless, bare), pw.applyTargetDetection(unitless, images.second.X, { axis }), pw.scoreTargetTiles(unitless, images.second.X, { axis, imageSize: [images.height, images.width] })])
    .then((all) => all.every((one) => one.scores.X.join() === found.scores.X.join()), (error) => error.message);
  check("a model of a dataset without a unit takes such a dataset, and rows with axis alone", unitless.axisUnits === "" && taken === true, taken);
  const oneSided = await Promise.all([pw.applyTargetDetection(unitless, second), pw.applyTargetDetection(unitless, images.second.X, { axis, axisUnits: "nm" }), pw.applyTargetDetection(model, bare)])
    .then((all) => all.every((one) => one.scores.X.join() === found.scores.X.join()), (error) => error.message);
  check("... and a unit that only the spectra or only the model has is no difference", oneSided === true, oneSided);

  console.log("\nWhat is refused\n");
  const moved = Float64Array.from(second.axis, (v) => v + 1);
  const shifted = new pw.Dataset({ ...second, axis: moved });
  const other = new pw.Dataset({ ...second, axisUnit: "nm" });
  const changed = (fields) => () => pw.applyTargetDetection({ ...file, ...fields }, second);
  for (const [what, run, code, says] of [
    ["a dataset on another axis", () => pw.applyTargetDetection(model, shifted), "AXIS_MISMATCH patworks:detection:SpectralAxisMismatch", "0 to 13 index"],
    ["... which says what to do", () => pw.applyTargetDetection(model, shifted), "AXIS_MISMATCH patworks:detection:SpectralAxisMismatch", "in its unit and order. These are at other positions, or in another order: interpolate them to it (pw.interpolateAxis()), or fit a model on theirs"],
    ["... also where the axis of the model has no unit, and is not asked for one", () => pw.applyTargetDetection(unitless, images.second.X, { axis: moved }), "AXIS_MISMATCH patworks:detection:SpectralAxisMismatch", "(0 to 13, without a unit), in its order. These are at other positions, or in another order: interpolate"],
    ["... or in another unit", () => pw.applyTargetDetection(model, other), "AXIS_MISMATCH patworks:detection:SpectralAxisMismatch", '(0 to 13 index), in its unit and order. The axis of these is in "nm": give both in one unit'],
    ["an axis for a model without one", () => pw.applyTargetDetection(plain, images.second.X, { axis: Array.from(second.axis), axisUnits: "index" }), "AXIS_MISMATCH patworks:detection:SpectralAxisMismatch", "leave axis and axisUnits out"],
    ["rows without an axis, where the model has one", () => pw.applyTargetDetection(model, images.second.X), "AXIS_MISMATCH patworks:detection:SpectralAxisMismatch", "(0 to 13 index), in its unit and order: give axis and axisUnits, or a dataset"],
    ["... or where that one has no unit", () => pw.applyTargetDetection(unitless, images.second.X), "AXIS_MISMATCH patworks:detection:SpectralAxisMismatch", "(0 to 13, without a unit), in its order: give axis, or a dataset"],
    ["axis alone where the model has a unit", () => pw.applyTargetDetection(model, images.second.X, { axis }), "INVALID_OPTION patworks:detection:SpectralAxis", "together"],
    ["no model", () => pw.applyTargetDetection(null, second), "INVALID_MODEL patworks:detection:InvalidModel", "iterativeTargetDetection()"],
    ["a model of another kind", changed({ kind: "NetAnalyteSignal" }), "INVALID_MODEL patworks:detection:InvalidModel", "NetAnalyteSignal"],
    ["a later version of the model", changed({ version: 2 }), "INVALID_MODEL patworks:detection:ModelVersion", "version 2"],
    ["a model without its version", changed({ version: undefined }), "INVALID_MODEL patworks:detection:ModelVersion", "undefined"],
    ["a target with a gap", changed({ targets: [file.targets[0].with(3, null), file.targets[1]] }), "INVALID_MODEL patworks:detection:InvalidModel", "finite"],
    ["no background", changed({ clutterBasis: [] }), "INVALID_MODEL patworks:detection:InvalidModel", "clutterBasis"],
    ["a weight of 0", changed({ whiteningFactors: file.whiteningFactors.map(() => 0) }), "INVALID_MODEL patworks:detection:InvalidModel", "above 0 per whitening"],
    ["one scale for two targets", changed({ scoreScale: [1] }), "INVALID_MODEL patworks:detection:InvalidModel", "per target"],
    ["thresholds that cross", changed({ highThreshold: 1 }), "INVALID_MODEL patworks:detection:InvalidModel", "high threshold"],
    ["one name for two targets", changed({ targetNames: ["A"] }), "INVALID_MODEL patworks:detection:InvalidModel", "name"],
    ["an axis of another length", changed({ axis: [1, 2] }), "INVALID_MODEL patworks:detection:InvalidModel", "position"],
    ["an option of the fit", () => pw.applyTargetDetection(model, second, { confidence: 0.99 }), "INVALID_OPTION", "confidence"],
  ]) {
    const said = await refusal(run);
    check(what, said.startsWith(code) && said.includes(says), said);
  }
}

console.log("\nHow many pixels a model for other images needs\n");
{
  let state = 77;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const noise = () => Array.from({ length: 12 }, random).reduce((a, b) => a + b, -6);
  const material = (centre, width) => Array.from({ length: 40 }, (_, j) => 0.3 + Math.exp(-(((j / 40 - centre) / width) ** 2)));
  const [one, two, target] = [material(0.3, 0.25), material(0.7, 0.2), material(0.5, 0.04)];
  const [own, other] = [0, 1].map(() => Array.from({ length: 3200 }, () => {
    const [level, a] = [0.9 + 0.2 * random(), random()];
    return one.map((v, j) => level * (a * v + (1 - a) * two[j]) + 0.003 * noise());
  }));
  const noCalls = async (pixels) => {
    const fitted = await pw.iterativeTargetDetection(own.slice(0, pixels), [target], { clutterComponents: 2 });
    return (await pw.applyTargetDetection(fitted, other)).pixelClass.filter((call) => call === "no-call").length;
  };
  const [few, many] = [await noCalls(400), await noCalls(3200)];
  check(`fitted on 10 pixels for each variable, ${few} of 3200 blank pixels of another image are no-calls; on 80, ${many}: a third or less`, few >= 3 * many && many > 0);
}

console.log(`\nscoreTargetTiles(): PATworks' own test (${upstream.patworksCommit.slice(0, 7)})\n`);
/** What strips found, but for the ids and the way it came about: as applyTargetDetection() gives it. */
const pixelsOnly = ({ decisionMode, ...rest }) => JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)));
{
  const { X, targets, imageSize, mask, tileHeight, tolerances } = upstream.tiles;
  const { model } = await pw.iterativeTargetDetection(X, targets, { imageSize });
  const [strips, all] = [await pw.scoreTargetTiles(model, X, { imageSize, mask, tileHeight }), await pw.applyTargetDetection(model, X, { imageSize, mask })];
  within("the strips of an image with a mask: Q of the whole image", apart(Array.from(strips.qResiduals), Array.from(all.qResiduals, (v) => (Number.isNaN(v) ? null : v))), tolerances.q);
  check("... and the same calls", strips.pixelClass.join() === all.pixelClass.join() && strips.pixelClass.filter((call) => call === "excluded").length === 20);
}

console.log("\n... and the whole of the second made-up image\n");
{
  const { model } = await pw.iterativeTargetDetection(first, images.targets, { clutterComponents: 2 });
  const imageSize = [images.height, images.width];
  const all = await pw.applyTargetDetection(model, second, { imageSize });
  for (const tileHeight of [1, 3, 10, 64]) {
    check(`strips of ${tileHeight}: every field to the last digit`, pixelsOnly(await pw.scoreTargetTiles(model, second, { imageSize, tileHeight })) === pixelsOnly(all));
  }
  const heights = [];
  await pw.scoreTargetTiles(model, second, { imageSize: [70, 2], sink: (rows) => heights.push(rows.length) });
  check("the strips are of 32 rows when nothing is said", heights.join() === "32,32,6", heights);
  const seen = [];
  let ended = 0;
  const before = []; // how many strips the sink was done with when each came
  const image = second.take(second.ids.map((_, i) => i));
  const nothing = await pw.scoreTargetTiles(model, image, { imageSize, tileHeight: 4, sink: async (rows, tile) => {
    seen.push([rows, tile]);
    before.push(ended);
    await new Promise((done) => setTimeout(done, 5));
    image.X.fill(1);
    ended++;
  } });
  check("with a sink it gives each strip away and returns nothing", JSON.stringify(nothing) === "{}" && seen.map(([rows]) => rows.join(" ")).join() === "0 1 2 3,4 5 6 7,8 9" && seen.map(([, tile]) => tile.imageSize.join("x")).join() === "4x14,4x14,2x14");
  check("... and each strip waits for what the sink does with the one before", ended === 3 && before.join() === "0,1,2", before);
  const numbers = seen.flatMap(([, tile]) => tile.pixelIndices);
  check("... every pixel once, by its number in the image, with its own values, though the image is changed during the first wait", numbers.toSorted((a, b) => a - b).every((v, i) => v === i) && seen.every(([rows, tile]) => tile.pixelIndices.every((pixel, k) => rows.includes(pixel % images.height) && tile.qResiduals[k] === all.qResiduals[pixel] && tile.pixelClass[k] === all.pixelClass[pixel] && tile.scores.X[2 * k + 1] === all.scores.X[2 * pixel + 1])));

  await called("scoreTargetTiles()", (d) => pw.scoreTargetTiles(model, d, { imageSize: [d.rows, 1], tileHeight: 7 }), { data: second });
  console.log("\nWhat is refused\n");
  const broken = second.take(second.ids.map((_, i) => i));
  broken.X[broken.X.length - 1] = NaN;
  let [calls, after] = [0, 0];
  for (const [what, run, code, says] of [
    ["no image size", () => pw.scoreTargetTiles(model, second), "SHAPE_MISMATCH patworks:detection:Cube", "[height, width]"],
    ["half a row", () => pw.scoreTargetTiles(model, second, { imageSize, tileHeight: 0.5 }), "INVALID_OPTION", "tileHeight"],
    ["a sink that is no function", () => pw.scoreTargetTiles(model, second, { imageSize, sink: [] }), "INVALID_OPTION patworks:detection:Sink", "function"],
    ["a mask of another length", () => pw.scoreTargetTiles(model, second, { imageSize, mask: [true] }), "SHAPE_MISMATCH patworks:detection:Mask", "140; it has 1"],
    ["what the sink refuses later", () => pw.scoreTargetTiles(model, second, { imageSize, tileHeight: 1, sink: async (rows) => { if (rows[0] === 1) throw new pw.PatworksError("FULL", "The disk is full."); if (rows[0] > 1) after++; } }), "FULL", "disk"],
    ["what the sink refuses", () => pw.scoreTargetTiles(model, second, { imageSize, sink: () => { throw new pw.PatworksError("FULL", "The disk is full."); } }), "FULL", "disk"],
    ["a gap in the last row, before the first strip is given away", () => pw.scoreTargetTiles(model, broken, { imageSize, tileHeight: 1, sink: () => calls++ }), "NON_FINITE", second.ids.at(-1)],
  ]) {
    const said = await refusal(run);
    check(what, said.startsWith(code) && said.includes(says), said);
  }
  check("... it was not, and no strip follows one that the sink refused", calls === 0 && after === 0, `${calls} ${after}`);
}

console.log(`\nstreamingRx(): PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
/** The rows of some lines of an image of `height` lines, column by column. */
const strip = (X, height, lines) => Array.from({ length: X.length / height }, (_, pixel) => lines.map((line) => X[line + height * pixel])).flat();
const range = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);
{
  const { chunks, spike, persistent } = upstream.streaming;
  {
    const { X, imageSize: [height, width], options, first, tolerance } = chunks;
    const start = await pw.streamingRx(options);
    const whole = start.score(X, { imageSize: [height, width] });
    const top = start.score(strip(X, height, range(0, first)), { imageSize: [first, width] });
    const bottom = top.detector.score(strip(X, height, range(first, height)), { imageSize: [height - first, width] });
    const parts = Array.from({ length: X.length }, (_, k) => {
      const [line, pixel] = [k % height, Math.floor(k / height)];
      return line < first ? top.distances[line + first * pixel] : bottom.distances[line - first + (height - first) * pixel];
    });
    within("3 lines and then 5 as all 8 at once", apart(parts, Array.from(whole.distances, (v) => (Number.isNaN(v) ? null : v))), tolerance);
    check("... as many lines seen; the 2 it learns from are NaN, the others are not", whole.detector.linesSeen === 8 && bottom.detector.linesSeen === 8 && whole.distances.every((v, k) => Number.isNaN(v) === (k % height < 2)));
    check("... and the detector they began with has seen none", start.linesSeen === 0 && start.mean === null);
  }
  {
    const { X, imageSize, options, line, pixel } = spike;
    const { distances } = (await pw.streamingRx(options)).score(X, { imageSize });
    const last = range(0, imageSize[1]).map((k) => distances[line + imageSize[0] * k]);
    check("one odd pixel lies farther than the others of its line", last.every((v, k) => k === pixel || v < last[pixel]), last.join());
  }
  {
    const { X, imageSize, options, first, pixel, relativeTolerance, mean, meanTolerance } = persistent;
    const { distances, detector } = (await pw.streamingRx(options)).score(X, { imageSize });
    const of = (line) => distances[line + imageSize[0] * pixel];
    within("what stays in view for 7 lines is as odd in the last as in the first", Math.abs(of(imageSize[0] - 1) / of(first) - 1), relativeTolerance);
    within("... and the mean is that of the others", apart(Array.from(detector.mean), mean), meanTolerance);
  }
}

console.log("\n... and every line weighed at once, with NumPy's own random numbers\n");
const { scan } = reference;
/** The lines as an image: down its columns. */
const scanned = (bands = scan.lines[0][0].length) => scan.lines[0].flatMap((_, pixel) => scan.lines.map((line) => line[pixel].slice(0, bands)));
const across = (map) => map[0].flatMap((_, pixel) => map.map((line) => line[pixel]));
const imageSize = [scan.lines.length, scan.lines[0].length];
for (const { name, bands, options, projection, distances, mean, covariance, learnedLines } of reference.streaming) {
  const names = { projections: "numProjections", warmup: "warmupLines", momentum: "momentum", ridge: "regularization", seed: "seed", limit: "updateLimit" };
  const start = await pw.streamingRx(Object.fromEntries(Object.entries(options).map(([key, value]) => [names[key], value])));
  const found = start.score(scanned(bands), { imageSize });
  const expected = across(distances);
  within(`${name}: the distances`, apart(Array.from(found.distances), expected) / Math.max(...expected), 1e-9);
  const { detector } = found;
  within("... the projection, the mean and the covariance", Math.max(apart(flatOf(detector.projection), projection.flat()), apart(Array.from(detector.mean), mean), apart(flatOf(detector.covariance), covariance.flat())), 1e-12);
  check(`... ${learnedLines} of the ${imageSize[0]} lines learned from, all counted`, detector.linesSeen === imageSize[0] && detector.projection.rows === bands && detector.projection.cols === mean.length);
}
{
  const start = await pw.streamingRx({ warmupLines: 5 });
  const lines = datasetOf("line", scanned());
  const { distances, ids, detector } = start.score(lines, { imageSize });
  const at = ([line, pixel]) => distances[line + imageSize[0] * pixel];
  const planted = scan.planted.map(at);
  const others = Array.from(distances).filter((v, k) => !Number.isNaN(v) && !scan.planted.some(([line, pixel]) => k === line + imageSize[0] * pixel));
  check("the pixels that hold something lie farther than all others", Math.min(...planted) > Math.max(...others), `${planted} / ${Math.max(...others)}`);
  check("a dataset's ids stand with the distances", ids.join() === lines.ids.join());
  // One line at a time, each a list of its pixels, as it comes from the camera.
  let now = start;
  const live = scan.lines.map((line) => {
    const step = now.score(line);
    now = step.detector;
    return Array.from(step.distances);
  });
  check("line by line as all at once, to the last digit", JSON.stringify(across(live)) === JSON.stringify(Array.from(distances)) && JSON.stringify(now.covariance) === JSON.stringify(detector.covariance));
  // As README.md and the Library say it.
  const together = scan.lines[0].flatMap((_, pixel) => scan.lines.map((line) => line[pixel]));
  check("... given as the texts say: pixel 0 of every line first, then pixel 1", start.score(together, { imageSize: [scan.lines.length, scan.lines[0].length] }).distances.join() === distances.join());
  const other = await pw.streamingRx({ warmupLines: 5, seed: 381 });
  check("another seed draws another projection, the same seed the same", other.score(lines, { imageSize }).distances.join() !== distances.join() && (await pw.streamingRx({ WarmupLines: 5, Seed: 380, NumProjections: 8, Momentum: 0.1, Regularization: 1e-6, UpdateLimit: "Inf" })).score(lines, { imageSize }).distances.join() === distances.join());
  check("the options are the detector's", JSON.stringify(start.options) === '{"numProjections":8,"momentum":0.1,"warmupLines":5,"regularization":0.000001,"seed":380,"updateLimit":null}' && start.options.updateLimit === Infinity, JSON.stringify(start.options));

  // The unit of the axis from one line to the next: another spelling, spaces or none are no difference, and the first one stated stays.
  const inUnit = (axisUnit) => new pw.Dataset({ ...lines, axisUnit });
  const kept = [];
  const stopped = await refusal(() => ["", " cm^-1 ", "cm-1", "", "1/cm"].reduce((last, unit) => {
    const { detector: next } = last.score(inUnit(unit));
    kept.push(next.axisUnit);
    return next;
  }, start));
  check("lines with their unit spelled otherwise, or without one, go on", kept.join() === ",cm^-1,cm^-1,cm^-1,cm^-1", `${kept.join()} ${stopped}`);

  console.log("\nWhat is refused\n");
  const shifted = new pw.Dataset({ ...lines, axis: Float64Array.from(lines.axis, (v) => v + 1) });
  const gap = lines.take(range(0, 12));
  gap.X[30] = NaN;
  const huge = [[2 ** 40, 2 ** 40], [-(2 ** 40), -(2 ** 40)], [0, 0]]; // two bands that say the same
  for (const [what, run, code, says] of [
    ["a momentum above 1", () => pw.streamingRx({ momentum: 1.5 }), "INVALID_OPTION", "at most 1"],
    ["no warm-up", () => pw.streamingRx({ warmupLines: 0 }), "INVALID_OPTION", "warmupLines"],
    ["a regularization of 0", () => pw.streamingRx({ regularization: 0 }), "INVALID_OPTION", "regularization"],
    ["a limit of 0", () => pw.streamingRx({ updateLimit: 0 }), "INVALID_OPTION", "updateLimit"],
    ["a seed below 0", () => pw.streamingRx({ seed: -1 }), "INVALID_OPTION", "seed"],
    ["a seed of more than 32 bits", () => pw.streamingRx({ seed: 2 ** 32 }), "INVALID_OPTION", "2^32"],
    ["a line of one pixel", () => start.score([[1, 2, 3]]), "SHAPE_MISMATCH patworks:detection:Line", "two pixels"],
    ["lines that are not full", () => start.score(lines, { imageSize: [16, 11] }), "SHAPE_MISMATCH patworks:detection:Cube", "must be [lines, pixels], whose product is the number of spectra, 192"],
    ["another number of variables later", () => detector.score(scan.lines[0].map((row) => row.slice(1))), "SHAPE_MISMATCH patworks:detection:Bands", "24 variables, these have 23"],
    ["another axis later", () => detector.score(shifted), "AXIS_MISMATCH", "at other positions of the axis than those before: another camera or range needs a new streamingRx()"],
    ["the same axis in another unit later", () => detector.score(inUnit("nm")), "AXIS_MISMATCH", 'have their axis in "nm", those before in "index": give all in one unit.'],
    ["a pixel with a gap, by its id", () => detector.score(gap), "NON_FINITE", "line1"],
    ["a regularization that is lost beside the variances", async () => (await pw.streamingRx({ warmupLines: 1 })).score(huge).detector.score(huge), "SINGULAR MATLAB:posdef", "larger one"],
    ["an option score() does not have", () => start.score(lines, { sink: 1 }), "INVALID_OPTION", "sink"],
  ]) {
    const said = await refusal(run);
    check(what, said.startsWith(code) && said.includes(says), said);
  }
}

console.log("\nWhat no result tells, and the texts must\n");
{
  const text = (path) => readFileSync(new URL(path, root), "utf8").replace(/\s+(\* )?/g, " ");
  const entries = readFileSync(new URL("docs/library/imaging.md", root), "utf8").split(/^## /m);
  const entry = (name) => entries.find((part) => part.startsWith(`${name}\n`));
  const [readme, api] = [text("README.md"), text("web/patworks.js")];
  for (const [what, ...places] of [
    ["when the fractions do not settle: more steps, and the residuals tell whether a material is too many", [entry("unmixSuccessiveProjection"), /5000 when converged is false.*only if neither the largest nor the median residual then clearly rises, with empty and edge pixels masked/], [readme, /the residuals tell how many there are, and `converged` whether to allow more steps/]],
    ["... once empty and edge pixels are masked, by the largest and the median", [entry("unmixSuccessiveProjection"), /empty or edge pixel keeps a high residual with any number of materials: mask both.*lowers the largest or the median clearly, one too many neither/], [entry("unmixSuccessiveProjection"), /\| mask \|.*false for the edge, empty and saturated pixels/], [readme, /Mask empty and edge pixels first.*the largest was 4\.24 with three, four and five materials.*\(0\.204, 0\.008 and 0\.008\)/]],
    ["a call of an earlier pass stays", [entry("iterativeTargetDetection"), /earlier pass called possible or no-call stays so/], [entry("applyTargetDetection"), /the fit keeps what an earlier pass called/], [readme, /earlier pass called possible or no-call stays so/], [api, /What a pass called possible or no-call stays so/]],
    ["how long a fit takes, and what to do then", [entry("iterativeTargetDetection"), /128 x 128 pixels of 200 variables/], [entry("iterativeTargetDetection"), /fit on a part with all of its background, 40 pixels or more for each variable/], [readme, /128 x 128 pixels of 200 variables/]],
    ["... and that a part of 40 pixels for each variable pays for much larger images", [readme, /At 128 x 128 that part is half of the image and saves less than half of the time.*pays for images much larger, or with fewer variables/]],
    ["how units are compared", ...["applyTargetDetection", "scoreTargetTiles"].map((name) => [entry(name), /"cm-1", "cm\^-1" and "1\/cm" are one/]), [readme, /units are compared where both sides have one, and "cm-1", "cm\^-1" and "1\/cm" are one unit/]],
    ["which spectra a model takes", [entry("applyTargetDetection"), /A model with an axis takes only spectra on the same one.*plain rows only counts/]],
    ["several lines at once: pixel 0 of every line first, and not lines.flat()", ...[entry("StreamingRX"), readme, api].map((where) => [where, /pixel 0 of every line.*lines\.flat\(\)/s])],
    ["a page draws between the strips when the sink returns a promise", [entry("scoreTargetTiles"), /returns a promise, the next strip waits/], [readme, /a strip waits for the promise/], [api, /The next strip waits for a promise that sink returns/]],
  ]) check(what, places.every(([where, says]) => says.test(where)), places.flatMap(([where, says]) => (says.test(where) ? [] : [String(says)])).join(", "));
}

finish("Detection checks passed.");
