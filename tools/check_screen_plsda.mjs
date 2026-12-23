#!/usr/bin/env node
// pw.screenPLSDA through the built WebAssembly modules:
//   - four screens of five pipelines and five counts on beer against NumPy
//     (tools/make_screen_plsda_reference.py ->
//     crates/patworks-core/tests/fixtures/screen_plsda_reference.json): the
//     held-out classes, every score, limits, ranks, Pareto front, sweet spot;
//   - the assertions of PATworks' ScreenPLSDATest (its spectra come from
//     MATLAB's randn, so on spectra made here in the same way): every model is
//     its pipeline cross-validated, "1se", default folds, refused inputs;
//   - what is refused, and that no step ever sees the numeric references.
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
];
check("the reference has these pipelines", same(reference.pipelines.map((p) => p.map((s) => s.step)), [["MeanCenter"], ["SNV"], ["SavGol"], ["MSC"], ["ColumnTransformer"]]));
const beerClasses = pw.datasets.withClasses(cal, reference.labels);
const counts = Array.from({ length: reference.components }, (_, k) => k + 1);
const SCORES = ["errorRateCal", "errorRateCV", "balancedErrorCV", "rmsec", "rmsecv", "ratio"];
for (const c of reference.screens) {
  const run = (options) => pw.screenPLSDA({ step: PIPELINES }, counts, beerClasses, { method: "venetian", folds: c.folds, topK: 25, refit: false, ...(c.weights ? { weights: c.weights } : {}), ...options });
  if (!c.rankings.length) {
    // A class without weight has no recall, so no model has a balanced error.
    await refused(`${c.name}: no model can be ranked`, () => run({}), "NO_SUCCESSFUL_CANDIDATES", "patworks:modelSelection:NoSuccessfulCandidates");
    continue;
  }
  const screen = await run({});
  check(`${c.name}: classes and ${c.models.length} models`, same(screen.classes, reference.classes) && screen.models.length === c.models.length && screen.numPipelines === 5);
  let worst = 0;
  for (const [i, m] of c.models.entries()) for (const k of SCORES) worst = Math.max(worst, Math.abs(screen.models[i][k] - m[k]) / Math.max(1e-3, Math.abs(m[k])));
  check(`${c.name}: ${SCORES.join(", ")} (largest relative difference ${worst.toExponential(1)}, limit 1e-11)`, worst <= 1e-11);
  check(`${c.name}: accuracyCV and balancedAccuracyCV are 1 minus the errors (1e-15, PATworks' test)`, screen.models.every((m) => Math.abs(m.accuracyCV - (1 - m.errorRateCV)) <= 1e-15 && Math.abs(m.balancedAccuracyCV - (1 - m.balancedErrorCV)) <= 1e-15));
  const pool = screen.elitePool;
  check(`${c.name}: the held-out classes of all ${pool.modelIds.length} models of the elite pool`, pool.modelIds.length === 25 && pool.modelIds.every((id, k) => same(pool.outOfFoldPredictions[k], c.models[id].outOfFold.map((p) => reference.classes[p]))));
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
  check("... no more folds than the smallest class has rows (3)", few.numFolds === 3);
  const grouped = new pw.Dataset({ ...d, groups: d.ids.map((_, i) => `g${Math.floor(i / 5)}`), groupName: "batch" });
  const g = await pw.screenPLSDA({ scatter: [null] }, [1], grouped, { refit: false, groups: true });
  check("... with groups whole groups are held out", d.ids.every((_, i) => g.foldIds[i] === g.foldIds[5 * Math.floor(i / 5)]));
  // The references are not read: other ones, or none, change nothing.
  const other = new pw.Dataset({ ...d, y: Float64Array.from(d.y, () => NaN) });
  const blind = await pw.screenPLSDA({ scatter: [null, pw.snv()] }, [1, 2, 3], other, { refit: false });
  check("the numeric references are not read: without any, the same table", same(blind.models, s.models));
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
