#!/usr/bin/env node
// Leading steps that treat every spectrum by itself run once per validation,
// not once per fold (leadingSteps in web/contract.js, SplitChain in the
// engine), and no digit, word or call changes with it:
//
// 1. which steps are taken out of the folds: each gives a spectrum the same
//    digits whatever the other spectra are; and every step that does not is
//    left in, also behind one that is taken out, and in a composite;
// 2. crossValidate, over folds and over splits, against every fold fitted and
//    predicted by hand, bit for bit: every step alone and behind a smoother,
//    for the models of the engine's loops and those refitted in JavaScript,
//    ensembles, groups and gaps;
// 3. how often a smoother runs in every route that refits, counted by the
//    engine (rowsSmoothed);
// 4. what fails says the same as a fit by hand of the fold, a candidate that
//    fails fails alone, progress and own functions see what they saw, spectra
//    changed by an own function are smoothed again, and references that are
//    not there stay unread.
//
//   node tools/check_first_steps.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { leadingSteps } from "../web/contract.js";
import { extra } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
await pw.loadExtras();

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}\n`);
const same = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};

// ------------------------------------------------------------ data and steps

const data = JSON.parse(readFileSync(root + "tools/fixtures/contract_data.json", "utf8"));
const n = data.y.length;
const p = data.axis.length;
const { external, pure } = data;
const study = (edit = () => {}, more = {}) => {
  const X = Float64Array.from(data.X.flat());
  const y = Float64Array.from(data.y);
  edit(X, y);
  return new pw.Dataset({
    name: "steps", X, y, axis: Float64Array.from(data.axis), axisName: "x", axisUnit: "nm", responseName: "y", responseUnit: "",
    ids: data.y.map((_, i) => "r" + i), roles: Array(n).fill("calibration"), sourceRows: data.y.map((_, i) => i),
    groups: data.y.map((_, i) => "g" + Math.floor(i / 6)), groupName: "GroupLabels", classes: data.y.map((_, i) => (i % 2 ? "b" : "a")), className: "class", ...more,
  });
};
const full = study();
const gaps = study((X) => data.gaps.forEach(([i, j]) => (X[i * p + j] = NaN)));
/** Three folds of whole groups. */
const foldIds = data.y.map((_, i) => 1 + (Math.floor(i / 6) % 3));
const kfold = await pw.makeSplits(n, { method: "kfold", numFolds: 3, seed: 1 });
const held = await pw.pipeline(pw.pls({ components: 2 })).fit(full);
const lowess = () => pw.lowessSmoother({ span: 0.3 });

/** Taken out of the folds: every spectrum by itself. */
const FIRST = {
  snv: () => pw.snv(), savgol: () => pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), norrisWilliams: () => pw.norrisWilliams(), detrend: () => pw.detrend(), linearBaseline: () => pw.linearBaseline(), vectorNormalize: () => pw.vectorNormalize(), rangeNormalize: () => pw.rangeNormalize(),
  nonNegative: () => pw.nonNegative(), meanFilter: () => pw.meanFilter(), medianFilter: () => pw.medianFilter(), convertIntensity: () => pw.convertIntensity({ inputUnit: "transmittance", outputUnit: "absorbance" }), selectRange: () => pw.selectRange({ start: 1050, end: 1300 }), selectFeatures: () => pw.selectFeatures({ features: [2, 5, 8, 11, 14, 20, 25, 27, 30] }),
  asls: () => pw.asls(), arpls: () => pw.arpls(), airpls: () => pw.airpls(), whittaker: () => pw.whittaker({ lambda: 10 }), "whittaker (gcv for each spectrum)": () => pw.whittaker({ lambda: "gcv" }), rnv: () => pw.rnv(), rubberband: () => pw.rubberband(), hampel: () => pw.hampel(),
  bandNormalize: () => pw.bandNormalize({ start: 1050, end: 1150 }), peakNormalize: () => pw.peakNormalize({ point: 1120 }), subsetSNV: () => pw.subsetSNV(), centeredVectorNormalize: () => pw.centeredVectorNormalize(), constantBaseline: () => pw.constantBaseline(), referenceBaseline: () => pw.referenceBaseline(),
  splineBaseline: () => pw.splineBaseline(), imodpolyBaseline: () => pw.imodpolyBaseline(), snipBaseline: () => pw.snipBaseline(), topHatBaseline: () => pw.topHatBaseline(), gaussianSmoother: () => pw.gaussianSmoother({ sigma: 15 }), lowessSmoother: lowess, psplineSmoother: () => pw.psplineSmoother({ numKnots: 12 }),
  modifiedSincFilter: () => pw.modifiedSincFilter({ window: 9 }), waveletDenoiser: () => pw.waveletDenoiser(), backgroundFit: () => pw.backgroundFit({ background: pure[0] }), "beads (original)": () => pw.beads({ cutoff: 0.05, maxIterations: 5 }), "beads (pcg)": () => pw.beads({ solver: "pcg", cutoff: 0.05, maxIterations: 5 }),
};
/** Left in the folds: they learn from the other spectra, the references or the groups. */
const INSIDE = {
  msc: () => pw.msc(), emsc: () => pw.emsc(), "savgol (along the samples)": () => pw.savgol({ window: 5, polyOrder: 2, dimension: 1 }), standardScale: () => pw.standardScale(), paretoScale: () => pw.paretoScale(), meanCenter: () => pw.meanCenter(), minMaxScale: () => pw.minMaxScale(), vastScale: () => pw.vastScale(),
  poissonScale: () => pw.poissonScale(), blockScale: () => pw.blockScale(), pqn: () => pw.pqn(), 
  eisc: () => pw.eisc(), oplec: () => pw.oplec(), vsn: () => pw.vsn({ numCouples: 20, numIterations: 30 }),
  osc: () => pw.osc(), epo: () => pw.epo({ xExternal: external }), "glsw (grouped)": () => pw.glsw({ mode: "grouped" }), groupCenter: () => pw.groupCenterStep(), "groupCenter (centroid)": () => pw.groupCenterStep({ mode: "centroid" }),
  carsSelector: () => pw.carsSelector({ numIterations: 8, numComponents: 2 }), spaSelector: () => pw.spaSelector({ numVariables: 6 }), pca: () => pw.pca({ numComponents: 4 }),
  featureUnion: () => pw.featureUnion([["spectra", pw.snv()], ["scores", pw.pca({ numComponents: 3 })]]),
};
/** Left there too: a lambda chosen for all spectra (the same one, for these), or a step that changes the variables, holds a model or judges the rows it is fitted on. */
const ALONE = {
  "whittaker (gcv for all)": () => pw.whittaker({ lambda: "gcv", lambdaScope: "calibration" }), "psplineSmoother (gcv for all)": () => pw.psplineSmoother({ numKnots: 12, lambda: "gcv", lambdaScope: "calibration" }),
  fittedImputer: () => pw.fittedImputerStep(), glsw: () => pw.glsw({ xExternal: external }), simcaDerivative: () => pw.simcaDerivative(), spectralBandFeatures: () => pw.spectralBandFeatures({ bands: [[1050, 1150], [1200, 1300]] }), vipSelector: () => pw.vipSelector(held, { threshold: 0.5 }),
  "columnTransformer of a smoother": () => pw.columnTransformer([["low", lowess(), { start: 1050, end: 1150 }]]), "addNoise": () => pw.augmentation.addNoise(),
};

section("Which steps run once");
{
  const some = data.y.map((_, i) => i).filter((i) => i % 3 !== 1);
  const others = data.y.map((_, i) => i).filter((i) => i % 3 === 1);
  /** Whether the spectra `some` come out alike when they are fitted alone, with all, and only passed through a fit on others. */
  const byItself = async (step) => {
    const transformed = async (rows, by) => (await (await pw.fitSteps([step], by)).transform(rows)).X;
    const part = full.take(some);
    const alone = await transformed(part, part);
    const whole = await transformed(full, full);
    const cols = whole.length / n;
    return same(alone, await transformed(part, full.take(others))) && some.every((row, i) => same(alone.subarray(i * cols, (i + 1) * cols), whole.subarray(row * cols, (row + 1) * cols)));
  };
  const wrong = [];
  for (const [name, make] of Object.entries(FIRST)) if (leadingSteps([make()]) !== 1 || !(await byItself(make()))) wrong.push(name);
  check(`${Object.keys(FIRST).length} steps give a spectrum the same digits whatever stands beside it, and run once`, !wrong.length, wrong.join(", "));
  wrong.length = 0;
  for (const [name, make] of Object.entries(INSIDE)) if (leadingSteps([make()]) || leadingSteps([lowess(), make(), pw.snv()]) !== 1 || (await outcome(() => byItself(make()))).value) wrong.push(name); // (fitSteps refuses those that learn from the references.)
  check(`${Object.keys(INSIDE).length} steps that learn from the other spectra, the references or the groups do not, and stay in the folds, with all that follow`, !wrong.length, wrong.join(", "));
  wrong.length = 0;
  for (const [name, make] of Object.entries(ALONE)) if (leadingSteps([make()]) || leadingSteps([lowess(), make(), pw.snv()]) !== 1) wrong.push(name);
  check(`${Object.keys(ALONE).length} steps that choose for all spectra, change the variables, hold a model or judge the rows they are fitted on stay in the folds too`, !wrong.length, wrong.join(", "));
  const cut = [pw.selectRange({ start: 1050, end: 1300 }), pw.meanCenter()];
  check("a range is cut first, but not where a later step holds spectra on the variables of the data", leadingSteps(cut) === 1 && leadingSteps([...cut, pw.epo({ xExternal: external })]) === 0 && leadingSteps([pw.snv(), ...cut, pw.epo({ xExternal: external })]) === 1);
}

// ------------------------------------------------------------ digits

const MODELS = {
  pls: () => pw.pls({ components: 2 }), pcr: () => pw.pcr({ components: 2 }), plsda: () => pw.plsda({ components: 2 }), simca: () => pw.simca({ components: 2 }), knn: () => pw.knn({ neighbors: 3 }), knnRegression: () => pw.knnRegression({ neighbors: 3 }),
  cls: () => pw.cls({ algorithm: "ls" }), "cls with a library": () => pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" }), lssvm: () => pw.lssvm(), huberPls: () => pw.huberPls({ components: 2 }),
};
const outputs = (r) => Array.from(r.predictions?.values ?? r.predictions?.labels ?? r.values ?? r.labels);
/** The held-out prediction of every row, each fold fitted by hand. */
const byHand = async (template, d, splits) => {
  const out = Array(d.rows);
  for (const { trainIndices, testIndices } of splits) {
    const fitted = await template.fit(d.take(trainIndices));
    outputs(await fitted.predict(d.take(testIndices))).forEach((v, j) => (out[testIndices[j]] = v));
    fitted.dispose?.();
  }
  return out;
};
const designOf = (ids) => [...new Set(ids)].sort((a, b) => a - b).map((f) => ({ trainIndices: ids.flatMap((v, i) => (v === f ? [] : [i])), testIndices: ids.flatMap((v, i) => (v === f ? [i] : [])) }));
/** crossValidate over folds and over splits against the folds by hand: "same", "refused" by both, or null. */
const compare = async (make, d) => {
  const said = [];
  for (const [options, splits] of [[{ foldIds }, designOf(foldIds)], [{ splits: kfold }, kfold.splits]]) {
    const [hand, cv] = [await outcome(() => byHand(make(), d, splits)), await outcome(async () => outputs(await pw.crossValidate(make(), d, options)))];
    if (hand.error || cv.error) said.push(hand.error && cv.error instanceof pw.PatworksError ? "refused" : null);
    else said.push(same(hand.value, cv.value) ? "same" : null);
  }
  return said.includes(null) ? null : said.includes("refused") ? "refused" : "same";
};
section("Every fold against the same fold by hand, bit for bit");
{
  const { vipSelector, ...others } = ALONE; // (No cross-validation takes a step that holds a model.)
  const steps = { ...FIRST, ...INSIDE, ...others };
  for (const behind of [false, true]) {
    for (const [title, models] of [["the models of the engine's loops", ["pls", "pcr", "plsda"]], ["the models refitted in JavaScript", Object.keys(MODELS).slice(3)]]) {
      const count = { same: 0, refused: 0 };
      const wrong = [];
      for (const [name, step] of Object.entries(steps)) {
        for (const model of models) {
          const got = await compare(() => pw.pipeline(...(behind ? [lowess()] : []), step(), MODELS[model]()), full);
          if (got) count[got]++;
          else wrong.push(`${name} with ${model}`);
        }
      }
      check(`${title}, each step ${behind ? "behind a smoother" : "alone"}: ${count.same} alike, ${count.refused} refused by both`, !wrong.length && count.same > 4 * count.refused, `${count.same} alike; ${wrong.slice(0, 8).join("; ")}`);
    }
  }
  const pairs = [[() => [pw.snv(), lowess()], 0], [() => [lowess()], 1], [() => [lowess(), pw.meanCenter()], 2]];
  const wrong = [];
  for (const [first, k] of pairs) for (const options of [{}, { cvWeighting: true }, { method: "median" }]) if ((await compare(() => pw.predictionEnsemble([pw.pipeline(...first(), pw.pls({ components: 2 })), pw.pipeline(...first(), pw.snv(), pw.pcr({ components: 2 }))], options), full)) !== "same") wrong.push(k);
  if ((await compare(() => pw.predictionEnsemble([pw.pls({ components: 2 }), pw.pipeline(lowess(), pw.pcr({ components: 2 }))]), full)) !== "same") wrong.push("unlike members");
  check("ensembles, whose members begin alike or not", !wrong.length, wrong.join(", "));
  const imputed = await Promise.all([[], [lowess()]].map((more) => compare(() => pw.pipeline(pw.fittedImputerStep(), ...more, pw.pls({ components: 2 })), gaps)));
  check("spectra with gaps, filled in every fold before a smoother", imputed.every((v) => v === "same") && (await compare(() => pw.pipeline(lowess(), pw.fittedImputerStep(), pw.pls({ components: 2 })), gaps)) === "refused");
}

// ------------------------------------------------------------ counts

section("How often a smoother runs");
{
  const pre = () => [lowess(), pw.meanCenter()];
  const pls = (components = 2) => pw.pipeline(...pre(), pw.pls({ components }));
  const splits = { foldIds };
  /** Passes of all n spectra through the smoother. */
  const passes = async (run) => {
    const before = extra.rowsSmoothed();
    await run();
    return (extra.rowsSmoothed() - before) / n;
  };
  const twoPart = () => pw.pipeline(lowess(), pw.osc(), pw.pls({ components: 1 }));
  const grid = (make, refit = false) => pw.gridSearch(({ q }) => make(q), { q: [1, 2, 3, 4] }, full, { ...splits, refit });
  const cases = [
    ["crossValidate, pls()", 1, () => pw.crossValidate(pls(), full, splits)],
    ["crossValidate, plsda()", 1, () => pw.crossValidate(pw.pipeline(...pre(), pw.plsda({ components: 2 })), full, splits)],
    ["crossValidate, knn()", 1, () => pw.crossValidate(pw.pipeline(...pre(), pw.knn({ neighbors: 3 })), full, splits)],
    ["crossValidate, an orthogonal filter", 1, () => pw.crossValidate(twoPart(), full, splits)],
    // (Its RMSEC comes from the whole pipeline fitted on all rows, which then predicts them.)
    ["crossValidate, cls()", 3, () => pw.crossValidate(pw.pipeline(lowess(), pw.cls({ algorithm: "ls" })), full, splits)],
    ["crossValidate over splits", 1, () => pw.crossValidate(pls(), full, { splits: kfold })],
    ["crossValidate, an ensemble of two", 1, () => pw.crossValidate(pw.predictionEnsemble([pls(1), pls(2)]), full, splits)],
    ["gridSearch over 4 component counts", 1, () => grid(pls)],
    ["gridSearch over 4 neighbour counts", 1, () => grid((q) => pw.pipeline(...pre(), pw.knnRegression({ neighbors: q })))],
    ["gridSearch with the refit, a whole pipeline of its own", 2, () => grid(pls, true)],
    ["gridSearch where two smoothers take turns", 2, () => grid((q) => pw.pipeline(q % 2 ? lowess() : pw.gaussianSmoother({ sigma: 15 }), pw.meanCenter(), pw.pls({ components: q })))],
    ["plsPathSearch", 1, () => pw.plsPathSearch([pre()], [1, 2, 3], full, { ...splits, refit: false })],
    ["plsdaPathSearch", 1, () => pw.plsdaPathSearch([pre(), [...pre(), pw.snv()]], [1, 2, 3], full, { ...splits, refit: false })],
    ["permutationTest, 9 shuffles", 1, () => pw.permutationTest(pls(), full, { cv: splits, numPermutations: 9 })],
    ["permutationTest, a filter that learns from the shuffled references", 1, () => pw.permutationTest(twoPart(), full, { cv: splits, numPermutations: 9 })],
    ["permutationTest, a function of the caller's", 1, () => pw.permutationTest(async (d) => (await pw.crossValidate(pls(), d, splits)).rmse, full, { direction: "minimize", numPermutations: 9 })],
    // (Each outer fold refits the chosen pipeline whole: one more pass per fold.)
    ["nestedValidate, 3 outer folds", 4, () => pw.nestedValidate((train, inner) => pw.gridSearch(({ q }) => pls(q), { q: [1, 2] }, train, inner), full, splits)],
    // (Only the last leading steps are kept: each of two runs again in every outer fold, and the refit too.)
    ["nestedValidate, 3 outer folds, where the candidates differ in the smoother", 9, () => pw.nestedValidate((train, inner) => pw.gridSearch(({ span }) => pw.pipeline(pw.lowessSmoother({ span }), pw.meanCenter(), pw.pls({ components: 1 })), { span: [0.2, 0.3] }, train, inner), full, splits)],
    ["intervalPLSSearch", 1, () => pw.intervalPLSSearch(full, { width: 20, components: [1, 2], steps: pre(), ...splits, refit: false })],
    ["mccvOutlierMap, 20 resamples", 1, () => pw.mccvOutlierMap(pls(), full, { numResamples: 20 })],
    ["screenPLS, 2 pipelines", 1, () => pw.screenPLS({ a: [lowess()], b: [pw.snv(), pw.meanCenter()] }, [1, 2], full, { folds: 3, refit: false })],
    ["bootstrapPLS, 50 replicates", 1, () => pw.bootstrapPLS(pls(), full, { numBootstraps: 50 })],
  ];
  for (const [name, expected, run] of cases) {
    const got = await outcome(() => passes(run));
    check(`${name}: ${expected}`, got.value === expected, got.error?.message ?? `${got.value}`);
  }
  const readme = readFileSync(root + "README.md", "utf8").replace(/\s+/g, " ");
  check("README.md says so of candidates that differ, and nowhere that these steps are refitted in every fold", readme.includes("Only the result of the last leading steps is kept") && readme.includes("runs each of them again in every outer fold") && !/refit them on every training fold too\. \*\*Leading/.test(readme));
  const fitted = await pls().fit(full);
  // (One more to pass the spectra through the fitted pipeline.)
  const influence = await passes(() => fitted.regressionInfluence(full, { method: "refit" }));
  check("regressionInfluence, every spectrum left out once: 2", influence === 2, `${influence}`);
}

// ------------------------------------------------------------ failures, functions, blind rows

section("What fails, what is told, and what may change in between");
{
  const words = ({ error }) => (error instanceof pw.PatworksError ? JSON.stringify([error.code, error.details, error.message]) : `not refused ${error ?? ""}`);
  const flat = study((X) => X.fill(1, 9 * p, 10 * p));
  // (With a fit() of its own a template keeps all its steps in the folds: the words without the shortcut.)
  const whole = (template) => Object.create(template, { fit: { value: (...args) => template.fit(...args) } });
  const wrong = [];
  const fails = {
    "a flat spectrum, SNV first": [() => [pw.snv(), lowess()], flat],
    "a flat spectrum, SNV second": [() => [lowess(), pw.snv()], flat],
    "too few variables": [() => [pw.selectFeatures({ features: [1, 2, 3] }), pw.beads()], full],
    "a gap": [() => [lowess(), pw.snv()], gaps],
    "a step of the folds": [() => [lowess(), pw.oplec()], full],
    "values out of range": [() => [lowess(), pw.convertIntensity({ inputUnit: "transmittance", outputUnit: "absorbance" })], study((X) => (X[13 * p + 4] = -1e6))],
  };
  for (const [name, [steps, d]] of Object.entries(fails)) {
    for (const model of ["simca", "knnRegression", "cls", "lssvm"]) {
      const make = () => pw.pipeline(...steps(), MODELS[model]());
      const [now, then] = [words(await outcome(() => pw.crossValidate(make(), d, { foldIds }))), words(await outcome(() => pw.crossValidate(whole(make()), d, { foldIds })))];
      if (now !== then || !then.startsWith("[")) wrong.push(`${name}, ${model}: ${now} for ${then}`);
    }
  }
  check(`${Object.keys(fails).length} failures in 4 models name the fold, the step and the spectrum as with all steps in the folds`, !wrong.length, wrong.slice(0, 4).join("\n         "));

  const told = [];
  const search = await pw.gridSearch(({ q }) => pw.pipeline(...[[lowess(), pw.snv()], [pw.gaussianSmoother({ sigma: 15 })], [lowess()], [pw.gaussianSmoother({ sigma: 15 }), pw.snv()]][q], pw.pls({ components: 2 })), { q: [0, 1, 2, 3] }, flat, { foldIds, refit: false, onProgress: (e) => void told.push(`${e.stage} ${e.done}/${e.total}`) });
  check("in a search a candidate that fails fails alone, and progress counts as before", search.results.map((r) => r.status).join() === "failed,passed,passed,failed" && told.join() === "cross-validation 1/4,cross-validation 2/4,cross-validation 3/4,cross-validation 4/4", told.join());
  const stopped = await outcome(() => pw.gridSearch(({ q }) => pw.pipeline(lowess(), pw.pls({ components: q })), { q: [1, 2] }, full, { foldIds, onProgress: () => { throw new Error("enough"); } }));
  const after = extra.rowsSmoothed();
  await pw.crossValidate(pw.pipeline(lowess(), pw.pls({ components: 1 })), full, { foldIds });
  check("a search that stops in between keeps nothing for the next", stopped.error && (extra.rowsSmoothed() - after) / n === 1);

  // A template with a fit() of its own (as recipe-fit.js makes to see every fold) is asked for it with the rows as they are, or says how it goes on.
  const asked = [];
  const own = (template, more = {}) => Object.create(template, { fit: { value: (d) => (asked.push(d.X[0]), template.fit(d)) }, ...more });
  const going = (template) => own(template, { withSteps: { value: (steps) => going(pw.pipeline(...steps)) } });
  const simca = () => pw.pipeline(lowess(), pw.simca({ components: 2 }));
  const passed = [];
  for (const make of [own, going]) {
    const at = extra.rowsSmoothed();
    passed.push(outputs(await pw.crossValidate(make(simca()), full, { foldIds })), (extra.rowsSmoothed() - at) / n);
  }
  check("a template with a fit() of its own gets the spectra as they are, unless it says how it goes on", same(passed[0], passed[2]) && passed[1] === 3 && passed[3] === 1 && asked.length === 6 && asked.slice(0, 3).every((v) => full.X.includes(v)) && !asked.slice(3).some((v) => full.X.includes(v)), `${passed[1]}, ${passed[3]}, ${asked}`);

  // The same rows by name, with other spectra: from an own function, in place and as a copy.
  const changed = async (d, inPlace) => {
    const again = inPlace ? d : new pw.Dataset({ ...d, X: d.X.slice() });
    for (let j = 0; j < p; j++) again.X[7 * p + j] *= 1 + 0.01 * (j % 5);
    return (await pw.crossValidate(pw.pipeline(lowess(), pw.pls({ components: 2 })), again, { foldIds })).rmse;
  };
  const results = [];
  for (const inPlace of [false, true]) {
    const seen = [];
    await pw.permutationTest(async (d) => {
      seen.push((await pw.crossValidate(pw.pipeline(lowess(), pw.pls({ components: 2 })), d, { foldIds })).rmse, await changed(d, inPlace), d);
      return seen[0];
    }, full, { direction: "minimize", numPermutations: 1 });
    // The same two numbers with nothing kept: outside a search, on the spectra as they were at that moment.
    const start = inPlace ? null : seen[2];
    if (start) results.push(Object.is(seen[0], (await pw.crossValidate(pw.pipeline(lowess(), pw.pls({ components: 2 })), start, { foldIds })).rmse), Object.is(seen[1], await changed(start, false)));
    results.push(!Object.is(seen[0], seen[1]));
  }
  const fresh = study();
  const inSearch = [];
  await pw.permutationTest(async (d) => (inSearch.push(await changed(d, true)), inSearch[0]), fresh, { direction: "minimize", numPermutations: 1 });
  results.push(Object.is(inSearch[0], await changed(study(), true)));
  check("spectra that an own function changes, in place or in a copy, are smoothed again", results.every(Boolean), results.join());

  const two = [full, study((X) => X.forEach((v, i) => (X[i] = v * (1 + 0.01 * (i % 3)))))].map((d) => () => pw.gridSearch(({ q }) => pw.pipeline(lowess(), pw.lssvm({ gamma: 10 ** q })), { q: [1, 2, 3] }, d, { foldIds, refit: false }));
  const turns = [];
  for (const run of two) turns.push(outputs((await run()).bestCV));
  const together = (await Promise.all(two.map((run) => run()))).map((r) => outputs(r.bestCV));
  check("two searches at the same time do not take each other's spectra", together.every((v, k) => same(v, turns[k])) && !same(...turns));

  const blind = study((_, y) => (y[4] = NaN));
  const blindWords = [];
  for (const route of [(t) => pw.crossValidate(t, blind, { foldIds }), (t) => pw.gridSearch(() => t, { q: [1] }, blind, { foldIds }), (t) => pw.permutationTest(t, blind, { cv: { foldIds }, numPermutations: 2 })]) blindWords.push((await outcome(() => route(pw.pipeline(lowess(), pw.pls({ components: 2 }))))).error, (await outcome(() => route(pw.pipeline(pw.meanCenter(), pw.pls({ components: 2 }))))).error);
  check("a missing reference is refused in the same words with a smoother first as without", blindWords.every((e) => e instanceof pw.PatworksError) && [0, 2, 4].every((k) => blindWords[k].message === blindWords[k + 1].message), blindWords.map((e) => e?.message).join("\n         "));
  const classes = await pw.crossValidate(pw.pipeline(lowess(), pw.simca({ components: 2 })), study((_, y) => y.fill(NaN)), { foldIds });
  check("a class model needs none", same(outputs(classes), outputs(await pw.crossValidate(pw.pipeline(lowess(), pw.simca({ components: 2 })), full, { foldIds }))));
  const report = async (steps) => (await pw.crossValidate(pw.pipeline(...steps, pw.pls({ components: 2, missingX: "em" })), full, { foldIds })).emConvergence[0];
  const [one, three] = [await report([]), await report([lowess(), pw.snv()])];
  check('missingX: "em" names its place in the whole pipeline', one.stage === 1 && three.stage === 3 && three.location === "Pipeline step 3", JSON.stringify(three));
}

console.log(failures ? `\n${failures} FAILED` : "\nLeading steps run once, to the last digit.");
process.exit(failures ? 1 : 0);
