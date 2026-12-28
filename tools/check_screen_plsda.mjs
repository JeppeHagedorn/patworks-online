#!/usr/bin/env node
// pw.screenPLSDA through the built WebAssembly modules:
//   - four screens of five pipelines and five counts on beer against NumPy
//     (tools/make_screen_plsda_reference.py ->
//     crates/patworks-core/tests/fixtures/screen_plsda_reference.json): the
//     held-out classes, every score, limits, ranks, Pareto front, sweet spot;
//   - the assertions of PATworks' ScreenPLSDATest (its spectra come from
//     MATLAB's randn, so on spectra made here in the same way): every model is
//     its pipeline cross-validated, "1se", default folds, refused inputs;
//   - modelOptions against the pipelines with these options, and the choice of
//     folds;
//   - what is refused, and that no step ever sees the numeric references;
//   - in screenPLS too, a model without a finite ratio has no rank.
//
//   node tools/check_screen_plsda.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const reference = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/screen_plsda_reference.json", "utf8"));
const cal = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"))).role("calibration");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}\n`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const refused = async (what, run, code, id = null, words = null) => {
  let error = null;
  try {
    await run();
  } catch (e) {
    error = e;
  }
  check(`refused: ${what}${id ? ` (${id})` : ""}`, error?.code === code && (id === null || error.details?.id === id) && (words === null || words.test(error.message)), error ? `${error.code} ${error.details?.id}: ${error.message}` : "it ran");
};
const where = (list, key) => list.flatMap((m, i) => (m[key] ? [i] : []));

// ------------------------------------------------------------ NumPy

section("Against NumPy, on beer");
const cut = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);
/** The pipelines of the reference, in its order. */
const PIPELINES = [
  pw.meanCenter(),
  pw.snv(),
  pw.savgol({ window: 11, polyOrder: 2, derivative: 1 }),
  pw.msc(),
  pw.columnTransformer([["low", pw.snv(), cut(0, 463)], ["high", pw.pca({ numComponents: 4 }), cut(463, 926)]]),
  pw.foldPLSSelector({ topK: 60, supportModel: pw.plsda({ components: 2 }) }), // (it learns the classes of each training set)
];
check("the reference has these pipelines", same(reference.pipelines.map((p) => p.map((s) => s.step)), [["MeanCenter"], ["SNV"], ["SavGol"], ["MSC"], ["ColumnTransformer"], ["FoldPLSSelector"]]));
const beerClasses = pw.datasets.withClasses(cal, reference.labels);
const counts = Array.from({ length: reference.components }, (_, k) => k + 1);
const SCORES = ["errorRateCal", "errorRateCV", "balancedErrorCV", "rmsec", "rmsecv", "ratio"];
for (const c of reference.screens) {
  const run = (options) => pw.screenPLSDA({ step: PIPELINES }, counts, beerClasses, { method: "venetian", folds: c.folds, topK: 30, refit: false, ...(c.weights ? { weights: c.weights } : {}), ...options });
  if (!c.rankings.length) {
    // A class without weight has no recall, so no model has a balanced error.
    await refused(`${c.name}: no model can be ranked`, () => run({}), "NO_SUCCESSFUL_CANDIDATES", "patworks:modelSelection:NoSuccessfulCandidates");
    continue;
  }
  const screen = await run({});
  check(`${c.name}: classes and ${c.models.length} models`, same(screen.classes, reference.classes) && screen.models.length === c.models.length && screen.numPipelines === 6);
  let worst = 0;
  for (const [i, m] of c.models.entries()) for (const k of SCORES) worst = Math.max(worst, Math.abs(screen.models[i][k] - m[k]) / Math.max(1e-3, Math.abs(m[k])));
  check(`${c.name}: ${SCORES.join(", ")} (largest relative difference ${worst.toExponential(1)}, limit 1e-11)`, worst <= 1e-11);
  check(`${c.name}: accuracyCV and balancedAccuracyCV are 1 minus the errors (1e-15, PATworks' test)`, screen.models.every((m) => Math.abs(m.accuracyCV - (1 - m.errorRateCV)) <= 1e-15 && Math.abs(m.balancedAccuracyCV - (1 - m.balancedErrorCV)) <= 1e-15));
  const pool = screen.elitePool;
  check(`${c.name}: the held-out classes of all ${pool.modelIds.length} models of the elite pool`, pool.modelIds.length === c.models.length && pool.modelIds.every((id, k) => same(pool.outOfFoldPredictions[k], c.models[id].outOfFold.map((p) => reference.classes[p]))));
  for (const r of c.rankings) {
    const s = await run({ errorTolerance: r.tolerance, maxRatio: r.maxRatio, choose: r.choose });
    const e = r.expect;
    const t = s.thresholds;
    const near = (a, b) => Math.abs(a - b) <= 1e-11 * Math.max(1e-3, Math.abs(b));
    check(
      `${c.name}, tolerance ${r.tolerance}, ratio ${r.maxRatio}, ${r.choose}: ranks, Pareto front (${e.pareto.length}), sweet spot (${e.sweet.length}), limit`,
      same(s.models.map((m) => m.rank ?? 0), e.rank) && same(where(s.models, "isPareto"), e.pareto) && same(where(s.models, "inSweetSpot"), e.sweet) && s.minErrorModelId === e.lowest && s.models[s.bestModelId].rank === 1 && near(t.errorTolerance, e.tolerance) && near(t.errorLimit, e.limit) && t.maxRatio === r.maxRatio && t.rule === (r.tolerance === "1se" ? "1se" : "fraction"),
      JSON.stringify({ rank: s.models.map((m) => m.rank), pareto: where(s.models, "isPareto"), sweet: where(s.models, "inSweetSpot"), t }),
    );
  }
}

// ------------------------------------------------------------ PATworks' assertions

section("PATworks' ScreenPLSDATest, on spectra made here");
/** Three classes that differ in one band, under multiplicative scatter (classSpectra of the test, with a generator of our own). */
const spectra = (n, p, seed) => {
  let state = seed >>> 0;
  const uniform = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
  const axis = Float64Array.from({ length: p }, (_, j) => 1100 + (800 * j) / (p - 1));
  const X = new Float64Array(n * p);
  for (let i = 0; i < n; i++) {
    const gain = 0.8 + 0.4 * uniform();
    for (let j = 0; j < p; j++) X[i * p + j] = gain * (1 + 0.25 * Math.exp(-(((axis[j] - [1300, 1500, 1700][i % 3]) / 60) ** 2)) + 0.05 * Math.exp(-(((axis[j] - 1450) / 300) ** 2))) + 0.03 * normal();
  }
  return new pw.Dataset({
    name: "classes", X, y: Float64Array.from({ length: n }, (_, i) => (i * 7) % 11), axis, axisName: "x", axisUnit: "nm", responseName: "y", responseUnit: "", ids: Array.from({ length: n }, (_, i) => `s${i}`),
    roles: Array(n).fill("calibration"), sourceRows: cut(0, n), classes: Array.from({ length: n }, (_, i) => "ABC"[i % 3]), className: "Class",
  });
};
/** Every fifth row with the label of the next class, so that the classes overlap. */
const noisier = (d) => new pw.Dataset({ ...d, classes: d.classes.map((c, i) => (i % 5 === 2 ? "BCA"["ABC".indexOf(c)] : c)) });
const stratified = (d, seed) => pw.makeSplits(d, { method: "stratified", labels: true, numFolds: 4, seed });
const stagesOf = () => ({ smoothing: [null, pw.savgol({ window: 7, polyOrder: 2, derivative: 1 })], scatter: [null, pw.snv(), pw.msc()], scaling: [pw.meanCenter(), pw.standardScale()] });
const rebuilt = (s, id) => pw.pipeline(...Object.values(s.plan[s.models[id].pipelineId].steps).filter(Boolean), pw.plsda({ components: s.models[id].numComponents }));
{
  const d = spectra(36, 40, 5);
  const { foldIds } = await stratified(d, 5);
  const s = await pw.screenPLSDA(stagesOf(), [1, 2, 3, 4], d, { foldIds, topK: 48 });
  check("everyModelMatchesItsCrossValidatedPipeline: 12 pipelines, 48 models, three classes", s.task === "classification" && s.scoreColumn === "balancedErrorCV" && s.scoring === "balancedError" && s.direction === "minimize" && same(s.classes, ["A", "B", "C"]) && s.numPipelines === 12 && s.numModels === 48);
  check("... the columns in PATworks' order", same(Object.keys(s.models[0]).slice(0, 5), ["modelId", "pipelineId", "smoothing", "scatter", "scaling"]) && ["errorRateCal", "errorRateCV", "balancedErrorCV", "accuracyCV", "balancedAccuracyCV", "rmsec", "rmsecv", "ratio"].every((k) => typeof s.models[0][k] === "number"));
  let worst = 0;
  let labels = 0;
  let calibration = 0;
  for (const m of s.models) {
    const cv = await pw.crossValidate(rebuilt(s, m.modelId), d, { foldIds });
    if (same(cv.predictions.labels, s.elitePool.outOfFoldPredictions[s.elitePool.modelIds.indexOf(m.modelId)])) labels++;
    const wrong = cv.predictions.labels.filter((l, i) => l !== d.classes[i]).length / d.rows;
    const recalls = s.classes.map((c) => cv.predictions.labels.filter((l, i) => l === c && d.classes[i] === c).length / d.classes.filter((l) => l === c).length);
    worst = Math.max(worst, Math.abs(m.errorRateCV - wrong), Math.abs(m.balancedErrorCV - (1 - recalls.reduce((a, b) => a + b) / 3)));
    const fitted = await rebuilt(s, m.modelId).fit(d);
    const own = (await fitted.predict(d)).labels.filter((l, i) => l !== d.classes[i]).length / d.rows;
    calibration = Math.max(calibration, Math.abs(m.errorRateCal - own));
    fitted.dispose();
  }
  check(`... every model's held-out classes are crossValidate's (${labels} of 48), its error rates to 1e-12 (${worst.toExponential(1)}), calibration too (${calibration.toExponential(1)})`, labels === 48 && worst <= 1e-12 && calibration <= 1e-12);
  const best = await rebuilt(s, s.bestModelId).fit(d);
  check("... bestEstimator is the refitted top-ranked pipeline", s.models[s.bestModelId].rank === 1 && s.bestScore === s.models[s.bestModelId].balancedErrorCV && same((await best.predict(d)).labels, (await s.bestEstimator.predict(d)).labels));
  best.dispose();
  s.bestEstimator.dispose();
  // PATworks' summary advises nestedValidate, which cannot take a screen: a difference on purpose.
  check(`the summary advises a test set: "${s.summary.slice(0, 60)}..."`, /separate test set/.test(s.summary) && !/nestedValidate/.test(s.summary) && /^Screened 12 pipelines x 4 LV counts = 48 PLS-DA models \(48 passed\), 3 classes\. Chosen: model \d+ \(/.test(s.summary), s.summary);
  // A screen that finds every class again has an error of 0, written so.
  const apart = pw.datasets.withClasses(d, d.ids.map((_, i) => (i % 2 ? "a" : "b")));
  const X = Float64Array.from(apart.X, (v, k) => v + (Math.floor(k / d.cols) % 2 ? 50 * Math.sin(k % d.cols) : 0));
  const right = await pw.screenPLSDA({ a: [null] }, [1], new pw.Dataset({ ...apart, X }), { folds: 4 });
  check("the error 0 of a screen without a mistake is written 0", right.bestScore === 0 && / CV balanced error 0, accuracy 1, /.test(right.summary), right.summary);
}
{
  const d = noisier(spectra(36, 40, 7));
  const { foldIds } = await stratified(d, 7);
  const stages = { scatter: [null, pw.snv()], scaling: [pw.meanCenter(), pw.standardScale()] };
  const run = (options) => pw.screenPLSDA(stages, [1, 2, 3, 4, 5], d, { foldIds, refit: false, ...options });
  const s = await run({ errorTolerance: 0.05, maxRatio: 2 });
  const lowest = Math.min(...s.models.map((m) => m.balancedErrorCV));
  const sweet = s.models.map((m) => m.balancedErrorCV <= lowest + 0.05 + 1e-12 && m.ratio <= 2);
  check("sweetSpotAndChooseFollowTheBalancedError", s.thresholds.minError === lowest && s.thresholds.errorLimit === lowest + 0.05 && s.thresholds.scoreLimit === s.thresholds.errorLimit && s.models[s.minErrorModelId].balancedErrorCV === lowest && sweet.some(Boolean) && same(s.models.map((m) => m.inSweetSpot), sweet) && s.bestNumComponents === Math.min(...s.models.filter((m) => m.inSweetSpot).map((m) => m.numComponents)));
  const low = await run({ errorTolerance: 0.05, maxRatio: 2, choose: "lowest-error" });
  check('... choose: "lowest-error"', low.bestScore === Math.min(...low.models.filter((m) => m.inSweetSpot).map((m) => m.balancedErrorCV)));
  const se = await run({ errorTolerance: "1se" });
  const cv = await pw.crossValidate(rebuilt(se, se.minErrorModelId), d, { foldIds });
  const errors = [...new Set(foldIds)].map((f) => {
    const rows = cut(0, d.rows).filter((i) => foldIds[i] === f);
    const recalls = se.classes.map((c) => rows.filter((i) => d.classes[i] === c)).filter((r) => r.length).map((r) => r.filter((i) => cv.predictions.labels[i] === d.classes[i]).length / r.length);
    return 1 - recalls.reduce((a, b) => a + b) / recalls.length;
  });
  const mean = errors.reduce((a, b) => a + b) / errors.length;
  const expected = Math.sqrt(errors.reduce((t, e) => t + (e - mean) ** 2, 0) / (errors.length - 1) / errors.length);
  check(`... "1se" is one standard error of the fold errors, ${expected.toFixed(4)}`, se.thresholds.rule === "1se" && Math.abs(se.thresholds.errorStandardError - expected) <= 1e-12 && Math.abs(se.thresholds.errorLimit - se.thresholds.minError - expected) <= 1e-12);
}
{
  const d = spectra(30, 30, 9);
  const s = await pw.screenPLSDA({ scatter: [null, pw.snv()] }, [1, 2, 3], d, { refit: false });
  const training = [...new Set(s.foldIds)].map((f) => new Set(d.classes.filter((_, i) => s.foldIds[i] !== f)).size);
  check(`default folds are stratified: ${s.numFolds}, every training set with every class`, s.numFolds === 5 && training.every((k) => k === 3) && [...new Set(s.foldIds)].every((f) => ["A", "B", "C"].every((c) => d.classes.filter((l, i) => l === c && s.foldIds[i] === f).length === 2)));
  const again = await pw.screenPLSDA({ scatter: [null, pw.snv()] }, [1, 2, 3], d, { refit: false, foldIds: s.foldIds });
  check("... the same folds given give the same scores, bit for bit", same(again.models, s.models));
  const few = await pw.screenPLSDA({ scatter: [null] }, [1], d.take(cut(0, 9)), { refit: false });
  check("... no more folds than the smallest class has rows (3)", few.numFolds === 3 && few.folds === 3, JSON.stringify([few.numFolds, few.folds]));
  const grouped = new pw.Dataset({ ...d, groups: d.ids.map((_, i) => `g${Math.floor(i / 5)}`), groupName: "batch" });
  const g = await pw.screenPLSDA({ scatter: [null] }, [1], grouped, { refit: false, groups: true });
  check("... with groups whole groups are held out", d.ids.every((_, i) => g.foldIds[i] === g.foldIds[5 * Math.floor(i / 5)]));
  // The references are not read: other ones, or none, change nothing.
  const other = new pw.Dataset({ ...d, y: Float64Array.from(d.y, () => NaN) });
  const blind = await pw.screenPLSDA({ scatter: [null, pw.snv()] }, [1, 2, 3], other, { refit: false });
  check("the numeric references are not read: without any, the same table", same(blind.models, s.models));
}

// ------------------------------------------------------------ options

section("modelOptions and folds");
{
  const stages = { a: [null, pw.savgol({ window: 11, polyOrder: 2, derivative: 1 })] };
  const split = { method: "venetian", folds: 5 };
  const run = (modelOptions) => pw.screenPLSDA(stages, [1, 2, 3], beerClasses, { ...split, modelOptions });
  const plain = await run({});
  const scaled = await run({ scale: true, algorithm: 2 });
  const template = (s, m, options) => pw.pipeline(...[s.plan[m.pipelineId].steps.a].filter(Boolean), pw.plsda({ components: m.numComponents, ...options }));
  /** For how many of the six models crossValidate of the pipeline with `options` gives the screen's held-out classes. */
  const agreeing = async (s, options) => {
    let count = 0;
    for (const m of s.models) count += same((await pw.crossValidate(template(s, m, options), beerClasses, split)).predictions.labels, s.elitePool.outOfFoldPredictions[s.elitePool.modelIds.indexOf(m.modelId)]);
    return count;
  };
  const [own, without] = [await agreeing(scaled, { scale: true, algorithm: 2 }), await agreeing(scaled, {})];
  check(`scale: the held-out classes are those of plsda({ scale: true }) in ${own} of 6 models; the unscaled pipelines agree in ${without} only`, own === 6 && without < 6 && (await agreeing(plain, {})) === 6);
  // IKPLS 1 and 2 are one model by two ways of computing it: equal to rounding, not in every bit.
  const first = await run({ scale: true, algorithm: 1 });
  const numbers = (s) => s.models.flatMap((m) => [m.rmsec, m.rmsecv]);
  const apart = Math.max(...numbers(scaled).map((v, k) => Math.abs(v - numbers(first)[k])));
  check(`algorithm: 1 and 2 differ in the last bits (${apart.toExponential(1)}), 1 is the default`, apart > 0 && apart <= 1e-12 && same(numbers(first), numbers(await run({ scale: true }))));
  const best = scaled.models[scaled.bestModelId];
  const refit = await template(scaled, best, { scale: true, algorithm: 2 }).fit(beerClasses);
  const model = scaled.bestEstimator.steps.at(-1);
  check("bestEstimator is fitted with the options", model.scale === true && model.algorithm === 2 && model.components === best.numComponents && same(scaled.bestEstimator.scores, refit.scores) && !same(scaled.bestEstimator.scores, plain.bestEstimator.scores), JSON.stringify(model));
  for (const f of [refit, plain.bestEstimator, scaled.bestEstimator, first.bestEstimator]) f.dispose();
}
{
  // The rare class in every third row: three venetian folds leave it out of a training set, three stratified ones do not.
  const base = spectra(30, 20, 21);
  const d = new pw.Dataset({ ...base, classes: base.ids.map((_, i) => (i % 3 ? "a" : "b")), groups: base.ids.map((_, i) => `g${i}`), groupName: "batch" });
  const run = (options, data = d) => pw.screenPLSDA({ a: [null] }, [1], data, { refit: false, ...options });
  const design = async (options, data = d) => (await pw.makeSplits(data, { method: "stratified", labels: true, ...options })).foldIds;
  for (const [options, wanted] of [
    [{}, { numFolds: 5 }],
    [{ folds: 3 }, { numFolds: 3 }],
    [{ splitSeed: 9 }, { numFolds: 5, seed: 9 }],
    [{ method: "stratified", folds: 4, splitSeed: 9 }, { numFolds: 4, seed: 9 }],
  ]) check(`${JSON.stringify(options)}: stratified folds, those of makeSplits(${JSON.stringify(wanted)})`, same((await run(options)).foldIds, await design(wanted)));
  for (const [options, wanted] of [
    [{}, { folds: 5, seed: 2300 }],
    [{ seed: 77 }, { folds: 5, seed: 2300 }],
    [{ method: "stratified", splitSeed: 9 }, { folds: 5, seed: 9 }],
    [{ folds: 3, splitSeed: 4 }, { folds: 3, seed: 4 }],
    [{ method: "stratified", folds: 4, groups: true, blockSize: 1 }, { folds: 4, seed: 2300 }],
  ]) {
    const { method, folds, splitSeed: seed, numFolds, foldIds } = await run(options);
    check(`${JSON.stringify(options)} is recorded: method "stratified", ${JSON.stringify(wanted)}`, same({ method, folds, seed, numFolds }, { method: "stratified", ...wanted, numFolds: wanted.folds }) && same(foldIds, await design({ numFolds: folds, seed, ...(options.groups ? { groups: true } : {}) })), JSON.stringify({ method, folds, seed, numFolds }));
  }
  // `seed` and `splitSeed` of the result are the options of these names: given back they repeat the screen.
  const wide = { a: [null, pw.snv(), pw.meanCenter()], b: [null, pw.savgol({ window: 5, polyOrder: 2 }), pw.standardScale()] };
  for (const [name, split] of [["screenPLS", {}], ["screenPLS", { method: "kfold", splitSeed: 4 }], ["screenPLSDA", {}], ["screenPLSDA", { splitSeed: 4 }], ["screenPLSDA", { method: "kfold", splitSeed: 4 }]]) {
    const screen = (options) => pw[name](wide, [1], beerClasses, { mode: "random", numPipelines: 4, refit: false, ...options });
    const { seed, splitSeed, method, folds, plan, foldIds, models } = await screen({ seed: 77, ...split });
    const again = await screen({ seed, splitSeed, method, folds });
    check(`${name} ${JSON.stringify(split)}, seed: 77: recorded with splitSeed ${splitSeed}, and both given back draw the same plan and folds`, seed === 77 && splitSeed === (split.splitSeed ?? (name === "screenPLS" ? 0 : 2300)) && same([again.plan.map((r) => r.recipe), again.foldIds, again.models], [plan.map((r) => r.recipe), foldIds, models]), JSON.stringify({ seed, splitSeed }));
    const other = await screen({ ...split, seed: 78 });
    check("... another seed draws another plan on the same folds", !same(other.plan.map((r) => r.recipe), plan.map((r) => r.recipe)) && same(other.foldIds, foldIds));
  }
  // The same where the plan is given: `seed` draws its rows.
  const wholePlan = pw.screeningPlan(wide);
  for (const name of ["screenPLS", "screenPLSDA"]) {
    const recipes = async (seed) => {
      const result = await pw[name](wholePlan, [1], beerClasses, { mode: "random", numPipelines: 4, refit: false, seed });
      return { seed: result.seed, plan: result.plan.map((r) => r.recipe) };
    };
    const [one, again, other] = [await recipes(77), await recipes(77), await recipes(78)];
    check(`${name} of a plan, mode "random": its seed draws 4 of the ${wholePlan.length} rows, the same again and others with another seed`, wholePlan.length === 9 && one.seed === 77 && one.plan.length === 4 && same(again, one) && !same(other.plan, one.plan), JSON.stringify([one, other]));
    const stages = await pw[name](wide, [1], beerClasses, { mode: "random", numPipelines: 4, refit: false, seed: 77 });
    check("... the rows that the stages give with this seed", same(stages.plan.map((r) => r.recipe), one.plan), JSON.stringify([stages.plan.map((r) => r.recipe), one.plan]));
  }
  const given = await pw.screenPLS({ a: [null] }, [1], beerClasses, { foldIds: beerClasses.ids.map((_, i) => i % 4), seed: 77, refit: false });
  check("... with the folds given as foldIds too", given.seed === 77 && given.splitSeed === 0 && given.method === "foldIds");
  // A refusal of the folds' seed names the option the caller gave: `seed` is another one here.
  const byFour = beerClasses.ids.map((_, i) => i % 4);
  for (const [name, call] of [
    ["screenPLS", (options) => pw.screenPLS({ a: [null] }, [1], beerClasses, { refit: false, ...options })],
    ["screenPLSDA", (options) => pw.screenPLSDA({ a: [null] }, [1], beerClasses, { refit: false, ...options })],
    ["randomSearch", (options) => pw.randomSearch(({ components }) => pw.pipeline(pw.pls({ components })), { components: [1, 2] }, beerClasses, options)],
  ]) {
    await refused(`${name} { splitSeed: -1 }`, () => call({ splitSeed: -1 }), "INVALID_SPLIT", undefined, /^splitSeed must be a whole number from 0 to 4294967295; got -1/);
    await refused(`${name} { method: "kfold", splitSeed: 1.5 }`, () => call({ method: "kfold", splitSeed: 1.5 }), "INVALID_SPLIT", undefined, /^splitSeed must be/);
    await refused(`${name} { foldIds, seed, splitSeed }`, () => call({ foldIds: byFour, seed: 77, splitSeed: 3 }), "INVALID_SPLIT", undefined, /^Give foldIds or the split options \(splitSeed\), not both/);
    await refused(`${name} { seed: -1 }: the draw's`, () => call({ seed: -1 }), "INVALID_OPTION", undefined, /^seed must be a whole number/);
  }
  await refused("blockSize with stratified folds: it belongs to venetian blinds", () => run({ method: "stratified", blockSize: 7 }), "INVALID_SPLIT", "patworks:modelSelection:InvalidSplitSettings", /venetian/);
  await refused("a blockSize that is no number", () => run({ method: "stratified", blockSize: "x" }), "INVALID_SPLIT", null, /blockSize must be a whole number/);
  check("folds and splitSeed change the folds", !same(await design({ numFolds: 5 }), await design({ numFolds: 5, seed: 9 })));
  check("another design by its name or blockSize", same((await run({ method: "venetian" })).foldIds, d.ids.map((_, i) => i % 5)) && same((await run({ blockSize: 2 })).foldIds, d.ids.map((_, i) => Math.floor(i / 2) % 5)));
  await refused('... with { method: "venetian", folds: 3 } a class is missing', () => run({ method: "venetian", folds: 3 }), "NO_SUCCESSFUL_CANDIDATES", null, /MissingTrainingClass/);
  // Groups of three rows, a class each: 4 groups of the rarer class.
  const third = (i) => Math.floor(i / 3);
  const grouped = new pw.Dataset({ ...d, classes: d.ids.map((_, i) => (third(i) % 3 ? "a" : "b")), groups: d.ids.map((_, i) => `g${third(i)}`) });
  const g = await run({ method: "stratified", groups: true }, grouped);
  check('groups with method "stratified": whole groups, no more folds than a class has groups (4)', g.numFolds === 4 && g.folds === 4 && same(g.foldIds, await design({ numFolds: 4, groups: true }, grouped)) && d.ids.every((_, i) => g.foldIds[i] === g.foldIds[3 * third(i)]));
  await refused("more stratified folds than the smallest class has rows", () => run({ folds: 11 }), "INVALID_SPLIT", "patworks:modelSelection:InsufficientClasses");
  await refused("a number of folds that is none", () => run({ folds: 2.5 }), "INVALID_SPLIT", null, /folds must be a whole number/);
  await refused("foldIds and a method", () => run({ method: "stratified", foldIds: d.ids.map((_, i) => i % 5) }), "INVALID_SPLIT", null, /not both/);
}

// ------------------------------------------------------------ no finite ratio

section("A model that fits the calibration rows exactly (RMSEC 0)");
{
  // Rows of whole numbers, the last the response, the class whether it is above 1.
  const tiny = (rows) =>
    new pw.Dataset({
      name: "tiny", X: Float64Array.from(rows.flatMap((r) => r.slice(0, 3))), y: Float64Array.from(rows, (r) => r[3]), axis: Float64Array.of(1, 2, 3), axisName: "x", axisUnit: "nm", responseName: "y", responseUnit: "",
      ids: rows.map((_, i) => `s${i}`), roles: rows.map(() => "calibration"), sourceRows: rows.map((_, i) => i), classes: rows.map((r) => (r[3] > 1 ? "A" : "B")), className: "Class",
    });
  const stages = { a: [null, pw.meanCenter()] };
  // Pipelines: raw, centred. In every case the ratio of two models is infinite.
  const CASES = {
    screenPLS: [[[0, 3, 0, 2], [0, 3, 2, 0], [0, 3, 2, 0], [2, 2, 1, 2], [0, 1, 2, 2], [2, 3, 2, 0]], [2, 3]],
    screenPLSDA: [[[3, 0, 0, 1], [3, 0, 3, 3], [2, 2, 0, 0], [2, 2, 0, 1], [3, 0, 3, 3], [2, 2, 3, 2]], [1, 3]],
  };
  for (const [name, [rows, exact]] of Object.entries(CASES)) {
    const s = await pw[name](stages, [1, 2], tiny(rows), { refit: false });
    const finite = [0, 1, 2, 3].filter((i) => !exact.includes(i));
    check(`${name}: models ${exact.join(" and ")} have ratio Infinity and rank null, the others ranks 1 and 2`, s.models.every((m) => m.status === "passed") && same(where(s.models.map((m) => ({ infinite: m.ratio === Infinity })), "infinite"), exact) && exact.every((i) => s.models[i].rank === null) && same(finite.map((i) => s.models[i].rank).sort(), [1, 2]), JSON.stringify(s.models.map((m) => [m.ratio, String(m.rank)])));
    check("... and no place in the elite pool", same([...s.elitePool.modelIds].sort(), finite) && finite.includes(s.bestModelId), JSON.stringify(s.elitePool.modelIds));
  }
  const none = tiny([[2, 1, 2, 3], [1, 1, 3, 3], [2, 3, 3, 1], [0, 3, 2, 1], [2, 3, 3, 1], [1, 1, 3, 3]]);
  await refused("a screen in which every ratio is infinite, saying that and not that the models failed", () => pw.screenPLS(stages, [1, 2], none), "NO_SUCCESSFUL_CANDIDATES", "patworks:modelSelection:NoSuccessfulCandidates", /^None of the 4 screened models can be ranked\. 4 ran but fit the calibration rows exactly \(RMSEC 0\)/);
  // A class whose rows all have weight 0 leaves the balanced error undefined.
  const d = spectra(24, 20, 13);
  const weights = Float64Array.from(d.classes, (c) => (c === d.classes[0] ? 0 : 1));
  await refused("a screen without a score, a class having no weight", () => pw.screenPLSDA({ a: [null] }, [1, 2], d, { weights }), "NO_SUCCESSFUL_CANDIDATES", "patworks:modelSelection:NoSuccessfulCandidates", /^None of the 2 screened models can be ranked\. 2 ran without a finite balancedErrorCV\. \(/);
  await refused("... with a pipeline that fails beside them", () => pw.screenPLS({ a: [null, pw.pca({ numComponents: 1 })] }, [2], none), "NO_SUCCESSFUL_CANDIDATES", null, /None of the 2 .* 1 ran but .* 1 failed\. First failure \[patworks:regression:TooManyComponents\]/);
}

// ------------------------------------------------------------ refusals

section("What is refused");
{
  const d = spectra(24, 20, 13);
  const { foldIds } = await stratified(d, 13);
  const stages = { scatter: [null, pw.snv()] };
  const labelled = (classes) => new pw.Dataset({ ...d, classes });
  const id = (name) => `patworks:modelSelection:${name}`;
  await refused("one class", () => pw.screenPLSDA(stages, [1, 2], labelled(d.classes.map(() => "A")), { foldIds }), "INVALID_LABELS", id("TooFewClasses"));
  await refused("a negative tolerance", () => pw.screenPLSDA(stages, [1, 2], d, { foldIds, errorTolerance: -1 }), "INVALID_OPTION", id("InvalidErrorTolerance"));
  await refused("a row without a label", () => pw.screenPLSDA(stages, [1, 2], labelled([...d.classes.slice(1), ""]), { foldIds }), "INVALID_LABELS");
  await refused("no labels", () => pw.screenPLSDA(stages, [1, 2], new pw.Dataset({ ...d, classes: undefined }), { foldIds }), "NO_CLASSES");
  // Folds in class order leave a class out of a training set.
  const order = cut(0, 24).sort((a, b) => (a % 3) - (b % 3) || a - b);
  const sorted = d.take(order);
  const blocked = { method: "contiguous", folds: 3, refit: false };
  await refused("a training set without one class", () => pw.screenPLSDA(stages, [1, 2], sorted, { ...blocked, errorAction: "error" }), "SCREEN_FAILED", id("MissingTrainingClass"));
  await refused("... for every model", () => pw.screenPLSDA(stages, [1, 2], sorted, blocked), "NO_SUCCESSFUL_CANDIDATES", id("NoSuccessfulCandidates"));
  await refused("a class of one row, with the default folds", () => pw.screenPLSDA(stages, [1], labelled(["D", ...d.classes.slice(1)])), "INVALID_SPLIT", id("InsufficientClasses"));
  await refused("options of screenPLS", () => pw.screenPLSDA(stages, [1], d, { rmsecvTolerance: 0.05 }), "INVALID_OPTION");
  await refused('choose: "lowest-rmsecv"', () => pw.screenPLSDA(stages, [1], d, { choose: "lowest-rmsecv" }), "INVALID_OPTION");
  await refused("a stage named like a score", () => pw.screenPLSDA({ balancedErrorCV: [null, pw.snv()] }, [1], d), "INVALID_OPTION", id("ReservedStageName"));
  const learns = { OSC: pw.osc(), EISC: pw.eisc(), CovSelSelector: pw.covSelSelector({ topK: 3 }) };
  for (const [name, step] of Object.entries(learns)) {
    let fitted = 0;
    await refused(`${name}, before anything is fitted`, () => pw.screenPLSDA({ a: [pw.snv(), step] }, [1], d, { onProgress: () => fitted++ }), name === "EISC" ? "INVALID_STEP" : "UNSUPPORTED_PIPELINE", null, new RegExp(name));
    await refused(`${name} in a branch of a plan`, () => pw.screenPLSDA(pw.screeningPlan({ a: [pw.snv(), pw.featureUnion([["b", step]])] }), [1], d, { onProgress: () => fitted++ }), name === "EISC" ? "INVALID_STEP" : "UNSUPPORTED_PIPELINE", null, /Branch "b"/);
    check(`${name}: no pipeline was evaluated`, fitted === 0);
  }
  const partial = await pw.screenPLSDA({ a: [null, pw.pca({ numComponents: 2 })] }, [2, 3], d, { foldIds, refit: false });
  check("a count a pipeline cannot have fails that model alone", same(partial.models.map((m) => m.status), ["passed", "passed", "passed", "failed"]) && partial.models[3].errorId === "patworks:regression:TooManyComponents" && partial.models[3].rank === null && Number.isNaN(partial.models[3].balancedErrorCV), JSON.stringify(partial.models[3]));
  check("... and has no place in the elite pool", same([...partial.elitePool.modelIds].sort(), [0, 1, 2]) && partial.elitePool.outOfFoldPredictions.every((l) => l.length === 24));
  const regression = await pw.screenPLS({ a: [null, pw.pca({ numComponents: 2 })] }, [2, 3], d, { folds: 4, refit: false });
  check("... nor in screenPLS's", regression.models[3].status === "failed" && regression.models[3].rank === null && same([...regression.elitePool.modelIds].sort(), [0, 1, 2]), JSON.stringify(regression.elitePool.modelIds));
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nscreenPLSDA holds.");
process.exit(failures ? 1 : 0);
