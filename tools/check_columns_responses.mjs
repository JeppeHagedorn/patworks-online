#!/usr/bin/env node
// Several responses through the steps that fill gaps and read columns about
// the samples: pw.pcaImputerStep(), pw.loadingSpaceStandardizationStep(),
// pw.metadataFunctionStep() and pw.groupCenterStep() with a groupField.
//
//   node tools/check_columns_responses.mjs
//
// The numbers of these steps are held by check_impute.mjs and
// check_columns.mjs, those of a pls() of several responses by
// check_responses.mjs, each against PATworks' tests and NumPy. Here the two are
// put together, and every result is compared with the same made by hand: the
// step fitted alone on the training rows, its spectra given to a pls() of all
// the responses, the held-out rows after it. Number for number (Object.is),
// as it is the same arithmetic on the same rows.

import { familyChecks, loadEngine } from "./family_checks.mjs";

const pw = await loadEngine();
const { check, within, refusal, finish } = familyChecks(pw);
const list = (count, value) => Array.from({ length: count }, (_, i) => value(i));
const same = (a, b) => a.length === b.length && a.length > 0 && Array.from(a).every((v, i) => Object.is(v, b[i]));
const apart = (a, b) => (a.length === b.length && a.length ? Array.from(a).reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const rmseOf = (Y, values, at, j) => Math.sqrt(at.reduce((sum, i) => sum + (Y[i * 3 + j] - values[i * 3 + j]) ** 2, 0) / at.length);

// ------------------------------------------------------------------ the data
// 27 spectra of three bands that move with the temperature, of three
// instruments with an offset each and path lengths; three responses.

const [N, C] = [27, 30];
const NAMES = ["Moisture", "Protein", "Fat"];
const band = (at, centre, width) => Math.exp(-(((at - centre) / width) ** 2));
const amounts = (i) => [1, 2, 3].map((k) => 0.6 + 0.35 * Math.sin(1.3 * (i + 1) * k + 0.7 * k));
const spectrum = (c, t, more = () => 0) => list(C, (j) => c.reduce((sum, v, k) => sum + v * band(j / (C - 1), 0.2 + 0.3 * k + 0.001 * (t - 40), 0.12 + 0.0004 * (t - 40)), 0) + more(j));
const letters = list(N, (i) => "ABC"[(i >> 1) % 3]);
const temperature = list(N, (i) => 20 + ((i * 11) % 41));
const path = list(N, (i) => 0.8 + 0.05 * ((i * 7) % 9));
const base = { name: "several, with columns", axis: Float64Array.from({ length: C }, (_, j) => 1000 + 10 * j), axisName: "Wavelength", axisUnit: "nm" };
const about = [
  { name: "Temperature", values: temperature, unit: "°C" },
  { name: "Path length", values: path, unit: "mm" },
  { name: "Instrument", values: letters },
  { name: "SampleID", values: list(N, (i) => `S${Math.floor(i / 3) + 1}`) },
];
const complete = new pw.Dataset({
  ...base,
  X: Float64Array.from(list(N, (i) => spectrum(amounts(i), temperature[i], (j) => ({ A: 0, B: 0.1, C: 0.2 })[letters[i]] + 0.002 * Math.sin(1.7 * (i + 1) * (j + 1))).map((v) => v * path[i])).flat()),
  Y: Float64Array.from(list(N, (i) => { const [a, b, c] = amounts(i); return [a, 10 * b + a, 5 + c]; }).flat()),
  responseNames: NAMES, responseUnits: ["%", "%", "g/kg"],
  ids: list(N, (i) => `s${i + 1}`), roles: list(N, () => "calibration"), sourceRows: list(N, (i) => i),
  groups: list(N, (i) => `lot ${Math.floor(i / 9) + 1}`), groupName: "Lot", classes: list(N, (i) => (amounts(i)[0] > 0.6 ? "high" : "low")), className: "Level", samples: about,
});
const gapped = new pw.Dataset({ ...complete, X: complete.X.map((v, k) => (Math.floor(k / C) % 4 === 1 && (k % C) % 10 === Math.floor(k / C) % 10 ? NaN : v)) });
/** Three samples at 20, 40 and 60 degrees each, as a designed set. */
const turns = list(9, (i) => [Math.floor(i / 3), [20, 40, 60][i % 3]]);
const design = new pw.Dataset({
  ...base, name: "design", X: Float64Array.from(turns.flatMap(([i, t]) => spectrum(amounts(i), t))), y: new Float64Array(9).fill(NaN),
  ids: list(9, (i) => `d${i + 1}`), roles: list(9, () => "calibration"), sourceRows: list(9, (i) => i), samples: [{ name: "Temperature", values: turns.map(([, t]) => t) }, { name: "SampleID", values: turns.map(([i]) => i) }],
});
/** The calibration itself as a designed set: each three rows at 20, 40 and 60 degrees. */
const itself = complete.withSamples([{ name: "Temperature", values: list(N, (i) => 20 + 20 * (i % 3)), unit: "°C" }], { replace: true });

const perPath = (x, { mm }) => ({ rows: x.rows, cols: x.cols, X: x.X.map((v, k) => v / mm[Math.floor(k / x.cols)]) });
const inTens = (x, { mm }) => ({ rows: x.rows, cols: 3, X: Float64Array.from({ length: 3 * x.rows }, (_, k) => list(10, (j) => x.X[Math.floor(k / 3) * x.cols + 10 * (k % 3) + j]).reduce((a, b) => a + b, 0) / mm[Math.floor(k / 3)]) });
const seenByFunction = [];
const curious = (x, given) => (seenByFunction.push({ rows: x.rows, names: x.responseNames.length, y: Array.from(x.y), given: Object.keys(given) }), perPath(x, given));
const mm = { mm: "Path length" };
const byHeat = (options) => pw.loadingSpaceStandardizationStep({ xExternal: design, ...options });

/** Each step: the rows it is tried on, two settings, and how the folds are held out. */
const folds = list(N, (i) => i % 3);
const byThrees = list(N, (i) => Math.floor(i / 3) % 3);
const TRIED = {
  "pcaImputerStep()": { data: gapped, settings: [pw.pcaImputerStep({ numComponents: 2 }), pw.pcaImputerStep({ numComponents: 1 })] },
  "loadingSpaceStandardizationStep() with a designed set": { data: complete, settings: [byHeat(), byHeat({ numComponents: 3, referenceTemperature: 30 })] },
  "loadingSpaceStandardizationStep(), the calibration its design": { data: itself, foldIds: byThrees, settings: [pw.loadingSpaceStandardizationStep(), pw.loadingSpaceStandardizationStep({ numComponents: 3 })] },
  "metadataFunctionStep() with a helper": { data: complete, settings: [pw.metadataFunctionStep({ func: "divideByReference", metadataFields: { reference: "Path length" } }), pw.metadataFunctionStep({ func: "scaleByFactor", metadataFields: { factor: "Path length" } })] },
  "metadataFunctionStep() with a function": { data: complete, own: true, settings: [pw.metadataFunctionStep({ func: curious, metadataFields: mm }), pw.metadataFunctionStep({ func: (x, m) => perPath(x, { mm: m.mm.map((v) => v * v) }), metadataFields: mm })] },
  "metadataFunctionStep() with computed features": { data: complete, own: true, settings: [pw.metadataFunctionStep({ func: inTens, metadataFields: mm, preserveFeatures: false }), pw.metadataFunctionStep({ func: (x, _) => inTens(x, { mm: list(x.rows, () => 1) }), metadataFields: mm, preserveFeatures: false })] },
  "groupCenterStep({ groupField })": { data: complete, settings: [pw.groupCenterStep({ groupField: "Instrument" }), pw.groupCenterStep({ groupField: "Instrument", mode: "centroid", pooledScale: true })] },
};
const LV = 3;
const chain = (step, components = LV) => pw.pipeline(step, pw.pls({ components }));
/** By hand: the step alone on `train`, a pls() of the spectra it gives, and `test` through both. */
async function byHand(step, train, test, components = LV) {
  const alone = await pw.fitSteps([step], train);
  const model = await pw.pipeline(pw.pls({ components })).fit(alone.transformed);
  const { values } = await model.predict(await alone.transform(test));
  model.dispose();
  alone.dispose();
  return Array.from(values);
}
/** The held-out predictions of every row, by hand. */
async function heldByHand(step, data, foldIds, components = LV) {
  const out = new Float64Array(data.rows * 3);
  for (const fold of [...new Set(foldIds)]) {
    const [test, train] = [true, false].map((held) => [...foldIds.keys()].filter((i) => (foldIds[i] === fold) === held));
    const values = await byHand(step, data.take(train), data.take(test), components);
    test.forEach((row, i) => out.set(values.slice(3 * i, 3 * i + 3), 3 * row));
  }
  return out;
}

// ------------------------------------------------------------- each by itself

for (const [name, { data, settings, foldIds = folds, own = false }] of Object.entries(TRIED)) {
  console.log(`\n${name}, three responses\n`);
  const [step] = settings;
  const one = data.response("Protein");
  const [alone, ofOne] = [await pw.fitSteps([step], data), await pw.fitSteps([step], one)];
  const some = data.take([4, 9, 14, 20]);
  check("fitSteps() learns none of them: the spectra of one response alone, new rows too, and all the references are kept",
    same(alone.transformed.X, ofOne.transformed.X) && same((await alone.transform(some)).X, (await ofOne.transform(some)).X) && same(alone.transformed.Y, data.Y) && alone.transformed.responseNames.join() === NAMES.join());
  const details = (steps) => JSON.stringify(steps.stepDetails[0], (_, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v));
  check("... and tells the same of itself", details(alone) === details(ofOne) && details(alone).length > 20);

  const template = chain(step);
  const fitted = await template.fit(data);
  const predicted = await fitted.predict(some);
  const hand = await byHand(step, data, some);
  check("before pls(): the predictions of the step alone and a pls() behind it, one column for each response", same(predicted.values, hand) && predicted.cols === 3 && same(predicted.response("Fat").values, hand.filter((_, k) => k % 3 === 2)));
  check("... with every number of components", same((await fitted.predictPath(some)).values[1], await byHand(step, data, some, 2)));
  check("... stepDetails says what the step learned", details(fitted) === details(alone));
  const blind = new pw.Dataset({ ...some, Y: new Float64Array(12).fill(NaN), classes: null });
  check("... and a row's own references do not reach its prediction", same((await fitted.predict(blind)).values, predicted.values));

  const cv = await pw.crossValidate(template, data, { foldIds });
  const held = await heldByHand(step, data, foldIds);
  check("crossValidate: every fold as by hand, step and model fitted without it", same(cv.predictions.values, held));
  within("... rmsePerResponse is that of these", apart(cv.rmsePerResponse, list(3, (j) => rmseOf(data.Y, held, [...held.keys()].slice(0, N), j))), 1e-12);
  check("... and the curve that of fewer components", same(cv.outOfFold[1], await heldByHand(step, data, foldIds, 2)));
  const [trainIndices, testIndices] = [false, true].map((test) => [...foldIds.keys()].filter((i) => (foldIds[i] === 1) === test));
  const split = await pw.crossValidate(template, data, { splits: [{ trainIndices, testIndices }] });
  check("... with splits too", same(split.splitPredictions[0].values, testIndices.flatMap((i) => Array.from(held.slice(3 * i, 3 * i + 3)))));

  const grid = [0, 1].flatMap((s) => [1, LV].map((components) => ({ s, components })));
  const search = await pw.gridSearch(({ s, components }) => chain(settings[s], components), grid, data, { foldIds });
  const alones = [];
  for (const { s, components } of grid) alones.push((await pw.crossValidate(chain(settings[s], components), data, { foldIds })).rmse);
  const best = alones.indexOf(Math.min(...alones));
  check("gridSearch: each setting scored as its own cross-validation, and the best of them fitted", same(search.results.map(({ score }) => score), alones) && new Set(alones).size === 4 && search.bestIndex === best && same((await search.bestEstimator.predict(some)).values, await byHand(settings[grid[best].s], data, some, grid[best].components)), JSON.stringify([search.results.map(({ score, errorMessage }) => errorMessage || score), alones]));

  const rows = foldIds === byThrees ? data.withGroups("SampleID") : new pw.Dataset({ ...data, groups: null });
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(({ s, components }) => chain(settings[s], components), grid, train, inner), rows, { foldIds, numInnerFolds: 2 });
  const wrong = [];
  for (const { bestParameters: { s, components }, trainIds, testIds } of nested.outerFolds) {
    const at = testIds.map((id) => data.ids.indexOf(id));
    if (!same(at.flatMap((i) => Array.from(nested.predictions.values.slice(3 * i, 3 * i + 3))), await byHand(settings[s], data.select(trainIds), data.select(testIds), components))) wrong.push(testIds.join());
  }
  check("nestedValidate: each outer fold predicted by the setting that its search chose, fitted without it", nested.outerFolds.length === 3 && !wrong.length, wrong.join(" / "));

  const test = await pw.permutationTest(template, new pw.Dataset({ ...data, groups: null }), { numPermutations: 3, cv: { foldIds } });
  check("permutationTest: the observed statistic is that of the cross-validation", test.observedStatistic === cv.rmse && test.pValue > 0 && test.pValue <= 1, JSON.stringify([test.observedStatistic, cv.rmse, test.pValue]));

  if (!own) {
    const file = JSON.stringify(pw.recipe({ study: data, window: [1000, 1290], template }));
    const opened = pw.openRecipe(file);
    check("a recipe of it, saved and opened, gives the same", JSON.stringify(opened.recipe) === file && opened.recipe.input.responses.length === 3 && same((await (await opened.template.fit(data)).predict(some)).values, predicted.values));
  }
  const labels = [data, one].map(async (d) => (await (await pw.pipeline(step, pw.plsda({ components: 2 })).fit(d)).predict(some)).labels.join());
  check("before a classifier: as of one response", (await labels[0]) === (await labels[1]) && (await labels[0]).includes("high"));
  for (const object of [alone, ofOne, fitted]) object.dispose();
}

// ---------------------------------------------------------- what only both have

console.log("\nWhat a function of your own is given\n");
check("one missing reference per row, whatever the data have, in the fit and for new rows", seenByFunction.length > 10 && seenByFunction.every(({ rows, names, y, given }) => names === 1 && y.length === rows && y.every(Number.isNaN) && given.join() === "mm"));

console.log("\nReferences that are missing, and missingY\n");
{
  const Y = complete.Y.slice();
  for (const row of [2, 11, 19]) Y[3 * row + (row % 3)] = NaN;
  const omit = (step) => pw.pipeline(step, pw.pls({ components: LV, missingY: "omit" }));
  const kept = [...Array(N).keys()].filter((i) => ![2, 11, 19].includes(i));
  for (const [name, { data, settings: [step], foldIds = folds }] of Object.entries(TRIED)) {
    const lacking = new pw.Dataset({ ...data, Y });
    const said = await refusal(() => chain(step).fit(lacking));
    const alone = await pw.fitSteps([step], lacking);
    const fitted = await omit(step).fit(lacking);
    const behind = await pw.pipeline(pw.pls({ components: LV })).fit(alone.transformed.take(kept));
    const cv = await pw.crossValidate(omit(step), lacking, { foldIds });
    check(`${name}: the step learns from every row, the model from those with references`,
      said.startsWith("NON_FINITE") && said.includes("s3, s12, s20") && said.includes("whereReferences()") && same((await fitted.predict(data)).values, (await behind.predict(await alone.transform(data))).values) && fitted.omittedIds.join() === "s3,s12,s20" && cv.unscoredIds.join() === "s3,s12,s20" && cv.predictions.values.every(Number.isFinite), said);
  }
}

console.log("\nFilling that does not settle is told\n");
{
  const hasty = (components = LV) => chain(pw.pcaImputerStep({ numComponents: 2, maxIterations: 2 }), components);
  const fitted = await hasty().fit(gapped);
  check("in the fit, once", fitted.warnings.filter((text) => text.includes("NotConverged")).length === 1, fitted.warnings.join(" / "));
  const cv = await pw.crossValidate(hasty(), gapped, { foldIds: folds });
  check("per fold of a cross-validation", cv.emConverged.join() === "false,false,false" && cv.emConvergence.map(({ fold, location }) => `${fold} ${location}`).join() === "0 Pipeline step 1,1 Pipeline step 1,2 Pipeline step 1" && cv.warnings.filter((text) => text.includes("NotConverged")).length === 3, JSON.stringify([cv.emConverged, cv.warnings]));
  const good = chain(pw.pcaImputerStep({ numComponents: 1 }));
  const search = (more) => pw.gridSearch(({ k }) => [hasty(1), hasty(2), good][k], { k: [0, 1, 2] }, gapped, { foldIds: folds, refit: false, ...more });
  const strict = await search({});
  check("a search leaves such a setting out, with every number of components, though they share the fits", strict.results.map(({ status }) => status).join() === "failed,failed,passed" && strict.bestIndex === 2 && strict.results.slice(0, 2).every(({ errorMessage }) => errorMessage.includes("imputation of pcaImputerStep() did not converge in folds 1, 2, 3 of 3") && errorMessage.includes("allowNonconvergedEM: true")), JSON.stringify(strict.results.map(({ status, errorMessage }) => [status, errorMessage])));
  const lenient = await search({ allowNonconvergedEM: true });
  check("... unless allowNonconvergedEM", lenient.results.every(({ score }) => Number.isFinite(score)));
  const test = await pw.permutationTest(hasty(), new pw.Dataset({ ...gapped, groups: null }), { numPermutations: 3, cv: { foldIds: folds } });
  check("permutationTest says it once per fold, not for every shuffle", test.warnings.filter((text) => text.includes("NotConverged")).length === 3, test.warnings.join(" / "));
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(() => hasty(), [{}], train, { ...inner, allowNonconvergedEM: true }), new pw.Dataset({ ...gapped, groups: null }), { foldIds: folds, numInnerFolds: 2 });
  check("nestedValidate says it of each outer fold", list(3, (k) => `outer fold ${k + 1} of 3`).every((place) => nested.warnings.some((text) => text.includes(place) && text.includes("NotConverged"))), nested.warnings.join(" / "));
}

console.log("\nTwo functions of your own in one search\n");
{
  // They are alike in all that JSON writes of them: each must have its own fits.
  const by = [(x, m) => perPath(x, m), (x, m) => perPath(x, { mm: m.mm.map((v) => 1 / v) })];
  const make = (k, components) => chain(pw.metadataFunctionStep({ func: by[k], metadataFields: mm }), components);
  const { results } = await pw.gridSearch(({ k, components }) => make(k, components), { k: [0, 1], components: [2, 3] }, complete, { foldIds: folds, refit: false });
  const own = [];
  for (const { parameters: { k, components } } of results) own.push((await pw.crossValidate(make(k, components), complete, { foldIds: folds })).rmse);
  check("each is scored with its own", same(results.map(({ score }) => score), own) && new Set(own).size === 4, JSON.stringify([results.map(({ score }) => score), own]));
}

console.log("\nWhat a step says of new rows\n");
{
  const wide = pw.pipeline(byHeat({ extrapolation: "warn" }), pw.pls({ components: 2 }));
  const fitted = await wide.fit(complete);
  const hot = complete.take([0, 1, 2]).withSamples([{ name: "Temperature", values: [25, 70, 40] }], { replace: true });
  const outside = (warnings) => (warnings ?? []).filter((text) => text.includes("outside the designed range (20 to 60): s2")).length === 1;
  const predicted = await fitted.predict(hot);
  check("a temperature outside the design is in the warnings of predict(), of each response, and of predictPath()", outside(predicted.warnings) && outside(predicted.response("Fat").warnings) && outside((await fitted.predictPath(hot)).warnings), JSON.stringify([predicted.warnings, (await fitted.predictPath(hot)).warnings]));
  const all = complete.withSamples([{ name: "Temperature", values: temperature.map((t, i) => (i === 1 ? 70 : t)) }], { replace: true });
  const cv = await pw.crossValidate(wide, all, { foldIds: folds });
  check("... and of crossValidate(), with the fold", cv.warnings.some((text) => text.startsWith("Cross-validation fold 2 of 3: ") && text.includes("s2")), cv.warnings.join(" / "));
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(({ components }) => pw.pipeline(byHeat({ extrapolation: "warn" }), pw.pls({ components })), { components: [1, 2] }, train, inner), new pw.Dataset({ ...all, groups: null }), { foldIds: folds, numInnerFolds: 2 });
  check("... and of nestedValidate(), with the outer fold", outside(nested.warnings) && nested.warnings.some((text) => text.startsWith("Outer fold 2 of 3: ") && text.includes("s2")), nested.warnings.join(" / "));
  const cold = await refusal(async () => (await chain(byHeat()).fit(complete)).predict(hot.withoutSamples()));
  check("new rows without the column are refused by its name", cold.startsWith("MISSING_TEMPERATURE") && cold.includes('"Temperature"'), cold);
  const leaky = await pw.crossValidate(pw.pipeline(pw.loadingSpaceStandardizationStep(), pw.pls({ components: 2 })), itself, { foldIds: folds }).then(({ warnings }) => warnings, (error) => [error.message]);
  check("samples of the design in several folds are said, or why these folds have no design", leaky.some((text) => text.includes("SampleID")), leaky.join(" / "));
}

console.log("\nGaps in the calibration, and what is told of the rows\n");
{
  const fitted = await chain(pw.pcaImputerStep()).fit(gapped);
  const own = await fitted.diagnostics();
  const given = await fitted.diagnostics(gapped);
  check("diagnostics() of the calibration as the fit filled it, and of rows with gaps", own.rows.length === N && given.rows.every(({ t2 }) => Number.isFinite(t2)));
  const said = await refusal(() => fitted.diagnostics(gapped, { cohort: "calibration" }));
  check("... which are not known as those of the fit, and why", said.startsWith("NOT_CALIBRATION") && said.includes("Rows with gaps are filled as new rows"), said);
  const { metrics } = await fitted.predictionDiagnostics(gapped);
  check("predictionDiagnostics() has the metrics of each response", metrics.map(({ response }) => response).join() === NAMES.join() && metrics.every(({ rmse }) => rmse > 0));
  const written = await refusal(() => pw.exportModel(fitted));
  check("exportModel() says that a program cannot hold the step", written.startsWith("UNSUPPORTED_EXPORT") && written.includes("fittedImputerStep()"), written);
}

console.log("\nBeside other functions\n");
{
  const fitted = await chain(TRIED["groupCenterStep({ groupField })"].settings[0]).fit(complete);
  const some = complete.take([1, 8, 15, 22]);
  const values = (await fitted.predict(some)).response("Protein").values;
  const gateway = await pw.predictionGateway(fitted, { response: 1 });
  check("an explanation of one response reads the column of each row", same((await gateway.predict(some)).values, values));
  const { meanImportance } = await pw.permutationImportance(fitted, some, { response: 1, reference: values, variableGroups: [0, 1, 2].map((k) => list(10, (j) => 10 * k + j)), numRepeats: 2 });
  check("... also of shuffled spectra", meanImportance.every(Number.isFinite) && meanImportance.some((v) => v > 0));
  const mixed = await refusal(() => pw.permutationShapley(fitted, some, complete.take([0, 5]), { response: 1, variableGroups: [0, 1, 2].map((k) => list(10, (j) => 10 * k + j)) }));
  check("... and a mixture of two spectra, which has no instrument, is refused as one", mixed.startsWith("UNSUPPORTED_MODEL") && mixed.includes("GroupCenter reads what is known of a sample beside its spectrum"), mixed);
  // Before a regression the classes are a column as any other: an explanation hands them on, as predict() reads them.
  const kinds = new pw.Dataset({ ...complete, classes: letters, className: "Kind", samples: null });
  const byKind = await chain(pw.groupCenterStep({ groupField: "Kind" })).fit(kinds);
  const own = kinds.take([1, 8, 15, 22]);
  const ofKinds = await pw.partialDependence(byKind, own, { response: 1, feature: 4, grid: [own.X[4]] });
  check("... also where that column is the classes", Object.is(ofKinds.ice[0][0], (await byKind.predict(own)).response("Protein").values[0]));
  const process = await pw.pipeline(byHeat({ extrapolation: "warn" }), pw.pca({ numComponents: 2 }), pw.gaussianProcess({ numRestarts: 0 })).fit(complete.response("Protein"));
  const hot = some.withSamples([{ name: "Temperature", values: [25, 70, 40, 30] }], { replace: true });
  const { warnings = [] } = await process.predictInterval(hot);
  check("predictInterval() of a gaussianProcess() passes on what a step says of the rows", warnings.length === 1 && warnings[0].includes("s9"), JSON.stringify(warnings));
  const single = await chain(TRIED["groupCenterStep({ groupField })"].settings[0]).fit(complete.response("Protein"));
  const spread = await pw.propagateSpectralUncertainty(single, some, { noiseSD: 1e-9, numSimulations: 20 });
  within("propagateSpectralUncertainty() of a model of one, on rows with three", apart(spread.monteCarloMean, spread.nominalPrediction), 1e-6);
  const picked = await pw.selectSamples(complete, { count: 5, steps: [byHeat()] });
  const ofOne = await pw.selectSamples(complete.response("Fat"), { count: 5, steps: [byHeat()] });
  check("selectSamples() chooses the same rows as with one response", JSON.stringify(picked.ids) === JSON.stringify(ofOne.ids) && picked.ids.length === 5);
  // A table with decimal commas: its responses are the dataset's, its columns are read with its marks.
  const table = ["id;Moisture (%);Fat (g/kg);path", ...complete.ids.map((id, i) => `${id};${String(complete.Y[3 * i]).replace(".", ",")};${String(complete.Y[3 * i + 2]).replace(".", ",")};${i ? String(path[i]).replace(".", ",") : `"0,80"`}`)].join("\n");
  const joined = pw.datasets.withReferences(new pw.Dataset({ ...complete, samples: null }), table, { response: ["Moisture", "Fat"], samples: ["path"] });
  const divide = (column) => pw.metadataFunctionStep({ func: "divideByReference", metadataFields: { reference: column } });
  check("withReferences() of several responses and a column with decimal commas", joined.responseNames.join() === "Moisture,Fat" && same((await pw.fitSteps([divide("path")], joined)).transformed.X, (await pw.fitSteps([divide("Path length")], complete)).transformed.X));
}

console.log("\nBefore the models that learn each response by itself\n");
for (const [name, { data, settings: [step], foldIds = folds }] of Object.entries(TRIED)) {
  const different = [];
  for (const [model, last] of Object.entries({ pcr: pw.pcr({ components: 2 }), mlr: pw.mlr(), lssvm: pw.lssvm(), knnRegression: pw.knnRegression({ neighbors: 3 }), svr: pw.svr(), gaussianProcess: pw.gaussianProcess({ numRestarts: 0 }) })) {
    const template = pw.pipeline(step, last);
    const some = [4, 9, 14, 20];
    const [all, cv] = [await (await template.fit(data)).predict(data.take(some)), await pw.crossValidate(template, data, { foldIds })];
    for (const response of NAMES) {
      const one = data.response(response);
      if (!same(all.response(response).values, (await (await template.fit(one)).predict(one.take(some))).values)) different.push(`${model}, ${response}: predictions`);
      if (!same(cv.predictions.response(response).values, (await pw.crossValidate(template, one, { foldIds })).predictions.values)) different.push(`${model}, ${response}: held-out predictions`);
    }
  }
  check(`${name} before pcr(), mlr(), lssvm(), knnRegression(), svr() and gaussianProcess(): what one response alone gets, bit for bit`, !different.length, different.join("; "));
}

// ------------------------------------------------------------------- refusals

console.log("\nWhat takes one response says so, behind these steps too\n");
{
  const [first] = NAMES;
  const go = `data.response(${JSON.stringify(first)})`;
  const refused = async (what, run, start, ...words) => {
    const said = await refusal(run);
    check(what, said.startsWith(start) && words.every((word) => said.includes(word)), said);
  };
  for (const [name, { data, settings: [step] }] of Object.entries(TRIED)) {
    const answers = {};
    for (const [model, last] of Object.entries({ huberPls: pw.huberPls(), predictorEnvelope: pw.predictorEnvelope() })) {
      for (const run of [() => pw.pipeline(step, last).fit(data), () => pw.crossValidate(pw.pipeline(step, last), data, { foldIds: folds })]) {
        const said = await refusal(run);
        if (!said.startsWith(`SEVERAL_RESPONSES: ${model}() `) || !said.includes(go)) answers[model] = said;
      }
    }
    check(`${name} before huberPls() and predictorEnvelope(): the model is named, and what to do`, !Object.keys(answers).length, JSON.stringify(answers));
  }
  const step = byHeat();
  const around = await pw.splitConformal(chain(step), { coverage: 0.5 }).fit(complete);
  const inside = await (await chain(step).fit(complete.take(around.trainingIndices))).predict(complete);
  check("splitConformal() fits it on the training rows alone, bit for bit", same((await around.predict(complete)).values, inside.values) && around.interval().width.length === 3);
  const whole = await (await chain(step).fit(complete)).predict(complete);
  const both = await (await pw.predictionEnsemble([chain(step), chain(step)]).fit(complete)).predict(complete);
  check("predictionEnsemble() of two such models gives what one gives, bit for bit", same(both.values, whole.values) && both.cols === 3);
  const screen = (data) => () => pw.screenPLS({ temperature: [step] }, [1, 2], data, { foldIds: folds });
  for (const [what, data] of Object.entries({ several: complete, one: complete.response("Fat") })) await refused(`screenPLS() has no place for such a step, with ${what}`, screen(data), "UNSUPPORTED_PIPELINE", "fitSteps()");
  await refused("carsSelector() behind it", () => pw.pipeline(step, pw.carsSelector({ numComponents: 2 }), pw.pls({ components: 2 })).fit(complete), "SEVERAL_RESPONSES: carsSelector() takes one response", go);
}

finish("Several responses pass through the steps that fill gaps and read columns.");
