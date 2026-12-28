#!/usr/bin/env node
// Rotated loadings and models (pw.orthomax(), pw.rotatedPca(),
// pw.rotatedPredictor()), sparse PCA (pw.sparsePca()) and kernel PCA
// (pw.kernelPca()) through the public API: rotation.rs, sparse_pca.rs and
// kernel_pca.rs in the engine's third module, web/projection.js.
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
/** The limits, and DModX of new and of the calibration rows, against `expected` (limits() of tools/make_projection_reference.py). */
async function sameLimits(name, model, fresh, expected) {
  let far = 0;
  for (const { confidence, ...limits } of expected.at) {
    const [of, own] = [await model.diagnostics(fresh, { confidence }), await model.diagnostics(undefined, { confidence })];
    for (const [key, value] of Object.entries(limits)) far = Math.max(far, Math.abs(of.limits[key] / value - 1));
    far = Math.max(far, share(of.dmodx, expected.dmodx), share(own.dmodx, expected.ownDmodx));
    const right = of.rows.every((row, i) => row.t2 === of.hotellingT2[i] && row.q === of.qResiduals[i] && row.t2Ratio === row.t2 / of.limits.t2 && row.beyond === (row.t2Ratio > 1 || row.qRatio > 1)) && own.rows.every((row) => row.t2Ratio === row.t2 / own.limits.t2Calibration) && own.cohort === "calibration" && of.components === model.numComponents;
    if (!right) far = Infinity;
  }
  within(`${name}: the limits of T², Q and DModX at 0.95 and 0.99, and DModX (SciPy)`, far, 1e-8);
}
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
  const turned = async (given, methods, more) => Promise.all(methods.map(async (method) => (await pw.orthomax(given, { method, tolerance: 1e-14, maxIterations: 1e4, ...more })).rotated));
  const ofPca = await pw.pca({ numComponents: 3 }).fit(cal);
  const loadingsOf = (models) => models.map((model) => model.loadings);
  const alike = loadingsOf(await turned(ofPca, ["varimax", "quartimax", "equamax", "parsimax"]));
  within("of a PCA's loadings the four methods give the same", Math.max(...alike.map((l) => apart(l, alike[0]))), 1e-7);
  const other = loadingsOf(await turned(ofPca, ["varimax", "quartimax"], { normalize: true }));
  check("... but not with normalize", apart(other[0], other[1]) > 0.01, String(apart(other[0], other[1])));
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
  await sameLimits("rotated PCA of beer", model, test, reference.rotatedPca.limits);
  // A rotation leaves the plane as it is, and with it every limit and distance.
  const plain = await base.diagnostics(test);
  const judged = ({ rows, limits }) => [...rows.flatMap((row) => [row.t2, row.q, row.dmodx]), ...Object.values(limits)];
  const farthest = (a, b) => Math.max(...judged(a).map((v, i) => Math.abs(v / judged(b)[i] - 1)));
  within("... T², Q, DModX and their limits of the PCA before it", farthest(found, plain), 1e-9);
  within("... of its own calibration samples too", farthest(await model.diagnostics(), await base.diagnostics()), 1e-9);
  within("... and with other samples for the limits of Q and DModX", farthest(await model.diagnostics(test, { calibration: test }), await base.diagnostics(test, { calibration: test })), 1e-9);
  const steps = await pw.fitSteps([pw.snv(), pw.rotatedPca({ numComponents: k })], cal);
  const before = await pw.fitSteps([pw.snv()], cal);
  const alone = await pw.rotatedPca({ numComponents: k }).fit(before.transformed);
  const fresh = await before.transform(test);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check("steps that end in it: its diagnostics() and modelContributions() of the preprocessed spectra", same(await steps.diagnostics(test), await alone.diagnostics(fresh)) && same(await steps.modelContributions(test), await alone.modelContributions(fresh)));
  for (const [what, one] of [["rotatedPca()", model], ["steps that end in it", steps]]) {
    const said = await refusal(() => one.latentDiagnostics());
    check(`latentDiagnostics() of ${what} is refused, as in PATworks`, said.startsWith("UNSUPPORTED_MODEL patworks:diagnostics:LatentPrefixUnsupported"), said);
  }
  steps.dispose();
  check("... and dispose() of the steps ends that", (await refusal(() => steps.diagnostics(test))).startsWith("STALE_HANDLE"));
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
  // Constant wavelengths, among the first and elsewhere: the loadings are those of the PCA of the others, with rows of 0.
  const flatAt = (at) => at < 0.3 * cal.cols || at === 500;
  const others = Array.from(cal.axis.keys()).filter((at) => !flatAt(at));
  const partial = await pw.pca({ numComponents: 3 }).fit(new pw.Dataset({ ...cal, axis: others.map((at) => cal.axis[at]), X: cal.X.filter((_, at) => !flatAt(at % cal.cols)) }));
  const padded = new Float64Array(3 * cal.cols);
  others.forEach((at, row) => padded.set(partial.loadings.subarray(3 * row, 3 * row + 3), 3 * at));
  const tight = { normalize: true, tolerance: 1e-14, maxIterations: 1e4 };
  const truth = (await pw.orthomax({ X: padded, rows: cal.cols }, tight)).rotated;
  const off = { fit: 0, turned: 0, again: 0, pls: 0 };
  let ofPls = null;
  for (const value of [0, 0.1, 0.3, 123.456]) {
    const data = new pw.Dataset({ ...cal, X: cal.X.map((v, at) => (flatAt(at % cal.cols) ? value : v)) });
    const base = await pw.pca({ numComponents: 3 }).fit(data);
    const plain = (await pw.orthomax(base)).rotated;
    const worse = (key, { loadings }, expected = truth) => (off[key] = Math.max(off[key], share(loadings, expected)));
    worse("fit", await pw.rotatedPca({ numComponents: 3, ...tight }).fit(data));
    worse("turned", (await pw.orthomax(base, tight)).rotated);
    // (from other coordinates the same three components, perhaps in another order)
    const inOrder = (loadings) => [0, 1, 2].map((a) => list(loadings).filter((_, at) => at % 3 === a)).sort((a, b) => Math.max(...b) - Math.max(...a)).flat();
    off.again = Math.max(off.again, share(inOrder((await pw.orthomax(plain, tight)).rotated.loadings), inOrder(truth)));
    const { rotated: predictor } = await pw.orthomax(await pw.pipeline(pw.pls({ components: 3 })).fit(data), tight);
    ofPls ??= predictor.loadings;
    worse("pls", predictor, ofPls);
  }
  // (The search ends when the criterion, flat at its top, changes by 1e-14: an angle of 1e-7. Turned by rounding they are 0.1 to 1 off.)
  within("with normalize, constant wavelengths do not turn the components: rotatedPca()", off.fit, 1e-5);
  within("... orthomax() of a fitted pca()", off.turned, 1e-5);
  within("... of a rotated PCA", off.again, 1e-5);
  within("... of a fitted pls() pipeline", off.pls, 1e-5);
  const { rotated } = await pw.orthomax(pca);
  // What a refusal must say to be of use.
  const line = datasetOf(spectra.map((_, i) => [i, 2 * i, 3 * i, -i]));
  const flat = datasetOf(Array(6).fill([1, 2, 3, 4]));
  for (const [what, run, start, words] of [
    ["a template of orthomax()", () => pw.orthomax(pw.pca()), "NOT_FITTED", ["await pw.pca({", ".fit(dataset)"]],
    ["the template of rotatedPca()", () => pw.orthomax(pw.rotatedPca()), "NOT_FITTED", ["await pw.pca({"]],
    ["the template of sparsePca()", () => pw.orthomax(pw.sparsePca()), "UNSUPPORTED_MODEL", ["zeros", "take pca()"]],
    ["the template of kernelPca()", () => pw.orthomax(pw.kernelPca()), "UNSUPPORTED_MODEL", ["no loadings", "take pca()"]],
    ["orthomax() of a promise", () => pw.orthomax(pw.pca({ numComponents: 2 }).fit(cal)), "INVALID_OPTION", ["promise", "await"]],
    ["fromPca() of a promise", () => pw.rotatedPca.fromPca(pw.pca({ numComponents: 2 }).fit(cal), angle), "INVALID_OPTION", ["promise", "await"]],
    ["rotatedPredictor() of a promise", () => pw.rotatedPredictor(pw.pipeline(pw.pls({ components: 2 })).fit(cal), angle), "INVALID_OPTION", ["promise", "await"]],
    ["orthomax() of a dataset", () => pw.orthomax(cal), "UNSUPPORTED_MODEL", ["dataset", "pw.rotatedPca("]],
    ["rows of 1 and 3 numbers as a rotation", () => pw.rotatedPca.fromPca(pca, [[1], [0, 0, 1]]), "INVALID_OPTION patworks:decomposition:RotationMatrix", ["2 by 2", "1, 3 numbers"]],
    ["spectra on one line", () => pw.rotatedPca({ numComponents: 3 }).fit(line), "COMPONENTS_UNAVAILABLE patworks:decomposition:LatentRank", ["1 direction only", "take 1 component"]],
    ["equal spectra", () => pw.rotatedPca({ numComponents: 2 }).fit(flat), "COMPONENTS_UNAVAILABLE patworks:decomposition:LatentRank", ["do not differ"]],
    ["three samples for three components", () => pw.rotatedPca({ numComponents: 3 }).fit(cal.take([0, 1, 2])), "COMPONENTS_UNAVAILABLE patworks:decomposition:LatentRank", ["2 components at most, not 3"]],
    ["what transform() gave, as scores", async () => rotated.inverseTransform(await rotated.transform(test)), "INVALID_OPTION", [".scores"]],
    ["an option of rotatedPca().fit()", () => pw.rotatedPca().fit(cal, { numComponents: 3 }), "INVALID_OPTION", ['"numComponents"', "rotatedPca().fit()"]],
    ["an option of transform()", () => rotated.transform(cal, { missingX: "em" }), "INVALID_OPTION", ['"missingX"', "transform()"]],
    ["an option of diagnostics()", () => rotated.diagnostics(cal, { limits: true }), "INVALID_OPTION", ['"limits"', "diagnostics()"]],
    ["an option of modelContributions()", () => rotated.modelContributions(cal, { convention: "native" }), "INVALID_OPTION", ['"convention"', "modelContributions()"]],
  ]) {
    const said = await refusal(run);
    check(`${what}: refused, and told what to do`, said.startsWith(start) && words.every((word) => said.includes(word)), said);
  }
  const gap = new pw.Dataset({ ...cal, X: cal.X.map((v, at) => (at === 5 ? NaN : v)) });
  const filled = await pw.pca({ numComponents: 2, missingX: "em" }).fit(gap);
  const ofFilled = (await pw.orthomax(filled)).rotated;
  const refusedGap = await refusal(() => ofFilled.transform(gap));
  check("a PCA fitted on spectra with a gap can be turned; the turned one takes complete spectra only", refusedGap.startsWith("NON_FINITE") && (await filled.transform(gap)).scores.every(Number.isFinite) && (await ofFilled.transform(test)).scores.length === 2 * test.rows, refusedGap);
  rotated.dispose();
  check("dispose() ends it, and the PCA goes on", (await refusal(() => rotated.transform(cal))).startsWith("STALE_HANDLE") && (await pca.transform(cal)).scores.length === 80);
}

// ---------------------------------------------------------------- rotated predictor

console.log("\nrotatedPredictor: PATworks' own tests\n");
{
  const { components, response, probe: how, limits, names } = upstream.turned.predictor;
  const y = spectra.map((row) => row.reduce((sum, v, j) => sum + v * response[j], 0));
  const middle = spectra.map((row) => row[0]).sort((a, b) => a - b)[22];
  const data = datasetOf(spectra, { y, classes: spectra.map((row) => (row[0] > middle ? "violet" : "amber")) });
  const probe = probeOf(how);
  const same = (a, b) => a.length === b.length && a.length > 0 && a.every((v, i) => Object.is(v, b[i]));
  const flat = (angles) => Float64Array.from(angles.flat());
  for (const [name, model] of [["pls", pw.pls({ components })], ["pcr", pw.pcr({ components })], ["plsda", pw.plsda({ components })]]) {
    const base = await pw.pipeline(model).fit(data);
    const { rotated, rotation } = await pw.orthomax(base);
    const [own, theirs] = [await rotated.predict(probe), await base.predict(probe)];
    check(`${name}: the predictions are those of the model, to the last bit`, name === "plsda" ? same(own.labels, theirs.labels) && same(own.probabilities, theirs.probabilities) : same(own.values, theirs.values) && same(rotated.coef, base.coef) && rotated.intercept === base.intercept);
    if (name === "plsda") check("plsda: the classes, too", same(rotated.classes, base.classes) && rotated.baseKind === "plsda");
    else {
      const { rows } = await base.diagnostics(probe);
      const { hotellingT2, qResiduals } = await rotated.diagnostics(probe);
      within(`${name}: T² is that of the model`, apart(hotellingT2, rows.map((row) => row.t2)), limits.hotellingT2);
      within(`${name}: Q is that of the model`, apart(qResiduals, rows.map((row) => row.q)), 1e-12);
    }
    const scores = name === "plsda" ? theirs.scores : null;
    if (scores) within("plsda: the scores are the model's x rotation", apart((await rotated.transform(probe)).scores, times(scores, rotation, components)), limits.scores);
    if (name === "pcr") {
      const [turnedBack, before] = [(await rotated.inverseTransform((await rotated.transform(probe)).scores)).X, (await (await pw.pca({ numComponents: components }).fit(data)).diagnostics(probe)).reconstruction];
      within("pcr: the reconstruction is that of the components before", apart(turnedBack, before), limits.reconstruction);
    }
  }
  const base = await pw.pipeline(pw.standardScale(), pw.pls({ components })).fit(data);
  const { rotated, rotation } = await pw.orthomax(base);
  check("after standardScale(): the same predictions", same((await rotated.predict(data)).values, (await base.predict(data)).values));
  {
    // A plsda() that fills gaps gives the scores of rows with gaps itself: the turned ones are those x rotation.
    const holed = new pw.Dataset({ ...data, X: data.X.map((v, at) => (at === 3 ? NaN : v)) });
    const torn = new pw.Dataset({ ...probe, X: probe.X.map((v, at) => (at === 1 || at === probe.cols + 2 ? NaN : v)) });
    const filling = await pw.pipeline(pw.plsda({ components, missingX: "em" })).fit(holed);
    const { rotated: turned, rotation: by } = await pw.orthomax(filling);
    const { scores, warnings: said } = await turned.transform(torn);
    const before = await filling.predict(torn);
    within("rows with gaps, of a plsda() that fills them: the scores are the model's x rotation", apart(scores, times(before.scores, by, components)), limits.scores);
    // (One variable cannot tell the scores of two components.)
    const bare = new pw.Dataset({ ...probe, X: probe.X.map((v, at) => (at > 0 && at < probe.cols ? NaN : v)) });
    const doubts = [(await turned.transform(bare)).warnings, (await turned.diagnostics(bare)).warnings, (await filling.predict(bare)).warnings];
    check("... a row whose scores are in doubt is named, as by the model; without doubt there is no warning", said === undefined && doubts[2]?.length === 1 && doubts.every((list) => list?.includes(doubts[2][0])), JSON.stringify(doubts));
    const infinite = new pw.Dataset({ ...torn, X: torn.X.map((v, at) => (at === 0 ? Infinity : v)) });
    const refusals = [await refusal(() => turned.transform(infinite)), await refusal(() => turned.modelContributions(torn)), await refusal(async () => (await pw.orthomax(await pw.pipeline(pw.plsda({ components })).fit(data))).rotated.transform(torn))];
    check("... infinite values, contributions of rows with gaps, and gaps that the model cannot fill are refused", refusals.every((text) => text.startsWith("NON_FINITE")), refusals.join(" | "));
    filling.dispose();
    const gone = await refusal(() => turned.transform(torn));
    check("... and so they are once the model before is disposed", gone.startsWith("STALE_HANDLE"), gone);
  }
  {
    // Behind a step the gaps are the step's to fill, or refused, whatever missingX the model has: the steps are applied to every row.
    const torn = new pw.Dataset({ ...probe, X: probe.X.map((v, at) => (at === 1 ? NaN : v)) });
    const imputer = pw.pcaImputerStep({ numComponents: 2 });
    for (const [what, steps] of [["pcaImputerStep() + snv()", [imputer, pw.snv()]], ["pcaImputerStep()", [imputer]]]) {
      const [em, plain] = await Promise.all([{ missingX: "em" }, {}].map((o) => pw.pipeline(...steps, pw.plsda({ components, ...o })).fit(data)));
      const { rotated: turned, rotation: by } = await pw.orthomax(em);
      within(`${what} + plsda({ missingX: "em" }), a gap in a new row: the scores are the model's x rotation`, apart((await turned.transform(torn)).scores, times((await em.predict(torn)).scores, by, components)), limits.scores);
      // (Complete calibration spectra: with and without missingX the fit is the same, and gives T² and Q by the plain route.)
      const same2 = (await pw.orthomax(plain)).rotated;
      const [ours, theirs] = [await turned.diagnostics(torn), await same2.diagnostics(torn)];
      within("... T² and Q are those of the same model without missingX", Math.max(apart(ours.hotellingT2, theirs.hotellingT2), apart(ours.qResiduals, theirs.qResiduals)), limits.hotellingT2);
    }
    for (const model of ["pls", "plsda"]) {
      const em = await pw.pipeline(pw.snv(), pw[model]({ components, missingX: "em" })).fit(data);
      const { rotated: turned } = await pw.orthomax(em);
      const refusals = [await refusal(() => em.predict(torn)), await refusal(() => turned.transform(torn)), await refusal(() => turned.diagnostics(torn))];
      check(`snv() + ${model}({ missingX: "em" }): gaps are refused, as by the model before`, refusals.every((text) => text.startsWith("NON_FINITE")), refusals.join(" | "));
    }
  }
  const relations = await base.plsInnerRelations(data, { yScoreMode: "projection" });
  const found = await rotated.transform(data, { yScores: true });
  within("... the scores are the pipeline's x rotation", apart(found.scores, times(relations.xScores.flatMap(list), rotation, components)), limits.scores);
  within("... and so are the response scores", apart(found.yScores, times(relations.yScores.flatMap(list), rotation, components)), limits.yScores);
  check(`... named ${names.join(", ")}`, found.names.join() === names.join());
  const relationsRefused = await refusal(() => rotated.plsInnerRelations(data));
  check("inner relations are refused: patworks:diagnostics:RotatedInnerRelations", relationsRefused.startsWith("UNSUPPORTED_MODEL patworks:diagnostics:RotatedInnerRelations"), relationsRefused);
  const byHand = await pw.rotatedPredictor(base, angle, { rotationInformation: { by: "hand" } });
  within("rotatedPredictor() with a rotation of one's own: loadings and weights x rotation", Math.max(...(await base.latentVariables().then((v) => [["xLoadings", "loadings"], ["xWeights", "weights"], ["xRotations", "rotations"], ["yLoadings", "yLoadings"]].map(([from, to]) => apart(byHand[to], times(v[from], flat(angle), components)))))), 1e-12);
  const squares = [0, 1].map((j) => [0, 1].reduce((sum, i) => sum + angle[i][j] ** 2 * base.explainedY[i], 0));
  within("the shares of the response are dealt out by the squares of the rotation", apart(byHand.explainedYVarianceRatio, squares), 1e-15);
  check("what is said of it is kept", byHand.rotationInformation.by === "hand");
}

console.log("\nrotatedPredictor: on beer, and what is refused\n");
{
  const base = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
  const { rotated } = await pw.orthomax(base, { method: "equamax" });
  const [turned, plain] = [await rotated.diagnostics(test), await base.diagnostics(test)];
  const judged = ({ rows, limits }) => [...rows.flatMap((row) => [row.t2, row.q, row.dmodx, row.t2Ratio, row.dmodxRatio]), ...Object.values(limits)];
  within("... DModX and all limits too, of new and of the calibration samples", Math.max(share(judged(turned), judged(plain)), share(judged(await rotated.diagnostics()), judged(await base.diagnostics()))), 1e-9);
  within("T² and Q of the test samples are those of the pipeline", Math.max(share(turned.hotellingT2, plain.rows.map((r) => r.t2)), share(turned.qResiduals, plain.rows.map((r) => r.q))), 1e-9);
  check("the RMSEP is that of the pipeline", (await rotated.score(test)) === (await base.score(test)));
  const [split, own] = [await rotated.modelContributions(test), await base.modelContributions(test)];
  within("T² of each wavelength is that of the pipeline", Math.max(...split.t2Contributions.map((row, i) => apart(row, own.t2Contributions[i]))), 1e-8);
  const two = new pw.Dataset({ ...cal, classes: list(cal.y).map((v) => (v > 12 ? "strong" : "light")), className: "beer" });
  const sorted = await pw.pipeline(pw.snv(), pw.plsda({ components: 3 })).fit(two);
  const classes = (await pw.orthomax(sorted)).rotated;
  for (const [what, run, start] of [
    ["mlr()", async () => pw.orthomax(await pw.pipeline(pw.mlr()).fit(cal.window(1200, 1240))), "UNSUPPORTED_MODEL patworks:decomposition:RotationModel"],
    ["a pipeline before its fit", () => pw.orthomax(pw.pipeline(pw.pls({ components: 2 }))), "NOT_FITTED patworks:estimator:NotFitted"],
    ["a PCA in rotatedPredictor()", async () => pw.rotatedPredictor(await pw.pca({ numComponents: 2 }).fit(cal), angle), "UNSUPPORTED_MODEL patworks:decomposition:RotationModel"],
    ["a rotation of another size", () => pw.rotatedPredictor(base, angle), "INVALID_OPTION patworks:decomposition:RotationMatrix"],
    ["a new fit", () => rotated.fit(cal), "UNSUPPORTED_MODEL patworks:decomposition:RotatedRefit"],
    ["response scores of plsda()", () => classes.transform(two, { yScores: true }), "UNSUPPORTED_MODEL"],
    ["score() of plsda()", () => classes.score(two), "UNSUPPORTED_MODEL"],
    ["rotationInformation that is no object", () => pw.rotatedPredictor(base, angle, { rotationInformation: 3 }), "INVALID_OPTION"],
  ]) {
    const said = await refusal(run);
    check(`${what} is refused: ${start}`, said.startsWith(start), said);
  }
  base.dispose();
  check("it goes with the pipeline it turned", (await refusal(() => rotated.predict(test))).startsWith("STALE_HANDLE"));
  rotated.dispose();
  // (Without `base`, the fitted pipeline: that holds the number of its place in the engine's memory.)
  await called("rotatedPredictor()", async (d) => {
    const { base: pipeline, ...own } = await pw.rotatedPredictor(await pw.pipeline(pw.pls({ components: 2 })).fit(d), angle);
    return { ...own, response: pipeline.responseName };
  }, { data: cal, keeps: true, several: ({ responseNames, yLoadings }) => responseNames.join() === "first,second" && Object.keys(yLoadings).length === 4 });
}

console.log("\nrotatedPredictor: of several responses\n");
{
  /** Rows as a dataset with the responses `Y`, rows of numbers. */
  const several = (rows, Y, names = ["Acid", "Sugar", "Salt"]) => {
    const { y: _, responseName: __, responseUnit: ___, ...rest } = datasetOf(rows);
    return new pw.Dataset({ ...rest, Y: Float64Array.from(Y.flat()), responseNames: names.slice(0, Y[0].length) });
  };
  const flat = Float64Array.from(angle.flat());
  const same = (a, b) => a.length === b.length && a.length > 0 && a.every((v, i) => Object.is(v, b[i]));
  // SubspaceRotationModelsTest.m, rotatedPlsInspectorLabelsAllocatedVarianceAndCoordinates: its two responses and its angle.
  const pair = several(spectra, spectra.map((row) => [row[0] - 0.3 * row[2], row[1] + 0.2 * row[3]]));
  const inspected = await pw.pipeline(pw.pls({ components: 2 })).fit(pair);
  const angled = await pw.rotatedPredictor(inspected, angle);
  const { yScores } = await inspected.plsInnerRelations(pair, { yScoreMode: "projection" });
  within("PATworks' test with two responses: the response scores are the model's x rotation", apart((await angled.transform(pair, { yScores: true })).yScores, times(yScores.flatMap(list), flat, 2)), upstream.turned.predictor.limits.yScores);
  check("... and the predictions are the model's", same((await angled.predict(pair)).values, (await inspected.predict(pair)).values));

  // Three responses in other units, more or fewer of them than components, every option of the model.
  const levels = spectra.map((row, i) => [row[0] - 0.3 * row[2], 100 * row[1] + 5 * row[3] + Math.sin(i), 0.01 * row[4] ** 2]);
  const data = several(spectra, levels);
  const probe = several(spectra.slice(0, 9).map((row) => row.map((v) => v + 0.1)), levels.slice(0, 9));
  for (const [name, model, k] of [["pls, 2 components", pw.pls({ components: 2 })], ["pls, 4 components, unscaled", pw.pls({ components: 4, scale: false })], ["pls by SIMPLS", pw.pls({ components: 3, algorithm: "simpls" })], ["pcr", pw.pcr({ components: 3 })], ["pcr, scaled", pw.pcr({ components: 2, scale: true })]].map((c) => [...c, c[1].components])) {
    const base = await pw.pipeline(pw.meanCenter(), model).fit(data);
    const { rotated, rotation } = await pw.orthomax(base);
    const kind = model.op === "pcr" ? "pcr" : "pls";
    check(`${name}: the predictions, coefficients and names of the model, to the last bit`, same((await rotated.predict(probe)).values, (await base.predict(probe)).values) && same(rotated.coef, base.coef) && same(rotated.intercept, base.intercept) && rotated.responseNames.join() === "Acid,Sugar,Salt" && rotated.baseKind === kind && (await rotated.score(probe)) === (await base.score(probe)));
    check("... of one of them, too", same((await rotated.predict(probe)).response("Sugar").values, list((await base.predict(probe)).values).filter((_, at) => at % 3 === 1)));
    const { rows } = await base.diagnostics(probe);
    const d = await rotated.diagnostics(probe);
    const { limits } = await base.diagnostics(probe);
    within("... the limits of T², Q and DModX are the model's", Math.max(...Object.entries(limits).map(([key, value]) => Math.abs(d.limits[key] / value - 1))), 1e-9);
    within("... T² and Q are the model's", Math.max(share(d.hotellingT2, rows.map((row) => row.t2)), share(d.qResiduals, rows.map((row) => row.q))), 1e-9);
    const latent = await base.latentVariables();
    within("... loadings and scores x rotation", Math.max(share(rotated.loadings, times(latent.xLoadings, rotation, k)), share(rotated.scores, times(latent.xScores, rotation, k)), share((await rotated.transform(probe)).scores, times((await base.transform(probe)).scores, rotation, k))), 1e-12);
    // What the scores and the loadings of both sides say together is not in the coordinates: centred references = scores x (loadings of the responses)'.
    if (kind === "pls") {
      const [mean, sd] = [0, 1, 2].map((j) => levels.map((row) => row[j])).map((v) => { const m = v.reduce((a, b) => a + b) / v.length; return [m, model.scale ? Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1)) : 1]; }).reduce(([a, b], [m, s]) => [[...a, m], [...b, s]], [[], []]);
      const rebuilt = times((await rotated.transform(probe)).scores, turnedOver(rotated.yLoadings, k), k).map((v, at) => mean[at % 3] + sd[at % 3] * v);
      const { values } = await base.predict(probe);
      within("... the turned scores and response loadings give the predictions", rotated.yLoadings.length === 3 * k ? Math.max(...[0, 1, 2].map((j) => share(rebuilt.filter((_, at) => at % 3 === j), values.filter((_, at) => at % 3 === j)))) : Infinity, 1e-11);
      within("... weights and response loadings x rotation; the shares of the responses add up as before", Math.max(share(rotated.weights, times(latent.xWeights, rotation, k)), share(rotated.yLoadings, times(latent.yLoadings, rotation, k)), Math.abs(rotated.explainedYVarianceRatio.reduce((a, b) => a + b) - base.explainedY.reduce((a, b) => a + b))), 1e-12);
    } else {
      // The components of a PCR are those of the spectra: the rotation is that of a model of one response.
      const { rotation: ofOne } = await pw.orthomax(await pw.pipeline(pw.meanCenter(), model).fit(data.response("Salt")));
      check("... turned as those of a model of one response, to the last bit, without response loadings", same(rotation, ofOne) && !("yLoadings" in rotated));
    }
    const refused = await refusal(() => rotated.plsInnerRelations(data));
    check("... inner relations are refused", refused.startsWith("UNSUPPORTED_MODEL patworks:diagnostics:RotatedInnerRelations"), refused);
    rotated.dispose();
    base.dispose();
  }
  // Gaps that the model filled, rows without a reference, and what has no components.
  const holes = new pw.Dataset({ ...data, X: data.X.map((v, at) => (at === 40 || at === 100 ? NaN : v)), Y: data.Y.map((v, at) => (at === 7 ? NaN : v)) });
  const filled = await pw.pipeline(pw.pls({ components: 2, missingX: "em", missingY: "omit" })).fit(holes);
  const { rotated } = await pw.orthomax(filled);
  check("a model that filled gaps and left out a row", rotated.numSamples === data.rows - 1 && same((await rotated.predict(probe)).values, (await filled.predict(probe)).values));
  {
    // Rows with gaps: as PATworks, the scores of the model before x rotation; T² of those, and Q over what was measured.
    const torn = new pw.Dataset({ ...probe, X: probe.X.map((v, at) => (at === 1 || at === probe.cols + 2 ? NaN : v)) });
    const [turned, plain, whole] = [await rotated.diagnostics(torn), await filled.diagnostics(torn), await rotated.diagnostics(probe)];
    const judged = ({ rows }) => rows.flatMap((row) => [row.t2, row.q, row.t2Ratio, row.qRatio]);
    within("... several responses: new rows with gaps have the T² and Q of the model before", share(judged(turned), judged(plain)), 1e-9);
    check("... the gaps are counted, residuals are NaN there alone, and a row with gaps has no DModX", turned.rows.every((row, i) => row.numMissing === plain.rows[i].numMissing && Number.isNaN(row.dmodx) === i < 2) && turned.residuals.every((v, at) => Number.isNaN(v) === Number.isNaN(torn.X[at])));
    within("... complete rows beside them are judged as before", Math.max(share(judged(turned).slice(8), judged(whole).slice(8)), share(turned.residuals.slice(2 * probe.cols), whole.residuals.slice(2 * probe.cols))), 1e-12);
    const ownRows = await refusal(() => rotated.diagnostics(holes.whereReferences(), { cohort: "calibration" }));
    check("... its own rows, given again with their gaps, are not those that the fit filled", ownRows.startsWith("NOT_CALIBRATION") && ownRows.includes("Rows with gaps are filled as new rows when they are given again") && ownRows === (await refusal(() => filled.diagnostics(holes.whereReferences(), { cohort: "calibration" }))), ownRows);
    const others = await refusal(() => rotated.diagnostics(probe, { cohort: "calibration" }));
    check("... and other rows without gaps are refused with no word of gaps", others.startsWith("NOT_CALIBRATION") && !others.includes("gaps"), others);
  }
  for (const [what, model] of [["mlr()", pw.mlr()], ["lssvm()", pw.lssvm()], ["knnRegression()", pw.knnRegression({ neighbors: 3 })], ["robustPls()", pw.robustPls()]]) {
    const fitted = await pw.pipeline(model).fit(data);
    for (const run of [() => pw.orthomax(fitted), () => pw.rotatedPredictor(fitted, angle)]) {
      const said = await refusal(run);
      check(`${what} of several is refused: patworks:decomposition:RotationModel`, said.startsWith("UNSUPPORTED_MODEL patworks:decomposition:RotationModel"), said);
    }
  }
}

console.log("\nA model without a centre: T² holds, DModX counts one mean too many\n");
{
  // Two spectra in amounts far from zero, and noise: 400 rows to fit, 4000 new ones of the same kind.
  let seed = 7;
  const uniform = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  const rowsOf = (n) => Array.from({ length: n }, () => {
    const [a, b] = [10 + normal(), 6 + 0.5 * normal()];
    return Array.from({ length: 8 }, (_, j) => a * Math.cos(j / 3) + b * Math.sin(j / 2) + 0.05 * normal());
  });
  const [train, fresh] = [rowsOf(400), rowsOf(4000)];
  const data = datasetOf(train, { y: train.map((row) => row[0] + 0.1 * normal()) });
  const base = await pw.pipeline(pw.pcr({ components: 2, fitIntercept: false })).fit(data);
  const { rotated } = await pw.orthomax(base);
  const found = await rotated.diagnostics(datasetOf(fresh), { meanCentered: false });
  const beyond = found.rows.filter((row) => row.t2 > found.limits.t2).length / 4000;
  check(`a rotated pcr() without an intercept: ${(100 * beyond).toFixed(1)} % of new rows of the same kind beyond the 95 % limit of T²`, beyond > 0.035 && beyond < 0.065, String(beyond));
  const mean = train[0].map((_, j) => train.reduce((sum, row) => sum + row[j], 0) / 400);
  const [far] = (await rotated.diagnostics(datasetOf([mean.map((v) => 1.6 * v)]), { meanCentered: false })).rows;
  check("... and a spectrum far out along the mean spectrum is beyond it: T² is measured from the mean of the scores", far.t2Ratio > 5, String(far.t2Ratio));
  check("... with meanCentered: false there is nothing to say", !("warnings" in found), String(found.warnings));
  const sparse = (center) => pw.sparsePca({ numComponents: 2, center }).fit(data);
  for (const [what, model, words] of [["a rotated pcr() without an intercept", rotated, "fitIntercept: false"], ["sparsePca({ center: false })", await sparse(false), "center: false"]]) {
    const { warnings } = await model.diagnostics(datasetOf(fresh));
    check(`${what}: by default DModX of new rows counts a mean that it does not take away, which is said`, warnings?.length === 1 && warnings[0].startsWith("DModX of new rows counts") && warnings[0].includes(words) && warnings[0].includes("meanCentered: false"), String(warnings));
    const [held, free] = [await model.diagnostics(), await model.diagnostics(undefined, { meanCentered: false })];
    within("... of the calibration rows it is the same either way", share(held.dmodx, list(free.dmodx)), 1e-12);
    check("... and nothing is said", !("warnings" in held) && !("warnings" in free), String(held.warnings));
  }
  const usual = [(await pw.orthomax(await pw.pipeline(pw.pcr({ components: 2 })).fit(data))).rotated, await sparse(true)];
  check("... and of a model with a centre nothing is", (await Promise.all(usual.map((model) => model.diagnostics(datasetOf(fresh))))).every((d) => !("warnings" in d)));
}

console.log("\ndispose(): the calibration spectra go too\n");
{
  const pca = await pw.pca({ numComponents: 3 }).fit(cal);
  const turned = (await pw.orthomax(pca)).rotated;
  const before = JSON.stringify((await turned.diagnostics()).rows);
  pca.dispose();
  check("the rotated model keeps those it needs when the PCA is disposed", JSON.stringify((await turned.diagnostics()).rows) === before);
  turned.dispose();
  check("... until its own dispose()", turned.calibration === null);
  for (const [what, model] of [["PCA", pca], ["rotated PCA", turned]]) {
    const said = await refusal(() => pw.orthomax(model));
    check(`a disposed ${what} is not turned: STALE_HANDLE`, said.startsWith("STALE_HANDLE"), said);
  }
}

// ---------------------------------------------------------------- sparse PCA

console.log("\nsparsePca: PATworks' own tests\n");
{
  const { relaxed, bounded, algebra, nonnegative, refused } = upstream.sparse;
  const data = datasetOf(spectra);
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const column = (a, j, k) => list(a).filter((_, i) => i % k === j);
  const pca = await pw.pca({ numComponents: 2 }).fit(data);
  const plain = await pca.diagnostics(data);
  for (const algorithm of relaxed.algorithms) {
    const wide = await pw.sparsePca({ ...relaxed.options, algorithm }).fit(data);
    within(`${algorithm}: a bound that does not bind gives PCA's reconstruction`, apart((await wide.diagnostics(data)).reconstruction, plain.reconstruction), relaxed.limits.reconstruction);
    within(`${algorithm}: ... and its share of the variance`, Math.abs(sum(wide.explainedVarianceRatio) - sum(pca.explainedVarianceRatio)), relaxed.limits.ratio);
    const tight = await pw.sparsePca({ ...bounded.options, algorithm }).fit(data);
    const columns = [0, 1].map((j) => column(tight.loadings, j, 2));
    within(`${algorithm}: loadings of length 1`, Math.max(...columns.map((v) => Math.abs(sum(v.map((w) => w * w)) - 1))), bounded.limits.length);
    within(`${algorithm}: ... and within the bound`, Math.max(0, ...columns.map((v) => sum(v.map(Math.abs)) - bounded.options.l1Bound)), bounded.limits.sum);
  }
  const model = await pw.sparsePca(algebra.options).fit(data);
  const found = await model.diagnostics(probeOf(algebra.probe));
  const covariance = model.scoreCovariance;
  const det = covariance[0] * covariance[3] - covariance[1] * covariance[2];
  const t2 = Array.from({ length: algebra.probe.rows }, (_, i) => {
    const [a, b] = [0, 1].map((j) => found.scores[2 * i + j] - model.scoreMean[j]);
    return (a * a * covariance[3] - 2 * a * b * covariance[1] + b * b * covariance[0]) / det;
  });
  within("T² by the inverse of the covariance of the scores", apart(found.hotellingT2, t2), algebra.limits.hotellingT2);
  const own = await model.diagnostics(data);
  within("... which the contributions add up to", apart((await model.modelContributions(data)).hotellingT2, own.hotellingT2), algebra.limits.hotellingT2);
  within("the shares are what both components explain together", Math.abs(sum(model.explainedVarianceRatio) - (1 - sum(own.residuals.map((v) => v * v)) / sum(list(data.X).map((v, i) => (v - model.mean[i % 6]) ** 2)))), algebra.limits.cumulative);
  check("no component explains less than nothing", model.explainedVarianceRatio.every((v) => v >= algebra.limits.ratioAbove));
  const positive = await pw.sparsePca(nonnegative.options).fit(data);
  const lengths = [0, 1].map((j) => Math.sqrt(sum(column(positive.algorithmScores, j, 2).map((v) => v * v))));
  const normal = positive.algorithmScores.map((v, i) => v / lengths[i % 2]);
  check("nonnegative: no loading below 0", positive.loadings.every((v) => v >= 0));
  within("orthogonalScores: the scores of the search are", apart(times(turnedOver(normal, 2), normal, data.rows), [1, 0, 0, 1]), nonnegative.limits.orthogonal);
  within("transform() of the calibration rows gives their scores", apart((await positive.transform(data)).scores, positive.scores), nonnegative.limits.scores);
  const said = await refusal(() => pw.sparsePca(refused.options).fit(data));
  check(`a bound below 1 is refused: ${refused.error}`, said.startsWith(`INVALID_OPTION ${refused.error}`), said);
}

console.log("\nsparsePca: another calculation in NumPy and SciPy\n");
const rowsFrom = (name) => (name === "beer" ? [cal, test] : [datasetOf(reference.table.slice(0, 32)), datasetOf(reference.table.slice(32))]);
for (const c of reference.sparse) {
  const [data, fresh] = rowsFrom(c.data);
  const k = c.options.numComponents;
  const model = await pw.sparsePca({ maxIterations: 20000, ...c.options, tolerance: 1e-15 }).fit(data);
  const found = await model.diagnostics(fresh);
  const some = model.loadings.filter((_, i) => Math.floor(i / k) % c.every === 0);
  const name = `${c.data}, ${c.options.algorithm}, bound ${c.options.l1Bound}${c.options.nonnegative ? ", nonnegative" : ""}${c.options.scale ? ", scaled" : ""}`;
  check(`${name}: ${c.nonzero.join(" and ")} loadings are not 0`, model.nonzeroLoadings.join() === c.nonzero.join(), model.nonzeroLoadings.join());
  within(`${name}: loadings, scores of the search`, Math.max(share(some, c.loadings.flat()), share(model.algorithmScores.slice(0, c.algorithmScores.length * k), c.algorithmScores.flat())), 1e-8);
  within(`${name}: scores, T² and Q of new rows, shares`, Math.max(share(found.scores, c.scores.flat()), share(found.hotellingT2, c.t2), share(found.qResiduals, c.q), share(model.explainedVarianceRatio, c.ratio)), 1e-8);
  await sameLimits(name, model, fresh, c.limits);
}
{
  // Without a centre: T² is measured from the mean of the scores all the same, and DModX is asked for without the degree of freedom that a centre takes.
  const data = datasetOf(spectra);
  const model = await pw.sparsePca({ numComponents: 2, l1Bound: 1.4, center: false }).fit(data);
  const [free, held] = [await model.diagnostics(data, { cohort: "calibration", meanCentered: false }), await model.diagnostics(data, { cohort: "calibration" })];
  const [n, p] = [data.rows, data.cols];
  const total = list(free.qResiduals).reduce((a, b) => a + b);
  within("without a centre and meanCentered: false: DModX with n - k degrees of freedom", share(free.dmodx, list(free.qResiduals).map((q) => Math.sqrt((q / (p - 2) / (total / ((n - 2) * (p - 2)))) * (n / (n - 2))))), 1e-12);
  check("... another limit, and the same T² and Q", free.limits.dmodx !== held.limits.dmodx && free.limits.t2 === held.limits.t2 && free.limits.q === held.limits.q);
  const steps = await pw.fitSteps([pw.sparsePca({ numComponents: 2, l1Bound: 1.4 })], data);
  const alone = await pw.sparsePca({ numComponents: 2, l1Bound: 1.4 }).fit(data);
  check("steps that end in a sparse PCA: its diagnostics()", JSON.stringify(await steps.diagnostics()) === JSON.stringify(await alone.diagnostics()));
  const raw = await pw.pipeline(pw.pcr({ components: 2, fitIntercept: false })).fit(datasetOf(spectra, { y: spectra.map((row) => row[0]) }));
  const { rotated } = await pw.orthomax(raw);
  const judged = await rotated.diagnostics(undefined, { meanCentered: false });
  check("a rotated pcr() without an intercept has them, as in PATworks", judged.rows.every((row) => row.dmodx > 0) && Object.values(judged.limits).every((v) => v > 0));
}

await step("SparsePCA", pw.sparsePca, { data: cal, settings: [{ numComponents: 2, l1Bound: 6 }, { numComponents: 3, l1Bound: [4, 6, 8] }, { numComponents: 2, algorithm: "als", nonnegative: true, maxIterations: 20 }], steps: () => [pw.snv()], before: pw.mlr() });
await called("sparsePca().fit()", (d) => pw.sparsePca({ numComponents: 2, l1Bound: 6 }).fit(d), { data: cal, keeps: true });

console.log("\nsparsePca: what is said, and what is refused\n");
{
  const model = await pw.sparsePca({ numComponents: 2, l1Bound: 5 }).fit(cal);
  const alone = await pw.fitSteps([pw.sparsePca({ numComponents: 2, l1Bound: 5 })], cal);
  check("pw.fitSteps() with it alone gives the scores of the model", apart((await alone.transform(test)).X, (await model.transform(test)).scores) === 0);
  const [said] = alone.stepDetails;
  check("stepDetails has the loadings and how the search went", said.loadings.length === 2 * cal.cols && said.nonzeroLoadings.join() === model.nonzeroLoadings.join() && said.converged === model.converged, JSON.stringify(Object.keys(said)));
  const short = await pw.sparsePca({ numComponents: 2, l1Bound: 5, maxIterations: 1 }).fit(cal);
  check("a search stopped too soon says so", short.converged === false && short.terminationReason === "iteration-limit" && short.warnings[0].includes("maxIterations"));
  check('"asls" and "defl" are the names of old', pw.sparsePca({ algorithm: "asls" }).algorithm === "als" && pw.sparsePca({ algorithm: "defl" }).algorithm === "deflation");
  const start = Array.from({ length: cal.cols }, (_, j) => list(model.loadings.subarray(2 * j, 2 * j + 2)));
  const again = await pw.sparsePca({ numComponents: 2, l1Bound: 5, initialLoadings: start }).fit(cal);
  check("from its own loadings the search is over at once", again.numIterations.every((v) => v <= 2) && share(again.loadings, model.loadings) < 1e-6, again.numIterations.join());
  const { rotated } = await pw.orthomax(await pw.pca({ numComponents: 2 }).fit(cal));
  for (const [what, run, start] of [
    ["a rotation of it", () => pw.orthomax(model), "UNSUPPORTED_MODEL patworks:decomposition:RotationModel"],
    ["as many components as samples", () => pw.sparsePca({ numComponents: 3 }).fit(cal.take([0, 1, 2])), "COMPONENTS_UNAVAILABLE patworks:decomposition:SparseComponents"],
    ["bounds for another number of components", () => pw.sparsePca({ l1Bound: [3, 3, 3] }).fit(cal), "INVALID_OPTION patworks:decomposition:SparseL1Bound"],
    ["a start of another size", () => pw.sparsePca({ initialLoadings: [[1, 0], [0, 1]] }).fit(cal), "SHAPE_MISMATCH patworks:decomposition:SparseInitialLoadings"],
    ["the same spectrum over and over", () => pw.sparsePca().fit(datasetOf(Array(4).fill(spectra[3]))), "COMPONENTS_UNAVAILABLE patworks:decomposition:SparseRank"],
    ["a bound that is no number", () => pw.sparsePca({ l1Bound: "6" }), "INVALID_OPTION"],
    ["an option of its fit()", () => pw.sparsePca().fit(cal, { l1Bound: 5 }), 'INVALID_OPTION: "l1Bound"'],
    ["a start that is no rows", () => pw.sparsePca({ initialLoadings: [[1, 0], [1]] }), "INVALID_OPTION"],
    ["another algorithm", () => pw.sparsePca({ algorithm: "lars" }), "INVALID_OPTION"],
  ]) {
    const said = await refusal(run);
    check(`${what} is refused: ${start}`, said.startsWith(start), said);
  }
  check("(a rotated PCA is not a sparse one)", rotated.constructor !== model.constructor);
}

// ---------------------------------------------------------------- kernel PCA

console.log("\nkernelPca: PATworks' own tests\n");
{
  const { linearData, linear, rbf, refused } = upstream.kernel;
  const [data, fresh] = [datasetOf(linearData.X), datasetOf(linearData.Xnew)];
  const size = (a) => list(a).map(Math.abs);
  const pca = await pw.pca({ numComponents: 3 }).fit(data);
  const model = await pw.kernelPca(linear.options).fit(data);
  within("a linear kernel gives PCA's scores of new rows, up to signs", apart(size((await model.transform(fresh)).scores), size((await pca.transform(fresh)).scores)), linear.limits.scores);
  within("... and of the calibration rows", apart(size(model.scores), size(pca.scores)), linear.limits.scores);
  within("... its eigenvalues are PCA's variances x (n - 1)", Math.max(...model.eigenvalues.map((v, i) => Math.abs(v / (data.rows - 1) / pca.explainedVariance[i] - 1))), linear.limits.variance);
  const curved = await pw.kernelPca(rbf.options).fit(data);
  within("rbf: transform() of the calibration rows gives their scores", apart((await curved.transform(data)).scores, curved.scores), rbf.limits.scores);
  check("rbf: the eigenvalues fall", curved.eigenvalues.every((v, i, all) => i === 0 || v <= all[i - 1]));
  const said = await refusal(() => pw.kernelPca(refused.options).fit(data));
  check(`50 components of 30 rows are refused: ${refused.error}`, said.startsWith(`COMPONENTS_UNAVAILABLE ${refused.error}`), said);
}

console.log("\nkernelPca: scikit-learn on beer\n");
for (const c of reference.kernel) {
  const model = await pw.kernelPca(c.options).fit(cal);
  const name = `${c.options.kernel}${c.options.scale ? ", scaled" : ""}`;
  if (c.width) within(`${name}: the width of the kernel`, Math.abs(model.kernelScale / c.width - 1), 1e-10);
  within(`${name}: eigenvalues and shares`, Math.max(share(model.eigenvalues, c.eigenvalues), share(model.explainedVarianceRatio, c.ratio)), 1e-8);
  within(`${name}: scores, and those of the test samples`, Math.max(share(model.scores.slice(0, c.scores.flat().length), c.scores.flat()), share((await model.transform(test)).scores, c.of.flat())), 1e-8);
}

await step("KernelPCA", pw.kernelPca, { data: cal, settings: [{ numComponents: 2 }, { numComponents: 4, kernel: "polynomial", degree: 3 }, { numComponents: 3, kernelScale: 2, scale: true }], steps: () => [pw.snv()], before: pw.mlr() });
await called("kernelPca().fit()", (d) => pw.kernelPca({ numComponents: 2 }).fit(d), { data: cal, keeps: true });

console.log("\nkernelPca: what is refused\n");
{
  const model = await pw.kernelPca({ numComponents: 2 }).fit(cal);
  const [said] = (await pw.fitSteps([pw.kernelPca({ numComponents: 2 })], cal)).stepDetails;
  check("stepDetails has the width and the eigenvalues", said.kernelScale === model.kernelScale && said.eigenvalues.join() === model.eigenvalues.join(), JSON.stringify(said));
  for (const [what, run, start] of [
    ["a width of 0", () => pw.kernelPca({ kernelScale: 0 }), "INVALID_OPTION patworks:decomposition:KernelScale"],
    ["a width in words", () => pw.kernelPca({ kernelScale: "wide" }), "INVALID_OPTION patworks:decomposition:KernelScale"],
    ["another kernel", () => pw.kernelPca({ kernel: "sigmoid" }), "INVALID_OPTION"],
    ["half a degree", () => pw.kernelPca({ degree: 1.5 }), "INVALID_OPTION"],
    ["an offset below 0", () => pw.kernelPca({ offset: -1 }), "INVALID_OPTION"],
    ["one sample", () => pw.kernelPca().fit(cal.take([0])), "TOO_FEW_ROWS patworks:decomposition:TooFewSamples"],
    ["a kernel beyond the largest number", () => pw.kernelPca({ kernel: "polynomial", kernelScale: 1e-9, degree: 300 }).fit(cal), "FIT_FAILED MATLAB:eig:matrixWithNaNInf"],
    ["a rotation of it", () => pw.orthomax(model), "UNSUPPORTED_MODEL patworks:decomposition:RotationModel"],
    ["other wavelengths", () => model.transform(cal.window(1200, 1400)), "AXIS_MISMATCH"],
    ["an option of its fit()", () => pw.kernelPca().fit(cal, { kernelScale: 5 }), 'INVALID_OPTION: "kernelScale"'],
    ["an option of transform()", () => model.transform(cal, { kernelScale: 5 }), 'INVALID_OPTION: "kernelScale"'],
  ]) {
    const said = await refusal(run);
    check(`${what} is refused: ${start}`, said.startsWith(start), said);
  }
  const few = "COMPONENTS_UNAVAILABLE patworks:decomposition:TooManyComponents: ";
  for (const [what, options, data, words] of [
    ["a width far too large", { kernelScale: 1e9 }, cal, ["KernelScale 1.00e9", '"auto" gives', "nearer"]],
    ["... of the polynomial kernel", { kernel: "polynomial", kernelScale: 1e9 }, cal, ["KernelScale 1.00e9", '"auto" gives']],
    ["... with as many components as samples", { kernelScale: 1e9, numComponents: 40 }, cal, ["KernelScale 1.00e9", '"auto" gives', "39 components or fewer"]],
    ["... with three different spectra only", { kernelScale: 1e9, numComponents: 3 }, datasetOf([0, 1, 2, 0, 1, 2].map((i) => spectra[i])), ["KernelScale 1.00e9", '"auto" gives', "2 components or fewer"]],
    ["... with two", { kernelScale: 1e9, numComponents: 2 }, datasetOf([0, 1, 0, 1].map((i) => spectra[i])), ["KernelScale 1.00e9", '"auto" gives', "1 component,"]],
    ["a good width, but three different spectra only", { kernelScale: 1, numComponents: 3 }, datasetOf([0, 1, 2, 0, 1, 2].map((i) => spectra[i])), ["2 positive eigenvalues", "take 2 components or fewer"]],
    ["as many components as samples", { numComponents: 40 }, cal, ["39 positive eigenvalues", "40 samples have 39 at most"]],
    ["more straight components than there are variables", { kernel: "linear", numComponents: 5 }, datasetOf(spectra.map((row) => row.slice(0, 3))), ["take 3 components or fewer"]],
    ["equal spectra", {}, datasetOf(Array(6).fill([1, 2, 3])), ["do not differ"]],
  ]) {
    const answer = await refusal(() => pw.kernelPca(options).fit(data));
    check(`${what}: refused, and told what to do`, answer.startsWith(few) && words.every((word) => answer.includes(word)), answer);
  }
  model.dispose();
  check("dispose() ends it", (await refusal(() => model.transform(cal))).startsWith("STALE_HANDLE"));
}

finish("Rotations, sparse and kernel PCA: all checks passed.");
