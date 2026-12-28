#!/usr/bin/env node
// Datasets with one response, exactly as they were before a dataset could have
// several (A8): the bits of every number, every text and every field of the
// results of the public API are held in tools/fixtures/one_response_frozen.json,
// which was written before the first change for several responses.
//
// The rule it holds: a script with one response does not change in any field,
// word or digit. Each later step of A8 passes it as it is. Four refusals say
// more at their end than before, for what can be asked now, with the code and
// the details they had: a file with several columns ({ response: [...] }), the
// check of { response } of withReferences() ("or a list of them"), a table
// column asked for ("or be named twice"), and the options of pls() (missingY).
// The first is held here up to its end. A fitted predictionEnsemble() has had
// one field more since pcaImputerStep(), `warnings`, where members can say that
// the filling of gaps did not settle; its entry was recorded again with it. A
// fitted plsda() has had `explainedY` and `calibration` more since its vip() and
// selectivityRatio(): its two entries were recorded again with them, and that of
// summarizeWorkflow() with the explained variance of pls(). Since
// the figures (pw.plots) the `source` of spectra that a function gives back
// names what was done to them (`preprocessing`): that is left out where it is
// compared (asRecorded), as are the recipes that a path search has told since then
// (withoutCandidates). A dataset whose y is too short said that its X was: that
// sentence was recorded again. A bootstrapPLS(), a propagateSpectralUncertainty()
// and the design of a challengeModel() name the response that they are of
// (responseName, and responseUnit but in the design), so that a figure or a
// comparison can refuse another: their three entries were recorded again with
// these fields, and nothing else in them changed. A second round has
// missingY: "omit" in every pls(), which leaves out the rows without a
// reference: where every row has one it changes nothing either. It covers the
// dataset itself (its own fields, JSON, copies, tables), every model and every
// step that learns from the reference values, what a fitted pipeline can tell,
// every route that refits (cross-validation by each kind of split, searches,
// permutation, conformal, ensembles, bootstrap), the scores, recipes, the
// exported Python, and the words of the refusals.
//
// The data are those of check_contract.mjs (contract_data.json, 36 rows of 40
// variables): stored numbers, as Math.exp may differ between engines. A number
// is held as the 16 hexadecimal digits of its 64 bits, with its value beside
// it for people; what is long is held as its size, its start and a SHA-256.
//
//   node tools/check_one_response.mjs                  the check
//   node tools/check_one_response.mjs --show="fit pls" one result in full, to compare with another version
//   node tools/check_one_response.mjs --write          record the results that are not in the file yet
//
// --write never changes what is recorded. A correction of the engine that
// changes a result of one response on purpose removes that entry from the file
// by hand, records it again and says so in its commit.
//
// Exits non-zero on any failure.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as api from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const FROZEN = `${root}tools/fixtures/one_response_frozen.json`;
const args = process.argv.slice(2);
const show = args.find((arg) => arg.startsWith("--show="))?.slice(7);
const write = args.includes("--write");
for (const arg of args) if (arg !== "--write" && !arg.startsWith("--show=")) throw new Error(`Unknown option ${arg} (--write, --show=<result>).`);

/** The public API; while `omit` holds, every pls() has missingY: "omit" (the second round). */
let omit = false;
/** An entry of now as the file has it: since the figures, a dataset's source also names the steps that changed its values. */
const asRecorded = (path, text) => (/(^|\.)source$/.test(path) ? text?.replace(/,"preprocessing":\[(?:"[^"]*",?)*\]/, "") : text);
/** A path search as the file has it: since the figures it also tells the recipes that it tried (check_responses.mjs holds these). */
const withoutCandidates = async (search) => (({ candidates: _, ...rest }) => rest)(await search);
const pw = { ...api, pls: (options) => api.pls(omit ? { ...options, missingY: "omit" } : options) };
const wasm = (name) => readFileSync(`${root}web/pkg/${name}_bg.wasm`);
const { engine: VERSION } = await pw.load({ module: wasm("patworks_wasm"), extra: wasm("patworks_extra"), more: wasm("patworks_more") });
await pw.loadExtras();

// ------------------------------------------------------------ the data

const data = JSON.parse(readFileSync(`${root}tools/fixtures/contract_data.json`, "utf8"));
const n = data.y.length;
const p = data.axis.length;
/** Rows 0 to 23 calibrate, 24 to 35 test: C1 to C24 and T1 to T12, in batches of 6, two scans of each sample. */
const study = new pw.Dataset({
  name: "one response",
  axis: Float64Array.from(data.axis),
  axisName: "Wavelength",
  axisUnit: "nm",
  responseName: "Moisture",
  responseUnit: "%",
  X: Float64Array.from(data.X.flat()),
  y: Float64Array.from(data.y),
  ids: data.y.map((_, i) => (i < 24 ? `C${i + 1}` : `T${i - 23}`)),
  roles: data.y.map((_, i) => (i < 24 ? "calibration" : "test")),
  sourceRows: data.y.map((_, i) => (i < 24 ? i : i - 24)),
  groups: data.y.map((_, i) => `g${Math.floor(i / 6)}`),
  groupName: "Batch",
  classes: data.y.map((_, i) => (i % 2 ? "b" : "a")),
  className: "Kind",
  samples: [
    { name: "SampleID", values: data.y.map((_, i) => `S${Math.floor(i / 2) + 1}`) },
    { name: "Temperature", values: data.y.map((_, i) => (i === 5 ? NaN : 20 + (i % 7) / 4)), unit: "°C" },
  ],
  source: { file: "one.csv", notes: ["made for this check"] },
});
const cal = study.role("calibration");
const test = study.role("test");
/** The calibration rows with two references that are not there. */
const lacking = new pw.Dataset({ ...cal, y: cal.y.map((v, i) => (i === 3 || i === 7 ? NaN : v)) });
/** ... and with three gaps in the spectra. */
const gapped = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (data.gaps.some(([i, j]) => i * p + j === k) ? NaN : v)) });
const { external, pure } = data;
const folds = { foldIds: cal.ids.map((_, i) => (i % 4) + 1) };
const splits = [0, 1, 2].map((k) => ({ trainIndices: cal.ids.flatMap((_, i) => (Math.floor(i / 8) === k ? [] : [i])), testIndices: cal.ids.flatMap((_, i) => (Math.floor(i / 8) === k ? [i] : [])) }));
const csv = pw.datasets.toCSV(study);

const P = (...steps) => pw.pipeline(...steps);
const pls = (options) => pw.pls({ components: 3, ...options });
const plain = () => P(pw.snv(), pls());
const search = (cvOptions = {}) => (train, inner = folds) => pw.gridSearch(({ k }) => P(pw.snv(), pw.pls({ components: k })), { k: [1, 2, 3] }, train, { ...inner, ...cvOptions });
/** What a script can put together itself: the fields of a dataset without its methods. */
const fieldsOf = (dataset) => ({ ...dataset, rows: dataset.rows, cols: dataset.cols });
const mae = (y, predicted) => y.reduce((sum, v, i) => sum - Math.abs(v - predicted[i]), 0) / y.length;

// ------------------------------------------------------------ the results

/** Fitted on the calibration rows: what it holds and says, and what it predicts of the test rows. */
const fitted = async (template, train = cal, rows = test) => {
  const model = await template.fit(train);
  return { fitted: model, describe: model.describe?.(), predictions: await model.predict(rows) };
};
const MODELS = {
  pls: () => pls(),
  "pls, scaled": () => pls({ scale: true }),
  "pls, simpls": () => pls({ algorithm: "simpls" }),
  "pls, ikpls2": () => pls({ algorithm: "ikpls2" }),
  "pls, dspls": () => pls({ algorithm: "dspls" }),
  "pls, storeCovariance": () => pls({ storeCovariance: true }),
  pcr: () => pw.pcr({ components: 3 }),
  knnRegression: () => pw.knnRegression({ neighbors: 3 }),
  cls: () => pw.cls({ algorithm: "ls" }),
  pacls: () => pw.pacls(),
  huberPls: () => pw.huberPls({ components: 2 }),
  kernelPls: () => pw.kernelPls({ components: 2 }),
  locallyWeightedPls: () => pw.locallyWeightedPls({ components: 2, numNeighbors: 12 }),
  lssvm: () => pw.lssvm(),
  sport: () => pw.sport({ views: [[pw.snv()], []], components: [1, 1] }),
  predictorEnvelope: () => pw.predictorEnvelope({ dimension: 2 }),
  plsda: () => pw.plsda({ components: 2 }),
  simca: () => pw.simca({ components: 2 }),
  knn: () => pw.knn({ neighbors: 3 }),
  discriminantAnalysis: () => pw.discriminantAnalysis({ regularization: 0.5 }),
};
/** The steps that learn from the reference values, or carry a model that did. */
const LEARNERS = {
  eisc: () => pw.eisc(),
  oplec: () => pw.oplec(),
  osc: () => pw.osc(),
  oplsFilter: () => pw.oplsFilter(),
  directOrthogonalization: () => pw.directOrthogonalization(),
  foldPLSSelector: () => pw.foldPLSSelector(),
  intervalPLSSelector: () => pw.intervalPLSSelector({ width: 10, components: 2 }),
  carsSelector: () => pw.carsSelector({ numIterations: 8, numComponents: 2 }),
  mcuveSelector: () => pw.mcuveSelector({ numResamples: 20, numComponents: 2 }),
  covSelSelector: () => pw.covSelSelector({ topK: 6 }),
  recursivePLSSelector: () => pw.recursivePLSSelector({ maxIterations: 1 }),
  featureUnion: () => pw.featureUnion([["all", "passthrough"], ["picked", pw.covSelSelector({ topK: 3 })]]),
};
/** What a fitted regression pipeline tells about rows; `latent`: only of a model with latent variables. */
const told = async (model, latent) => ({
  path: latent ? await model.predictPath(test) : null,
  transform: await model.transform(test),
  diagnostics: await model.diagnostics(test),
  latentDiagnostics: await model.latentDiagnostics(cal, { test }),
  latentVariables: latent ? await model.latentVariables() : null,
  predictionDiagnostics: await model.predictionDiagnostics(test),
  score: await model.score(test),
  sampleDiagnostics: await model.sampleDiagnostics(cal),
  studentizedResiduals: model.modelType === "pls1" ? await model.studentizedResiduals(test) : null,
  regressionInfluence: await model.regressionInfluence(cal),
  cooksDistance: await model.cooksDistance(cal),
});
const CROSS = {
  venetian: { method: "venetian", folds: 4, blockSize: 2 },
  contiguous: { method: "contiguous", folds: 3 },
  kfold: { method: "kfold", folds: 4, seed: 7 },
  loo: { method: "loo" },
  groups: { method: "groups" },
  foldIds: folds,
  "splits, a partition": { splits },
  "splits, overlapping": { splits: [...splits, splits[1]] },
  "scoring r2": { ...folds, scoring: "r2" },
  "a scoring function": { ...folds, scoring: mae },
  "mean over folds, weighted": { ...folds, scoring: "rmse", aggregation: "mean-fold", sampleWeights: cal.ids.map((_, i) => 1 + (i % 3)) },
};

const RESULTS = {
  // ---- the dataset
  dataset: () => ({ keys: Object.keys(study), names: Object.getOwnPropertyNames(study), frozen: Object.isFrozen(study), json: JSON.stringify(study), itself: study }),
  "dataset, copied": () => {
    const again = new pw.Dataset(study);
    const spread = new pw.Dataset({ ...study });
    const clone = structuredClone({ ...study, samples: undefined });
    return { keys: [Object.keys(again), Object.keys(spread), Object.keys(clone)], json: JSON.stringify(again), same: [JSON.stringify(again), JSON.stringify(spread)].every((text) => text === JSON.stringify(study)), clone };
  },
  "dataset, refused": () => refusals({
    "y too short": () => new pw.Dataset({ ...study, y: study.y.slice(1) }),
    "y of two columns": () => new pw.Dataset({ ...study, y: new Float64Array(2 * n) }),
    "X too short": () => new pw.Dataset({ ...study, X: study.X.slice(1) }),
    "an id twice": () => new pw.Dataset({ ...study, ids: study.ids.map((id, i) => (i ? id : "C2")) }),
    "row()": () => study.row("X1"),
  }),
  "rows chosen": () => ({ take: study.take([3, 1, 30]), select: study.select(["T2", "C4"]), role: test, where: study.where("Batch", ["g1", "g4"]), sorted: study.where("Temperature", (v) => v !== null && Number.isFinite(v)).sortBy("Temperature"), window: study.window(1100, 1150), row: study.row("C4"), roles: study.assignRoles({ ids: ["T1"], testIds: ["C1"] }) }),
  "columns about the rows": () => ({ with: study.withSamples([{ name: "Lot", values: study.ids.map((_, i) => i % 3) }]), without: study.withoutSamples("Temperature"), groups: study.withGroups("SampleID"), join: study.join({ columns: [{ name: "id", values: study.ids.slice().reverse() }, { name: "pH", values: study.ids.map((_, i) => 4 + i / 10) }] }) }),
  average: () => ({ mean: study.average(), median: study.average({ by: "Batch", statistic: "median" }), lacking: lacking.average() }),
  stack: () => ({ stacked: pw.datasets.stack([cal, new pw.Dataset({ ...test, axis: test.axis.slice() })]), ...refusals({
    "another response": () => pw.datasets.stack([cal, new pw.Dataset({ ...test, responseName: "Fat" })]),
    "another unit": () => pw.datasets.stack([cal, new pw.Dataset({ ...test, responseUnit: "g/kg" })]),
  }) }),
  "stack, no references": () => pw.datasets.stack([new pw.Dataset({ ...cal, y: new Float64Array(24).fill(NaN), responseName: "", responseUnit: "" }), new pw.Dataset({ ...test, y: new Float64Array(12).fill(NaN), responseName: "", responseUnit: "" })]),
  toCSV: () => ({ csv, lacking: pw.datasets.toCSV(lacking), noUnit: pw.datasets.toCSV(new pw.Dataset({ ...cal, responseUnit: "" }).take([0, 1])), noResponse: pw.datasets.toCSV(new pw.Dataset({ ...cal, responseName: "", responseUnit: "", y: new Float64Array(24).fill(NaN) }).take([0, 1])) }),
  fromCSV: () => ({
    back: pw.datasets.fromCSV(csv, { name: "back" }),
    named: pw.datasets.fromCSV(TWO, { response: "Protein" }),
    commas: pw.datasets.fromCSV("id;Fat (%);1100;1102;1104\na;1,5;1,1;2,2;3,3\nb;;2,1;3,2;5,3\nc;3,25;2,1;3,2;4,3"),
    ...began({ "two columns": () => pw.datasets.fromCSV(TWO) }),
    ...refusals({ "an unknown column": () => pw.datasets.fromCSV(TWO, { response: "Fat" }) }),
  }),
  withReferences: () => ({
    joined: pw.datasets.withReferences(test, `id,Protein (g/kg),pH\n${test.ids.map((id, i) => `${id},${i % 5 ? i * i + 0.5 : ""},${4 + i / 10}`).join("\n")}`, { response: "Protein", samples: true }),
    ...began({ "two columns": () => pw.datasets.withReferences(test, `id,Protein,Fat\n${test.ids.map((id, i) => `${id},${i},${2 * i}`).join("\n")}`) }),
    ...refusals({ "a row that is not there": () => pw.datasets.withReferences(test, "id,Protein\nT1,1") }),
  }),
  fromTable: () => ({
    table: pw.datasets.fromTable("SampleID,Moisture,Protein,1100,1102,1104\na,1,2,1,2,3\nb,2,,2,3,5\nc,4,3,2,2,5", { response: "Protein", responseUnit: "%" }),
    ...refusals({ "two columns": () => pw.datasets.fromTable("SampleID,Moisture,Protein,1100,1102,1104\na,1,2,1,2,3\nb,2,3,2,3,5"), "an unknown column": () => pw.datasets.fromTable("SampleID,Moisture,1100,1102,1104\na,1,1,2,3\nb,2,2,3,5", { response: "Fat" }) }),
  }),
  fromXLSX: () => pw.datasets.fromXLSX(readFileSync(`${root}tools/fixtures/xlsx/pw_tidy.xlsx`), { response: "Moisture" }),
  "JCAMP-DX with y": () => pw.datasets.fromJCAMP([1, 2].map((k) => ({ name: `s${k}.jdx`, text: `##TITLE=s${k}\n##JCAMP-DX=4.24\n##DATA TYPE=INFRARED SPECTRUM\n##XUNITS=1/CM\n##YUNITS=ABSORBANCE\n##FIRSTX=100\n##LASTX=104\n##NPOINTS=3\n##XFACTOR=1\n##YFACTOR=1\n##XYDATA=(X++(Y..Y))\n100 ${k} 2 3\n##END=\n` })), { y: [1.5, null], responseName: "Fat", responseUnit: "%" }),
  withClasses: () => pw.datasets.withClasses(study, (row) => (row.reference > 2 ? "high" : "low"), { name: "Level" }),
  "withClasses, the row that a function is given": () => {
    const rows = [];
    pw.datasets.withClasses(study, (row) => (rows.push({ row, json: JSON.stringify(row) }), "one"));
    return { first: rows[0], last: rows.at(-1), none: (pw.datasets.withClasses(new pw.Dataset({ ...lacking, groups: null, groupName: null }), (row) => (rows.push(row), "one")), rows[study.rows + 3]) };
  },
  "fields of a dataset, not a Dataset": async () => ({ csv: pw.datasets.toCSV(fieldsOf(study)), cls: await fitted(P(pw.snv(), pw.cls({ algorithm: "ls" })), fieldsOf(cal)) }),
  augment: () => pw.augmentation.augment(cal, [pw.augmentation.addNoise({ scale: 0.001, seed: 3 }), pw.augmentation.spectrumScale({ seed: 5 })], { copies: 2 }),

  // ---- every model, every step that learns y
  ...Object.fromEntries(Object.entries(MODELS).map(([name, model]) => [`fit ${name}`, () => fitted(P(pw.snv(), model()))])),
  "fit mlr": () => fitted(P(pw.selectFeatures({ features: [2, 9, 17, 30] }), pw.mlr())),
  "fit without a step": () => fitted(P(pls())),
  "fit pls, gaps filled by the model": () => fitted(P(pls({ missingX: "em" })), gapped),
  "fit pls, gaps filled by a step": () => fitted(P(pw.fittedImputerStep(), pls()), gapped),
  "fit cls, pacls with a library": async () => ({ cls: await fitted(P(pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" }))), pacls: await fitted(P(pw.pacls({ pureSpectra: pure, component: 0 }))) }),
  ...Object.fromEntries(Object.entries(LEARNERS).map(([name, step]) => [`fit ${name} + pls`, () => fitted(P(step(), pls()))])),
  "fit vipSelector, srSelector + pls": async () => {
    const held = await P(pls()).fit(cal);
    return { vip: await fitted(P(pw.vipSelector(held, { threshold: 0.8 }), pls())), sr: await fitted(P(pw.srSelector(held, { threshold: 0.001 }), pls())) };
  },
  "fit, refused": () => refusals({
    "references missing": () => plain().fit(lacking),
    "references missing, pcr": () => P(pw.pcr({ components: 2 })).fit(lacking),
    "references missing, lssvm": () => P(pw.lssvm()).fit(lacking),
    "references missing, a gap and em": () => P(pls({ missingX: "em" })).fit(new pw.Dataset({ ...gapped, y: lacking.y })),
    "references missing, a step that learns them": () => P(pw.osc(), pls()).fit(lacking),
    "a reference infinite": () => plain().fit(new pw.Dataset({ ...cal, y: cal.y.map((v, i) => (i === 2 ? Infinity : v)) })),
    "too many components": () => P(pw.pls({ components: 25 })).fit(cal),
    "another axis": async () => (await plain().fit(cal)).predict(test.window(1100, 1200)),
    "missingY on another model": () => pw.pcr({ components: 2, missingY: "omit" }),
  }),
  "constant references": () => fitted(plain(), new pw.Dataset({ ...cal, y: new Float64Array(24).fill(2) })),

  // ---- what a fitted pipeline tells
  "told by pls": async () => {
    const model = await plain().fit(cal);
    return { ...(await told(model, true)), vip: await model.vip(), selectivityRatio: await model.selectivityRatio(), innerRelations: await model.plsInnerRelations(cal), features: model.features, otherRows: await model.sampleDiagnostics(study, { trainingRows: cal.ids }) };
  },
  "told by pcr": async () => told(await P(pw.snv(), pw.pcr({ components: 3 })).fit(cal), true),
  "told by kernelPls": async () => (await P(pw.snv(), pw.kernelPls({ components: 2 })).fit(cal)).sampleDiagnostics(cal),
  'onError: "row"': async () => {
    const model = await plain().fit(cal);
    const flat = new pw.Dataset({ ...test, X: test.X.map((v, k) => (Math.floor(k / p) === 4 ? 1 : v)) });
    return { predict: await model.predict(flat, { onError: "row" }), path: await model.predictPath(flat, { onError: "row" }), refused: await refusals({ predict: () => model.predict(flat) }) };
  },
  "rows with gaps": async () => {
    const model = await P(pls({ storeCovariance: true })).fit(cal);
    const rows = new pw.Dataset({ ...test, X: test.X.map((v, k) => (k === 7 || k === 95 ? NaN : v)) });
    return { pmp: await model.predict(rows, { missingX: "pmp" }), tsr: await model.predict(rows, { missingX: "tsr" }), path: await model.predictPath(rows, { missingX: "pmp" }) };
  },

  // ---- the routes that refit
  ...Object.fromEntries(Object.entries(CROSS).map(([name, options]) => [`crossValidate, ${name}`, () => pw.crossValidate(plain(), cal, options)])),
  ...Object.fromEntries(Object.entries(MODELS).filter(([name]) => name !== "pls").map(([name, model]) => [`crossValidate ${name}`, () => pw.crossValidate(P(pw.snv(), model()), cal, folds)])),
  "crossValidate, splits, lssvm and plsda": async () => ({ lssvm: await pw.crossValidate(P(pw.snv(), pw.lssvm()), cal, { splits }), plsda: await pw.crossValidate(P(pw.snv(), pw.plsda({ components: 2 })), cal, { splits }) }),
  "crossValidate osc + pls": () => pw.crossValidate(P(pw.osc(), pls()), cal, folds),
  "crossValidate, gaps filled by the model": () => pw.crossValidate(P(pls({ missingX: "em" })), gapped, folds),
  "crossValidate, refused": () => refusals({ "references missing": () => pw.crossValidate(plain(), lacking, folds), "references missing, splits": () => pw.crossValidate(plain(), lacking, { splits }), "references missing, lssvm": () => pw.crossValidate(P(pw.lssvm()), lacking, folds) }),
  imputedCrossValidate: () => pw.imputedCrossValidate(plain(), gapped, folds),
  gridSearch: () => search()(cal),
  "gridSearch, r2, mean over folds": () => search({ scoring: "r2", aggregation: "mean-fold" })(cal),
  "gridSearch, a scoring function": () => search({ scoring: mae, direction: "maximize" })(cal),
  "gridSearch, models refitted here": () => pw.gridSearch(({ model }) => P(pw.snv(), MODELS[model]()), { model: ["lssvm", "knnRegression", "cls", "predictorEnvelope"] }, cal, folds),
  "gridSearch, refused": () => refusals({ "references missing": () => search()(lacking) }),
  // Of two faults a missing reference is named first, as before a pls() could leave its row out.
  "searches, a reference missing beside another fault, refused": () => {
    const bad = { method: "groups", folds: 9 };
    const infinite = new pw.Dataset({ ...lacking, X: lacking.X.map((v, k) => (k === 45 ? Infinity : v)) });
    const one = ({ k }) => P(pw.pls({ components: k }));
    return refusals({
      "gridSearch, folds that cannot be": () => search(bad)(lacking),
      "gridSearch, weights that cannot be": () => search({ weights: [1, 2] })(lacking),
      "gridSearch, spectra infinite too": () => search()(infinite),
      "gridSearch, a factory that throws": () => pw.gridSearch(() => { throw new Error("no"); }, { k: [1] }, lacking, folds),
      "randomSearch, folds that cannot be": () => pw.randomSearch(one, { k: [1, 2, 3] }, lacking, { numCandidates: 2, ...bad }),
      "plsPathSearch, folds that cannot be": () => pw.plsPathSearch([[]], [1, 2], lacking, bad),
      "nestedValidate, folds that cannot be": () => pw.nestedValidate(search(), lacking, bad),
      "permutationTest, folds that cannot be": () => pw.permutationTest(plain(), lacking, { cv: bad, numPermutations: 3 }),
    });
  },
  randomSearch: () => pw.randomSearch(({ k }) => P(pw.pls({ components: k })), { k: [1, 2, 3, 4] }, cal, { numCandidates: 2, seed: 4, ...folds }),
  plsPathSearch: () => withoutCandidates(pw.plsPathSearch([[], [pw.snv()]], [1, 2, 3], cal, folds)),
  plsdaPathSearch: () => withoutCandidates(pw.plsdaPathSearch([[], [pw.snv()]], [1, 2], cal, folds)),
  nestedValidate: () => pw.nestedValidate(search(), new pw.Dataset({ ...cal, groups: null }), { foldIds: cal.ids.map((_, i) => Math.floor(i / 8) + 1), inner: { method: "venetian", folds: 3 } }),
  permutationTest: () => pw.permutationTest(plain(), cal, { cv: folds, numPermutations: 5, seed: 3 }),
  "permutationTest, refitted here": () => pw.permutationTest(P(pw.snv(), pw.lssvm()), cal, { cv: folds, numPermutations: 3, seed: 3 }),
  "permutationTest of a search": () => pw.permutationTest(async (rows) => { const found = await search()(rows); return { ...found, score: found.bestScore }; }, cal, { numPermutations: 3, seed: 3 }),
  "permutationTest, refused": () => refusals({ "references missing": () => pw.permutationTest(plain(), lacking, { numPermutations: 3 }) }),
  bootstrapPLS: () => pw.bootstrapPLS(plain(), cal, { numBootstraps: 50, seed: 2 }),
  screenPLS: () => pw.screenPLS({ scatter: [pw.snv(), null] }, [1, 2], cal, folds),
  "interval searches": async () => ({ one: await pw.intervalPLSSearch(cal, { width: 10, components: [1, 2], ...folds }), several: await pw.multiIntervalPLSSearch(cal, { width: 20, components: [1, 2], ...folds }) }),
  mccvOutlierMap: () => pw.mccvOutlierMap(2, cal, { numResamples: 20 }),

  // ---- built on fitted models
  splitConformal: async () => {
    const model = await pw.splitConformal(plain(), { coverage: 0.8 }).fit(cal);
    return { model, predictions: await model.predict(test), score: await model.score(test) };
  },
  limitOfDetection: async () => ({ pls: await pw.limitOfDetection(await plain().fit(cal), cal), pcr: await pw.limitOfDetection(await P(pw.pcr({ components: 2 })).fit(cal), cal) }),
  summarizeWorkflow: async () => pw.summarizeWorkflow(await plain().fit(cal), cal),
  "bias correction": async () => {
    const model = await plain().fit(cal);
    const shifted = new pw.Dataset({ ...test, y: test.y.map((v) => 1.1 * v + 0.2) });
    const corrected = await pw.biasCorrected(model, { useSlope: true }).fit(shifted);
    return { corrected, predictions: await corrected.predict(shifted), correctBias: await pw.correctBias(model, shifted) };
  },
  predictionEnsemble: async () => ({ equal: await fitted(pw.predictionEnsemble([plain(), P(pw.pcr({ components: 2 }))])), weighted: await fitted(pw.predictionEnsemble([plain(), P(pw.lssvm())], { cvWeighting: true, seed: 5 })) }),
  multiBlockRegressor: async () => {
    const model = await pw.multiBlockRegressor({ estimator: pls() }).fit({ a: cal.window(1000, 1190), b: cal.window(1200, 1390) });
    return { model, predictions: await model.predict({ a: test.window(1000, 1190), b: test.window(1200, 1390) }) };
  },
  "domainInvariantPls and sbc": async () => {
    const domain = await pw.domainInvariantPls({ components: 2 }).fit(cal, test);
    const science = await pw.sbc({ analyteSpectrum: pure[0] }).fit(cal);
    return { domain, domainPredictions: await domain.predict(test), science, sciencePredictions: await science.predict(test) };
  },
  dynamicOrthogonalProjection: async () => {
    const model = await pw.dynamicOrthogonalProjection().fit({ primary: cal, secondary: test });
    return { model, transformed: await model.transform(test) };
  },
  "mixtures by hand": async () => ({ cls: await pw.fitCLS(cal), pacls: await pw.fitPACLS(cal) }),
  propagateSpectralUncertainty: async () => pw.propagateSpectralUncertainty(await plain().fit(cal), test, { noiseSD: 0.001 }),
  challengeModel: async () => pw.challengeModel(await plain().fit(cal), test, "offset", [0, 0.01], { limit: 0.5 }),
  normalizationReport: async () => pw.normalizationReport([pw.snv()], test, { fitOn: cal }),
  "variables chosen": async () => ({ cars: await pw.carsSelect(cal, { numIterations: 8, numComponents: 2 }), mcuve: await pw.mcuveSelect(cal, { numResamples: 20, numComponents: 2 }), covSel: await pw.covSel(cal, { topK: 4 }), recursive: await pw.recursivePLS(cal) }),
  selectionStability: () => pw.selectionStability(pw.plsSelectionWorkflow({ numComponents: 2, topK: 5 }), cal, { numResamples: 5, seed: 2 }),
  "samples chosen": async () => ({ x: await pw.selectSamples(study, { count: 8 }), y: await pw.selectSamples(cal, { count: 8, on: "y" }) }),
  "next reference samples": async () => ({ one: await pw.nextReferenceSample(cal, cal, test, test), batch: await pw.selectAssayBatch(cal, test, test.ids, { batchSize: 2 }) }),

  // ---- scores
  evaluate: async () => {
    const model = await plain().fit(cal);
    const predictions = await model.predict(test);
    const blind = new pw.Dataset({ ...test, y: test.y.map((v, i) => (i === 2 ? NaN : v)) });
    return { rows: await pw.evaluate(test, predictions), groups: await pw.evaluate(test, predictions, { by: "group" }), lacking: await pw.evaluate(blind, predictions), classes: await pw.evaluate(test, await (await P(pw.plsda({ components: 2 })).fit(cal)).predict(test)), ...(await refusals({ "other rows": async () => pw.evaluate(cal, predictions) })) };
  },
  "metrics and comparisons": async () => {
    const [a, b] = [await (await plain().fit(cal)).predict(test), await (await P(pw.pcr({ components: 2 })).fit(cal)).predict(test)];
    return {
      rmse: await pw.evaluateMetric("rmse", test, a),
      r2: await pw.evaluateMetric("r2", test, a),
      matrices: await pw.evaluateMetric("rmse", [[1, 2], [3, 4], [5, 7]], [[1, 3], [3, 5], [6, 7]]),
      statistics: await pw.regressionStatistics(test, a, { batches: "SampleID", numBootstraps: 50, seed: 4 }),
      rpd: await pw.rpd(test, a),
      randomization: await pw.randomizationTest(test, a, b, { numPermutations: 99, seed: 4 }),
      paired: await pw.pairedModelComparison(test, a, b),
    };
  },

  // ---- files
  recipe: () => ({ text: JSON.stringify(recipeOf(plain()), null, 2), search: JSON.stringify(recipeOf(P(pw.standardScale(), pls({ scale: true })), { method: "groups", scoring: "r2" })), "gaps, em": JSON.stringify(recipeOf(P(pls({ missingX: "em" })))) }),
  "recipe of a classifier": () => JSON.stringify(recipeOf(P(pw.snv(), pw.plsda({ components: 2 }))), null, 2),
  openRecipe: async () => {
    const opened = pw.openRecipe(JSON.stringify(recipeOf(plain())));
    return { opened, ...(await fitted(opened.template)) };
  },
  exportModel: async () => {
    const [a, b] = [await plain().fit(cal), await P(pw.standardScale(), pw.pcr({ components: 2 })).fit(cal)];
    const { files } = await pw.exportBundle(a, test, { calibration: cal, modelID: "one" });
    const { SourceId } = JSON.parse(files["manifest.json"]).Engine; // of this build, which every change of the engine changes
    return { pls: await pw.exportModel(a, { filename: "model.py", calibration: cal }), pcr: await pw.exportModel(b, { filename: "model.py", calibration: cal }), bundle: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, text.replaceAll(SourceId, "(build)").replaceAll(`"${VERSION}"`, '"(version)"')])) };
  },
};
const TWO = "id,Moisture (%),Protein (%),1100,1102,1104\na,1,2,1,2,3\nb,2,3,2,3,5\nc,3,5,2,3,4";
/** Without the version of the engine. */
function recipeOf(template, validation = {}) {
  return { ...pw.recipe({ study, window: [1000, 1390], template, validation }), engine: "(version)" };
}

/** What each call is refused with (or what it gives). */
function refusals(calls) {
  const said = (error) => ({ code: error?.code ?? error?.name, message: error?.message, details: error?.details });
  const out = {};
  const waiting = [];
  for (const [what, run] of Object.entries(calls)) {
    try {
      const value = run();
      if (value instanceof Promise) waiting.push(value.then((v) => (out[what] = v), (error) => (out[what] = said(error))));
      else out[what] = value;
    } catch (error) {
      out[what] = said(error);
    }
    out[what] ??= null; // its place
  }
  return waiting.length ? Promise.all(waiting).then(() => out) : out;
}

/** The same of a refusal whose sentence says at its end what else can be asked: up to the first ";". */
function began(calls) {
  return Object.fromEntries(Object.entries(refusals(calls)).map(([what, { code, message, details }]) => [what, { code, message: message.split(";")[0], details }]));
}

// ------------------------------------------------------------ in words

const eight = new DataView(new ArrayBuffer(8));
const bits = (v) => {
  if (Number.isNaN(v)) return "NaN"; // its other bits differ between engines
  eight.setFloat64(0, v);
  return eight.getBigUint64(0).toString(16).padStart(16, "0");
};
const number = (v) => (Number.isSafeInteger(v) && !Object.is(v, -0) ? String(v) : Number.isFinite(v) ? `${bits(v)} (${Number(v.toPrecision(6))})` : String(v));
const kindOf = (v) => (Array.isArray(v) ? "" : v.constructor === Object || !v.constructor ? "" : `${v.constructor.name} `);
const entries = (v) => (Array.isArray(v) ? v.map((x, i) => [i, x]) : v instanceof Map ? [...v].map(([k, x]) => [`Map ${k}`, x]) : v instanceof Set ? [...v].map((x, i) => [`Set ${i}`, x]) : Object.entries(v).filter(([key]) => !(omit && key === "missingY")).map(([key, x]) => [key, key === "seconds" ? "(time)" : x]));
/** A value in full, as one text: its kinds, its own fields in their order, and every bit. */
function inFull(v, seen = []) {
  if (typeof v === "number") return Number.isSafeInteger(v) && !Object.is(v, -0) ? String(v) : bits(v);
  if (typeof v === "string") return JSON.stringify(v === VERSION ? "(version)" : omit ? v.replace(/,\s*"missingY": ?"omit"/g, "") : v); // a release changes it
  if (typeof v === "function") return "(function)";
  if (v === null || typeof v !== "object") return String(v);
  if (seen.includes(v)) return "(again)";
  if ("__wbg_ptr" in v) return `(${v.constructor.name} of the engine)`;
  if (ArrayBuffer.isView(v)) return `${v.constructor.name}[${Array.from(v, (x) => inFull(x)).join(",")}]`;
  if (v instanceof Date) return `Date ${v.getTime()}`;
  const inside = entries(v).map(([key, x]) => (Array.isArray(v) ? "" : `${JSON.stringify(String(key))}:`) + inFull(x, [...seen, v]));
  return kindOf(v) + (Array.isArray(v) ? `[${inside.join(",")}]` : `{${inside.join(",")}}`);
}
const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const SHORT = 180;
/** The lines that the file holds of a result: `path: what stands there`. */
function lines(v, path = "", depth = 0) {
  const at = path || "(all)";
  if (typeof v === "number") return [[at, number(v)]];
  const text = inFull(v);
  if (text.length <= SHORT) return [[at, text]];
  if (typeof v === "string" && omit) v = JSON.parse(text);
  if (typeof v === "string") return [[at, `text of ${v.length} characters, sha256 ${sha(v)}: ${JSON.stringify(v.slice(0, 60))}`]];
  if (ArrayBuffer.isView(v)) return [[at, `${v.constructor.name} of ${v.length}, sha256 ${sha(text)}: ${Array.from(v.subarray(0, 2), (x) => number(Number(x))).join(", ")}`]];
  const inside = entries(v);
  if (depth === 3 || (Array.isArray(v) && (inside.length > 4 || v.every((x) => x === null || typeof x !== "object")))) return [[at, `${kindOf(v)}of ${inside.length}, sha256 ${sha(text)}: ${text.slice(0, 60)}`]];
  return [[`${at} has`, `${kindOf(v)}${Array.isArray(v) ? `a list of ${inside.length}` : inside.map(([key]) => key).join(" ")}`], ...inside.flatMap(([key, x]) => lines(x, path ? `${path}.${key}` : String(key), depth + 1))];
}

// ------------------------------------------------------------ the comparison

if (show !== undefined) {
  if (!Object.hasOwn(RESULTS, show)) throw new Error(`No result is called ${JSON.stringify(show)}. They are: ${Object.keys(RESULTS).join("; ")}.`);
  const value = await RESULTS[show]();
  const all = (v, path) => (v !== null && typeof v === "object" && !("__wbg_ptr" in v) && inFull(v).length > SHORT && !ArrayBuffer.isView(v) ? entries(v).flatMap(([key, x]) => all(x, `${path}.${key}`)) : [`${path}: ${typeof v === "string" ? v : ArrayBuffer.isView(v) ? Array.from(v, (x) => number(Number(x))).join(" ") : inFull(v)}`]);
  console.log(all(value, "").join("\n"));
  process.exit(0);
}

const held = existsSync(FROZEN) ? JSON.parse(readFileSync(FROZEN, "utf8")) : { about: "What the public API gives for datasets with one response, as it was before a dataset could have several. Written by node tools/check_one_response.mjs --write, which adds results and never changes one; the script says how to read it.", results: {} };
let failures = 0;
let compared = 0;
const added = [];
console.log("One response, as before a dataset could have several (tools/fixtures/one_response_frozen.json)");
for (const [name, run] of Object.entries(RESULTS)) {
  let now;
  try {
    now = Object.fromEntries(lines(await run()));
  } catch (error) {
    failures++;
    console.log(`    FAIL ${name}: it throws ${error?.code ?? error?.name}: ${error?.message}`);
    if (!error?.code) console.log(error?.stack);
    continue;
  }
  if (!Object.hasOwn(held.results, name)) {
    if (write) {
      held.results[name] = now;
      added.push(name);
    } else {
      failures++;
      console.log(`    FAIL ${name}: not recorded yet (--write records what is new)`);
    }
    continue;
  }
  const then = held.results[name];
  const paths = [...new Set([...Object.keys(then), ...Object.keys(now)])];
  const other = paths.filter((path) => then[path] !== asRecorded(path, now[path]));
  compared += paths.length;
  if (other.length) {
    failures++;
    console.log(`    FAIL ${name}: ${other.length} of ${paths.length} entries differ`);
    for (const path of other.slice(0, 6)) console.log(`         ${path}\n           then ${then[path] ?? "(not there)"}\n           now  ${now[path] ?? "(not there)"}`);
  } else console.log(`    ok   ${name} (${paths.length})`);
}
// The same with missingY: "omit" in every pls(), which changes nothing where no reference is missing: one line for all.
{
  omit = true;
  const other = [];
  let count = 0;
  for (const [name, run] of Object.entries(RESULTS)) {
    if (name.endsWith(", refused") || !Object.hasOwn(held.results, name)) continue; // (some of the refusals are of a missing reference)
    count++;
    const now = await (async () => run())().then((value) => Object.fromEntries(lines(value)), (error) => ({ "(all)": `it throws ${error?.message}` }));
    const then = held.results[name];
    other.push(...[...new Set([...Object.keys(then), ...Object.keys(now)])].filter((path) => then[path] !== asRecorded(path, now[path])).map((path) => `${name}, ${path}\n           then ${then[path] ?? "(not there)"}\n           now  ${now[path] ?? "(not there)"}`));
  }
  omit = false;
  if (other.length) failures++;
  console.log(`    ${other.length ? "FAIL" : "ok  "} ${count} of them with missingY: "omit" in every pls(), which leaves out no row here, are the same${other.length ? `; not:\n         ${other.slice(0, 12).join("\n         ")}` : ""}`);
}
// The comparison itself: a last bit, a word, a field and an order of fields are each found.
{
  const values = Float64Array.from({ length: 200 }, (_, i) => Math.sqrt(i + 2));
  const same = { values, text: "word ".repeat(80), rows: Array.from({ length: 9 }, (_, i) => ({ id: `C${i}`, value: i / 3 })), n: 3 };
  const nudged = (v) => (eight.setFloat64(0, v), eight.setBigUint64(0, eight.getBigUint64(0) + 1n), eight.getFloat64(0));
  const said = (v) => JSON.stringify(lines(v));
  const changes = {
    "a last bit in a list": { ...same, values: values.map((v, i) => (i === 150 ? nudged(v) : v)) },
    "a last bit in a row": { ...same, rows: same.rows.map((row, i) => (i === 7 ? { ...row, value: nudged(row.value) } : row)) },
    "a letter": { ...same, text: `${same.text.slice(0, -2)}x ` },
    "a field more": { ...same, more: undefined },
    "fields in another order": Object.fromEntries(Object.entries(same).reverse()),
    "minus zero": { ...same, n: -0 },
  };
  const missed = Object.keys(changes).filter((what) => said(changes[what]) === said(same));
  if (missed.length) failures++;
  console.log(`    ${missed.length ? "FAIL" : "ok  "} the comparison finds ${Object.keys(changes).join(", ")}${missed.length ? `; not: ${missed.join(", ")}` : ""}`);
}
const gone = Object.keys(held.results).filter((name) => !Object.hasOwn(RESULTS, name));
if (gone.length) {
  failures++;
  console.log(`    FAIL recorded, and not tried any more: ${gone.join("; ")}`);
}
if (added.length && !failures) {
  writeFileSync(FROZEN, `${JSON.stringify(held, null, 1)}\n`);
  console.log(`    recorded: ${added.join("; ")}`);
}
console.log(failures ? `${failures} failed` : `All ${Object.keys(RESULTS).length} results are as before: ${compared} entries, bit for bit`);
process.exit(failures ? 1 : 0);
