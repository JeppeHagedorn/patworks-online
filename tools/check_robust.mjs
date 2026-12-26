#!/usr/bin/env node
// Robust PCA (pw.robustPca(); robust/ in the core, in the engine's third
// module, web/robust.js) through the public API.
//
//   node tools/check_robust.mjs
//
// Its numbers against what PATworks' own tests state (robust_patworks.json,
// tools/extract_robust_fixtures.py; their tolerances) and an independent NumPy
// version of the whole algorithm with the same random subsets
// (robust_reference.json, tools/make_robust_reference.py). At alpha = 1
// against pw.pca() and pw.pcr(), which share nothing of the search. Planted
// outliers, shifted and turned spectra, and what another seed changes. Then
// what every step of a pipeline must do (tools/family_checks.mjs), and what is
// said when options or data do not do. crates/patworks-core/tests/robust.rs
// asks more of the parts (FAST-MCD, spans).

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, step, called } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}robust_patworks.json`);
const reference = json(`${fixtures}robust_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const [cal, test] = [beer.role("calibration"), beer.role("test")];
const datasetOf = (X, y) => {
  const [rows, cols] = [X.length, X[0].length];
  return new pw.Dataset({ name: "small", axis: Float64Array.from({ length: cols }, (_, j) => j), axisName: "variable", axisUnit: "index", X: Float64Array.from(X.flat()), y: Float64Array.from(y ?? X.map((_, i) => i)), ids: X.map((_, i) => `r${i}`), roles: Array(rows).fill("calibration"), sourceRows: X.map((_, i) => i) });
};
const changed = (d, value) => new pw.Dataset({ ...d, X: Float64Array.from(d.X, (v, at) => value(v, Math.floor(at / d.cols), at % d.cols)) });
const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
/** The largest difference as a share of the largest value. */
const share = (a, b) => apart(a, b) / b.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const placesOf = (d, ids) => ids.map((id) => d.ids.indexOf(id));

console.log(`\nPATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
for (const { name, X, y, options, expect, error } of upstream.models) {
  const data = datasetOf(X, y);
  if (error) {
    const said = await refusal(() => pw.robustPca(options).fit(data));
    check(`${name}: refused, ${error}`, said.startsWith(`${/TooMany/.test(error) ? "COMPONENTS_UNAVAILABLE" : "FIT_FAILED"} ${error}: `), said);
    continue;
  }
  const model = await pw.robustPca(options).fit(data);
  const [p, k] = [data.cols, model.numComponents];
  if (expect.tol) {
    const projector = [];
    for (let i = 0; i < p; i++) for (let j = 0; j < p; j++) projector.push(Array.from({ length: k }, (_, a) => model.loadings[i * k + a] * model.loadings[j * k + a]).reduce((s, v) => s + v, 0));
    within(`${name}: the plane`, apart(projector, expect.projector.flat()), expect.tol);
    within(`${name}: the variances`, apart(model.explainedVariance, expect.explainedVariance), expect.tol);
    within(`${name}: the mean`, apart(model.mean, expect.mean), expect.tol);
  }
  if (expect.rank) check(`${name}: rank ${expect.rank}`, model.rank === expect.rank, String(model.rank));
  if (expect.rankAtLeast) check(`${name}: rank ${expect.rankAtLeast} or more`, model.rank >= expect.rankAtLeast, String(model.rank));
  if (expect.names) check(`${name}: ${expect.names.join(", ")}`, (await model.transform(data)).names.join() === expect.names.join());
  if (expect.outliers) {
    check(`${name}: the outliers`, placesOf(data, model.outliers).join() === expect.outliers.join(), model.outliers.join());
    within(`${name}: new rows projected on the plane`, share((await model.reconstruct(datasetOf(expect.queries))).X, expect.reconstruction.flat()), expect.reconstructionRelativeTol);
  }
  if (expect.companion) {
    const [alone, together] = [await model.diagnostics(datasetOf(expect.companion.alone)), await model.diagnostics(datasetOf(expect.companion.together))];
    check(`${name}: outside both times`, !alone.inliers[0] && !together.inliers[0]);
    within(`${name}: the same distance`, Math.abs(alone.orthogonalDistance[0] - together.orthogonalDistance[0]), expect.companion.tol);
  }
  if (expect.predictionsTol) within(`${name}: the exact response`, apart((await (await pw.pipeline(pw.robustPca(options), pw.mlr()).fit(data)).predict(data)).values, y), expect.predictionsTol);
}

console.log("\nThe NumPy version of the whole algorithm, with the same subsets\n");
const { band } = reference;
const banded = (d, rows) => changed(d, (v, i, j) => (rows.includes(i) ? v + band.height * Math.exp(-(((j - band.center) / band.width) ** 2)) : v));
const planted = banded(cal, band.rows.calibration);
const dataOf = (name) => {
  if (name === "beer") return [cal, test];
  if (name === "beer with a band") return [planted, banded(test, band.rows.test)];
  const d = datasetOf(reference.data[name]);
  return [d, d.take(Array.from({ length: 20 }, (_, i) => i))];
};
const optionsOf = ({ k, trials, use_mcd: useMCD, ...others }) => ({ numComponents: k, ...(trials && { numTrials: trials }), ...(useMCD !== undefined && { useMCD }), ...others });
for (const c of reference.cases) {
  const [data, fresh] = dataOf(c.data);
  const options = optionsOf(c.options);
  const model = await pw.robustPca(options).fit(data);
  const sets = [model.hSubsets.initial, model.hSubsets.refined, model.hSubsets.reweighted, model.outliers].map((ids) => placesOf(data, ids).join());
  const what = `${c.data}, ${Object.entries(options).map(([key, value]) => `${key} ${value}`).join(", ")}`;
  check(`${what}: ${c.route}, the same samples at every stage and ${c.outliers.length} outliers`, model.route === c.route && model.rank === c.rank && model.subsetSize === c.h && model.numDirections === c.directions && sets.join(";") === [c.initial, c.refined, c.kept, c.outliers].map((v) => v.join()).join(";"));
  const f = await model.diagnostics(fresh);
  const { scores } = await model.transform(fresh);
  within("... limits, variances, centre and loadings, distances, scores, and new rows", Math.max(
    share([model.scoreCutoff, model.orthogonalCutoff], c.limits), share(model.explainedVariance, c.variances),
    share(c.variables.map((j) => model.mean[j]), c.center), share(c.variables.flatMap((j) => Array.from(model.loadings.subarray(j * options.numComponents, (j + 1) * options.numComponents))), c.loadings.flat()),
    share(model.scoreDistance, c.sd), share(model.orthogonalDistance, c.od), share(model.scores, c.scores.flat()),
    share(scores, c.fresh.scores.flat()), share(f.scores, c.fresh.scores.flat()), share(f.scoreDistance, c.fresh.sd), share(f.orthogonalDistance, c.fresh.od)), 1e-9);
}

console.log("\nWith nothing trimmed: ordinary PCA\n");
for (const numComponents of [1, 2, 4]) {
  const [robust, plain] = [await pw.robustPca({ numComponents, alpha: 1 }).fit(cal), await pw.pca({ numComponents }).fit(cal)];
  const sign = (values, a, stride) => Math.sign(values.reduce((s, v, at) => (at % stride === a ? s + v : s), 0));
  const turned = (values, own) => values.map((v, at) => v * sign(robust.loadings, at % numComponents, numComponents) * sign(own, at % numComponents, numComponents));
  within(`${numComponents} components: the loadings of pw.pca(), up to sign`, apart(robust.loadings, turned(plain.loadings, plain.loadings)), 1e-12);
  within(`${numComponents} components: its scores of new samples`, apart((await robust.transform(test)).scores, turned((await plain.transform(test)).scores, plain.loadings)), 1e-12);
  within(`${numComponents} components: its variances`, share(robust.explainedVariance, plain.explainedVariance), 1e-12);
  const values = async (...parts) => (await (await pw.pipeline(...parts).fit(cal)).predict(test)).values;
  within(`${numComponents} components: robustPca() and mlr() predict as pcr()`, apart(await values(pw.robustPca({ numComponents, alpha: 1 }), pw.mlr()), await values(pw.pcr({ components: numComponents }))), 1e-10);
}

console.log("\nPlanted outliers, shifted and turned spectra, other seeds\n");
{
  const bad = band.rows.calibration.map((i) => cal.ids[i]);
  const found = async (options) => (await pw.robustPca(options).fit(planted)).outliers.filter((id) => bad.includes(id)).length;
  const [robust, plain] = [await found({ numComponents: 3 }), await found({ numComponents: 3, alpha: 1 })];
  check(`a band in 5 of 40 beers: all 5 outside with 3 components, ordinary PCA finds ${plain}`, robust === 5 && plain === 0, `${robust} and ${plain}`);
  const base = await pw.robustPca({ numComponents: 3 }).fit(planted);
  for (const [what, other] of [["a line added to every spectrum", changed(planted, (v, i, j) => v + 0.5 - j / 300)], ["the variables in another order", changed(planted, (v, i, j) => planted.X[(i + 1) * planted.cols - 1 - j])]]) {
    const model = await pw.robustPca({ numComponents: 3 }).fit(other);
    check(`${what}: the same samples outside`, model.outliers.join() === base.outliers.join() && model.hSubsets.initial.join() === base.hSubsets.initial.join());
    within(`${what}: the same distances and limits`, Math.max(share(model.scoreDistance, base.scoreDistance), share(model.orthogonalDistance, base.orthogonalDistance), Math.abs(model.orthogonalCutoff / base.orthogonalCutoff - 1)), 1e-9);
  }
  for (const { data, k, outliers } of reference.seeds) {
    const [d] = dataOf(data);
    let same = 0;
    for (const [seed, expected] of outliers.entries()) same += placesOf(d, (await pw.robustPca({ numComponents: k, seed }).fit(d)).outliers).join() === expected.join();
    const sets = new Set(outliers.map(String));
    check(`${data}, ${k} components, seeds 0 to 9: ${sets.size === 1 ? "one set" : `${sets.size} sets`} of outliers, NumPy's for every seed`, same === outliers.length, `${same} of ${outliers.length}`);
    const [pairs, all] = [(d.rows * (d.rows - 1)) / 2, new Set()];
    for (const seed of outliers.keys()) all.add((await pw.robustPca({ numComponents: k, numTrials: pairs, seed }).fit(d)).outliers.join());
    check(`... and with numTrials ${pairs}, every pair of samples, one set`, all.size === 1, `${all.size} sets`);
  }
  // Good samples only: two directions and noise, normally distributed. The limits have no correction for few samples.
  let state = 12345;
  const uniform = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  for (const [rows, times, least, most] of [[20, 60, 0.18, 0.24], [40, 60, 0.09, 0.13], [400, 10, 0.03, 0.07]]) {
    const outside = [0, 0];
    for (let time = 0; time < times; time++) {
      const directions = Array.from({ length: 2 }, () => Array.from({ length: 60 }, normal));
      const good = datasetOf(Array.from({ length: rows }, () => {
        const [a, b] = [3 * normal(), 2 * normal()];
        return directions[0].map((v, j) => a * v + b * directions[1][j] + 0.3 * normal());
      }));
      for (const [at, alpha] of [0.75, 1].entries()) outside[at] += (await pw.robustPca({ numComponents: 2, alpha, seed: time }).fit(good)).outliers.length / (rows * times);
    }
    const said = outside.map((v) => `${(100 * v).toFixed(1)} %`);
    check(`${times} times ${rows} good samples: ${said[0]} outside, ${said[1]} with nothing trimmed`, outside[0] > least && outside[0] < most && outside[1] < 0.07);
  }
}

await step("RobustPCA", pw.robustPca, { data: cal, settings: [{ numComponents: 2 }, { numComponents: 4, alpha: 0.6 }, { numComponents: 3, seed: 5 }], steps: () => [pw.snv()], before: pw.mlr() });
await step("RobustPCA", pw.robustPca, { data: new pw.Dataset({ ...cal, classes: Array.from(cal.y, (v) => (v > 12 ? "strong" : "light")) }), settings: [{ numComponents: 3 }, { numComponents: 2 }], before: pw.discriminantAnalysis() });
await called("robustPca().fit()", (d) => pw.robustPca({ numComponents: 2 }).fit(d), { data: cal, keeps: true });

console.log("\nThe step and the model, and what is refused\n");
{
  const model = await pw.robustPca({ numComponents: 3 }).fit(cal);
  const alone = await pw.fitSteps([pw.robustPca({ numComponents: 3 })], cal);
  const out = await alone.transform(test);
  check("pw.fitSteps() with it alone gives the scores of the model", apart(out.X, (await model.transform(test)).scores) === 0 && out.cols === 3);
  const fitted = await pw.pipeline(pw.robustPca({ numComponents: 3 }), pw.mlr()).fit(cal);
  const [said] = fitted.stepDetails;
  check("a fitted pipeline says in stepDetails which calibration samples lay outside", said.op === "RobustPCA" && said.step === 0 && said.outliers.join() === model.outliers.join() && said.hSubsets.initial.length === model.subsetSize, JSON.stringify(Object.keys(said)));
  const own = await model.diagnostics(cal);
  check("diagnostics() of the calibration samples is what the fit found", own.inliers.join() === model.inliers.join() && apart(own.scoreDistance, model.scoreDistance) < 1e-12 && model.outliers.join() === cal.ids.filter((_, i) => !own.inliers[i]).join());
  const one = await model.inverseTransform(Array.from((await model.transform(test)).scores).flatMap((v, at) => (at % 3 ? [] : [v])), 1);
  const rows = await model.inverseTransform(Array.from({ length: test.rows }, (_, i) => [model.scores[3 * i]]));
  check("inverseTransform() takes fewer scores than components, as numbers with their columns or as rows", one.rows === test.rows && one.cols === cal.cols && rows.rows === test.rows);
  const tooWide = await refusal(() => model.inverseTransform([[1, 2, 3, 4]]));
  check("... and not more", tooWide.startsWith("SHAPE_MISMATCH patworks:decomposition:ScoreSize"), tooWide);
  const ragged = await refusal(() => model.inverseTransform([[1, 2], [1]]));
  check("... nor rows of different lengths", ragged.startsWith("SHAPE_MISMATCH"), ragged);
  const window = await refusal(() => model.transform(pw.datasets.fromJSON(json("web/data/beer.json")).slice?.(0, 5) ?? datasetOf([[1, 2]])));
  check("spectra on another axis are refused", window.startsWith("AXIS_MISMATCH"), window);
  const gap = await refusal(() => pw.robustPca().fit(changed(cal, (v, i, j) => (i === 4 && j === 7 ? NaN : v))));
  check("a missing value is refused, and the sample named", gap.startsWith("NON_FINITE") && gap.includes(cal.ids[4]), gap);
  const none = await refusal(() => pw.robustPca().fit([1, 2]));
  check("something that is no dataset is refused", none.startsWith("INVALID_OPTION"), none);
  model.dispose();
  const gone = await refusal(() => model.transform(test));
  check("dispose() ends it", gone.startsWith("STALE_HANDLE"), gone);
  for (const options of [{ numComponents: 0 }, { alpha: 0.49 }, { alpha: "0.75" }, { confidence: 0.5 }, { confidence: 1 }, { numTrials: 1.5 }, { seed: -1 }, { useMCD: 1 }]) {
    const text = await refusal(() => pw.robustPca(options));
    check(`${JSON.stringify(options)} is refused by the option's name`, text.startsWith("INVALID_OPTION") && text.includes(Object.keys(options)[0]), text);
  }
  const named = pw.robustPca({ NumComponents: 3, UseMCD: false, Cutoff: 0.9, RandomState: 4 });
  check("PATworks' names of the options, the old ones too", named.numComponents === 3 && named.useMCD === false && named.confidence === 0.9 && named.seed === 4);
  const few = cal.take([0, 1, 2, 3, 4, 5, 6]);
  const tooMany = await refusal(() => pw.robustPca({ numComponents: 4 }).fit(few));
  check("more components than half the samples are refused in words", tooMany.startsWith("COMPONENTS_UNAVAILABLE patworks:robust:TooManyComponents") && /Use 3 or fewer/.test(tooMany), tooMany);
  const lone = await refusal(() => pw.robustPca({ numComponents: 1 }).fit(cal.take([0])));
  check("one sample is refused", lone.startsWith("TOO_FEW_ROWS patworks:robust:TooFewSamples"), lone);
  const same = await refusal(() => pw.robustPca({ numComponents: 1, useMCD: false }).fit(changed(cal, (v, i, j) => cal.X[(i < 35 ? 0 : i) * cal.cols + j])));
  check("35 of 40 samples that are one: refused, and told what helps", same.startsWith("FIT_FAILED patworks:robust:DegenerateSubset") && /larger alpha/.test(same), same);
}

finish("Robust PCA checks passed.");
