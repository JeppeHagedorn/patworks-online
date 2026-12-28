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
//    contract here, every pair with --pairs. Each count of plsdaPathSearch
//    scores as its pipeline refitted by hand, and a view of sport() equals the
//    same step before the model. Every step once in a branch of featureUnion()
//    too: also the bits of the step alone, on every route that takes both.
// 2. Consistent. No route scores a pipeline that fit() refuses, and no route
//    that refits runs a step that holds a fitted model (VIPSelector,
//    SRSelector: its selection saw the held-out rows). No classifier's result
//    changes when the numeric references are shuffled: it never sees them.
//    With the table's refusals off, a step that learns from numbers still
//    fails before a classifier. Every object of the engine that a refit makes
//    is freed, also in a fold that fails.
// 3. Declared. web/contract.js says what every step learns and needs, and which
//    route takes it. Complete: every step of the engine and every model has an
//    entry, and every exported function that refits is a route. True: the facts
//    the engine writes about its own steps (step_facts.json, from a Rust test)
//    equal the declaration, and each flag holds in what a fitted step does.
//    Every cell: it runs, or it is refused with the declared code, id and words.
// 4. The same as before. tools/fixtures/contract_golden.json holds, per cell,
//    a hash of the numbers the route returns (of a cross-validation also its
//    warnings and the names of the held-out groups), or "!" and the key of the
//    refusal (code, PATworks id, message). A cell that differs fails. What a
//    route says when one fold cannot be fitted or predicted is recorded too,
//    with the details of the error.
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

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import * as contract from "../web/contract.js";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const flags = process.argv.slice(2);
for (const flag of flags) if (!["--write", "--pairs", "--time"].includes(flag)) throw new Error(`Unknown option ${flag} (--write, --pairs, --time).`);
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm"), more: readFileSync(root + "web/pkg/patworks_more_bg.wasm") });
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
/** The same rows and classes, each with the numeric reference of another row. */
const shuffle = (d) => new pw.Dataset({ ...d, y: d.y.map((_, i) => d.y[(7 * i + 5) % n]) });
const shuffled = shuffle(full);
/** The same rows and classes with two responses, the first theirs. (What each function does with them: tools/check_responses.mjs.) */
const several = (({ y, responseName: _, responseUnit: __, ...rest }) => new pw.Dataset({ ...rest, Y: Float64Array.from({ length: 2 * n }, (_, k) => (k % 2 ? data.X[k >> 1][20] : y[k >> 1])), responseNames: ["first", "second"] }))(full);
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
  BackgroundFit: () => pw.backgroundFit({ background: pure[0] }), BEADS: () => pw.beads({ cutoff: 0.05, maxIterations: 5 }), VSN: () => pw.vsn({ numCouples: 20, numIterations: 30 }),
  FoldPLSSelector: () => pw.foldPLSSelector(), "FoldPLSSelector(classes)": () => pw.foldPLSSelector({ supportModel: pw.plsda({ components: 2 }) }), IntervalPLSSelector: () => pw.intervalPLSSelector({ width: 10, components: 2 }), CARSSelector: () => pw.carsSelector({ numIterations: 8, numComponents: 2 }), "CARSSelector(groups)": () => pw.carsSelector({ groupField: "GroupLabels" }),
  MCUVESelector: () => pw.mcuveSelector({ numResamples: 20, numComponents: 2 }), SPASelector: () => pw.spaSelector({ numVariables: 6 }), CovSelSelector: () => pw.covSelSelector({ topK: 6 }), RecursivePLSSelector: () => pw.recursivePLSSelector(),
  VIPSelector: () => pw.vipSelector(held, { threshold: 0.5 }), SRSelector: () => pw.srSelector(held, { threshold: 0.0001 }),
  OSC: () => pw.osc(), OPLSFilter: () => pw.oplsFilter(), DirectOrthogonalization: () => pw.directOrthogonalization(), EPO: () => pw.epo({ xExternal: external }), GLSW: () => pw.glsw({ xExternal: external }), "GLSW(grouped)": () => pw.glsw({ mode: "grouped" }),
  "GroupCenter(within)": () => pw.groupCenterStep(), "GroupCenter(centroid)": () => pw.groupCenterStep({ mode: "centroid" }), FittedImputer: () => pw.fittedImputerStep(),
  PCA: () => pw.pca({ numComponents: 4 }), "PCA(em)": () => pw.pca({ numComponents: 4, missingX: "em" }),
  ColumnTransformer: () => pw.columnTransformer([["low", pw.snv(), { start: 1050, end: 1150 }], ["high", [pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), pw.meanCenter()], { start: 1200, end: 1300 }]]),
  FeatureUnion: () => pw.featureUnion([["spectra", pw.snv()], ["scores", pw.pca({ numComponents: 3 })]]),
  "FeatureUnion(y)": () => pw.featureUnion([["all", "passthrough"], ["picked", pw.columnTransformer([["inner", pw.carsSelector({ numIterations: 8, numComponents: 2 }), "all"]])]]),
  "FeatureUnion(VIPSelector)": () => pw.featureUnion([["held", pw.vipSelector(held, { threshold: 0.5 })]]),
  Augment: () => pw.augmentation.addNoise(),
};
/** The steps that hold a model fitted on every row: no route that refits may run them. */
const HOLDS_FITTED_MODEL = ["VIPSelector", "SRSelector", "FeatureUnion(VIPSelector)"];

const MODELS = {
  pls: () => pw.pls({ components: 2 }), "pls(em)": () => pw.pls({ components: 2, missingX: "em" }), "pls(simpls)": () => pw.pls({ components: 2, algorithm: "simpls" }), "pls(dspls)": () => pw.pls({ components: 2, algorithm: "dspls" }), pcr: () => pw.pcr({ components: 2 }), mlr: () => pw.mlr(),
  plsda: () => pw.plsda({ components: 2 }), "plsda(em)": () => pw.plsda({ components: 2, missingX: "em" }), simca: () => pw.simca({ components: 2 }), knn: () => pw.knn({ neighbors: 3 }), discriminantAnalysis: () => pw.discriminantAnalysis({ regularization: 0.5 }),
  knnRegression: () => pw.knnRegression({ neighbors: 3 }), cls: () => pw.cls({ algorithm: "ls" }), pacls: () => pw.pacls(),
  "cls(library)": () => pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" }), "pacls(library)": () => pw.pacls({ pureSpectra: pure, component: 0 }),
  huberPls: () => pw.huberPls({ components: 2 }), kernelPls: () => pw.kernelPls({ components: 2 }), lwpls: () => pw.locallyWeightedPls({ components: 2, numNeighbors: 12 }), lssvm: () => pw.lssvm(), sport: () => pw.sport({ views: [[pw.snv()], []], components: [1, 1] }),
  // One model of the later families stands for all of them here, as they take the same way (docs/ADDING_A_FAMILY.md); tools/family_checks.mjs tries each of the others.
  predictorEnvelope: () => pw.predictorEnvelope({ dimension: 2 }),
  ensemble: null, // predictionEnsemble of (the step, pls) and pcr
};
const CLASSIFIERS = ["plsda", "plsda(em)", "simca", "knn", "discriminantAnalysis"];
/** The other member of an ensemble: after the imputer too, which every member needs to take gaps. */
const partner = (step) => chain(step === "FittedImputer" ? [STEPS.FittedImputer] : [], MODELS.pcr);
/** pls({ algorithm }): crossValidate fits the folds by IKPLS 1. */
const NEAR = { "pls(simpls)": 1e-12, "pls(dspls)": 1e-12 };

const chain = (steps, model) => pw.pipeline(...steps.map((s) => s()), model());
const template = (step, model) => {
  const steps = STEPS[step] ? [STEPS[step]] : [];
  return model === "ensemble" ? pw.predictionEnsemble([chain(steps, MODELS.pls), partner(step)]) : chain(steps, MODELS[model]);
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
/** Whether a value holds a handle of the engine: its address in the memory differs from run to run. */
const holdsHandle = (v) => v !== null && typeof v === "object" && !ArrayBuffer.isView(v) && (v.__wbg_ptr !== undefined || Object.values(v).some(holdsHandle));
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
    const q = predicted.length / test.length; // (of several responses a row of values for each)
    predicted.forEach((v, k) => (out[test[Math.floor(k / q)] * q + (k % q)] = v));
  }
  return out;
};
const scoresOf = (r) => [r.score, r.scores, r.rmse, r.rmsecv, r.rmsec, r.foldScores, r.meanScore, r.bestComponents, r.curve, r.outOfFold];
/** What a cross-validation says about its folds: the warnings and the names of held-out groups. */
const saidOf = (r) => [r.warnings, r.foldNames];
const rowsOf = (results) => results.map((r) => [r.status, r.score ?? r.selectionScore, r.pooledScore, r.meanScore, r.foldScores]);
const failedRows = (results) => results.map((r) => [r.status, r.errorId ?? r.errorCode, r.errorMessage]);
const grid = (make, d, options, q = [1]) => pw.gridSearch(make, { q }, d, options);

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
  ensemble: async (make, d) => outputs(await (await pw.predictionEnsemble([make(), partner(d === gaps && "FittedImputer")]).fit(d)).predict(d)),
  "ensemble(cvWeighting)": async (make, d) => {
    const fitted = await pw.predictionEnsemble([make(), partner(d === gaps && "FittedImputer")], { cvWeighting: true }).fit(d);
    return [outputs(await fitted.predict(d)), fitted.cvErrors, fitted.memberWeights];
  },
};

const list = (step) => (STEPS[step] ? [STEPS[step]()] : []);
const classRows = (r) => ({ results: rowsOf(r.results), failed: failedRows(r.results), bestIndex: r.bestIndex, predicted: outputs(r.bestPredictions) });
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
  plsdaPathSearch: async (s, d = full) => classRows(await pw.plsdaPathSearch([list(s)], [1, 2], d, { foldIds, errorAction: "error" })),
  "plsdaPathSearch(refit: false)": async (s, d = full) => classRows(await pw.plsdaPathSearch([list(s)], [1, 2], d, { foldIds, refit: false })),
  "plsdaPathSearch(second candidate)": async (s, d = full) => classRows(await pw.plsdaPathSearch([[], list(s)], [1, 2], d, { splits: kfold, refit: false })),
  screenPLS: async (s) => {
    const r = await pw.screenPLS({ a: [list(s)[0] ?? null] }, [1, 2], full, { folds: 3, method: "groups", errorAction: "error" });
    return [r.results.map((m) => [m.numVariables, m.rmsec, m.rmsecv, m.r2CV, m.rank]), r.bestIndex];
  },
  screenPLSDA: async (s, d = full) => {
    const r = await pw.screenPLSDA({ a: [list(s)[0] ?? null] }, [1, 2], d, { foldIds, errorAction: "error", topK: 2 });
    return { results: r.results.map((m) => [m.numVariables, m.balancedErrorCV, m.accuracyCV, m.rmsec, m.rmsecv, m.rank]), labels: r.elitePool.modelIds.map((id, k) => [id, r.elitePool.outOfFoldPredictions[k]]).sort((a, b) => a[0] - b[0]) };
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
  { op: "patworks.featureSelection.SPASelector", numVariables: 6 }, { op: "covselselector", topK: 6 }, { ...pw.vipSelector(held, { threshold: 0.5 }), op: "vipselector" }, { ...pw.srSelector(held, { threshold: 0.0001 }), op: "patworks.featureSelection.SRSelector" },
  { op: "patworks.featureSelection.foldplsselector", SUPPORTMODEL: { OP: "plsda", NumComponents: 2 } }, { op: "Foo" },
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
  "a scoring function that fails on split 1, a fit that fails on split 2": () => {
    const rows = data.y.map((_, i) => i).filter((i) => i !== 35);
    const splits = [{ trainIndices: rows.slice(6), testIndices: rows.slice(0, 6) }, { trainIndices: [...rows.slice(12), 35], testIndices: rows.slice(6, 12) }];
    return pw.crossValidate(failingTemplate("kernelPls", FAILING.fit), FAILING.fit.data, { splits, scoring: () => { throw new Error("no score"); } });
  },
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

/**
 * What the routes say when one fold fails: the code, the words with the fold's
 * name, and the details. A spectrum that is flat in the range the pipeline
 * keeps passes every check made before the folds and stops SNV inside them.
 * Fold 1 holds it out in "predict", so its prediction fails, and trains on it
 * in "fit"; in "components" fold 1 trains on too few rows for 8 components.
 * The ids hold a space, which some messages quote.
 */
const spaced = new pw.Dataset({ ...full, ids: data.y.map((_, i) => `r ${i}`) });
const flatAt = (row) => new pw.Dataset({ ...spaced, X: spaced.X.map((v, k) => (Math.floor(k / p) === row && data.axis[k % p] >= 1050 && data.axis[k % p] <= 1300 ? 1 : v)) });
const PARTS = { "a group": (i) => Math.floor(i / 6), "one row": (i) => i, "several rows": (i) => i % 4 };
const FAILING = {
  fit: { data: flatAt(35), folds: PARTS },
  predict: { data: flatAt(0), folds: PARTS },
  components: { data: spaced, folds: { "several rows": (i) => (i < 5 ? 1 : 0) }, components: 8 },
};
/** The options of a design: whole groups by name, or fold ids. */
const foldsAs = (part, of) => (part === "a group" ? { method: "groups" } : { foldIds: data.y.map((_, i) => 1 + of(i)) });
/** The same folds and one of them again: no partition, so crossValidate takes its loop over splits. */
const splitsAs = (of) => {
  const ids = data.y.map((_, i) => of(i));
  const all = [...new Set(ids)].sort((a, b) => a - b).map((f) => ({ trainIndices: ids.flatMap((v, i) => (v === f ? [] : [i])), testIndices: ids.flatMap((v, i) => (v === f ? [i] : [])) }));
  return { splits: [...all, all.at(-1)] };
};
const inRange = (...more) => [() => pw.selectRange({ start: 1050, end: 1300 }), STEPS.SNV, ...more];
/** A route's failing fold: every model at 2 components or at the failing count. */
const FAILS = {
  ...Object.fromEntries(Object.keys(MODELS).map((m) => [`cv, ${m}`, (f, part, of) => pw.crossValidate(failingTemplate(m, f), f.data, foldsAs(part, of))])),
  ...Object.fromEntries(Object.keys(MODELS).map((m) => [`splits, ${m}`, (f, _, of) => pw.crossValidate(failingTemplate(m, f), f.data, splitsAs(of))])),
  "cv, SNIPBaseline | plsda": (f, part, of) => pw.crossValidate(failingTemplate("plsda", f, STEPS.SNIPBaseline), f.data, foldsAs(part, of)),
  "cv, OSC | pls": (f, part, of) => pw.crossValidate(failingTemplate("pls", f, STEPS.OSC), f.data, foldsAs(part, of)),
  ...Object.fromEntries(["pls", "kernelPls", "cls", "ensemble"].flatMap((m) => [
    [`gridSearch, ${m}`, async (f, part, of) => failedRows((await grid((s) => (s.q ? failingTemplate(m, f) : chain([], MODELS.pcr)), f.data, { ...foldsAs(part, of), refit: false, errorAction: "record" }, [0, 1])).results)],
    [`permutationTest, ${m}`, (f, part, of) => pw.permutationTest(failingTemplate(m, f), f.data, { cv: foldsAs(part, of), numPermutations: 2 })],
  ])),
  // (A classifier's companion is one too.)
  ...Object.fromEntries(["plsda", "simca"].flatMap((m) => [
    [`gridSearch, ${m}`, async (f, part, of) => failedRows((await grid((s) => (s.q ? failingTemplate(m, f) : chain([], MODELS.knn)), f.data, { ...foldsAs(part, of), refit: false, errorAction: "record" }, [0, 1])).results)],
    [`permutationTest, ${m}`, (f, part, of) => pw.permutationTest(failingTemplate(m, f), f.data, { cv: foldsAs(part, of), numPermutations: 2 })],
  ])),
  "ensemble(cvWeighting)": async (f) => {
    const fitted = await pw.predictionEnsemble([failingTemplate("kernelPls", f), chain([], MODELS.pcr)], { cvWeighting: true, seed: 5 }).fit(f.data);
    const answer = [outputs(await fitted.predict(f.data)), fitted.cvErrors, fitted.memberWeights];
    fitted.dispose();
    return answer;
  },
  ...Object.fromEntries([["", inRange()], [", SNIPBaseline", inRange(STEPS.SNIPBaseline)]].flatMap(([name, steps]) => ["record", "error"].map((errorAction) => [
    `plsdaPathSearch${name}, ${errorAction}`,
    async (f, part, of) => {
      const r = await pw.plsdaPathSearch([[], steps.map((s) => s())], [1, f.components ?? 2], f.data, { ...foldsAs(part, of), errorAction, refit: false });
      return classRows(r);
    },
  ]))),
  "plsdaPathSearch, splits": async (f, _, of) => {
    const r = await pw.plsdaPathSearch([[], inRange().map((s) => s())], [1, f.components ?? 2], f.data, { ...splitsAs(of), refit: false });
    return [rowsOf(r.results), failedRows(r.results), r.bestIndex, r.bestSplitPredictions];
  },
};
function failingTemplate(m, f, ...more) {
  if (m === "ensemble") return pw.predictionEnsemble([failingTemplate("pls", f, ...more), chain([], MODELS.pcr)]);
  const step = MODELS[m]();
  const counted = f.components && step.components !== undefined && m !== "sport";
  return pw.pipeline(...inRange(...more).map((s) => s()), counted ? { ...step, components: f.components } : step);
}
/** An answer with the details of its error in its words, so that the record holds them. */
const withDetails = async (run) => {
  try {
    return await run();
  } catch (error) {
    throw Object.assign(new Error(`${error.message} ${JSON.stringify(error.details ?? null)}`), { code: error.code, name: error.name, details: error.details });
  }
};

/** One step for every kind of contract (what it learns, from what, how it runs), for the pairs CI runs. */
const REPRESENTATIVES = [
  "SNV", "MSC", "SavGol(samples)", "RangeSelector", "PQN", "SNIPBaseline", "EISC", "EISC(constituents)", "OPLEC", "CARSSelector", "CARSSelector(groups)", "SPASelector", "OSC", "EPO", "GLSW(grouped)", "GroupCenter(within)", "GroupCenter(centroid)", "FittedImputer", "SpectralBandFeatures", "PCA", "ColumnTransformer", "FeatureUnion", "FeatureUnion(y)",
];
/** Folds that hold out rows of every group, so that OPLEC and GroupCenter(within) can run. */
const rowFolds = data.y.map((_, i) => 1 + (i % 3));

const viewed = async (fitted) => outputs(await fitted.predict(full));
/** The other routes of the contract, by one call each: compared with the declaration, not recorded in the golden file. */
const UNRECORDED = {
  bootstrapPCA: (s) => pw.bootstrapPCA({ components: 2, steps: list(s) }, full, { numBootstraps: 50 }),
  multiIntervalPLSSearch: (s) => pw.multiIntervalPLSSearch(full, { width: 20, components: [1], steps: list(s), foldIds, errorAction: "error" }), // the default records the refusal as a failed candidate, as PATworks does
  randomSearch: (s) => pw.randomSearch(() => template(s, "pls"), { q: [1] }, full, { numCandidates: 1, foldIds, refit: false, errorAction: "error" }),
  sportView: async (s) => viewed(await pw.pipeline(pw.sport({ views: [list(s)], components: [1] })).fit(full)),
  normalizationReport: (s) => pw.normalizationReport([...list(s), pw.snv()], full, { step: list(s).length }),
  domainInvariantPls: async (s) => (await pw.domainInvariantPls({ components: 2, preprocessing: list(s) }).fit(full, full)).predict(full),
};

/** Exported functions that fit something and are no route of the contract, by the reason. */
const NOT_ROUTES = [
  ["it makes the template (the route \"build\")", ["pipeline"]],
  ["it makes a model step (its views are the route \"sportView\")", ["sport"]],
  ["it names the options of steps and fits nothing", ["resolveSteps"]],
  ["it runs one FoldPLSSelector, which it makes itself", ["plsSelectionWorkflow"]],
  ["it writes the template down, which is then fitted by the route \"fit\"", ["recipe"]],
  ["it fits an object of its own, not a pipeline or its steps", ["refitTransfer", "checkMetadataFunction"]],
];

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
  for (const file of ["pkg/patworks_wasm_bg.wasm", "pkg/patworks_extra_bg.wasm", "pkg/patworks_more_bg.wasm", "patworks.js", "contract.js"]) {
    const bytes = readFileSync(`${root}web/${file}`);
    console.log(`  ${file.padEnd(46)} ${bytes.length} (${gzipSync(bytes, { level: 9 }).length})${!file.includes("/") ? `, ${bytes.toString().split("\n").length - 1} lines` : ""}`);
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
  const names = Object.keys(STEPS).filter((s) => ![NONE, "Augment", "PCA(em)", ...HOLDS_FITTED_MODEL].includes(s));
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
  if (c.ok && holdsHandle(c.value)) throw new Error(`${section}: ${row}, ${column} returns a fitted object; record what it predicts.`);
  ((record[section] ??= {})[row] ??= {})[column] = c.token;
  return c;
};
const agree = { bits: 0, near: 0, refused: 0 };
const wrong = [];
/** Findings of rule 2 and of rule 1, as "step before model, route". */
const unfit = [];
const leaking = [];
/** Classifiers' cells whose result changes with the numeric references. */
const seeing = [];
let blind = 0;
const seesReferences = async (where, c, run, other = shuffled) => {
  if (!c.ok) return;
  blind++;
  const again = await cell(() => run(other));
  if (again.token !== c.token) seeing.push(`${where}: ${again.ok ? "another result" : `${again.refusal.code}: ${again.refusal.message.slice(0, 120)}`} with shuffled references`);
};
/** Each count of plsdaPathSearch's last candidate against its pipeline refitted by hand on every fold. */
const paths = { counts: 0, wrong: [] };
const balancedAccuracy = (labels) => {
  const classes = [...new Set(full.classes)];
  return classes.reduce((sum, c) => sum + labels.filter((l, i) => l === c && full.classes[i] === c).length / full.classes.filter((l) => l === c).length, 0) / classes.length;
};
/** The out-of-fold labels of screenPLSDA's elite pool against the pipeline refitted by hand on every fold. */
const screens = { counts: 0, wrong: [] };
const pathByHand = async (where, step, { results, bestIndex, predicted }, folds) => {
  const first = results.length - 2;
  for (const components of [1, 2]) {
    const k = first + components - 1;
    const [status, , pooled] = results[k];
    const hand = await cell(() => byHand(() => chain(STEPS[step] ? [STEPS[step]] : [], () => pw.plsda({ components })), full, folds));
    paths.counts++;
    if ((status === "passed") !== hand.ok) paths.wrong.push(`${where}, ${components} components: ${status}, but the manual refit ${hand.ok ? "runs" : `fails (${hand.refusal.message.slice(0, 120)})`}`);
    else if (hand.ok && Math.abs(pooled - balancedAccuracy(hand.value)) > 1e-12) paths.wrong.push(`${where}, ${components} components: scores ${pooled}, the manual refit ${balancedAccuracy(hand.value)}`);
    else if (hand.ok && k === bestIndex && digest(predicted) !== digest(hand.value)) paths.wrong.push(`${where}, ${components} components: other labels than the manual refit`);
  }
};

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
  if (CLASSIFIERS.includes(model)) for (const [route, c] of Object.entries(ran)) if (route !== "build") await seesReferences(`${where}, ${route}`, c, (d) => ROUTES[route](make, d), shuffle(d));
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
    if (route === "screenPLSDA") {
      await seesReferences(`${step}, ${route}`, c, (d) => run(step, d));
      if (c.ok) {
        for (const [id, labels] of c.value.labels) {
          const hand = await cell(() => byHand(() => chain(STEPS[step] ? [STEPS[step]] : [], () => pw.plsda({ components: id + 1 })), full, foldIds));
          screens.counts++;
          if (digest(hand.value ?? null) !== digest(labels)) screens.wrong.push(`${step}, ${id + 1} components: ${hand.ok ? "other labels than the manual refit" : hand.refusal.message.slice(0, 120)}`);
        }
      }
    }
    if (route.startsWith("plsdaPathSearch")) {
      await seesReferences(`${step}, ${route}`, c, (d) => run(step, d));
      if (c.ok && route !== "plsdaPathSearch") await pathByHand(`${step}, ${route}`, step, c.value, route.includes("second") ? Array.from(kfold.foldIds) : foldIds);
    }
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
    if (CLASSIFIERS.includes(model)) for (const [route, c] of Object.entries({ fit, cv })) await seesReferences(`${spelled(s)} before ${model}, ${route}`, c, (d) => ROUTES[route](make, d));
    if (cv.ok && /vipselector|srselector/i.test(s.op)) leaking.push(`${spelled(s)} before ${model}, cv`);
  }
  const searching = async (d) => classRows(await pw.plsdaPathSearch([[], [s]], [1, 2], d, { splits: kfold, refit: false }));
  const search = put("spellings", spelled(s), "plsdaPathSearch", await cell(() => searching(full)));
  await seesReferences(`${spelled(s)}, plsdaPathSearch`, search, searching);
  if (scoredLast(search) && !plsdaFits) unfit.push(`${spelled(s)} before plsda, plsdaPathSearch`);
}
for (const [name, run] of Object.entries(SAYING)) {
  for (const [folds, options] of Object.entries({ ...FOLDS, "overlapping splits": { splits: overlapping } })) put("what is said about groups", name, folds, await cell(async () => saidOf(await run(options))));
}
for (const [kind, f] of Object.entries(FAILING)) {
  for (const [part, of] of Object.entries(f.folds)) for (const [name, run] of Object.entries(FAILS)) put("a fold that fails", name, `${kind}: ${part}`, await cell(() => withDetails(() => run(f, part, of))));
}
for (const [name, run] of Object.entries(DOUBLE)) put("two reasons", name, "answer", await cell(run));
const otherwise = [];
const together = [];
/** The routes that take a model which learns several: how the folds of a cross-validation go, and its predictions in what the route gives. */
const LEARN_SEVERAL = { fit: [null, ([predicted]) => predicted], cv: [foldIds, ({ predicted }) => predicted], splits: [Array.from(kfold.foldIds), ([predicted]) => predicted], grid: [foldIds, ([, predicted]) => predicted], nested: [foldIds, ([, , predicted]) => predicted] };
/** What a model around others predicts, of [its values, its weights], by a fit() of each of them. */
const COMBINED = {
  conformal: async (make) => {
    const { trainingIndices } = await pw.splitConformal(make(), { coverage: 0.8 }).fit(several);
    return Array.from((await (await make().fit(several.take(trainingIndices))).predict(several)).values);
  },
  ensemble: async (make, weights = [0.5, 0.5]) => {
    const [a, b] = await Promise.all([make(), partner(false)].map(async (member) => (await (await member.fit(several)).predict(several)).values));
    return Array.from(a, (v, k) => v * weights[0] + b[k] * weights[1]);
  },
};
/** One cell on the dataset of two responses. What runs there and learns none gives what it gives with one; what learns them predicts both, a cross-validation as the refit of every fold by hand. */
const withSeveral = async (section, row, column, route, make) => {
  const c = put(section, row, column, await cell(() => ROUTES[route](make, several)));
  if (!c.ok) return;
  const learns = contract.planOf(make(), "fit", { responses: several.responseNames }).several;
  if (learns && route === "perm") {
    together.push(`${row}, ${column}`);
    const { rmse } = await pw.crossValidate(make(), several, { foldIds });
    if (!Object.is(c.value[0], rmse) || c.value[1].length !== 2 || !c.value[1].every(Number.isFinite)) otherwise.push(`${row}, ${column}: the statistic ${c.value[0]} is not the RMSECV, ${rmse}`);
  } else if (learns && route in LEARN_SEVERAL) {
    together.push(`${row}, ${column}`);
    const [folds, predictedOf] = LEARN_SEVERAL[route];
    const predicted = predictedOf(c.value);
    if (predicted.length !== 2 * n || !predicted.every(Number.isFinite)) otherwise.push(`${row}, ${column}: ${predicted.length} predictions of ${n} rows`);
    const verdict = folds ? agreement({ ok: true, value: { predicted } }, await cell(() => byHand(make, several, folds))) : "bits";
    if (verdict !== "bits") otherwise.push(`${row}, ${column}: ${verdict}`);
  } else if (learns && (route === "conformal" || route.startsWith("ensemble"))) {
    together.push(`${row}, ${column}`);
    const [predicted, weights] = route === "conformal" ? [c.value[0]] : route === "ensemble" ? [c.value] : [c.value[0], c.value[2]];
    const wanted = await COMBINED[route === "conformal" ? route : "ensemble"](make, weights);
    if (predicted.length !== 2 * n || !wanted.every((v, k) => Object.is(v, predicted[k]))) otherwise.push(`${row}, ${column}: the predictions are not those of the models it holds`);
  } else if (c.token !== (await cell(() => ROUTES[route](make, full))).token) otherwise.push(`${row}, ${column}`);
};
for (const model of Object.keys(MODELS)) for (const route of Object.keys(ROUTES)) if (route !== "build") await withSeveral("several responses", model, route, route, () => template(NONE, model));
for (const step of Object.keys(STEPS)) for (const model of ["pls", "plsda"]) if (step !== NONE) await withSeveral("a step, several responses", step, `${model} fit`, "fit", () => template(step, model));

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

/**
 * Every step alone in a branch of featureUnion(): crossValidate is the manual
 * refit, and the numbers are those of the step without the union, whose one
 * branch passes them on.
 */
const nested = { bits: 0, refused: 0, same: 0, blind: 0 };
const wrongNested = [];
for (const s of Object.keys(STEPS)) {
  if ([NONE, "Augment"].includes(s)) continue;
  const inBranch = () => pw.featureUnion([["b", STEPS[s]()]]);
  for (const model of ["pls", "plsda"]) {
    const make = () => chain([inBranch], MODELS[model]);
    const alone = () => chain([STEPS[s]], MODELS[model]);
    const cross = (make, d = full) => cell(async () => ({ predicted: outputs(await pw.crossValidate(make(), d, { foldIds: rowFolds })) }));
    const cv = put("in a branch", s, model, await cross(make));
    const verdict = agreement(cv, await cell(() => byHand(make, full, rowFolds)));
    if (verdict in nested) nested[verdict]++;
    else if (!(HOLDS_FITTED_MODEL.includes(s) && !cv.ok)) wrongNested.push(`${s} before ${model}: ${verdict}`);
    if (HOLDS_FITTED_MODEL.includes(s) && cv.ok) leaking.push(`${s} in a branch before ${model}, cv`);
    const plain = await cross(alone);
    if (cv.ok !== plain.ok) wrongNested.push(`${s} before ${model}: ${cv.ok ? "runs" : "is refused"} in a branch only: ${(cv.refusal ?? plain.refusal).message.slice(0, 160)}`);
    else if (!cv.ok) {
      if (cv.refusal.code !== plain.refusal.code || cv.refusal.id !== plain.refusal.id) wrongNested.push(`${s} before ${model}: refused in a branch with ${cv.refusal.code} ${cv.refusal.id}, alone with ${plain.refusal.code} ${plain.refusal.id}`);
      else if (!/Branch "b(__\w+)?": /.test(cv.refusal.message)) wrongNested.push(`${s} before ${model}: the refusal does not name the branch: ${cv.refusal.message.slice(0, 160)}`);
    } else if (digest(cv.value) !== digest(plain.value)) wrongNested.push(`${s} before ${model}: other predictions in a branch than alone`);
    else nested.same++;
    if (model === "plsda") await seesReferences(`${s} in a branch before plsda, cv`, cv, async (d) => (await cross(make, d)).value);
  }
}

/**
 * The routes with a loop of their own in the engine, against the same refits
 * by hand through the pipelines: `run(steps)` gives the route's numbers and
 * `hand(steps, numbers)` those by hand, both as one list. Rows of every group
 * are held out, so that OPLEC and GroupCenter(within) can run.
 */
const relative = (a, b) => (Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b)) ? 0 : Math.abs(a - b) / Math.max(Math.abs(b), 1e-300));
const rmse = (predicted) => Math.sqrt(predicted.reduce((sum, v, i) => sum + (v - full.y[i]) ** 2, 0) / n);
const [arriving, monitored] = [true, false].map((late) => full.ids.flatMap((_, i) => (i % 4 === 3 === late ? [i] : [])));
const deletionRows = full.ids.flatMap((_, i) => (i % 5 === 4 ? [] : [i]));
const REFITS = {
  /** Every window with every count is a pipeline of the steps, the window and pls(). */
  intervalPLSSearch: {
    limit: 1e-12,
    run: async (steps) => {
      const r = await pw.intervalPLSSearch(full, { width: 20, components: [1, 2], steps, foldIds: rowFolds, errorAction: "error", refit: false });
      return { numbers: [...r.scores.flatMap((v) => Array.from(v)), ...outputs(r.bestCV)], windows: r.intervals.map((w) => w.columns), best: [r.bestInterval, r.bestComponents] };
    },
    hand: async (steps, { windows, best }) => {
      const predicted = await Promise.all(windows.map((features) => Promise.all([1, 2].map((components) => byHand(() => pw.pipeline(...steps, pw.selectFeatures({ features }), pw.pls({ components })), full, rowFolds)))));
      return [...predicted.flat().map(rmse), ...predicted[best[0]][best[1] - 1]];
    },
  },
  /** Every split is the pipeline fitted on its training rows (those of a plain PLS with the same seed); one that cannot be fitted leaves NaN. */
  mccvOutlierMap: {
    limit: 1e-12,
    run: async (steps) => ({ numbers: (await pw.mccvOutlierMap(pw.pipeline(...steps, pw.pls({ components: 2 })), full, { numResamples: 20 })).errors.flatMap((row) => Array.from(row)) }),
    hand: async (steps) => {
      const splits = (await pw.mccvOutlierMap(2, full, { numResamples: 20 })).errors;
      const out = splits.map(() => new Array(20).fill(NaN));
      for (let b = 0; b < 20; b++) {
        const [train, test] = [true, false].map((trains) => splits.flatMap((row, i) => (Number.isNaN(row[b]) === trains ? [i] : [])));
        const fitted = await pw.pipeline(...steps, pw.pls({ components: 2 })).fit(full.take(train)).catch(() => null);
        const predicted = fitted && (await fitted.predict(full.take(test)).then(outputs, () => null));
        fitted?.dispose();
        if (predicted) test.forEach((i, j) => (out[i][b] = predicted[j] - full.y[i]));
      }
      return out.flat();
    },
  },
  /** Every deleted row is the pipeline fitted on the others: the squared change of all predictions over the design rank times the error variance. NaN where it cannot be fitted. */
  influenceRefit: {
    limit: 1e-9,
    run: async (steps) => {
      const make = () => pw.pipeline(...steps, pw.pls({ components: 2 }));
      const [fitted, some] = [await make().fit(full), await make().fit(full.take(deletionRows))];
      const r = await fitted.regressionInfluence(full, { method: "refit" });
      const trainingRows = deletionRows.map((i) => full.ids[i]);
      // A filter along the samples mixes the other rows into them: these rows alone.
      const acrossRows = steps.some((step) => step.dimension === 1);
      const { rows } = await some.sampleDiagnostics(acrossRows ? full.take(deletionRows) : full, { method: "refit", trainingRows });
      return { numbers: [...r.paths.flatMap((path) => path.rows), ...rows.filter((row) => row.training)].map((row) => row.cooksDistance) };
    },
    hand: async (steps) => {
      const deleted = async (d, counts) => {
        const out = [];
        for (const components of counts) {
          const predicted = async (rows) => {
            const fitted = await pw.pipeline(...steps, pw.pls({ components })).fit(d.take(rows));
            const values = outputs(await fitted.predict(d));
            fitted.dispose();
            return values;
          };
          const rows = d.ids.map((_, i) => i);
          const all = await predicted(rows);
          const scale = ((components + 1) * all.reduce((t, v, i) => t + (v - d.y[i]) ** 2, 0)) / (d.rows - components - 1);
          for (const i of rows) out.push(await predicted(rows.filter((k) => k !== i)).then((p) => p.reduce((t, v, k) => t + (all[k] - v) ** 2, 0) / scale, () => NaN));
        }
        return out;
      };
      return [...(await deleted(full, [1, 2])), ...(await deleted(full.take(deletionRows), [2]))];
    },
  },
  /** The steps fitted alone, and a monitor without steps on what they give: of all rows but one for the held-out distances, of all of them for the comparison and the stream of others. */
  batchMonitor: {
    limit: 1e-12,
    run: async (steps) => {
      const m = await pw.batchMonitor({ preprocessing: steps, numComponents: 2 }).fit(full.take(monitored));
      const r = await m.compare(full.take(arriving));
      const stream = m.stream();
      const streamed = arriving.map((i) => stream.push(full.X.subarray(i * full.cols, (i + 1) * full.cols), full.ids[i], full.groups[i]));
      const { psi, standardizedMeanShift } = stream.summary();
      const alone = [...streamed.map((v) => v.q), ...streamed.map((v) => v.t2), ...psi, ...standardizedMeanShift];
      const numbers = [...m.limitQ, ...m.limitT2, ...m.calibrationQ, ...r.q, ...r.t2, ...r.psi, ...r.standardizedMeanShift];
      // A filter along the samples sees one spectrum at a time in the stream.
      const acrossRows = steps.some((step) => step.dimension === 1);
      return { numbers: acrossRows || JSON.stringify(alone) === JSON.stringify([...r.q, ...r.t2, ...r.psi, ...r.standardizedMeanShift]) ? numbers : [] };
    },
    hand: async (steps) => {
      const after = async (rows, others) => {
        const fitted = steps.length ? await pw.fitSteps(steps, full.take(rows)) : null;
        const [known, asked] = await Promise.all([rows, others].map(async (r) => ({ rows: r.length, X: (fitted ? await fitted.transform(full.take(r)) : full.take(r)).X })));
        fitted?.dispose();
        const m = await pw.batchMonitor({ numComponents: 2, limitMethod: "resubstitution" }).fit(known);
        return { m, r: await m.compare(asked) };
      };
      const out = [];
      for (const i of monitored) out.push((await after(monitored.filter((k) => k !== i), [i])).r);
      const { m, r } = await after(monitored, arriving);
      return [...out.map((v) => v.q[0]), ...out.map((v) => v.t2[0]), ...m.calibrationQ, ...r.q, ...r.t2, ...r.psi, ...r.standardizedMeanShift];
    },
  },
};
const refits = {};
for (const [route, { limit, run, hand }] of Object.entries(REFITS)) {
  const seen = (refits[route] = { runs: 0, refused: [], worst: 0, wrong: [] });
  for (const s of Object.keys(STEPS)) {
    if (s === "Augment") continue;
    const got = await cell(() => run(list(s)));
    if (!got.ok) {
      seen.refused.push(s);
      continue;
    }
    seen.runs++;
    if (!got.value.numbers.some(Number.isFinite)) seen.wrong.push(`${s}: no number at all`);
    const want = await cell(() => hand(list(s), got.value));
    const off = want.ok && got.value.numbers.length === want.value.length ? Math.max(...want.value.map((v, i) => relative(got.value.numbers[i], v))) : Infinity;
    seen.worst = Math.max(seen.worst, off);
    if (!(off <= limit)) seen.wrong.push(`${s}: ${want.ok ? off : want.refusal.message.slice(0, 160)}`);
  }
}

/** The routes the golden file does not hold: { route: { step: cell } }. */
const unrecorded = {};
const wrongViews = [];
for (const [route, run] of Object.entries(UNRECORDED)) {
  unrecorded[route] = {};
  for (const s of Object.keys(STEPS)) {
    const c = (unrecorded[route][s] = await cell(() => run(s)));
    if (!c.ok) continue;
    if (HOLDS_FITTED_MODEL.includes(s) && route !== "normalizationReport") leaking.push(`${s}, ${route}`);
    if (route !== "sportView") continue;
    const before = await cell(async () => viewed(await chain(STEPS[s] ? [STEPS[s]] : [], () => pw.sport({ views: [[]], components: [1] })).fit(full)));
    if (before.token !== c.token) wrongViews.push(`${s}: ${before.ok ? "other predictions" : before.refusal.message.slice(0, 120)}`);
  }
}

const tokens = Object.values(record).flatMap((rows) => Object.values(rows)).flatMap((row) => Object.values(row));
const refused = tokens.filter((t) => t.startsWith("!")).length;
console.log(`  ${tokens.length} cells: ${tokens.length - refused} run, ${refused} are refused with ${Object.keys(refusals).length} different messages (${seconds()})\n`);

check(`crossValidate is the manual refit of every fold: bit for bit in ${agree.bits} cells, to 1e-12 in ${agree.near} (pls({ algorithm })), both refuse in ${agree.refused}`, !wrong.length, `${wrong.length}: ${wrong.slice(0, 20).join("\n         ")}`);
check(`${REPRESENTATIVES.length ** 2} pairs of steps before pls(): bit for bit in ${pairs.bits}, both refuse in ${pairs.refused}`, !wrongPairs.length, `${wrongPairs.length}: ${wrongPairs.slice(0, 20).join("\n         ")}`);
check(`every step in a branch of featureUnion() before pls() and plsda(): bit for bit the manual refit in ${nested.bits} cells and the step alone in ${nested.same}, both refuse in ${nested.refused}, naming the branch`, !wrongNested.length, `${wrongNested.length}: ${wrongNested.slice(0, 20).join("\n         ")}`);
for (const [route, { limit }] of Object.entries(REFITS)) {
  const { runs, refused: not, worst, wrong: off } = refits[route];
  check(`${route} gives the numbers of the refit by hand with ${runs} steps, to ${worst.toExponential(1)} (limit ${limit}); refused: ${not.join(", ")}`, runs > 0 && !off.length, `${off.length}: ${off.slice(0, 20).join("\n         ")}`);
}
check(`on a dataset with several responses, what learns none of them gives what it gives with one, and the ${together.length} cells that learn them predict all, a cross-validation as the refit of every fold by hand, a permutation test with the RMSECV of those folds, bit for bit`, together.length > 0 && !otherwise.length, `${otherwise.length}: ${otherwise.slice(0, 20).join("\n         ")}`);
check(`screenPLSDA's out-of-fold labels are those of the pipeline refitted by hand on every fold (${screens.counts} counts)`, screens.counts > 0 && !screens.wrong.length, `${screens.wrong.length}: ${screens.wrong.slice(0, 20).join("\n         ")}`);
check(`plsdaPathSearch scores every count as the pipeline refitted by hand on every fold (${paths.counts} counts)`, !paths.wrong.length, `${paths.wrong.length}: ${paths.wrong.slice(0, 20).join("\n         ")}`);
check(`a step in a view of sport() is that step before sport() (${Object.values(unrecorded.sportView).filter((c) => c.ok).length} steps)`, !wrongViews.length, `${wrongViews.length}: ${wrongViews.slice(0, 20).join("\n         ")}`);
check(`no classifier sees the numeric references: shuffled, they change none of its ${blind} results`, blind > 0 && !seeing.length, `${seeing.length}: ${seeing.slice(0, 20).join("\n         ")}`);
check("no route scores a pipeline that fit() refuses", !unfit.length, `${unfit.length}: ${unfit.slice(0, 20).join("\n         ")}`);
check("no route that refits runs VIPSelector or SRSelector, which hold a fitted model", !leaking.length, `${leaking.length}: ${leaking.slice(0, 20).join("\n         ")}`);

const wrongOnes = (wrong) => `${wrong.length}: ${wrong.slice(0, 30).join("\n         ")}`;

{
  // The guard behind the table: with every refusal of a step switched off, a
  // step that learns from numbers still fails before a classifier, where the
  // references would reach it (fitPreprocessing in patworks.js).
  const tables = Object.values(contract.ROUTES);
  const refusals = tables.map((r) => r.refuse);
  const learners = Object.keys(STEPS).filter((name) => STEPS[name] && contract.declared(STEPS[name]()).response === "numeric");
  const answers = {};
  tables.forEach((r) => (r.refuse = r.refuse && []));
  try {
    for (const name of learners) {
      const missing = [];
      // SNIPBaseline too, so that plsda() is refitted here and not in the engine's own loop, which does not know these steps.
      for (const model of CLASSIFIERS) for (const route of ["fit", "cv"]) missing.push([`${name} before ${model}, ${route}`, await cell(() => ROUTES[route](() => chain([STEPS[name], STEPS.SNIPBaseline], MODELS[model]), full))]);
      missing.push([`${name}, plsdaPathSearch`, await cell(() => pw.plsdaPathSearch([[STEPS[name](), pw.snipBaseline()]], [1, 2], full, { foldIds, errorAction: "error" }))]);
      for (const [where, c] of missing) answers[where] = c.ok ? "runs" : c.refusal.code === "INVALID_STEP" && c.refusal.id === "patworks:preprocessing:MissingResponse" ? null : `${c.refusal.code}: ${c.refusal.message.slice(0, 120)}`;
    }
  } finally {
    tables.forEach((r, k) => (r.refuse = refusals[k]));
  }
  const through = Object.entries(answers).filter(([, answer]) => answer !== null);
  check(`with the table's refusals off, the ${learners.length} steps that learn from numbers still fail before a classifier with MissingResponse (${Object.keys(answers).length} cases)`, learners.length > 0 && !through.length, `${through.length}: ${through.slice(0, 20).map(([where, answer]) => `${where}: ${answer}`).join("\n         ")}`);
}
{
  // Every object of the engine that a refit makes is freed by it: the memory
  // of the engine is not the browser's to collect in time. Counted per class,
  // as wasm-bindgen makes (__wrap) and frees them.
  const classes = {};
  const undo = [];
  for (const file of ["patworks_wasm.js", "patworks_extra.js", "patworks_more.js"]) {
    for (const [name, c] of Object.entries(await import(`../web/pkg/${file}`))) {
      if (typeof c !== "function" || !c.prototype?.free || !c.__wrap) continue;
      const count = (classes[name] ??= { made: 0, freed: 0 });
      const { __wrap: wrap } = c;
      const { free } = c.prototype;
      c.__wrap = (ptr) => (count.made++, wrap(ptr));
      c.prototype.free = function () {
        count.freed++;
        return free.call(this);
      };
      undo.push(() => ((c.__wrap = wrap), (c.prototype.free = free)));
    }
  }
  const wrong = [];
  /** One run: every object it makes is freed; at least `least` of one class besides the steps' own. */
  const balanced = async (where, run, least = 0) => {
    const before = structuredClone(classes);
    await cell(run);
    const made = Object.entries(classes).map(([name, { made, freed }]) => [name, made - before[name].made, freed - before[name].freed]);
    for (const [name, m, f] of made) if (m !== f) wrong.push(`${where}: ${m} ${name} made, ${f} freed`);
    if (!made.some(([name, m]) => !/Preprocessor/.test(name) && m >= least)) wrong.push(`${where}: no class of the engine is made ${least} times, so its models are not counted`);
  };
  try {
    for (const model of Object.keys(MODELS)) {
      const make = () => template("SNIPBaseline", model);
      // Splits that are no partition: every model is refitted here, none in the engine's own loop.
      if (CLASSIFIERS.includes(model)) await balanced(`crossValidate of ${model}, 3 folds`, () => ROUTES.cv(make, full), 3);
      await balanced(`crossValidate of ${model}, 6 splits`, () => pw.crossValidate(make(), full, { splits: overlapping }), 6);
    }
    await balanced("plsdaPathSearch", () => FIXED["plsdaPathSearch(second candidate)"]("SNIPBaseline"), 3);
    await balanced("permutationTest", () => ROUTES.perm(() => template("SNIPBaseline", "kernelPls"), full), 3);
    await balanced("gridSearch", () => ROUTES.grid(() => template("OSC", "pls"), full), 3);
    await balanced("gridSearch of a classifier", () => ROUTES.grid(() => template("SNV", "knn"), full), 3);
    await balanced("permutationTest of a classifier", () => ROUTES.perm(() => template("SNIPBaseline", "plsda"), full), 3);
    // The models that impute keep a second object beside the plain model, and rows with gaps may need one for the call.
    for (const model of ["pls(em)", "plsda(em)"]) await balanced(`crossValidate of ${model} on gaps, 3 folds`, () => ROUTES.cv(() => template(NONE, model), gaps), 3);
    await balanced("gridSearch of pls(em) on gaps", () => ROUTES.grid(() => template(NONE, "pls(em)"), gaps), 3);
    await balanced("plsdaPathSearch behind an imputer", () => FIXED["plsdaPathSearch(second candidate)"]("FittedImputer", gaps), 3);
    for (const model of ["pls", "plsda"]) {
      await balanced(`missingX "pmp" of ${model}`, async () => {
        const fitted = await template(NONE, model).fit(full);
        await fitted.predict(gaps, { missingX: "pmp" });
        fitted.dispose();
      });
    }
    await balanced("ensemble(cvWeighting)", () => FAILS["ensemble(cvWeighting)"](FAILING.fit));
    // A fold that fails after its model or its steps were fitted.
    for (const [kind, f] of Object.entries(FAILING)) {
      const of = f.folds["several rows"];
      for (const [name, run] of Object.entries(FAILS)) await balanced(`${name}, a fold that fails (${kind})`, () => run(f, "several rows", of));
    }
  } finally {
    undo.forEach((restore) => restore());
  }
  const counted = Object.entries(classes).filter(([, { made }]) => made);
  check(`every object of the engine that a refit makes is freed: ${counted.map(([name, { freed }]) => `${name} ${freed}`).join(", ")}`, counted.length > 0 && !wrong.length, wrongOnes(wrong));
}

// ------------------------------------------------------------ 3. as declared (web/contract.js)

const facts = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/step_facts.json", "utf8"));
const say = (token, table) => (token === undefined ? "no such cell" : token.startsWith("!") ? `refused, ${table[token.slice(1)]?.code}: ${table[token.slice(1)]?.message.slice(0, 150)}` : `ran, ${token}`);
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

console.log("\nThe declaration (web/contract.js)\n");
{
  // The steps and models of the later families are not the engine's to list; those not tried here are by the check of their family.
  const familyChecks = readdirSync(root + "tools").filter((name) => /^check_\w+\.mjs$/.test(name)).map((name) => readFileSync(`${root}tools/${name}`, "utf8")).filter((text) => text.includes("family_checks.mjs"));
  const triedByFamily = (name) => familyChecks.some((text) => text.includes(`"${name}"`));
  const isLater = (name) => contract.STEPS[name].item === "later";
  const steps = Object.keys(contract.STEPS).filter((name) => !isLater(name));
  const missing = facts.names.filter((name) => !steps.includes(name)).concat(steps.filter((name) => !facts.names.includes(name)));
  check(`every step of the engine has an entry in STEPS, and no other (${steps.length})`, !missing.length, missing.join(", "));
  const tried = Object.values(STEPS).filter(Boolean).map((make) => contract.canonicalStep(make()).op);
  check("every step is tried here", steps.every((name) => tried.includes(name)), steps.filter((name) => !tried.includes(name)).join(", "));
  const models = Object.values(MODELS).filter(Boolean).map((make) => make().op);
  const [own, later] = [[], []];
  for (const [name, m] of Object.entries(contract.MODELS)) (m.module === "more" ? later : own).push(name);
  check("every model has an entry in MODELS, and every entry is tried here", same(new Set([...models.filter((name) => !later.includes(name)), "PredictionEnsemble"]), own));
  const apart = [...later.filter((name) => !models.includes(name)), ...Object.keys(contract.STEPS).filter(isLater)].filter((name) => !triedByFamily(name));
  check(`every model and step of the later families is tried by the check of its family (${later.length} models, ${Object.keys(contract.STEPS).filter(isLater).length} steps)`, !apart.length, `without: ${apart.join(", ")}`);
  // The messages name the models of before the later families, and for those point to the Library.
  const [pipelineModels, regressionModels] = [contract.PIPELINE_MODELS, contract.REGRESSION_MODELS].map((text) => text.replace(/ or another (regression )?model of the Library$/, "").split(", "));
  check("the models named in messages are those", pipelineModels.length === own.length - 1 && regressionModels.length === own.filter((name) => contract.MODELS[name].kind === "regression").length);
  // An exported function that fits steps or templates names its route, or one of these reasons not to.
  const notRoutes = NOT_ROUTES.flatMap(([, names]) => names);
  const fitting = Object.entries(pw).filter(([, f]) => typeof f === "function" && /\bresolvePlan\(|\btemplate\.fit\(|\b(fitPreprocessing|fitChain|engineSteps|crossValidate|gridSearch|asTemplate|checkPreprocessingSteps)\(/.test(String(f))).map(([name]) => name);
  const unknown = fitting.filter((name) => !Object.hasOwn(contract.ROUTES, name) && !notRoutes.includes(name));
  check(`every exported function that fits steps or pipelines is in ROUTES or has a reason not to be (${fitting.length})`, !unknown.length, unknown.join(", "));
  const gone = notRoutes.filter((name) => !fitting.includes(name));
  check("no reason is given for a function that does not", !gone.length, gone.join(", "));
}
{
  const wrong = [];
  for (const { step: { step: op, ...options }, name, item, rowwise, response, missing, holdsFittedModel } of facts.facts) {
    const d = contract.declared({ op, ...options });
    const says = { name: d.op, item: d.item, rowwise: d.learns === "none" && !d.mixesRows, response: d.response === "numeric", missing: d.missing === "accepts", holdsFittedModel: d.holdsFittedModel };
    for (const [key, value] of Object.entries({ name, item, rowwise, response, missing, holdsFittedModel })) if (value !== null && says[key] !== value) wrong.push(`${JSON.stringify({ op, ...options })}: ${key} is ${value} in the engine, ${says[key]} in STEPS`);
  }
  check(`STEPS says of every step, option and spelling what the engine says (${facts.facts.length} facts)`, !wrong.length, wrongOnes(wrong));
}
{
  // The flags by behaviour: the output of fixed rows through the step as fitted.
  const X0 = Array.from(full.X.subarray(0, p));
  const more = {
    "MSC(reference)": () => pw.msc({ reference: X0 }), "EMSC(reference)": () => pw.emsc({ reference: X0 }), "PQN(reference)": () => pw.pqn({ reference: X0 }), "FeatureModeScaler(std)": () => pw.featureModeScale({ scaling: "sample-std" }),
    "PSplineSmoother(gcv,calibration)": () => pw.psplineSmoother({ numKnots: 12, lambda: "gcv", lambdaScope: "calibration" }), "ModifiedSincFilter(samples)": () => pw.modifiedSincFilter({ window: 11, dimension: 1 }), "GLSW(paired)": () => pw.glsw({ mode: "paired", xExternal: external, xReference: external.map((r, i) => r.map((v, j) => v + 0.01 * ((i + j) % 3))) }),
    "MCUVESelector(groups)": () => pw.mcuveSelector({ numResamples: 20, numComponents: 2, groupField: "GroupLabels" }),
  };
  // Rust calls these learned though their output does not move: cautious, never wrong.
  const CAUTIOUS = ["MSC(reference)", "EMSC(reference)"];
  // Two sets of rows that hold rows of every group, on which OPLEC can be fitted.
  const [some, others] = [1, 2].map((fold) => data.y.map((_, i) => i).filter((i) => rowFolds[i] !== fold));
  const changed = (d, more) => new pw.Dataset({ ...d, ...more });
  const [A, B] = [full.take(some), full.take(others)];
  // OPLEC cannot be fitted on responses far from the spectra's.
  const otherY = (name) => changed(A, { y: Float64Array.from(A.y, (v, i) => v + (name === "OPLEC" ? 0.001 : 0.3) * ((i % 5) - 2)) });
  const otherGroups = changed(A, { groups: A.groups.map((_, i) => A.groups[(5 * i) % A.rows]) });
  const another = (name) => (name === "OPLEC" ? otherY(name) : changed(A, { y: Float64Array.from(A.y, (_, i) => A.X[i * p + 30] + 0.05 * ((i % 3) - 1)) }));
  const noisy = changed(A, { X: A.X.map((v, k) => (k % p < 20 ? 0.2 : 2) * v + 0.02 * Math.sin(7 * Math.floor(k / p) + 3 * (k % p))) });
  const wrong = [];
  let count = 0;
  for (const [name, make] of Object.entries({ ...STEPS, ...more })) {
    if (name === NONE || name === "Augment") continue;
    count++;
    const step = make();
    const d = contract.declared(step);
    const say = (what, declared, seen) => declared !== seen && wrong.push(`${name}: ${what} is declared ${declared}, seen ${seen}`);
    if (d.response === "labels") {
      const keptOf = async (on) => {
        const fitted = await pw.pipeline({ ...step, topK: 5, supportModel: { ...step.supportModel, scale: true } }, pw.plsda({ components: 1 })).fit(on);
        const columns = fitted.keptColumns.slice();
        fitted.dispose();
        return digest(columns);
      };
      const kept = await keptOf(A);
      const otherClasses = changed(A, { classes: A.classes.map((_, i) => (i % 3 ? "a" : "b")) });
      say("learns from the classes", d.learns === "y", (await keptOf(otherClasses)) !== kept);
      say("learns from the numeric response", false, (await keptOf(otherY(name))) !== kept || (await keptOf(another(name))) !== kept);
      say("reads the rows' groups at fit", d.rows.length > 0, (await keptOf(otherGroups)) !== kept);
      say("chooses columns", d.output === "chosen", (await keptOf(B)) !== kept);
      say("accepts spectra with NaN", d.missing === "accepts", (await cell(() => keptOf(gaps))).ok);
      continue;
    }
    if (d.output === "features") {
      if (d.missing === "em") continue; // no route takes it yet
      const output = async (on, rows = full) => {
        const fitted = await pw.pipeline(make(), pw.pls({ components: 1 })).fit(on);
        const X = Array.from(fitted.preprocessor.transform(rows.X, rows.rows));
        fitted.dispose();
        return X;
      };
      const a = await output(A);
      const moved = async (...sets) => (await Promise.all(sets.map((on) => output(on)))).some((b) => digest(b) !== digest(a));
      if (!d.holdsFittedModel) say("learns from its rows", d.learns !== "none", await moved(B, noisy));
      say("learns from the response", d.learns === "y", await moved(otherY(name), another(name)));
      say("mixes the rows it is given", d.mixesRows, digest(a.slice((14 * a.length) / n, (15 * a.length) / n)) !== digest(await output(A, full.take([14]))));
      const fitted = await pw.pipeline(make(), pw.pls({ components: 1 })).fit(A);
      say("the output's columns are new", true, fitted.keptColumns === null);
      say("a name for every output, as many as the model has coefficients", true, fitted.features.length === fitted.coef.length && fitted.features.length === a.length / n);
      say("the outputs stand at wavelengths", d.axis === "kept", fitted.features.every((v) => Number.isFinite(v.axis)));
      fitted.dispose();
      continue;
    }
    const fit = (on) => pw.pipeline(make(), pw.pls({ components: 1 })).fit(on);
    /** The step's output for `rows`, its group codes as the fitted pipeline codes them. */
    const through = (fitted, rows) => {
      const h = fitted.preprocessor;
      const names = h.prepGroupNames;
      return Array.from(names ? h.transformGrouped(rows.X, rows.rows, Uint32Array.from(rows.groups, (g) => names.indexOf(g))) : h.transform(rows.X, rows.rows));
    };
    const onA = await fit(A);
    const kept = Array.from(onA.keptColumns);
    const shown = d.missing === "accepts" ? gaps : full;
    const a = through(onA, shown);
    /** Whether the step fitted on one of these datasets gives the rows another output than fitted on A. */
    const moves = async (...sets) => {
      let moved = false;
      for (const on of sets) {
        const fitted = await fit(on);
        moved ||= digest(through(fitted, shown)) !== digest(a) || digest(Array.from(fitted.keptColumns)) !== digest(kept);
        fitted.dispose();
      }
      return moved;
    };
    const learns = await moves(B, ...(name === "OPLEC" ? [] : [noisy]));
    if (!CAUTIOUS.includes(name)) say("learns from its rows", d.learns !== "none", learns);
    say("learns from the response", d.learns === "y", await moves(otherY(name), another(name)));
    say("the response is needed", d.response === "numeric", d.learns === "y");
    say("mixes the rows it is given", d.mixesRows, d.missing !== "accepts" && digest(a.slice((14 * a.length) / n, (15 * a.length) / n)) !== digest(through(onA, full.take([14]))));
    say("keeps every column", d.output === "same", kept.length === p);
    if (d.output === "subset") {
      const onB = await fit(B);
      say("keeps the same columns whatever it is fitted on", true, digest(kept) === digest(Array.from(onB.keptColumns)));
      onB.dispose();
    }
    // Groups: other labels of the same rows give another step; at predict, the label of a row counts. (A selector may choose alike by luck.)
    if (!(d.item === "selector" && d.rows.length)) {
      const onG = await fit(otherGroups);
      say("reads the rows' groups at fit", d.rows.length > 0, digest(through(onG, shown)) !== digest(a));
      onG.dispose();
    }
    say("reads the rows' groups at predict", d.rows.some((f) => f.at === "fit+predict"), digest(a) !== digest(through(onA, changed(shown, { groups: Array(shown.rows).fill("g5") }))));
    const takesGaps = await cell(() => fit(gaps));
    say("accepts spectra with NaN", d.missing === "accepts", takesGaps.ok);
    takesGaps.value?.dispose();
    onA.dispose();
  }
  check(`each flag of STEPS holds in what the fitted step does (${count} steps and options)`, !wrong.length, wrongOnes(wrong));
}
{
  // Every cell against the first refusal the table gives for it.
  const NO_CANDIDATE = { code: "NO_SUCCESSFUL_CANDIDATES", id: "patworks:modelSelection:NoSuccessfulCandidates" };
  const model = (name) => MODELS[name]();
  const raw = (steps, name) => (name === "ensemble" ? { members: [{ steps: [...steps, model("pls")] }, { steps: partner(steps[0]?.op).steps }] } : { steps: [...steps, model(name)] });
  const about = { got: "<got>", k: 0, what: "Member 1 of predictionEnsemble()" };
  const plan = (t, route) => contract.planOf(t, route, about).refusal;
  const built = (t) => (t.members ? (t.members.map(built).find(Boolean) ?? thrown(plan({ members: t.members }, "crossValidate(splits)") && plan(t.members[0], "predictionEnsemble"))) : plan(t, "build"));
  const thrown = (r) => (r?.by === "contract" ? r : null);
  /** The route of a column of this file. */
  const NAMES = { fit: "fit", cv: "crossValidate", splits: "crossValidate(splits)", grid: "gridSearch", perm: "permutationTest", conformal: "splitConformal", ensemble: "predictionEnsemble", "ensemble(cvWeighting)": "predictionEnsemble" };
  const refusalAt = (t, column) => {
    const early = built(t);
    if (column === "build") return early;
    if (column === "nested") return refusalAt(t, "grid") ? NO_CANDIDATE : null;
    return early ?? plan(t, NAMES[column]);
  };
  const viaPls = (steps, route) => built(raw(steps, "pls")) ?? plan(raw(steps, "pls"), route);
  /** The routes with one model of their own: the refusal of a list of steps. */
  const FIXED_REFUSAL = {
    imputedCV: (steps) => viaPls([pw.fittedImputerStep(), ...steps], "crossValidate"),
    bootstrapPLS: (steps) => viaPls(steps, "bootstrapPLS"),
    plsPathSearch: (steps) => viaPls(steps, "gridSearch"),
    plsdaPathSearch: (steps) => plan(steps, "plsdaPathSearch"),
    // The engine's refusals are a candidate's failure there: recorded, and of a lone candidate the end of the search.
    "plsdaPathSearch(refit: false)": (steps) => (plan(steps, "plsdaPathSearch")?.by === "engine" ? NO_CANDIDATE : plan(steps, "plsdaPathSearch")),
    "plsdaPathSearch(second candidate)": (steps) => thrown(plan(steps, "plsdaPathSearch")),
    screenPLS: (steps) => plan(steps, "screenPLS"),
    screenPLSDA: (steps) => plan(steps, "screenPLSDA"),
    intervalSearch: (steps) => plan(steps, "intervalPLSSearch"),
    mccvOutlierMap: (steps) => viaPls(steps, "mccvOutlierMap"),
    influenceRefit: (steps) => viaPls(steps, "fit") ?? viaPls(steps, "deletionRefit"),
    batchMonitor: (steps) => plan(steps, "batchMonitor"),
    selectSamples: (steps) => plan(steps, "selectSamples"),
    preprocess: (steps) => plan(steps, "preprocess"),
    fitSteps: (steps) => (steps.length ? plan(steps, "fitSteps") : { code: "INVALID_OPTION", id: null }),
    multiBlock: (steps) => plan(steps, "multiBlockRegressor"),
  };
  /** What these data (and the option "Within") do where whole groups are held out, or a band filled in has no peak: no declaration can know it. */
  const BY_DATA = { OPLEC: /NonPositivePathLength/, "GroupCenter(within)": /UnseenGroup/, SpectralBandFeatures: /BandPeak/ };
  const HELD_OUT = ["cv", "grid", "perm", "nested", "imputedCV", "plsPathSearch", "screenPLS", "screenPLSDA", "plsdaPathSearch", "plsdaPathSearch(refit: false)", "intervalSearch"];
  const outcome = (token) => (token.startsWith("!") ? refusals[token.slice(1)] : null);
  const count = { runs: 0, declared: 0, data: 0 };
  const wrong = [];
  const compare = (where, token, expected, data) => {
    const got = outcome(token);
    if (!expected && got && data && data.test(got.message)) return void count.data++;
    if (!expected && !got) return void count.runs++;
    // Its own words too, where the table refuses it (a refusal the engine raises may name the fold).
    const words = expected?.message === undefined || expected.by === "engine" || (got && expected.message.split("<got>").every((part) => got.message.includes(part)));
    if (expected && got && expected.code === got.code && expected.id === got.id && words) return void count.declared++;
    wrong.push(`${where}: declared ${expected ? `refused, ${expected.code} ${expected.id}: ${String(expected.message).slice(0, 110)}` : "to run"}\n             ${say(token, refusals)}`);
  };
  const steps = (name) => list(name);
  for (const [row, line] of Object.entries(record.models)) {
    const [step, name] = row.split(" | ");
    for (const [column, token] of Object.entries(line)) compare(`${row}, ${column}`, token, refusalAt(raw(steps(step), name), column), HELD_OUT.includes(column) && BY_DATA[step]);
  }
  for (const [step, line] of Object.entries(record.routes)) for (const [column, token] of Object.entries(line)) compare(`${step}, ${column}`, token, FIXED_REFUSAL[column](steps(step)), HELD_OUT.includes(column) && BY_DATA[step]);
  // With gaps: refused with NON_FINITE unless the first step fills them and the route lets them through.
  for (const [row, line] of Object.entries(record.gaps)) {
    const [step, name] = row.split(" | ");
    for (const [column, token] of Object.entries(line)) {
      const t = raw(steps(step), name);
      const refusal = refusalAt(t, column);
      const route = NAMES[column] ?? "gridSearch";
      const lets = contract.planOf(t, route, about).missing;
      const gap = { code: "NON_FINITE", id: "MATLAB:validators:mustBeFinite" };
      compare(`${row}, ${column} (gaps)`, token, lets || refusalAt(t, column === "nested" ? "grid" : column) ? refusal : column === "nested" ? NO_CANDIDATE : gap);
    }
  }
  for (const s of SPELLINGS) {
    const unread = contract.canonicalStep(s).op === null ? { code: "INVALID_STEP", id: null } : null;
    const line = record.spellings[spelled(s)];
    for (const name of ["pls", "plsda", "knn", "cls"]) for (const column of ["fit", "cv"]) compare(`${spelled(s)} | ${name}, ${column}`, line[`${name} ${column}`], unread ?? refusalAt(raw([s], name), column), /^groupcenter$/i.test(s.op) ? /Mode must be one of/ : /oplec$/i.test(s.op) && BY_DATA.OPLEC);
    compare(`${spelled(s)}, plsdaPathSearch`, line.plsdaPathSearch, unread ?? thrown(plan([s], "plsdaPathSearch")));
  }
  for (const [route, line] of Object.entries(unrecorded)) {
    for (const [s, { token }] of Object.entries(line)) {
      const through = contract.ROUTES[route].through;
      compare(`${s}, ${route}`, token, through ? viaPls(steps(s), through) : plan(steps(s), route), (through || route === "multiIntervalPLSSearch") && BY_DATA[s]);
    }
  }
  check(`every cell is as declared: ${count.runs} run, ${count.declared} are refused with the declared code, id and words, ${count.data} by these data (OPLEC, GroupCenter within, a band without a peak)`, !wrong.length, wrongOnes(wrong));
}

{
  // What the reasons say, for whoever reads them: the page, and the packages that open the refusals.
  const wrong = [];
  for (const [route, r] of Object.entries(contract.ROUTES)) {
    if (!r.refuse || route === "build") continue;
    for (const [name, make] of Object.entries(STEPS)) {
      if (!make || name === "Augment") continue;
      const step = make();
      const { refusal } = contract.planOf(r.model === undefined ? { steps: [step, MODELS.pls()] } : [step], route);
      if (!refusal) continue;
      // Every route that refits refuses a held model because it is fitted; a view of sport() is refitted with its model.
      // (Also of a composite that holds one: PATworks looks into the branches of both searches and of a view.)
      if (HOLDS_FITTED_MODEL.includes(name) && (r.refits || ["sportView", "domainInvariantPls"].includes(route)) && refusal.reason !== "fitted-model") wrong.push(`${name}, ${route}: the reason is "${refusal.reason}", not "fitted-model"`);
      if (!HOLDS_FITTED_MODEL.includes(name) && refusal.reason === "fitted-model") wrong.push(`${name}, ${route}: the reason is a fitted model, which it does not hold`);
      if (contract.declared(step).rows.length === 0 && contract.declared(step).item !== "prep" && refusal.reason === "rows") wrong.push(`${name}, ${route}: refused for the rows' groups or gaps, which it does not read`);
      if (!contract.declared(step).mixesRows && refusal.reason === "samples") wrong.push(`${name}, ${route}: refused for a filter along the samples, which it is not`);
      if (refusal.opens === "A4") wrong.push(`${name}, ${route}: opens with A4 (compositions), which is here`);
      if (contract.declared(step).response !== "numeric" && refusal.reason === "no-response") wrong.push(`${name}, ${route}: refused for want of references it does not learn from`);
    }
  }
  for (const name of Object.keys(MODELS).filter((name) => name !== "ensemble")) {
    const fitted = await pw.pipeline(MODELS[name]()).fit(full);
    const has = typeof fitted.regressionInfluence === "function";
    const taken = contract.planOf({ steps: fitted.steps }, "deletionRefit").refusal === null;
    if (has !== taken) wrong.push(`${name}: a fitted pipeline has ${has ? "a" : "no"} deletion refit, the table ${taken ? "takes" : "refuses"} the model`);
    fitted.dispose?.();
  }
  check("the reasons are the step's own: a fitted model, references it learns from; none waits for the compositions; the deletion refit takes the models that have one", !wrong.length, wrongOnes(wrong));
}
{
  // What a refusal advises and claims is so (that a cell runs where the table says so is tested above).
  const wrong = new Set();
  let count = 0;
  /** Every model by the name of its factory, as messages write it. */
  const models = Object.entries(MODELS).filter(([name, make]) => make && !name.includes("(")).map(([name, make]) => [`${name === "lwpls" ? "locallyWeightedPls" : name}()`, make()]);
  const regressions = models.filter(([, m]) => contract.declaredModel(m).kind === "regression");
  const names = Object.keys(STEPS).filter((name) => STEPS[name] && name !== "Augment");
  const isSelector = (name) => contract.declared(STEPS[name]()).item === "selector";
  const named = (text, words) => new RegExp(`(^|\\W)${words.replace(/[()]/g, "\\$&")}`).test(text);
  for (const [route, r] of Object.entries(contract.ROUTES)) {
    if (!r.refuse) continue;
    for (const [model, last] of r.model === undefined ? models : [[null, null]]) {
      const refusalAt = (name, at) => contract.planOf(last ? { steps: [STEPS[name](), last] } : [STEPS[name]()], at, { got: "", k: 0, what: "" }).refusal;
      // A pair that pw.pipeline() refuses reaches no other route: its words are those of "build".
      const built = names.filter((name) => route === "build" || !last || !refusalAt(name, "build"));
      const taken = built.filter((name) => !refusalAt(name, route));
      for (const name of built) {
        const refusal = refusalAt(name, route);
        if (!refusal || refusal.reason === "model" || refusal.by === "engine") continue;
        count++;
        const { message, reason } = refusal;
        const not = (what) => wrong.add(`${name}${model ? ` before ${model}` : ""}, ${route}: ${what}: ${message.slice(0, 200)}`);
        // The selector to use instead (in a branch is another matter) runs in the same place.
        for (const [, selector, classes] of message.matchAll(/\bUse (\w+Selector)\b( with a plsda\(\) as its supportModel)?(?! in a branch)/g)) {
          const other = `${selector}${classes ? "(classes)" : ""}`;
          if (!taken.some((t) => t.toLowerCase() === other.toLowerCase())) not(`${other} is refused there too`);
        }
        // Where only spaSelector is refitted, a refused selector says so.
        if (["labels", "fitted-model"].includes(reason) && isSelector(name) && taken.includes("SPASelector") && !taken.some((t) => isSelector(t) && contract.declared(STEPS[t]()).response === "numeric") && !/spaSelector/i.test(message)) not("spaSelector runs there, unsaid");
        const others = taken.filter((t) => !["plain", "prep"].includes(contract.declared(STEPS[t]()).item));
        if (/takes? (the )?plain preprocessing steps/.test(message) && others.length) not(`it takes ${others.slice(0, 3).join(", ")} too`);
        // The list of models a filter works in is every regression model that takes it.
        const list = / work in (.*)/.exec(message)?.[1];
        for (const [other, m] of list ? regressions : []) {
          const runs = !["build", "fit"].some((at) => contract.planOf({ steps: [STEPS[name](), m] }, at).refusal);
          const said = named(list, other) || (m.op in contract.MODELS && contract.MODELS[m.op].module === "more" && /another regression model of the Library/.test(list));
          if (contract.declared(STEPS[name]()).item === "filter" && runs !== said) not(`${other} ${runs ? "takes it, unsaid" : "refuses it"}`);
        }
      }
    }
  }
  check(`what the refusals advise and claim is so (${count} refusals): the selector to use instead runs there, spaSelector is named where it runs, "plain steps only" where nothing else runs, and a filter's models are all named`, count > 0 && !wrong.size, wrongOnes([...wrong]));
}
{
  // What preprocess() returns, as README says: a promise for these steps, a dataset for the others.
  const PROMISED = ["MinMaxScaler", "VastScaler", "PoissonScaler", "BlockScaler", "FeatureModeScaler", "PQN", "SubsetSNV", "CenteredVectorNormalizer", "ConstantBaseline", "ReferenceBaseline", "GroupCenter", "FittedImputer"];
  const wrong = [];
  for (const [name, make] of Object.entries(STEPS)) {
    if (!make || !record.routes[name].preprocess || record.routes[name].preprocess.startsWith("!")) continue;
    const returned = pw.preprocess(full, [make()]);
    const promised = PROMISED.includes(contract.canonicalStep(make()).op);
    if (!(returned instanceof (promised ? Promise : pw.Dataset))) wrong.push(`${name}: ${promised ? "a dataset" : "a promise"}`);
    await returned;
  }
  check(`preprocess() returns a promise for the ${PROMISED.length} steps fitted in the extras module, also once it is loaded, and a dataset for the others`, !wrong.length, wrongOnes(wrong));
}

// The reasons in docs/PORTING.md: a table made from the declaration, between two markers.
{
  const WHY = {
    augmenter: "an augmenter is applied to the calibration data first, with pw.augmentation.augment",
    "fitted-model": "the step holds a model fitted on all its rows, so rows held out, or left out of a replicate, would have been seen (a view of sport() and domainInvariantPls() take unfitted steps only)",
    labels: "the step learns from a numeric response, and a classifier is fitted on class labels",
    "no-response": "the step learns from reference values, which the route does not have",
    columns: "the step changes the number of variables, or chooses them anew in every refit",
    rows: "the step reads the rows' groups or missing values, which do not reach it there",
    samples: "the step filters along the samples, so a prediction would depend on the samples predicted with it",
    classes: "the step learns from class labels, which the model or the route does not have, or (screenPLSDA) does not give to the steps",
    "keeps-model": "the step keeps the model it chose the variables with, and PATworks takes no such step there outside a branch, although this one is refitted without each row",
    features: "the step's output is a table of features, not spectra",
    missing: "the step fills missing values, which the steps around it do not take",
    chain: "the route runs the start module's plain steps, and this one is fitted in the engine's chain",
    family: "the route hands its steps to the engine in one piece, and a step of a later family is fitted between the engine's",
    "no-value": "the model says inside or outside of a boundary, and the route needs a predicted value or class to score",
  };
  const doc = `${root}docs/PORTING.md`;
  const [START, END] = ["<!-- refusals: written by tools/check_contract.mjs --write -->", "<!-- end of refusals -->"];
  const models = Object.entries(MODELS).filter(([name, make]) => make && !/\((simpls|dspls|em)\)/.test(name));
  const groups = new Map();
  // Of a step of a later family the table needs no more than its declaration.
  const laterSteps = Object.fromEntries(Object.keys(contract.STEPS).filter((name) => contract.STEPS[name].item === "later").map((name) => [name, () => ({ op: name })]));
  /** Every step a route refuses, once per reason: the models it is before, together. */
  for (const [route, r] of Object.entries(contract.ROUTES)) {
    if (!r.refuse) continue;
    const alone = r.model !== undefined;
    for (const [name, make] of Object.entries({ ...STEPS, ...laterSteps })) {
      if (name === NONE || name === "Augment") continue;
      for (const [model, last] of alone ? [["", null]] : models) {
        const t = alone ? [make()] : { steps: [make(), last()] };
        const about = { got: "", k: 0, what: "" };
        if (route !== "build" && !alone && contract.planOf(t, "build").refusal) continue;
        const { refusal } = contract.planOf(t, route, about);
        if (!refusal || refusal.reason === "model") continue;
        const why = [refusal.reason, refusal.upstream ? "refused too" : "runs", refusal.opens ?? "stays refused"].join(" | ");
        const key = `${route} | ${why}`;
        if (!groups.has(key)) groups.set(key, { route, why, steps: new Map() });
        const { steps } = groups.get(key);
        // (These have one reason for all of them, so that a new one changes nothing in the table.)
        const listed = refusal.reason === "family" ? "every step of a later family" : name;
        steps.set(listed, [...new Set([...(steps.get(listed) ?? []), model])]);
      }
    }
  }
  const merged = new Map();
  for (const { route, why, steps } of groups.values()) {
    // The steps refused before the same models, together.
    const byModels = new Map();
    for (const [name, before] of steps) byModels.set(before.join(", "), [...(byModels.get(before.join(", ")) ?? []), name]);
    for (const [before, names] of byModels) {
      const key = [names.join(", "), before.split(", ").length === models.length ? "any model it reaches" : before || "its own model or none", why].join(" | ");
      merged.set(key, [...(merged.get(key) ?? []), route]);
    }
  }
  // A model without a value to score: refused whatever stands before it.
  for (const op of Object.keys(contract.MODELS).filter((op) => contract.MODELS[op].kind === "detector")) {
    const refused = Object.keys(contract.ROUTES).filter((route) => contract.ROUTES[route].kinds && contract.planOf({ steps: [{ op }] }, route, { got: "", k: 0, what: "" }).refusal?.reason === "model");
    merged.set(`any or none | ${op} | no-value | runs | stays refused`, refused);
  }
  const table = [
    START,
    "",
    "Refused pairs of a step and a route, from `web/contract.js`. \"build\" is `pw.pipeline(...)`; a pair it refuses is not listed again for the routes behind it. A name in brackets is an option of the step.",
    "",
    ...Object.entries(WHY).map(([reason, text]) => `- ${reason}: ${text}`),
    "",
    "| Where | Steps | Before | Reason | In PATworks | Opens with |",
    "|---|---|---|---|---|---|",
    ...[...merged].map(([key, routes]) => `| ${routes.join(", ")} | ${key} |`),
    "",
    END,
  ].join("\n");
  const text = readFileSync(doc, "utf8");
  const [from, to] = [text.indexOf(START), text.indexOf(END) + END.length];
  const written = from >= 0 && text.slice(from, to) === table;
  if (flags.includes("--write") && !written) writeFileSync(doc, from >= 0 ? text.slice(0, from) + table + text.slice(to) : `${text.trimEnd()}\n\n## Steps a route refuses, and why\n\n${table}\n`);
  else check(`docs/PORTING.md gives these reasons (${merged.size} rows; --write writes them)`, written);
}

// ------------------------------------------------------------ 4. the same as before

const goldenFile = root + "tools/fixtures/contract_golden.json";
const recorded = new Set(tokens);
const golden = existsSync(goldenFile) ? JSON.parse(readFileSync(goldenFile, "utf8")) : { cells: {}, refusals: {} };
/** The file: per section the columns once, then one line of tokens per row, so that a change shows as the rows it touches. */
const columnsOf = (rows) => [...new Set(Object.values(rows).flatMap((row) => Object.keys(row)))];
const unpack = (section) => Object.fromEntries(Object.entries(golden.cells[section]?.rows ?? {}).map(([row, line]) => [row, Object.fromEntries(line.split(" ").map((token, k) => [golden.cells[section].columns[k], token]))]));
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
      refusals: Object.fromEntries(Object.entries(refusals).filter(([key]) => recorded.has(`!${key}`)).sort(([a], [b]) => (a < b ? -1 : 1))),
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
