#!/usr/bin/env node
// Every pipeline step before every model on every route: the behaviour of the
// public API (web/patworks.js) recorded cell by cell, so that a change of its
// internals can show which cells it changes, and only those.
//
// The data are small and synthetic (tools/fixtures/contract_data.json: 36 rows,
// 40 variables, 6 groups, 2 classes; also with 3 gaps in the spectra), stored
// as numbers because Math.exp may differ in its last digit between engines.
//
// 1. Right. Where crossValidate runs, it equals refitting the pipeline by hand
//    on every fold: the same bits, or 1e-12 for pls({ algorithm }) "simpls" and
//    "dspls", whose folds the engine fits by IKPLS 1 (observed 2e-14; the
//    predictions are of order 1 and the four algorithms are one model for one
//    response). Pairs of steps before pls() too: one step for every kind of
//    contract here, every pair with --pairs.
// 2. Consistent. No route scores a pipeline that fit() refuses, and no route
//    that refits runs a step that holds a fitted model (VIPSelector,
//    SRSelector: its selection saw the held-out rows).
// 3. The same as before. tools/fixtures/contract_golden.json holds, per cell,
//    a hash of the numbers the route returns (of a cross-validation also its
//    warnings and the names of the held-out groups), or "!" and the key of the
//    refusal (code, PATworks id, message). A cell that differs fails.
//
// The golden file is a tool for the step-by-step rewrite of the pipeline
// contract, not a permanent law. A change that means to alter cells re-records
// it with --write, which prints every cell it changes: list them in the commit.
//
//   node tools/check_contract.mjs            the check
//   node tools/check_contract.mjs --write    record, printing what changed
//   node tools/check_contract.mjs --pairs    every pair of steps, 4 models (minutes)
//   node tools/check_contract.mjs --time     timings on beer, and the sizes
//
// Exits non-zero on any failure.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const flags = process.argv.slice(2);
for (const flag of flags) if (!["--write", "--pairs", "--time"].includes(flag)) throw new Error(`Unknown option ${flag} (--write, --pairs, --time).`);
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
await pw.loadExtras();

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};

// ------------------------------------------------------------ the data

const data = JSON.parse(readFileSync(root + "tools/fixtures/contract_data.json", "utf8"));
const n = data.y.length;
const p = data.axis.length;
const dataset = (gaps) => {
  const X = Float64Array.from(data.X.flat());
  for (const [i, j] of gaps ? data.gaps : []) X[i * p + j] = NaN;
  return new pw.Dataset({
    name: "contract", X, y: Float64Array.from(data.y), axis: Float64Array.from(data.axis), axisName: "x", axisUnit: "nm",
    responseName: "y", responseUnit: "", ids: data.y.map((_, i) => "r" + i), roles: Array(n).fill("calibration"), sourceRows: data.y.map((_, i) => i),
    groups: data.y.map((_, i) => "g" + Math.floor(i / 6)), groupName: "GroupLabels", classes: data.y.map((_, i) => (i % 2 ? "b" : "a")), className: "class",
  });
};
const full = dataset(false);
const gaps = dataset(true);
const { external, pure } = data;
/** Three folds of whole groups (g0 and g3, g1 and g4, g2 and g5). */
const foldIds = data.y.map((_, i) => 1 + (Math.floor(i / 6) % 3));
const kfold = await pw.makeSplits(n, { method: "kfold", numFolds: 3, seed: 1 });

// ------------------------------------------------------------ steps and models

const held = await pw.pipeline(pw.pls({ components: 2 })).fit(full);
const NONE = "(none)";
const STEPS = {
  [NONE]: null,
  SNV: () => pw.snv(), MSC: () => pw.msc(), SavGol: () => pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), "SavGol(samples)": () => pw.savgol({ window: 5, polyOrder: 2, dimension: 1 }),
  NorrisWilliamsDerivative: () => pw.norrisWilliams(), PolynomialBaseline: () => pw.detrend(), LinearBaseline: () => pw.linearBaseline(), VectorNormalizer: () => pw.vectorNormalize(), RangeNormalizer: () => pw.rangeNormalize(),
  StandardScaler: () => pw.standardScale(), ParetoScaler: () => pw.paretoScale(), MeanCenter: () => pw.meanCenter(), NonNegativeClip: () => pw.nonNegative(), MeanFilter: () => pw.meanFilter(), MedianFilter: () => pw.medianFilter(),
  IntensityConverter: () => pw.convertIntensity({ inputUnit: "transmittance", outputUnit: "absorbance" }), RangeSelector: () => pw.selectRange({ start: 1050, end: 1300 }), IndexSelector: () => pw.selectFeatures({ features: [2, 5, 8, 11, 14, 20, 25, 27, 30] }),
  AsLS: () => pw.asls(), ArPLS: () => pw.arpls(), AirPLS: () => pw.airpls(), WhittakerFilter: () => pw.whittaker({ lambda: 10 }), "WhittakerFilter(gcv,calibration)": () => pw.whittaker({ lambda: "gcv", lambdaScope: "calibration" }),
  EMSC: () => pw.emsc(), RNV: () => pw.rnv(), RubberbandBaseline: () => pw.rubberband(), HampelFilter: () => pw.hampel(), BandNormalizer: () => pw.bandNormalize({ start: 1050, end: 1150 }), PeakNormalizer: () => pw.peakNormalize({ point: 1120 }),
  MinMaxScaler: () => pw.minMaxScale(), VastScaler: () => pw.vastScale(), PoissonScaler: () => pw.poissonScale(), BlockScaler: () => pw.blockScale(), FeatureModeScaler: () => pw.featureModeScale(), PQN: () => pw.pqn(),
  SubsetSNV: () => pw.subsetSNV(), CenteredVectorNormalizer: () => pw.centeredVectorNormalize(), ConstantBaseline: () => pw.constantBaseline(), ReferenceBaseline: () => pw.referenceBaseline(),
  SplineBaseline: () => pw.splineBaseline(), IModPolyBaseline: () => pw.imodpolyBaseline(), SNIPBaseline: () => pw.snipBaseline(), TopHatBaseline: () => pw.topHatBaseline(), GaussianSmoother: () => pw.gaussianSmoother({ sigma: 15 }),
  LOWESSSmoother: () => pw.lowessSmoother({ span: 0.3 }), PSplineSmoother: () => pw.psplineSmoother({ numKnots: 12 }), ModifiedSincFilter: () => pw.modifiedSincFilter({ window: 9 }), WaveletDenoiser: () => pw.waveletDenoiser(), SIMCADerivative: () => pw.simcaDerivative(),
  EISC: () => pw.eisc(), "EISC(constituents)": () => pw.eisc({ constituentSpectra: pure }), OPLEC: () => pw.oplec(), SpectralBandFeatures: () => pw.spectralBandFeatures({ bands: [[1050, 1150], [1200, 1300]] }),
  FoldPLSSelector: () => pw.foldPLSSelector(), IntervalPLSSelector: () => pw.intervalPLSSelector({ width: 10, components: 2 }), CARSSelector: () => pw.carsSelector({ numIterations: 8, numComponents: 2 }), "CARSSelector(groups)": () => pw.carsSelector({ groupField: "GroupLabels" }),
  MCUVESelector: () => pw.mcuveSelector({ numResamples: 20, numComponents: 2 }), SPASelector: () => pw.spaSelector({ numVariables: 6 }), CovSelSelector: () => pw.covSelSelector({ topK: 6 }), RecursivePLSSelector: () => pw.recursivePLSSelector(),
  VIPSelector: () => pw.vipSelector(held, { threshold: 0.5 }), SRSelector: () => pw.srSelector(held, { threshold: 0.0001 }),
  OSC: () => pw.osc(), OPLSFilter: () => pw.oplsFilter(), DirectOrthogonalization: () => pw.directOrthogonalization(), EPO: () => pw.epo({ xExternal: external }), GLSW: () => pw.glsw({ xExternal: external }), "GLSW(grouped)": () => pw.glsw({ mode: "grouped" }),
  "GroupCenter(within)": () => pw.groupCenterStep(), "GroupCenter(centroid)": () => pw.groupCenterStep({ mode: "centroid" }), FittedImputer: () => pw.fittedImputerStep(), Augment: () => pw.augmentation.addNoise(),
};
/** The steps that hold a model fitted on every row: no route that refits may run them. */
const HOLDS_FITTED_MODEL = ["VIPSelector", "SRSelector"];

const MODELS = {
  pls: () => pw.pls({ components: 2 }), "pls(simpls)": () => pw.pls({ components: 2, algorithm: "simpls" }), "pls(dspls)": () => pw.pls({ components: 2, algorithm: "dspls" }), pcr: () => pw.pcr({ components: 2 }), mlr: () => pw.mlr(),
  plsda: () => pw.plsda({ components: 2 }), simca: () => pw.simca({ components: 2 }), knn: () => pw.knn({ neighbors: 3 }), discriminantAnalysis: () => pw.discriminantAnalysis({ regularization: 0.5 }),
  knnRegression: () => pw.knnRegression({ neighbors: 3 }), cls: () => pw.cls({ algorithm: "ls" }), pacls: () => pw.pacls(),
  "cls(library)": () => pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" }), "pacls(library)": () => pw.pacls({ pureSpectra: pure, component: 0 }),
  huberPls: () => pw.huberPls({ components: 2 }), kernelPls: () => pw.kernelPls({ components: 2 }), lwpls: () => pw.locallyWeightedPls({ components: 2, numNeighbors: 12 }), lssvm: () => pw.lssvm(), sport: () => pw.sport({ views: [[pw.snv()], []], components: [1, 1] }),
  ensemble: null, // predictionEnsemble of (the step, pls) and pcr
};
/** pls({ algorithm }): crossValidate fits the folds by IKPLS 1. */
const NEAR = { "pls(simpls)": 1e-12, "pls(dspls)": 1e-12 };

const chain = (steps, model) => pw.pipeline(...steps.map((s) => s()), model());
const template = (step, model) => {
  const steps = STEPS[step] ? [STEPS[step]] : [];
  return model === "ensemble" ? pw.predictionEnsemble([chain(steps, MODELS.pls), chain([], MODELS.pcr)]) : chain(steps, MODELS[model]);
};

// ------------------------------------------------------------ hashes

/** 32-bit FNV-1a of a text, as 8 hexadecimal digits. */
const hashText = (text) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
};
const bits = new DataView(new ArrayBuffer(8));
const scalar = (v) => {
  if (typeof v !== "number") return JSON.stringify(v) ?? "undefined";
  if (Number.isNaN(v)) return "NaN";
  bits.setFloat64(0, v);
  return bits.getBigUint64(0).toString(16);
};
/** Every number, text and flag of a value, in order: numbers by their bits. */
const flatten = (v, out = []) => {
  if (v !== null && typeof v === "object") for (const x of ArrayBuffer.isView(v) ? v : Object.values(v)) flatten(x, out);
  else out.push(scalar(v));
  return out;
};
const digest = (v) => hashText(flatten(v).join(","));

/** The refusals met, by the hash of their text. */
const refusals = {};
/** One cell: { ok, value, token }. An error without a typed code is a crash and is recorded as such. */
const cell = async (run) => {
  try {
    const value = await run();
    return { ok: true, value, token: digest(value) };
  } catch (error) {
    const refusal = { code: error?.code ?? error?.name ?? "Error", id: error?.details?.id ?? null, message: String(error?.message ?? error) };
    const key = hashText(JSON.stringify(refusal));
    refusals[key] = refusal;
    return { ok: false, refusal, token: "!" + key };
  }
};

// ------------------------------------------------------------ routes

const outputs = (r) => {
  const q = r?.predictions ?? r;
  return Array.from(q?.values ?? q?.labels ?? q);
};
const byHand = async (make, d, folds) => {
  const out = new Array(d.rows);
  for (const f of [...new Set(folds)].sort((a, b) => a - b)) {
    const rows = folds.map((_, i) => i);
    const test = rows.filter((i) => folds[i] === f);
    const fitted = await make().fit(d.take(rows.filter((i) => folds[i] !== f)));
    const predicted = outputs(await fitted.predict(d.take(test)));
    fitted.dispose?.();
    test.forEach((i, j) => (out[i] = predicted[j]));
  }
  return out;
};
const scoresOf = (r) => [r.score, r.scores, r.rmse, r.rmsecv, r.rmsec, r.foldScores, r.meanScore, r.bestComponents, r.curve, r.outOfFold];
/** What a cross-validation says about its folds: the warnings and the names of held-out groups. */
const saidOf = (r) => [r.warnings, r.foldNames];
const rowsOf = (results) => results.map((r) => [r.status, r.score ?? r.selectionScore, r.pooledScore, r.meanScore, r.foldScores]);
const failedRows = (results) => results.map((r) => [r.status, r.errorId ?? r.errorCode, r.errorMessage]);
const grid = (make, d, options) => pw.gridSearch(make, { q: [1] }, d, options);

/** The routes that take a template with any model. `make` builds it. */
const ROUTES = {
  build: async (make) => (make(), "built"),
  fit: async (make, d) => {
    const fitted = await make().fit(d);
    const r = await fitted.predict(d);
    fitted.dispose?.();
    return [outputs(r), r.probabilities, r.decision, r.q, r.t2];
  },
  cv: async (make, d) => {
    const r = await pw.crossValidate(make(), d, { foldIds });
    return { predicted: outputs(r), scores: scoresOf(r), said: saidOf(r) };
  },
  splits: async (make, d) => {
    const r = await pw.crossValidate(make(), d, { splits: kfold });
    return [outputs(r), scoresOf(r), saidOf(r)];
  },
  grid: async (make, d) => {
    const r = await grid(make, d, { foldIds, refit: false, errorAction: "error" });
    return [rowsOf(r.results), outputs(r.bestCV)];
  },
  perm: async (make, d) => {
    const r = await pw.permutationTest(make(), d, { cv: { foldIds }, numPermutations: 2 });
    return [r.observedStatistic, r.nullStatistics, r.pValue];
  },
  nested: async (make, d) => {
    const r = await pw.nestedValidate((train, inner) => grid(make, train, inner), d, { foldIds });
    return [r.score, r.foldScores, outputs(r)];
  },
  conformal: async (make, d) => {
    const r = await (await pw.splitConformal(make(), { coverage: 0.8 }).fit(d)).predict(d);
    return [r.values, r.lower, r.upper];
  },
  ensemble: async (make, d) => outputs(await (await pw.predictionEnsemble([make(), chain([], MODELS.pcr)]).fit(d)).predict(d)),
  "ensemble(cvWeighting)": async (make, d) => {
    const fitted = await pw.predictionEnsemble([make(), chain([], MODELS.pcr)], { cvWeighting: true }).fit(d);
    return [outputs(await fitted.predict(d)), fitted.cvErrors, fitted.memberWeights];
  },
};

const list = (step) => (STEPS[step] ? [STEPS[step]()] : []);
const classRows = (r) => ({ results: rowsOf(r.results), failed: failedRows(r.results), bestIndex: r.bestIndex, predicted: outputs(r) });
/** Whether plsdaPathSearch scored its last candidate (a failing one may only be recorded). */
const scoredLast = (c) => c.ok && c.value.results.at(-1)[0] === "passed";
/** The routes with one model of their own. */
const FIXED = {
  imputedCV: async (s) => outputs(await pw.imputedCrossValidate(template(s, "pls"), gaps, { foldIds })),
  bootstrapPLS: async (s) => {
    const r = await pw.bootstrapPLS(template(s, "pls"), full, { numBootstraps: 50 });
    return [r.numValid, r.quantities.map((q) => r[q])];
  },
  plsPathSearch: async (s) => {
    const r = await pw.plsPathSearch([list(s)], [1, 2], full, { foldIds, errorAction: "error" });
    return [rowsOf(r.results), r.bestEstimator.coef];
  },
  plsdaPathSearch: async (s) => classRows(await pw.plsdaPathSearch([list(s)], [1, 2], full, { foldIds, errorAction: "error" })),
  "plsdaPathSearch(refit: false)": async (s) => classRows(await pw.plsdaPathSearch([list(s)], [1, 2], full, { foldIds, refit: false })),
  "plsdaPathSearch(second candidate)": async (s) => classRows(await pw.plsdaPathSearch([[], list(s)], [1, 2], full, { splits: kfold, refit: false })),
  screenPLS: async (s) => {
    const r = await pw.screenPLS({ a: [list(s)[0] ?? null] }, [1, 2], full, { folds: 3, method: "groups", errorAction: "error" });
    return [r.results.map((m) => [m.numVariables, m.rmsec, m.rmsecv, m.r2CV, m.rank]), r.bestIndex];
  },
  intervalSearch: async (s) => {
    const r = await pw.intervalPLSSearch(full, { width: 20, components: [1, 2], steps: list(s), foldIds, errorAction: "error" });
    return [rowsOf(r.results), r.bestInterval, r.bestCV];
  },
  mccvOutlierMap: async (s) => (await pw.mccvOutlierMap(template(s, "pls"), full, { numResamples: 20 })).errors,
  influenceRefit: async (s) => (await (await template(s, "pls").fit(full)).regressionInfluence(full, { method: "refit" })).paths,
  batchMonitor: async (s) => {
    const m = await pw.batchMonitor({ preprocessing: list(s), numComponents: 2 }).fit(full);
    return [m.qLimit, m.t2Limit, m.calibrationQ, m.calibrationT2];
  },
  selectSamples: async (s) => (await pw.selectSamples(full, { count: 5, steps: list(s) })).order,
  preprocess: async (s) => (await pw.preprocess(full, list(s))).X,
  fitSteps: async (s) => (await pw.fitSteps(list(s), full)).transformed.X,
  multiBlock: async (s) => outputs(await (await pw.multiBlockRegressor({ estimator: MODELS.pls(), preprocessing: STEPS[s] ? { a: list(s) } : {} }).fit({ a: full, b: full })).predict({ a: full, b: full })),
};

// Other spellings of a step that the engine reads (aliases, any case, the
// patworks. prefix, PATworks' option names), as a recipe file may hold them.
const SPELLINGS = [
  { op: "SG", window: 7, polyOrder: 2 }, { op: "snv" }, { op: "patworks.preprocessing.SNV" }, { op: "detrend" }, { op: "snipbaseline" }, { op: "osc" }, { op: "patworks.preprocessing.OSC" }, { op: "GROUPCENTER", Mode: "Within" }, { op: "glsw", Mode: "grouped" },
  { op: "eisc" }, { op: "patworks.preprocessing.EISC" }, { op: "EISC", ConstituentSpectra: pure }, { op: "EISC", constituentSpectra: [] }, { op: "EISC", constituentSpectra: [], ConstituentSpectra: pure }, { op: "oplec" }, { op: "patworks.preprocessing.OPLEC", NumComponents: 2 },
  { op: "patworks.featureSelection.SPASelector", numVariables: 6 }, { op: "covselselector", topK: 6 }, { ...pw.vipSelector(held, { threshold: 0.5 }), op: "vipselector" }, { ...pw.srSelector(held, { threshold: 0.0001 }), op: "patworks.featureSelection.SRSelector" }, { op: "Foo" },
];
const spelled = ({ op, version: _, ...options }) => [op, ...Object.entries(options).map(([k, v]) => `${k}: ${v !== null && typeof v === "object" ? (Object.keys(v).length ? "…" : "[]") : v}`)].join(", ");

/** Two reasons to refuse at once: which one the user reads. */
const DOUBLE = {
  "VIPSelector before plsda, splitConformal": () => pw.splitConformal(template("VIPSelector", "plsda")),
  "VIPSelector before pls, gaps, cv": () => ROUTES.cv(() => template("VIPSelector", "pls"), gaps),
  "VIPSelector before pls, gaps, splits": () => ROUTES.splits(() => template("VIPSelector", "pls"), gaps),
  "VIPSelector before kernelPls, gaps, cv": () => ROUTES.cv(() => template("VIPSelector", "kernelPls"), gaps),
  "VIPSelector before knnRegression, gaps, cv": () => ROUTES.cv(() => template("VIPSelector", "knnRegression"), gaps),
  "VIPSelector before cls, gaps, cv": () => ROUTES.cv(() => template("VIPSelector", "cls"), gaps),
  "VIPSelector before pls, 900 folds, cv": () => pw.crossValidate(template("VIPSelector", "pls"), full, { method: "venetian", folds: 900 }),
  "VIPSelector before knnRegression, 900 folds, cv": () => pw.crossValidate(template("VIPSelector", "knnRegression"), full, { method: "venetian", folds: 900 }),
  "VIPSelector before cls, 900 folds, cv": () => pw.crossValidate(template("VIPSelector", "cls"), full, { method: "venetian", folds: 900 }),
  "EISC before plsda, gaps, cv": () => ROUTES.cv(() => template("EISC", "plsda"), gaps),
  "EISC before plsda, 900 folds, cv": () => pw.crossValidate(template("EISC", "plsda"), full, { method: "venetian", folds: 900 }),
  "EISC and OSC before plsda, fit": () => ROUTES.fit(() => chain([STEPS.EISC, STEPS.OSC], MODELS.plsda), full),
  "EISC and VIPSelector before knn, cv": () => ROUTES.cv(() => chain([STEPS.EISC, STEPS.VIPSelector], MODELS.knn), full),
  "OSC and EPO before knnRegression, fit": () => ROUTES.fit(() => chain([STEPS.OSC, STEPS.EPO], MODELS.knnRegression), full),
  "OPLEC, no candidate counts, plsdaPathSearch": () => pw.plsdaPathSearch([[pw.oplec()]], [], full, { foldIds }),
};

/**
 * What the routes say about groups, on data whose groups g0 and G00 differ only
 * in spelling: rows of one group in several folds, whole groups held out (with
 * their names), and splits that are not a partition. SNIPBaseline sends pls()
 * and plsda() through another fold loop than no step does.
 */
const alike = new pw.Dataset({ ...full, groups: full.groups.map((g) => (g === "g3" ? "G00" : g)) });
const FOLDS = { "rows of a group apart": { method: "venetian", folds: 4 }, "whole groups": { method: "groups" } };
const overlapping = await pw.makeSplits(n, { method: "kfold", numFolds: 3, numRepeats: 2, seed: 1 });
const SAYING = {
  ...Object.fromEntries([NONE, "SNIPBaseline"].flatMap((s) => Object.keys(MODELS).map((m) => [`crossValidate, ${s} | ${m}`, (o) => pw.crossValidate(template(s, m), alike, o)]))),
  permutationTest: (o) => pw.permutationTest(template("SNV", "pls"), alike, { cv: o, numPermutations: 2 }),
  "permutationTest, refitted": (o) => pw.permutationTest(template("SNV", "kernelPls"), alike, { cv: o, numPermutations: 2 }),
  gridSearch: (o) => grid(() => template("SNV", "pls"), alike, { ...o, refit: false }),
  nestedValidate: (o) => pw.nestedValidate((train, inner) => grid(() => template("SNV", "pls"), train, inner), alike, o),
  plsPathSearch: (o) => pw.plsPathSearch([[pw.snv()]], [1, 2], alike, o),
  plsdaPathSearch: (o) => pw.plsdaPathSearch([[pw.snv()]], [1, 2], alike, o),
  intervalPLSSearch: (o) => pw.intervalPLSSearch(alike, { width: 20, components: [1, 2], ...o }),
};

/** One step for every kind of contract (what it learns, from what, how it runs), for the pairs CI runs. */
const REPRESENTATIVES = [
  "SNV", "MSC", "SavGol(samples)", "RangeSelector", "PQN", "SNIPBaseline", "EISC", "EISC(constituents)", "OPLEC", "CARSSelector", "CARSSelector(groups)", "SPASelector", "OSC", "EPO", "GLSW(grouped)", "GroupCenter(within)", "GroupCenter(centroid)", "FittedImputer",
];
/** Folds that hold out rows of every group, so that OPLEC and GroupCenter(within) can run. */
const rowFolds = data.y.map((_, i) => 1 + (i % 3));

// ------------------------------------------------------------ the timings

if (flags.includes("--time")) {
  const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"))).role("calibration");
  const classed = new pw.Dataset({ ...beer, classes: Array.from(beer.y, (v) => (v > 12 ? "high" : "low")), className: "class" });
  const cv = { method: "venetian", folds: 5 };
  const P = pw.pipeline;
  const pls4 = () => pw.pls({ components: 4 });
  const derivative = (window = 15) => pw.savgol({ window, polyOrder: 2, derivative: 1 });
  const cross = (make, d = beer) => () => pw.crossValidate(make(), d, cv);
  const jobs = {
    "crossValidate SNV, SavGol, PLS 4": cross(() => P(pw.snv(), derivative(), pls4())),
    "crossValidate MSC, PLS 4": cross(() => P(pw.msc(), pls4())),
    "crossValidate AsLS, PLS 4": cross(() => P(pw.asls(), pls4())),
    "crossValidate SNIP, PLS 4": cross(() => P(pw.snipBaseline(), pls4())),
    "crossValidate OSC, PLS 4": cross(() => P(pw.osc(), pls4())),
    "crossValidate SNV, CARS, MeanCenter, PLS 2": cross(() => P(pw.snv(), pw.carsSelector({ numComponents: 3, numIterations: 10 }), pw.meanCenter(), pw.pls({ components: 2 }))),
    "crossValidate SNIP, PLS-DA 6": cross(() => P(pw.snipBaseline(), pw.plsda({ components: 6 })), classed),
    "crossValidate LOWESS, PLS-DA 6": cross(() => P(pw.lowessSmoother({ span: 0.05 }), pw.plsda({ components: 6 })), classed),
    "crossValidate P-splines, PLS-DA 6": cross(() => P(pw.psplineSmoother({ numKnots: 40 }), pw.plsda({ components: 6 })), classed),
    "crossValidate SNV, CLS": cross(() => P(pw.snv(), pw.cls({ algorithm: "ls" }))),
    "crossValidate SNV, kernelPls 3": cross(() => P(pw.snv(), pw.kernelPls({ components: 3 }))),
    "gridSearch, 24 candidates": () => pw.gridSearch((s) => P(pw.snv(), derivative(s.w), pw.pls({ components: s.c })), { w: [7, 11, 15, 21], c: [1, 2, 3, 4, 5, 6] }, beer, cv),
    "plsdaPathSearch, 2 recipes x 6 counts": () => pw.plsdaPathSearch([[pw.snv()], [pw.snipBaseline()]], [1, 2, 3, 4, 5, 6], classed, cv),
    "screenPLS, 4 recipes x 6 counts": () => pw.screenPLS({ a: [null, pw.snv()], b: [null, derivative()] }, [1, 2, 3, 4, 5, 6], beer),
    "bootstrapPLS, 200": () => pw.bootstrapPLS(P(pw.snv(), derivative(), pls4()), beer, { numBootstraps: 200 }),
    "permutationTest, 199": () => pw.permutationTest(P(pw.snv(), derivative(), pls4()), beer, { numPermutations: 199, cv }),
  };
  console.log(`Beer calibration (${beer.rows} x ${beer.cols}), 5 venetian folds, Node ${process.version}, load ${loadavg()[0].toFixed(1)}: median (fastest) of 9 runs, ms\n`);
  for (const [name, job] of Object.entries(jobs)) {
    await job();
    const times = [];
    for (let i = 0; i < 9; i++) {
      const start = performance.now();
      await job();
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(`  ${name.padEnd(46)} ${times[4].toFixed(1).padStart(7)} (${times[0].toFixed(1)})`);
  }
  console.log("\nSizes, bytes (gzipped)\n");
  for (const file of ["pkg/patworks_wasm_bg.wasm", "pkg/patworks_extra_bg.wasm", "patworks.js"]) {
    const bytes = readFileSync(`${root}web/${file}`);
    console.log(`  ${file.padEnd(46)} ${bytes.length} (${gzipSync(bytes, { level: 9 }).length})${file.endsWith("patworks.js") ? `, ${bytes.toString().split("\n").length - 1} lines` : ""}`);
  }
  process.exit(0);
}

// ------------------------------------------------------------ 1. and 2.: right and consistent

/** crossValidate against the manual refit, both as cells: "bits", "near", "refused" (both), or what is wrong. */
const agreement = (cv, hand, tolerance = 0) => {
  if (!cv.ok && !hand.ok) return "refused";
  if (!cv.ok) return `crossValidate refuses (${cv.refusal.code}: ${cv.refusal.message.slice(0, 120)}) but the manual refit runs`;
  if (!hand.ok) return `crossValidate runs but the manual refit fails (${hand.refusal.code}: ${hand.refusal.message.slice(0, 120)})`;
  const a = cv.value.predicted;
  const b = hand.value;
  if (digest(a) === digest(b)) return "bits";
  const d = typeof a[0] === "number" ? Math.max(...a.map((v, i) => Math.abs(v - b[i]))) : Infinity;
  return d <= tolerance ? "near" : `differs from the manual refit by ${d}`;
};

const start = performance.now();
const seconds = () => `${((performance.now() - start) / 1000).toFixed(0)} s`;

if (flags.includes("--pairs")) {
  const names = Object.keys(STEPS).filter((s) => ![NONE, "Augment", "SpectralBandFeatures", ...HOLDS_FITTED_MODEL].includes(s));
  for (const model of ["pls", "plsda", "knn", "knnRegression"]) {
    const count = { bits: 0, refused: 0 };
    const wrong = [];
    for (const a of names) {
      for (const b of names) {
        const make = () => chain([STEPS[a], STEPS[b]], MODELS[model]);
        const cv = await cell(async () => ({ predicted: outputs(await pw.crossValidate(make(), full, { foldIds: rowFolds })) }));
        const verdict = agreement(cv, await cell(() => byHand(make, full, rowFolds)));
        if (verdict in count) count[verdict]++;
        else wrong.push(`${a}, ${b}: ${verdict}`);
      }
    }
    check(`${names.length ** 2} pairs of steps before ${model}(): crossValidate is the manual refit, bit for bit, in ${count.bits}; both refuse ${count.refused} (${seconds()})`, !wrong.length, `${wrong.length}: ${wrong.slice(0, 20).join("\n         ")}`);
  }
  console.log(failures ? `\n${failures} check(s) failed.` : "\nEvery pair of steps agrees.");
  process.exit(failures ? 1 : 0);
}

/** The record: { section: { row: { column: token } } }. */
const record = {};
const put = (section, row, column, c) => {
  ((record[section] ??= {})[row] ??= {})[column] = c.token;
  return c;
};
const agree = { bits: 0, near: 0, refused: 0 };
const wrong = [];
/** Findings of rule 2 and of rule 1, as "step before model, route". */
const unfit = [];
const leaking = [];

const everyRoute = async (section, step, model, d) => {
  const make = () => template(step, model);
  const ran = {};
  for (const [route, run] of Object.entries(ROUTES)) {
    if (section === "gaps" && route === "build") continue;
    ran[route] = put(section, `${step} | ${model}`, route, await cell(() => run(make, d)));
  }
  const where = `${step} before ${model}`;
  for (const [route, c] of Object.entries(ran)) {
    if (!c.ok || route === "build" || route === "fit") continue;
    if (!ran.fit.ok) unfit.push(`${where}, ${route}`);
    if (HOLDS_FITTED_MODEL.includes(step)) leaking.push(`${where}, ${route}`);
  }
  const verdict = agreement(ran.cv, await cell(() => byHand(make, d, foldIds)), NEAR[model]);
  if (verdict in agree) agree[verdict]++;
  // A step holding a fitted model is refused by crossValidate alone (rule 2), and fit()'s refusals are rule 2's too.
  else if (!(HOLDS_FITTED_MODEL.includes(step) && !ran.cv.ok) && !unfit.includes(`${where}, cv`)) wrong.push(`${where}${section === "gaps" ? " (gaps)" : ""}: ${verdict}`);
  return ran;
};

console.log("\nEvery step before every model on every route\n");
for (const step of Object.keys(STEPS)) {
  let plsda;
  for (const model of Object.keys(MODELS)) {
    const ran = await everyRoute("models", step, model, full);
    if (model === "plsda") plsda = ran;
  }
  for (const [route, run] of Object.entries(FIXED)) {
    const c = put("routes", step, route, await cell(() => run(step)));
    if (route.startsWith("plsdaPathSearch") && scoredLast(c) && !plsda.fit.ok) unfit.push(`${step} before plsda, ${route}`);
    if (c.ok && HOLDS_FITTED_MODEL.includes(step) && !["selectSamples", "preprocess", "fitSteps", "multiBlock"].includes(route)) leaking.push(`${step}, ${route}`);
  }
}
for (const step of [NONE, "FittedImputer"]) for (const model of Object.keys(MODELS)) await everyRoute("gaps", step, model, gaps);
for (const s of SPELLINGS) {
  let plsdaFits;
  for (const model of ["pls", "plsda", "knn", "cls"]) {
    const make = () => pw.pipeline(s, MODELS[model]());
    const fit = put("spellings", spelled(s), `${model} fit`, await cell(() => ROUTES.fit(make, full)));
    const cv = put("spellings", spelled(s), `${model} cv`, await cell(() => ROUTES.cv(make, full)));
    if (model === "plsda") plsdaFits = fit.ok;
    if (cv.ok && !fit.ok) unfit.push(`${spelled(s)} before ${model}, cv`);
    if (cv.ok && /vipselector|srselector/i.test(s.op)) leaking.push(`${spelled(s)} before ${model}, cv`);
  }
  const search = put("spellings", spelled(s), "plsdaPathSearch", await cell(async () => classRows(await pw.plsdaPathSearch([[], [s]], [1, 2], full, { splits: kfold, refit: false }))));
  if (scoredLast(search) && !plsdaFits) unfit.push(`${spelled(s)} before plsda, plsdaPathSearch`);
}
for (const [name, run] of Object.entries(SAYING)) {
  for (const [folds, options] of Object.entries({ ...FOLDS, "overlapping splits": { splits: overlapping } })) put("what is said about groups", name, folds, await cell(async () => saidOf(await run(options))));
}
for (const [name, run] of Object.entries(DOUBLE)) put("two reasons", name, "answer", await cell(run));

const pairs = { bits: 0, refused: 0 };
const wrongPairs = [];
for (const a of REPRESENTATIVES) {
  for (const b of REPRESENTATIVES) {
    const make = () => chain([STEPS[a], STEPS[b]], MODELS.pls);
    const cv = put("pairs before pls", a, b, await cell(async () => ({ predicted: outputs(await pw.crossValidate(make(), full, { foldIds: rowFolds })) })));
    const verdict = agreement(cv, await cell(() => byHand(make, full, rowFolds)));
    if (verdict in pairs) pairs[verdict]++;
    else wrongPairs.push(`${a}, ${b}: ${verdict}`);
  }
}

const tokens = Object.values(record).flatMap((rows) => Object.values(rows)).flatMap((row) => Object.values(row));
const refused = tokens.filter((t) => t.startsWith("!")).length;
console.log(`  ${tokens.length} cells: ${tokens.length - refused} run, ${refused} are refused with ${Object.keys(refusals).length} different messages (${seconds()})\n`);

check(`crossValidate is the manual refit of every fold: bit for bit in ${agree.bits} cells, to 1e-12 in ${agree.near} (pls({ algorithm })), both refuse in ${agree.refused}`, !wrong.length, `${wrong.length}: ${wrong.slice(0, 20).join("\n         ")}`);
check(`${REPRESENTATIVES.length ** 2} pairs of steps before pls(): bit for bit in ${pairs.bits}, both refuse in ${pairs.refused}`, !wrongPairs.length, `${wrongPairs.length}: ${wrongPairs.slice(0, 20).join("\n         ")}`);
check("no route scores a pipeline that fit() refuses", !unfit.length, `${unfit.length}: ${unfit.slice(0, 20).join("\n         ")}`);
check("no route that refits runs VIPSelector or SRSelector, which hold a fitted model", !leaking.length, `${leaking.length}: ${leaking.slice(0, 20).join("\n         ")}`);

// ------------------------------------------------------------ 3. the same as before

const goldenFile = root + "tools/fixtures/contract_golden.json";
const golden = existsSync(goldenFile) ? JSON.parse(readFileSync(goldenFile, "utf8")) : { cells: {}, refusals: {} };
/** The file: per section the columns once, then one line of tokens per row, so that a change shows as the rows it touches. */
const columnsOf = (rows) => [...new Set(Object.values(rows).flatMap((row) => Object.keys(row)))];
const unpack = (section) => Object.fromEntries(Object.entries(golden.cells[section]?.rows ?? {}).map(([row, line]) => [row, Object.fromEntries(line.split(" ").map((token, k) => [golden.cells[section].columns[k], token]))]));
const say = (token, table) => (token === undefined ? "no such cell" : token.startsWith("!") ? `refused, ${table[token.slice(1)]?.code}: ${table[token.slice(1)]?.message.slice(0, 150)}` : `ran, ${token}`);
const changed = [];
for (const section of new Set([...Object.keys(record), ...Object.keys(golden.cells)])) {
  const before = unpack(section);
  const now = record[section] ?? {};
  for (const row of new Set([...Object.keys(before), ...Object.keys(now)])) {
    for (const column of new Set([...Object.keys(before[row] ?? {}), ...Object.keys(now[row] ?? {})])) {
      const [was, is] = [before[row]?.[column], now[row]?.[column]];
      if (was !== is) changed.push({ cell: `${section}: ${row}, ${column}`, was: say(was, golden.refusals), is: say(is, refusals) });
    }
  }
}
if (flags.includes("--write")) {
  // Cells with the same change are printed together.
  const kinds = new Map();
  for (const c of changed) {
    const kind = golden.cells[c.cell.split(":")[0]] ? `was: ${c.was}\n  is:  ${c.is}` : `new section "${c.cell.split(":")[0]}"`;
    kinds.set(kind, [...(kinds.get(kind) ?? []), c.cell]);
  }
  console.log(`\n${changed.length} cells changed`);
  for (const [kind, cells] of kinds) console.log(`\n  ${kind}\n  ${cells.length} cells${kind.startsWith("new") ? "" : `:\n    ${cells.join("\n    ")}`}`);
  const text = JSON.stringify(
    {
      about: "Written by node tools/check_contract.mjs --write: per section the columns, then per row one token per column: a hash of the result, or ! and the key of the refusal.",
      cells: Object.fromEntries(
        Object.entries(record).map(([section, rows]) => {
          const columns = columnsOf(rows);
          return [section, { columns, rows: Object.fromEntries(Object.entries(rows).map(([row, line]) => [row, columns.map((c) => line[c]).join(" ")])) }];
        }),
      ),
      refusals: Object.fromEntries(Object.entries(refusals).sort(([a], [b]) => (a < b ? -1 : 1))),
    },
    null,
    1,
  );
  writeFileSync(goldenFile, text + "\n");
  console.log(`\nWrote ${goldenFile} (${(text.length / 1000).toFixed(0)} kB)`);
} else {
  check(
    `all ${tokens.length} cells are as recorded in tools/fixtures/contract_golden.json`,
    !changed.length,
    `${changed.length} differ. If this change means to alter them, record them with --write and list them in the commit.\n         ${changed.slice(0, 20).map((c) => `${c.cell}\n             was: ${c.was}\n             is:  ${c.is}`).join("\n         ")}`,
  );
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nThe pipeline contract holds.");
process.exit(failures ? 1 : 0);
