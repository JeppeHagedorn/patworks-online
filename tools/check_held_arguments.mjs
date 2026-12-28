#!/usr/bin/env node
// What a caller changes right after a call does not reach its result. Every
// function of the API that waits (a fit in each fold, a refit, a file read)
// is called twice with the same arguments: once left alone, and once with
// every array, number, text, option and function of its arguments changed
// before the first wait is over. Both results must be the same, bit for bit.
//
// Files that load with the first call of a function (laterParts) are one more
// wait: their functions are called once more as that first call.
//
// The list below is complete by a rule about the source: a function whose
// body waits runs on copies (viaCopies() or stable() of what it was given),
// and every function that does so has a call here.
//
//   node tools/check_held_arguments.mjs
//
// Exits non-zero on any failure.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { STUDIES } from "../web/example-studies.js";
import * as pw from "../web/patworks.js";
import { laterParts, opened } from "./later_parts.mjs";
import { matFile } from "./mat_writer.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const json = (path) => JSON.parse(readFileSync(root + path, "utf8"));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
await pw.loadExtras(); // the arguments are copied in any case until it is loaded

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};

// -------------------------------------------------- change and compare

const isPlain = (v) => [Object.prototype, null].includes(Object.getPrototypeOf(v));
/** Change everything a caller can change in `v`, in place: datasets, lists, options, predictions, pipelines' steps. */
function change(v, seen = new Set()) {
  if (v === null || typeof v !== "object" || seen.has(v)) return;
  seen.add(v);
  if (ArrayBuffer.isView(v)) {
    const step = v instanceof Float64Array ? 1.7 : 1;
    for (let i = 0; i < v.length; i++) v[i] = v[i] * step + 1 + (i % 3);
    return;
  }
  const own = isPlain(v) || Array.isArray(v) || ["Dataset", "SampleTable"].includes(v.constructor?.name) || Array.isArray(v.steps) || "values" in v || "labels" in v;
  if (!own || /^Fitted/.test(v.constructor?.name)) return;
  const fixed = Object.isFrozen(v);
  for (const key of Object.keys(v)) {
    const x = v[key];
    if (x !== null && typeof x === "object") change(x, seen);
    else if (fixed || !Object.getOwnPropertyDescriptor(v, key).writable) continue;
    else if (typeof x === "number") v[key] = x + 1;
    else if (typeof x === "string") v[key] = `changed ${key}`;
    else if (typeof x === "boolean") v[key] = !x;
    else if (typeof x === "function") v[key] = () => { throw new Error("the function given after the call"); };
  }
  if (!fixed && Array.isArray(v)) v.reverse();
}

/** `v` as text: every number exactly, every field; of an engine object also what it predicts for `probe`. */
async function text(v, probe) {
  const seen = new Set();
  const say = (x) => {
    if (typeof x === "number") return String(x);
    if (x === undefined || x === null || typeof x !== "object") return typeof x === "function" ? "function" : JSON.stringify(x) ?? "undefined";
    if (seen.has(x)) return "again";
    seen.add(x);
    if (x instanceof Error) return `error ${x.code} ${x.message}`;
    if (ArrayBuffer.isView(x) || Array.isArray(x)) return `[${Array.from(x, say)}]`;
    return `${x.constructor?.name}{${Object.keys(x).filter((key) => key !== "__wbg_ptr").map((key) => `${key}:${say(x[key])}`)}}`;
  };
  let out = say(v);
  for (const model of [v, v?.bestEstimator, v?.model]) if (typeof model?.predict === "function" && probe) out += say(await model.predict(probe).catch((error) => error));
  return out;
}

const called = new Set();
/** `call(...build())` left alone and with its arguments changed at once; `names`: the functions in web/patworks.js it stands for. */
async function held(names, what, build, call, { probe = null } = {}) {
  for (const name of [names].flat()) called.add(name);
  const settle = async (promise) => text(await promise.catch((error) => error), probe);
  const run = async (args) => call(...args);
  const plain = await settle(run(build()));
  const args = build();
  const promise = run(args);
  promise.catch(() => {});
  change(args);
  const changed = await settle(promise);
  let at = 0;
  while (at < plain.length && plain[at] === changed[at]) at++;
  const around = (t) => t.slice(Math.max(0, at - 60), at + 60);
  check(what, plain === changed && !plain.startsWith("error"), plain.startsWith("error") ? plain.slice(0, 300) : `${around(plain)}\n      -> ${around(changed)}`);
}

// ----------------------------------------------------------------- data

const source = json("tools/fixtures/contract_data.json");
const n = source.y.length; // 36
/** A new copy at every call: 36 rows, with groups, classes and information about the samples. */
const study = (rows = null, more = {}) => {
  const d = new pw.Dataset({
    name: "contract", X: Float64Array.from(source.X.flat()), y: Float64Array.from(source.y), axis: Float64Array.from(source.axis), axisName: "wavelength", axisUnit: "nm", responseName: "y", responseUnit: "%",
    ids: source.y.map((_, i) => `r${i}`), roles: source.y.map(() => "calibration"), sourceRows: source.y.map((_, i) => i), groups: source.y.map((_, i) => `g${Math.floor(i / 6)}`), groupName: "batch", classes: source.y.map((_, i) => (i % 2 ? "b" : "a")),
    samples: [{ name: "Temperature (°C)", values: source.y.map((_, i) => 20 + i) }, { name: "Site", values: source.y.map((_, i) => `s${i}`) }, { name: "Time", type: "time", values: source.y.map((_, i) => `2026-01-31 14:${String(i + 10)}`) }], ...more,
  });
  return rows ? d.take(rows) : d;
};
const every = (k, r) => [...Array(n).keys()].filter((i) => i % k === r);
const rest = (k, r) => [...Array(n).keys()].filter((i) => i % k !== r);
const probe = study(every(4, 1));
const folds = () => Array.from({ length: n }, (_, i) => i % 4);
const pls = (components = 2, ...steps) => pw.pipeline(...steps, pw.pls({ components }));
const weights = () => Array.from({ length: n }, (_, i) => 1 + (i % 3));
/** A score of the caller's own: a function in the options. */
const worst = (truth, predicted) => Array.from(truth).reduce((s, t, i) => Math.max(s, Math.abs(t - predicted[i])), 0);
const model = await pls(2, pw.snv()).fit(study());
const plain = await pls(2).fit(study());

console.log("\nCross-validation and the searches\n");
await held("crossValidate", "crossValidate()", () => [pls(3, pw.snv()), study(), { foldIds: folds() }], pw.crossValidate);
await held("crossValidate", "crossValidate() that refits here", () => [pls(2, pw.recursivePLSSelector({ numComponents: 2 }) ), study(), { foldIds: folds() }], pw.crossValidate);
await held("crossValidate", "crossValidate() with a scoring function and weights", () => [pls(3), study(), { foldIds: folds(), scoring: worst, weights: weights() }], pw.crossValidate);
await held("crossValidate", "crossValidate() of plsda()", () => [pw.pipeline(pw.snv(), pw.plsda({ components: 2 })), study(), { foldIds: folds() }], pw.crossValidate);
await held("crossValidate", "crossValidate() of knn()", () => [pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 })), study(), { foldIds: folds() }], pw.crossValidate);
await held("crossValidate", "crossValidate() of cls()", () => [pw.pipeline(pw.cls({ algorithm: "ls" })), study(), { foldIds: folds() }], pw.crossValidate);
await held("crossValidate", "crossValidate() with splits", () => [pls(2), study(), { splits: [{ trainIndices: rest(4, 0), testIndices: every(4, 0) }, { trainIndices: rest(4, 1), testIndices: every(4, 1) }] }], pw.crossValidate);
/** `scans` with two responses, and rows without one of them. */
const twoResponses = (scans = study()) => {
  const { y, responseName, responseUnit, ...others } = scans;
  return new scans.constructor({ ...others, Y: Float64Array.from(y).reduce((Y, v, i) => Y.fill(i === 7 ? NaN : v, 2 * i, 2 * i + 1).fill(i === 9 ? NaN : v ** 2 + i / 10, 2 * i + 1), new Float64Array(2 * y.length)), responseNames: ["y", "z"], responseUnits: ["%", "g"] });
};
/** The mean absolute error of all responses together. */
const ofAll = (truth, predicted, w) => truth.reduce((sum, row, i) => sum + w[i] * row.reduce((t, v, j) => t + Math.abs(v - predicted[i][j]), 0), 0);
const omitting = (from = pw) => from.pipeline(from.msc(), from.pls({ components: 2, missingY: "omit" }));
await held("crossValidate", "crossValidate() of several responses", () => [omitting(), twoResponses(), { foldIds: folds(), scoring: ofAll, weights: weights() }], pw.crossValidate);
await held("crossValidate", "crossValidate() of several responses with splits", () => [omitting(), twoResponses(), { splits: [{ trainIndices: rest(4, 0), testIndices: every(4, 0) }, { trainIndices: rest(4, 1), testIndices: every(4, 1) }] }], pw.crossValidate);
await held("crossValidate", "crossValidate() of rows without a reference", () => [omitting(), twoResponses().response("z"), { foldIds: folds() }], pw.crossValidate);
await held([], "fit() of several responses", () => [omitting(), twoResponses()], async (template, scans) => (await template.fit(scans)).predict(probe));
const factory = ({ k, step }) => pls(k, ...(step ? [pw[step]()] : []));
await held("searchGrid", "gridSearch()", () => [factory, [{ k: 1 }, { k: 2, step: "snv" }], study(), { foldIds: folds(), scoring: worst, direction: "minimize", weights: weights() }], pw.gridSearch, { probe });
await held(["randomSearch", "searchGrid"], "randomSearch()", () => [factory, { k: [1, 2, 3], step: [null, "snv"] }, study(), { numCandidates: 3, seed: 5, foldIds: folds() }], pw.randomSearch, { probe });
await held("nestedValidate", "nestedValidate()", () => [(train, inner) => pw.gridSearch(factory, [{ k: 1 }, { k: 2 }], train, inner), study(), { foldIds: Array.from({ length: n }, (_, i) => Math.floor(i / 12)), weights: weights() }], pw.nestedValidate);
await held("permutationTest", "permutationTest()", () => [pls(2, pw.snv()), study(), { numPermutations: 5, cv: { foldIds: folds() }, returnPermutations: true }], pw.permutationTest);
await held("plsPathSearch", "plsPathSearch()", () => [[[pw.snv()], []], [1, 2], study(), { foldIds: folds(), weights: weights(), refit: true }], pw.plsPathSearch, { probe });
await held("plsdaPathSearch", "plsdaPathSearch()", () => [[[pw.snv()], []], [1, 2], study(), { foldIds: folds(), refit: true }], pw.plsdaPathSearch, { probe });
for (const [name, more] of [["intervalPLSSearch", {}], ["multiIntervalPLSSearch", { maxIntervals: 2 }]]) {
  await held(name, `${name}() with scale and steps, and its refit`, () => [study(), { width: 10, components: [1, 2], scale: true, steps: [pw.snv()], foldIds: folds(), ...more }], pw[name], { probe });
  await held(name, `${name}() with preprocessingCandidates`, () => [study(), { width: 10, components: [1, 2], preprocessingCandidates: [[], [pw.savgol({ window: 5, polyOrder: 2, derivative: 1 })]], foldIds: folds(), ...more }], pw[name], { probe });
}
await held("screenPLS", "screenPLS()", () => [{ scatter: [null, pw.snv()] }, [1, 2], study(), { foldIds: folds(), weights: weights() }], pw.screenPLS, { probe });
await held("screenPLSDA", "screenPLSDA()", () => [{ scatter: [null, pw.snv()] }, [1, 2], study(), { foldIds: folds() }], pw.screenPLSDA, { probe });
await held("selectionStability", "selectionStability()", () => [(train) => [train.rows % 7, Math.round(Math.abs(train.y[0])) % 5], study(), { numResamples: 5 }], pw.selectionStability);

console.log("\nModels made of models, and what is said of one\n");
await held("ConformalTemplate.fit", "splitConformal().fit()", () => [study()], (d) => pw.splitConformal(pls(2, pw.snv())).fit(d), { probe });
await held("ConformalTemplate.fitCalibration", "splitConformal().fitCalibration()", () => [study(rest(4, 0)), study(every(4, 0)), { calibrationGroups: every(4, 0).map(String) }], (...args) => pw.splitConformal(pls(2, pw.snv())).fitCalibration(...args), { probe });
const conformal = await pw.splitConformal(pls(2, pw.snv())).fit(study());
await held("weightedR2", "score() of a conformal model", () => [study(), { weights: weights() }], (...args) => conformal.score(...args));
await held("EnsembleTemplate.fit", "predictionEnsemble().fit()", () => [study()], (d) => pw.predictionEnsemble([pls(1), pls(2, pw.snv())], { cvWeighting: true }).fit(d), { probe });
const ensemble = await pw.predictionEnsemble([pls(1), pls(2, pw.snv())]).fit(study());
await held("FittedEnsemble.members", "predict() of an ensemble", () => [study()], (d) => ensemble.predict(d));
await held("FittedEnsemble.members", "predictMembers() of an ensemble", () => [study()], (d) => ensemble.predictMembers(d));
{
  // Blocks by sample id: the rows of each, its groups and the references beside them.
  const blocks = () => ({ first: study(), second: study() });
  const given = () => ({ y: source.y.map((v) => v + 1), sampleIds: study().ids.slice() });
  const multi = pw.multiBlockRegressor({ estimator: pw.pls({ components: 2 }), preprocessing: { first: [pw.groupCenterStep()] } });
  await held("fitMultiBlock", "multiBlockRegressor().fit()", () => [blocks(), given()], (...args) => multi.fit(...args), { probe });
  const fitted = await multi.fit(blocks());
  await held("FittedMultiBlock", "diagnostics() of a multi-block model", () => [blocks(), given()], (...args) => fitted.diagnostics(...args));
  await held("FittedMultiBlock", "score() of a multi-block model", () => [blocks(), given()], (...args) => fitted.score(...args));
}
await held("weightedR2", "score() of an ensemble", () => [study(), { weights: weights() }], (...args) => ensemble.score(...args));
await held("biasCorrected", "biasCorrected().fit()", () => [study(), { input: "predictions", predictions: Float64Array.from(source.y, (v) => 2 * v + 1) }], (...args) => pw.biasCorrected(plain).fit(...args), { probe });
await held("biasCorrected", "correctBias()", () => [plain, study(), { useSlope: true }], pw.correctBias, { probe });
const corrected = await pw.biasCorrected(plain).fit(study());
await held("FittedBiasCorrected.predict", "predict() of a bias correction", () => [study()], (d) => corrected.predict(d));
await held("rowsApart", "predict() with onError \"row\"", () => [study(null, { X: Float64Array.from(source.X.flat(), (v, i) => (i === 3 ? NaN : v)) }), { onError: "row" }], (...args) => model.predict(...args));
const gateway = await pw.predictionGateway(model);
await held("PredictionGateway.predict", "predict() of a gateway", () => [study()], (d) => gateway.predict(d));
await held("permutationImportance", "permutationImportance()", () => [model, study(), { variableGroups: [[0, 1], { start: study().axis[4], end: study().axis[6] }], variableGroupNames: ["a", "b"], numRepeats: 2, weights: weights(), reference: Float64Array.from(source.y) }], (...args) => pw.permutationImportance(...args));
const halves = () => [Array.from({ length: Math.floor(study().cols / 2) }, (_, j) => j), Array.from({ length: Math.ceil(study().cols / 2) }, (_, j) => Math.floor(study().cols / 2) + j)];
await held("permutationShapley", "permutationShapley()", () => [model, study(every(4, 1)), study(), { variableGroups: halves(), numPermutations: 3 }], (...args) => pw.permutationShapley(...args));
await held("partialDependence", "partialDependence()", () => [model, study(), { feature: 4, grid: Float64Array.of(0.1, 0.2, 0.3), variableGroups: [[0, 1], [4]] }], (...args) => pw.partialDependence(...args));
await held("accumulatedLocalEffects", "accumulatedLocalEffects()", () => [model, study(), { feature: 4, edges: Float64Array.of(-9, 0.2, 9), variableGroups: [[0, 1], [4]] }], (...args) => pw.accumulatedLocalEffects(...args));
for (const [name, more] of [["fitCLS", {}], ["fitPACLS", { numResidualComponents: 1 }]]) {
  const mixture = await pw[name](study(), undefined, more);
  await held("FittedMixtureModel.diagnostics", `diagnostics() of ${mixture.method}`, () => [study()], (...args) => mixture.diagnostics(...args));
  await held("FittedMixtureModel.score", `score() of ${mixture.method}`, () => [study(), undefined, { sampleWeights: weights() }], (...args) => mixture.score(...args));
  await held("FittedMixtureModel.score", `score() of ${mixture.method} with a reference`, () => [study(), source.y.map((v) => [v + 0.1])], (...args) => mixture.score(...args));
}
const resolved = await pw.mcr(study(), { numComponents: 2 });
await held("mcr", "score() of an mcr() result", () => [study(), source.y.map((v) => [v, v + 0.1]), { sampleWeights: weights() }], (...args) => resolved.score(...args));
await held("summarizeWorkflow", "summarizeWorkflow()", () => [model, study(), { test: study(every(3, 0)) }], pw.summarizeWorkflow);
await held("limitOfDetection", "limitOfDetection()", () => [model, study(), { test: study(every(3, 0)), cvPredictions: Float64Array.from(source.y, (v) => v + 0.1) }], pw.limitOfDetection);
await held("pairedModelComparison", "pairedModelComparison()", () => [study(), ...[0.1, 0.2].map((e) => ({ ids: study().ids, values: Float64Array.from(source.y, (v, i) => v + e * (i % 3)) })), { weights: weights() }], pw.pairedModelComparison);
const scaled = await pw.pipeline(pw.msc(), pw.snv(), pw.pls({ components: 2 })).fit(study());
await held("normalizationReport", "normalizationReport()", () => [scaled, study(every(3, 0)), { fitOn: study(), step: 1 }], pw.normalizationReport);
await held("challengeModel", "challengeModel()", () => [plain, study(), "offset", [0, 0.01], { limit: 1 }], pw.challengeModel);
const nested = json("crates/patworks-core/tests/fixtures/precision_patworks.json").precision.nestedStudy;
await held("assessSpectralPrecision", "assessSpectralPrecision()", () => [structuredClone(nested.X), structuredClone(nested.study), { scansPerResult: [4], numSimulations: 0, model: [2, -1] }], pw.assessSpectralPrecision);
await held("propagateSpectralUncertainty", "propagateSpectralUncertainty()", () => [plain, study(every(4, 0)), { noiseSD: 0.01, numSimulations: 20 }], pw.propagateSpectralUncertainty);
await held("exportModel", "exportModel()", () => [plain, { calibration: study() }], pw.exportModel);
await held("exportBundle", "exportBundle()", () => [plain, study(every(4, 0)), { calibration: study() }], pw.exportBundle);
const grownAndPredicted = async (forest, d, options) => { const fitted = await forest.fit(d, options); return [fitted, await fitted.predict(probe)]; };
await held("RegressorPipeline.fit", "fit() with onProgress of randomForestRegressor()", () => [pw.pipeline(pw.snv(), pw.randomForestRegressor({ numTrees: 20, numPredictorsToSample: 5 })), study(), { onProgress: () => {} }], grownAndPredicted);
await held("fitNativeClassifier", "fit() with onProgress of randomForestClassifier()", () => [pw.pipeline(pw.snv(), pw.randomForestClassifier({ numTrees: 20, numPredictorsToSample: 5 })), study(), { onProgress: () => {} }], grownAndPredicted);

console.log("\nNew rows, designs and files\n");
const { augmentation: A } = pw;
await held("removeCosmicRays", "removeCosmicRays() with onProgress", () => [study(), { groups: true, method: "replicates", gain: 0.001, onProgress: () => {} }], pw.removeCosmicRays);
await held("augmentDataset", "augmentation.augment()", () => [study(), [A.addNoise({ scale: 0.01, seed: 1 }), A.baselineShift({ scale: 0.01, seed: 2 })], { copies: 2 }], A.augment);
for (const [name, make] of [["addNoise", () => A.addNoise({ scale: 0.01, seed: 1 })], ["scatterShift", () => A.scatterShift({ multiplicativeScale: 0.02, additiveScale: 0.01, seed: 2 })]]) {
  await held("AugmenterTemplate.fitTransform", `fitTransform() of ${name}()`, () => [study()], (d) => make().fitTransform(d));
}
const factors = () => pw.doe.factorSchema(["T", "pH"], { bounds: [[20, 60], [3, 7]] });
await held("doe.design", "doe.design()", () => [factors(), { family: "central-composite", seed: 3 }], (...args) => pw.doe.design(...args));
const plan = await pw.doe.design(factors(), { family: "central-composite", seed: 3 });
const planned = () => structuredClone({ ...plan, schema: null });
await held("exportPlan", "doe.exportPlan()", () => [{ ...planned(), schema: factors() }, "json"], (...args) => pw.doe.exportPlan(...args));
const runs = plan.physicalRuns;
const surface = await pw.doe.fitResponseSurface(factors(), runs, runs.map((r, i) => [r.T / 10 - (r.pH - 5) ** 2 + (i % 3) / 10]));
await held("optimizeCandidates", "doe.optimizeCandidates()", () => [surface, runs.map((r) => ({ ...r })), { goals: ["maximize"], bounds: [[0, 6]], topK: 2 }], (...args) => pw.doe.optimizeCandidates(...args));
await held("doe.designSpaceMC", "doe.designSpaceMC()", () => [surface, [[0, 6]], { numSimulations: 100, seed: 3 }], (...args) => pw.doe.designSpaceMC(...args));
await held("datasets.load", "datasets.load()", () => ["Beer", { fetch: async (url) => new Response(readFileSync(url)) }], (...args) => pw.datasets.load(...args));
const iris = () => ["Iris", { fetch: async (url) => new Response(readFileSync(url)) }];
await held("datasets.load", "datasets.load() of iris", iris, (...args) => pw.datasets.load(...args));
await held("datasets.loadCoffee", "datasets.loadCoffee()", () => iris().slice(1), (...args) => pw.datasets.loadCoffee(...args));
await held("datasets.loadFermentationTrain", "datasets.loadFermentationTrain()", () => iris().slice(1), (...args) => pw.datasets.loadFermentationTrain(...args));
await held("datasets.loadFermentationTest", "datasets.loadFermentationTest()", () => iris().slice(1), (...args) => pw.datasets.loadFermentationTest(...args));
// (A made-up file in the place of PATworks' tablets.mat, which is not in the repository.)
const tablets = () => ["Tablets", { file: { name: "tablets.mat", bytes: new Uint8Array(readFileSync(root + "tools/fixtures/mat/made_up_tablets_v7.mat")) } }];
STUDIES.tablets.sha256 = createHash("sha256").update(tablets()[1].file.bytes).digest("hex");
await held("datasets.load", "datasets.load() with a file", tablets, (...args) => pw.datasets.load(...args));
await held("datasets.loadStudy", "datasets.loadStudy()", () => ["Beer", { fetch: async (url) => new Response(readFileSync(url)) }], (...args) => pw.datasets.loadStudy(...args));
await held("datasets.loadStudy", "datasets.loadStudy() with a file", tablets, (...args) => pw.datasets.loadStudy(...args));
/** The objects of PATworks' test with their reference values, which are in the order of the scans. */
const granules = () => [Object.fromEntries([["ambient_moisture", [2, 2, 2, 5, 5, 5]], ["moisture_controlled", [5, 5, 5, 2, 2, 2]]].flatMap(([state, references]) => [
  [`Granules_NIR_data_${state}.mat`, new Uint8Array(readFileSync(root + "tools/fixtures/mat/patworks_legacy_objects.mat"))],
  [`Granules_API_reference_${state}.mat`, { name: "a.mat", bytes: matFile({ [`Granules_API_reference_${state}`]: references }) }],
]))];
await held("datasets.loadBjerringGranules", "datasets.loadBjerringGranules()", granules, (...args) => pw.datasets.loadBjerringGranules(...args));
await held("datasets.readMAT", "datasets.readMAT()", () => [{ name: "a.mat", bytes: new Uint8Array(readFileSync(root + "tools/fixtures/mat/scipy_v7.mat")) }], (...args) => pw.datasets.readMAT(...args));
await held("datasets.fromXLSX", "datasets.fromXLSX()", () => [{ name: "tidy.xlsx", bytes: new Uint8Array(readFileSync(root + "tools/fixtures/xlsx/pw_tidy.xlsx")) }, { response: "Moisture" }], (...args) => pw.datasets.fromXLSX(...args));
const csv = "id,1000,1010,1020\na,1,2,3\nb,2,3,5\n";
await held("datasets.importSpectra", "datasets.importSpectra()", () => [{ name: "table.csv", bytes: new TextEncoder().encode(csv) }, { method: "table", metadata: { XAxis: [1, 2, 3], AxisLabel: "Shift" } }], (...args) => pw.datasets.importSpectra(...args));
await held("datasets.importSpectra", "datasets.importSpectra() of a Node Buffer", () => [{ name: "table.csv", bytes: Buffer.from(csv) }], (...args) => pw.datasets.importSpectra(...args));

// --------------------------------------------------------------- the rule

console.log("\nThe first call, which loads the file of the function\n");
{
  let instances = 0;
  /** As held(), for a patworks.js of its own that has not loaded the file yet; its second call is the one left alone. */
  const first = async (what, build, call, alter = change) => {
    const fresh = await import(`../web/patworks.js?first=${instances++}`);
    await fresh.loadExtras();
    const args = await build(fresh);
    const promise = call(fresh)(...args);
    promise.catch(() => {});
    alter(args);
    const [changed, plain] = [await text(await promise.catch((error) => error)), await text(await call(fresh)(...(await build(fresh))).catch((error) => error))];
    check(what, plain === changed && !plain.startsWith("error"), `${plain.slice(0, 200)}\n      -> ${changed.slice(0, 200)}`);
  };
  const scans = (fresh) => new fresh.Dataset({ ...study() });
  const noise = { groups: true, method: "replicates", gain: 0.001 };
  await first("removeCosmicRays()", (fresh) => [scans(fresh), { ...noise }], (fresh) => fresh.removeCosmicRays);
  await first("removeCosmicRays() with onProgress", (fresh) => [scans(fresh), { ...noise, onProgress: () => {} }], (fresh) => fresh.removeCosmicRays);
  await first("datasets.loadBjerringGranules()", granules, (fresh) => fresh.datasets.loadBjerringGranules);
  await first("datasets.readMAT()", () => [{ name: "a.mat", bytes: new Uint8Array(readFileSync(root + "tools/fixtures/mat/scipy_v7.mat")) }], (fresh) => fresh.datasets.readMAT);
  await first("datasets.load() of iris", iris, (fresh) => fresh.datasets.load);
  await first("datasets.loadCoffee()", () => iris().slice(1), (fresh) => fresh.datasets.loadCoffee);
  await first("datasets.loadFermentationTrain()", () => iris().slice(1), (fresh) => fresh.datasets.loadFermentationTrain);
  await first("datasets.loadFermentationTest()", () => iris().slice(1), (fresh) => fresh.datasets.loadFermentationTest);
  await first("datasets.load() with a file", tablets, (fresh) => fresh.datasets.load);
  await first("datasets.loadStudy() with a file", tablets, (fresh) => fresh.datasets.loadStudy);
  await first("estimateDetectorNoise()", (fresh) => [scans(fresh), { threshold: 4 }], (fresh) => fresh.estimateDetectorNoise);
  await first("hampelDespike()", (fresh) => [scans(fresh), { window: 5, threshold: 1 }], (fresh) => fresh.hampelDespike);
  const schema = (fresh) => fresh.doe.factorSchema(["T", "pH"], { bounds: [[20, 60], [3, 7]] });
  await first("doe.design()", (fresh) => [schema(fresh), { family: "d-optimal", numRuns: 6, seed: 3, forcedRuns: [{ T: 30, pH: 4 }], constraint: (runs) => runs.map((r) => r.T > 20) }], (fresh) => fresh.doe.design);
  // (change() leaves a fitted surface as it is; what a caller can change in one is changed here.)
  await first("doe.designSpaceMC()", async (fresh) => [[await fresh.doe.fitResponseSurface(schema(fresh), runs, runs.map((r, i) => [r.T / 10 - (r.pH - 5) ** 2 + (i % 3) / 10]))], [[0, 6]], { numSimulations: 100, seed: 3 }], (fresh) => fresh.doe.designSpaceMC, (args) => {
    const [[model]] = args;
    model.terms.reverse();
    model.coefficients.cols = 2;
    change(args);
  });
  const settings = () => runs.map((r) => ({ ...r }));
  const plan = (fresh) => ({ schema: schema(fresh), physicalRuns: settings(), runIds: runs.map((_, i) => `R${i}`), model: "linear" });
  const heights = () => runs.map((r, i) => [r.T / 10 - (r.pH - 5) ** 2 + (i % 3) / 10]);
  await first("doe.modelMatrix()", (fresh) => [schema(fresh), settings(), { model: "linear" }], (fresh) => fresh.doe.modelMatrix);
  await first("doe.diagnostics()", (fresh) => [plan(fresh), { predictionRuns: settings().slice(1) }], (fresh) => fresh.doe.diagnostics);
  await first("doe.fitResponseSurface()", (fresh) => [schema(fresh), settings(), heights()], (fresh) => (...args) => fresh.doe.fitResponseSurface(...args).then((model) => model.predict(runs)));
  await first("doe.desirability()", () => [[[1, 2], [3, 4]], { goals: ["maximize", "minimize"], bounds: [[0, 6], [0, 6]], weights: [1, 2] }], (fresh) => fresh.doe.desirability);
  await first("doe.asca()", () => [[1, 2, 3, 4, 5, 6, 7, 8].map((v) => [v, v % 3, v % 2]), [1, 2, 3, 4, 5, 6, 7, 8].map((v) => ({ T: v % 2, site: v > 4 ? "a" : "b" })), { numComponents: 1 }], (fresh) => fresh.doe.asca);
  await first("doe.joinSpectra()", (fresh) => [plan(fresh), runs.map((_, i) => `R${i}`).reverse(), runs.map((_, i) => [i, i + 1])], (fresh) => fresh.doe.joinSpectra);
  await first("doe.exportPlan()", (fresh) => [plan(fresh), "json"], (fresh) => fresh.doe.exportPlan);
  // responses.js
  await first("crossValidate() of several responses", (fresh) => [omitting(fresh), twoResponses(scans(fresh)), { foldIds: folds() }], (fresh) => fresh.crossValidate);
  await first("crossValidate() with splits", (fresh) => [fresh.pipeline(fresh.pls({ components: 2 })), scans(fresh), { splits: [{ trainIndices: rest(4, 0), testIndices: every(4, 0) }, { trainIndices: rest(4, 1), testIndices: every(4, 1) }] }], (fresh) => fresh.crossValidate);
  await first("fit() of several responses", (fresh) => [omitting(fresh), twoResponses(scans(fresh))], () => async (template, given) => (await template.fit(given)).predict(scans(pw)));
  const fitted = (fresh) => fresh.pipeline(fresh.pls({ components: 2 })).fit(scans(fresh));
  await first("challengeModel()", async (fresh) => [await fitted(fresh), scans(fresh), "noise", [0, 0.01], { limit: 1, seed: 3, y: Float64Array.from(source.y), calibration: scans(fresh) }], (fresh) => fresh.challengeModel);
  await first("compareChallenges()", async () => [...structuredClone(await Promise.all([plain, model].map((one) => pw.challengeModel(one, study(), "offset", [0, 0.01], { limit: 1 })))), { names: ["PLS", "SNV + PLS"] }], (fresh) => fresh.compareChallenges);
  await first("assessSpectralPrecision()", () => [structuredClone(nested.X), structuredClone(nested.study), { scansPerResult: [4], numSimulations: 0, model: [2, -1] }], (fresh) => fresh.assessSpectralPrecision);
  const predictions = (fresh, e) => ({ ids: scans(fresh).ids, values: Float64Array.from(source.y, (v, i) => v + e * (i % 3)) });
  await first("pairedModelComparison()", (fresh) => [scans(fresh), predictions(fresh, 0.1), predictions(fresh, 0.2), { modelNames: ["A", "B"] }], (fresh) => fresh.pairedModelComparison);
  const labels = (shift) => study().ids.map((id, i) => ({ sampleId: id, observed: i % 2 ? "b" : "a", predicted: (i + shift) % 3 ? "a" : "b" }));
  await first("pairedClassifierComparison()", () => [labels(0), labels(1), { modelNames: ["A", "B"] }], (fresh) => fresh.pairedClassifierComparison);
  await first("propagateSpectralUncertainty()", async (fresh) => [await fitted(fresh), scans(fresh), { noiseSD: Array(source.axis.length).fill(0.01), numSimulations: 20 }], (fresh) => fresh.propagateSpectralUncertainty);
  await first("mccvOutlierMap()", (fresh) => [1, scans(fresh), { numResamples: 20 }], (fresh) => fresh.mccvOutlierMap);
  await first("detectionPerformance()", () => [source.y.map((_, i) => i % 2), Float64Array.from(source.y, (v, i) => v + 2 * (i % 2)), { cohort: source.y.map(() => "calibration") }], (fresh) => fresh.detectionPerformance);
  await first("spectralDistance()", (fresh) => [scans(fresh), scans(fresh), { method: "mahalanobis", calibration: scans(fresh), regularization: 0.1 }], (fresh) => fresh.spectralDistance);
  // (change() leaves a fitted pipeline as it is; what a caller can change in one, and in the spectra of its fit, is changed here.)
  let fitOn;
  const exported = (fresh) => fresh.pipeline(fresh.snv(), fresh.pls({ components: 2 })).fit((fitOn = scans(fresh)));
  const refit = (args) => {
    const [model] = args;
    for (const list of [model.axis, model.coef, model.xMean, model.calibration.X, fitOn.X, fitOn.axis]) list.fill(7);
    Object.assign(model, { axisUnit: "changed", steps: [], imputation: null });
    change(args);
  };
  for (const [what, more] of [["", () => ({})], [" with calibration", (fresh) => ({ calibration: scans(fresh), confidence: 0.9 })]]) {
    await first(`exportModel()${what}, its pipeline disposed after the call`, async (fresh) => [await exported(fresh), { filename: "a.py", ...more(fresh) }], (fresh) => fresh.exportModel, (args) => {
      const [model] = args;
      refit(args);
      model.dispose();
    });
    await first(`exportBundle()${what}`, async (fresh) => [await exported(fresh), scans(fresh).take(every(4, 1)), { modelID: "a", ...more(fresh) }], (fresh) => fresh.exportBundle, refit);
  }
  // trees.js
  await first("fit() with onProgress of randomForestRegressor()", (fresh) => [fresh.pipeline(fresh.randomForestRegressor({ numTrees: 20 })), scans(fresh), { onProgress: () => {} }], () => (forest, d, options) => forest.fit(d, options));
  const together = (fresh) => omitting(fresh).fit((fitOn = twoResponses(scans(fresh))));
  await first("exportBundle() of several responses", async (fresh) => [await together(fresh), scans(fresh).take(every(4, 1)), { calibration: fitOn.whereReferences() }], (fresh) => fresh.exportBundle, (args) => {
    Object.assign(args[0], { responseNames: ["changed", "too"] });
    refit(args);
  });
  // studies.js
  const wave = source.y.map((v, i) => v + Math.sin(i));
  await first("screenPLS()", (fresh) => [{ scatter: [null, fresh.snv()] }, [1, 2], scans(fresh), { foldIds: folds() }], (fresh) => fresh.screenPLS);
  await first("screenPLSDA()", (fresh) => [{ scatter: [null, fresh.snv()] }, [1, 2], scans(fresh), { foldIds: folds() }], (fresh) => fresh.screenPLSDA);
  await first("selectionStability()", (fresh) => [(train) => [train.rows % 7, Math.round(Math.abs(train.y[0])) % 5], scans(fresh), { numResamples: 5 }], (fresh) => fresh.selectionStability);
  await first("permutationTest()", (fresh) => [fresh.pipeline(fresh.snv(), fresh.pls({ components: 2 })), scans(fresh), { numPermutations: 5, cv: { foldIds: folds() }, returnPermutations: true }], (fresh) => fresh.permutationTest);
  await first("sampleParameters()", () => [{ gamma: { type: "uniform", lower: 1, upper: 3 }, kernel: { type: "categorical", values: ["a", "b"] } }, { numCandidates: 5, seed: 3 }], (fresh) => fresh.sampleParameters);
  await first("nextReferenceSample()", (fresh) => [scans(fresh).take(every(4, 0)), source.y.filter((_, i) => i % 4 === 0), scans(fresh).take(rest(4, 0)), source.y.filter((_, i) => i % 4), { method: "igs" }], (fresh) => fresh.nextReferenceSample);
  await first("selectAssayBatch()", (fresh) => [scans(fresh).take(every(4, 0)), scans(fresh).take(rest(4, 0)), rest(4, 0).map((i) => `p${i}`), { batchSize: 3 }], (fresh) => fresh.selectAssayBatch);
  await first("summarizeWorkflow()", async (fresh) => [await fitted(fresh), scans(fresh), { test: scans(fresh).take(every(3, 0)) }], (fresh) => fresh.summarizeWorkflow);
  await first("limitOfDetection()", async (fresh) => [await fitted(fresh), scans(fresh), { cvPredictions: Float64Array.from(source.y, (v) => v + 0.1) }], (fresh) => fresh.limitOfDetection);
  await first("kernelTwoSampleTest()", (fresh) => [scans(fresh).take(every(2, 0)), scans(fresh).take(every(2, 1)), { numPermutations: 20 }], (fresh) => fresh.kernelTwoSampleTest);
  await first("variogram()", () => [wave.slice(), { maxLag: 8, mass: source.y.map(() => 1) }], (fresh) => fresh.variogram);
  // refits.js
  const candidates = () => [{ k: 1 }, { k: 2 }, { k: 3 }];
  const chosen = (fresh) => ({ k }) => fresh.pipeline(fresh.snv(), fresh.pls({ components: k }));
  await first("gridSearch()", (fresh) => [chosen(fresh), candidates(), scans(fresh), { foldIds: folds(), weights: source.y.map((_, i) => 1 + (i % 2)) }], (fresh) => fresh.gridSearch);
  await first("randomSearch()", (fresh) => [chosen(fresh), candidates(), scans(fresh), { foldIds: folds(), numCandidates: 2 }], (fresh) => fresh.randomSearch);
  await first("intervalPLSSearch()", (fresh) => [scans(fresh), { width: 3, components: [1, 2], steps: [fresh.snv()], foldIds: folds() }], (fresh) => fresh.intervalPLSSearch);
  await first("multiIntervalPLSSearch()", (fresh) => [scans(fresh), { width: 3, components: [1, 2], maxIntervals: 2, foldIds: folds() }], (fresh) => fresh.multiIntervalPLSSearch);
  await first("plsPathSearch()", (fresh) => [[[], [fresh.snv()]], [1, 2], scans(fresh), { foldIds: folds(), modelOptions: { scale: true } }], (fresh) => fresh.plsPathSearch);
  await first("plsdaPathSearch()", (fresh) => [[[], [fresh.snv()]], [1, 2], scans(fresh), { foldIds: folds() }], (fresh) => fresh.plsdaPathSearch);
  await first("bootstrapPLS()", (fresh) => [fresh.pipeline(fresh.snv(), fresh.pls({ components: 2 })), scans(fresh), { numBootstraps: 50, seed: 3 }], (fresh) => (...args) => fresh.bootstrapPLS(...args).then(({ seconds: _, ...result }) => result));
  await first("bootstrapPCA()", (fresh) => [{ components: 2, steps: [fresh.snv()] }, scans(fresh), { numBootstraps: 50, seed: 3 }], (fresh) => (...args) => fresh.bootstrapPCA(...args).then(({ seconds: _, ...result }) => result));
  const sorted = (d) => new d.constructor({ ...d, classes: d.ids.map((_, i) => (i % 3 ? "a" : "b")), className: "kind" });
  for (const model of ["knn", "knnRegression", "lssvm"]) await first(`crossValidate() of ${model}()`, (fresh) => [fresh.pipeline(fresh.snv(), fresh[model]({})), sorted(scans(fresh)), { foldIds: folds() }], (fresh) => fresh.crossValidate);
  await first("crossValidate() of plsda()", (fresh) => [fresh.pipeline(fresh.snv(), fresh.plsda({ components: 2 })), sorted(scans(fresh)), { foldIds: folds() }], (fresh) => fresh.crossValidate);
  await first("evaluate() of classes", (fresh) => { const d = sorted(scans(fresh)); return [d, { ids: d.ids.slice(), labels: d.classes.map((one, i) => (i % 5 ? one : "a")) }, { weights: source.y.map((_, i) => 1 + (i % 2)) }]; }, (fresh) => fresh.evaluate);
  await first("fit() of a multiBlockRegressor()", (fresh) => [{ a: scans(fresh), b: scans(fresh) }], (fresh) => async (blocks) => { const model = await fresh.multiBlockRegressor().fit(blocks); return [model.model.coef, (await model.predict({ a: scans(fresh), b: scans(fresh) })).values]; });
  // explain.js
  await first("predictionGateway()", async (fresh) => [await fitted(fresh), { response: 0 }], (fresh) => (...args) => fresh.predictionGateway(...args).then(({ provenance }) => provenance));
  await first("permutationImportance()", async (fresh) => [await fitted(fresh), scans(fresh), { variableGroups: [[0, 1], [4]], numRepeats: 2 }], (fresh) => fresh.permutationImportance);
  await first("permutationShapley()", async (fresh) => [await fitted(fresh), scans(fresh).take(every(4, 1)), scans(fresh), { variableGroups: halves(), numPermutations: 2 }], (fresh) => fresh.permutationShapley);
  await first("partialDependence()", async (fresh) => [await fitted(fresh), scans(fresh), { feature: 4, grid: [0.1, 0.2], variableGroups: [[0, 1], [4]] }], (fresh) => fresh.partialDependence);
  await first("accumulatedLocalEffects()", async (fresh) => [await fitted(fresh), scans(fresh), { feature: 4, edges: [-9, 0.2, 9], variableGroups: [[0, 1], [4]] }], (fresh) => fresh.accumulatedLocalEffects);
  // (change() leaves a Date as it is: the clocks are set on here.)
  const day = (hour) => new Date(Date.UTC(2026, 0, 31, hour));
  const later = (args) => {
    for (const table of args) for (const row of Array.isArray(table) ? table : []) for (const value of Object.values(row)) if (value instanceof Date) value.setTime(value.getTime() ** 0.99);
    change(args);
  };
  const hours = [0, 1, 2, 3, 4, 5, 6, 7];
  const taken = () => hours.map((hour) => ({ runId: "run", scanId: `s${hour}`, scanTime: day(hour) }));
  const assay = (hour) => ({ runId: "run", sampleId: `a${hour}`, assayId: `a${hour}`, analyte: "A", sampleTime: day(hour), availableTime: day(hour + 1), value: 1 + hour / 10, role: "calibration" });
  await first("replayReferenceRun()", () => [hours.map((hour) => [0.2, 1, 0.3].map((band) => 10 ** (-(1 + hour / 10) * band))), taken(), [[0.2, 1, 0.3]], [{ analyte: "A", component: 0, slope: 1, intercept: 0 }], [1, 2, 3, 4].map(assay), { minAssays: 3 }], (fresh) => fresh.replayReferenceRun, later);
  // (A second call holds its arguments because the function never waits: tools/check_performance.mjs.)
  const tested = () => [1, 1.2, 2, 2.3, 3, 3.1].map((Result, i) => ({ Reference: 1 + (i >> 1), Result, Preparation: `p${i >> 1}`, Day: day(i) }));
  await first("assessMethodPerformance()", () => [tested(), { biasLimit: 1, slopeLimits: [0.9, 1.1], independentUnit: "ReportID", numSimulations: 20 }], (fresh) => fresh.assessMethodPerformance, later);
  // reports.js, report-models.js, report-validation.js
  const assessed = await pw.assessMethodPerformance(tested(), { biasLimit: 1 });
  await first("writeMethodPerformanceReport()", () => [structuredClone(assessed), { title: "a" }], (fresh) => fresh.writeMethodPerformanceReport);
  const pictured = (write) => (fresh) => async (result) => (await fresh[write](result, { includePlots: true })).files;
  const compared = await pw.pairedModelComparison(scans(pw), { ids: scans(pw).ids, values: source.y.map((v) => v + 0.1) }, { ids: scans(pw).ids, values: source.y.map((v, i) => v + (i % 2) / 10) });
  await first("writePairedModelReport(), with its figures", () => [structuredClone(compared)], pictured("writePairedModelReport"));
  const precise = await pw.assessSpectralPrecision(scans(pw), { Material: scans(pw).ids.map(() => "m"), Preparation: scans(pw).ids.map((_, i) => `p${i >> 1}`) }, { numSimulations: 0 });
  await first("writeSpectralPrecisionReport(), with its figures", () => [structuredClone(precise)], pictured("writeSpectralPrecisionReport"));
  await first("writeValidationReport()", async (fresh) => [await fresh.crossValidate(fresh.pipeline(fresh.pls({ components: 1 })), scans(fresh), { folds: 4 }), scans(fresh), { title: "a", batches: scans(fresh).ids.map((_, i) => `b${i % 2}`) }], (fresh) => async (...args) => (await fresh.writeValidationReport(...args)).html.replace(/Created \S+/, ""));
  await first("writeModelReport()", async (fresh) => [await fitted(fresh), scans(fresh), null, { title: "a", provenance: { Source: "b", deep: { c: ["d"] } } }], (fresh) => async (...args) => (await fresh.writeModelReport(...args)).html.replace(/created \(UTC\).{60}|Created \S+/g, ""));
  await first("report.create()", () => ["a", { subtitle: "b", author: "c" }], (fresh) => async (...args) => (await fresh.report.create(...args)).content().html.replace(/Created \S+/, ""));
  await first("report.calibration()", async (fresh) => [await fitted(fresh), scans(fresh), null, { notes: ["a"], sections: ["summary", "performance"] }], (fresh) => async (...args) => (await fresh.report.calibration(...args)).html.replace(/Created \S+/, ""));
  await first("report.classification()", async (fresh) => {
    const named = fresh.datasets.withClasses(scans(fresh), scans(fresh).ids.map((_, i) => (i % 2 ? "a" : "b")));
    return [await fresh.pipeline(fresh.plsda({ components: 2 })).fit(named), named, null, { notes: ["a"], sections: ["summary", "performance"] }];
  }, (fresh) => async (...args) => (await fresh.report.classification(...args)).html.replace(/Created \S+/, ""));
  // (The evidence behind it is not in the API: called in a copy of web/ that gives it. A change to the confirmation, too, comes too late.)
  const { pw: inside, folder, handed } = await opened("modelReportPart");
  const { calibrationEvidence } = (await import(`${folder}/report-models.js`)).functions(handed());
  const there = inside.pipeline(inside.snv(), inside.pls({ components: 2 }));
  const fittedThere = await there.fit(scans(inside));
  const cv = await inside.crossValidate(there, scans(inside), { folds: 4 });
  const newer = () => new inside.Dataset({ ...study(), X: Float64Array.from(source.X.flat(), (v, i) => v * (1 + 1e-3 * (i % 7))) });
  const named = (data) => inside.datasets.withClasses(data, data.ids.map((_, i) => (i % 2 ? "a" : "b")));
  const classifier = inside.pipeline(inside.snv(), inside.plsda({ components: 2 }));
  const classifierThere = await classifier.fit(named(scans(inside)));
  const classCV = await inside.crossValidate(classifier, named(scans(inside)), { folds: 4 });
  for (const testResultsShown of [true, false]) {
    await held("classification", `report.classification(), test results ${testResultsShown ? "shown" : "held back"}`, () => [classifierThere, named(scans(inside)), named(newer()), { crossValidation: structuredClone(classCV), notes: ["a"], sections: ["summary", "performance"], confirmation: { testResultsShown, exposures: [{ how: "script" }] } }], async (...args) => (await inside.report.classification(...args)).html.replace(/Created \S+/, ""));
    await held("calibrationEvidence", `calibrationEvidence(), test results ${testResultsShown ? "shown" : "held back"}`, () => [fittedThere, scans(inside), newer(), { crossValidation: structuredClone(cv), units: "%", confirmation: { testResultsShown, exposures: [{ how: "script" }] } }], calibrationEvidence);
    await held("calibration", `report.calibration(), test results ${testResultsShown ? "shown" : "held back"}`, () => [fittedThere, scans(inside), newer(), { crossValidation: structuredClone(cv), notes: ["a"], sections: ["summary", "performance"], confirmation: { testResultsShown, exposures: [{ how: "script" }] } }], async (...args) => (await inside.report.calibration(...args)).html.replace(/Created \S+/, ""));
  }
  await held("withPlots", "writePairedModelReport(), with its figures, its file loaded", () => [structuredClone(compared)], pictured("writePairedModelReport")(inside));
  await held("writeMethodPerformanceReport", "writeMethodPerformanceReport(), with its figures", () => [structuredClone(assessed), { title: "a" }], async (...args) => (await inside.writeMethodPerformanceReport(...args)).files);
  await first("alignMeasurements()", () => [taken(), [2, 4].map(assay), 7200, { lag: 60, causal: true, values: hours.map((hour) => [hour, hour ** 2]) }], (fresh) => fresh.alignMeasurements, later);
}

console.log("\nThe source\n");
{
  // (What the files that load later hold is inside one function: a level further in.)
  const later = laterParts.flatMap((file) => readFileSync(`${root}web/${file}`, "utf8").split("\n").map((line) => line.replace(/^ {2}/, "")));
  const lines = [...readFileSync(root + "web/patworks.js", "utf8").split("\n"), ...later];
  const waits = (line) => /\bawait\b/.test(line.replace(/\/\/.*/, "").replace(/"[^"]*"/g, ""));
  const live = [];
  for (const [i, line] of lines.entries()) {
    if (!/^\s+.*(viaExtras|viaSteps|onceHere)\((.*, )?run, /.test(line)) continue;
    let from = i;
    while (from >= 0 && !/^\s*const run = |^(export )?(async )?function \w+\(/.test(lines[from])) from--;
    if (from >= 0 && /const run = /.test(lines[from]) && lines.slice(from, i).some(waits)) live.push(i + 1);
  }
  check("a function whose body waits does not read the caller's own arguments: viaCopies(), not viaExtras()", !live.length, `lines ${live.join(", ")}`);
  // The function, or the class and its method, around every copy.
  const copying = new Set();
  let owner = "";
  for (const line of lines) {
    const named = /^(?:export )?(?:async )?function (\w+)\(|^(?:export )?class (\w+)|^(?:export )?const (\w+) = .*\{$|^Object\.assign\((\w+), \{$/.exec(line);
    if (named) owner = named.slice(1).find(Boolean);
    const method = /^ {2}(?:async )?#?(\w+)\(.*\{$/.exec(line);
    if (method && !["if", "for", "while", "switch", "catch"].includes(method[1])) owner = `${owner.split(".")[0]}.${method[1]}`;
    if (/^\s+[^\s*/].*(viaCopies\(|= stable\((\[|\w+\);))/.test(line) && !["onceHere", "viaCopies", "stable"].includes(owner)) copying.add(owner);
  }
  const without = [...copying].filter((name) => !called.has(name));
  check(`each of the ${copying.size} functions that copy has a call above`, copying.size > 30 && !without.length, without.join(", "));
}

console.log(failures ? `\n${failures} check(s) FAILED.` : "\nWhat a caller changes after a call does not reach its result.");
process.exit(failures ? 1 : 0);
