#!/usr/bin/env node
// Robust PCA (pw.robustPca()) and robust PLS (pw.robustPls(); robust/ in the
// core, in the engine's third module, web/robust.js) through the public API.
//
//   node tools/check_robust.mjs
//
// Their numbers against what PATworks' own tests state (robust_patworks.json,
// tools/extract_robust_fixtures.py; their tolerances) and an independent NumPy
// version of the whole algorithms with the same random subsets
// (robust_reference.json and robust_pls_reference.json,
// tools/make_robust_reference.py). At alpha = 1 against pw.pca(), pw.pcr() and
// pw.pls(), which share nothing of the search. Planted outliers, shifted and
// turned spectra, and what another seed changes. The tables of
// sampleDiagnostics() and latentDiagnostics(). Then what every step and every
// model of a pipeline must do (tools/family_checks.mjs), and what is said when
// options or data do not do. The numbers that README.md and the Library give of
// the two are those measured here ("written so in"). crates/patworks-core/tests/robust.rs
// asks more of the parts (FAST-MCD, spans).

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, model, step, called } = familyChecks(pw);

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
/** What the documentation says, its lines joined: `written()` holds a sentence or a row of a table in it against what was measured here. */
const documents = Object.fromEntries([["README.md"], ["docs/library/robust.md"]].map(([path]) => [path, readFileSync(new URL(path, root), "utf8").replace(/\s+/g, " ")]));
const written = (words, path = "README.md") => check(`... written so in ${path}`, documents[path].includes(words), `it does not say ${JSON.stringify(words)}`);
/**
 * Good samples only, normally distributed: `k` directions and noise, and a
 * reference value of all of them. The share outside at alpha 0.75 and at 1, for
 * each [rows, times] of `plan`. `fit(dataset, options)` gives a fitted model.
 */
const goodOutside = async (seed, k, plan, fit) => {
  let state = seed;
  const uniform = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  const sds = [3, 2, 2, 2, 2].slice(0, k);
  const shares = [];
  for (const [rows, times, response] of plan) {
    const outside = [0, 0];
    for (let time = 0; time < times; time++) {
      const directions = sds.map(() => Array.from({ length: 60 }, normal));
      const spectrum = (at) => directions[0].map((_, j) => at.reduce((sum, a, m) => sum + a * directions[m][j], 0) + 0.3 * normal());
      const draw = () => sds.map((sd) => sd * normal());
      let good;
      if (response) {
        const places = Array.from({ length: rows }, draw);
        good = datasetOf(places.map(spectrum), places.map((at) => at.reduce((sum, a) => sum + a, 0) + 0.5 * normal()));
      } else good = datasetOf(Array.from({ length: rows }, () => spectrum(draw())));
      for (const [at, alpha] of [0.75, 1].entries()) {
        const model = await fit(good, { numComponents: k, alpha, seed: time });
        outside[at] += model.outliers.length / (rows * times);
        model.dispose();
      }
    }
    shares.push(outside);
  }
  return shares;
};
/** goodOutside() for 1, 2, 3 and 5 components with 20 and 40 samples (`times` each) and with 400 (`few`): held against `limits` with 2 components, and against the documents. */
const goodSamples = async (what, seed, [times, few, response], limits, fit) => {
  const counts = [1, 2, 3, 5];
  const percent = (v) => `${(100 * v).toFixed(1)} %`;
  const table = [[], []];
  for (const k of counts) {
    const plan = [[20, times, response], [40, times, response], ...(k === 2 || k === 5 ? [[400, few, response]] : [])];
    const shares = await goodOutside(seed, k, plan, fit);
    for (const [at, [rows, n]] of plan.entries()) {
      const [robust, plain] = shares[at];
      const [least, most] = k === 2 ? limits[at] : [0.03, rows > 40 ? 0.07 : 0.4];
      check(`${n} times ${rows} good samples, ${k} component${k > 1 ? "s" : ""}: ${percent(robust)} outside, ${percent(plain)} with nothing trimmed`, robust > least && robust < most && plain > 0.015 && plain < 0.055);
      table[at]?.push(robust);
    }
  }
  for (const [at, rows] of [20, 40].entries()) written(`| ${what}, ${rows} samples | ${table[at].map((v) => `${Math.round(100 * v)} %`).join(" | ")} |`);
  return table.map((row) => [row[1], row[3]].map((v) => Math.round(100 * v)));
};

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
    const [least, most] = [Math.min, Math.max].map((of) => of(...outliers.map((rows) => rows.length)));
    if (data === "beer") written(least === most ? `with ${k} components, seeds 0 to 9 name the same ${least} samples` : `with ${k} components ${least} or ${most}.`);
    const [pairs, all] = [(d.rows * (d.rows - 1)) / 2, new Set()];
    for (const seed of outliers.keys()) all.add((await pw.robustPca({ numComponents: k, numTrials: pairs, seed }).fit(d)).outliers.join());
    check(`... and with numTrials ${pairs}, every pair of samples, one set`, all.size === 1, `${all.size} sets`);
  }
  // Good samples only: the limits have no correction for few samples.
  const [twenty, forty] = await goodSamples("robust PCA", 12345, [60, 10, false], [[0.18, 0.24], [0.09, 0.13], [0.03, 0.07]], (d, options) => pw.robustPca(options).fit(d));
  written(`of 20 simulated good ones ${twenty[0]} % were outside with 2 components and ${twenty[1]} % with 5, of 40 ${forty[0]} and ${forty[1]} %`, "docs/library/robust.md");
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
  // A study without a test part: nothing in, nothing out, as pw.pca() does.
  const none0 = cal.take([]);
  const nothing = async (what, run, [rows, ...lists]) => {
    const said = await run().then((r) => [r[rows]?.length ?? r[rows], ...lists.map((name) => r[name].length)].join(), (error) => `${error.code}: ${error.message}`);
    check(`${what} of a dataset without rows gives none`, said === ["", ...lists].map(() => 0).join(), said);
  };
  await nothing("transform()", () => model.transform(none0), ["ids", "scores"]);
  await nothing("reconstruct()", () => model.reconstruct(none0), ["rows", "X"]);
  await nothing("diagnostics()", () => model.diagnostics(none0), ["ids", "scores", "reconstruction", "residuals", "scoreDistance", "inliers"]);
  await nothing("predict() of a pipeline with robustPca()", () => fitted.predict(none0), ["ids", "values"]);
  await nothing("transform() of pw.fitSteps()", () => alone.transform(none0), ["rows", "X"]);
  const whole = await refusal(async () => model.inverseTransform(await model.transform(test)));
  check("inverseTransform() of all that transform() gave is refused, and told what to give", whole.startsWith("INVALID_OPTION") && whole.includes("inverseTransform(t.scores, t.columns)"), whole);
  for (const [what, given] of [["nothing", undefined], ["a number", 3], ["text", "123"]]) {
    const said = await refusal(() => model.inverseTransform(given));
    check(`inverseTransform() of ${what} is refused`, said.startsWith("INVALID_OPTION") && /needs scores/.test(said), said);
  }
  const hole = await refusal(() => model.inverseTransform([[1, null, 2]]));
  check("... and of a score that is no number", hole.startsWith("NON_FINITE"), hole);
  const wrongTest = await refusal(() => model.latentDiagnostics(cal, { test: 5 }));
  check("latentDiagnostics() of what is no dataset is refused in words", wrongTest.startsWith("INVALID_OPTION") && /must be a dataset/.test(wrongTest), wrongTest);
  const noReference = await refusal(() => model.latentDiagnostics(none0));
  check("... and without a reference row", noReference.startsWith("TOO_FEW_ROWS") && /at least one/.test(noReference), noReference);
  model.dispose();
  const gone = await refusal(() => model.transform(test));
  check("dispose() ends it", gone.startsWith("STALE_HANDLE"), gone);
  for (const options of [{ numComponents: 0 }, { alpha: 0.49 }, { alpha: "0.75" }, { confidence: 0.5 }, { confidence: 1 }, { numTrials: 1.5 }, { numTrials: 1000001 }, { numTrials: 1e8 }, { seed: -1 }, { useMCD: 1 }]) {
    const text = await refusal(() => pw.robustPca(options));
    check(`${JSON.stringify(options)} is refused by the option's name`, text.startsWith("INVALID_OPTION") && text.includes(Object.keys(options)[0]), text);
  }
  {
    // Of every start of the search only the ten best are kept, so more of them take time and no memory.
    const { memory } = await (await import(new URL("web/pkg/patworks_more.js", root).href)).default(); // (the exports of the module that is loaded)
    const before = memory.buffer.byteLength;
    const many = await pw.robustPca({ numComponents: 10, numTrials: 40000 }).fit(cal);
    many.dispose();
    const more = (memory.buffer.byteLength - before) / 1e6;
    check(`numTrials 40000 with 10 components takes ${more.toFixed(1)} MB more`, more < 5);
  }
  check("a million random directions is the most", pw.robustPca({ numTrials: 1e6 }).numTrials === 1e6 && /from 1 to 1000000/.test(await refusal(() => pw.robustPca({ numTrials: 1e8 }))));
  const named = pw.robustPca({ NumComponents: 3, UseMCD: false, Cutoff: 0.9, RandomState: 4 });
  check("PATworks' names of the options, the old ones too", named.numComponents === 3 && named.useMCD === false && named.confidence === 0.9 && named.seed === 4);
  const few = cal.take([0, 1, 2, 3, 4, 5, 6]);
  const tooMany = await refusal(() => pw.robustPca({ numComponents: 4 }).fit(few));
  check("more components than half the samples are refused in words", tooMany.startsWith("COMPONENTS_UNAVAILABLE patworks:robust:TooManyComponents") && /Use 3 or fewer/.test(tooMany), tooMany);
  const lone = await refusal(() => pw.robustPca({ numComponents: 1 }).fit(cal.take([0])));
  check("one sample is refused", lone.startsWith("TOO_FEW_ROWS patworks:robust:TooFewSamples"), lone);
  // (The mean of 7 or 10 equal numbers is rounded: what is left of them is no component.)
  for (const rows of [5, 7, 10]) for (const alpha of [0.75, 1]) {
    const one = await refusal(() => pw.robustPca({ numComponents: 1, alpha }).fit(datasetOf(Array.from({ length: rows }, () => [0.1, 0.3, 0.7, 1.1, 2.3]))));
    check(`${rows} samples that are one, alpha ${alpha}: refused`, one.startsWith("FIT_FAILED patworks:robust:ZeroRank"), one);
  }
  const same = await refusal(() => pw.robustPca({ numComponents: 1, useMCD: false }).fit(changed(cal, (v, i, j) => cal.X[(i < 35 ? 0 : i) * cal.cols + j])));
  check("35 of 40 samples that are one: refused, and told what helps", same.startsWith("FIT_FAILED patworks:robust:DegenerateSubset") && /larger alpha/.test(same), same);
}

// ---------------------------------------------------------------- robust PLS

const plsReference = json(`${fixtures}robust_pls_reference.json`);
const robustPls = (options) => pw.pipeline(pw.robustPls(options));
const withY = (d, y) => new pw.Dataset({ ...d, y: Float64Array.from(y) });
const column = (rows) => rows.map((row) => row[0]);
const outsideOf = (f, d) => placesOf(d, f.outliers).join();
/** Predictions of a model fitted to `data`, for `rows`. */
const predicted = async (data, rows, ...parts) => {
  const f = await pw.pipeline(...parts).fit(data);
  const { values } = await f.predict(rows);
  f.dispose();
  return values;
};

console.log("\nRobust PLS: PATworks' own tests\n");
for (const { name, X, Y, options, expect, error } of upstream.regressions) {
  if (Y[0].length > 1) continue; // (below)
  const y = column(Y);
  const data = datasetOf(X, y);
  if (error) {
    const said = await refusal(() => robustPls(options).fit(data));
    check(`${name}: refused, ${error}`, said.startsWith(`COMPONENTS_UNAVAILABLE ${error}: `), said);
    continue;
  }
  if (expect.foldIds) {
    // Each fold by itself, whatever else is fitted beside it.
    const ids = Array.from(expect.foldIds, String);
    const cv = await pw.crossValidate(robustPls(options), data, { foldIds: expect.foldIds });
    const own = new Float64Array(data.rows);
    for (const id of new Set(ids)) {
      const [inside, held] = [true, false].map((keep) => ids.flatMap((v, i) => ((v !== id) === keep ? [i] : [])));
      (await predicted(data.take(inside), data.take(held), pw.robustPls(options))).forEach((v, at) => (own[held[at]] = v));
    }
    const at = new Map(cv.predictions.ids.map((id, i) => [id, cv.predictions.values[i]]));
    within(name, apart(data.ids.map((id) => at.get(id)), own), expect.foldTol);
    continue;
  }
  const f = await robustPls(options).fit(data);
  const { details } = f;
  if (expect.coef) within(`${name}: coefficients and intercept`, Math.max(apart(details.coef, expect.coef.flat()), apart([details.intercept], [expect.intercept].flat())), expect.tol);
  if (expect.outliers) {
    check(`${name}: the samples outside`, outsideOf(f, data) === expect.outliers.join(), f.outliers.join());
    const fresh = datasetOf(expect.queries);
    within(`${name}: predictions`, apart((await f.predict(fresh)).values, expect.predictions.flat()), expect.tol);
  }
  const own = await f.diagnostics(data);
  if (expect.distanceTol) within(name, apart(own.response.distance, own.response.residuals.map((r) => Math.abs(r) / Math.sqrt(details.residualVariance))), expect.distanceTol);
  if (expect.divisor) within(name, Math.abs(details.residualVariance / (own.response.residuals.reduce((s, r) => s + r * r, 0) / expect.divisor) - 1), 1e-10);
  if (expect.novelError) {
    const novel = await f.diagnostics(withY(data, y.map((v) => v + expect.novelError)));
    check(name, own.response.distance.every((d) => d === 0) && novel.response.distance.every((d) => d === Infinity) && !novel.response.inliers.some(Boolean));
  }
  if (expect.fitted) check(`${name}: ${expect.fitted} component, and said`, details.numComponentsFitted === expect.fitted && details.terminationReason === expect.termination && f.warnings.some((w) => w.startsWith(`Only ${expect.fitted} of 2 components`)), f.warnings.join(" "));
  if (expect.companion) {
    const queries = datasetOf(expect.companion.queries);
    const seen = withY(queries, (await f.predict(queries)).values.map((v, i) => v + [expect.companion.errors].flat(2)[i]));
    const [alone, together] = [await f.diagnostics(seen.take([0])), await f.diagnostics(seen)];
    check(name, alone.response.distance[0] === Infinity && together.response.distance[0] === Infinity && alone.response.inliers[0] === false && together.response.inliers[0] === false);
  }
}

console.log("\nRobust PLS: the NumPy version of the whole algorithm, with the same subsets\n");
const wrongIn = (d) => withY(d, d.y.map((v, i) => { const at = plsReference.wrong.rows.indexOf(i); return at < 0 ? v : plsReference.wrong.values[at]; }));
const plsDataOf = (name) => {
  const { band } = plsReference;
  if (name === "beer") return [cal, test];
  if (name === "beer with wrong values") return [wrongIn(cal), test];
  const [own, fresh] = [banded(cal, band.rows.calibration), banded(test, band.rows.test)];
  return [name === "beer with both" ? wrongIn(own) : own, fresh];
};
const plsOptionsOf = ({ a, robust, trials, ...others }) => ({ numComponents: a, ...(robust && { robustComponents: robust }), ...(trials && { numTrials: trials }), ...others });
const named = (options) => Object.entries(options).map(([key, value]) => `${key} ${value}`).join(", ");
for (const c of plsReference.cases) {
  if (!c.data.startsWith("beer")) continue; // (two responses: below; no 1600 rows here: tests/robust/pls.rs has them)
  const [data, fresh] = plsDataOf(c.data);
  const options = plsOptionsOf(c.options);
  const f = await robustPls(options).fit(data);
  const m = f.details;
  const kept = Array.from(f.trainingWeights.keys()).filter((i) => f.trainingWeights[i]);
  check(`${c.data}, ${named(options)}: ${c.route}, the same samples in the regression and ${c.outliers.length} outside`, m.route === c.route && m.rank === c.rank && m.jointRank === c.jointRank && m.robustComponentsFitted === c.robustComponents && m.robustSubsetSize === c.h && kept.join() === c.kept.join() && outsideOf(f, data) === c.outliers.join());
  const [own, other] = [await f.diagnostics(data), await f.diagnostics(fresh)];
  const { scores } = await f.transform(fresh);
  const of = (d, e) => [share(d.scores, e.scores.flat()), share(d.predictions, e.predicted.flat()), share(d.scoreDistance, e.sd), share(d.orthogonalDistance, e.od), share(d.response.distance, e.rd)];
  const pick = (rows) => c.variables.flatMap((j) => rows[j]);
  const sds = c.scoreCovariance.map((row, k) => Math.sqrt(row[k])); // (the centre is 0 but for rounding where nothing is trimmed: measured by the scale of the scores)
  within("... limits, coefficients, scores, predictions and distances, of new rows too", Math.max(
    share([m.scoreCutoff, m.orthogonalCutoff, m.responseCutoff], c.limits), share(pick(m.coef.map((v) => [v])), c.coef.flat()), share(pick(m.xRotations), c.rotations.flat()), share(pick(m.xLoadings), c.loadings.flat()),
    share([m.intercept], [c.intercept].flat()), share([...m.scoreCenter, ...sds], [...c.scoreCenter, ...sds]), share(m.scoreCovariance.flat(), c.scoreCovariance.flat()), share([m.residualVariance], c.residualCovariance.flat()),
    share(scores, c.fresh.scores.flat()), ...of(own, c.own), ...of(other, c.fresh)), 1e-9);
  // sampleDiagnostics() and latentDiagnostics() beside NumPy's.
  const both = new pw.Dataset({ ...beer, X: Float64Array.from([...data.X, ...fresh.X]), y: Float64Array.from([...data.y, ...fresh.y]), ids: [...data.ids, ...fresh.ids], roles: [...data.roles, ...fresh.roles], groups: undefined, classes: undefined, sourceRows: Array.from({ length: data.rows + fresh.rows }, (_, i) => i) });
  const table = await f.sampleDiagnostics(both, { confidence: c.map.confidence });
  check("... sampleDiagnostics(): the same place on the outlier maps for every sample", table.rows.every((r, i) => r.archetype === c.map.rows[i][3]));
  const path = await f.latentDiagnostics(undefined, { test: fresh });
  const flatten = (cohort, key) => cohort[key].flatMap((row) => Array.from(row));
  within("... its limits and numbers, and those of latentDiagnostics()", Math.max(
    share([table.limits.scoreDistance, table.limits.orthogonalDistance, table.limits.standardizedResidual], c.map.limits),
    ...["reducedT2", "reducedQ", "standardizedResidual"].map((key, at) => share(table.rows.map((r) => r[key]), c.map.rows.map((row) => row[at]))),
    share(path.qLimit, c.path.own.qLimit), share(path.t2Limit, c.path.own.t2Limit),
    ...[[path.calibration, c.path.own], [path.test, c.path.fresh]].flatMap(([cohort, e]) => [share(flatten(cohort, "q"), e.q.flat()), share(flatten(cohort, "t2"), e.t2.flat())])), 1e-9);
}

console.log("\nRobust PLS of two responses together\n");
{
  const pair = (X, Y, ids = X.map((_, i) => `r${i}`)) => {
    const { y: _, responseName: __, responseUnit: ___, ...rest } = datasetOf(X);
    return new pw.Dataset({ ...rest, ids, Y: Float64Array.from(Y.flat()), responseNames: ["Acid", "Sugar"], responseUnits: ["%", "g/L"] });
  };
  /** ... with the value in place `k` changed. */
  const but = (d, change) => new pw.Dataset({ ...d, Y: d.Y.map(change) });
  const { name, X, Y, options, expect } = upstream.regressions.find((c) => c.name === "two responses");
  {
    const f = await robustPls(options).fit(pair(X, Y));
    const { values, cols } = await f.predict(datasetOf(expect.queries));
    within(`${name}: plsSupportsMultipleResponsesAndCalibrationTransforms, the predictions`, cols === 2 ? apart(values, expect.predictions.flat()) : Infinity, expect.tol);
    const { response } = await f.diagnostics(pair(expect.queries, expect.predictions));
    check("... and a residual for each response of each row", response.residuals.length === 6 && response.distance.length === 3 && response.metrics.map((m) => m.response).join() === "Acid,Sugar");
  }
  const { X: own, Y: known, fresh, freshY } = plsReference.data["two responses"];
  const [data, others] = [pair(own, known), pair(fresh, freshY, fresh.map((_, i) => `t${i}`))];
  const both = new pw.Dataset({ ...pair([...own, ...fresh], [...known, ...freshY], [...data.ids, ...others.ids]), roles: [...data.ids.map(() => "calibration"), ...others.ids.map(() => "test")] });
  for (const c of plsReference.cases.filter((one) => one.data === "two responses")) {
    const options = plsOptionsOf(c.options);
    const f = await robustPls(options).fit(data);
    const m = f.details;
    const kept = Array.from(f.trainingWeights.keys()).filter((i) => f.trainingWeights[i]);
    check(`${named(options)}: ${c.route}, the same samples in the regression and ${c.outliers.length} outside`, m.route === c.route && m.jointRank === c.jointRank && m.robustComponentsFitted === c.robustComponents && m.robustSubsetSize === c.h && kept.join() === c.kept.join() && outsideOf(f, data) === c.outliers.join());
    const [ofOwn, ofFresh] = [await f.diagnostics(data), await f.diagnostics(others)];
    const of = (d, e) => [share(d.scores, e.scores.flat()), share(d.predictions, e.predicted.flat()), share(d.scoreDistance, e.sd), share(d.orthogonalDistance, e.od), share(d.response.distance, e.rd)];
    const turned = own[0].flatMap((_, j) => [0, 1].map((k) => m.coef[k * own[0].length + j])); // (variables x responses)
    within("... limits, coefficients, both covariances, scores, predictions and distances, of new rows too", Math.max(
      share([m.scoreCutoff, m.orthogonalCutoff, m.responseCutoff], c.limits), share(turned, c.coef.flat()), share(m.intercept, c.intercept), share(m.yMean, c.offset), share(m.scoreCovariance.flat(), c.scoreCovariance.flat()), share(m.residualCovariance.flat(), c.residualCovariance.flat()),
      share((await f.predict(others)).values, c.fresh.predicted.flat()), ...of(ofOwn, c.own), ...of(ofFresh, c.fresh)), 1e-9);
    const [first, second] = [await f.sampleDiagnostics(both, { confidence: c.map.confidence }), await f.sampleDiagnostics(both, { confidence: c.map.confidence, response: "Sugar" })];
    check("... sampleDiagnostics() of the first response, which it names: the same place on the outlier maps", first.response === "Acid" && first.rows.every((r, i) => r.archetype === c.map.rows[i][3]));
    within("... its limits and numbers", Math.max(share([first.limits.scoreDistance, first.limits.orthogonalDistance, first.limits.standardizedResidual], c.map.limits), ...["reducedT2", "reducedQ", "standardizedResidual"].map((key, at) => share(first.rows.map((r) => r[key]), c.map.rows.map((row) => row[at])))), 1e-9);
    const sd = Math.sqrt(c.residualCovariance[1][1]);
    const residuals = [...known, ...freshY].map((row, i) => row[1] - [...c.own.predicted, ...c.fresh.predicted][i][1]);
    within("... of the second: its residual over its own robust SD, at the same distances", second.response === "Sugar" && second.rows.every((r, i) => r.t2 === first.rows[i].t2 && r.q === first.rows[i].q) ? share(second.rows.map((r) => r.standardizedResidual), residuals.map((v) => v / sd)) : Infinity, 1e-9);
    const path = await f.latentDiagnostics(undefined, { test: others });
    const flatten = (cohort, key) => cohort[key].flatMap((row) => Array.from(row));
    within("... latentDiagnostics()", Math.max(share(path.qLimit, c.path.own.qLimit), share(path.t2Limit, c.path.own.t2Limit), ...[[path.calibration, c.path.own], [path.test, c.path.fresh]].flatMap(([cohort, e]) => [share(flatten(cohort, "q"), e.q.flat()), share(flatten(cohort, "t2"), e.t2.flat())])), 1e-9);
    // The metrics and R² of each, as evaluate() has them.
    const scored = await pw.evaluate(others, await f.predict(others));
    within("... the metrics of each response, and score(), their mean R², as evaluate()", Math.max(...scored.perResponse.flatMap((one, j) => ["rmse", "mae", "bias", "r2", "slope"].map((key) => Math.abs(ofFresh.response.metrics[j][key] - one[key]))), Math.abs((await f.score(others)) - scored.r2)), 1e-12);
    f.dispose();
  }
  for (const numComponents of [1, 2, 3]) {
    // (Of several responses SIMPLS is a model of its own: pls() has it as algorithm "simpls".)
    within(`nothing trimmed, ${numComponents} components: pw.pls() by SIMPLS`, share(await predicted(data, others, pw.robustPls({ numComponents, alpha: 1 })), await predicted(data, others, pw.pls({ components: numComponents, algorithm: "simpls", scale: false }))), 1e-10);
  }
  // References that are missing, given by name, or not there.
  const f = await robustPls({ numComponents: 3 }).fit(data);
  const whole = await f.diagnostics(others);
  const holes = await f.diagnostics(but(others, (v, k) => (k === 5 ? NaN : v))); // (Sugar of the third row)
  check("diagnostics() of a row that lacks one reference: a residual of the other, no distance, and all else as before", Number.isNaN(holes.response.residuals[5]) && holes.response.residuals.every((v, k) => k === 5 || Object.is(v, whole.response.residuals[k])) && Number.isNaN(holes.response.distance[2]) && holes.response.inliers[2] === null && holes.response.distance.every((v, i) => i === 2 || Object.is(v, whole.response.distance[i])) && holes.response.metrics.map((one) => one.numSamples).join() === "12,11" && Object.is(holes.response.metrics[0].rmse, whole.response.metrics[0].rmse));
  const back = await f.diagnostics(others.response(["Sugar", "Acid"]));
  check("... the responses are found by name", String(back.response.residuals) === String(whole.response.residuals));
  check("... and data without any have none", (await f.diagnostics(but(others, () => NaN))).response === null);
  const alone = await f.diagnostics(others.response("Sugar"));
  check("... with one of the two its residuals, and no distance", Number.isNaN(alone.response.metrics[0].rmse) && String(alone.response.metrics[1].rmse) === String(whole.response.metrics[1].rmse) && alone.response.distance.every(Number.isNaN));
  const says = async (what, run, start) => { const said = await refusal(run); check(what, said.startsWith(start), said); };
  await says("... with others alone they are refused", () => f.diagnostics(new pw.Dataset({ ...others, responseNames: ["Salt", "Fat"] })), "UNKNOWN_RESPONSE patworks:data:UnknownResponse: diagnostics() needs the references of all that the model predicts");
  await says("score() needs every reference", () => f.score(but(others, (v, k) => (k === 5 ? NaN : v))), "NON_FINITE");
  await says("sampleDiagnostics() needs those of every training row", () => f.sampleDiagnostics(but(both, (v, k) => (k === 5 ? NaN : v))), "NON_FINITE: Every training row needs a finite reference value of every response: r2.");
  check("... of any other row it takes what there is", Number.isNaN((await f.sampleDiagnostics(but(both, (v, k) => (k === 161 ? NaN : v)), { response: 1 })).rows[80].residual));
  await says("... and a response that the model does not have", () => f.sampleDiagnostics(both, { response: "Salt" }), "UNKNOWN_RESPONSE");
  await says("a fit needs every reference", () => robustPls({}).fit(but(data, (v, k) => (k === 5 ? NaN : v))), "NON_FINITE MATLAB:validators:mustBeFinite: robustPls() needs a finite reference value of every response, and these rows lack one: r2.");
  // The warning about the range names the response.
  const blanks = await robustPls({ numComponents: 2 }).fit(but(data, (v, k) => (k % 2 && k > 135 ? 40 + v : v)));
  check("a warning about the range of one response begins with its name", blanks.warnings.some((text) => text.startsWith('"Sugar": ')) && !blanks.warnings.some((text) => /^\d+ of 80 calibration samples has? /.test(text)), blanks.warnings.join(" | "));
  // Folds and a search: each fold by hand.
  const template = pw.pipeline(pw.meanCenter(), pw.robustPls({ numComponents: 2, seed: 4 }));
  const foldIds = data.ids.map((_, i) => i % 4);
  const cv = await pw.crossValidate(template, data, { foldIds });
  const byHand = new Float64Array(160);
  for (let fold = 0; fold < 4; fold++) {
    const [inside, held] = [false, true].map((own) => [...foldIds.keys()].filter((i) => (foldIds[i] === fold) === own));
    const { values } = await (await template.fit(data.take(inside))).predict(data.take(held));
    held.forEach((row, k) => byHand.set(values.subarray(2 * k, 2 * k + 2), 2 * row));
  }
  check("crossValidate() = a fit by hand in every fold, bit for bit", String(cv.predictions.values) === String(byHand) && cv.rmsePerResponse.length === 2);
  const search = await pw.gridSearch(({ numComponents }) => pw.pipeline(pw.meanCenter(), pw.robustPls({ numComponents, seed: 4 })), { numComponents: [1, 2, 3] }, data, { foldIds, scoring: "r2" });
  check("gridSearch() scores the mean R² of both", Math.abs(search.results[1].score - (await pw.crossValidate(template, data, { foldIds, scoring: "r2" })).score) < 1e-12 && search.bestEstimator.responseNames.join() === "Acid,Sugar");
}

console.log("\nRobust PLS with nothing trimmed: ordinary PLS\n");
for (const numComponents of [1, 2, 4, 6]) {
  const plain = pw.pls({ components: numComponents });
  within(`${numComponents} components: the predictions of pw.pls()`, apart(await predicted(cal, test, pw.robustPls({ numComponents, alpha: 1 })), await predicted(cal, test, plain)), 1e-9);
  within("... and after SNV", apart(await predicted(cal, test, pw.snv(), pw.robustPls({ numComponents, alpha: 1 })), await predicted(cal, test, pw.snv(), plain)), 1e-8);
}

console.log("\nRobust PLS: planted samples, what it costs, shifted and reordered data, other seeds\n");
{
  const errorOf = (values) => Math.sqrt(values.reduce((s, v, i) => s + (v - test.y[i]) ** 2, 0) / test.rows);
  const count = (d, rows, f) => rows.filter((i) => f.outliers.includes(d.ids[i])).length;
  // In the part of the spectrum that carries the extract, where a wrong value of 3 stands out.
  const part = (d) => pw.preprocess(d, [pw.selectFeatures({ features: Array.from(d.axis.keys()).filter((j) => d.axis[j] >= 1100 && d.axis[j] <= 1328) })]);
  const [clean, fresh] = [part(cal), part(test)];
  const { wrong: { rows: wrong }, band: { rows: { calibration: bad } } } = plsReference;
  const misread = (d) => withY(d, d.y.map((v, i) => (wrong.includes(i) ? v + (wrong.indexOf(i) % 2 ? -3 : 3) : v)));
  const spoilt = (d) => changed(d, (v, i, j) => (bad.includes(i) ? v + 0.05 * Math.exp(-(((d.axis[j] - 1200) / 20) ** 2)) : v));
  const least = errorOf(await predicted(clean, fresh, pw.pls({ components: 2 })));
  for (const [name, d, planted] of [["4 wrong reference values", misread(clean), wrong], ["a band in 5 spectra", spoilt(clean), bad], ["both", misread(spoilt(clean)), [...wrong, ...bad]]]) {
    const [robust, plain] = [await robustPls({ numComponents: 2 }).fit(d), await robustPls({ numComponents: 2, alpha: 1 }).fit(d)];
    const found = [robust, plain].map((f) => count(d, planted, f));
    const errors = [errorOf((await robust.predict(fresh)).values), errorOf((await plain.predict(fresh)).values)];
    check(`${name} at 1100 to 1328 nm, 2 components: all ${planted.length} outside and ${robust.outliers.length - found[0]} others, with nothing trimmed ${found[1]}; RMSEP ${errors[0].toFixed(3)} and ${errors[1].toFixed(3)}, ${least.toFixed(3)} by pw.pls() without them`, found[0] === planted.length && found[1] < planted.length && errors[0] < 0.8 * errors[1], `${found}; ${errors}`);
  }
  {
    // The same wrong values in whole spectra: it misses them, and predicts worse than PLS on the same data.
    const bad = misread(cal);
    const [ratios, wholes] = [[], []];
    for (const [name, steps, numComponents] of [["as measured", [], 2], ["as measured", [], 3], ["as measured", [], 4], ["after SNV", [pw.snv()], 4]]) {
      const f = await pw.pipeline(...steps, pw.robustPls({ numComponents })).fit(bad);
      const found = count(bad, wrong, f);
      const errors = [errorOf((await f.predict(test)).values), errorOf(await predicted(bad, test, ...steps, pw.pls({ components: numComponents }))), errorOf(await predicted(bad, test, ...steps, pw.huberPls({ components: numComponents })))];
      const row = `| ${name}, ${numComponents} components | ${found} | ${f.outliers.length - found} | ${errors.map((v) => v.toFixed(2)).join(" | ")} |`;
      check(`whole spectra ${name}, 4 wrong reference values, ${numComponents} components: ${found} found, RMSEP ${errors.map((v) => v.toFixed(3)).join(", ")} by robust PLS, pw.pls() and pw.huberPls()`, found < 2 && errors[0] > 1.5 * errors[1] && errors[2] < 1.2 * errors[1]);
      written(row);
      if (!steps.length) (ratios.push(errors[0] / errors[1]), wholes.push(found));
    }
    written(`on those of the beers it found ${Math.min(...wholes)} or ${Math.max(...wholes)} of the same 4 wrong values, with ${Math.min(...ratios).toFixed(1)} to ${Math.max(...ratios).toFixed(1)} times the error of PLS`, "docs/library/robust.md");
    const all = [];
    for (const steps of [[], [pw.snv()]]) for (const numComponents of [2, 3, 4]) {
      const f = await pw.pipeline(...steps, pw.robustPls({ numComponents, numTrials: 780 })).fit(bad);
      const errors = [errorOf((await f.predict(test)).values), errorOf(await predicted(bad, test, ...steps, pw.pls({ components: numComponents }))), errorOf(await predicted(bad, test, ...steps, pw.huberPls({ components: numComponents })))];
      all.push([count(bad, wrong, f), errors[0] > Math.max(errors[1], errors[2])]);
    }
    const [fewest, most] = [Math.min, Math.max].map((of) => of(...all.map(([found]) => found)));
    check(`... with every pair of samples ${fewest} to ${most} of the 4 are found in six such fits, and both others predict better every time`, all.every(([, worse]) => worse) && most < 4);
    written(`With every pair of samples it finds ${fewest} to ${most} of the 4 and still predicts worse than both.`);
  }
  {
    // The unit of the references alone: another fit, where pw.pls() gives the same.
    const fits = [];
    for (const by of [1, 0.01]) {
      const d = withY(cal, cal.y.map((v) => v * by));
      const f = await robustPls({ numComponents: 3, numTrials: 780 }).fit(d);
      const back = (values) => errorOf(values.map((v) => v / by));
      fits.push({ outside: placesOf(d, f.outliers), robust: back((await f.predict(test)).values), plain: back(await predicted(d, test, pw.pls({ components: 3 }))) });
    }
    const [percent, fraction] = fits;
    const same = percent.outside.filter((i) => fraction.outside.includes(i)).length;
    check(`the references as a fraction and not in %: ${percent.outside.length} and ${fraction.outside.length} outside, ${same} the same, RMSEP ${percent.robust.toFixed(3)} and ${fraction.robust.toFixed(3)} %; pw.pls() ${percent.plain.toFixed(3)} both times`, same < percent.outside.length && Math.abs(percent.robust - fraction.robust) > 0.1 && Math.abs(percent.plain - fraction.plain) < 1e-9);
    written(`${percent.outside.length} samples lie outside with the extract in % and ${fraction.outside.length} with it as a fraction, ${same} of them the same, and the RMSEP is ${percent.robust.toFixed(2)} and ${fraction.robust.toFixed(2)} %; \`pw.pls()\` has ${percent.plain.toFixed(2)} both times.`);
    written("so another unit of the reference values (% or fraction) puts other samples outside", "docs/library/robust.md");
  }
  // What it costs: the weakest and the strongest beers do not agree with the others on whole spectra, and without them no PLS predicts such beers.
  const f = await pw.pipeline(pw.snv(), pw.robustPls({ numComponents: 4 })).fit(cal);
  const inside = cal.take([...cal.ids.keys()].filter((i) => f.inliers[i]));
  const errors = [(await f.predict(test)).values, await predicted(inside, test, pw.snv(), pw.pls({ components: 4 })), await predicted(cal, test, pw.snv(), pw.pls({ components: 4 }))].map(errorOf);
  check(`whole spectra after SNV, 4 components, nothing planted: ${f.outliers.length} outside, among them the weakest and the strongest beer; RMSEP ${errors[0].toFixed(3)}, pw.pls() on the ${inside.rows} others ${errors[1].toFixed(3)}, on all ${errors[2].toFixed(3)}`, [0, 39].every((i) => f.outliers.includes(cal.ids[i])) && Math.abs(errors[0] - errors[1]) < 0.2 && errors[0] > 2 * errors[2], errors.join(", "));
  // Good samples only, as for robust PCA.
  const [twenty] = await goodSamples("robust PLS", 54321, [40, 5, true], [[0.1, 0.18], [0.06, 0.12], [0.03, 0.07]], (d, options) => robustPls(options).fit(d));
  written(`of 20 good ones ${twenty[0]} % lay outside with 2 components, ${twenty[1]} % with 5`, "docs/library/robust.md");
  const [data] = plsDataOf("beer with both");
  const options = { numComponents: 3 };
  const base = await robustPls(options).fit(data);
  const p = data.cols;
  for (const [what, other, add] of [
    ["a line added to every spectrum and 100 to every reference", withY(changed(data, (v, i, j) => v + 0.5 - j / 300), data.y.map((v) => v + 100)), 100],
    ["the variables in another order", changed(data, (v, i, j) => data.X[(i + 1) * p - 1 - j]), 0],
  ]) {
    const f = await robustPls(options).fit(other);
    check(`${what}: the same samples outside and in the regression`, f.outliers.join() === base.outliers.join() && f.trainingWeights.join() === base.trainingWeights.join());
    within(`${what}: the same distances, limits and predictions`, Math.max(...["scoreDistance", "orthogonalDistance", "responseDistance"].map((key) => share(f.details[key], base.details[key])), Math.abs(f.details.orthogonalCutoff / base.details.orthogonalCutoff - 1), apart((await f.predict(other)).values.map((v) => v - add), (await base.predict(data)).values)), 1e-9);
  }
  for (const { data: name, a, outliers, predicted: values } of plsReference.seeds) {
    const [d, fresh] = plsDataOf(name);
    let [same, worst] = [0, 0];
    for (const [seed, expected] of outliers.entries()) {
      const f = await robustPls({ numComponents: a, seed }).fit(d);
      same += outsideOf(f, d) === expected.join();
      worst = Math.max(worst, apart((await f.predict(fresh)).values, values[seed].flat()));
    }
    const spread = values[0].map((_, i) => { const at = values.map((v) => [v[i]].flat()[0]); return Math.max(...at) - Math.min(...at); });
    check(`${name}, ${a} components, seeds 0 to 9: ${new Set(outliers.map(String)).size} sets of samples outside, predictions up to ${Math.max(...spread).toFixed(3)} apart, NumPy's for every seed`, same === outliers.length && worst < 1e-9, `${same} of ${outliers.length}, ${worst.toExponential(1)}`);
  }
}

// (Two responses: the search also sees the second, and keeps other samples; untrimmed, the model is that of one.)
await model("RobustPLS", pw.robustPls, { data: cal, settings: [{ numComponents: 2 }, { numComponents: 3, alpha: 0.6, seed: 5 }, { numComponents: 1, robustComponents: 2 }], twice: { numComponents: 2, alpha: 1 } });

console.log("\nWhat a fitted robust PLS gives, and what is refused\n");
{
  const fitted = await pw.pipeline(pw.snv(), pw.robustPls({ numComponents: 3 })).fit(cal);
  const table = await fitted.sampleDiagnostics(beer, { confidence: 0.975 });
  const { details } = fitted;
  check("sampleDiagnostics() at the confidence of the model: its own limits, and its own distances of the calibration samples", Math.abs(table.limits.scoreDistance / details.scoreCutoff - 1) < 1e-12 && Math.abs(table.limits.orthogonalDistance / details.orthogonalCutoff - 1) < 1e-10 && table.rows.filter((r) => r.training).every((r, i) => Math.abs(r.scoreDistance - details.scoreDistance[i]) < 1e-9 && Math.abs(r.orthogonalDistance - details.orthogonalDistance[i]) < 1e-9 * details.orthogonalCutoff + 1e-12));
  check("... T² and Q are the squares of the distances, and what belongs to least squares is NaN", table.modelKind === "robustpls" && table.rows.every((r) => Math.abs(r.t2 / r.scoreDistance ** 2 - 1) < 1e-12 && Math.abs(r.q / r.orthogonalDistance ** 2 - 1) < 1e-12 && [r.leverage, r.cooksDistance, r.studentizedResidual, r.normalizedCooksD, r.absStudentizedY].every(Number.isNaN)) && Number.isNaN(table.limits.cooksDistance));
  check("... a calibration sample is outside where the fit says so", table.rows.filter((r) => r.training && (r.orthogonalDistance > table.limits.orthogonalDistance || Math.abs(r.standardizedResidual) > table.limits.standardizedResidual)).map((r) => r.id).join() === fitted.outliers.join());
  const shuffled = beer.take(Array.from({ length: beer.rows }, (_, i) => (i % 2 ? beer.rows - 1 - ((i - 1) >> 1) : i >> 1)));
  const again = await fitted.sampleDiagnostics(shuffled.select([...test.ids, ...cal.ids]), { trainingRows: cal.ids, confidence: 0.975 });
  check("... rows in any place are found by their ids", again.rows.length === beer.rows && again.rows.every((r) => { const s = table.rows.find((t) => t.id === r.id); return s.t2 === r.t2 && s.q === r.q && s.archetype === r.archetype && s.training === r.training; }));
  const unknown = await fitted.sampleDiagnostics(new pw.Dataset({ ...beer, y: beer.y.map((v, i) => (beer.roles[i] === "calibration" ? v : NaN)) }));
  check("... a new sample without a reference is placed by its spectrum", unknown.rows.every((r) => r.training || (Number.isNaN(r.standardizedResidual) && ["inlier", "good-leverage", "spectral-residual"].includes(r.archetype))));
  const wrongRows = await refusal(() => fitted.sampleDiagnostics(beer, { trainingRows: test.ids }));
  check("... training rows that are not the calibration are refused", wrongRows.startsWith("NOT_CALIBRATION"), wrongRows);
  const refit = await refusal(() => fitted.sampleDiagnostics(beer, { method: "refit" }));
  check("... an option it does not have is refused", refit.startsWith("INVALID_OPTION"), refit);
  const path = await fitted.latentDiagnostics(undefined, { test });
  const d = await fitted.diagnostics(test);
  check("latentDiagnostics() ends at the squares of the distances", path.kind === "robust-pls" && path.componentLabel === "LV" && path.components.join() === "1,2,3" && path.test.ids.join() === test.ids.join() && path.test.t2.every((row, i) => Math.abs(row[2] / d.scoreDistance[i] ** 2 - 1) < 1e-9) && path.test.q.every((row, i) => Math.abs(row[2] / d.orthogonalDistance[i] ** 2 - 1) < 1e-9) && path.validation === null);
  const few = await fitted.latentDiagnostics(cal, { components: [2], confidence: 0.9 });
  check("... for the counts, the reference and the confidence asked for", few.components.join() === "2" && few.calibration.q.every((row, i) => row[0] === path.calibration.q[i][1]) && few.qLimit[0] < path.qLimit[1]);
  const partial = await fitted.diagnostics(new pw.Dataset({ ...test, y: test.y.map((v, i) => (i === 2 ? NaN : v)) }));
  check("diagnostics() of rows without a reference: NaN and null there, metrics of the others", Number.isNaN(partial.response.distance[2]) && partial.response.inliers[2] === null && partial.response.inliers[1] === d.response.inliers[1] && partial.response.metrics.numSamples === test.rows - 1 && partial.predictions[2] === d.predictions[2]);
  const scored = await pw.evaluate(test, await fitted.predict(test));
  within("... its RMSE and R² are those of pw.evaluate(), and R² is score()", Math.max(Math.abs(d.response.metrics.rmse - scored.rmse), Math.abs(d.response.metrics.r2 - scored.r2), Math.abs((await fitted.score(test)) - scored.r2)), 1e-12);
  const { scores, columns, names } = await fitted.transform(test);
  const [back, rebuilt] = [await fitted.inverseTransform(scores), await fitted.reconstruct(test)];
  check("transform(), inverseTransform() and reconstruct() belong together", columns === 3 && names.join() === "rsimpls0,rsimpls1,rsimpls2" && apart(back.X, rebuilt.X) === 0 && apart(rebuilt.X, d.reconstruction) < 1e-12);
  const tooWide = await refusal(() => fitted.inverseTransform([[1, 2, 3, 4]]));
  check("... no more scores than components", tooWide.startsWith("SHAPE_MISMATCH patworks:regression:ScoreSize"), tooWide);
  const whole = await refusal(async () => fitted.inverseTransform(await fitted.transform(test)));
  check("... nor all that transform() gave", whole.startsWith("INVALID_OPTION") && whole.includes("inverseTransform(t.scores, t.columns)"), whole);
  const none = cal.take([]);
  const emptied = await Promise.all([fitted.diagnostics(none), fitted.transform(none), fitted.reconstruct(none)]).then(([d, t, r]) => [d.ids, d.predictions, d.scores, d.residuals, d.response ?? [], t.scores, r.X].map((list) => list.length).join() + r.rows, (error) => `${error.code}: ${error.message}`);
  check("diagnostics(), transform() and reconstruct() of a dataset without rows give none", emptied === "0,0,0,0,0,0,00", emptied);
  const noScore = await fitted.score(none).catch((error) => `${error.code}: ${error.message}`);
  check("... and score() no number, as that of pls()", Number.isNaN(noScore), noScore);
  for (const [what, run] of [
    ["sampleDiagnostics() without data", () => fitted.sampleDiagnostics()], ["diagnostics() without data", () => fitted.diagnostics()], ["transform() without data", () => fitted.transform()], ["reconstruct() without data", () => fitted.reconstruct()], ["score() without data", () => fitted.score()],
    ["latentDiagnostics() with a number as test", () => fitted.latentDiagnostics(cal, { test: 5 })], ["latentDiagnostics() with null as validation", () => fitted.latentDiagnostics(cal, { validation: null })], ["latentDiagnostics() of a list", () => fitted.latentDiagnostics([1, 2])],
  ]) {
    const said = await refusal(run);
    check(`${what}: refused in words`, said.startsWith("INVALID_OPTION") && /must be a dataset/.test(said), said);
  }
  fitted.dispose();
  for (const [what, run] of [["predict()", () => fitted.predict(test)], ["latentDiagnostics()", () => fitted.latentDiagnostics()], ["inverseTransform()", () => fitted.inverseTransform([[1, 2, 3]])]]) {
    const gone = await refusal(run);
    check(`after dispose() ${what} says so`, gone.startsWith("STALE_HANDLE"), gone);
  }
  const robustPca = await pw.robustPca({ numComponents: 3 }).fit(cal);
  const [along, ends] = [await robustPca.latentDiagnostics(undefined, { test }), await robustPca.diagnostics(test)];
  check("latentDiagnostics() of robust PCA ends at the squares of its distances", along.kind === "robust-pca" && along.componentLabel === "PC" && along.test.t2.every((row, i) => Math.abs(row[2] / ends.scoreDistance[i] ** 2 - 1) < 1e-9) && along.test.q.every((row, i) => Math.abs(row[2] / ends.orthogonalDistance[i] ** 2 - 1) < 1e-9));
  for (const options of [{ numComponents: 0 }, { robustComponents: 0 }, { robustComponents: 2.5 }, { alpha: 0.49 }, { confidence: 1 }, { numTrials: 0 }, { numTrials: 5e9 }, { seed: 0.5 }, { useMCD: true }]) {
    const text = await refusal(() => pw.robustPls(options));
    check(`${JSON.stringify(options)} is refused by the option's name`, text.startsWith("INVALID_OPTION") && text.includes(Object.keys(options)[0]), text);
  }
  const given = pw.robustPls({ NumComponents: 3, RobustComponents: 4, Cutoff: 0.9, RandomState: 4 });
  check("PATworks' names of the options, the old ones too", given.numComponents === 3 && given.robustComponents === 4 && given.confidence === 0.9 && given.seed === 4);
  const say = async (what, code, data, options, words) => {
    const said = await refusal(() => robustPls(options).fit(data));
    check(`${what}: refused, and told what helps`, said.startsWith(code) && words.test(said), said);
  };
  await say("three samples", "TOO_FEW_ROWS patworks:robust:TooFewSamples", cal.take([0, 1, 2]), { numComponents: 1 }, /at least four/);
  await say("four components of seven samples", "COMPONENTS_UNAVAILABLE patworks:robust:TooManyComponents", cal.take([0, 1, 2, 3, 4, 5, 6]), { numComponents: 4 }, /or fewer/);
  await say("fewer robust components than components", "COMPONENTS_UNAVAILABLE patworks:robust:TooManyComponents", cal, { numComponents: 3, robustComponents: 2 }, /robustComponents/);
  // Blanks beside spiked samples: 30 + 10 agree in nothing but the blanks.
  const spiked = (blanks, others, blank = () => 0) => {
    let state = 77;
    const uniform = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
    const y = [...Array.from({ length: blanks }, () => blank(normal)), ...Array.from({ length: others }, (_, i) => 5 + 5 * i)];
    return datasetOf(y.map((c) => {
      const [water, slope] = [1 + 0.05 * normal(), 0.05 * normal()];
      return Array.from({ length: 80 }, (_, j) => water * Math.exp(-(((j - 30) / 12) ** 2)) + (slope * j) / 80 + 0.01 * c * Math.exp(-(((j - 55) / 6) ** 2)) + 0.0005 * normal());
    }), y);
  };
  for (const [blanks, others] of [[30, 10], [32, 8], [40, 10]]) await say(`${blanks} blanks and ${others} spiked samples`, "FIT_FAILED patworks:robust:NoPredictiveCovariance", spiked(blanks, others), { numComponents: 2 }, new RegExp(`The \\d+ of ${blanks + others} samples .* all have the reference value 0: .*larger alpha`));
  const everyFold = await refusal(() => pw.crossValidate(robustPls({ numComponents: 2 }), spiked(30, 10), { folds: 5 }));
  check("... in crossValidate() too, where every fold would have predicted 0", everyFold.startsWith("FIT_FAILED patworks:robust:NoPredictiveCovariance"), everyFold);
  {
    const data = spiked(30, 10);
    const f = await robustPls({ numComponents: 2, alpha: 0.9 }).fit(data);
    const { values } = await f.predict(data);
    check("... and with the larger alpha it says (0.9) the strongest is predicted near its 50", Math.abs(values[39] - 50) < 5, values[39]);
    // Blanks that were measured, 0 to within 0.01: no value is the same, and the fit is as useless. It is said.
    const measured = await robustPls({ numComponents: 2 }).fit(spiked(30, 10, (normal) => 0.01 * normal()));
    check("blanks that differ a little: the fit warns that the spiked samples lie beyond the references it rests on", measured.warnings.some((w) => Number(/^(\d+) of 40 calibration samples have reference values outside .* the range of the samples that the final regression rests on/.exec(w)?.[1]) >= 10), measured.warnings.join(" / "));
    // Fewer than a tenth of the samples spiked, or fewer than three: there the samples beyond tell by how far out they lie.
    const outside = (fitted) => fitted.warnings.filter((w) => /outside .* the range of the samples that the final regression rests on/.test(w));
    for (const [blanks, others] of [[57, 3], [38, 2], [19, 1]]) {
      const few = await robustPls({ numComponents: 2 }).fit(spiked(blanks, others, (normal) => 0.01 * normal()));
      const [said = ""] = outside(few);
      const count = Number(/^\d+/.exec(said)?.[0]);
      check(`${others} spiked beside ${blanks} blanks that differ a little: it warns too`, count >= others && count < Math.max(3, (blanks + others) / 10) && said.includes(count === 1 ? "has a reference value outside" : "have reference values outside") && said.includes(count === 1 ? "If it is right" : "If they are right"), few.warnings.join(" / "));
    }
    // One reference typed ten times too large looks the same: it is left out, and the warning says first to check it, by name.
    const typed = await pw.pipeline(pw.selectRange({ start: 1100, end: 1328 }), pw.robustPls({ numComponents: 2 })).fit(withY(cal, cal.y.map((v, i) => (i === 7 ? 10 * v : v))));
    check("one reference ten times too large: left out, and the warning names it first, to check before models are compared", typed.outliers.includes(cal.ids[7]) && outside(typed).some((w) => new RegExp(`Check (it|them) first \\(${cal.ids[7]}\\b[^)]*\\): a wrong value is rightly left out\\. If `).test(w)), typed.warnings.join(" / "));
    const many = outside(await robustPls({ numComponents: 2 }).fit(spiked(30, 10, (normal) => 0.01 * normal()))).join();
    check("... and of many it names five", /Check them first \((?:[^,)]+, ){5}…\): a wrong value/.test(many), many);
    const wrong = await pw.pipeline(pw.selectRange({ start: 1100, end: 1328 }), pw.robustPls({ numComponents: 2 })).fit(withY(cal, cal.y.map((v, i) => (i === 7 ? 1.6 * v : v))));
    check("... but not for one beer whose reference is wrong by a half and is left out", wrong.outliers.includes(cal.ids[7]) && !outside(wrong).length, `${wrong.outliers} / ${wrong.warnings.join(" / ")}`);
    const clean = await pw.pipeline(pw.selectRange({ start: 1100, end: 1328 }), pw.robustPls({ numComponents: 2 })).fit(cal);
    check("... and the beers at 1100 to 1328 nm have no such warning", !clean.warnings.some((w) => /have reference values outside/.test(w)), clean.warnings.join(" / "));
  }
  for (const [rows, numComponents, taken] of [[40, 2, 10], [40, 11, 12], [12, 2, 6], [12, 6, 6]]) {
    const { details } = await robustPls({ numComponents }).fit(cal.take(Array.from({ length: rows }, (_, i) => i)));
    check(`robustComponents left out: ${taken} for ${numComponents} components of ${rows} samples`, details.robustComponentsFitted === taken, details.robustComponentsFitted);
  }
  written("Left out: 10, or numComponents plus the number of responses if that is more, but at most as many as the data have and half the number of samples.", "docs/library/robust.md");
  check("README.md has both in the section of their family, among those that the third module holds", /holds the families of methods added from wave 12 on/.test(documents["README.md"]) && ["pw.robustPca(", "pw.robustPls("].every((name) => documents["README.md"].split("<!-- ---- robust -->")[1].split("<!-- ---- explain -->")[0].includes(name)));
  check("README.md has robustPls() among the families of the third module", /## The families from wave 12 on[^]*?robustPls\(/.test(documents["README.md"]));
  for (const [what, value, named] of [["0.1 + 0.2", 0.1 + 0.2, "0.3"], ["a third", 1 / 3, "0.333333333333"], ["1234567.25", 1234567.25, "1234567.25"], ["2.5e-9", 2.5e-9, "2.5e-9"]]) {
    await say(`three quarters of the references ${what}: named as ${named}`, "FIT_FAILED patworks:robust:NoPredictiveCovariance", spiked(30, 10, () => value), { numComponents: 2 }, new RegExp(`all have the reference value ${named}: it would predict ${named} for every sample`));
  }
  await say("one reference value for all", "FIT_FAILED patworks:robust:NoPredictiveCovariance", withY(cal, cal.y.map(() => 12)), { numComponents: 2 }, /./);
}

finish("Robust PCA and robust PLS checks passed.");
