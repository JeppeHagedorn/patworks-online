#!/usr/bin/env node
// A learned step before a model it was once refused with, through the public
// API and the built modules, on every such kind of pair:
//   - against NumPy (tools/make_combinations_reference.py), whose steps and
//     models are written from the papers;
//   - every fold against the pipeline refitted by hand (difference 0);
//   - no held-out row reaches the fit of its own fold;
// and before the routes that refit in a loop of their own.
//
//   node tools/check_combinations.mjs
//
// Exits non-zero on any failure. That every step before every model answers
// as declared is tools/check_contract.mjs's work.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const read = (path) => JSON.parse(readFileSync(root + path, "utf8"));
const reference = read("crates/patworks-core/tests/fixtures/combinations_reference.json");
const { X, y, axis, external, pure } = read("tools/fixtures/contract_data.json");
const n = y.length;
const data = (change = (v) => v) =>
  new pw.Dataset({
    name: "contract", X: Float64Array.from(X.flatMap(change)), y: Float64Array.from(y), axis: Float64Array.from(axis), axisName: "x", axisUnit: "nm", responseName: "y", responseUnit: "",
    ids: y.map((_, i) => "r" + i), roles: y.map(() => "calibration"), sourceRows: y.map((_, i) => i),
    groups: y.map((_, i) => "g" + Math.floor(i / 6)), groupName: "GroupLabels", classes: y.map((_, i) => (i % 2 ? "b" : "a")), className: "class",
  });
const full = data();
const foldIds = y.map((_, i) => 1 + (Math.floor(i / 6) % 3));

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}\n`);
/** Largest absolute difference; Infinity when a length or a NaN differs. */
const apart = (a, b) => (a.length !== b.length ? Infinity : Array.from(a).reduce((w, v, i) => (v === b[i] ? w : Number.isNaN(v - b[i]) ? Infinity : Math.max(w, Math.abs(v - b[i]))), 0));
const within = (what, w, limit) => check(`${what}: max difference ${w.toExponential(2)} (limit ${limit.toExponential(0)})`, w <= limit);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const outputs = (r) => Array.from(r.values ?? r.labels);
const byHand = async (make) => {
  const out = [];
  for (const f of [1, 2, 3]) {
    const test = foldIds.flatMap((v, i) => (v === f ? [i] : []));
    const fitted = await make().fit(full.take(foldIds.flatMap((v, i) => (v === f ? [] : [i]))));
    outputs(await fitted.predict(full.take(test))).forEach((v, j) => (out[test[j]] = v));
    fitted.dispose();
  }
  return out;
};

// ------------------------------------------------------------ orthogonal filters

section("Orthogonal filters before knnRegression(), cls() and pacls()");
const FILTERS = {
  OSC: () => pw.osc({ numComponents: 1 }), OPLSFilter: () => pw.oplsFilter({ numComponents: 1 }), DirectOrthogonalization: () => pw.directOrthogonalization({ numComponents: 1 }),
  EPO: () => pw.epo({ xExternal: external }), GLSW: () => pw.glsw({ xExternal: external }), "GLSW(grouped)": () => pw.glsw({ mode: "grouped" }),
};
const REGRESSORS = {
  knnRegression: () => pw.knnRegression({ neighbors: 3 }), cls: () => pw.cls({ algorithm: "ls" }), pacls: () => pw.pacls({ numResidualComponents: 1 }),
  "cls(library)": () => pw.cls({ pureSpectra: pure, component: 0, algorithm: "ls" }), "pacls(library)": () => pw.pacls({ pureSpectra: pure, component: 0, numResidualComponents: 1 }),
};
for (const [model, last] of Object.entries(REGRESSORS)) {
  for (const [step, first] of Object.entries(FILTERS)) {
    const make = () => pw.pipeline(first(), last());
    const cv = outputs((await pw.crossValidate(make(), full, { foldIds })).predictions);
    within(`${step} before ${model}, held-out predictions, NumPy`, apart(cv, reference.filters[`${step} | ${model}`]), 1e-9);
    check("    ... and every fold by hand, bit for bit", same(cv, await byHand(make)));
  }
}
{
  // The rows of fold 1 are 100 times as intense: the pipelines of folds 2 and 3 see it, that of fold 1 must not.
  const moved = data((row, i) => (foldIds[i] === 1 ? row.map((v) => 100 * v) : row));
  const kept = data((row, i) => (foldIds[i] === 1 ? X[0] : row));
  const run = async (d) => outputs((await pw.crossValidate(pw.pipeline(pw.osc({ numComponents: 1 }), pw.knnRegression({ neighbors: 3 })), d, { foldIds })).predictions);
  const [a, b] = [await run(moved), await run(kept)];
  const first = await pw.pipeline(pw.osc({ numComponents: 1 }), pw.knnRegression({ neighbors: 3 })).fit(full.take(foldIds.flatMap((v, i) => (v === 1 ? [] : [i]))));
  const rows = foldIds.flatMap((v, i) => (v === 1 ? [i] : []));
  check("held-out spectra reach their own fold's filter in no way", same(rows.map((i) => a[i]), outputs(await first.predict(moved.take(rows)))) && same(rows.map((i) => b[i]), outputs(await first.predict(kept.take(rows)))));
  first.dispose();
}
{
  const singletons = { xExternal: external, externalSampleIDs: external.map((_, i) => `s${i}`) };
  for (const last of [REGRESSORS.knnRegression, REGRESSORS.cls]) {
    const fitted = await pw.pipeline(pw.epo(singletons), last()).fit(full);
    check(`${fitted.modelType}: fitted.filters and fitted.warnings say what the filter learned`, fitted.filters.length === 1 && fitted.filters[0].kind === "EPO" && fitted.warnings.some((w) => /SingletonGroups/.test(w)), JSON.stringify(fitted.warnings));
    fitted.dispose();
  }
}

// ------------------------------------------------------------ class labels

section("Steps that learn no reference, before class labels");
const rank = y.map((_, i) => i).sort((a, b) => y[a] - y[b] || a - b);
const classed = new pw.Dataset({ ...full, classes: y.map((_, i) => ["low", "middle", "top"][Math.floor((rank.indexOf(i) * 3) / n)]) });
const [training, held] = [classed.take(foldIds.flatMap((v, i) => (v === 1 ? [] : [i]))), classed.take(foldIds.flatMap((v, i) => (v === 1 ? [i] : [])))];
/** Steps that need no reference, before plsda() and in its searches. */
const UNSUPERVISED = { SPASelector: () => pw.spaSelector({ numVariables: 6 }), EPO: FILTERS.EPO, GLSW: FILTERS.GLSW, "GLSW(grouped)": FILTERS["GLSW(grouped)"] };
for (const [step, first] of Object.entries(UNSUPERVISED)) {
  const make = (components = 2) => pw.pipeline(first(), pw.plsda({ components }));
  const cv = await pw.crossValidate(make(3), classed, { foldIds });
  const expected = reference.classes[step];
  const decision = [];
  const labels = [];
  for (const f of [1, 2, 3]) {
    const test = foldIds.flatMap((v, i) => (v === f ? [i] : []));
    const fitted = await make().fit(classed.take(foldIds.flatMap((v, i) => (v === f ? [] : [i]))));
    const r = await fitted.predict(classed.take(test));
    test.forEach((i, j) => ([labels[i], decision[i]] = [r.labels[j], Array.from(r.decision.subarray(3 * j, 3 * j + 3))]));
    fitted.dispose();
  }
  within(`${step} before plsda, held-out decision values, NumPy`, apart(decision.flat(), expected.decision.flat()), 1e-9);
  const own = await pw.crossValidate(make(), classed, { foldIds });
  check("    ... crossValidate gives NumPy's labels, those of every fold by hand", same(own.predictions.labels, expected.labels) && same(labels, expected.labels));
  const path = await pw.plsdaPathSearch([[first()]], [1, 2, 3], classed, { foldIds });
  const wanted = reference.searches[step];
  within("    ... plsdaPathSearch, balanced accuracies of 1 to 3 components, NumPy", apart(path.results.map((r) => r.selectionScore), wanted.map((r) => r.balancedAccuracy)), 1e-12);
  check("    ... and crossValidate's, with NumPy's labels for the best count", same(path.results.map((r) => r.selectionScore), Array.from(cv.scores)) && same(path.bestPredictions.labels, wanted[path.bestIndex].labels));
  const screen = await pw.screenPLSDA({ a: [first()] }, [1, 2, 3], classed, { foldIds, refit: false });
  within("    ... screenPLSDA, balanced errors and indicator RMSECV, NumPy", apart(screen.models.flatMap((m) => [m.balancedErrorCV, m.rmsecv]), wanted.flatMap((r) => [1 - r.balancedAccuracy, r.rmsecv])), 1e-9);
}
const SCREENED = {
  ...UNSUPERVISED,
  "CARSSelector(groups)": () => pw.carsSelector({ numIterations: 8, numComponents: 2, groupField: "GroupLabels" }),
  "MCUVESelector(groups)": () => pw.mcuveSelector({ topK: 9, numResamples: 20, numComponents: 2, groupField: "GroupLabels" }),
};
{
  // One screen of every step, in a branch too: they share the nuisance spectra the engine holds once.
  const names = Object.keys(SCREENED);
  const options = names.flatMap((name) => [SCREENED[name](), pw.featureUnion([["b", SCREENED[name]()]])]);
  const screen = await pw.screenPLS({ a: options }, [1, 2], full, { foldIds, refit: false });
  const says = (k) => screen.models.slice(2 * k, 2 * k + 2).map((m) => [m.rmsec, m.rmsecv]);
  for (const [k, name] of names.entries()) {
    within(`${name} in screenPLS, RMSEC and RMSECV of one and two components, NumPy`, apart(says(2 * k).flat(), reference.screens[name].flat()), 1e-9);
    const cv = await pw.crossValidate(pw.pipeline(SCREENED[name](), pw.pls({ components: 2 })), full, { foldIds });
    within("    ... and crossValidate", apart(says(2 * k).map((r) => r[1]), cv.rmsecv), 1e-12);
    check("    ... the same in a branch, bit for bit", same(says(2 * k + 1), says(2 * k)));
  }
  const best = await pw.screenPLS({ a: [SCREENED.EPO()], b: [null, SCREENED["CARSSelector(groups)"]()] }, [2], full, { foldIds });
  check("the pipeline chosen by a screen is refitted with its nuisance spectra", best.bestEstimator.filters[0].numRemoved === 2);
  const none = await pw.screenPLS({ a: [null, SCREENED["GLSW(grouped)"](), SCREENED["CARSSelector(groups)"]()] }, [1], new pw.Dataset({ ...full, groups: undefined }), { foldIds, refit: false });
  check("without groups the pipelines that read them fail alone, with PATworks' ids", same(none.models.map((m) => m.errorId), ["", "patworks:preprocessing:GroupIDsRequired", "patworks:featureSelection:CARSGroups"]), JSON.stringify(none.models.map((m) => m.errorId)));
  for (const [what, step, code, id] of [
    ["groups of another name", pw.mcuveSelector({ groupField: "lot" }), "INVALID_OPTION", "patworks:featureSelection:MonteCarloGroups"],
    ["nuisance spectra on another axis", pw.epo({ xExternal: new pw.Dataset({ ...full, axis: full.axis.map((v) => v + 1) }) }), "AXIS_MISMATCH", undefined],
  ]) {
    let error = null;
    await pw.screenPLS({ a: [null, step] }, [1], full, { foldIds }).catch((e) => (error = e));
    check(`screenPLS refuses ${what} before anything is fitted: ${code}`, error?.code === code && error.details?.id === id, `${error?.code}: ${error?.message}`);
  }
}
{
  const source = await pw.pipeline(pw.pls({ components: 2 })).fit(training);
  const HELD = { VIPSelector: () => pw.vipSelector(source, { threshold: 0.9 }), SRSelector: () => pw.srSelector(source, { threshold: 2 }) };
  const CLASSIFIERS = {
    plsda: [() => pw.plsda({ components: 2 }), "decision"], simca: [() => pw.simca({ components: 2 }), "q"],
    knn: [() => pw.knn({ neighbors: 5, distanceWeight: "inverse" }), "probabilities"], discriminantAnalysis: [() => pw.discriminantAnalysis({ regularization: 0.5 }), "probabilities"],
  };
  for (const [step, first] of Object.entries(HELD)) {
    const expected = reference.held[step];
    for (const [model, [last, field]] of Object.entries(CLASSIFIERS)) {
      const fitted = await pw.pipeline(first(), last()).fit(training);
      const branch = await pw.pipeline(pw.featureUnion([["held", first()]]), last()).fit(training);
      const [r, b] = [await fitted.predict(held), await branch.predict(held)];
      within(`${step} before ${model}, ${field} of new rows, NumPy`, same(fitted.selectors[0].columns, expected.columns) ? apart(r[field], expected[model].flat()) : Infinity, 1e-9);
      check("    ... the same in a branch, bit for bit", same(Array.from(b[field]), Array.from(r[field])));
      let error = null;
      await pw.crossValidate(pw.pipeline(first(), last()), classed, { foldIds }).catch((e) => (error = e));
      check("    ... and no cross-validation: it holds a model fitted on rows a fold holds out", error?.code === "CV_FAILED" && error.details?.id === "patworks:modelSelection:FittedTemplate" && error.message.includes(step), error?.message);
      fitted.dispose();
      branch.dispose();
    }
  }

  section("Steps that need no reference values, fitted without a model (fitSteps)");
  const half = (d, k) => d.take(y.flatMap((_, i) => (i % 2 === k ? [i] : [])));
  const oneOfEachGroup = (d) => d.take([1, 7, 13, 19, 25, 31]);
  const { gaps } = read("tools/fixtures/contract_data.json");
  const gappy = new pw.Dataset({ ...full, X: full.X.map((v, k) => (gaps.some(([i, j]) => i * axis.length + j === k) ? NaN : v)) });
  const ALONE = {
    ...UNSUPERVISED, ...HELD,
    SNIPBaseline: () => pw.snipBaseline({ maxHalfWidth: 50 }), FittedImputer: () => pw.fittedImputerStep(),
    "GroupCenter(within)": () => pw.groupCenterStep(), "GroupCenter(centroid)": () => pw.groupCenterStep({ mode: "centroid" }),
  };
  check("every step of the reference is run", same(Object.keys(ALONE).sort(), Object.keys(reference.alone).sort()));
  for (const [step, first] of Object.entries(ALONE)) {
    const data = step === "FittedImputer" ? gappy : full;
    const [rows, others] = [half(data, 0), oneOfEachGroup(data)];
    const fitted = await pw.fitSteps([first()], rows);
    const out = await fitted.transform(others);
    within(`${step}, the other rows, NumPy`, apart(out.X, reference.alone[step]), 1e-10);
    check("    ... `transformed` is transform() of the rows it was fitted on", same(Array.from(fitted.transformed.X), Array.from((await fitted.transform(rows)).X)) && out.cols * out.rows === out.X.length);
    const branch = await pw.fitSteps([pw.featureUnion([["b", first()]])], rows).catch((e) => e);
    if (branch instanceof Error) check("    ... in a branch: refused, a composite takes no missing values", step === "FittedImputer" && branch.code === "NON_FINITE", branch.message);
    else check("    ... the same in a branch, bit for bit", same(Array.from((await branch.transform(others)).X), Array.from(out.X)));
    fitted.dispose();
  }
  // The smoothers and EISC with given spectra: numbers of fitStep, which check_smoothers holds against NumPy.
  const SMOOTHERS = [
    pw.splineBaseline(), pw.imodpolyBaseline(), pw.snipBaseline(), pw.topHatBaseline(), pw.gaussianSmoother({ sigma: 15 }), pw.lowessSmoother({ span: 0.3 }), pw.psplineSmoother({ numKnots: 12 }),
    pw.modifiedSincFilter({ window: 9 }), pw.waveletDenoiser(), pw.simcaDerivative(), pw.eisc({ constituentSpectra: pure }), pw.backgroundFit({ background: pure[0] }), pw.beads({ cutoff: 0.05, maxIterations: 5 }), pw.vsn({ numCouples: 20, numIterations: 30 }),
  ];
  const differ = [];
  for (const step of SMOOTHERS) {
    const [a, b] = [await pw.fitSteps([step], half(full, 0)), await pw.fitStep(step, half(full, 0))];
    const [u, v] = [await a.transform(half(full, 1)), await b.transform(half(full, 1))];
    if (!same(Array.from(u.X), Array.from(v.X)) || !same(Array.from(u.axis), Array.from(v.axis))) differ.push(step.op);
  }
  check(`the smoothers and EISC with constituent spectra: fitStep's numbers and axis, bit for bit (${SMOOTHERS.length} steps)`, !differ.length, differ.join(", "));
  const chain = [pw.fittedImputerStep(), pw.snipBaseline({ maxHalfWidth: 50 }), pw.epo({ xExternal: external }), pw.spaSelector({ numVariables: 6 })];
  const joined = await pw.fitSteps(chain, half(gappy, 0));
  const piped = await pw.pipeline(...chain, pw.pls({ components: 2 })).fit(half(gappy, 0));
  check("a chain of four fitted alone keeps the variables that a pipeline's keeps, at their axis values", same(joined.kept, piped.keptColumns) && same(Array.from(joined.outputAxis), Array.from(piped.outputAxis)), `${joined.kept} | ${piped.keptColumns}`);
  const last = await pw.pipeline(pw.pls({ components: 2 })).fit(new pw.Dataset({ ...joined.transformed }));
  within("    ... and a model on what comes out predicts as that pipeline does", apart(outputs(await last.predict(await joined.transform(half(gappy, 1)))), outputs(await piped.predict(half(gappy, 1)))), 1e-12);
  const ungrouped = new pw.Dataset({ ...full, groups: undefined });
  const asPipeline = await pw.pipeline(pw.groupCenterStep(), pw.pls({ components: 1 })).fit(ungrouped).catch((e) => e.code);
  for (const [what, run, code] of [
    ["NaN spectra without an imputer in front", () => pw.fitSteps([pw.snv()], gappy), "NON_FINITE"],
    ["NaN spectra to transform, no imputer in front", async () => (await pw.fitSteps([pw.snipBaseline()], full)).transform(gappy), "NON_FINITE"],
    ["groupCenterStep() without groups, as a pipeline does", () => pw.fitSteps([pw.groupCenterStep()], ungrouped), asPipeline],
    ["OSC, which needs reference values", () => pw.fitSteps([pw.osc()], full), "INVALID_OPTION"],
  ]) {
    let error = null;
    await run().catch((e) => (error = e));
    check(`fitSteps refuses ${what}: ${code}`, error?.code === code, `${error?.code}: ${error?.message}`);
  }
  source.dispose();
}

// ------------------------------------------------------------ routes with a loop of their own

section("Steps before the routes that refit in a loop of their own");
// Against the refit by hand, every step: tools/check_contract.mjs.
const REFITTED = {
  SNIPBaseline: () => pw.snipBaseline({ maxHalfWidth: 50 }), EISC: () => pw.eisc({ order: 2 }), OSC: FILTERS.OSC, EPO: FILTERS.EPO, "GLSW(grouped)": FILTERS["GLSW(grouped)"], "GroupCenter(within)": () => pw.groupCenterStep(),
};
const RESHAPED = {
  SPASelector: UNSUPERVISED.SPASelector, "CARSSelector(groups)": SCREENED["CARSSelector(groups)"], PCA: () => pw.pca({ numComponents: 3 }), FeatureUnion: () => pw.featureUnion([["spectra", pw.snv()], ["scores", pw.pca({ numComponents: 3 })]]),
};
const rowFolds = y.map((_, i) => 1 + (i % 3));
for (const [step, expected] of Object.entries(reference.intervals)) {
  const search = (steps) => pw.intervalPLSSearch(full, { width: 20, components: [1, 2], foldIds: rowFolds, ...steps });
  const r = await search({ steps: [REFITTED[step]()] });
  within(`${step} in intervalPLSSearch, RMSECV of two windows and two counts, NumPy`, apart(r.scores.flatMap((v) => Array.from(v)), expected), 1e-9);
  const several = await search({ preprocessingCandidates: [[], [pw.snv(), REFITTED.EPO()], [REFITTED[step]()]] });
  check("    ... the same as the third of three recipes, bit for bit", same(several.results.filter((v) => v.recipe === 2).map((v) => v.score), r.results.map((v) => v.score)));
  const multi = await pw.multiIntervalPLSSearch(full, { width: 20, components: [1, 2], foldIds: rowFolds, steps: [REFITTED[step]()], maxIntervals: 1 });
  check("    ... and as the single windows of multiIntervalPLSSearch", same(multi.results.map((v) => v.score), r.results.map((v) => v.score)));
  const own = r.bestEstimator;
  const piped = await pw.pipeline(REFITTED[step](), pw.selectFeatures({ features: r.selected.columns }), pw.pls({ components: r.bestComponents })).fit(full);
  check("    ... bestEstimator is the pipeline of the step, the window and pls()", same(outputs(await own.predict(full)), outputs(await piped.predict(full))));
}

for (const [step, expected] of Object.entries(reference.mccv)) {
  const make = () => pw.pipeline((REFITTED[step] ?? RESHAPED[step])(), pw.pls({ components: 2 }));
  const r = await pw.mccvOutlierMap(make(), full, { numResamples: 20 });
  const errors = expected.map((_, b) => r.errors.flatMap((row) => (Number.isNaN(row[b]) ? [] : [row[b]])));
  const fitted = await make().fit(full);
  const cook = (await fitted.cooksDistance(full, { method: "refit" })).rows.map((row) => row.cooksDistance);
  fitted.dispose();
  within(`${step} in the deletion refit, Cook's distances, NumPy (relative)`, Math.max(...cook.map((v, i) => Math.abs(v / reference.deletion[step][i] - 1))), 1e-8);
  within(`${step} in mccvOutlierMap, the errors of 20 splits, NumPy`, apart(errors.flat(), expected.flat()), 1e-9);
}
for (const [step, { held, late }] of Object.entries(reference.monitor)) {
  const [known, new_] = [false, true].map((l) => full.take(full.ids.flatMap((_, i) => ((i % 4 === 3) === l ? [i] : []))));
  const monitor = await pw.batchMonitor({ preprocessing: [(REFITTED[step] ?? RESHAPED[step])()], numComponents: step === "PCA" ? 3 : 2 }).fit(known);
  const report = await monitor.compare(new_);
  const [got, expected] = [[...monitor.limitQ, ...monitor.limitT2, ...report.q, ...report.t2], [held, held, late, late].flatMap((rows, k) => rows.map((row) => row[k % 2]))];
  within(`${step} in batchMonitor, Q and T² held out and of new rows, NumPy`, Math.max(...got.map((v, i) => Math.abs(v - expected[i]) / Math.max(1, Math.abs(expected[i])))), 1e-8);
  monitor.dispose();
}
{
  // Whole groups held out: a group centred by its own calibration mean is unseen, so every such split fails and there is no map; by the centroid none does.
  const run = (mode) => pw.mccvOutlierMap(pw.pipeline(pw.groupCenterStep({ mode }), pw.pls({ components: 2 })), full, { numResamples: 20, groups: true });
  const unseen = await run("within").then(() => null, (e) => e);
  check("groupCenterStep() with whole groups left out: no split can be fitted within groups, and the error says why", unseen?.details?.id === "patworks:preprocessing:UnseenGroup" && unseen.message.startsWith("No split could be fitted, so there is no map. The first of 20: A sample belongs to a group absent from calibration: row "), unseen?.message);
  check("groupCenterStep() with whole groups left out: every split is fitted about the centroid", (await run("centroid")).failedSplits === 0);
  const bare = new pw.Dataset({ ...full, groups: undefined });
  for (const [what, step, code, id] of [["groupCenterStep()", pw.groupCenterStep(), "INVALID_STEP", undefined], ["grouped GLSW", FILTERS["GLSW(grouped)"](), "INVALID_OPTION", "patworks:preprocessing:GroupIDsRequired"]]) {
    const refused = (run) => run().then(() => null, (e) => e);
    const error = await refused(() => pw.mccvOutlierMap(pw.pipeline(step, pw.pls({ components: 2 })), bare));
    const fitted = await refused(() => pw.pipeline(step, pw.pls({ components: 2 })).fit(bare));
    check(`${what} without groups: refused as in fit() (${code}), not skipped in every split`, error?.code === code && error.details?.id === id && error.message === fitted.message, `${error?.code} ${error?.details?.id}: ${error?.message}`);
  }
}

console.log(failures ? `\n${failures} failure(s)\n` : "\nThe combinations hold.\n");
process.exit(failures ? 1 : 0);
