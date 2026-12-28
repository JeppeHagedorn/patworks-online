#!/usr/bin/env node
// pw.openRecipe: a recipe that pw.recipe() or the page wrote opens again to the
// same pipeline, and a file that is damaged, edited or hostile is refused.
//
// 1. Values. PATworks' weighted and unweighted RMSECV (AppStudyExportTest.m)
//    and two cross-validations by NumPy (compose_reference.json), each through
//    a recipe written to text and opened.
// 2. Round trip. Every step of web/contract.js before every model that takes
//    it: the text again, the description, and the predictions bit for bit.
//    Every way to make folds: crossValidate gives the same bits with r.cv.
// 3. The page's recipes, and those of four earlier releases
//    (tools/make_old_recipes.mjs) with the predictions they made then.
// 4. Refusals: PATworks' ids; steps and models that would not run as the file
//    says, field by field; views of sport(); limits, keys and texts.
//    Long lists open in a time that does not grow with their square.
// 5. Random edits of valid recipes. An edit that takes an option away or adds
//    one is refused, and whatever opens is what the file says, by a comparison
//    of this file's own. The exceptions are named here.
//
//   node tools/check_open_recipe.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MODELS, STEPS } from "../web/contract.js";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const json = (path) => JSON.parse(readFileSync(root + path, "utf8"));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
await pw.loadExtras();

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}\n`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** The error of `run`, or null. */
const errorOf = (run) => {
  try {
    run();
    return null;
  } catch (error) {
    return error;
  }
};
const said = (error) => (error ? `${error.code ?? error.name}: ${error.message}`.slice(0, 400) : "it opened");
/** `text` is refused with this code, PATworks' id of it, and these words. */
const refused = (what, text, code, words = null, options = undefined) => {
  const error = errorOf(() => pw.openRecipe(text, options));
  const ok = error instanceof pw.PatworksError && error.code === code && error.details?.id === IDS[code] && error.message.endsWith(`(${IDS[code]})`) && (words === null || words.test(error.message));
  check(`refused: ${what} (${code})`, ok, said(error));
  return error;
};
const IDS = {
  RECIPE_FILE: "patworks:app:RecipeFile", RECIPE_VERSION: "patworks:app:WorkflowFormat", RECIPE_EMPTY: "patworks:app:EmptyRecipe", RECIPE_TYPE: "patworks:app:RecipeType",
  RECIPE_STEP: "patworks:app:UnsupportedStep", RECIPE_NOT_EXACT: "patworks:app:UnsupportedStep", RECIPE_FITTED: "patworks:app:FittedRecipe",
};
/** The numbers or labels of predictions, with NaN and -0 told apart. */
const outputs = (r) => Array.from(r.values ?? r.labels);
const equalBits = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
/** A text of `value` that does not depend on the order of keys. */
const sorted = (value) => JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const cal = beer.role("calibration");
const data = json("tools/fixtures/contract_data.json");
const n = data.y.length;
const study = new pw.Dataset({
  name: "contract", X: Float64Array.from(data.X.flat()), y: Float64Array.from(data.y), axis: Float64Array.from(data.axis), axisName: "x", axisUnit: "nm",
  responseName: "y", responseUnit: "", ids: data.y.map((_, i) => "r" + i), roles: Array(n).fill("calibration"), sourceRows: data.y.map((_, i) => i),
  groups: data.y.map((_, i) => "g" + Math.floor(i / 6)), groupName: "GroupLabels", classes: data.y.map((_, i) => (i % 2 ? "b" : "a")), className: "class",
});
const write = (template, more = {}) => JSON.stringify(pw.recipe({ study, window: [1000, 1390], template, ...more }));
/** A recipe of these steps, as someone would type it. */
const typed = (steps, more = {}) => JSON.stringify({ schema: "patworks.recipe", version: 1, steps, ...more });
const PLS = { op: "pls1", version: 1, components: 2, center: true, scale: false };

// ------------------------------------------------------------ values

section("Values of PATworks and NumPy, through a recipe opened from its text");
{
  // tests/AppStudyExportTest.m: PLS 2, 5 venetian blinds; weights 1..n.
  const weights = Float64Array.from({ length: cal.rows }, (_, i) => i + 1);
  for (const [name, more, expected] of [["unweighted", {}, 2.54645981451], ["weighted 1..n", { weights }, 2.30857889437]]) {
    const r = pw.openRecipe(JSON.stringify(pw.recipe({ study: beer, window: [400, 2250], template: pw.pipeline(pw.pls({ components: 2 })), validation: { method: "venetian", folds: 5, ...more } })));
    const { rmse } = await pw.crossValidate(r.template, cal, r.cv);
    // PATworks' test gives 12 digits; its own tolerance is 1e-9.
    check(`RMSECV ${name}: ${rmse.toFixed(11)} (PATworks ${expected}, limit 1e-9)`, Math.abs(rmse - expected) <= 1e-9);
  }
  const cut = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);
  const PIPELINES = {
    ColumnTransformer: [pw.columnTransformer([["low", pw.msc(), cut(0, 400)], ["high", [pw.savgol({ window: 11, polyOrder: 2, derivative: 1 }), pw.standardScale()], cut(400, 800)]], { remainder: "passthrough" })],
    "whitened scores beside spectra": [pw.columnTransformer([["scores", pw.pca({ numComponents: 3, whiten: true }), cut(0, 500)], ["raw", pw.snv(), cut(500, 926)]]), pw.standardScale()],
  };
  const reference = json("crates/patworks-core/tests/fixtures/compose_reference.json");
  for (const c of reference.cases.filter((c) => PIPELINES[c.name])) {
    const template = pw.pipeline(...PIPELINES[c.name], pw.pls({ components: c.components }));
    const r = pw.openRecipe(JSON.stringify(pw.recipe({ study: beer, window: [400, 2250], template, validation: { method: "venetian", folds: reference.folds } })));
    const cv = await pw.crossValidate(r.template, cal, r.cv);
    const w = Math.max(...c.outOfFold.flatMap((row, k) => row.map((v, i) => Math.abs(cv.outOfFold[k][i] - v) / Math.max(1, Math.abs(v)))));
    check(`${c.name}, every held-out prediction of ${c.components} counts: largest difference ${w.toExponential(2)} (limit 1e-11, as in check_compose)`, w <= 1e-11);
  }
}

// ------------------------------------------------------------ round trip

section("Round trip: every step before every model");
const held = await pw.pipeline(pw.pls({ components: 2 })).fit(study);
const heldClasses = await pw.pipeline(pw.plsda({ components: 2 })).fit(study);
/** One entry or more per step, with options other than the defaults where that costs little. */
const CASES = {
  SNV: () => [pw.snv(), pw.step("SNV")], MSC: () => [pw.msc(), pw.msc({ method: "median", reference: Array.from(study.X.subarray(0, 40)) })], EMSC: () => [pw.emsc()], SavGol: () => [pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), pw.savgol({ window: 5, polyOrder: 2, dimension: 1 })],
  NorrisWilliamsDerivative: () => [pw.norrisWilliams()], PolynomialBaseline: () => [pw.detrend()], LinearBaseline: () => [pw.linearBaseline()], VectorNormalizer: () => [pw.vectorNormalize()], RangeNormalizer: () => [pw.rangeNormalize()],
  StandardScaler: () => [pw.standardScale({ withStd: false })], ParetoScaler: () => [pw.paretoScale()], MeanCenter: () => [pw.meanCenter()], NonNegativeClip: () => [pw.nonNegative()], MeanFilter: () => [pw.meanFilter()], MedianFilter: () => [pw.medianFilter()],
  IntensityConverter: () => [pw.convertIntensity({ inputUnit: "transmittance", outputUnit: "absorbance" })], RangeSelector: () => [pw.selectRange({ start: 1050, end: 1300 })], IndexSelector: () => [pw.selectFeatures({ features: [2, 5, 8, 11, 14, 20, 25, 27, 30] })],
  AsLS: () => [pw.asls()], ArPLS: () => [pw.arpls()], AirPLS: () => [pw.airpls()], WhittakerFilter: () => [pw.whittaker({ lambda: 10 }), pw.whittaker({ lambda: "gcv", lambdaScope: "calibration" })], RNV: () => [pw.rnv()], RubberbandBaseline: () => [pw.rubberband()], HampelFilter: () => [pw.hampel()],
  BandNormalizer: () => [pw.bandNormalize({ start: 1050, end: 1150 })], PeakNormalizer: () => [pw.peakNormalize({ point: 1120 })], MinMaxScaler: () => [pw.minMaxScale({ featureRange: [-1, 1] })], VastScaler: () => [pw.vastScale()], PoissonScaler: () => [pw.poissonScale()], BlockScaler: () => [pw.blockScale()],
  FeatureModeScaler: () => [pw.featureModeScale()], PQN: () => [pw.pqn()], SubsetSNV: () => [pw.subsetSNV()], CenteredVectorNormalizer: () => [pw.centeredVectorNormalize()], ConstantBaseline: () => [pw.constantBaseline()], ReferenceBaseline: () => [pw.referenceBaseline()],
  SplineBaseline: () => [pw.splineBaseline()], IModPolyBaseline: () => [pw.imodpolyBaseline()], SNIPBaseline: () => [pw.snipBaseline()], TopHatBaseline: () => [pw.topHatBaseline()], GaussianSmoother: () => [pw.gaussianSmoother({ sigma: 15 })], LOWESSSmoother: () => [pw.lowessSmoother({ span: 0.3 })],
  PSplineSmoother: () => [pw.psplineSmoother({ numKnots: 12 })], ModifiedSincFilter: () => [pw.modifiedSincFilter({ window: 9 })], WaveletDenoiser: () => [pw.waveletDenoiser()], SIMCADerivative: () => [pw.simcaDerivative()], EISC: () => [pw.eisc(), pw.eisc({ constituentSpectra: data.pure })], OPLEC: () => [pw.oplec()],
  BEADS: () => [pw.beads({ cutoff: 0.05, maxIterations: 5 }), pw.beads({ solver: "pcg", filterOrder: 2, lambdas: [0.1, 1, 0.8], maxIterations: 3, padding: 4, output: "denoised" })],
  VSN: () => [pw.vsn({ numCouples: 20, numIterations: 30 }), pw.vsn({ numParameters: [2, 3], residualTolerance: [0.01, 0.05], numCouples: 12, numIterations: 25, seed: 7, zeroScale: "zero" })],
  BackgroundFit: () => [pw.backgroundFit({ background: data.pure[0], baseline: "whittaker", lambda: 1e4 }), pw.backgroundFit({ background: study.select(study.ids.slice(0, 2)), removeBaseline: false, nonNegativeScale: false })],
  SpectralBandFeatures: () => [pw.spectralBandFeatures({ bands: [[1050, 1150], [1200, 1300]] })], FoldPLSSelector: () => [pw.foldPLSSelector(), pw.foldPLSSelector({ method: "sr", topK: 9, supportModel: pw.plsda({ components: 2, algorithm: 2 }) })], IntervalPLSSelector: () => [pw.intervalPLSSelector({ width: 10, components: 2 })], CARSSelector: () => [pw.carsSelector({ numIterations: 8, numComponents: 2, groupField: "GroupLabels" })],
  MCUVESelector: () => [pw.mcuveSelector({ numResamples: 20, numComponents: 2 })], SPASelector: () => [pw.spaSelector({ numVariables: 6 })], CovSelSelector: () => [pw.covSelSelector({ topK: 6 })], RecursivePLSSelector: () => [pw.recursivePLSSelector()], OSC: () => [pw.osc()], OPLSFilter: () => [pw.oplsFilter()],
  DirectOrthogonalization: () => [pw.directOrthogonalization()], EPO: () => [pw.epo({ xExternal: data.external })], GLSW: () => [pw.glsw({ xExternal: data.external }), pw.glsw({ mode: "grouped" })], GroupCenter: () => [pw.groupCenterStep(), pw.groupCenterStep({ mode: "centroid" })], FittedImputer: () => [pw.fittedImputerStep()],
  VIPSelector: () => [pw.vipSelector(held, { threshold: 0.5 }), pw.vipSelector(heldClasses, { threshold: 0.5 })], SRSelector: () => [pw.srSelector(held, { threshold: 0.0001 }), pw.srSelector(heldClasses, { threshold: 0.0001 })], PCA: () => [pw.pca({ numComponents: 4 }), pw.pca({ numComponents: 0.95, whiten: true, missingX: "em" })],
  ColumnTransformer: () => [pw.columnTransformer([["low", pw.snv(), { start: 1050, end: 1150 }], ["high", [pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), pw.meanCenter()], { start: 1200, end: 1300 }]])],
  FeatureUnion: () => [pw.featureUnion([["spectra", pw.snv()], ["scores", pw.pca({ numComponents: 3 })]]), pw.featureUnion([["all", "passthrough"], ["picked", pw.columnTransformer([["inner", pw.carsSelector({ numIterations: 8, numComponents: 2 }), "all"]])]]), pw.featureUnion([["held", pw.vipSelector(held, { threshold: 0.5 })]])],
};
const LAST = {
  pls1: () => [pw.pls({ components: 2 }), pw.pls({ components: 2, scale: true, missingX: "em", maxIterations: 50, storeCovariance: true }), pw.pls({ components: 2, algorithm: "simpls" })], pcr: () => [pw.pcr({ components: 2 })], mlr: () => [pw.mlr({ fitIntercept: false })],
  plsda: () => [pw.plsda({ components: 2 }), pw.plsda({ components: 2, missingX: "em" })], simca: () => [pw.simca({ components: 2 })], knn: () => [pw.knn({ neighbors: 3 })], discriminantAnalysis: () => [pw.discriminantAnalysis({ regularization: 0.5 })],
  knnRegression: () => [pw.knnRegression({ neighbors: 3 })], cls: () => [pw.cls({ algorithm: "ls" }), pw.cls({ pureSpectra: data.pure, component: 0, algorithm: "ls" })], pacls: () => [pw.pacls(), pw.pacls({ pureSpectra: data.pure, component: 0 })],
  HuberPLS: () => [pw.huberPls({ components: 2 })], KernelPLS: () => [pw.kernelPls({ components: 2 })], LocallyWeightedPLS: () => [pw.locallyWeightedPls({ components: 2, numNeighbors: 12 })], LSSVM: () => [pw.lssvm()],
  SPORT: () => [pw.sport({ views: [[pw.savgol({ window: 7, polyOrder: 2 })], [pw.step("SNV"), pw.meanCenter()], [], [pw.snv()]], components: [1, 1, 1, 1] })],
  PredictorEnvelope: () => [pw.predictorEnvelope(), pw.predictorEnvelope({ dimension: 1, numBasis: 9, maxIterations: 7 })],
};
// (The steps and models of the later families do the same in the check of each: tools/family_checks.mjs; check_contract.mjs holds that each is tried.)
const mustBeHere = (table, here) => Object.keys(table).filter((op) => (table[op].item !== "later" && table[op].module !== "more") || Object.hasOwn(here, op)).sort();
check("every step of web/contract.js is here", same(Object.keys(CASES).sort(), mustBeHere(STEPS, CASES)));
check("every model too, but the ensemble, which is no pipeline", same([...Object.keys(LAST), "PredictionEnsemble"].sort(), mustBeHere(MODELS, LAST)));
const texts = [];
{
  const count = { pairs: 0, fits: 0, fails: 0 };
  const wrong = [];
  const holding = [];
  for (const [step, makeSteps] of [["", () => [null]], ...Object.entries(CASES)]) {
    for (const [model, makeModels] of Object.entries(LAST)) {
      for (const [s, first] of makeSteps().entries()) {
        for (const [m, last] of makeModels().entries()) {
          let template;
          try {
            template = pw.pipeline(...(first ? [first] : []), last);
          } catch {
            continue; // the contract refuses the pair
          }
          count.pairs++;
          const name = `${step}[${s}] > ${model}[${m}]`;
          const text = write(template);
          const refusal = errorOf(() => pw.openRecipe(text));
          if (["VIPSelector", "SRSelector"].includes(step) || (step === "FeatureUnion" && s === 2)) {
            holding.push(refusal?.code === "RECIPE_FITTED");
          } else {
            if (refusal) wrong.push(`${name}: ${said(refusal)}`);
            texts.push(text);
          }
          let r;
          try {
            r = pw.openRecipe(text, { fittedSelectors: true });
          } catch {
            continue;
          }
          if (JSON.stringify(r.recipe) !== text || !same(r.template.describe(), JSON.parse(text).steps) || r.filled.length) wrong.push(`${name}: the recipe is not the text again`);
          const run = async (t) => {
            try {
              const fitted = await t.fit(study);
              const values = outputs(await fitted.predict(study));
              fitted.dispose();
              return values;
            } catch (error) {
              return [error.code, error.message];
            }
          };
          const [before, after] = [await run(template), await run(r.template)];
          if (!equalBits(before, after)) wrong.push(`${name}: predictions differ`);
          if (before.length === n) count.fits++;
          else count.fails++;
        }
      }
    }
  }
  check(`${count.pairs} pipelines: the text, the description and the predictions of ${count.fits} bit for bit (${count.fails} cannot be fitted on these data: the same error)`, count.pairs > 1400 && count.fits > 1300 && !wrong.length, `${wrong.length}: ${wrong.slice(0, 6).join("\n         ")}`);
  check(`${holding.length} of them hold a fitted selector (in a branch too): refused, unless a script says { fittedSelectors: true }`, holding.length > 0 && holding.every(Boolean));
}

section("Round trip: folds");
{
  const regression = pw.pipeline(pw.snv(), pw.pls({ components: 2 }));
  const classes = pw.pipeline(pw.snv(), pw.plsda({ components: 2 }));
  const foldIds = data.y.map((_, i) => 1 + (Math.floor(i / 6) % 3));
  const weights = Float64Array.from(data.y, (_, i) => 1 + (i % 4));
  const plain = new pw.Dataset({ ...study, groups: null, groupName: null });
  for (const [name, d, validation, template = regression] of [
    ["the default", study, undefined], ["venetian blinds of blocks", plain, { method: "venetian", folds: 4, blockSize: 2 }], ["contiguous", plain, { method: "contiguous", folds: 4 }], ["k-fold with a seed", plain, { method: "kfold", folds: 5, seed: 7 }],
    ["leave one out", plain, { method: "loo" }], ["groups", study, { method: "groups" }], ["fold ids, a typed array", study, { foldIds: Int32Array.from(foldIds) }], ["weights, a typed array", plain, { method: "venetian", folds: 5, weights }],
    ["repeated splits", study, { splits: await pw.makeSplits(n, { method: "kfold", numFolds: 3, numRepeats: 2, seed: 1 }) }],
    ["splits that hold typed arrays", plain, { splits: [0, 1, 2].map((k) => ({ trainIndices: Int32Array.from([...foldIds.keys()].filter((i) => i % 3 !== k)), testIndices: Uint32Array.from([...foldIds.keys()].filter((i) => i % 3 === k)) })) }],
    ["a design that holds typed arrays", plain, { splits: { splits: [{ trainIndices: Uint16Array.from({ length: 30 }, (_, i) => i), testIndices: Uint16Array.from({ length: 4 }, (_, i) => 32 + i), gapIndices: Uint16Array.of(30, 31) }] } }],
    ["a classifier", plain, { method: "venetian", folds: 5 }, classes], ["a classifier with a scoring of its own", plain, { method: "kfold", folds: 4, seed: 2, scoring: "mcc" }, classes],
  ]) {
    try {
      const text = JSON.stringify(pw.recipe({ study: d, window: [1000, 1390], template, ...(validation ? { validation } : {}) }));
      const r = pw.openRecipe(text);
      const [a, b] = [await pw.crossValidate(template, d, validation ?? {}), await pw.crossValidate(r.template, d, r.cv)];
      check(`${name}: ${JSON.stringify(r.cv).slice(0, 60)}`, (a.predictions === null ? b.predictions === null : equalBits(outputs(a.predictions), outputs(b.predictions))) && Object.is(a.rmse, b.rmse) && Object.is(a.score, b.score) && !r.notes.length && JSON.stringify(r.recipe) === text, JSON.stringify([a.rmse, b.rmse, r.notes]));
    } catch (error) {
      check(name, false, said(error));
    }
  }
  // `groups` of crossValidate, which refuses folds that cut one, whatever makes them.
  const six = Uint16Array.from(data.y, (_, i) => Math.floor(i / 6));
  const column = plain.withSamples([{ name: "Vial", values: Array.from(six, String) }]);
  const numbered = pw.recipe({ study, window: [1000, 1390], template: regression, validation: { method: "groups" } }).validation;
  for (const [name, d, given] of [["true", new pw.Dataset({ ...plain, groups: Array.from(six, String), groupName: "Vial" }), true], ["the name of a column", column, "Vial"], ["numbers, a typed array", plain, six], ["texts", plain, Array.from(six, (v) => `vial ${v}`)], ["yes and no", plain, Array.from(six, (v) => v % 3 === 0)]]) {
    for (const [design, options] of [["fold ids", { foldIds }], ["blocks", { method: "contiguous", folds: 2 }], ["splits", { splits: [{ trainIndices: [...foldIds.keys()].slice(18), testIndices: [...foldIds.keys()].slice(0, 6) }] }]]) {
      const text = JSON.stringify(pw.recipe({ study: d, window: [1000, 1390], template: regression, validation: { ...options, groups: given } }));
      let r = null;
      const failed = errorOf(() => (r = pw.openRecipe(text)));
      const tried = async (cv) => pw.crossValidate(regression, d, cv).then((done) => done.score ?? done.rmse, (error) => error.code);
      check(`groups, ${name}, on ${design}: written, and given back in cv`, !failed && JSON.stringify(r.cv.groups) === JSON.stringify(ArrayBuffer.isView(given) ? Array.from(given) : given) && !r.notes.length && JSON.stringify(r.recipe) === text && Object.is(await tried(r.cv), await tried({ ...options, groups: given })), failed ? said(failed) : JSON.stringify([r.cv.groups, r.notes]));
      if (design !== "fold ids") check("... and the validation of the opened one makes the same recipe", failed === null && JSON.stringify(pw.recipe({ study: d, window: [1000, 1390], template: regression, validation: r.validation }).validation) === JSON.stringify(r.validation));
    }
  }
  const cut = pw.openRecipe(JSON.stringify(pw.recipe({ study: plain, window: [1000, 1390], template: regression, validation: { method: "venetian", folds: 5, groups: six } })));
  check("... so that folds that cut a group are refused in the opened one too", await pw.crossValidate(cut.template, plain, cut.cv).then(() => false, (error) => error.code === "GROUP_LEAKAGE"));
  check("the names of whole groups stay what they were, also when the validation goes into a recipe once more", numbered.wholeGroups === undefined && numbered.groups.length > 1 && JSON.stringify(pw.recipe({ study, window: [1000, 1390], template: regression, validation: numbered }).validation) === JSON.stringify(numbered));
  check("groups: false is no group", !("groups" in pw.recipe({ study: plain, window: [1000, 1390], template: regression, validation: { foldIds, groups: false } }).validation));
  for (const [what, d, given] of [["true without groups", plain, true], ["labels for other samples", plain, ["a", "b"]], ["a column that is not there", plain, "Vial"]]) {
    const error = errorOf(() => pw.recipe({ study: d, window: [1000, 1390], template: regression, validation: { foldIds, groups: given } }));
    check(`groups, ${what}: refused by recipe()`, error instanceof pw.PatworksError, said(error));
  }
  // JSON leaves a function out without a word, so recipe() says so.
  const largest = (truth, predicted) => Math.max(...truth.map((t, i) => Math.abs(t - predicted[i])));
  for (const [where, given, template = regression] of [
    ["validation.scoring", { validation: { method: "venetian", folds: 5, scoring: largest } }],
    ["validation.scoring", { validation: { scoring: () => 1 } }, classes],
    ["validation.onProgress", { validation: { method: "venetian", folds: 5, onProgress() {} } }],
    ["evaluation.metrics[1]", { evaluation: { metrics: ["rmse", largest], weighting: "equal-row" } }],
  ]) {
    const error = errorOf(() => pw.recipe({ study: plain, window: [1000, 1390], template, ...given }));
    check(`a function in ${where} is refused by recipe(), which names it and the way out`, error instanceof pw.PatworksError && error.code === "INVALID_OPTION" && error.details?.option === where && error.message.startsWith(`${where} of recipe() is a function`) && (where !== "validation.scoring" || error.message.includes("selection:")), said(error));
  }
  const told = pw.openRecipe(JSON.stringify(pw.recipe({ study: plain, window: [1000, 1390], template: regression, validation: { method: "venetian", folds: 5, selection: "lowest largest error" } })));
  check("what it does, said in words, is in the file", told.validation.selection === "lowest largest error" && told.notes.length === 0, JSON.stringify(told.notes));
}

// ------------------------------------------------------------ the page's recipes, earlier releases

section("Recipes of the page and of earlier releases");
{
  // What web/app.js (currentRecipe, describeBatches, withConfirmation) and
  // web/classify.js add to pw.recipe().
  const ranges = [[1000, 1090], [1150, 1390]];
  const recipe = pw.recipe({ study, window: [1000, 1390], template: pw.pipeline(pw.step("RangeSelector", { ranges }), pw.snv(), pw.pls({ components: 2 })), validation: { foldIds: data.y.map((_, i) => 1 + (Math.floor(i / 6) % 3)), selection: "lowest RMSECV, 1-10 LV" } });
  recipe.study = { name: "a file", files: ["a.csv", "b.csv"] };
  recipe.selection.split = { method: "kennard-stone", testIds: ["r1", "r2"], options: { count: 2 } };
  recipe.selection.excluded = [{ id: "r3", reason: "<img src=x onerror=alert(1)>" }];
  recipe.selection.excludedPrediction = "new samples, by the model fitted on the other calibration rows";
  recipe.input.excludedRanges = [[1100, 1140]];
  recipe.validation = { ...recipe.validation, split: "whole-batches", design: "kfold", designFolds: 3, designSeed: 0, groupColumn: "Lot", batches: 6, batchSource: "column", unit: "batch", batchesSplit: 0, reason: "a reason" };
  recipe.evaluation = { ...recipe.evaluation, weighting: "equal-batch" };
  recipe.confirmation = { blind: true, testResultsShown: true, exposures: [{ at: "2026-12-23T10:00:00Z", how: "opened", model: "PLS 2" }] };
  const text = JSON.stringify(recipe);
  const r = pw.openRecipe(text);
  check("a page recipe with batches, exclusions, a split and a blind-mode log: every field kept", JSON.stringify(r.recipe) === text && same([r.window, r.excludedRanges, r.excluded, r.study.files], [[1000, 1390], [[1100, 1140]], recipe.selection.excluded, ["a.csv", "b.csv"]]) && same(r.cv, { foldIds: recipe.validation.foldIds }), JSON.stringify(r.notes));
  check("... its one note: the author had seen the test results", same(r.notes, ["Its author had seen the test results."]), JSON.stringify(r.notes));
  const other = structuredClone(recipe);
  other.input.excludedRanges = [[1200, 1300]];
  const open = pw.openRecipe(typed([{ op: "RangeSelector", version: 1, Start: null, End: 1300, PositionUnits: "auto", Ranges: [], Axis: null }, { op: "pls1", version: 1, components: 2, center: true, scale: false }], { input: { window: { from: 1000, to: 1390 }, excludedRanges: [] } }));
  check("a RangeSelector without a start, and nothing excluded: no such note", !open.notes.some((note) => note.startsWith("input.excludedRanges")), JSON.stringify(open.notes));
  check("excluded ranges that the RangeSelector keeps: a note, and the steps run", pw.openRecipe(JSON.stringify(other)).notes.some((note) => note.startsWith("input.excludedRanges")));
  const classes = pw.recipe({ study, window: [1000, 1390], template: pw.pipeline(pw.plsda({ components: 2 })) });
  classes.classDefinition = { token: "t:1.5", from: "y", unit: "", cuts: [1.5], classes: [{ name: "low", low: null, high: 1.5 }, { name: "high", low: 1.5, high: null }], rule: "low < cut <= high" };
  const c = pw.openRecipe(JSON.stringify(classes));
  check("a class recipe: the classes, their order and definition", same(c.classes, { name: "class", order: ["a", "b"], definition: classes.classDefinition }) && r.classes === null && !c.notes.length, JSON.stringify([c.classes, c.notes]));

  let views = 0;
  for (const old of json("tools/fixtures/old_recipes.json")) {
    try {
      const opened = pw.openRecipe(old.recipe);
      const fitted = await opened.template.fit(study);
      const predicted = outputs(await fitted.predict(study));
      const apart = predicted.reduce((w, v, i) => (typeof v === "number" ? Math.max(w, Math.abs(v - old.predicted[i])) : v === old.predicted[i] ? w : Infinity), 0);
      // The engine is compiled code that may be rebuilt: 1e-9 of predictions of order 1.
      check(`${old.releases.join(", ")}: ${old.name}, largest difference ${apart}`, apart <= 1e-9 && opened.filled.length === (old.name === "sport" ? 1 : 0), JSON.stringify(opened.filled));
      if (old.name === "sport") views = opened.filled;
      fitted.dispose();
    } catch (error) {
      check(`${old.releases.join(", ")}: ${old.name}`, false, said(error));
    }
  }
  check(`the views of sport() that an old recipe holds as typed: what was filled in is named`, /^Step 1 \(SPORT\), view 1, step 1 \(SavGol\): Derivative 0, PaddingMode "nearest", Dimension 2$/.test(views[0]), JSON.stringify(views));
}

// ------------------------------------------------------------ refusals

section("What is refused");
const snv = { op: "SNV", version: 1 };
const sg = { op: "SavGol", version: 1, Window: 9, PolyOrder: 2, Derivative: 0, PaddingMode: "nearest", Dimension: 2 };
{
  // PATworks' recipesAreSavedAndLoaded (AppPreprocessingTest.m), with a model.
  const r = pw.openRecipe(write(pw.pipeline(pw.snv(), pw.savgol({ window: 9, polyOrder: 2 }), pw.pls({ components: 2 }))));
  check("SNV and SavGol of 9 points, saved and loaded", same(r.template.describe().map((s) => [s.op, s.Window]), [["snv", null], ["SavGol", 9], ["pls1", null]]), JSON.stringify(r.template.describe()));
  refused("no steps", typed([]), "RECIPE_EMPTY");
  refused("the field steps missing", '{"schema":"patworks.recipe","version":1}', "RECIPE_EMPTY");
  refused("another file", '{"something":1}', "RECIPE_FILE", /its schema is null/);
  refused("no JSON", "PATworks", "RECIPE_FILE", /not JSON/);
  refused("nothing", "", "RECIPE_FILE", /not JSON/);
  refused("a byte order mark", "\ufeff" + typed([PLS]), "RECIPE_FILE", /not JSON/);
  refused("an object, not its text", JSON.parse(typed([PLS])), "RECIPE_FILE", /takes the text/);
  refused("a list", "[]", "RECIPE_FILE");
  refused("a saved analysis", '{"schema":"patworks.analysis","version":4}', "RECIPE_FILE", /saved analysis/);
  refused("a newer version", '{"schema":"patworks.recipe","version":2,"steps":7}', "RECIPE_VERSION", /version 2/);
  refused("a version in words", '{"schema":"patworks.recipe","version":"1"}', "RECIPE_FILE");
  refused("a feature it does not know", typed([PLS], { requires: ["new thing"] }), "RECIPE_VERSION", /new thing/);
  refused("requires that is no list", typed([PLS], { requires: "x" }), "RECIPE_FILE");
  refused("steps that are no list", typed({ 0: PLS, length: 1 }), "RECIPE_FILE");
  refused("no model at the end", typed([snv, sg]), "RECIPE_TYPE", /must end with a model/);
  refused("two models", typed([PLS, PLS]), "RECIPE_TYPE");
  refused("steps after the model", typed([PLS, snv]), "RECIPE_TYPE");
  for (const step of [null, "SNV", 3, [], {}, { op: 5 }]) refused(`a step that is ${JSON.stringify(step)}`, typed([step, PLS]), "RECIPE_STEP", /not a step/);
  for (const op of ["Evil", "__proto__", "constructor", "hasOwnProperty", "toString", "", "patworks.preprocessing.Evil"]) refused(`the step ${JSON.stringify(op)}`, typed([{ op, version: 1 }, PLS]), "RECIPE_STEP");
  for (const op of ["TSNE", "patworks.decomposition.TSNE"]) {
    const map = refused(`${op} as a step, and why`, typed([{ op, version: 1, numComponents: 2 }, PLS]), "RECIPE_STEP", /Step 1 \(.*TSNE\): t-SNE is no step of a pipeline: it cannot place new samples on its map\..*pw\.umap\(\)/);
    check("... with the code of pipeline()", map?.details?.reason === "UNSUPPORTED_PIPELINE" && map.details.step === 0, JSON.stringify(map?.details));
  }
  refused("... in a branch of a composite too", typed([{ op: "FeatureUnion", version: 1, branches: [{ name: "map", steps: [{ op: "TSNE", version: 1 }] }] }, PLS]), "RECIPE_STEP", /Branch "map": t-SNE is no step/);
  for (const op of ["constructor", "toString", "Evil"]) refused(`the model ${op}`, typed([{ op, components: 2 }]), "RECIPE_TYPE");
  const e = refused("an option the engine refuses, with its words and code", typed([{ ...sg, Window: 8 }, PLS]), "RECIPE_STEP", /Step 1 \(SavGol\).*odd/i);
  check("... which step, and the engine's code", e?.details?.step === 0 && e.details.reason === "INVALID_STEP", JSON.stringify(e?.details));
  const pair = refused("a step and a model that are no pipeline", write(pw.pipeline(pw.oplsFilter(), pw.pls({ components: 2 }))).replace(/\{"op":"pls1"[^}]*\}/, JSON.stringify(pw.pipeline(pw.simca()).describe()[0])), "RECIPE_STEP", /cannot be one pipeline: OPLSFilter is not available in simca\(\)/);
  check("... with the code of pipeline()", pair?.details?.reason === "UNSUPPORTED_PIPELINE", JSON.stringify(pair?.details));
}

section("Refused: a step that would not run as the file says");
{
  const e = refused("an option left out", typed([{ op: "SavGol", version: 1, Window: 9, PolyOrder: 2 }, PLS]), "RECIPE_NOT_EXACT", /does not give Derivative, which would be 0/);
  check("... with the step written out, which opens", same(e?.details?.resolved, sg) && pw.openRecipe(typed([e.details.resolved, PLS])).template.steps.length === 2);
  refused("an option in another spelling", typed([{ op: "SavGol", version: 1, window: 9, PolyOrder: 2, Derivative: 0, PaddingMode: "nearest", Dimension: 2 }, PLS]), "RECIPE_NOT_EXACT", /writes "window" for Window/);
  refused("an option in two spellings", typed([{ ...sg, window: 11 }, PLS]), "RECIPE_NOT_EXACT");
  refused("an option unknown", typed([{ ...sg, Lambda: 3 }, PLS]), "RECIPE_STEP");
  refused("an option null", typed([{ op: "AsLS", version: 1, Lambda: null, Asymmetry: 0.01, MaxIterations: 100, MaxIterationsAfterWarmStart: 20, Solver: "banded" }, PLS]), "RECIPE_NOT_EXACT");
  refused("a number too large for JSON.parse", typed([{ op: "AsLS", version: 1, Lambda: 777, Asymmetry: 0.01, MaxIterations: 100, MaxIterationsAfterWarmStart: 20, Solver: "banded" }, PLS]).replace("777", "1e999"), "RECIPE_NOT_EXACT", /Lambda is Infinity in the file/);
  refused("another version of a step", typed([{ ...sg, version: 9 }, PLS]), "RECIPE_NOT_EXACT", /version is 9/);
  refused("snv() of version 9", typed([{ op: "snv", version: 9, ddof: 0 }, PLS]), "RECIPE_NOT_EXACT");
  refused("snv() with an option", typed([{ op: "snv", version: 1, ddof: 0, step: "MSC" }, PLS]), "RECIPE_NOT_EXACT");
  refused("SNV that names MSC inside", typed([{ op: "SNV", version: 1, step: "MSC" }, PLS]), "RECIPE_NOT_EXACT", /"SNV" in the file and "MSC"/);
  refused("another name of a step", typed([{ ...sg, op: "SG" }, PLS]), "RECIPE_NOT_EXACT");
  check("keys in another order open", pw.openRecipe(typed([Object.fromEntries(Object.entries(sg).reverse()), Object.fromEntries(Object.entries(PLS).reverse())])).filled.length === 0);

  // Every field of every model: missing, null, of another type, and one more.
  // pls() and plsda() leave these out at their defaults, and cls() and pacls()
  // write pureSpectra when it is given, so a recipe without one of them is a
  // recipe of its own.
  const DEFAULTS = { pls1: ["algorithm", "missingX", "maxIterations", "tolerance", "storeCovariance"], plsda: ["missingX", "maxIterations", "tolerance", "storeCovariance"], cls: ["pureSpectra"], pacls: ["pureSpectra"] };
  const open = [];
  let tried = 0;
  for (const [op, make] of Object.entries(LAST)) {
    for (const model of make()) {
      const step = JSON.parse(JSON.stringify(pw.pipeline(model).describe()[0]));
      for (const key of Object.keys(step)) {
        const without = { ...step };
        delete without[key];
        const wrong = [["missing", without], ["null", { ...step, [key]: null }], ["a list", { ...step, [key]: [{}] }], ["another type", { ...step, [key]: typeof step[key] === "string" ? 7 : "7" }]];
        for (const [how, edited] of wrong) {
          if (step[key] === null && how === "null") continue;
          tried++;
          if (how === "missing" && DEFAULTS[op]?.includes(key)) continue;
          // A number for "auto" is a value like another: it opens to that number.
          const error = errorOf(() => {
            if (how === "another type" && sorted(pw.openRecipe(typed([edited])).template.describe()) === sorted([edited])) throw Object.assign(new Error(), { code: "RECIPE_AS_WRITTEN" });
            pw.openRecipe(typed([edited]));
          });
          if (!error?.code?.startsWith("RECIPE_")) open.push(`${op}.${key} ${how}: ${said(error)}`);
        }
      }
      for (const extra of [{ code: "alert(1)" }, { step: "mlr" }]) {
        tried++;
        const error = errorOf(() => pw.openRecipe(typed([{ ...step, ...extra }])));
        if (!error?.code?.startsWith("RECIPE_")) open.push(`${op} with ${JSON.stringify(extra)}: ${said(error)}`);
      }
    }
  }
  check(`${tried} models with a field missing, null, of another type or too many`, tried > 300 && !open.length, open.slice(0, 8).join("\n         "));
}

section("Refused: views of sport()");
{
  const sport = (...views) => typed([{ op: "SPORT", version: 1, views, components: views.map(() => 1) }]);
  const old = pw.openRecipe(sport([{ op: "SavGol", version: 1, window: 9, polyOrder: 2 }], [{ op: "SG", version: 1, Window: 9, PolyOrder: 2 }], []));
  check("steps as typed, before views were resolved, open with what was filled in", old.filled.length === 2 && same(old.template.describe()[0].views, [[sg], [sg], []]), JSON.stringify(old.filled));
  check("sport() describes its views with every option", same(pw.pipeline(pw.sport({ views: [[pw.savgol({ window: 9, polyOrder: 2 })], []], components: [1, 1] })).describe()[0].views, [[sg], []]));
  refused("a step that names another", sport([{ op: "SNV", version: 1, step: "MSC" }]), "RECIPE_NOT_EXACT");
  refused("a version 9", sport([{ op: "SNV", version: 9 }]), "RECIPE_NOT_EXACT");
  refused("no version", sport([{ op: "SNV" }]), "RECIPE_NOT_EXACT");
  refused("snv() with an option", sport([{ op: "snv", version: 1, ddof: 0, step: "MSC" }]), "RECIPE_NOT_EXACT");
  refused("an option null", sport([{ op: "AsLS", version: 1, Lambda: null }]), "RECIPE_NOT_EXACT");
  refused("an option in two spellings", sport([{ op: "SavGol", version: 1, Window: 9, window: 11, PolyOrder: 2 }]), "RECIPE_NOT_EXACT");
  refused("a step the engine does not know", sport([{ op: "Evil", version: 1 }]), "RECIPE_STEP");
  refused("a t-SNE map, and why", sport([{ op: "TSNE", version: 1 }]), "RECIPE_STEP", /t-SNE is no step of a sport\(\) view: it cannot place new samples/);
  refused("a view that is no list", sport("SNV"), "RECIPE_STEP");
  refused("a view null", sport(null), "RECIPE_NOT_EXACT");
}

section("Refused: folds and other fields that decide what a model gets");
{
  const validation = { role: "calibration", rows: 40, method: "venetian", folds: 5, blockSize: 1, seed: 0 };
  const wrong = (what, change, code = "RECIPE_FILE", words = null) => refused(what, typed([PLS], { validation: { ...validation, ...change } }), code, words);
  wrong("no count of rows", { rows: undefined });
  wrong("5.5 folds", { folds: 5.5 });
  wrong("a method in capitals", { method: "VENETIAN" }, "RECIPE_FILE");
  wrong("folds of leave one out other than the rows", { method: "loo", folds: 5 }, "RECIPE_NOT_EXACT");
  wrong("the number of folds left out", { folds: undefined }, "RECIPE_NOT_EXACT");
  wrong("more folds than rows", { folds: 50 });
  wrong("fold ids of fewer rows", { method: "foldIds", foldIds: [1, 2, 3] });
  wrong("fold ids that are texts", { method: "foldIds", foldIds: ["1"] });
  wrong("weights of fewer rows", { weights: [1, 2] }, "RECIPE_FILE", /one weight per sample \(40\)/);
  wrong("splits that are no splits", { splits: [{ trainIndices: [99], testIndices: [0] }] });
  // Settings of folds that name no way to make them: crossValidate would run its default instead.
  for (const [key, value] of Object.entries({ folds: 10, blockSize: 2, seed: 3, weights: Array(40).fill(1), sampleWeights: Array(40).fill(1), scoring: "mae", aggregation: "mean-fold", groups: ["a", "b"] })) {
    refused(`${key} without a method`, typed([PLS], { validation: { role: "calibration", rows: 40, [key]: value } }), "RECIPE_FILE", new RegExp(`gives ${key} but no method`));
  }
  for (const [what, more] of [["rows alone", { validation: { role: "calibration", rows: 40, selection: "by hand" } }], ["no validation", {}]]) {
    const r = pw.openRecipe(typed([PLS], more));
    check(`${what}: no folds, and a note that says so`, r.cv === null && r.notes.some((note) => note.startsWith("It records no folds")), JSON.stringify(r.notes));
  }
  wrong("whole groups of too few samples", { wholeGroups: ["a", "b"] }, "RECIPE_FILE", /one label per sample \(40\)/);
  wrong("whole groups that are no labels", { wholeGroups: { a: 1 } }, "RECIPE_FILE", /wholeGroups of a recipe must be true, the name of a column/);
  const both = pw.openRecipe(typed([PLS], { validation: { ...validation, splits: [{ trainIndices: [0, 1], testIndices: [2] }] } }));
  check("splits beside a method and its folds: the splits, and a note that names the others", same(both.cv, { splits: [{ trainIndices: [0, 1], testIndices: [2] }] }) && both.notes.some((note) => note.includes("method, folds, blockSize, seed, which are not")), JSON.stringify(both.notes));
  for (const window of [null, 5, {}, { from: 1 }, { from: "1", to: 2 }, { from: null, to: 2 }]) refused(`the window ${JSON.stringify(window)}`, typed([PLS], { input: { window } }), "RECIPE_FILE", /input\.window/);
  refused("excluded ranges that are no pairs", typed([PLS], { input: { excludedRanges: [[1]] } }), "RECIPE_FILE");
  refused("excluded samples that are no list", typed([PLS], { selection: { excluded: "r1" } }), "RECIPE_FILE");
  for (const entry of [{}, { reason: "x" }, { id: null }, { id: 5, reason: "x" }, "r1"]) refused(`the excluded sample ${JSON.stringify(entry)}`, typed([PLS], { selection: { excluded: [{ id: "r1", reason: "x" }, entry] } }), "RECIPE_FILE", /selection\.excluded\[\]/);
  check("an excluded sample without a reason opens", same(pw.openRecipe(typed([PLS], { selection: { excluded: [{ id: "r1" }] } })).excluded, [{ id: "r1" }]));
  refused("an axis unit that is no text", typed([PLS], { input: { axisUnit: 5 } }), "RECIPE_FILE");
  refused("variables by samples", typed([PLS], { input: { orientation: "variables_by_samples" } }), "RECIPE_FILE");
  refused("classes in no order", typed([{ op: "plsda", version: 1, components: 2, scale: false, algorithm: 1 }], { input: { classes: { name: "c", order: "ab" } } }), "RECIPE_FILE");
}

section("Limits, keys and texts");
{
  refused("a key given twice", typed([PLS]).replace('"components":2', '"components":5,"components":2'), "RECIPE_FILE", /"components" twice/);
  refused("... in another spelling of the same letters", typed([PLS]).replace('"components":2', '"\\u0063omponents":5,"components":2'), "RECIPE_FILE", /twice/);
  refused("... anywhere", typed([PLS], { study: { name: "a" } }).replace('"name":"a"', '"name":"a","name":"b"'), "RECIPE_FILE", /twice/);
  check("the same key in two objects, and in a text, opens", pw.openRecipe(typed([snv, sg, PLS], { study: { name: '{"op":1,"op":2} \\" [[[' } })).study.name.startsWith("{"));
  for (const key of ["__proto__", "constructor", "prototype", "\\u005f_proto__"]) refused(`the key ${key}`, typed([PLS]).replace('"components":2', `"components":2,"${key}":{"polluted":1}`), "RECIPE_FILE", /holds the key/);
  check("nothing was added to every object", {}.polluted === undefined && Object.keys(Object.prototype).length === 0);
  const timed = (what, text, words) => {
    const start = performance.now();
    refused(what, text, "RECIPE_FILE", words);
    const ms = performance.now() - start;
    check(`... in ${ms.toFixed(0)} ms (limit 2000)`, ms < 2000);
  };
  timed("100,000 levels of lists", "[".repeat(1e5) + "]".repeat(1e5), /64 levels/);
  timed("65 levels inside a field", typed([PLS], { study: { name: JSON.parse("[".repeat(63) + "]".repeat(63)) } }), /64 levels/);
  timed("5 million values", `[${"0,".repeat(5e6)}0]`, /2,000,000 values/);
  timed("21 million characters", " ".repeat(21e6), /20,000,000 characters/);
  timed("19 million characters of quotes", '"'.repeat(19e6), /not JSON/);
  timed("a step with 1.4 million options", typed([{ op: "SNV", version: 1, ...Object.fromEntries(Array.from({ length: 1.4e6 }, (_, i) => [`k${i}`, 1])) }, PLS]), /10,000 fields in one object/);
  timed("4 million characters of backslashes in a key", `{"${"\\\\".repeat(2e6)}":`, /not JSON/);
  // Long lists open in a time that grows with their length, not with its square.
  const long = (what, text, right) => {
    const start = performance.now();
    let r = null;
    const error = errorOf(() => (r = pw.openRecipe(text)));
    const ms = performance.now() - start;
    check(`${what}: opens in ${ms.toFixed(0)} ms (limit 2000)`, r !== null && right(r) && ms < 2000, said(error));
  };
  const count = (length, value = (i) => i) => Array.from({ length }, (_, i) => value(i));
  const kept = { op: "RangeSelector", version: 1, Start: null, End: null, PositionUnits: "auto", Ranges: count(40000, (i) => [2 * i, 2 * i + 0.5]), Axis: null };
  const between = (more = []) => typed([kept, PLS], { input: { window: { from: 0, to: 79998.5 }, excludedRanges: [...count(39999, (i) => [2 * i + 0.9, 2 * i + 1.1]), ...more] } });
  const apart = (r) => r.notes.some((note) => note.startsWith("input.excludedRanges"));
  long("40,000 ranges kept and 39,999 excluded", between(), (r) => !apart(r));
  long("... and one more, that is kept", between([[4000.1, 4000.2]]), apart);
  long("100,000 band features", typed([{ op: "SpectralBandFeatures", version: 1, Bands: count(1e5, (i) => [i, i + 0.5]), BandNames: count(1e5, (i) => `B${i}`), Measures: ["area"], BaselineCorrection: true }, PLS]), (r) => r.recipe.steps[0].Bands.length === 1e5);
  long("a split of 200,000 training and 200,000 gap rows", typed([PLS], { validation: { rows: 1e6, splits: [{ trainIndices: count(2e5), testIndices: [999999], gapIndices: count(2e5, (i) => i + 5e5) }] } }), (r) => r.cv.splits[0].gapIndices.length === 2e5);
  refused("a gap row that is also a training row", typed([PLS], { validation: { rows: 40, splits: [{ trainIndices: [0, 1], testIndices: [2], gapIndices: [3, 1] }] } }), "RECIPE_FILE", /Gap rows overlap/);
  long("fold ids of 400,000 rows", typed([PLS], { validation: { rows: 4e5, method: "foldIds", folds: 2, blockSize: 1, seed: 0, foldIds: count(4e5, (i) => i % 2) } }), (r) => r.cv.foldIds.length === 4e5);
  refused("51 steps", typed([...Array(50).fill(snv), PLS]), "RECIPE_FILE", /at most 50 steps/);
  const union = pw.pipeline(pw.featureUnion([["a", pw.snv()]]), pw.pls({ components: 2 })).describe();
  const [branch] = union[0].Branches;
  const composite = (Branches) => typed([{ ...union[0], Branches }, PLS]);
  timed("100,000 branches", composite(Array.from({ length: 1e5 }, (_, i) => ({ ...branch, name: `b${i}` }))), /at most 50 steps, branches or views/);
  timed("100,000 steps in a branch", composite([{ ...branch, steps: Array(1e5).fill(branch.steps[0]) }]), /at most 50/);
  timed("100,000 views of sport()", typed([{ op: "SPORT", version: 1, views: Array(1e5).fill([]), components: Array(1e5).fill(1) }]), /at most 50/);
  check("a composite as the engine writes it opens", pw.openRecipe(composite([branch])).template.steps.length === 2);
  const text = '<img src=x onerror=alert(1)>"\u2028\ud800';
  const r = pw.openRecipe(typed([PLS], { study: { name: text }, input: { response: text }, validation: { reason: text }, [text]: text, script: "import('https://example.org/x.js')" }));
  check("HTML and broken characters in texts come back as texts", r.study.name === text && r.recipe.input.response === text && r.validation.reason === text);
  check("a field it does not know, script too, is named and not used", r.recipe.script === undefined && r.recipe[text] === undefined && r.notes.some((note) => note.startsWith("Not used") && note.includes("script")), JSON.stringify(r.notes));
  const many = pw.openRecipe(typed([PLS], Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`.repeat(20), 1]))));
  check("5000 such fields give one short note", many.notes.at(-1).length < 2000 && / and 4980 more/.test(many.notes.at(-1)));
  const lies = pw.openRecipe(typed([PLS], { api: "x", engine: 5, evaluation: 7, study: { sha256: "<b>" } }));
  check("wrong values of fields that only inform are left out and named", lies.recipe.engine === undefined && same(lies.study, {}) && ["api", "engine", "evaluation", "study.sha256"].every((name) => lies.notes.at(-1).includes(name)), JSON.stringify(lies.notes));
  check("a recipe without a window says so", lies.window === null && lies.notes.some((note) => note.startsWith("It names no window")));
  const stored = pw.openRecipe(write(pw.pipeline(pw.epo({ xExternal: data.external }), pw.msc({ reference: Array.from(study.X.subarray(0, 40)) }), pw.pls({ components: 2 }))));
  const library = pw.openRecipe(write(pw.pipeline(pw.cls({ pureSpectra: data.pure, component: 0 }))));
  check("spectra stored in steps are listed, each with a note", same(stored.stored.map((s) => [s.step, s.op, s.option, s.spectra]), [[0, "EPO", "XExternal", data.external.length], [1, "MSC", "Reference", 1]]) && stored.notes.length === 2 && same(library.stored, [{ step: 0, op: "cls", option: "pureSpectra", spectra: data.pure.length }]), JSON.stringify([stored.stored, stored.notes]));
  check("an option of openRecipe that does not exist is refused", errorOf(() => pw.openRecipe(typed([PLS]), { trust: true }))?.code === "INVALID_OPTION" && errorOf(() => pw.openRecipe(typed([PLS]), { fittedSelectors: "yes" }))?.code === "INVALID_OPTION");
}

// ------------------------------------------------------------ random edits

section("Random edits of valid recipes");
{
  let seed = 11;
  const random = (count) => (seed = (seed * 48271) % 2147483647) % count;
  const VALUES = [null, 0, -1, 0.5, 3, 1e9, 1e308, 2 ** 53, "", "x", "median", [], {}, true, false, [[1, 2]], "<img src=x onerror=alert(1)>", { $matrix: 0 }];
  const EXTRA = ["step", "Lambda", "zz", "toString", "op2", "components", "Window", "augmenter", "kind", "views", "missingX"];
  /** Taken away, these mean the default: see DEFAULTS above. */
  const NAMED = ["pls1 algorithm", "pls1 missingX", "pls1 maxIterations", "pls1 storeCovariance", "plsda missingX", "cls pureSpectra", "pacls pureSpectra"];
  const count = { refused: 0, opened: 0 };
  const faults = new Set();
  const exceptions = new Set();
  let slowest = 0;
  for (let k = 0; k < 10000; k++) {
    const recipe = JSON.parse(texts[random(texts.length)]);
    const top = recipe.steps[random(recipe.steps.length)];
    // Half of the edits of a composite or of sport() are made inside it.
    const inner = random(2) ? [] : [...(top.views ?? []).flat(), ...(top.Branches ?? top.branches ?? []).flatMap((b) => Object.values(b ?? {}).flat()).filter((s) => s?.op)];
    const step = inner.length ? inner[random(inner.length)] : top;
    const keys = Object.keys(step);
    const key = keys[random(keys.length)];
    const how = ["missing", "value", "extra"][random(3)];
    let name = `${step.op} ${key}`;
    if (how === "missing") delete step[key];
    else if (how === "value") step[key] = VALUES[random(VALUES.length)];
    else {
      const extra = EXTRA[random(EXTRA.length)];
      if (Object.hasOwn(step, extra)) continue;
      step[extra] = VALUES[random(VALUES.length)];
      name = `${step.op} ${extra}`;
    }
    const start = performance.now();
    let opened = null;
    let error = null;
    try {
      opened = pw.openRecipe(JSON.stringify(recipe));
    } catch (e) {
      error = e;
    }
    slowest = Math.max(slowest, performance.now() - start);
    if (error) {
      count.refused++;
      if (!(error instanceof pw.PatworksError) || !Object.hasOwn(IDS, error.code) || !error.message.endsWith(`(${error.details.id})`)) faults.add(`${name} ${how}: ${said(error)}`);
      continue;
    }
    count.opened++;
    // Inside a view, options left out are filled in and named.
    const view = inner.length && top.op === "SPORT";
    if (how === "extra") faults.add(`${name}: added, and it opened`);
    else if (how === "missing" && view && opened.filled.some((text) => text.includes(key))) exceptions.add("options of a step in a view of sport(), named in `filled`");
    else if (how === "missing" && NAMED.includes(name)) exceptions.add(name);
    else if (how === "missing") faults.add(`${name}: taken away, and it opened`);
    if (how !== "missing" && !opened.filled.length && sorted(opened.template.describe()) !== sorted(recipe.steps)) faults.add(`${name} ${how}: the pipeline is not what the file says`);
  }
  check(`${count.refused} refused with a recipe's code and id, ${count.opened} opened to what the file says`, count.refused > 7000 && count.opened > 100 && !faults.size, [...faults].slice(0, 12).join("\n         "));
  console.log(`         taken away and yet opened, as declared: ${[...exceptions].sort().join("; ")}`);
  check(`the slowest took ${slowest.toFixed(1)} ms (limit 1000)`, slowest < 1000);
  // Any character of the text changed, taken away or doubled: an error of a recipe, or a recipe.
  const text = write(pw.pipeline(pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), pw.pls({ components: 2 })));
  const loose = new Set();
  let still = 0;
  for (let i = 0; i < text.length; i++) {
    for (const edited of [text.slice(0, i) + text.slice(i + 1), text.slice(0, i) + text[i] + text.slice(i), `${text.slice(0, i)}${"0\"{[,:]}\\ "[random(10)]}${text.slice(i + 1)}`, text.slice(0, i)]) {
      const error = errorOf(() => {
        const r = pw.openRecipe(edited);
        still++;
        if (sorted(r.template.describe()) !== sorted(JSON.parse(edited).steps)) loose.add(edited.slice(Math.max(0, i - 20), i + 20));
      });
      if (error && !Object.hasOwn(IDS, error.code)) loose.add(`${said(error)} at ${text.slice(Math.max(0, i - 20), i + 20)}`);
    }
  }
  check(`${text.length * 4} texts with one character wrong or cut short: ${still} open to what they say, the others are refused`, still > 50 && !loose.size, [...loose].slice(0, 6).join("\n         "));

  // Control: these comparisons see a changed option. The pipeline of a recipe
  // with one option altered is not the pipeline of the file.
  const altered = JSON.parse(text);
  altered.steps[0].Window = 9;
  const [a, b] = await Promise.all([text, JSON.stringify(altered)].map(async (t) => outputs(await (await pw.openRecipe(t).template.fit(study)).predict(study))));
  check("control: a window of 9 points for 7 changes the description and the predictions", !equalBits(a, b) && sorted(pw.openRecipe(text).template.describe()) !== sorted(altered.steps));
}

console.log(failures ? `\n${failures} failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
