#!/usr/bin/env node
// The imputer of gaps from a PCA (pw.pcaImputerStep(); pca_imputer.rs in the
// engine's third module, web/impute.js) through the public API.
//
//   node tools/check_impute.mjs
//
// What PATworks' own tests state (impute_patworks.json,
// tools/extract_impute_fixtures.py) on data of the same make, and an
// independent calculation in NumPy (impute_reference.json,
// tools/make_impute_reference.py); crates/patworks-core/tests/impute.rs
// compares the same numbers in Rust and says what was observed. Then what
// every step of a pipeline must do (tools/family_checks.mjs), that every route
// which refits it fills the gaps of a fold from that fold's calibration rows
// alone and says where that did not converge, and what is refused.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, step } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}impute_patworks.json`);
const { small, beer: reference } = json(`${fixtures}impute_reference.json`);
const study = pw.datasets.fromJSON(json("web/data/beer.json"));

const datasetOf = (X, y, more = {}) => {
  const [rows, cols] = [X.length, X[0].length];
  return new pw.Dataset({ name: "small", axis: Float64Array.from({ length: cols }, (_, j) => upstream.axis.first + j), axisName: "wavelength", axisUnit: "nm", X: Float64Array.from(X.flat()), y: Float64Array.from(y), ids: X.map((_, i) => `r${i}`), roles: Array(rows).fill("calibration"), sourceRows: X.map((_, i) => i), ...more });
};
/** `data` with NaN in the columns [first, past) of every `every`-th row from `from`. */
const cut = (data, from, every, [first, past]) => {
  const X = Float64Array.from(data.X);
  for (let i = from; i < data.rows; i += every) X.fill(NaN, i * data.cols + first, i * data.cols + past);
  return new pw.Dataset({ ...data, X });
};
const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const same = (a, b) => a.length === b.length && a.length > 0 && a.every((v, i) => Object.is(v, b[i]));
const gapsOf = (data) => Array.from(data.X.keys()).filter((k) => Number.isNaN(data.X[k]));
const inGaps = (data, filled) => gapsOf(data).map((k) => filled.X[k]);
const observedKept = (data, filled) => data.X.every((v, k) => Number.isNaN(v) || Object.is(v, filled.X[k]));
const fill = (options) => pw.pcaImputerStep(options);
const fit = (data, options) => pw.fitSteps([fill(options)], data);

console.log(`\nPATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
const full = datasetOf(small.full, small.y);
const gapped = upstream.data.gaps.reduce((data, { from, every, column }) => cut(data, from, every, [column, column + 1]), full);
const foldIds = Array.from({ length: full.rows }, (_, i) => i % upstream.folds.count);
const imputedPls = (maxIterations) => pw.pipeline(fill({ numComponents: upstream.pipeline.numComponents, maxIterations }), pw.pls({ components: upstream.pipeline.plsComponents }));
{
  const { options, tolerance, againMoreThan } = upstream.iteration;
  const fitted = await fit(gapped, options);
  within("one iteration: the calibration rows have its values", apart(inGaps(gapped, fitted.transformed), small.once.filled), tolerance);
  check("what was observed stays bit for bit, and it did not converge", observedKept(gapped, fitted.transformed) && fitted.stepDetails[0].converged === false && fitted.stepDetails[0].numIterations === 1);
  const again = inGaps(gapped, await fitted.transform(gapped));
  check("the same rows filled again get other values", Math.hypot(...again.map((v, k) => v - small.once.filled[k])) > againMoreThan);
  const model = await pw.pipeline(fill(options), pw.pls({ components: 1 })).fit(gapped);
  within("the next step of a pipeline is fitted to the values of the iteration", apart(model.xMean, small.once.mean), tolerance);
  check("a fit that stopped at its limit warns once, with PATworks' identifier", model.warnings.length === 1 && model.warnings[0].endsWith("(patworks:missing:NotConverged)") && fitted.warnings.length === 1, model.warnings.join(" / "));
}
{
  const { options, missing, rows, times, plus, tolerance } = upstream.newRows;
  const fitted = await fit(full, options);
  const first = full.take(Array.from({ length: rows }, (_, i) => i));
  const query = missing.reduce((data, j) => cut(data, 0, 1, [j, j + 1]), new pw.Dataset({ ...first, X: first.X.map((v) => times * v + plus) }));
  const filled = await fitted.transform(query);
  within("new rows are filled by trimmed score regression", apart(filled.X, small.newRows.filled.flat()), tolerance);
  check("a row is filled as it is alone", same(Array.from((await fitted.transform(query.take([2]))).X), Array.from(filled.X.subarray(2 * full.cols, 3 * full.cols))) && observedKept(query, filled));
  check("complete rows pass bit for bit, in the fit too, which needs no iteration", same((await fitted.transform(full)).X, full.X) && same(fitted.transformed.X, full.X) && fitted.stepDetails[0].terminationReason === "complete-data" && fitted.stepDetails[0].converged && !fitted.warnings.length);
  check("the axis is kept", same(filled.axis, full.axis) && same(fitted.transformed.axis, full.axis));
}
{
  // heldOutRowsDoNotChangeTheFit: every row of the first fold is another one, and its reference too.
  const { fold, plus, maxIterations } = upstream.heldOut;
  const changed = new pw.Dataset({ ...gapped, X: gapped.X.map((v, k) => (foldIds[Math.floor(k / full.cols)] === fold ? plus + v : v)), y: gapped.y.map((v, i) => (foldIds[i] === fold ? -v : v)) });
  const others = foldIds.flatMap((f, i) => (f === fold ? [] : [i]));
  const [before, after] = [await pw.crossValidate(imputedPls(maxIterations), gapped, { foldIds }), await pw.crossValidate(imputedPls(maxIterations), changed, { foldIds })];
  const own = async (data) => (await imputedPls(maxIterations).fit(gapped.take(others))).predict(data.take(foldIds.flatMap((f, i) => (f === fold ? [i] : []))));
  const held = (cv) => foldIds.flatMap((f, i) => (f === fold ? [cv.predictions.values[i]] : []));
  check("rows held out do not reach the fit of their fold", same(held(before), Array.from((await own(gapped)).values)) && same(held(after), Array.from((await own(changed)).values)) && !same(held(before), held(after)) && JSON.stringify(before.emConvergence[fold]) === JSON.stringify(after.emConvergence[fold]));
}
{
  const { converged, capped, cappedConverged, folds, numIterations, model, location, warning } = upstream.record;
  const cv = await pw.crossValidate(imputedPls(500), gapped, { foldIds });
  check("crossValidate says of every fold that it converged", same(cv.emConverged, converged) && cv.emConvergence.length === 3 && !cv.warnings.some((w) => w.includes(warning)));
  within("its predictions as calculated in NumPy", apart(cv.predictions.values, small.folds.predicted), 1e-10);
  check(`after ${small.folds.numIterations.join(", ")} iterations, as there`, same(cv.emConvergence.map((row) => row.numIterations), small.folds.numIterations), cv.emConvergence.map((row) => row.numIterations).join());
  const short = await pw.crossValidate(imputedPls(capped), gapped, { foldIds });
  const column = (name) => short.emConvergence.map((row) => row[name]);
  check("and with one iteration that none did, with the fold, the step and its place", same(short.emConverged, cappedConverged) && same(column("fold"), folds) && same(column("numIterations"), numIterations) && column("model").every((v) => v === model) && column("location").every((v) => v === location), JSON.stringify(short.emConvergence));
  const said = short.warnings.filter((w) => w.endsWith(`(${warning})`));
  check("with a warning per fold that names it", said.length === 3 && said.every((w, k) => w.includes(`${model} (2 components, ${location}) in cross-validation fold ${k + 1} of 3 did not converge`)), said.join(" / "));
}
{
  const { maxIterations, status, error, best } = upstream.search;
  const search = await pw.gridSearch(({ maxIterations }) => imputedPls(maxIterations), { maxIterations }, gapped, { foldIds, refit: false });
  check("gridSearch leaves out a setting whose folds did not converge", same(search.results.map((r) => r.status), status) && search.results[0].errorId === error && search.results[0].errorCode === "EM_NOT_CONVERGED" && search.bestIndex === best, JSON.stringify(search.results[0]));
  check("and says that the imputer did not", /^The imputation of pcaImputerStep\(\) did not converge in folds 1, 2, 3 of 3/.test(search.results[0].errorMessage) && search.results[0].errorMessage.includes("(Pipeline step 1)"), search.results[0].errorMessage);
  const allowed = await pw.gridSearch(({ maxIterations }) => imputedPls(maxIterations), { maxIterations }, gapped, { foldIds, allowNonconvergedEM: true });
  check("allowNonconvergedEM: true ranks it", allowed.results.every((r) => r.status === "passed") && allowed.warnings.some((w) => w.startsWith("Candidate 0: ")));
}

console.log("\nBeer with gaps, as calculated in NumPy\n");
const [cal, test] = ["calibration", "test"].map((role, k) => cut(study.role(role), reference.bands[k].from, reference.bands[k].every, reference.bands[k].columns));
const thinned = (values) => values.filter((_, k) => k % reference.every === 0);
const five = Array.from({ length: cal.rows }, (_, i) => i % 5);
for (const c of reference.cases) {
  const what = `${c.numComponents} component${c.numComponents > 1 ? "s" : ""}`;
  const template = pw.pipeline(fill({ numComponents: c.numComponents }), pw.snv(), pw.pls({ components: reference.plsComponents }));
  const fitted = await template.fit(cal);
  const [{ numIterations, converged, imputedValues, missingEntries }] = fitted.stepDetails;
  const byRow = missingEntries.map((e, k) => [e.row * cal.cols + e.column, imputedValues[k]]).sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  within(`${what}: the values filled in`, apart(thinned(byRow), c.filled), 1e-10);
  check(`${what}: ${c.numIterations} iterations, converged`, numIterations === c.numIterations && converged && !fitted.warnings.length, `${numIterations}`);
  within(`${what}: predictions of the test spectra`, apart((await fitted.predict(test)).values, c.predicted), 1e-10);
  const cv = await pw.crossValidate(template, cal, { foldIds: five });
  within(`${what}: cross-validated predictions`, apart(cv.predictions.values, c.crossValidated), 1e-10);
  check(`${what}: ${c.foldIterations.join(", ")} iterations in the folds`, same(cv.emConvergence.map((row) => row.numIterations), c.foldIterations), cv.emConvergence.map((row) => row.numIterations).join());
}

// Every tenth channel, for what is refitted often.
function thin(data) {
  const keep = Array.from({ length: Math.ceil(data.cols / 10) }, (_, j) => 10 * j);
  const X = Float64Array.from({ length: data.rows * keep.length }, (_, k) => data.X[Math.floor(k / keep.length) * data.cols + keep[k % keep.length]]);
  return new pw.Dataset({ ...data, axis: Float64Array.from(keep, (j) => data.axis[j]), X });
}
const [light, fresh] = [thin(cal), thin(test)];
await step("PCAImputer", pw.pcaImputerStep, { data: light, settings: [{ numComponents: 1 }, { numComponents: 2 }, { numComponents: 1, tolerance: 1e-3 }], before: pw.pls({ components: 3 }), gaps: "taken" });

console.log("\nBefore every model: the same as filling by hand, in every fold\n");
const folds = [0, 1, 2, 3].map((fold) => ({ fold, train: light.ids.flatMap((_, i) => (i % 4 === fold ? [] : [i])), test: light.ids.flatMap((_, i) => (i % 4 === fold ? [i] : [])) }));
const four = light.ids.map((_, i) => i % 4);
const classed = new pw.Dataset({ ...light, classes: light.ids.map((_, i) => (light.y[i] > 9.5 ? "strong" : "light")), className: "strength" });
const imputer = fill({ numComponents: 1 });
const models = {
  "pcr()": pw.pcr({ components: 3 }),
  "mlr() after windowing": pw.mlr(),
  "knnRegression()": pw.knnRegression({ neighbors: 3 }),
  "huberPls()": pw.huberPls({ components: 2 }),
  "lssvm()": pw.lssvm(),
  "predictorEnvelope()": pw.predictorEnvelope(),
  "plsda()": pw.plsda({ components: 2 }),
  "simca()": pw.simca({ components: 1 }),
  "knn()": pw.knn({ neighbors: 3 }),
  "discriminantAnalysis()": pw.discriminantAnalysis({ regularization: 0.1 }),
};
for (const [name, model] of Object.entries(models)) {
  const byHand = new Array(light.rows);
  const said = (p) => Array.from(p.values ?? p.labels);
  const after = name.startsWith("mlr") ? [pw.selectRange({ start: 1200, end: 1300 })] : [pw.snv()];
  for (const { train, test } of folds) {
    const filler = await pw.fitSteps([imputer], classed.take(train));
    const fitted = await pw.pipeline(...after, model).fit(filler.transformed);
    said(await fitted.predict(await filler.transform(classed.take(test)))).forEach((v, k) => (byHand[test[k]] = v));
    filler.dispose();
    fitted.dispose();
  }
  const cv = await pw.crossValidate(pw.pipeline(imputer, ...after, model), classed, { foldIds: four });
  check(`${name}: same predictions, and what each fold's imputation did`, same(said(cv.predictions), byHand) && cv.emConvergence.length === 4 && cv.emConverged.every((v) => v === true) && cv.emConvergence[0].numIterations > 1, JSON.stringify(cv.emConvergence?.[0]));
}

console.log("\nEvery route says that an imputation did not converge\n");
{
  const short = fill({ numComponents: 1, maxIterations: 2 });
  const template = (model = pw.pls({ components: 2 })) => pw.pipeline(short, model);
  const about = (text, words) => text.includes("patworks.preprocessing.PCAImputer") && text.endsWith("(patworks:missing:NotConverged)") && text.includes(words);
  const warned = (warnings, words) => Array.isArray(warnings) && warnings.some((w) => about(w, words));
  for (const [name, model] of Object.entries({ "pls()": pw.pls({ components: 2 }), "knnRegression()": pw.knnRegression(), "lssvm()": pw.lssvm(), "plsda()": pw.plsda({ components: 2 }), "simca()": pw.simca({ components: 1 }), "knn()": pw.knn() })) {
    const cv = await pw.crossValidate(template(model), classed, { foldIds: four });
    const fitted = await template(model).fit(classed);
    check(`crossValidate and fit with ${name}`, same(cv.emConverged, [false, false, false, false]) && cv.warnings.filter((w) => about(w, "in cross-validation fold ")).length === 4 && fitted.warnings.filter((w) => about(w, "did not converge")).length === 1, `${cv.warnings.join(" / ")} | ${fitted.warnings?.join(" / ")}`);
  }
  const mixed = await pw.crossValidate(template(pw.cls({ algorithm: "ls" })), light, { foldIds: four });
  check("crossValidate with cls()", mixed.emConvergence?.length === 4 && warned(mixed.warnings, "fold 4 of 4"), JSON.stringify(mixed.emConvergence));
  const splits = await pw.crossValidate(template(), light, { splits: [{ trainIndices: folds[0].train, testIndices: folds[0].test }] });
  check("crossValidate with splits", same(splits.emConverged, [false]) && warned(splits.warnings, "fold 1 of 1"));
  const one = await pw.fitSteps([short], light);
  check("fitSteps", warned(one.warnings, "2 components") === false && warned(one.warnings, "(1 components)"), one.warnings.join(" / "));
  const chosen = await pw.selectSamples(light, { count: 8, steps: [short] });
  check("selectSamples", warned(chosen.warnings, "did not converge"), chosen.warnings.join(" / "));
  const permuted = await pw.permutationTest(template(), light, { cv: { foldIds: four }, numPermutations: 3 });
  check("permutationTest, once per fold and not per shuffle", permuted.warnings.filter((w) => about(w, " of 4 ")).length === 4, permuted.warnings.join(" / "));
  const conformal = await pw.splitConformal(template(), { coverage: 0.8 }).fit(light);
  check("splitConformal", warned(conformal.warnings, "in the fit on the proper-training rows"), conformal.warnings.join(" / "));
  const members = [template(), pw.pipeline(fill({ numComponents: 1 }), pw.pcr({ components: 2 }))];
  const ensemble = await pw.predictionEnsemble(members).fit(light);
  check("predictionEnsemble, with the member", ensemble.warnings.length === 1 && about(ensemble.warnings[0], "Member 1, Pipeline step 1"), ensemble.warnings.join(" / "));
  const together = await pw.crossValidate(pw.predictionEnsemble(members), light, { foldIds: four });
  check("and its crossValidate: every member in every fold", together.emConvergence.length === 8 && together.emConverged.every((v) => v === false) && together.emConvergence[1].location === "Member 2, Pipeline step 1" && together.emConvergence[1].converged, JSON.stringify(together.emConvergence[1]));
  const refused = async (what, run, words) => {
    const said = await refusal(run);
    check(what, said.includes("imputation of pcaImputerStep() did not converge") && said.includes("patworks:modelSelection:EMNotConverged") && said.includes(words), said);
  };
  await refused("randomSearch leaves it out", () => pw.randomSearch(() => template(), { k: [1, 2] }, light, { foldIds: four, numCandidates: 2 }), "allowNonconvergedEM: true");
  await refused("plsPathSearch leaves it out, and says what can rank it", () => pw.plsPathSearch([[short]], [1, 2], light, { foldIds: four }), "gridSearch ranks it");
  await refused("plsdaPathSearch leaves it out", () => pw.plsdaPathSearch([[short]], [1, 2], classed, { foldIds: four }), "Fewer components of the imputer");
  const paths = await pw.plsdaPathSearch([[imputer], [short]], [1, 2], classed, { foldIds: four, refit: false });
  check("and ranks the recipe whose imputations settled", same(paths.results.map((r) => r.passed ?? r.status === "passed"), [true, true, false, false]), JSON.stringify(paths.results));
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(() => template(), { k: [1] }, train, { ...inner, allowNonconvergedEM: true }), light, { method: "venetian", folds: 2 });
  check("nestedValidate, of the model of every outer fold", [1, 2].every((k) => warned(nested.warnings, `outer fold ${k} of 2`)), nested.warnings.join(" / "));
  const path = await pw.plsPathSearch([[imputer]], [1, 2], light, { foldIds: four });
  check("plsPathSearch over component counts of the model with gaps", path.results.every((r) => r.status === "passed") && path.bestCV.emConvergence.length === 4 && !path.warnings.some((w) => w.includes("NotConverged")));
}

console.log("\nNew rows that their channels do not determine\n");
{
  const two = fill({ numComponents: 2 });
  const lone = cut(fresh.take([1, 2, 3]), 1, 5, [1, fresh.cols]); // one channel left in the second row
  const fitted = await pw.pipeline(two, pw.pls({ components: 2 })).fit(light);
  const p = await fitted.predict(lone);
  const names = (warnings) => warnings?.length === 1 && warnings[0].includes(`Rows: ${lone.ids[1]}.`) && warnings[0].includes("patworks:missing:IllConditioned") && warnings[0].includes("all 2 scores");
  check("predict() fills with the minimum-norm estimate and names the row", p.values.every(Number.isFinite) && names(p.warnings), p.warnings?.join(" / "));
  check("no such warning of the next rows", (await fitted.predict(fresh)).warnings === undefined);
  const knn = await pw.pipeline(two, pw.knn({ neighbors: 3 })).fit(classed);
  check("the same before a classifier", names((await knn.predict(lone)).warnings));
  const none = cut(fresh.take([1, 2, 3]), 1, 5, [0, fresh.cols]);
  const all = await refusal(() => fitted.predict(none));
  check("a row without a single channel is refused by name", all.startsWith("ALL_MISSING patworks:missing:AllVariablesMissing") && all.includes(`Row ${none.ids[1]} has every variable missing`), all);
  const rest = await fitted.predict(none, { onError: "row" });
  check('and with { onError: "row" } the others are predicted', rest.failed.length === 1 && rest.failed[0].id === none.ids[1] && Number.isFinite(rest.values[0]) && Number.isNaN(rest.values[1]), JSON.stringify(rest.failed));
}

console.log("\nWhat is refused, and what is said\n");
{
  const pls = pw.pls({ components: 2 });
  const refuses = async (what, run, start, ...words) => {
    const said = await refusal(run);
    check(what, said.startsWith(start) && words.every((w) => said.includes(w)), said);
  };
  const { emptyRow, emptyColumn, fullRank } = upstream.refusals;
  await refuses("a calibration row without a single channel", () => imputedPls(500).fit(cut(gapped, 7, 100, [0, 9])), `ALL_MISSING ${emptyRow}`, "sample r7 has every variable missing");
  await refuses("a channel that no calibration row has, by its wavelength", () => imputedPls(500).fit(cut(gapped, 0, 1, [0, 1])), `ALL_MISSING ${emptyColumn}`, "The variable at 901 is missing in every calibration sample");
  await refuses("as many components as channels, with gaps", () => fit(cut(full, 1, 100, [1, 2]), { numComponents: 9 }), `COMPONENTS_UNAVAILABLE ${fullRank}`, "min(samples - 1, variables) = 9, here from 36 calibration rows of 9 variables; got 9");
  await refuses("and in a fold, which is named", () => pw.crossValidate(pw.pipeline(fill({ numComponents: 5 }), pls), gapped.take([0, 1, 2, 3, 4, 5, 6, 7]), { method: "venetian", folds: 4 }), `COMPONENTS_UNAVAILABLE ${fullRank}`, "fold 1 of 4", "from 6 calibration rows");
  await refuses("more than there are, without gaps", () => fit(full, { numComponents: 10 }), "COMPONENTS_UNAVAILABLE patworks:decomposition:TooManyComponents", "at most min(samples, variables) = 9");
  await refuses("one calibration row", () => fit(full.take([0]), { numComponents: 1 }), "TOO_FEW_ROWS patworks:decomposition:TooFewSamples");
  const ready = await fit(full, { numComponents: 2 });
  await refuses("spectra on another axis", () => ready.transform(new pw.Dataset({ ...full, axis: full.axis.slice(0, 3), X: full.X.slice(0, 3 * full.rows) })), "AXIS_MISMATCH");
  const infinite = new pw.Dataset({ ...gapped, X: gapped.X.map((v, k) => (k === 9 ? Infinity : v)) });
  await refuses("an infinite value, which is no gap", () => imputedPls(500).fit(infinite), "NON_FINITE patworks:preprocessing:InvalidMissingData", "r1");
  for (const [options, word] of [[{ numComponents: 0 }, "numComponents"], [{ numComponents: 1.5 }, "numComponents"], [{ maxIterations: 0 }, "maxIterations"], [{ tolerance: 0 }, "tolerance"], [{ tolerance: Infinity }, "tolerance"]]) await refuses(`the option ${JSON.stringify(options).replace("null", "Infinity")}`, () => fill(options), "INVALID_OPTION", word, "pcaImputerStep()");
  const fitted = await imputedPls(500).fit(gapped);
  await refuses("exportModel", () => pw.exportModel(fitted), `UNSUPPORTED_EXPORT ${upstream.routes.export}`, "Step 1 (PCAImputer) fills gaps by trimmed score regression", "fittedImputerStep()");
  const stopped = await imputedPls(1).fit(gapped);
  await refuses("and of one that did not converge, for the same reason", () => pw.exportModel(stopped), `UNSUPPORTED_EXPORT ${upstream.routes.export}`);
  await refuses("imputedCrossValidate, which says what to do", () => pw.imputedCrossValidate(pw.pipeline(pls), gapped, { foldIds, imputer: fill() }), `INVALID_OPTION ${upstream.routes.imputedCrossValidate}`, "first step of the pipeline and call crossValidate");
  // Not first: complete spectra pass through it, gaps do not reach it.
  const [behind, plain] = [await pw.pipeline(pw.snv(), fill(), pls).fit(full), await pw.pipeline(pw.snv(), pls).fit(full)];
  check("behind another step it leaves complete spectra as they are", same((await behind.predict(full)).values, (await plain.predict(full)).values));
  const later = await pw.crossValidate(pw.pipeline(pw.snv(), fill(), pls), full, { foldIds });
  check("and its place is still that of the pipeline", later.emConvergence.every((row) => row.location === "Pipeline step 2" && row.stage === 2 && row.terminationReason === "complete-data"), JSON.stringify(later.emConvergence[0]));
  await refuses("and gaps before it are refused, with its place", () => pw.pipeline(pw.snv(), fill(), pls).fit(gapped), "NON_FINITE", "are filled by PCAImputer only as the first step");
  await refuses("... in fitSteps() too", () => pw.fitSteps([pw.snv(), fill()], gapped), "NON_FINITE", "are filled by PCAImputer only as the first step.");
  await refuses("where there is no imputer, both are named", () => pw.pipeline(pw.snv(), pls).fit(gapped), "NON_FINITE", "are filled by pcaImputerStep() or fittedImputerStep() as the first step, or by pls()");
  await refuses("... for new rows too", async () => (await pw.pipeline(pw.snv(), pls).fit(full)).predict(gapped), "NON_FINITE", "are filled by pcaImputerStep() or fittedImputerStep() as the first step");
  const screened = (await pw.screenPLS({ first: [pw.fittedImputerStep(), pw.snv()] }, [1], gapped, { folds: 3 })).results.find((r) => r.status === "failed").errorMessage;
  check("... and by screenPLS, which does not take this one, the other alone", screened.includes("are filled by fittedImputerStep() as the first step") && !screened.includes("pcaImputerStep"), screened);
  // The calibration rows again: what the fit filled by iteration is filled otherwise in rows that are given, so they are not known again.
  await refuses("diagnostics() of the calibration rows, given again with their gaps: refused, and why", () => fitted.diagnostics(gapped, { cohort: "calibration" }), "NOT_CALIBRATION", "Rows with gaps are filled as new rows when they are given again; leave the dataset out");
  check("... and without them it is of the rows as they were filled", (await fitted.diagnostics()).rows.length === gapped.rows && (await fitted.diagnostics(undefined, { cohort: "calibration" })).rows.length === gapped.rows);
  const other = new pw.Dataset({ ...gapped, X: gapped.X.map((v) => (Number.isNaN(v) ? 0 : v)) });
  await refuses("... of other rows without a gap, without that sentence", () => fitted.diagnostics(other, { cohort: "calibration" }), "NOT_CALIBRATION", "(same ids, order and spectra).");
  const challenge = (model, calibration) => pw.challengeModel(model, full, "gain", [0.01], { limit: 1, calibration });
  await refuses("challengeModel() with such calibration rows: the reason is the gaps", () => challenge(fitted, gapped), "NOT_CALIBRATION patworks:validation:CalibrationMismatch", "calibration must be the rows the model was fitted on", "calibration has gaps (NaN)", "leave calibration out", "fittedImputerStep()");
  await refuses("... with others it is the rows", () => challenge(fitted, other), "NOT_CALIBRATION patworks:validation:CalibrationMismatch", "calibration must be the rows the model was fitted on");
  const byMeans = await pw.pipeline(pw.fittedImputerStep(), pls).fit(gapped);
  check("... and after fittedImputerStep(), which fills them alike, both take them", (await byMeans.diagnostics(gapped, { cohort: "calibration" })).rows.length === gapped.rows && (await challenge(byMeans, gapped)) !== undefined);
  const turned = gapped.take(gapped.ids.map((_, i) => gapped.rows - 1 - i));
  const filledOnce = await pw.pipeline(pw.pls({ components: 2, missingX: "em" })).fit(full);
  for (const [name, model] of [["fittedImputerStep()", byMeans], ["a fit that had no gaps to fill", filledOnce]]) {
    const said = [await refusal(() => model.diagnostics(turned, { cohort: "calibration" })), await refusal(() => challenge(model, turned))];
    check(`... so with other rows after ${name} the reason is the rows, gaps or not`, said[0].endsWith("(same ids, order and spectra).") && said[1].startsWith("NOT_CALIBRATION") && said[1].includes("must be the rows the model was fitted on") && !said[1].includes("gaps"), said.join(" / "));
  }
  const byEm = await pw.pipeline(pw.pls({ components: 2, missingX: "em" })).fit(gapped);
  await refuses('... and after missingX: "em", which fills by iteration too, it is the gaps', () => byEm.diagnostics(gapped, { cohort: "calibration" }), "NOT_CALIBRATION", "Rows with gaps are filled as new rows");
  await refuses("... in challengeModel() too", () => challenge(byEm, gapped), "NOT_CALIBRATION", "calibration has gaps (NaN)");
  // The routes that hand their steps to the engine in one piece, or keep them in branches.
  const routes = {
    screenPLS: () => pw.screenPLS({ first: [fill()] }, [1, 2], gapped, { folds: 3 }),
    bootstrapPLS: () => pw.bootstrapPLS(imputedPls(500), gapped, { numBootstraps: 50 }),
    preprocess: () => pw.preprocess(gapped, [fill()]),
    "columnTransformer()": () => pw.pipeline(pw.columnTransformer([["a", fill(), "all"]]), pls).fit(full),
  };
  for (const [name, run] of Object.entries(routes)) {
    const said = await refusal(run);
    check(`${name} takes no step of a later family`, /^(UNSUPPORTED_PIPELINE|INVALID_OPTION|INVALID_STEP)/.test(said) && said.includes("PCAImputer"), said);
  }
}

console.log("\nWhat the documents say of it\n");
{
  const text = (path) => readFileSync(new URL(path, root), "utf8").replace(/\s+/g, " ");
  const [readme, porting] = [text("README.md"), readFileSync(new URL("docs/PORTING.md", root), "utf8").split("\n").find((line) => line.startsWith("| `PCAImputer`"))];
  // Behind it these take complete spectra only, though the fit had gaps.
  const model = await imputedPls(500).fit(gapped);
  const some = gapped.take([0, 1, 2]);
  const complete = {
    sampleDiagnostics: (d) => model.sampleDiagnostics(d),
    studentizedResiduals: (d) => model.studentizedResiduals(d),
    regressionInfluence: (d) => model.regressionInfluence(d),
    cooksDistance: (d) => model.cooksDistance(d),
    modelContributions: (d) => model.modelContributions(d),
    plsInnerRelations: (d) => model.plsInnerRelations(d),
    limitOfDetection: (d) => pw.limitOfDetection(model, d),
    summarizeWorkflow: (d) => pw.summarizeWorkflow(model, d),
    propagateSpectralUncertainty: (d) => pw.propagateSpectralUncertainty(model, d === gapped ? some : d, { noiseSD: 0.01, numSimulations: 20 }),
  };
  const said = {};
  for (const [name, run] of Object.entries(complete)) said[name] = await refusal(() => run(gapped));
  const others = Object.entries(said).filter(([, words]) => !words.startsWith("NON_FINITE")).map(([name, words]) => `${name}: ${words}`);
  check("nine methods refuse rows with gaps behind it", !others.length, others.join(" / "));
  const unsaid = Object.keys(complete).flatMap((name) => [["README.md", readme.slice(readme.indexOf("### Gaps filled from a PCA"), readme.indexOf("### Steps that read columns"))], ["docs/PORTING.md", porting]].filter(([, words]) => !words.includes(name)).map(([file]) => `${name} in ${file}`));
  check("... and README.md and docs/PORTING.md name each of them", !unsaid.length, unsaid.join(", "));
  // The numbers of beer, rounded once.
  const three = (v) => v.toFixed(3);
  const errors = reference.cases.map((c) => three(c.rmsecv));
  check("README.md: the errors on beer are those of the independent calculation", readme.includes(`was ${errors.slice(0, 3).join(", ")} and ${errors[3]} with 1 to 4 components of the imputer, ${three(reference.columnMeans.rmsecv)} with column means`), `${errors.join(", ")}; ${three(reference.columnMeans.rmsecv)}`);
  // The Library: its example on the beer study, and the most components.
  const entry = text("docs/library/impute.md");
  const code = readFileSync(new URL("docs/library/impute.md", root), "utf8").match(/```js\n([^]*?)```/)[1];
  const printed = [];
  await new (async () => {}).constructor("pw", "cal", "print", code)(pw, study.role("calibration"), (line) => printed.push(line));
  const found = printed.map((line) => Number(line.match(/typical error (\S+?),? /)[1]));
  const [averages, one, two, three_, four_] = found;
  check(`docs/library/impute.md: on beer ${averages} by averages and ${found.slice(1).join(", ")} with 1 to 4 components, as it says`, entry.includes(`3 components came nearest (typical error ${three_} against ${averages} for averages), 1 was a little nearer, 2 no nearer, and 4 did not settle and were worse`) && one < averages && two === averages && three_ < one && four_ > averages && / not settled /.test(printed[4]), printed.join(" / "));
  const small24 = datasetOf(small.full.slice(0, 24).map((row, i) => [...row, ...row.map((v, j) => v * v + Math.sin(7 * i + 3 * j)), ...row.map((v, j) => Math.cos(5 * i + j * j)), ...row.map((v, j) => Math.sin(i * i + 11 * j))]), small.y.slice(0, 24));
  const most = cut(small24, 1, 100, [1, 2]);
  const ran = (await fit(most, { numComponents: 22, maxIterations: 1 })).stepDetails[0].numIterations === 1;
  check("... and at most two components fewer than samples, one fewer than channels", ran && (await refusal(() => fit(most, { numComponents: 23 }))).includes("= 23, here from 24 calibration rows of 36 variables; got 23") && entry.includes("at least two fewer than the calibration samples, and fewer than the channels"));
}

console.log("\nBefore pca(), for its missingX: \"em\"\n");
{
  const beer = study.role("calibration").window(1100, 1178);
  const holes = (d, at) => new pw.Dataset({ ...d, X: d.X.map((v, k) => (at.includes(k) ? NaN : v)) });
  const gapped = holes(beer, Array.from({ length: 14 }, (_, i) => (i * 113 + 7) % beer.X.length));
  const news = holes(study.role("test").window(1100, 1178), [3, 90, 171]);
  const em = await pw.pca({ numComponents: 2, missingX: "em" }).fit(gapped);
  const steps = await pw.fitSteps([pw.pcaImputerStep({ numComponents: 2 }), pw.pca({ numComponents: 2 })], gapped);
  const furthest = (a, b) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0);
  const theirs = em.scores;
  const calibration = furthest(steps.transformed.X, theirs);
  check(`pcaImputerStep() then pca() gives its scores of the calibration (${calibration.toExponential(1)} apart)`, theirs.length === beer.rows * 2 && calibration < 1e-12);
  const own = (await em.transform(news, { missingX: "tsr" })).scores;
  const there = (await steps.transform(news)).X;
  const apart = furthest(own, there);
  check(`... and nearly those of new spectra with gaps (${apart.toExponential(1)} apart, scores up to ${Math.max(...own.map(Math.abs)).toFixed(2)})`, own.length === there.length && apart > 0 && apart < 1e-3);
  check("... as the refusal of that option in a step says", (await refusal(() => pw.fitSteps([pw.pca({ missingX: "em" })], gapped))).includes("pcaImputerStep()"));
  em.dispose();
  steps.dispose();
}

finish();
