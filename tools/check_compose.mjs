#!/usr/bin/env node
// ColumnTransformer, FeatureUnion, PCA and band features as pipeline steps,
// through the public API (web/patworks.js) and the built WebAssembly modules:
//   - PATworks' own cases (EcosystemCompanionTest and others, scikit-learn
//     values; crates/patworks-core/tests/fixtures/compose_patworks.json), with
//     its tolerances, names and error ids;
//   - cross-validations of six pipelines on beer against NumPy
//     (tools/make_compose_reference.py -> compose_reference.json);
//   - every fold against its parts fitted by hand (difference 0), and every
//     route that searches or resamples against crossValidate;
//   - equalities that hold without a reference: PCA(k) then MLR is PCR(k);
//   - no leakage: a held-out row moves no other row of its fold, with a
//     control that must fail;
//   - names, columns and wavelengths of the features, every accessor of a
//     fitted pipeline, recipes, and what is refused.
//
//   node tools/check_compose.mjs
//
// Exits non-zero on any failure. Every step in a branch before every route is
// tools/check_contract.mjs's work.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const upstream = fixture("compose_patworks.json");
const reference = fixture("compose_reference.json");
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");
const test = beer.role("test");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}\n`);
/** Largest absolute difference; Infinity when a length or a NaN differs. */
const apart = (a, b) => (a.length !== b.length ? Infinity : Array.from(a).reduce((w, v, i) => (Object.is(v, b[i]) || v === b[i] ? w : Number.isNaN(v - b[i]) ? Infinity : Math.max(w, Math.abs(v - b[i]))), 0));
/** The same, relative to the larger of the value and 1. */
const relative = (a, b) => (a.length !== b.length ? Infinity : Array.from(a).reduce((w, v, i) => Math.max(w, Math.abs(v - b[i]) / Math.max(1, Math.abs(b[i]))), 0));
const within = (what, w, limit) => check(`${what}: max difference ${w.toExponential(2)} (limit ${limit.toExponential(0)})`, w <= limit);
/** `run` fails with this code and, when given, this PATworks id and these words. */
const refused = async (what, run, code, id = null, words = null) => {
  let error = null;
  try {
    await run();
  } catch (e) {
    error = e;
  }
  const ok = error?.code === code && (id === null || error.details?.id === id || error.message.includes(id)) && (words === null || words.test(error.message));
  check(`refused: ${what}${id ? ` (${id})` : ""}`, ok, error ? `${error.code}: ${error.message}` : "it ran");
};
const P = pw.pipeline;
const pls = (components = 3) => pw.pls({ components });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------ PATworks' cases

section("PATworks' cases (scikit-learn values)");
const small = (X, axis = [100, 200, 300, 400, 500, 600]) =>
  new pw.Dataset({
    name: "small", X: Float64Array.from(X.flat()), y: Float64Array.from(X, (row) => row[0] - row[1]), axis: Float64Array.from(axis), axisName: "x", axisUnit: "nm", responseName: "y", responseUnit: "",
    ids: X.map((_, i) => `s${i}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i),
  });
const [S, Snew] = [small(upstream.X), small(upstream.XTest)];
const columnsCase = () =>
  pw.columnTransformer(
    [
      ["center", pw.standardScale({ withStd: false }), [0, 2, 4]],
      ["limits", pw.minMaxScale({ featureRange: [-1, 1] }), [1, 3]],
    ],
    { remainder: "passthrough" },
  );
{
  const f = await pw.fitSteps([columnsCase()], S);
  const out = await f.transform(Snew);
  within("columnTransformer: the branches' columns", apart(out.X, upstream.columns.transformed.flat()), upstream.columns.absTol);
  check(`its names: ${upstream.columns.names.join(", ")}`, same(f.features.map((v) => v.name), upstream.columns.names));
  check("its features name the branch, the column of the data and its wavelength", same(f.features.map((v) => [v.branch, v.column, v.axis]), [["center", 0, 100], ["center", 2, 300], ["center", 4, 500], ["limits", 1, 200], ["limits", 3, 400], ["remainder", 5, 600]]), JSON.stringify(f.features));
  f.dispose();
  const behind = await P(columnsCase(), pw.meanCenter(), pls(1)).fit(S);
  check("a step behind keeps names, columns and wavelengths", same(behind.features.map((v) => v.name), upstream.columns.names) && same(Array.from(behind.outputAxis), [100, 300, 500, 200, 400, 600]) && behind.keptColumns === null);
  behind.dispose();
}
{
  const f = await pw.fitSteps([pw.featureUnion([["standard", pw.standardScale()], ["limits", pw.minMaxScale()]])], S);
  const out = await f.transform(Snew);
  within("featureUnion: 12 features", apart(out.X, upstream.union.transformed.flat()), upstream.union.absTol);
  check("its names", same(f.features.map((v) => v.name), upstream.union.names), f.features.map((v) => v.name).join());
  f.dispose();
}
for (const c of upstream.pcaCases) {
  const f = await pw.fitSteps([pw.pca({ numComponents: 3, solver: c.solver, whiten: c.whiten })], S);
  const out = await f.transform(Snew);
  within(`pca() as a step, ${c.solver}${c.whiten ? ", whitened" : ""}: the scores`, apart(out.X, c.transformed.flat()), upstream.pcaTol.scores);
  check("its features: pca0, pca1, pca2, of no column and no wavelength", same(f.features, [0, 1, 2].map((k) => ({ name: `pca${k}`, branch: null, column: null, axis: null }))), JSON.stringify(f.features));
  f.dispose();
}
{
  const f = await pw.fitSteps([pw.pca({ numComponents: 0.95 })], S);
  check(`pca({ numComponents: 0.95 }) keeps ${upstream.fractionCount} components`, f.features.length === upstream.fractionCount);
  f.dispose();
  const mixed = await P(pw.columnTransformer([["latent", pw.pca({ numComponents: 2 }), [0, 1, 2]], ["raw", "passthrough", [3, 4, 5]]]), pls(1)).fit(S);
  check("scores beside columns: names of both, and no axis", same(mixed.features.map((v) => v.name), ["latent__pca0", "latent__pca1", "raw__x3", "raw__x4", "raw__x5"]) && mixed.outputAxis === null && same([mixed.features[1].column, mixed.features[3].column, mixed.features[3].axis], [null, 4, 500]), JSON.stringify([mixed.outputAxis, mixed.features]));
  mixed.dispose();
  const named = await P(columnsCase(), pw.columnTransformer([["one", "passthrough", ["limits__x3", "center__x0"]]], { prefixFeatureNames: false }), pls(1)).fit(S);
  check("a composite behind another chooses its columns by name", same(named.features.map((v) => v.name), ["limits__x3", "center__x0"]), JSON.stringify(named.features));
  named.dispose();
  // passthroughAndDropBranchesRemainValidNativePreprocessing.
  const five = pw.columnTransformer([["keep", "passthrough", [0, 1, 2, 3, 4]], ["out", "drop", [5]]]);
  const options = { numBootstraps: 50, seed: 3 };
  const [a, b] = [await pw.bootstrapPCA({ components: 2, steps: [five] }, S, options), await pw.bootstrapPCA({ components: 2, steps: [pw.selectFeatures({ features: [0, 1, 2, 3, 4] })] }, S, options)];
  check("bootstrapPCA behind passthrough and drop is that of the five columns, bit for bit", a.quantities.length > 0 && same(a.quantities.map((q) => a[q]), b.quantities.map((q) => b[q])));
  check("... with the features' names", same(a.featureNames, ["keep__x0", "keep__x1", "keep__x2", "keep__x3", "keep__x4"]), JSON.stringify(a.featureNames));
}

// ------------------------------------------------------------ NumPy

section("Cross-validation on beer against NumPy");
const cut = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);
const bands = () => pw.spectralBandFeatures({ bands: [[1130, 1250.5], [1350.25, 1500], [1600, 1800]] });
const derivative = () => pw.savgol({ window: 11, polyOrder: 2, derivative: 1 });
const PIPELINES = {
  ColumnTransformer: () => [pw.columnTransformer([["low", pw.msc(), cut(0, 400)], ["high", [derivative(), pw.standardScale()], cut(400, 800)]], { remainder: "passthrough" })],
  FeatureUnion: () => [pw.featureUnion([["snv", pw.snv()], ["sg1", derivative()]])],
  "SNV then PCA": () => [pw.snv(), pw.pca({ numComponents: 4 })],
  "whitened scores beside spectra": () => [pw.columnTransformer([["scores", pw.pca({ numComponents: 3, whiten: true }), cut(0, 500)], ["raw", pw.snv(), cut(500, 926)]]), pw.standardScale()],
  bands: () => [bands(), pw.standardScale()],
  "bands beside scores, nested": () => [
    pw.featureUnion([["bands", bands()], ["scores", pw.featureUnion([["raw", pw.pca({ numComponents: 2 })], ["snv", pw.stepChain(pw.snv(), pw.pca({ numComponents: 2 }))]])]]),
    pw.standardScale(),
  ],
};
const venetian = { method: "venetian", folds: reference.folds };
check("every NumPy case is tried", same(reference.cases.map((c) => c.name), Object.keys(PIPELINES)));
for (const c of reference.cases) {
  const cv = await pw.crossValidate(P(...PIPELINES[c.name](), pls(c.components)), cal, venetian);
  const w = Math.max(...c.outOfFold.map((row, k) => relative(cv.outOfFold[k], row)), relative(cv.rmsec, c.rmsec), relative(cv.rmsecv, c.rmsecv));
  within(`${c.name}, ${c.components} counts (RMSECV ${cv.rmsecv.at(-1).toFixed(4)})`, w, 1e-11);
  const fitted = await P(...PIPELINES[c.name](), pls(1)).fit(cal);
  check(`... ${c.width} features, each with a name of its own`, fitted.features.length === c.width && new Set(fitted.features.map((v) => v.name)).size === c.width);
  fitted.dispose();
}

// ------------------------------------------------------------ by hand

section("Every fold against its parts fitted by hand");
const rowsWhere = (d, keep) => d.take(d.ids.flatMap((_, i) => (keep(i) ? [i] : [])));
const slice = (d, columns) => new pw.Dataset({ ...d, X: Float64Array.from({ length: d.rows * columns.length }, (_, k) => d.X[Math.floor(k / columns.length) * d.cols + columns[k % columns.length]]), axis: d.axis.filter((_, j) => columns.includes(j)) });
const beside = (list) => {
  const cols = list.reduce((t, d) => t + d.cols, 0);
  const X = new Float64Array(list[0].rows * cols);
  for (let i = 0; i < list[0].rows; i++) {
    let at = i * cols;
    for (const d of list) for (let j = 0; j < d.cols; j++) X[at++] = d.X[i * d.cols + j];
  }
  return new pw.Dataset({ ...list[0], X, axis: Float64Array.from({ length: cols }, (_, j) => j) });
};
/** The output of steps fitted on `train`, which may learn from the references, for both sets: as a pipeline before PLS. */
const through = async (steps, train, held) => {
  if (!steps.length) return [train, held];
  const f = await P(...steps, pls(1)).fit(train);
  const out = [train, held].map((d) => {
    const X = f.preprocessor.transform(d.X, d.rows);
    return new pw.Dataset({ ...d, X, axis: Float64Array.from({ length: X.length / d.rows }, (_, j) => j) });
  });
  f.dispose();
  return out;
};
/** Branches [columns, steps] and what follows them, fold by fold: cut the columns, fit every part alone, join, fit the model. */
const byHand = async (branches, after, model, d, folds = 5) => {
  const out = new Float64Array(d.rows);
  for (let k = 0; k < folds; k++) {
    const [train, held] = [rowsWhere(d, (i) => i % folds !== k), rowsWhere(d, (i) => i % folds === k)];
    const parts = [];
    for (const [columns, steps] of branches) parts.push(await through(steps(), slice(train, columns), slice(held, columns)));
    const [a, b] = await through(after(), beside(parts.map((p) => p[0])), beside(parts.map((p) => p[1])));
    const f = await P(model()).fit(a);
    (await f.predict(b)).values.forEach((v, j) => (out[k + folds * j] = v));
    f.dispose();
  }
  return out;
};
const all = cut(0, 926);
const LEARNERS = {
  "a selector and OSC in branches, a scaler behind": {
    parts: [[cut(0, 463), () => [pw.snv(), pw.covSelSelector({ topK: 12 })]], [cut(463, 926), () => [pw.osc({ numComponents: 1 })]]],
    after: () => [pw.standardScale()],
    steps: () => [pw.columnTransformer([["low", [pw.snv(), pw.covSelSelector({ topK: 12 })], cut(0, 463)], ["high", pw.osc({ numComponents: 1 }), cut(463, 926)]]), pw.standardScale()],
  },
  "scores beside a selection, a selector behind": {
    parts: [[all, () => [pw.snv(), pw.pca({ numComponents: 5 })]], [all, () => [pw.msc(), pw.foldPLSSelector({ topK: 15 })]]],
    after: () => [pw.standardScale(), pw.covSelSelector({ topK: 10 })],
    steps: () => [pw.featureUnion([["scores", [pw.snv(), pw.pca({ numComponents: 5 })]], ["picked", [pw.msc(), pw.foldPLSSelector({ topK: 15 })]]]), pw.standardScale(), pw.covSelSelector({ topK: 10 })],
  },
  "a branch wider than its columns": {
    parts: [[[500, 550, 600], () => []], [[500, 550, 600], () => [pw.meanCenter()]], [[500, 550, 600], () => [pw.standardScale()]], [[800], () => []]],
    after: () => [pw.standardScale()],
    steps: () => [pw.columnTransformer([["wide", pw.featureUnion([["raw", "passthrough"], ["centred", pw.meanCenter()], ["scaled", pw.standardScale()]]), [500, 550, 600]], ["one", "passthrough", [800]]]), pw.standardScale()],
  },
};
const MODELS_BEHIND = { "pls()": pls, "kernelPls()": () => pw.kernelPls({ components: 3 }), "lssvm()": () => pw.lssvm() };
for (const [name, { parts, after, steps }] of Object.entries(LEARNERS)) {
  for (const [m, model] of Object.entries(MODELS_BEHIND)) {
    const cv = await pw.crossValidate(P(...steps(), model()), cal, venetian);
    const w = apart(cv.predictions.values, await byHand(parts, after, model, cal));
    check(`${name}, ${m}: difference ${w} (RMSECV ${cv.rmse.toFixed(4)})`, w === 0);
  }
}

// ------------------------------------------------------------ every route

section("Every route that searches or resamples, against crossValidate");
{
  const classed = pw.datasets.withClasses(cal, Array.from(cal.y, (v, i) => (v > 12 || i % 7 === 3 ? "high" : "low")));
  for (const [name, { steps }] of Object.entries({ ...LEARNERS, ...Object.fromEntries(Object.entries(PIPELINES).map(([k, v]) => [k, { steps: v }])) })) {
    const d = cal;
    const cv = await pw.crossValidate(P(...steps(), pls(2)), d, venetian);
    const seen = {};
    const grid = await pw.gridSearch((s) => P(...steps(), pls(s.c)), { c: [1, 2] }, d, { ...venetian, refit: false });
    seen.gridSearch = Math.max(...[0, 1].map((k) => Math.abs(grid.results[k].score - cv.rmsecv[k])));
    const path = await pw.plsPathSearch([steps()], [1, 2], d, venetian);
    seen.plsPathSearch = Math.max(...[0, 1].map((k) => Math.abs(path.results[k].score - cv.rmsecv[k])));
    const random = await pw.randomSearch((s) => P(...steps(), pls(s.c)), { c: [2] }, d, { ...venetian, numCandidates: 1, refit: false });
    seen.randomSearch = Math.abs(random.results[0].score - cv.rmse);
    const screen = await pw.screenPLS({ a: [pw.stepChain(...steps())] }, [1, 2], d, { ...venetian, topK: 2, refit: false });
    seen.screenPLS = Math.max(...screen.elitePool.modelIds.map((id, k) => apart(screen.elitePool.outOfFoldPredictions[k], cv.outOfFold[id])));
    const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(() => P(...steps(), pls(2)), { c: [1] }, train, inner), d, venetian);
    seen.nestedValidate = apart(nested.predictions.values, cv.predictions.values);
    const permuted = await pw.permutationTest(P(...steps(), pls(2)), d, { cv: venetian, numPermutations: 1 });
    seen.permutationTest = Math.abs(permuted.observedStatistic - cv.rmse);
    const worst = Math.max(...Object.values(seen));
    check(`${name}, pls(): ${Object.keys(seen).join(", ")} (largest difference ${worst.toExponential(1)}, limit 1e-12)`, worst <= 1e-12, JSON.stringify(seen));
    check("... and the screen claims no wavelengths for these features", screen.elitePool.supportMasks.every((mask) => mask.every((v) => v === 0)) && screen.models.every((m) => m.numVariables > 0));
    if (steps().some((s) => /"(?:op|step)":"(?:covSel|foldPLS|osc)/i.test(JSON.stringify(s)))) continue; // they need references
    const da = await pw.crossValidate(P(...steps(), pw.plsda({ components: 2 })), classed, venetian);
    const classScreen = await pw.screenPLSDA({ a: [pw.stepChain(...steps())] }, [2], classed, { ...venetian, refit: false });
    const daPath = await pw.plsdaPathSearch([steps()], [2], classed, venetian);
    check("... before plsda(): screenPLSDA and plsdaPathSearch give crossValidate's labels", same(classScreen.elitePool.outOfFoldPredictions[0], da.predictions.labels) && same(daPath.bestPredictions.labels ?? daPath.bestPredictions, da.predictions.labels));
  }
}

// ------------------------------------------------------------ equalities

section("What must be equal without a reference");
{
  const pcr = await pw.crossValidate(P(pw.pcr({ components: 6 })), cal, venetian);
  let w = 0;
  for (let k = 1; k <= 6; k++) w = Math.max(w, relative((await pw.crossValidate(P(pw.pca({ numComponents: k }), pw.mlr()), cal, venetian)).predictions.values, pcr.outOfFold[k - 1]));
  within("pca(k) then mlr() is pcr(k), k = 1 to 6", w, 1e-11);
  const cvOf = async (...steps) => (await pw.crossValidate(P(...steps, pls(5)), cal, venetian)).outOfFold;
  const inner = () => [pw.msc(), pw.covSelSelector({ topK: 20 }), pw.standardScale()];
  const worst = (a, b, measure = apart) => Math.max(...a.map((row, k) => measure(row, b[k])));
  check("a union of one branch is its steps, bit for bit", worst(await cvOf(pw.featureUnion([["a", inner()]])), await cvOf(...inner())) === 0);
  const plain = await cvOf();
  check("passthrough of everything is no step, bit for bit", worst(await cvOf(pw.featureUnion([["a", "passthrough"]])), plain) === 0);
  within("the spectra beside themselves: PLS predicts the same", worst(await cvOf(pw.featureUnion([["a", "passthrough"], ["b", "passthrough"]])), plain, relative), 1e-11);
  // A branch by wavelength is selectRange and the step.
  const range = { start: 1100.5, end: 1601 };
  check("a branch by { start, end } is selectRange, bit for bit", worst(await cvOf(pw.columnTransformer([["a", pw.snv(), range]])), await cvOf(pw.selectRange(range), pw.snv())) === 0);
  // The rows' groups reach a branch, at the fit and at the prediction.
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${i % 4}`), groupName: "GroupLabels" });
  const g = async (...steps) => (await pw.crossValidate(P(...steps, pls(3)), grouped, { method: "contiguous", folds: 5 })).outOfFold;
  check("groupCenterStep() in a branch is that step before the model, bit for bit", worst(await g(pw.featureUnion([["a", pw.groupCenterStep()]])), await g(pw.groupCenterStep())) === 0);
  const screened = async (step) => (await pw.screenPLS({ a: [step] }, [1, 2, 3], grouped, { method: "contiguous", folds: 5, refit: false, errorAction: "error" })).models.map((m) => [m.rmsec, m.rmsecv]);
  check("... in screenPLS too", same(await screened(pw.featureUnion([["a", pw.groupCenterStep()]])), await screened(pw.groupCenterStep())));
  const cars = (groupField) => () => pw.crossValidate(P(pw.featureUnion([["a", pw.carsSelector({ numComponents: 2, numIterations: 5, groupField })]]), pls(1)), grouped, venetian);
  await cars("GroupLabels")();
  await refused("a groupField in a branch that is not the name of the data's groups", cars("batch"), "INVALID_OPTION", "patworks:featureSelection:CARSGroups", /"batch"/);
  // Nuisance spectra are cut to the branch's columns.
  const external = test.take([0, 1, 2, 3, 4, 5]);
  const epo = () => pw.epo({ xExternal: external, numComponents: 2 });
  check("epo() in a branch takes its spectra at the branch's columns, bit for bit", worst(await cvOf(pw.columnTransformer([["a", epo(), range]])), await cvOf(pw.selectRange(range), epo())) === 0);
}

// ------------------------------------------------------------ no leakage

section("A held-out row moves no other row of its fold");
{
  const altered = 7;
  const X = cal.X.slice();
  for (let j = 0; j < cal.cols; j++) X[altered * cal.cols + j] = X[altered * cal.cols + j] * 1.4 + 0.2 * Math.sin(j / 90);
  const other = new pw.Dataset({ ...cal, X });
  const moved = (a, b, sameFold) => a.some((v, i) => i !== altered && (i % 5 === altered % 5) === sameFold && v !== b[i]);
  const INNER = { MSC: () => pw.msc(), StandardScaler: () => pw.standardScale(), PCA: () => pw.pca({ numComponents: 5 }), CovSelSelector: () => pw.covSelSelector({ topK: 8 }), OSC: () => pw.osc(), EISC: () => pw.eisc() };
  for (const [name, inner] of Object.entries(INNER)) {
    const step = () => pw.columnTransformer([["a", inner(), cut(0, 500)]], { remainder: "passthrough" });
    const run = async (d) => (await pw.crossValidate(P(step(), pls()), d, venetian)).predictions.values;
    const [a, b] = [await run(cal), await run(other)];
    // The control: fitted on every row before the split, it does leak.
    const whole = async (d) => (await pw.crossValidate(P(pls()), (await through([step()], d, d))[0], venetian)).predictions.values;
    const [c, e] = [await whole(cal), await whole(other)];
    check(`${name} in a branch: the fold's other rows stay bit for bit, other folds change; fitted before the split they do not stay`, !moved(a, b, true) && moved(a, b, false) && moved(c, e, true));
  }
}

// ------------------------------------------------------------ names and accessors

section("Names, and every accessor of a fitted pipeline");
{
  const step = () => pw.columnTransformer([["low", pw.covSelSelector({ topK: 6 }), { start: 1100, end: 1400 }], ["scores", pw.pca({ numComponents: 3 }), { start: 1402, end: 2000 }]]);
  const fitted = await P(step(), pw.standardScale(), pls()).fit(cal);
  const names = fitted.features.map((v) => v.name);
  check("nine features: six wavelengths, three scores", names.length === 9 && fitted.features.slice(0, 6).every((v) => v.name === `low__x${v.column}` && v.axis === cal.axis[v.column] && v.axis >= 1100 && v.axis <= 1400) && same(names.slice(6), ["scores__pca0", "scores__pca1", "scores__pca2"]), names.join());
  check("coef and xMean have one value per feature, keptColumns and outputAxis are null", fitted.coef.length === 9 && fitted.xMean.length === 9 && fitted.keptColumns === null && fitted.outputAxis === null);
  const byName = await fitted.predict(test);
  const [picked] = fitted.selectors;
  check("the branch's selector says where it stands, in columns and wavelengths of the data", fitted.selectors.length === 1 && picked.branch === "low" && picked.columns.length === 6 && picked.columns.every((c, k) => picked.axis[k] === cal.axis[c]) && same([...picked.columns].sort((a, b) => a - b), fitted.features.slice(0, 6).map((v) => v.column).sort((a, b) => a - b)), JSON.stringify(picked).slice(0, 300));
  for (const [what, r] of [["vip()", await fitted.vip()], ["selectivityRatio()", await fitted.selectivityRatio()]]) check(`${what}: scores by name, no columns or wavelengths`, r.scores.length === 9 && same(r.names, names) && r.columns === null && r.axis === null && r.selected.names.every((n) => names.includes(n)), JSON.stringify(r).slice(0, 300));
  // The names stand where the numbers do: PLS by hand on the features.
  const [a, b] = await through([step(), pw.standardScale()], cal, test);
  const hand = await P(pls()).fit(a);
  check("vip(), selectivityRatio(), coefficients and predictions are those of PLS on the features, bit for bit", apart((await hand.vip()).scores, (await fitted.vip()).scores) === 0 && apart((await hand.selectivityRatio()).scores, (await fitted.selectivityRatio()).scores) === 0 && apart(hand.coef, fitted.coef) === 0 && apart((await hand.predict(b)).values, byName.values) === 0);
  hand.dispose();
  const contributions = await fitted.modelContributions(test);
  check("modelContributions names the features", JSON.stringify(contributions).includes("scores__pca2"), Object.keys(contributions).join());
  // Each accessor and each question to a fitted pipeline answers, for features of every kind.
  const ASK = {
    diagnostics: (f) => f.diagnostics(test), regressionInfluence: (f) => f.regressionInfluence(cal), cooksDistance: (f) => f.cooksDistance(cal), studentizedResiduals: (f) => f.studentizedResiduals(cal), sampleDiagnostics: (f) => f.sampleDiagnostics(cal), latentDiagnostics: (f) => f.latentDiagnostics(test), modelContributions: (f) => f.modelContributions(test),
    omittedIds: (f) => f.omittedIds, numOmittedRows: (f) => f.numOmittedRows, plsInnerRelations: (f) => f.plsInnerRelations(cal), selectors: (f) => f.selectors, filters: (f) => f.filters, transform: (f) => f.transform(test), inverseTransform: async (f) => f.inverseTransform((await f.transform(test)).scores), latentVariables: (f) => f.latentVariables, predictionDiagnostics: (f) => f.predictionDiagnostics(test), score: (f) => f.score(test), covarianceFactor: (f) => f.covarianceFactor, algorithm: (f) => f.algorithm, features: (f) => f.features,
    vip: (f) => f.vip(), selectivityRatio: (f) => f.selectivityRatio(), prepSteps: (f) => f.prepSteps, stepDetails: (f) => f.stepDetails, preprocessed: (f) => f.preprocessed(test), predict: (f) => f.predict(test), predictPath: (f) => f.predictPath(test), limitOfDetection: (f) => pw.limitOfDetection(f, cal), summarizeWorkflow: (f) => pw.summarizeWorkflow(f, cal),
  };
  const proto = Object.getPrototypeOf(fitted);
  const unasked = Object.getOwnPropertyNames(proto).filter((k) => !["constructor", "dispose"].includes(k) && !Object.hasOwn(ASK, k));
  check(`every accessor of a fitted pls() pipeline is tried (${Object.keys(ASK).length})`, !unasked.length, unasked.join());
  for (const [name, steps] of Object.entries(PIPELINES)) {
    const f = await P(...steps(), pls(2)).fit(cal);
    const wrong = [];
    for (const [k, ask] of Object.entries(ASK)) {
      try {
        if ((await ask(f)) === undefined) wrong.push(`${k}: undefined`);
      } catch (e) {
        wrong.push(`${k}: ${e.code ?? "crash"}: ${e.message.slice(0, 120)}`);
      }
    }
    f.dispose();
    check(`${name}: every accessor answers`, !wrong.length, wrong.join("\n         "));
  }
  const boot = await pw.bootstrapPLS(P(pw.featureUnion([["snv", pw.snv()], ["sg1", derivative()]]), pls(2)), cal, { numBootstraps: 50 });
  check("bootstrapPLS: one interval per named feature, no column of the data", boot.featureNames.length === 1852 && boot.featureNames[926] === "sg1__x0" && boot.keptColumns === null && boot.quantities.length > 0);
  const summary = (await pw.summarizeWorkflow(fitted, cal)).summary.model;
  check("summarizeWorkflow: a composite and a scaler are preprocessors; 9 modelled of 926 features", same(summary.steps.map((s) => s.role), ["preprocessor", "preprocessor", "estimator"]) && summary.modeledFeatureCount === 9 && summary.rawFeatureCount === 926, JSON.stringify(summary));
  fitted.dispose();
}

// ------------------------------------------------------------ recipes

section("Recipes");
{
  const template = P(pw.columnTransformer([["low", pw.epo({ xExternal: test.take([0, 1, 2]), numComponents: 1 }), { start: 1100, end: 1500 }], ["high", [pw.snv(), pw.pca({ numComponents: 3 })], cut(600, 900)]], { remainder: "drop" }), pw.featureUnion([["a", "passthrough"], ["b", pw.meanCenter()]]), pls());
  const described = template.describe();
  const text = JSON.stringify(described);
  const again = P(...JSON.parse(text));
  const [a, b] = [await template.fit(cal), await again.fit(cal)];
  check("describe() as JSON and back: the same pipeline, bit for bit, also with nuisance spectra in a branch", apart(a.coef, b.coef) === 0 && a.coef.length === 2 * (201 + 3) && JSON.stringify(again.describe()) === text, `${a.coef.length} features`);
  a.dispose();
  b.dispose();
  const written = P(pw.step("FeatureUnion", { Branches: [["snv", pw.step("SNV", {})], ["scores", pw.step("PCA", { NumComponents: 2 })]], PrefixFeatureNames: true }), pls(2));
  const values = [];
  for (const t of [written, P(pw.featureUnion([["snv", pw.snv()], ["scores", pw.pca({ numComponents: 2 })]]), pls(2))]) {
    const f = await t.fit(cal);
    values.push(Array.from(f.coef), f.features.map((v) => v.name));
    f.dispose();
  }
  check("pw.step takes PATworks' spelling of the options, in branches too", same(values.slice(0, 2), values.slice(2)));
  check("stepGrid(pca) makes one step per value", same(pw.stepGrid(pw.pca, { numComponents: [1, 2] }).map((s) => s.numComponents), [1, 2]));
}

// ------------------------------------------------------------ refusals

section("What is refused");
{
  const fit = (...steps) => () => P(...steps, pls(1)).fit(S);
  const ct = (columns, options) => pw.columnTransformer([["a", pw.meanCenter(), columns]], options);
  const invalid = (what, run, id, words) => refused(what, run, "INVALID_STEP", `patworks:compose:${id}`, words);
  await invalid("no branch", () => pw.featureUnion([]), "InvalidBranches");
  await invalid("a branch of columnTransformer() without columns", () => pw.columnTransformer([["a", pw.snv()]]), "InvalidBranches");
  await invalid("a branch called remainder", () => pw.featureUnion([["remainder", pw.snv()]]), "InvalidName");
  await invalid("two branches of one name", () => pw.featureUnion([["a", pw.snv()], ["a", pw.msc()]]), "InvalidName", /"a"/);
  await invalid("a model in a branch", () => pw.featureUnion([["a", pls()]]), "InvalidTransformer");
  await invalid("a fitted object in a branch", () => pw.featureUnion([["a", pw.groupCenter()]]), "InvalidTransformer");
  await invalid("a column beyond the data", fit(ct([6])), "InvalidColumns", /Branch "a": column 6/);
  await invalid("a column twice", fit(ct([1, 1])), "InvalidColumns", /twice/);
  await invalid("a mask of the wrong length", fit(ct([true, false])), "InvalidColumns");
  await invalid("names before there are any", fit(ct(["pca0"])), "InvalidColumns");
  await invalid("a range that holds no wavelength", fit(ct({ start: 900, end: 950 })), "InvalidColumns");
  await invalid("a range after pca(), whose scores stand at no wavelength", fit(pw.pca({ numComponents: 3 }), ct({ start: 100, end: 300 })), "InvalidColumns", /axis/);
  await invalid("nothing left", fit(pw.columnTransformer([["a", "drop", "all"]])), "EmptyOutput");
  await refused("remainder of featureUnion()", () => pw.featureUnion([["a", pw.snv()]], { remainder: "drop" }), "INVALID_OPTION");
  await refused("a misspelt option", () => pw.columnTransformer([["a", pw.snv(), "all"]], { remainders: "drop" }), "INVALID_OPTION");
  await refused("an augmenter in a branch, in crossValidate", () => pw.crossValidate(P(pw.featureUnion([["a", pw.augmentation.addNoise()]]), pls(1)), S), "UNSUPPORTED_PIPELINE", null, /Branch "a"/);
  await refused("bands after a step without wavelengths", () => P(pw.pca({ numComponents: 3 }), bands(), pls(1)).fit(cal), "INVALID_STEP", "patworks:data:SpectralAxis", /put the step before them/);
  await refused("selectRange after one: that step left no axis, the data have one", () => P(pw.pca({ numComponents: 3 }), pw.selectRange({ start: 1200, end: 1500 }), pls(1)).fit(cal), "INVALID_STEP", "patworks:preprocessing:NoAxis", /^(?!.*the data has no axis).*put the step before them/);
  // Data with wavelengths out of order still have them: it is the step before that left none.
  const unordered = small(upstream.X, [100, 300, 200, 400, 500, 600]);
  await refused("a range in nm after pca(), wavelengths out of order", () => P(pw.pca({ numComponents: 2 }), pw.selectRange({ ranges: [[100, 300]] }), pls(1)).fit(unordered), "INVALID_STEP", "patworks:preprocessing:NoAxis", /put the step before them/);
  // Positions in nm behind such a step, which are also numbers of columns there (929 of them): never read as such.
  const mixed = () => pw.featureUnion([["a", pw.snv()], ["b", pw.pca({ numComponents: 3 })]]);
  const lost = (step) => [`${step.op} after featureUnion() with scores`, "INVALID_STEP", "patworks:preprocessing:NoAxis", /^(?=.*set PositionUnits="index").*put the step before them or in a branch/];
  const nm = { start: 500, end: 900 };
  const byColumn = { positionUnits: "index" };
  for (const [make, options] of [[pw.selectRange, nm], [pw.bandNormalize, nm], [pw.peakNormalize, { point: 500 }], [pw.constantBaseline, nm], [pw.referenceBaseline, { ...nm, scaleReference: true }]]) {
    const step = make(options);
    const [what, ...expected] = lost(step);
    await refused(`${what}, in fit`, () => P(mixed(), step, pls()).fit(cal), ...expected);
    await refused("... and in crossValidate", () => pw.crossValidate(P(mixed(), step, pls()), cal, venetian), ...expected);
    await refused("... and in fitSteps", () => pw.fitSteps([mixed(), step], cal), ...expected);
    const asked = await pw.fitSteps([mixed(), make({ ...options, ...byColumn })], cal);
    check(`... with positionUnits "index" it runs`, (await asked.transform(cal)).rows === cal.rows);
    asked.dispose();
  }
  // The same with steps in between that are fitted apart, and until a selector brings an axis of its own.
  const joined = () => pw.featureUnion([["c", pw.snv()], ["d", pw.meanCenter()]]);
  const smooth = () => pw.gaussianSmoother({ sigma: 1 });
  for (const [what, ...between] of [["a second featureUnion()", joined()], ["snv() and gaussianSmoother()", pw.snv(), smooth()], ["snv() and osc()", pw.snv(), pw.osc({ numComponents: 1 })]]) {
    const step = pw.selectRange(nm);
    const [, ...expected] = lost(step);
    await refused(`selectRange in nm after scores and ${what}, in fit`, () => P(mixed(), ...between, step, pls()).fit(cal), ...expected);
    await refused("... and in crossValidate", () => pw.crossValidate(P(mixed(), ...between, step, pls()), cal, venetian), ...expected);
  }
  {
    const own = Array.from({ length: 929 }, (_, j) => 400 + j);
    for (const [what, selector] of [["selectRange", pw.selectRange({ ...nm, axis: own })], ["selectFeatures", pw.selectFeatures({ features: own.slice(100, 501), axis: own })]]) {
      for (const between of [[], [smooth()]]) {
        const predicted = async (options) => Array.from((await pw.crossValidate(P(mixed(), selector, ...between, pw.peakNormalize(options), pls()), cal, venetian)).outOfFold);
        const at600 = await predicted({ point: 600 });
        check(`${what} with an axis of its own${between.length ? " and gaussianSmoother()" : ""}: point 600 behind it is that axis's, column 100`, same(at600, await predicted({ point: 100, ...byColumn })) && !same(at600, await predicted({ point: 101, ...byColumn })));
      }
    }
  }
  {
    const range = (options) => P(mixed(), pw.selectRange({ ...nm, ...options }), pls());
    const screen = await pw.screenPLS({ a: [null, mixed()], b: [pw.selectRange({ start: 1200, end: 1500 }), pw.peakNormalize({ point: 500, ...byColumn }), pw.selectRange(nm)] }, [2], cal, { ...venetian, refit: false }).catch((e) => e);
    const noAxis = "failed patworks:preprocessing:NoAxis"; // behind the scores, by a position in nm
    const states = screen.models?.map((m) => `${m.status} ${m.errorId}`);
    check("screenPLS fails such a pipeline alone, by its id", same(states, ["passed ", noAxis, "passed ", "passed ", "passed ", noAxis]), JSON.stringify(states ?? screen.message));
    const index = await range(byColumn).fit(cal);
    check('selectRange with positionUnits "index" keeps columns 500 to 899 of the union', same(index.features.map((f) => f.column), cut(500, 900)));
    index.dispose();
    // An index axis is no axis: its positions were columns before the step too.
    const plain = new pw.Dataset({ ...cal, axis: Float64Array.from(cal.axis, (_, j) => j) });
    check("... as it does without them on spectra without wavelengths", same(Array.from((await pw.crossValidate(range({}), plain, venetian)).outOfFold), Array.from((await pw.crossValidate(range(byColumn), cal, venetian)).outOfFold)));
    // Until its columns are cut or joined: from then on a position is the number of a column of the data.
    for (const [what, ...before] of [["selectRange", pw.selectRange({ start: 100, end: 500 }), mixed()], ["featureUnion", joined(), pw.pca({ numComponents: 5 })]]) {
      await refused(`... but not once ${what} has renumbered them, and the message says which numbers it means`, () => P(...before, pw.selectRange({ start: 0, end: 3 }), pls(1)).fit(plain), "INVALID_STEP", "patworks:preprocessing:NoAxis", /Start is an axis value \(on data without wavelengths, the number of a column of the data\)/);
    }
    const kept = await P(pw.featureUnion([["a", pw.snv()]]), pw.selectRange({ start: 1200, end: 1300 }), pls()).fit(cal);
    check("behind a composite of columns start and end stay wavelengths", kept.outputAxis.length > 10 && kept.outputAxis.every((v) => v >= 1200 && v <= 1300));
    kept.dispose();
  }
  for (const [name, step] of Object.entries({ "columnTransformer()": ct("all"), "pca()": pw.pca({ numComponents: 2 }), "snv()": pw.snv() })) {
    await refused(`fitStep(${name}), advising fitSteps`, () => pw.fitStep(step, S), "INVALID_OPTION", null, /with pw\.fitSteps\(\[step\], dataset\)/);
    (await pw.fitSteps([step], S)).dispose();
  }

  // As many columns as the data, in another order: what is tied to wavelengths must not be used behind it.
  const swap = () => pw.columnTransformer([["b", "passthrough", cut(463, 926)], ["a", "passthrough", cut(0, 463)]]);
  const epo = () => pw.epo({ xExternal: test.take([0, 1, 2, 3]) });
  await refused("epo() with spectra behind a composite of equal width", () => P(swap(), epo(), pls()).fit(cal), "INVALID_STEP", "patworks:preprocessing:ExternalWidth", /in one of its branches/);
  await refused("the same in crossValidate", () => pw.crossValidate(P(swap(), epo(), pls()), cal, venetian), "INVALID_STEP", "patworks:preprocessing:ExternalWidth");
  await refused("cls() with pure spectra behind it", () => P(swap(), pw.cls({ pureSpectra: [Array.from(cal.X.slice(0, 926)), Array.from(cal.X.slice(926, 1852))], component: 0 })).fit(cal), "UNSUPPORTED_PIPELINE", null, /computed features/);
  await refused("intervalPLSSearch behind it", () => pw.intervalPLSSearch(cal, { width: 100, components: 2, steps: [swap()] }), "UNSUPPORTED_PIPELINE", null, /intervals of wavelengths/);

  const latent = () => pw.featureUnion([["a", pw.columnTransformer([["inner", pw.pca({ numComponents: 2 }), "all"]])]]);
  await refused("pca() in a nested branch, in bootstrapPLS", () => pw.bootstrapPLS(P(latent(), pls(1)), S, { numBootstraps: 50 }), "UNSUPPORTED_PIPELINE", "patworks:modelSelection:Preprocessing", /Branch "a__inner"/);
  const held = await P(pls()).fit(cal);
  const holding = () => pw.featureUnion([["a", pw.vipSelector(held)]]);
  await refused("a branch that holds a fitted model, in crossValidate", () => pw.crossValidate(P(holding(), pls()), cal), "CV_FAILED", "patworks:modelSelection:FittedTemplate", /Branch "a"/);
  await refused("the same in screenPLS", () => pw.screenPLS({ a: [holding()] }, [1], cal), "CV_FAILED", "patworks:modelSelection:FittedTemplate", /Branch "a"/);
  held.dispose();
  await refused("OSC in a branch before plsda()", () => P(pw.featureUnion([["a", pw.osc()]]), pw.plsda({ components: 1 })), "UNSUPPORTED_PIPELINE", null, /Branch "a"/);
  await refused('pca({ missingX: "em" }) as a step', () => P(pw.pca({ missingX: "em" }), pls(1)), "INVALID_STEP", "MATLAB:validators:mustBeFinite", /fittedImputerStep/);
  await refused("more components than features", () => P(pw.pca({ numComponents: 2 }), pls(3)).fit(cal), "COMPONENTS_UNAVAILABLE");
  await refused("more principal components than rows, in a branch", () => P(pw.featureUnion([["a", pw.pca({ numComponents: 60 })]]), pls(3)).fit(cal), "COMPONENTS_UNAVAILABLE", "patworks:decomposition:TooManyComponents", /Branch "a"/);
  const exported = await P(PIPELINES.FeatureUnion()[0], pls(1)).fit(cal);
  await refused("exportModel of a union", () => pw.exportModel(exported), "UNSUPPORTED_EXPORT", "patworks:io:UnsupportedExport");
  exported.dispose();

  // A spectrum a step cannot take is named by its id, also where a model is fitted on the rows of a fold; in a branch with the branch.
  const row = 13;
  const altered = (value) => new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (Math.floor(k / cal.cols) === row ? value(cal.axis[k % cal.cols], v) : v)) });
  const peakless = altered((x, v) => (x >= 1120 && x <= 1260 ? 1 : v));
  const constant = altered(() => 1);
  const position = () => pw.spectralBandFeatures({ bands: [[1130, 1250], [1350, 1500]], measures: ["position"] });
  const nested = () => pw.featureUnion([["a", pw.featureUnion([["inner", pw.snv()]])], ["b", pw.meanCenter()]]);
  const named = async (what, run, code, words) => {
    const e = await run().then(() => null, (error) => error);
    check(`${what}: ${code} names ${cal.ids[row]}`, e?.code === code && same(e.details?.ids, [cal.ids[row]]) && words.test(e.message) && !/\(0-based\)/.test(e.message), `${e?.code} ${JSON.stringify(e?.details)}: ${e?.message}`);
  };
  for (const [m, model] of Object.entries({ "pls()": pls, "lssvm()": () => pw.lssvm(), "knnRegression()": () => pw.knnRegression({ neighbors: 3 }) })) {
    await named(`a band without a peak before ${m}, in crossValidate`, () => pw.crossValidate(P(position(), model()), peakless, venetian), "TRANSFORM_FAILED", /Row C14, band "Band1" has no unique peak/);
    await named(`a flat spectrum before snv() in a nested branch and ${m}, in crossValidate`, () => pw.crossValidate(P(nested(), model()), constant, venetian), "FLAT_SPECTRUM", /Branch "a": Branch "inner": SNV is undefined for flat spectra: C14\.$/);
  }
  const bandsAlone = await pw.fitStep(position(), cal);
  await named("a band without a peak, in transform() of fitStep", () => bandsAlone.transform(peakless), "TRANSFORM_FAILED", /^Row C14, band/);
  bandsAlone.dispose();

  // A value that is not finite stops the prediction: no silent NaN.
  const X = cal.X.slice();
  X[3 * cal.cols + 40] = NaN;
  await refused("spectra with a gap before a union", () => P(pw.featureUnion([["a", pw.snv()]]), pls()).fit(new pw.Dataset({ ...cal, X })), "NON_FINITE");
  const oplec = await P(pw.featureUnion([["a", pw.oplec({ numComponents: 2 })], ["b", pw.snv()]]), pls(2)).fit(cal).catch((e) => e);
  if (oplec instanceof Error) check("OPLEC in a branch that cannot correct a calibration row names branch and row", oplec.code === "NON_FINITE_OUTPUT" && /Branch "a"/.test(oplec.message) && oplec.details?.ids?.length === 1, `${oplec.code}: ${oplec.message}`);
  else {
    const flipped = new pw.Dataset({ ...test, X: test.X.map((v, k) => (k < test.cols ? -v : v)) });
    await refused("a new row OPLEC cannot correct, in a branch", () => oplec.predict(flipped), "NON_FINITE_OUTPUT", null, /Branch "a"/);
    oplec.dispose();
  }
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nThe composite steps hold.");
process.exit(failures ? 1 : 0);
