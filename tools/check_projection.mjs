#!/usr/bin/env node
// Rotated loadings and models (pw.orthomax(), pw.rotatedPca()) through the
// public API: rotation.rs in the engine's third module, web/projection.js.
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
const { check, within, refusal, finish, step, called } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}projection_patworks.json`);
const reference = json(`${fixtures}projection_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const [cal, test] = [beer.role("calibration"), beer.role("test")];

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

const list = (a) => Array.from(a);
/** The largest difference, relative to the largest expected value. */
const share = (a, b) => apart(list(a), list(b)) / Math.max(...list(b).map(Math.abs));
/** Rows as a dataset, with a response and classes where given. */
const datasetOf = (rows, { y, classes = null } = {}) => new pw.Dataset({ name: "rows", axis: Float64Array.from(rows[0], (_, j) => 100 + j), axisName: "variable", axisUnit: "", X: Float64Array.from(rows.flat()), y: Float64Array.from(y ?? rows.map(() => NaN)), classes, ids: rows.map((_, i) => `s${i}`), roles: rows.map(() => "calibration"), sourceRows: rows.map((_, i) => i) });
const probeOf = ({ rows, plus }) => datasetOf(spectra.slice(0, rows).map((row) => row.map((v) => v + plus)));
const spectra = upstream.spectra.X;
const angle = upstream.turned.rotation;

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

// ---------------------------------------------------------------- rotated PCA

console.log("\nrotatedPca: PATworks' own tests\n");
{
  const { components: k, probe: how, limits, covarianceAbove } = upstream.turned.pca;
  const data = datasetOf(spectra);
  const probe = probeOf(how);
  const pca = await pw.pca({ numComponents: k }).fit(data);
  const turned = await pw.rotatedPca.fromPca(pca, angle);
  const back = async (model) => (await model.inverseTransform((await model.transform(probe)).scores)).X;
  const [before, after] = [await pca.diagnostics(probe), await turned.diagnostics(probe)];
  within("the reconstruction is that of the PCA", apart(await back(turned), await back(pca)), limits.reconstruction);
  within("T² is that of the PCA, with the whole covariance of correlated scores", apart(after.hotellingT2, before.hotellingT2), limits.hotellingT2);
  check("... which are correlated here", Math.abs(turned.scoreCovariance[1]) > covarianceAbove);
  const [split, own] = [await turned.modelContributions(data), await pca.modelContributions(data)];
  within("T² of each variable is that of the PCA", Math.max(...split.t2Contributions.map((row, i) => apart(row, own.t2Contributions[i]))), limits.t2Contributions);
  within("Q is that of the PCA", apart(split.qResiduals, own.qResiduals), limits.qResiduals);
  const { rotated, rotation } = await pw.orthomax(pca);
  within("orthomax() of a fitted PCA: loadings = those of the PCA x rotation", apart(rotated.loadings, times(pca.loadings, rotation, k)), limits.loadings);
  check("... with the mean and the samples of the PCA", apart(rotated.mean, pca.mean) === 0 && rotated.numSamples === pca.numSamples && rotated.constructor === turned.constructor);
  check("names", (await turned.transform(probe)).names.join() === "rotatedpc0,rotatedpc1");
}

console.log("\nrotatedPca: NumPy on beer\n");
{
  const { components: k, covariance, ratio, t2, q } = reference.rotatedPca;
  const model = await pw.rotatedPca({ numComponents: k, tolerance: 1e-15 }).fit(cal);
  const found = await model.diagnostics(test);
  const sorted = (a) => list(a).map(Math.abs).sort((x, y) => x - y);
  within("T² of the test samples, by the inverse of numpy.cov of the scores", share(found.hotellingT2, t2), 1e-8);
  within("Q of the test samples", share(found.qResiduals, q), 1e-8);
  within("the covariance of the scores (its values by size)", share(sorted(model.scoreCovariance), sorted(covariance.flat())), 1e-8);
  within("the shares of the variance (by size)", share(sorted(model.explainedVarianceRatio), sorted(ratio)), 1e-8);
  const pca = await pw.pca({ numComponents: k }).fit(cal);
  const other = (await pw.orthomax(pca, { tolerance: 1e-15 })).rotated;
  within("fit() is orthomax() of a fitted pca()", Math.max(share(model.loadings, other.loadings), share(model.scores, other.scores), share(model.explainedVarianceRatio, other.explainedVarianceRatio)), 1e-10);
  within("the shares add up to those of the PCA", Math.abs(model.explainedVarianceRatio.reduce((a, b) => a + b) - pca.explainedVarianceRatio.reduce((a, b) => a + b)), 1e-12);
  const split = await model.modelContributions(test);
  const sums = (rows) => rows.map((row) => row.reduce((a, b) => a + b));
  within("the contributions add up to Q and T²", Math.max(share(sums(split.qContributions), found.qResiduals), share(sums(split.t2Contributions), found.hotellingT2)), 1e-10);
}

await step("RotatedPCA", pw.rotatedPca, { data: cal, settings: [{ numComponents: 2 }, { numComponents: 4, method: "quartimax", normalize: true }, { numComponents: 3, gamma: 0.5 }], steps: () => [pw.snv()], before: pw.mlr() });
await called("rotatedPca().fit()", (d) => pw.rotatedPca({ numComponents: 3 }).fit(d), { data: cal, keeps: true });

console.log("\nrotatedPca: a rotation changes no prediction, and what is refused\n");
{
  const one = await pw.pipeline(pw.snv(), pw.rotatedPca({ numComponents: 3 }), pw.mlr()).fit(cal);
  const other = await pw.pipeline(pw.snv(), pw.pcr({ components: 3 })).fit(cal);
  within("mlr() on the turned scores predicts what pcr() does", share((await one.predict(test)).values, (await other.predict(test)).values), 1e-9);
  const [said] = one.stepDetails;
  check("stepDetails has the loadings, the rotation and how the search went", said.op === "RotatedPCA" && said.loadings.length === 3 * cal.cols && said.rotation.length === 9 && said.information.converged === true, JSON.stringify(Object.keys(said)));
  const short = await pw.pipeline(pw.rotatedPca({ numComponents: 3, maxIterations: 1, tolerance: 1e-15 }), pw.mlr()).fit(cal);
  check("a rotation stopped too soon is warned of", short.warnings.some((w) => w.includes("maxIterations")), short.warnings.join(" / "));
  const pca = await pw.pca({ numComponents: 2 }).fit(cal);
  for (const [what, run, start] of [
    ["a template", () => pw.orthomax(pw.pca()), "NOT_FITTED patworks:estimator:NotFitted"],
    ["a whitened PCA", async () => pw.orthomax(await pw.pca({ numComponents: 2, whiten: true }).fit(cal)), "UNSUPPORTED_MODEL patworks:decomposition:RotationWhitening"],
    ["fitted steps", async () => pw.orthomax(await pw.fitSteps([pw.pca({ numComponents: 2 })], cal)), "UNSUPPORTED_MODEL patworks:decomposition:RotationModel"],
    ["no model at all", () => pw.rotatedPca.fromPca({ loadings: [] }, angle), "UNSUPPORTED_MODEL patworks:decomposition:RotationModel"],
    ["a matrix that is no rotation", () => pw.rotatedPca.fromPca(pca, [[1, 0], [0, 2]]), "INVALID_OPTION patworks:decomposition:RotationMatrix"],
    ["a rotation of another size", () => pw.rotatedPca.fromPca(pca, [[1]]), "INVALID_OPTION patworks:decomposition:RotationMatrix"],
    ["a rotation with a gap", () => pw.rotatedPca.fromPca(pca, [1, NaN, 0, 1]), "INVALID_OPTION patworks:decomposition:RotationMatrix"],
    ["scores of another width", async () => (await pw.orthomax(pca)).rotated.inverseTransform([[1, 2, 3]]), "SHAPE_MISMATCH patworks:decomposition:ScoreSize"],
    ["more components than samples", () => pw.rotatedPca({ numComponents: 41 }).fit(cal), "COMPONENTS_UNAVAILABLE patworks:decomposition:TooManyComponents"],
    ["samples that determine fewer", () => pw.rotatedPca({ numComponents: 3 }).fit(cal.take([0, 1, 2])), "COMPONENTS_UNAVAILABLE patworks:decomposition:LatentRank"],
    ["other wavelengths", async () => (await pw.orthomax(pca)).rotated.transform(cal.window(1200, 1400)), "AXIS_MISMATCH"],
  ]) {
    const said = await refusal(run);
    check(`${what} is refused: ${start}`, said.startsWith(start), said);
  }
  const { rotated } = await pw.orthomax(pca);
  rotated.dispose();
  check("dispose() ends it, and the PCA goes on", (await refusal(() => rotated.transform(cal))).startsWith("STALE_HANDLE") && (await pca.transform(cal)).scores.length === 80);
}


finish("Rotations of loadings and of a PCA: all checks passed.");
