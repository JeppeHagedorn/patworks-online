#!/usr/bin/env node
// The steps that read columns about the samples (web/column-steps.js) through
// the public API: pw.loadingSpaceStandardizationStep(), a correction by every
// spectrum's own temperature, pw.metadataFunctionStep(), one by a function of
// the user's and what is known of each sample, and pw.groupCenterStep() with a
// groupField, the centre of each of the groups that a column names. And its
// steps that read the axis: pw.spectralRegistration(),
// pw.piecewiseSpectralRegistration() and pw.interpolateAxisStep(), and what
// domainInvariantPls() gives its steps of source and target.
//
//   node tools/check_columns.mjs
//
// What PATworks' own tests state (columns_patworks.json,
// tools/extract_columns_fixtures.py) on their spectra, and an independent
// calculation in NumPy on disturbed ones (columns_reference.json,
// tools/make_columns_reference.py), so that a value of another row or fold
// shows. Then what every step of a pipeline must do (tools/family_checks.mjs),
// and what is refused. The numbers of the method itself, without a pipeline,
// are held by tools/check_adaptation.mjs and crates/patworks-core.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8").replace(/\s+/g, " ");
const json = (path) => JSON.parse(readFileSync(new URL(`../crates/patworks-core/tests/fixtures/${path}`, import.meta.url), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, step } = familyChecks(pw);
const upstream = json("columns_patworks.json");
const reference = json("columns_reference.json");

const list = (count, value) => Array.from({ length: count }, (_, i) => value(i));
const apart = (a, b) => (a.length === b.length && a.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const same = (a, b) => a.length === b.length && a.length > 0 && a.every((v, i) => Object.is(v, b[i]));
const refuses = async (what, run, start, ...words) => {
  const said = await refusal(run);
  check(what, said.startsWith(start) && words.every((w) => said.includes(w)), said);
};

// ------------------------------------------- spectra that change with temperature
// (modelSpectra, modelScores and designedSet of LoadingSpaceStandardizationTest; `disturbed` as in the NumPy script.)

const W = list(60, (j) => j / 59);
const g = (centre, width) => W.map((w) => Math.exp(-(((w - centre) / width) ** 2)));
const minus = (a, b) => a.map((v, j) => v - b[j]);
const P0 = [g(0.25, 0.1), g(0.55, 0.14), g(0.8, 0.08)];
const P1 = [minus(g(0.3, 0.08), g(0.2, 0.08)), minus(g(0.62, 0.1), g(0.48, 0.1)), minus(g(0.84, 0.06), g(0.76, 0.06))].map((p) => p.map((v) => 0.15 * v));
const P2 = [g(0.25, 0.2), g(0.55, 0.25).map((v) => -v), g(0.8, 0.15)].map((p) => p.map((v) => 0.05 * v));
const spectra = (S, t, disturbed = 0) =>
  S.flatMap((s, i) => {
    const u = (t[i] - 40) / 20;
    return W.map((_, j) => s.reduce((sum, c, k) => sum + c * (P0[k][j] + u * P1[k][j] + u * u * P2[k][j]), 0) + disturbed * Math.sin(1.7 * (i + 1) * (j + 1) + 0.3 * (i + 1) + 0.9 * (j + 1)));
  });
const scores = (count, phase) => list(count, (i) => [1, 2, 3].map((k) => 0.6 + 0.35 * Math.sin(1.3 * (i + 1) * k + 0.7 * k + phase)));
const AXIS = Float64Array.from(W, (w) => upstream.lss.own.axis[0] + w * (upstream.lss.own.axis[1] - upstream.lss.own.axis[0]));
/** Spectra with the first score as y and `columns` ({ name: values }) about the samples. */
const datasetOf = (S, X, columns = {}, prefix = "s") =>
  new pw.Dataset({ name: "bands", axis: AXIS, axisName: "wavelength", axisUnit: "nm", responseName: "c1", responseUnit: "", X: Float64Array.from(X), y: Float64Array.from(S, (s) => s[0]), ids: S.map((_, i) => `${prefix}${i + 1}`), roles: S.map(() => "calibration"), sourceRows: S.map((_, i) => i), samples: Object.entries(columns).map(([name, values]) => ({ name, values })) });
/** A designed set: every sample at every level, sample by sample. */
const designed = ({ samples, levels, phase }, disturbed = 0, column = "Temperature") => {
  const [ids, t] = [list(samples * levels.length, (i) => Math.floor(i / levels.length)), list(samples * levels.length, (i) => levels[i % levels.length])];
  const S = ids.map((i) => scores(samples, phase)[i]);
  return datasetOf(S, spectra(S, t, disturbed), { [column]: t, SampleID: ids.map((i) => i + 1) }, "d");
};
/** Spectra of `S` at the temperatures `t`. */
const measured = (S, t, { disturbed = 0, column = "Temperature", prefix = "s" } = {}) => datasetOf(S, spectra(S, t, disturbed), { [column]: t }, prefix);
const calibrationAt = list(24, (i) => 20 + 40 * (0.5 + 0.5 * Math.sin(2.1 * (i + 1))));
const newAt = list(12, (i) => 20 + 40 * (0.5 + 0.5 * Math.cos(1.7 * (i + 1))));
const lss = (options) => pw.loadingSpaceStandardizationStep(options);
const changed = (data, name, values) => data.withSamples([{ name, values }], { replace: true });

console.log("LoadingSpaceStandardization: what PATworks' tests state\n");
const { pipeline: P, own: O, renamed: R, extrapolation: E, refusals, options } = upstream.lss;
const design = designed(P.design);
{
  const calibration = measured(scores(P.calibration.rows, P.calibration.phase), calibrationAt);
  const fresh = measured(scores(P.newRows.rows, P.newRows.phase), newAt, { prefix: "n" });
  const foldIds = list(calibration.rows, (i) => i % P.folds);
  const pls = pw.pls({ components: P.plsComponents });
  const template = pw.pipeline(lss({ numComponents: P.numComponents, xExternal: design }), pls);
  const fitted = await template.fit(calibration);
  within("pipelineStepIsFittedInsideEveryFold: new rows by their own temperatures", apart((await fitted.predict(fresh)).values, fresh.y), P.predicted);
  within("... RMSECV with the step", (await pw.crossValidate(template, calibration, { foldIds })).rmse, P.rmsecvBelow);
  const raw = await pw.crossValidate(pw.pipeline(pls), calibration, { foldIds });
  check(`... and without it: ${raw.rmse.toPrecision(3)}`, raw.rmse > P.uncorrectedAbove && raw.rmse.toPrecision(3) === "0.0134");
  await refuses("... predict without the temperatures", () => fitted.predict(fresh.withoutSamples()), `MISSING_TEMPERATURE ${P.withoutTemperature}`, '"Temperature"');
}
{
  const data = designed(O.design);
  const own = lss({ numComponents: 3 });
  const fitted = await pw.fitSteps([own], data);
  const out = await fitted.transform(data);
  const S = scores(O.design.samples, O.design.phase);
  within("spectralDataDesignIsCrossValidatedBySample: every sample at 37.5 degrees", apart(out.X, spectra(list(data.rows, (i) => S[Math.floor(i / 4)]), list(data.rows, () => O.reference))), O.tolerance);
  check("... on the axis of the data, and the design is the data's own", same(out.axis, data.axis) && fitted.stepDetails[0].designSource === "X" && fitted.stepDetails[0].effectiveReferenceTemperature === O.reference, JSON.stringify(fitted.stepDetails[0])?.slice(0, 200));
  const template = pw.pipeline(own, pw.pls({ components: 3 }));
  const cv = await pw.crossValidate(template, data, { foldIds: list(data.rows, (i) => Math.floor(i / 4) % O.folds) });
  within("... RMSECV when folds hold out whole samples", cv.rmse, O.rmsecvBelow);
  const grouped = await pw.crossValidate(template, data.withGroups("SampleID"), { method: "groups", folds: O.folds });
  within('... and with withGroups("SampleID") and { method: "groups" }', grouped.rmse, O.rmsecvBelow);
}
{
  const { rows, phase, temperatures } = R.calibration;
  const [S, pressed] = [scores(rows, phase), designed(P.design, 0, R.column)];
  const own = await pw.fitSteps([lss({ numComponents: 3 })], design);
  const external = await pw.fitSteps([lss({ numComponents: 3, xExternal: design })], measured(S, temperatures));
  const renamed = await pw.fitSteps([lss({ numComponents: 3, temperatureField: R.column, xExternal: pressed })], measured(S, temperatures, { column: R.column }));
  check("externalBlockGivesTheSameModel: designSource", external.stepDetails[0].designSource === R.designSource);
  const flat = ({ stepDetails: [s] }) => s.coefficients.flat(Infinity);
  within("... the same coefficients as from the set itself", Math.max(...[external, renamed].map((f) => apart(flat(f), flat(own)))), R.tolerance);
  within("... and corrected spectra, whatever the column is called", apart((await renamed.transform(measured(S, temperatures, { column: R.column }))).X, (await own.transform(measured(S, temperatures))).X), R.tolerance);
  await refuses("... a column of another name", () => renamed.transform(measured(S, temperatures)), "MISSING_TEMPERATURE", `"${R.column}"`, "Temperature");
}
{
  const { rows, phase, temperatures } = E.rows;
  const [S, build] = [scores(rows, phase), (extrapolation) => pw.fitSteps([lss({ numComponents: 3, referenceTemperature: E.reference, extrapolation, xExternal: design })], design)];
  const data = measured(S, temperatures);
  const strict = await build("error");
  await refuses("temperaturesOutsideTheDesignedRange…: refused, and the rows named", () => strict.transform(data), `OUT_OF_RANGE ${E.error}`, "s1, s3", "20 to 60", "15 to 70", '"allow"');
  const [lenient, allowing] = [await build("warn"), await build("allow")];
  await lenient.transform(data);
  check('... "warn" says so', lenient.rowWarnings.length === 1 && lenient.rowWarnings[0].includes("s1, s3") && lenient.rowWarnings[0].includes(E.error) && !lenient.warnings.length, lenient.rowWarnings.join(" / "));
  await lenient.transform(data.take([E.inside]));
  const silent = await allowing.transform(data);
  check('... "allow" says nothing, nor does "warn" of a row in the range', !allowing.rowWarnings.length && !lenient.rowWarnings.length);
  within("... and the quadratic model is right there too", apart(silent.X, spectra(S, temperatures.map(() => E.reference))), E.tolerance);
  check("... a spectrum at the reference temperature stays as it is", same((await strict.transform(data.take([E.inside]))).X, data.take([E.inside]).X));
}

console.log("\nLoadingSpaceStandardization against NumPy, on disturbed spectra\n");
const L = reference.lss;
const disturbed = { disturbed: L.disturbed };
const rough = { design: designed(P.design, L.disturbed), calibration: measured(scores(24, 0), calibrationAt, disturbed), fresh: measured(scores(12, 0.4), newAt, { ...disturbed, prefix: "n" }) };
{
  const { design, calibration, fresh } = rough;
  const foldIds = list(24, (i) => i % 4);
  const pls = pw.pls({ components: L.plsComponents });
  const before = { window: pw.selectRange({ ranges: [[AXIS[10], AXIS[44]]] }), scaled: pw.snv() };
  for (const { name, options, corrected, crossValidated, predicted } of L.cases) {
    const own = lss({ ...options, xExternal: design });
    const first = before[name] ? [before[name]] : [];
    const chain = await pw.fitSteps([...first, own], calibration);
    const { X, cols } = await chain.transform(fresh);
    within(`${name}: corrected spectra`, apart([0, 7].flatMap((i) => Array.from(X.slice(i * cols, (i + 1) * cols))), corrected.flat()), 1e-10);
    const template = pw.pipeline(...first, own, pls);
    within("... predictions of every fold, each with its own fit", apart((await pw.crossValidate(template, calibration, { foldIds })).predictions.values, crossValidated), 1e-9);
    within("... predictions of new rows by their own temperatures", apart((await (await template.fit(calibration)).predict(fresh)).values, predicted), 1e-9);
  }
  const own = designed(O.design, L.disturbed);
  const cv = await pw.crossValidate(pw.pipeline(lss(L.own.options), pls), own, { foldIds: list(32, (i) => Math.floor(i / 4) % 4) });
  within("own: the design is that of each fold's training rows", apart(cv.predictions.values, L.own.crossValidated), 1e-9);
}

await step("LoadingSpaceStandardization", lss, {
  data: rough.calibration,
  settings: [
    { numComponents: 3, xExternal: rough.design },
    { numComponents: 2, polynomialOrder: 1, referenceTemperature: 25, extrapolation: "warn", levelTolerance: 0.5, externalTemperature: list(24, (i) => P.design.levels[i % 4]), externalSampleIDs: list(24, (i) => `sample ${Math.floor(i / 4)}`), xExternal: list(24, (i) => Array.from(rough.design.X.slice(i * 60, (i + 1) * 60))) },
  ],
  before: pw.pls({ components: 3 }),
});
{
  console.log("\n(the rows it is fitted on are the designed set: every fold holds out whole samples)");
  // By level, so that the folds i % 4 of the shared check hold out samples 1 and 5, 2 and 6, ...
  const own = designed(O.design, L.disturbed);
  const data = own.take(list(32, (i) => (i % 8) * 4 + Math.floor(i / 8))).withGroups("SampleID");
  await step("LoadingSpaceStandardization", lss, { data, settings: [{ numComponents: 3 }, { numComponents: 1, polynomialOrder: 1 }], before: pw.pls({ components: 3 }) });
}

console.log("\nLoadingSpaceStandardization: every route takes the temperature of the rows it has\n");
{
  const { design, calibration, fresh } = rough;
  const own = lss({ numComponents: 3, xExternal: design });
  const plain = lss({ numComponents: 3, xExternal: list(24, (i) => Array.from(design.X.slice(i * 60, (i + 1) * 60))), externalTemperature: design.samples.column("Temperature").values, externalSampleIDs: list(24, (i) => Math.floor(i / 4)) });
  const corrected = async (data) => {
    const chain = await pw.fitSteps([own], calibration);
    return chain.transform(data);
  };
  const [before, after] = [await corrected(calibration), await corrected(fresh)];
  check("a designed set as a dataset, or as lists, is one and the same", same((await (await pw.fitSteps([plain], calibration)).transform(fresh)).X, after.X));
  const classed = pw.datasets.withClasses(before, (row) => (row.reference > 0.6 ? "high" : "low"), { name: "level" });
  const labelled = new pw.Dataset({ ...calibration, classes: classed.classes, className: "level" });
  // Rows corrected beforehand, each by its own temperature (the designed set is the same in every fold), give the same as the step in the pipeline.
  const foldIds = list(24, (i) => i % 4);
  const said = (p) => Array.from(p.labels ?? p.values);
  for (const [name, model] of Object.entries({ "pls()": pw.pls({ components: 2 }), "knnRegression()": pw.knnRegression({ neighbors: 3 }), "lssvm()": pw.lssvm(), "plsda()": pw.plsda({ components: 2 }), "knn()": pw.knn({ neighbors: 3 }), "simca()": pw.simca({ components: 1 }) })) {
    const [template, alone] = [pw.pipeline(own, model), pw.pipeline(model)];
    const cv = await pw.crossValidate(template, labelled, { foldIds });
    const [a, b] = [await template.fit(labelled), await alone.fit(classed)];
    check(`${name}: cross-validation and prediction`, same(said(cv.predictions), said((await pw.crossValidate(alone, classed, { foldIds })).predictions)) && same(said(await a.predict(fresh)), said(await b.predict(after))));
  }
  const template = pw.pipeline(own, pw.pls({ components: 2 }));
  const conformal = await pw.splitConformal(template, { coverage: 0.8 }).fit(calibration);
  const alone = await pw.splitConformal(pw.pipeline(pw.pls({ components: 2 })), { coverage: 0.8 }).fit(before);
  const [i, j] = [await conformal.predict(fresh), await alone.predict(after)];
  check("splitConformal", same(Array.from(i.lower), Array.from(j.lower)));
  const ensemble = await pw.predictionEnsemble([template, pw.pipeline(own, pw.pcr({ components: 3 }))]).fit(calibration);
  const without = await pw.predictionEnsemble([pw.pipeline(pw.pls({ components: 2 })), pw.pipeline(pw.pcr({ components: 3 }))]).fit(before);
  check("predictionEnsemble", same(said(await ensemble.predict(fresh)), said(await without.predict(after))));
  const path = await pw.plsPathSearch([[own]], [1, 2, 3], calibration, { foldIds });
  const flat = await pw.plsPathSearch([[]], [1, 2, 3], before, { foldIds });
  check("plsPathSearch", same(path.results.map((r) => r.score), flat.results.map((r) => r.score)), JSON.stringify(path.results[0]));
  const { order } = await pw.selectSamples(calibration, { count: 8, steps: [own] });
  check("selectSamples", same(order, (await pw.selectSamples(before, { count: 8 })).order), order.join(" "));

  const hot = changed(fresh, "Temperature", newAt.map((t, i) => (i === 2 ? 75 : t)));
  const lenient = await pw.pipeline(lss({ numComponents: 3, xExternal: design, extrapolation: "warn" }), pw.pls({ components: 2 })).fit(calibration);
  const p = await lenient.predict(hot);
  check('extrapolation "warn": predict() names the row, and says nothing of the next rows', p.warnings?.length === 1 && p.warnings[0].includes("n3") && (await lenient.predict(fresh)).warnings === undefined, p.warnings?.join(" / "));
  const strict = await template.fit(calibration);
  const rows = await strict.predict(hot, { onError: "row" });
  check('"error" with { onError: "row" }: the others are predicted', rows.failed.length === 1 && rows.failed[0].id === "n3" && rows.failed[0].code === "OUT_OF_RANGE" && rows.values.filter(Number.isFinite).length === 11, JSON.stringify(rows.failed));
  const cv = await pw.crossValidate(pw.pipeline(lss({ numComponents: 3, xExternal: design, extrapolation: "warn" }), pw.pls({ components: 2 })), changed(calibration, "Temperature", calibrationAt.map((t, i) => (i === 5 ? 18 : t))), { foldIds });
  check("... crossValidate says it of the row in its fold", cv.warnings.some((w) => w.includes("s6") && w.includes("fold 2")), cv.warnings.join(" / "));

  // Every other route that predicts or estimates an error says it too, once for each time the row is predicted.
  const step = lss({ numComponents: 3, xExternal: design, extrapolation: "warn" });
  const wide = pw.pipeline(step, pw.pls({ components: 2 }));
  const odd = (data) => changed(data, "Temperature", calibrationAt.map((t, i) => (i === 5 ? 18 : t)));
  const about = (warnings, id) => (warnings ?? []).filter((text) => text.includes("outside the designed range") && text.includes(`: ${id};`));
  const once = (what, warnings, id, start = "") => check(`... ${what}`, about(warnings, id).length === 1 && about(warnings, id)[0].startsWith(start), (warnings ?? []).join(" / "));
  const members = [wide, pw.pipeline(step, pw.pcr({ components: 3 }))];
  const mean = await pw.predictionEnsemble(members).fit(calibration);
  once("predict() of an ensemble, once though both members say it", (await mean.predict(hot)).warnings, "n3");
  const interval = await pw.splitConformal(wide, { coverage: 0.8 }).fit(calibration);
  once("of a conformal model", (await interval.predict(hot)).warnings, "n3");
  once("of a bias correction", (await (await pw.biasCorrected(lenient).fit(calibration)).predict(hot)).warnings, "n3");
  once("of a bias correction of an ensemble", (await (await pw.biasCorrected(mean).fit(calibration)).predict(hot)).warnings, "n3");
  const silent = { ensemble: await mean.predict(fresh), conformal: await interval.predict(fresh) };
  check("... and nothing of rows in the range", Object.values(silent).every((p) => !("warnings" in p)) && !mean.warnings.length, JSON.stringify(Object.keys(silent)));
  // The rows that such a model was fitted on.
  for (const [k, name] of ["Member 1: ", "Member 2: "].entries()) check(`the fit of an ensemble says it of its calibration rows, ${name.trim()}`, about((await pw.predictionEnsemble(members).fit(odd(calibration))).warnings, "s6").filter((text) => text.startsWith(name)).length === 1, String(k));
  const weighted = (await pw.predictionEnsemble(members, { cvWeighting: true }).fit(odd(calibration))).warnings;
  check("... and of the rows its weights are from", [1, 2].every((k) => about(weighted, "s6").filter((text) => text.startsWith(`Weight of member ${k}: Cross-validation fold `)).length === 1), weighted.join(" / "));
  const parts = [calibration.take(list(12, (i) => i + 12)), odd(calibration).take(list(12, (i) => i))];
  once("fitCalibration() of a conformal model, of its calibration rows", (await pw.splitConformal(wide, { coverage: 0.8 }).fitCalibration(...parts)).warnings, "s6", "The calibration rows: ");
  once("of its training rows", (await pw.splitConformal(wide, { coverage: 0.8 }).fitCalibration(...parts.toReversed())).warnings, "s6", "The proper-training rows: ");
  once("the fit of a bias correction", (await pw.biasCorrected(lenient).fit(odd(calibration))).warnings, "s6", "The reference rows: ");
  const place = "Cross-validation fold 2 of 4: ";
  const graded = odd(labelled);
  const kinds = pw.pipeline(step, pw.plsda({ components: 2 }));
  once("crossValidate of plsda(), once for all its numbers of components", (await pw.crossValidate(kinds, graded, { foldIds })).warnings, "s6", place);
  once("by splits", (await pw.crossValidate(kinds, graded, { splits: list(4, (k) => ({ trainIndices: list(24, (i) => i).filter((i) => i % 4 !== k), testIndices: list(24, (i) => i).filter((i) => i % 4 === k) })) })).warnings, "s6", place);
  once("of an ensemble", (await pw.crossValidate(pw.predictionEnsemble(members), odd(calibration), { foldIds })).warnings, "s6", place);
  once("plsdaPathSearch", (await pw.plsdaPathSearch([[step]], [1, 2], graded, { foldIds })).warnings, "s6", `Candidate 0: ${place}`);
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(({ components }) => pw.pipeline(step, pw.pls({ components })), { components: [1, 2] }, train, inner), odd(calibration), { foldIds, numInnerFolds: 2 });
  once("nestedValidate, of its outer fold", nested.warnings, "s6", "Outer fold 2 of 4: ");
}

console.log("\nLoadingSpaceStandardization: what is refused, and what is said\n");
{
  const { calibration } = rough;
  const pls = pw.pls({ components: 2 });
  const fit = (options, data = calibration) => pw.pipeline(lss({ numComponents: 3, ...options }), pls).fit(data);
  const id = (name) => `patworks:adaptation:${name}`;
  const t = Array.from(design.samples.column("Temperature").values);
  const plain = { xExternal: list(24, (i) => Array.from(design.X.slice(i * 60, (i + 1) * 60))), externalTemperature: t, externalSampleIDs: list(24, (i) => `m${Math.floor(i / 4)}`) };
  const { externalTemperature: _t, ...cold } = plain;
  const { externalSampleIDs: _i, ...nameless } = plain;
  await refuses("its own rows without temperatures", () => fit({}, design.withoutSamples()), `MISSING_TEMPERATURE ${id("MissingTemperature")}`, "designed set", '"Temperature"');
  await refuses("... and without sample labels", () => fit({}, calibration), `INVALID_LABELS ${id("MissingSampleIDs")}`, "sampleIDField", '"SampleID"');
  await refuses("a temperature that is missing, by its row", () => fit({}, changed(design, "Temperature", [NaN, ...t.slice(1)])), `INVALID_TEMPERATURE ${id("InvalidTemperature")}`, "d1");
  await refuses("... that is infinite", () => fit({ xExternal: design }, changed(calibration, "Temperature", calibrationAt.map((v, i) => (i === 3 ? Infinity : v)))), `INVALID_TEMPERATURE ${id("InvalidTemperature")}`, "infinite for s4");
  await refuses("temperatures as text", () => fit({}, changed(design, "Temperature", t.map((v) => `T${v}`))), `INVALID_TEMPERATURE ${id("InvalidTemperature")}`, "holds text");
  await refuses("a sample label that is missing", () => fit({}, changed(design, "SampleID", ["", ...plain.externalSampleIDs.slice(1)])), `INVALID_LABELS ${id("InvalidSampleIDs")}`, "d1");
  await refuses("a designed set without temperatures", () => fit(cold), `MISSING_TEMPERATURE ${id("MissingTemperature")}`, "externalTemperature");
  await refuses("... or labels", () => fit(nameless), `INVALID_LABELS ${id("MissingSampleIDs")}`, "externalSampleIDs");
  await refuses("... with too few temperatures", () => fit({ ...plain, externalTemperature: t.slice(1) }), `SHAPE_MISMATCH ${id("TemperatureSize")}`, "24", "23");
  await refuses("... or labels", () => fit({ ...plain, externalSampleIDs: plain.externalSampleIDs.slice(1) }), `SHAPE_MISMATCH ${id("SampleIDsSize")}`, "24", "23");
  await refuses("... as a dataset without the column", () => fit({ xExternal: calibration.withoutSamples() }), `MISSING_TEMPERATURE ${id("MissingTemperature")}`, "xExternal");
  await refuses("temperatures of no designed set", () => fit({ externalTemperature: t }), "INVALID_OPTION", "xExternal", "not given");
  await refuses("one sample lacks one level", () => fit({}, design.take(list(23, (i) => i + 1))), `INVALID_DESIGN ${id("IncompleteDesign")}`, 'withGroups("SampleID")', '{ method: "groups" }');
  await refuses("... and in a fold that splits samples, by the fold", () => pw.crossValidate(pw.pipeline(lss({ numComponents: 3 }), pls), design, { foldIds: list(24, (i) => Math.floor(i / 4) === 0 ? i % 2 : 2 + (i % 2)) }), `INVALID_DESIGN ${id("IncompleteDesign")}`, "fold 1 of 4", "hold out whole samples");
  await refuses("... in a designed set given for it, without that advice", () => fit({ xExternal: design.take(list(23, (i) => i + 1)) }), `INVALID_DESIGN ${id("IncompleteDesign")}`, "nearly equal temperatures. (patworks:");
  await refuses("two levels for a quadratic", () => fit({ xExternal: designed({ ...P.design, levels: refusals.twoLevels }) }), `INVALID_DESIGN ${id("TooFewLevels")}`);
  await refuses("more factors than the designed set has", () => fit({ xExternal: design, numComponents: refusals.tooManyComponents }), `COMPONENTS_UNAVAILABLE ${id("TooManyComponents")}`);
  await refuses("a reference outside the design", () => fit({ xExternal: design, referenceTemperature: refusals.reference }), `INVALID_OPTION ${id("ReferenceOutOfRange")}`);
  const n = refusals.narrower;
  const narrow = new pw.Dataset({ ...calibration, axis: AXIS.slice(0, n), X: calibration.X.filter((_, k) => k % 60 < n) });
  await refuses("a designed set of other variables", () => fit({ xExternal: design }, narrow), `SHAPE_MISMATCH ${id("ExternalWidth")}`, "60 variables, 1100 to 2200", "50 variables");
  await refuses("... as many, at other wavelengths", () => fit({ xExternal: new pw.Dataset({ ...design, axis: AXIS.map((v) => v + 5) }) }), `SHAPE_MISMATCH ${id("ExternalWidth")}`, "1105 to 2205");
  await refuses("... behind computed features", () => pw.pipeline(pw.pca({ numComponents: 4 }), lss({ numComponents: 2, xExternal: design }), pls).fit(calibration), `SHAPE_MISMATCH ${id("ExternalWidth")}`, "4 variables");
  for (const wrong of [...options.refused, { referenceTemperature: Infinity }, { temperatureField: "" }, { temperatureField: 3 }, { sampleIDField: " " }]) await refuses(JSON.stringify(wrong), () => lss(wrong), "INVALID_OPTION", Object.keys(wrong)[0]);
  const chosen = { numComponents: 5, polynomialOrder: 3, referenceTemperature: 25, temperatureField: "Pressure", extrapolation: "warn", levelTolerance: 0.5 };
  check("its options are read back", Object.entries(chosen).every(([key, value]) => lss(chosen)[key] === value));
  const fitted = await fit({ xExternal: design });
  await refuses("exportModel", () => pw.exportModel(fitted), "UNSUPPORTED_EXPORT", "LoadingSpaceStandardization", "temperature");
  await refuses("the function's own object as a step", () => pw.pipeline(pw.loadingSpaceStandardization({ numComponents: 3 }), pls), "UNSUPPORTED_PIPELINE", "As a step of a pipeline it is loadingSpaceStandardizationStep()");
  const inside = [["bootstrapPLS", () => pw.bootstrapPLS(pw.pipeline(lss({ numComponents: 3, xExternal: design }), pls), calibration, { numBootstraps: 50 })], ["columnTransformer()", () => pw.pipeline(pw.columnTransformer([["a", lss({ numComponents: 3, xExternal: design }), "all"]]), pls).fit(calibration)]];
  for (const [name, run] of inside) {
    const said = await refusal(run);
    check(`${name} takes no step of a later family`, /^(UNSUPPORTED_PIPELINE|INVALID_OPTION|INVALID_STEP)/.test(said) && said.includes("LoadingSpaceStandardization"), said);
  }
}

// ================================================== a function of one's own

const own = (options) => pw.metadataFunctionStep(options);
/** `data` with other spectra: what the functions here return. */
const withX = (data, value) => ({ rows: data.rows, cols: data.cols, X: data.X.map((v, k) => value(v, Math.floor(k / data.cols), k % data.cols)) });

console.log("\nMetadataFunctionTransformer: what PATworks' tests state\n");
const M = upstream.metadata;
{
  const small = (X, columns) => new pw.Dataset({ name: "small", axis: Float64Array.from(X[0], (_, j) => j + 1), axisName: "channel", axisUnit: "", responseName: "", responseUnit: "", X: Float64Array.from(X.flat()), y: new Float64Array(X.length).fill(NaN), ids: X.map((_, i) => `r${i + 1}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), samples: Object.entries(columns).map(([name, values]) => ({ name, values })) });
  const given = async (options, data) => (await pw.fitSteps([own(options)], data)).transformed.X;
  for (const { func, key, values, expected } of M.helpers.cases) within(`predefinedMetadataFunctionsUseRawFieldNames: ${func}`, apart(await given({ func, metadataFields: key }, small(M.helpers.X, { [key]: values })), expected.flat()), M.helpers.tolerance);
  within("... of a column that is called otherwise", apart(await given({ func: "scaleByFactor", metadataFields: { factor: "Dilution factor" } }, small(M.helpers.X, { "Dilution factor": [2, 3] })), M.helpers.cases[1].expected.flat()), M.helpers.tolerance);
  check("metadataFunctionAcceptsQualifiedBuiltinHandle: the helper's name, PATworks' name of it and the function are one", new Set(["addOffset", "patworks.adaptation.addOffset", pw.addOffset].map((func) => JSON.stringify(own({ func, metadataFields: "offset" })))).size === 1);
  const { X, offset, ignored, expected, tolerance } = M.declaredOnly;
  within("customFunctionReceivesOnlyDeclaredMetadata", apart(await given({ func: (x, m) => withX(x, (v, i) => v + m.offset[i] + 100 * ("ignored" in m)), metadataFields: "offset" }, small(X, { offset, ignored })), expected.flat()), tolerance);
  let calls = 0;
  const counting = own({ func: (x) => (calls++, x) });
  check("fittingDoesNotExecuteCustomFunction: nor does making the step", calls === 0);
  const fitted = await pw.fitSteps([counting], small(M.helpers.X, {}));
  check("... a fit with its transform calls it once, as fitTransform", calls === 1);
  await fitted.transform(small(M.helpers.X, {}));
  check("... and a transform once", calls === 2);
  const { missing, signature, names, zero } = M.refusals;
  await refuses("missingRequestedMetadataFailsDuringTransformation", () => given({ func: "addOffset", metadataFields: "offset" }, small(X, { Offset: [3] })), `NO_METADATA ${missing}`, '"offset"', "Offset");
  await refuses("callableMetadataDeclarationIsCheckedDuringFitting", () => own({ func: "subtractReference", metadataFields: "offset" }), `INVALID_OPTION ${signature}`, "reference", '{ factor: "Dilution factor" }');
  await refuses("duplicateMetadataNamesAreRejected", () => own({ func: "addOffset", metadataFields: ["offset", "offset"] }), `INVALID_OPTION ${names}`);
  await refuses("reservedMetadataNamesAreRejected", () => own({ func: (x, m) => x, metadataFields: "X" }), `INVALID_OPTION ${names}`);
  await refuses("referenceDivisionRejectsZeroValues, and the row is named", () => given({ func: "divideByReference", metadataFields: "reference" }, small(M.helpers.X, { reference: [1, 0] })), `INVALID_OPTION ${zero}`, "r2");
}
{
  // searchSlicesRowMetadataAndKeepsStaticReferencesUnchanged (its static reference is a constant of the function here)
  const { rows, folds, components, bestScoreBelow, tolerance } = M.search;
  const base = list(rows, (i) => [i - 5.5, Math.sin(i + 1)]);
  const factor = list(rows, (i) => 1 + (i + 1) / 10);
  const y = base.map(([a, b]) => 2 * a + 4 * b + 3);
  const data = new pw.Dataset({ name: "search", axis: Float64Array.of(1, 2), axisName: "channel", axisUnit: "", responseName: "y", responseUnit: "", X: Float64Array.from(base.flatMap((row, i) => row.map((v) => v * factor[i]))), y: Float64Array.from(y), ids: list(rows, (i) => `s${i + 1}`), roles: Array(rows).fill("calibration"), sourceRows: list(rows, (i) => i), samples: [{ name: "factor", values: factor }] });
  const correct = (x, m) => {
    if (m.factor.length !== x.rows) throw new Error("the factors must be those of the rows at hand");
    return withX(x, (v, i) => v / m.factor[i]);
  };
  const result = await pw.gridSearch(({ k }) => pw.pipeline(own({ func: correct, metadataFields: "factor" }), pw.pls({ components: k, scale: false })), { k: [components] }, data, { foldIds: list(rows, (i) => i % folds) });
  within("searchSlicesRowMetadata…: the best score", result.bestScore, bestScoreBelow);
  within("... and the best estimator's predictions", apart((await result.bestEstimator.predict(data)).values, y), tolerance);
}
{
  // propagateSpectralUncertaintyTilesPerRowMetadata
  const { rows, cols, predicted, options, nominal, mean, missing } = M.propagation;
  const wn = Float64Array.from({ length: cols }, (_, j) => 900 + (800 * j) / (cols - 1));
  const c = list(rows, (i) => 1 + (9 * i) / (rows - 1));
  const factor = list(rows, (i) => 1 + 0.1 * (i + 1));
  const X = Float64Array.from(c.flatMap((v, i) => Array.from(wn, (w, j) => v * Math.exp(-(((w - 1300) / 45) ** 2)) + 0.01 * Math.sin((i + 1) * (j + 1)))));
  const data = new pw.Dataset({ name: "propagation", axis: wn, axisName: "wavenumber", axisUnit: "cm-1", responseName: "c", responseUnit: "", X, y: Float64Array.from(c), ids: list(rows, (i) => `s${i + 1}`), roles: Array(rows).fill("calibration"), sourceRows: list(rows, (i) => i), samples: [{ name: "factor", values: factor }] });
  const fitted = await pw.pipeline(own({ func: "scaleByFactor", metadataFields: "factor" }), pw.pls({ components: 2 })).fit(data);
  const few = data.take(list(predicted, (i) => i));
  const [report, alone] = [await pw.propagateSpectralUncertainty(fitted, few, options), (await fitted.predict(few)).values];
  within("propagateSpectralUncertaintyTilesPerRowMetadata: the prediction", apart(report.nominalPrediction, alone), nominal);
  within("... and the mean of the copies, each with the factor of its spectrum", apart(report.monteCarloMean, alone), mean);
  await refuses("... without the factors", () => pw.propagateSpectralUncertainty(fitted, few.withoutSamples(), { noiseSD: 0.01, numSimulations: 20 }), `NO_METADATA ${missing}`);
}

console.log("\nMetadataFunctionTransformer against NumPy: a path length and one of two cells per row\n");
const about = (n) => ({ path: list(n, (i) => 0.8 + 0.05 * ((i * 7) % 9)), "Cell no.": list(n, (i) => ["A", "B"][Math.floor(i / 2) % 2]) });
const blanks = { A: W.map((w) => 0.05 + 0.1 * w), B: W.map((w) => 0.2 - 0.15 * w * w) };
const raw = (S, prefix) => {
  const columns = about(S.length);
  const pure = spectra(S, S.map(() => 40), reference.metadata.disturbed);
  return datasetOf(S, pure.map((v, k) => v * columns.path[Math.floor(k / 60)] + blanks[columns["Cell no."][Math.floor(k / 60)]][k % 60]), columns, prefix);
};
const [calibration, fresh] = [raw(scores(24, 0), "s"), raw(scores(12, 0.4), "n")];
const foldIds = list(24, (i) => i % 4);
const fields = { path: "path", cell: "Cell no." };
const correctCell = (x, { path, cell }) => withX(x, (v, i, j) => (v - blanks[cell[i]][j]) / path[i]);
const bandRatios = (x, m) => {
  const { X } = correctCell(x, m);
  const mean = (i, from, to) => X.slice(i * x.cols + from, i * x.cols + to).reduce((a, b) => a + b) / (to - from);
  return list(x.rows, (i) => [[5, 15], [25, 35], [44, 54]].map(([from, to]) => mean(i, from, to) / mean(i, 35, 44)));
};
const steps = { corrected: own({ func: correctCell, metadataFields: fields }), bands: own({ func: bandRatios, metadataFields: fields, preserveFeatures: false }) };
for (const { name, plsComponents, crossValidated, predicted } of reference.metadata.cases) {
  const template = pw.pipeline(steps[name], pw.pls({ components: plsComponents, scale: false }));
  within(`${name}: predictions of every fold`, apart((await pw.crossValidate(template, calibration, { foldIds })).predictions.values, crossValidated), 1e-9);
  within("... and of new rows, by their own columns", apart((await (await template.fit(calibration)).predict(fresh)).values, predicted), 1e-9);
}

await step("MetadataFunctionTransformer", own, {
  data: calibration,
  settings: [{ func: "scaleByFactor", metadataFields: { factor: "path" } }, { func: "divideByReference", metadataFields: { reference: "path" }, validate: false }],
  before: pw.pls({ components: 2 }),
});

console.log("\nMetadataFunctionTransformer: every route calls the function with the columns of the rows it has\n");
{
  const classed = (data) => new pw.Dataset({ ...data, classes: data.ids.map((_, i) => (scores(24, 0)[i % 24][0] > 0.6 ? "high" : "low")), className: "level" });
  const chain = await pw.fitSteps([steps.corrected], calibration);
  const [before, after] = [classed(await chain.transform(calibration)), await chain.transform(fresh)];
  const labelled = classed(calibration);
  const said = (p) => Array.from(p.labels ?? p.values);
  for (const [name, model] of Object.entries({ "pls()": pw.pls({ components: 2 }), "knnRegression()": pw.knnRegression({ neighbors: 3 }), "lssvm()": pw.lssvm(), "plsda()": pw.plsda({ components: 2 }), "knn()": pw.knn({ neighbors: 3 }), "simca()": pw.simca({ components: 1 }) })) {
    const [template, alone] = [pw.pipeline(steps.corrected, model), pw.pipeline(model)];
    const [a, b] = [await template.fit(labelled), await alone.fit(before)];
    check(`${name}: cross-validation and prediction as of spectra corrected beforehand`, same(said((await pw.crossValidate(template, labelled, { foldIds })).predictions), said((await pw.crossValidate(alone, before, { foldIds })).predictions)) && same(said(await a.predict(fresh)), said(await b.predict(after))));
  }
  const [template, alone] = [steps.corrected, null].map((s) => pw.pipeline(...(s ? [s] : []), pw.pls({ components: 2 })));
  const [i, j] = [await (await pw.splitConformal(template, { coverage: 0.8 }).fit(calibration)).predict(fresh), await (await pw.splitConformal(alone, { coverage: 0.8 }).fit(before)).predict(after)];
  check("splitConformal", same(Array.from(i.lower), Array.from(j.lower)));
  const [e, g2] = [await pw.predictionEnsemble([template, pw.pipeline(steps.corrected, pw.pcr({ components: 3 }))]).fit(calibration), await pw.predictionEnsemble([alone, pw.pipeline(pw.pcr({ components: 3 }))]).fit(before)];
  check("predictionEnsemble", same(said(await e.predict(fresh)), said(await g2.predict(after))));
  const [path, flat] = [await pw.plsPathSearch([[steps.corrected]], [1, 2, 3], calibration, { foldIds }), await pw.plsPathSearch([[]], [1, 2, 3], before, { foldIds })];
  check("plsPathSearch", same(path.results.map((r) => r.score), flat.results.map((r) => r.score)));
  const [a, b] = [await pw.permutationTest(template, calibration, { numPermutations: 5, cv: { foldIds } }), await pw.permutationTest(alone, before, { numPermutations: 5, cv: { foldIds } })];
  check("permutationTest", a.pValue === b.pValue && same(Array.from(a.permutedScores ?? [a.pValue]), Array.from(b.permutedScores ?? [b.pValue])));
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(({ k }) => pw.pipeline(steps.corrected, pw.pls({ components: k })), { k: [1, 2] }, train, inner), calibration, { method: "venetian", folds: 3 });
  const plain = await pw.nestedValidate((train, inner) => pw.gridSearch(({ k }) => pw.pipeline(pw.pls({ components: k })), { k: [1, 2] }, train, inner), before, { method: "venetian", folds: 3 });
  check("nestedValidate", same(said(nested.predictions), said(plain.predictions)));
  const fitted = await template.fit(calibration);
  check("what it was fitted with is in stepDetails, and the function in describe()", fitted.stepDetails[0].func === "correctCell" && fitted.stepDetails[0].metadataFields.cell === "Cell no." && template.describe()[0].func === correctCell, JSON.stringify(fitted.stepDetails));
  const bands = await pw.fitSteps([steps.bands], calibration);
  const bare = await pw.pipeline(pw.pls({ components: 2 })).fit(calibration);
  check("without a step the features are the columns", JSON.stringify(bare.features) === JSON.stringify(Array.from(calibration.axis, (axis, column) => ({ name: `x${column}`, branch: null, column, axis }))), JSON.stringify(bare.features.slice?.(0, 1)));
  check("computed features are named, and stand at no wavelength", bands.features.length === 3 && bands.transformed.cols === 3 && bands.transformed.axisName === "feature", JSON.stringify(bands.features));
}

console.log("\nMetadataFunctionTransformer: what is refused, and what is said\n");
{
  const pls = pw.pls({ components: 2 });
  const id = (name) => `patworks:adaptation:${name}`;
  const fit = (options, data = calibration) => pw.pipeline(own(options), pls).fit(data);
  await refuses("no function", () => own(), `INVALID_OPTION ${id("InvalidFunction")}`, "scaleByFactor");
  await refuses("a helper that does not exist", () => own({ func: "multiply" }), `INVALID_OPTION ${id("InvalidFunction")}`, "multiply");
  await refuses("a function of three parameters", () => own({ func: (a, b, c) => a }), `INVALID_OPTION ${id("FunctionSignature")}`);
  await refuses("a column name that is no name for a value", () => own({ func: correctCell, metadataFields: ["path", "Cell no."] }), `INVALID_OPTION ${id("MetadataNames")}`, '{ factor: "Dilution factor" }');
  await refuses("a mapping to no column", () => own({ func: correctCell, metadataFields: { path: "" } }), "INVALID_OPTION", "metadataFields.path");
  for (const wrong of [{ validate: 1 }, { preserveFeatures: "yes" }]) await refuses(JSON.stringify(wrong), () => own({ func: (x) => x, ...wrong }), "INVALID_OPTION", Object.keys(wrong)[0]);
  const none = calibration.withoutSamples();
  await refuses("a function that fails for want of a column: said, and which", () => fit({ func: correctCell, metadataFields: fields }, none), "FUNCTION_FAILED", "The function correctCell", 'not given "path" and "Cell no."');
  // A name that fits two columns is not one that the data lack, also where the function has something to put in its place.
  {
    const two = fresh.withoutSamples("path").withSamples(["mm", "cm"].map((unit) => ({ name: `path (${unit})`, values: list(fresh.rows, () => 1) })));
    const lenient = await fit({ func: (x, { path = list(x.rows, () => 1) }) => withX(x, (v, i) => v / path[i]), metadataFields: "path" });
    const reason = 'The name fits 2 columns here, "path (mm)" and "path (cm)": give the whole name';
    await refuses("a function that could do without a column, whose name fits two", () => lenient.predict(two), "NO_METADATA patworks:adaptation:MissingMetadata", 'asks for the column "path"', reason);
    const rest = await refusal(() => fit({ func: correctCell, metadataFields: fields }).then((model) => model.predict(two)));
    check("... and one that would fail is not told that there is no such column", rest.includes(reason) && !rest.includes("no such column"), rest);
    check("... one that is lacking it still does without", (await lenient.predict(fresh.withoutSamples("path"))).values.every(Number.isFinite));
  }
  await refuses("... in the prediction of new rows", async () => (await fit({ func: correctCell, metadataFields: fields })).predict(fresh.withoutSamples("path")), "FUNCTION_FAILED", 'not given "path"');
  await refuses("a gap in a helper's column, by its row", () => fit({ func: "scaleByFactor", metadataFields: { factor: "path" } }, changed(calibration, "path", about(24).path.map((v, i) => (i === 6 ? NaN : v)))), `INVALID_OPTION ${id("InvalidMetadataValue")}`, "s7");
  await refuses("text for a helper", () => fit({ func: "scaleByFactor", metadataFields: { factor: "Cell no." } }), `INVALID_OPTION ${id("InvalidMetadataValue")}`, "holds text");
  const gap = changed(fresh, "path", about(12).path.map((v, i) => (i === 2 ? NaN : v)));
  const fitted = await fit({ func: correctCell, metadataFields: fields });
  await refuses("a gap in a column that makes the result one, by its row", () => fitted.predict(gap), `OUTPUT_CONTRACT ${id("OutputContract")}`, "n3");
  const rest = await fitted.predict(gap, { onError: "row" });
  check('... and with { onError: "row" } the others are predicted', rest.failed.length === 1 && rest.failed[0].id === "n3" && rest.values.filter(Number.isFinite).length === 11, JSON.stringify(rest.failed));
  await refuses("fewer values than wavelengths", () => fit({ func: (x) => list(x.rows, (i) => [i, 1]) }), `OUTPUT_CONTRACT ${id("OutputContract")}`, "2 values for spectra of 60", "preserveFeatures: false");
  await refuses("fewer rows", () => fit({ func: (x) => [Array(60).fill(1)] }), `OUTPUT_CONTRACT ${id("OutputContract")}`, "1 rows for 24");
  await refuses("another number of values than in the fit", async () => (await fit({ func: (x) => list(x.rows, () => Array(x.rows).fill(0).map((_, j) => Math.sin(j * 3 + x.X[0]))), preserveFeatures: false })).predict(fresh), `OUTPUT_CONTRACT ${id("OutputContract")}`, "24 in the fit");
  await refuses("no spectra", () => fit({ func: () => "done" }), `OUTPUT_CONTRACT ${id("OutputContract")}`, "must return spectra");
  await refuses("a promise", () => fit({ func: async (x) => x }), `OUTPUT_CONTRACT ${id("OutputContract")}`, "without async");
  let seen;
  await fit({ func: (x, m) => ((seen = [x.groups, x.samples, x.classes, x.y.every(Number.isNaN), Object.keys(m)]), (x.X[0] = 7), x), metadataFields: "path" }, calibration.withGroups("Cell no."));
  check("the function gets the spectra and what it asked for, nothing else of the rows", JSON.stringify(seen) === '[null,null,null,true,["path"]]', JSON.stringify(seen));
  await refuses("exportModel", () => pw.exportModel(fitted), "UNSUPPORTED_EXPORT", "MetadataFunctionTransformer", "columns about the samples");
  const study = { study: calibration, window: [AXIS[0], AXIS[59]] };
  await refuses("a recipe with a function of one's own, which text cannot hold", () => pw.recipe({ ...study, template: pw.pipeline(pw.snv(), steps.corrected, pls) }), "INVALID_OPTION", "Step 2 (MetadataFunctionTransformer)", "correctCell", "scaleByFactor");
  const file = JSON.stringify(pw.recipe({ ...study, template: pw.pipeline(own({ func: "scaleByFactor", metadataFields: { factor: "path" } }), pls) }));
  await refuses("... and a file that lost it", () => pw.openRecipe(file.replace('"func":"scaleByFactor",', "")), "RECIPE", "func");
  await refuses("the function's own object as a step", () => pw.pipeline(pw.metadataFunction({ func: (x) => x }), pls), "UNSUPPORTED_PIPELINE", "it is metadataFunctionStep()");
  for (const [name, run] of [["bootstrapPLS", () => pw.bootstrapPLS(pw.pipeline(steps.corrected, pls), calibration, { numBootstraps: 50 })], ["screenPLS", () => pw.screenPLS({ first: [steps.corrected] }, [1, 2], calibration, { folds: 3 })]]) {
    const said = await refusal(run);
    check(`${name} takes no step of a later family`, /^(UNSUPPORTED_PIPELINE|INVALID_OPTION|INVALID_STEP)/.test(said) && said.includes("MetadataFunctionTransformer"), said);
  }
}

// ================================================== group centres by a column

console.log("\nGroupCenter with a groupField: what PATworks' tests state\n");
const G = upstream.groups;
/** Rows of a few channels with one column about them. */
const table = (X, column, values, y = X.map((_, i) => i + 1), prefix = "r") => new pw.Dataset({ name: "small", axis: Float64Array.from(X[0], (_, j) => j + 1), axisName: "channel", axisUnit: "", responseName: "y", responseUnit: "", X: Float64Array.from(X.flat()), y: Float64Array.from(y), ids: X.map((_, i) => `${prefix}${i + 1}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), ...(column ? { samples: [{ name: column, values }] } : {}) });
{
  const { column, X, groups, new: Z, newGroups, expected, unseen, missing } = G.within;
  const f = await pw.fitSteps([pw.groupCenterStep({ metadataField: column })], table(X, column, groups));
  check("withinGroupCenterPreservesKnownOffsets", same(Array.from((await f.transform(table(Z, column, newGroups))).X), expected.flat()));
  await refuses("... a group absent from the fit", () => f.transform(table(unseen.X, column, unseen.groups)), `INVALID_STEP ${unseen.identifier}`, "r1", 'unseenGroup: "centroid"');
  await refuses("... no column with the groups", () => f.transform(table(unseen.X)), `INVALID_STEP ${missing}`, '"Batch"', "withSamples()");
}
{
  const { X, groups, new: Z, newGroups, expected } = G.unseen;
  const f = await pw.fitSteps([pw.groupCenterStep({ groupField: "GroupLabels", unseenGroup: "centroid" })], table(X, "GroupLabels", groups));
  check("unseenGroupCanUseAnExplicitCalibrationCentroid", same(Array.from((await f.transform(table(Z, "GroupLabels", newGroups))).X), expected.flat()));
}
{
  const { X, groups, centroid, scaleSquared, new: Z, expectedTimesScale, scaleTolerance, tolerance } = G.centroid;
  const f = await pw.fitSteps([pw.groupCenterStep({ groupField: "Class", mode: "centroid", pooledScale: true })], table(X, "Class", groups));
  const [learned] = f.stepDetails;
  check("centroidWeightsClassesAndPoolsWithinClassVariation: the centroid", same(Array.from(learned.centroid), centroid));
  within("... the scale", apart(Array.from(learned.scale), scaleSquared.map(Math.sqrt)), scaleTolerance);
  within("... and new rows, which need no group", apart(Array.from((await f.transform(table(Z))).X), expectedTimesScale[0].map((v, j) => v / Math.sqrt(scaleSquared[j]))), tolerance);
}
{
  const { column, X, groups, folds, meansOf } = G.crossValidation;
  const data = table(X, column, groups);
  const template = pw.pipeline(pw.groupCenterStep({ groupField: column }), pw.pls({ components: 1, scale: false }));
  const { predictions } = await pw.crossValidate(template, data, { foldIds: folds });
  const wrong = [];
  for (const [k, places] of meansOf.entries()) {
    const fitted = await template.fit(data.take(list(X.length, (i) => i).filter((i) => folds[i] !== k + 1)));
    const { groupNames, groupMeans } = fitted.stepDetails[0];
    const means = places.map((rows) => X[0].map((_, j) => rows.reduce((sum, i) => sum + X[i - 1][j], 0) / rows.length));
    if (groupNames.join() !== "A,B" || !groupMeans.every((m, g) => same(Array.from(m), means[g]))) wrong.push(k);
    const held = list(X.length, (i) => i).filter((i) => folds[i] === k + 1);
    if (!same(Array.from((await fitted.predict(data.take(held))).values), held.map((i) => predictions.values[i]))) wrong.push(`${k}: predictions`);
  }
  check("crossValidationSlicesGroupMetadataInTrainAndPrediction", !wrong.length && Array.from(predictions.values).every(Number.isFinite), wrong.join(", "));
}

console.log("\nGroupCenter with a groupField against NumPy: spectra of four instruments, one of them new\n");
const instruments = (S, of, prefix, more = {}) => {
  const offset = { A: W.map(() => 0), B: W.map((w) => 0.3 + 0.2 * w), C: W.map((w) => 0.5 * Math.exp(-(((w - 0.4) / 0.3) ** 2))), D: W.map((w) => -0.2 + 0.3 * w * w) };
  return datasetOf(S, spectra(S, S.map(() => 40), reference.groups.disturbed).map((v, k) => v + offset[of[Math.floor(k / 60)]][k % 60]), { Instrument: of, ...more }, prefix);
};
const letters = list(24, (i) => ["A", "B", "C"][Math.floor(i / 2) % 3]);
const seen = instruments(scores(24, 0), letters, "s", { Lot: list(24, (i) => `lot ${Math.floor(i / 6) + 1}`) });
const later = instruments(scores(12, 0.4), list(12, (i) => ["A", "B", "C"][i % 3]), "n");
const strange = instruments(scores(12, 0.4).slice(0, 4), ["D", "D", "D", "D"], "u");
for (const { mode, pooledScale, crossValidated, predicted, ofAFourth, centroid, scale } of reference.groups.cases) {
  const template = pw.pipeline(pw.groupCenterStep({ groupField: "Instrument", mode, pooledScale, unseenGroup: "centroid" }), pw.pls({ components: 3, scale: false }));
  within(`${mode}${pooledScale ? ", scaled" : ""}: predictions of every fold`, apart((await pw.crossValidate(template, seen, { foldIds })).predictions.values, crossValidated), 1e-9);
  const fitted = await template.fit(seen);
  within("... of new rows of known instruments", apart((await fitted.predict(later)).values, predicted), 1e-9);
  within("... and of one that is new, about the centroid", apart((await fitted.predict(strange)).values, ofAFourth), 1e-9);
  const [learned] = fitted.stepDetails;
  within("... and the centroid and the scale", Math.max(apart(Array.from(learned.centroid), centroid), apart(Array.from(learned.scale), scale)), 1e-12);
}

await step("GroupCenter", (options) => pw.groupCenterStep({ groupField: "Instrument", ...options }), {
  data: seen.withGroups("Lot"),
  settings: [{ groupField: "Instrument" }, { groupField: "Instrument", mode: "centroid", pooledScale: true }],
  before: pw.pls({ components: 2 }),
});

console.log("\nGroupCenter with a groupField: as the column made the groups, which stay those of the folds\n");
{
  const [byColumn, byGroups] = [{ groupField: "Instrument" }, {}].map((o) => (more = {}) => pw.groupCenterStep({ ...o, ...more }));
  const [own, grouped] = [seen.withGroups("Lot"), seen.withGroups("Instrument")];
  const classed = (data) => new pw.Dataset({ ...data, classes: data.ids.map((_, i) => (scores(24, 0)[i][0] > 0.6 ? "high" : "low")), className: "level" });
  const said = (p) => Array.from(p.labels ?? p.values);
  for (const [name, model] of Object.entries({ "pls()": pw.pls({ components: 2 }), "knnRegression()": pw.knnRegression({ neighbors: 3 }), "lssvm()": pw.lssvm(), "plsda()": pw.plsda({ components: 2 }), "knn()": pw.knn({ neighbors: 3 }) })) {
    for (const more of [{}, { mode: "centroid", pooledScale: true }]) {
      const [a, b] = [pw.pipeline(byColumn(more), model), pw.pipeline(byGroups(more), model)];
      const [x, y] = [await a.fit(classed(own)), await b.fit(classed(grouped))];
      const [cvA, cvB] = [await pw.crossValidate(a, classed(own), { foldIds }), await pw.crossValidate(b, classed(grouped), { foldIds })];
      check(`${name}${more.mode ? ", centroid" : ""}: cross-validation and prediction are those of withGroups("Instrument"), here to the last bit`, same(said(cvA.predictions), said(cvB.predictions)) && same(said(await x.predict(later)), said(await y.predict(later.withGroups("Instrument")))));
    }
  }
  // (withGroups() goes through the engine's own folds, a groupField through a fit for each: with other folds the last digits may differ.)
  const blocks = list(24, (i) => Math.floor(i / 4) % 3);
  const centred = await Promise.all([[byColumn, own], [byGroups, grouped]].map(async ([factory, data]) => (await pw.crossValidate(pw.pipeline(factory({ mode: "centroid" }), pw.pls({ components: 2 })), data, { foldIds: blocks })).predictions.values));
  within("... and in other folds to the last digits", apart(...centred), 1e-12);
  check("... which are not the same there, and README.md does not promise it", !same(...centred) && readme.includes("a cross-validation goes another way through the engine and can differ in the last digit"));
  const template = pw.pipeline(byColumn(), pw.pls({ components: 2 }));
  const lots = await pw.crossValidate(template, own, { method: "groups" });
  check("whole lots are held out while the instruments are centred", new Set(lots.foldIds).size === 4 && lots.warnings.length === 0, JSON.stringify([Object.keys(lots), lots.warnings]));
  const cars = pw.pipeline(byColumn(), pw.carsSelector({ numIterations: 5, numComponents: 2, groupField: "Lot" }), pw.pls({ components: 2 }));
  check("beside a selector that draws whole lots, each reads its own column", Array.from((await (await cars.fit(own)).predict(later)).values).every(Number.isFinite));
  const { groupNames, groupCounts, groupField } = (await template.fit(own)).stepDetails[0];
  check("stepDetails names the groups and counts them", groupField === "Instrument" && groupNames.join() === "A,B,C" && groupCounts.join() === "8,8,8", `${groupField} ${groupNames} ${groupCounts}`);
  const text = (steps) => JSON.stringify(pw.resolveSteps(steps));
  check("without a groupField it is the engine's step as before", text([pw.groupCenterStep({ groupField: null })]) === text([pw.step("GroupCenter")]) && !text([pw.groupCenterStep()]).includes("groupField"), text([pw.groupCenterStep({ groupField: null })]));
  check('pw.step("GroupCenter", { MetadataField }) is this step too', JSON.stringify(pw.step("GroupCenter", { MetadataField: "Instrument" })) === JSON.stringify(byColumn()), JSON.stringify(pw.step("GroupCenter", { MetadataField: "Instrument" })));
  // Numbers are told apart as they are written, as groups are: lots 1.1 and 1.10 are two.
  const numbered = pw.datasets.fromCSV("id,Lot,y,400,401\na,1.1,1,1,3\nb,1.1,2,3,1\nc,1.10,3,5,11\nd,1.10,4,7,13\n", { samples: true, response: "y" });
  const two = await pw.fitSteps([pw.groupCenterStep({ groupField: "Lot" })], numbered);
  check("lots 1.1 and 1.10 are two groups", two.stepDetails[0].groupNames.join() === "1.1,1.10", two.stepDetails[0].groupNames.join());
  const fitted = await pw.propagateSpectralUncertainty(await template.fit(own), later.take([0, 1, 2]), { noiseSD: 1e-9, numSimulations: 20 });
  within("propagateSpectralUncertainty: every copy has the group of its spectrum", apart(fitted.monteCarloMean, fitted.nominalPrediction), 1e-6);
}

console.log("\nGroupCenter with a groupField: what is refused, and what is said\n");
{
  const pls = pw.pls({ components: 2 });
  const template = pw.pipeline(pw.groupCenterStep({ groupField: "Instrument" }), pls);
  const fitted = await template.fit(seen);
  for (const wrong of ["", 5]) await refuses(`groupField ${JSON.stringify(wrong)}`, () => pw.groupCenterStep({ groupField: wrong }), `INVALID_OPTION ${G.refusals.invalidField}`, "groupField");
  await refuses("another mode", () => pw.groupCenterStep({ groupField: "Instrument", mode: "between" }), "INVALID_OPTION", "mode", "centroid");
  await refuses("a column that the data lack", () => pw.pipeline(pw.groupCenterStep({ groupField: "Spectrometer" }), pls).fit(seen), "INVALID_STEP patworks:preprocessing:MissingGroupLabels", '"Spectrometer"', "Instrument");
  const gap = changed(seen, "Instrument", letters.map((v, i) => (i === 6 ? null : v)));
  await refuses("a gap in it, by its row", () => template.fit(gap), "INVALID_STEP patworks:classification:InvalidLabels", "s7");
  const mixed = changed(later, "Instrument", list(12, (i) => (i === 4 ? "D" : "A")));
  await refuses("a new instrument, by its row", () => fitted.predict(mixed), "INVALID_STEP patworks:preprocessing:UnseenGroup", "n5");
  const rest = await fitted.predict(mixed, { onError: "row" });
  check('... and with { onError: "row" } the others are predicted', rest.failed.length === 1 && rest.failed[0].id === "n5" && rest.values.filter(Number.isFinite).length === 11, JSON.stringify(rest.failed));
  await refuses("one spectrum per group and a pooled scale", () => pw.fitSteps([pw.groupCenterStep({ groupField: "Instrument", pooledScale: true })], seen.take([0, 2, 4])), "INVALID_STEP", "InsufficientRows");
  await refuses("exportModel", () => pw.exportModel(fitted), "UNSUPPORTED_EXPORT patworks:io:UnsupportedExport", "GroupCenter", 'mode: "centroid"');
  for (const [name, run] of [["screenPLS", () => pw.screenPLS({ first: [pw.groupCenterStep({ groupField: "Instrument" })] }, [1, 2], seen, { folds: 3 })], ["a branch of featureUnion()", () => pw.pipeline(pw.featureUnion([["a", pw.groupCenterStep({ groupField: "Instrument" })]]), pls)]]) await refuses(name, run, "UNSUPPORTED_PIPELINE", "GroupCenter", "withGroups()");
}

// ================================================== a column that is the classes or the groups

console.log("\nA column that is the dataset's classes: read of new rows too, unless a classifier predicts it\n");
const pls2 = pw.pls({ components: 2 });
/** Rows as a file with a column Instrument, a temperature and a path length as they are written, read with `options`; `heads`: { column: its header }, where it is another. */
const fromFile = (options = {}, { written = String, delimiter = ",", mark = ".", heads = {} } = {}) => {
  const { X, ids, y } = seen;
  const number = (v) => String(v).replace(".", mark);
  const text = [["id", ...["Instrument", "Vial", "Temperature", "path"].map((name) => heads[name] ?? name), "y", ...Array.from(AXIS, number)], ...ids.map((id, i) => [id, letters[i], `v${i >> 1}`, written([20, 40, 60][i % 3]), written(1 + (i % 4)), number(y[i]), ...Array.from(X.slice(i * 60, (i + 1) * 60), number)])];
  return pw.datasets.fromCSV(text.map((row) => row.join(delimiter)).join("\n"), { samples: true, response: "y", ...options });
};
/** What `run` gives, or its error as the one entry of a list: equal to nothing. */
const tried = (run) => run().catch((error) => [error]);
const cvOf = (step, data) => tried(async () => (await pw.crossValidate(pw.pipeline(step, pls2), data, { foldIds })).predictions.values);
const newOf = (step, data) => tried(async () => (await (await pw.pipeline(step, pls2).fit(data)).predict(data.take([1, 5, 9]))).values);
{
  const [plain, asClasses] = [fromFile(), fromFile({ classes: "Instrument" })];
  check("(read as classes, it is in no table of the samples)", asClasses.className === "Instrument" && !asClasses.samples.names.includes("Instrument") && asClasses.column("Instrument").values.join() === letters.join());
  for (const [name, factory] of [["GroupCenter", () => pw.groupCenterStep({ groupField: "Instrument" })], ["a function", () => own({ func: (x, { Instrument }) => withX(x, (v, i) => (Instrument ? v - { A: 0, B: 0.1, C: 0.3 }[Instrument[i]] : v)), metadataFields: "Instrument" })]]) {
    const [a, b] = [asClasses, plain].map((data) => [cvOf(factory(), data), newOf(factory(), data)]);
    check(`${name} before pls(): folds and new rows as of the same file read without classes`, same(await a[0], await b[0]) && same(await a[1], await b[1]));
  }
  const grouped = await cvOf(pw.groupCenterStep(), asClasses.withGroups("Instrument"));
  check('... and as withGroups("Instrument")', same(await cvOf(pw.groupCenterStep({ groupField: "Instrument" }), asClasses), grouped));
  const level = lss({ numComponents: 3, xExternal: design });
  const byTemperature = fromFile({ classes: "Temperature" });
  check("LoadingSpaceStandardization: the temperatures too", same(await cvOf(level, byTemperature), await cvOf(level, plain)) && same(await newOf(level, byTemperature), await newOf(level, plain)));
  const alone = await pw.fitSteps([pw.groupCenterStep({ groupField: "Instrument" })], asClasses);
  check("fitSteps(), where nothing is predicted", same(await tried(async () => (await alone.transform(asClasses)).X), alone.transformed.X));
  const fitted = await pw.pipeline(pw.groupCenterStep({ groupField: "Instrument" }), pls2).fit(asClasses);
  const copies = await tried(() => pw.propagateSpectralUncertainty(fitted, asClasses.take([0, 2, 4]), { noiseSD: 1e-9, numSimulations: 20 }));
  within("propagateSpectralUncertainty: every copy has the class of its spectrum", apart(copies.monteCarloMean ?? [], copies.nominalPrediction ?? []), 1e-6);
}
{
  const classes = fromFile({ classes: "Instrument" });
  const table = new pw.Dataset({ ...seen, classes: letters, className: "Instrument" });
  const asked = [];
  const steps = {
    "GroupCenter": pw.groupCenterStep({ groupField: "Instrument" }),
    "a function that does without it": own({ func: (x, m) => (asked.push(x.rows), withX(x, (v, i) => v + (m.Instrument?.[i] === "A" ? 1 : 0))), metadataFields: "Instrument" }),
  };
  for (const [name, one] of Object.entries(steps)) {
    for (const [model, last] of [["knn()", pw.knn({ neighbors: 3 })], ["plsda()", pw.plsda({ components: 2 })]]) {
      const wrong = [];
      for (const data of [classes, table, table.withGroups("Instrument")]) {
        const said = [await refusal(() => pw.pipeline(one, last).fit(data)), await refusal(() => pw.crossValidate(pw.pipeline(one, last), data, { foldIds }))];
        if (!said.every((text) => text.startsWith("INVALID_STEP") && text.includes('"Instrument"') && text.includes("the classes that the model is to predict"))) wrong.push(...said);
      }
      check(`${name} before ${model}, which predicts that column: refused in the fit, wherever the data have it`, !wrong.length, wrong.join(" / "));
    }
  }
  check("... before new rows are handed over without it", asked.every((rows) => rows > 12), asked.join());
  await refuses("LoadingSpaceStandardization by the temperature that is to be predicted", () => pw.pipeline(lss({ numComponents: 3, xExternal: design }), pw.knn({ neighbors: 3 })).fit(fromFile({ classes: "Temperature" })), "INVALID_STEP", "LoadingSpaceStandardization reads", '"Temperature"');
  const centroid = pw.pipeline(pw.groupCenterStep({ groupField: "Instrument", mode: "centroid" }), pw.knn({ neighbors: 3 }));
  const bare = new pw.Dataset({ ...seen, samples: null, groups: null });
  check('GroupCenter with mode "centroid" needs it in the fit alone: before a classifier as before', same(await tried(async () => (await (await centroid.fit(table)).predict(bare)).labels), (await (await pw.pipeline(pw.groupCenterStep({ mode: "centroid" }), pw.knn({ neighbors: 3 })).fit(table.withGroups("Instrument"))).predict(bare)).labels));
  // The header may say more than the name, and a column is found without that too: "Grade" for "Grade (A-C)".
  const heads = { Instrument: "Instrument (A-C)", Temperature: "Temperature (°C)" };
  const noted = [
    ["the classes, by their bare name", fromFile({ classes: heads.Instrument }, { heads }), "Instrument"],
    ["in the table too", pw.datasets.withClasses(fromFile({}, { heads }), "Instrument"), "Instrument"],
    ["and the groups", pw.datasets.withClasses(fromFile({}, { heads }), "Instrument").withGroups("Instrument"), "Instrument"],
    ["classes without the note, and the table with it", pw.datasets.withClasses(fromFile({}, { heads }), letters, { name: "Instrument" }), heads.Instrument],
  ];
  for (const [where, data, name] of noted) {
    const wrong = [];
    for (const one of [pw.groupCenterStep({ groupField: name }), own({ func: (x, { path }) => (asked.push(x.rows), x), metadataFields: { path: name } })]) {
      for (const last of [pw.knn({ neighbors: 3 }), pw.plsda({ components: 2 })]) {
        const said = [await refusal(() => pw.pipeline(one, last).fit(data)), await refusal(() => pw.crossValidate(pw.pipeline(one, last), data, { foldIds }))];
        if (!said.every((text) => text.startsWith("INVALID_STEP") && text.includes("the classes that the model is to predict"))) wrong.push(...said);
      }
    }
    check(`"Instrument (A-C)" before a classifier of it, ${where}: refused as well`, !wrong.length, wrong.join(" / "));
  }
  check("... before new rows are handed over without it", asked.every((rows) => rows > 12), asked.join());
  await refuses('LoadingSpaceStandardization by "Temperature", where "Temperature (°C)" is to be predicted', () => pw.pipeline(lss({ numComponents: 3, xExternal: design }), pw.knn({ neighbors: 3 })).fit(pw.datasets.withClasses(fromFile({}, { heads }), "Temperature")), "INVALID_STEP", '"Temperature"');
  const old = pw.datasets.withClasses(fromFile({}, { heads }), "Instrument").withSamples([{ name: "Instrument (old)", values: list(24, (i) => (i % 5 < 2 ? "P" : "Q")) }]);
  check('... and "Instrument (old)", which is another column, is read as before', (await refusal(() => pw.pipeline(pw.groupCenterStep({ groupField: "Instrument (old)" }), pw.knn({ neighbors: 3 })).fit(old))) === "no error");
  // Without the exact column too: new rows have none, and { classes } takes it out of the table.
  {
    const both = (options, without = []) => {
      const made = fromFile(options, { heads: { Temperature: "Temperature (cell)" } }).withSamples([
        { name: "Instrument (old)", values: list(24, (i) => (i % 5 < 2 ? "P" : "Q")) },
      ]);
      return without.length ? made.withoutSamples(without) : made;
    };
    const ways = {
      "GroupCenter by \"Instrument (old)\"": [pw.groupCenterStep({ groupField: "Instrument (old)" }), both({ classes: "Instrument" }), pw.datasets.withClasses(both({}), "Instrument"), both({}, ["Instrument"])],
      "LoadingSpaceStandardization by \"Temperature (cell)\"": [lss({ numComponents: 3, xExternal: design, temperatureField: "Temperature (cell)", externalTemperature: design.column("Temperature").values, externalSampleIDs: design.column("SampleID").values }), pw.datasets.withClasses(both({}), letters, { name: "Temperature" }), null, both({})],
    };
    const wrong = [];
    for (const [what, [one, taken, there, fresh]] of Object.entries(ways)) {
      for (const last of [pw.knn({ neighbors: 3 }), pw.plsda({ components: 2 })]) {
        for (const data of [taken, there].filter(Boolean)) {
          const text = await refusal(async () => {
            await pw.crossValidate(pw.pipeline(one, last), data, { foldIds });
            await (await pw.pipeline(one, last).fit(data)).predict(fresh);
          });
          if (text !== "no error") wrong.push(`${what}: ${text}`);
        }
      }
    }
    check("... also where the classes are not in the table, and of new rows without them", !wrong.length, wrong.join("\n      "));
    // The classes themselves under the other name: as the groups alone, and beside a third column of the name.
    const grouped = pw.datasets.withClasses(fromFile({ group: heads.Instrument }, { heads }), letters, { name: "Instrument" });
    const third = pw.datasets.withClasses(fromFile({}, { heads }), letters, { name: "Instrument" }).withSamples([{ name: "Instrument (old)", values: list(24, (i) => (i % 5 < 2 ? "P" : "Q")) }]);
    const plain = pw.datasets.withClasses(fromFile(), letters, { name: heads.Instrument });
    for (const [where, data, name] of [["as the groups alone", grouped, heads.Instrument], ["beside a third column of that name", third, heads.Instrument], ["with the note in the name of the classes only", plain, "Instrument"]]) {
      await refuses(`the classes under their other name, ${where}`, () => pw.pipeline(pw.groupCenterStep({ groupField: name }), pw.knn({ neighbors: 3 })).fit(data), "INVALID_STEP", "the classes that the model is to predict");
    }
    const digits = letters.map((letter) => "ABC".indexOf(letter) + 1);
    const written = pw.datasets.withClasses(fromFile().withSamples([{ name: "Lot (kind)", values: digits.map((v) => `${v}.0`), type: "text" }]), digits, { name: "Lot" });
    await refuses('the classes 1, 2, 3, written "1.0", "2.0", "3.0" in a column with a note', () => pw.pipeline(pw.groupCenterStep({ groupField: "Lot (kind)" }), pw.knn({ neighbors: 3 })).fit(written), "INVALID_STEP", "the classes that the model is to predict");
  }
  // A short name that finds one column in the fit and fits two in new rows: that is the reason, not that they were the classes.
  {
    const old = [{ name: "Instrument (old)", values: list(24, (i) => (i % 5 < 2 ? "P" : "Q")) }];
    const taken = fromFile({ classes: heads.Instrument }, { heads }).withSamples(old);
    const both = fromFile({}, { heads }).withSamples(old);
    const model = await pw.pipeline(pw.groupCenterStep({ groupField: "Instrument" }), pw.knn({ neighbors: 3 })).fit(taken);
    const reason = 'The name fits 2 columns here, "Instrument (A-C)" and "Instrument (old)": give the whole name of the one that is meant.';
    const said = await refusal(() => model.predict(both));
    check("a short name that fits two columns of new rows is refused for that", said === `INVALID_STEP: GroupCenter reads the column "Instrument" of every row. ${reason}`, said);
    await refuses("... and where no classifier follows", async () => both.column("Instrument"), "NO_COLUMN", reason);
  }
  // New rows read with other classes than those of the fit: what they say is known, and is not the answer.
  const graded = new pw.Dataset({ ...seen, classes: list(24, (i) => (scores(24, 0)[i][0] > 0.6 ? "high" : "low")), className: "level" });
  const model = await pw.pipeline(pw.groupCenterStep({ groupField: "Instrument" }), pw.knn({ neighbors: 3 })).fit(graded);
  check("a classifier of another column takes new rows whose classes are the instruments", same(await tried(async () => (await model.predict(classes)).labels), (await model.predict(graded)).labels));
}

console.log("\nNumbers that are the groups, the classes or text\n");
{
  const steps = { "the temperature": lss({ numComponents: 3, xExternal: design }), "a helper's column": own({ func: "divideByReference", metadataFields: { reference: "path" } }) };
  const semicolons = (written) => ({ written: (v) => written(v).replace(".", ","), delimiter: ";", mark: "," });
  for (const [name, one] of Object.entries(steps)) {
    const column = name === "the temperature" ? "Temperature" : "path";
    const wanted = await cvOf(one, fromFile());
    const wrong = [];
    for (const [how, layout] of Object.entries({ '"20"': {}, '"20.0"': { written: (v) => v.toFixed(1) }, '"20.000"': { written: (v) => v.toFixed(3) }, '"2.00e1"': { written: (v) => v.toExponential(2) }, '"20,0"': semicolons((v) => v.toFixed(1)) })) {
      const data = { "as groups": fromFile({ group: column }, layout), "as classes": fromFile({ classes: column }, layout), "with withGroups()": fromFile({}, layout).withGroups(column), "as groups before others": fromFile({ group: column }, layout).withGroups("Vial") };
      for (const [read, d] of Object.entries(data)) if (!same(await cvOf(one, d), wanted)) wrong.push(`${how} ${read}`);
    }
    check(`${name}, written "20", "20.0", "20.000", "2.00e1" or "20,0", is the same number as groups and classes`, !wrong.length, wrong.join(", "));
  }
  const whole = await tried(() => pw.crossValidate(pw.pipeline(steps["the temperature"], pls2), fromFile({}, { written: (v) => v.toFixed(1) }).withGroups("Temperature"), { method: "groups" }));
  check("whole levels of the temperature can be held out", whole.foldNames?.join() === "20.0,40.0,60.0" && Number.isFinite(whole.rmse), String(whole));
  await refuses("a thousands separator is no decimal comma", () => pw.pipeline(steps["the temperature"], pls2).fit(fromFile({ group: "Temperature" }, { written: (v) => `"${v / 10},000"` })), "INVALID_TEMPERATURE patworks:adaptation:InvalidTemperature", 'holds text ("2,000" for s1), not numbers');
  // In a file with decimal commas 1.013 may be 1013: its reader leaves such a column as text, and it is not guessed here either.
  const thousands = semicolons((v) => (v === 20 || v === 1 ? "998" : `1.0${v}`.padEnd(5, "0")));
  thousands.written = ((put) => (v) => put(v).replace(",", "."))(thousands.written);
  const invalid = { "the temperature": "INVALID_TEMPERATURE patworks:adaptation:InvalidTemperature", "a helper's column": "INVALID_OPTION patworks:adaptation:InvalidMetadataValue" };
  const halves = (data) => [data.take(list(12, (i) => i)), data.take(list(12, (i) => i + 12))];
  const bare = new pw.Dataset({ ...seen, samples: null, groups: null });
  for (const [name, one] of Object.entries(steps)) {
    const column = name === "the temperature" ? "Temperature" : "path";
    const point = fromFile({}, thousands);
    const comma = (options) => fromFile(options, semicolons((v) => v.toFixed(1)));
    const wrong = [];
    const said = async (how, run, ...words) => {
      const text = await refusal(run);
      if (![`holds "1.0`, "decimal commas", "one between thousands", ...words].every((word) => text.includes(word)) || !text.startsWith(invalid[name])) wrong.push(`${how}: ${text}`);
    };
    const fit = (data) => () => pw.pipeline(one, pls2).fit(data);
    await said("a column", fit(point), "the file has");
    await said("groups", fit(fromFile({ group: column }, thousands)));
    await said("classes", fit(fromFile({ classes: column }, thousands)));
    await said("groups before others", fit(fromFile({ group: column }, thousands).withGroups("Vial")));
    await said("new rows", async () => (await pw.pipeline(one, pls2).fit(comma())).predict(point.take([1, 5, 9])));
    await said("a stack of two such files", fit(pw.datasets.stack(halves(point))), "the file has");
    await said("a stack with a file of points", fit(pw.datasets.stack([halves(fromFile({ group: column }))[0], halves(fromFile({ group: column }, thousands))[1]])), "some of the files");
    await said("joined to spectra of another source", fit(bare.join(point)));
    const references = (mark) => ["id;y;load", ...seen.ids.map((id, i) => `${id};${String(seen.y[i]).replace(".", mark)};${mark === "," ? ["1.013", "998"][i % 2] : `${i + 0.5}`}`)].join("\n");
    if (name !== "the temperature") {
      const twice = pw.datasets.withReferences(pw.datasets.withReferences(bare, references(","), { samples: ["load"], response: "y" }).withGroups("load"), references(".").replace("load", "other"), { samples: ["other"], response: "y" });
      await said("a table of references read before another", () => pw.fitSteps([own({ func: "divideByReference", metadataFields: { reference: "load" } })], twice));
    }
    check(`${name}, written "1.013" in a file with decimal commas: refused, however it came here`, !wrong.length, wrong.join("\n      "));

    // What can be read in one way only is read.
    const wanted = await cvOf(one, fromFile());
    const read = {
      "a file with decimal commas, and points that are none between thousands": fromFile({ group: column }, { ...semicolons(String), written: (v) => v.toFixed(1) }),
      "a file with decimal commas, and 2.0e+1": fromFile({ group: column }, { ...semicolons(String), written: (v) => v.toExponential(1) }),
      "two files with decimal commas": pw.datasets.stack(halves(comma({ group: column }))),
      "one with commas and one with points": pw.datasets.stack([halves(comma({ group: column }))[0], halves(fromFile({ group: column }, { written: (v) => v.toFixed(1) }))[1]]),
      "a file with commas joined to other spectra": bare.join(comma({ group: column })),
    };
    const other = [];
    for (const [how, data] of Object.entries(read)) if (!same(await cvOf(one, data), wanted)) other.push(`${how}: ${await refusal(() => pw.pipeline(one, pls2).fit(data))}`);
    check(`${name} as groups "20,0" of ${Object.keys(read).join(", ")}: the same numbers`, !other.length, other.join(" / "));
  }
  await refuses("... and in the designed set", () => lss({ xExternal: fromFile({}, thousands), sampleIDField: "Vial" }), invalid["the temperature"], "decimal commas");
  {
    // The unit in the header may be left out, whatever the column was read as.
    const heads = { Temperature: "Temperature (°C)", path: "path [cm]" };
    const wrong = [];
    for (const [name, one] of Object.entries(steps)) {
      const column = name === "the temperature" ? "Temperature" : "path";
      const wanted = [await cvOf(one, fromFile()), await newOf(one, fromFile())];
      for (const [how, data] of Object.entries({ "as it is": fromFile({}, { heads }), "as groups": fromFile({ group: heads[column] }, { heads }), "as classes": fromFile({ classes: heads[column] }, { heads }), "as both": fromFile({ group: heads[column] }, { heads }).withGroups(heads[column]), "with withGroups()": fromFile({}, { heads }).withGroups(column) })) {
        if (!same(await cvOf(one, data), wanted[0]) || !same(await newOf(one, data), wanted[1])) wrong.push(`${name} ${how}: ${await refusal(() => pw.pipeline(one, pls2).fit(data))}`);
      }
    }
    check('"Temperature (°C)" read as groups or classes is found as "Temperature", as in the table', !wrong.length, wrong.join(" / "));
    const grouped = fromFile({ group: heads.Temperature }, { heads });
    const names = await tried(async () => [grouped.column("Temperature").name, grouped.withGroups("Temperature").groupName]);
    check("... by column() and withGroups() too, under its whole name", names.every((name) => name === heads.Temperature), String(names));
    const [a, b] = ["Vial", "Vial (box)"].map((Vial) => fromFile({ group: Vial, samples: ["path"] }, { heads: { Vial } }).take(list(12, (i) => 2 * i)));
    const joined = await tried(async () => Array.from(b.withoutSamples().join(b, { key: "Vial" }).column("path").values));
    check("... and by join(), as without a unit", same(joined, Array.from(a.withoutSamples().join(a, { key: "Vial" }).column("path").values)), String(joined));
    const two = fromFile({ group: heads.Temperature }, { heads }).withSamples([{ name: "Temperature (in)", values: list(24, (i) => i) }, { name: "Temperature (out)", values: list(24, (i) => i) }]);
    await refuses("... but not where several columns are called so", async () => two.column("Temperature"), "NO_COLUMN", "Temperature (in)");
  }
  // A function gets the numbers of the table, also when withGroups() has made them the groups ("2.0" + 1 would be "2.01").
  let got;
  const spy = own({ func: (x, { path }) => ((got = path.slice(0, 3)), x), metadataFields: "path" });
  await pw.fitSteps([spy], fromFile({}, { written: (v) => v.toFixed(1) }).withGroups("path"));
  check("a function of one's own gets numbers, whether or not they are the groups", got.join() === "1,2,3" && got.every((v) => typeof v === "number"), JSON.stringify(got));
}

console.log("\nWhat is advised, and only where it helps\n");
{
  // Two scans of every vial, one in each fold.
  const twice = fromFile().withSamples([{ name: "Level", values: list(24, (i) => [20, 40, 60][(i >> 1) % 3]) }]);
  const scans = new pw.Dataset({ ...twice, samples: [{ name: "Temperature", values: list(24, (i) => [20, 40, 60][(i >> 1) % 3]) }, { name: "Vial", values: list(24, (i) => `v${Math.floor((i >> 1) / 3)}`) }], classes: letters, className: "Instrument" });
  const halves = list(24, (i) => i % 2);
  for (const [name, last] of [["pls()", pls2], ["plsda()", pw.plsda({ components: 2 })], ["knn()", pw.knn({ neighbors: 3 })]]) {
    const warned = async (step) => (await pw.crossValidate(pw.pipeline(step, last), scans, { foldIds: halves })).warnings.filter((w) => w.includes("(Vial)"));
    const [ours, external] = [await warned(lss({ numComponents: 2, sampleIDField: "Vial" })), await warned(lss({ numComponents: 3, sampleIDField: "Vial", xExternal: changed(design, "Vial", list(24, (i) => i >> 2)) }))];
    check(`before ${name}: samples of the designed set in several folds are warned of, where that set is the calibration itself`, ours.length === 1 && ours[0].includes("4 of 4 groups (Vial) have rows in more than one fold") && !external.length, JSON.stringify([ours, external]));
  }
  const path = await pw.plsdaPathSearch([[lss({ numComponents: 2, sampleIDField: "Vial" })]], [1, 2], scans, { foldIds: halves });
  const searched = (step) => pw.nestedValidate((train, inner) => pw.gridSearch(() => pw.pipeline(step, pls2), { k: [1] }, train, inner), scans, { foldIds: halves, innerSplits: (train) => train.ids.map((_, i) => Math.floor(i / 6)) });
  const nested = await searched(lss({ numComponents: 2, sampleIDField: "Vial" }));
  check("... in nestedValidate, once", nested.warnings.filter((w) => !w.startsWith("Inner folds") && w.includes("(Vial)")).length === 1, JSON.stringify(nested.warnings));
  check("... in plsdaPathSearch too", path.warnings.some((w) => w.includes("(Vial)")), JSON.stringify(path.warnings));

  const grouped = seen.withGroups("Instrument");
  const routes = {
    bootstrapPLS: (step) => pw.bootstrapPLS(pw.pipeline(step, pls2), grouped, { numBootstraps: 50 }),
    bootstrapPCA: (step) => pw.bootstrapPCA({ components: 2, steps: [step] }, grouped, { numBootstraps: 50 }),
    screenPLS: (step) => pw.screenPLS({ first: [step] }, [1, 2], grouped, { folds: 3 }),
    mccvOutlierMap: (step) => pw.mccvOutlierMap(pw.pipeline(step, pls2), grouped, { numResamples: 20 }),
    intervalPLSSearch: (step) => pw.intervalPLSSearch(grouped, { steps: [step], width: 10 }),
    batchMonitor: (step) => pw.batchMonitor({ preprocessing: [step], numComponents: 2 }).fit(grouped),
    preprocess: (step) => pw.preprocess(grouped, [step]),
    "a branch": (step) => pw.pipeline(pw.featureUnion([["a", step]]), pls2).fit(grouped),
  };
  const wrong = [];
  let ran = 0;
  for (const [name, run] of Object.entries(routes)) {
    for (const mode of ["within", "centroid"]) {
      const [byColumn, byGroups] = [{ groupField: "Instrument" }, {}].map((o) => refusal(() => run(pw.groupCenterStep({ mode, unseenGroup: "centroid", ...o }))));
      const runs = (await byGroups).startsWith("no error");
      ran += runs;
      if (!(await byColumn).includes("GroupCenter") || (await byColumn).includes("withGroups()") !== runs) wrong.push(`${name}, ${mode}: ${await byColumn} / ${await byGroups}`);
    }
  }
  check(`a route that refuses a groupField names withGroups() exactly where the step without it runs there (in ${ran} of 16 cases)`, !wrong.length && ran === 16, wrong.join("\n      "));

  const id = (name) => `INVALID_OPTION patworks:adaptation:${name}`;
  const advice = "{ factor:";
  const silent = { "one parameter": [{ func: (x) => x, metadataFields: ["path"] }, "FunctionSignature", "has one parameter"], "a parameter with a default": [{ func: (x, m = {}) => x, metadataFields: ["path"] }, "FunctionSignature", "default value"], "three parameters": [{ func: (a, b, c) => a, metadataFields: ["path"] }, "FunctionSignature", "has 3 parameters"], "the name y": [{ func: (x, m) => x, metadataFields: ["y"] }, "MetadataNames", "reserved"], "a name twice": [{ func: (x, m) => x, metadataFields: ["path", "path"] }, "MetadataNames", "unique"] };
  for (const [name, [options, which, word]] of Object.entries(silent)) {
    const said = await refusal(() => own(options));
    check(`metadataFunctionStep(), ${name}: refused without the advice to rename a column`, said.startsWith(id(which)) && said.includes(word) && !said.includes(advice), said);
  }
  await refuses("... a helper and a column of another name: with it", () => own({ func: "scaleByFactor", metadataFields: ["Dilution"] }), id("FunctionSignature"), advice);
  await refuses("metadataFields as a Map, which was taken as none", () => own({ func: (x, m) => x, metadataFields: new Map([["path", "path"]]) }), id("MetadataNames"), "Object.fromEntries(map)");
  await refuses("... or a Set", () => own({ func: (x, m) => x, metadataFields: new Set(["path"]) }), id("MetadataNames"), 'a list of names or { name: "column" }');
  const text = (options) => JSON.stringify(pw.groupCenterStep(options));
  check("groupCenterStep({ metadataField: null }) is the step without a column, as groupField: null", [{ metadataField: null }, { MetadataField: undefined }, { groupField: null, metadataField: null }].every((o) => text(o) === text({})));
  const when = seen.withSamples([{ name: "when", type: "time", values: list(24, (i) => `2026-01-${String(i + 1).padStart(2, "0")} 12:00`) }]);
  let moments = [];
  await pw.fitSteps([own({ func: (x, m) => ((moments = m.when), x), metadataFields: "when" })], when);
  check("a column of times reaches the function as milliseconds since 1970, as README.md says", moments[1] === Date.UTC(2026, 0, 2, 12) && readme.includes("a column of times the milliseconds since 1970, the time as it is written taken as UTC"), JSON.stringify(moments.slice(0, 2)));
}

{
  // The page, which has only batches and classes to give, reads there what a recipe needs.
  const { declared } = await import("../web/contract.js");
  const columns = (step) => (({ columns, rows }) => `${columns} ${rows.length}`)(declared(step));
  const says = [pw.loadingSpaceStandardizationStep({ temperatureField: "T" }), pw.metadataFunctionStep({ func: "addOffset", metadataFields: { offset: "Dark" } }), pw.groupCenterStep({ groupField: "Instrument" }), pw.groupCenterStep(), { op: "GroupCenter", metadatafield: "Lot" }].map(columns);
  check("web/contract.js says which columns a step reads, and that a GroupCenter with a groupField does not read the groups", says.join("|") === "T,SampleID 0|Dark 0|Instrument 0| 1|Lot 0", says.join("|"));
}

// ------------------------------------------------------ steps that read the axis

// Two bands on a slope; every spectrum is moved along the axis, in the second half of it by twice as much.
const nm = list(81, (j) => 1000 + 2.5 * j);
const moved = (n, shift, seed) => {
  const y = list(n, (i) => 5 + 3 * Math.sin(seed + 1.7 * i));
  const X = Float64Array.from(list(n, (i) => nm.map((v) => y[i] * 0.1 * Math.exp(-(((v - 1060 - shift(i)) / 9) ** 2)) + (1 + 0.1 * Math.cos(seed + i)) * Math.exp(-(((v - 1140 - 2 * shift(i)) / 11) ** 2)) + 0.0004 * (v - 1000))).flat());
  return new pw.Dataset({ name: "moved", axis: Float64Array.from(nm), axisName: "Wavelength", axisUnit: "nm", responseName: "Protein", responseUnit: "%", X, y: Float64Array.from(y), ids: list(n, (i) => `m${seed}-${i}`), roles: Array(n).fill("calibration"), sourceRows: list(n, (i) => i), source: {}, groups: list(n, (i) => "abc"[(i * 5) % 3]), groupName: "Batch" });
};
const drift = (i) => 1.6 * Math.sin(2.3 * i);
const [bands, unseen] = [moved(24, drift, 1), moved(9, (i) => drift(i + 0.5), 2)];
const pls1 = pw.pls({ components: 2 });
const windows = { anchorWindows: [[1040, 1080], [1115, 1165]], maxShift: 5 };
const unmoved = Array.from(moved(1, () => 0, 1).X);
const grid = list(40, (j) => 1010 + 4.25 * j);

await step("SpectralRegistration", pw.spectralRegistration, { data: bands, settings: [{ maxShift: 5 }, { maxShift: 3, reference: unmoved, searchPoints: 9, shiftTolerance: 1e-4 }], before: pls1 });
await step("PiecewiseSpectralRegistration", pw.piecewiseSpectralRegistration, { data: bands, settings: [windows, { ...windows, reference: unmoved, polarity: ["max", "max"], minProminence: 0.01, anchorNames: ["protein", "water"] }], before: pls1 });
await step("XAxisInterpolator", pw.interpolateAxisStep, { data: bands, settings: [{ commonXAxis: grid }, { commonXAxis: grid.slice().reverse(), method: "pchip" }, { commonXAxis: [...grid, 1300], method: "linear", right: null }], before: pls1 });

console.log("\nThe steps that read the axis: as each alone, before the rest of the pipeline\n");
{
  const predicted = async (template, train, data) => {
    const f = await template.fit(train);
    const { values } = await f.predict(data);
    f.dispose();
    return values;
  };
  const alone = {
    "spectralRegistration()": [pw.spectralRegistration({ maxShift: 5 }), async (train) => pw.spectralRegistration({ maxShift: 5 }).fit(train)],
    "piecewiseSpectralRegistration()": [pw.piecewiseSpectralRegistration(windows), async (train) => pw.piecewiseSpectralRegistration(windows).fit(train)],
    "interpolateAxisStep()": [pw.interpolateAxisStep({ commonXAxis: grid }), async () => ({ transform: async (d) => pw.interpolateAxis(d, { commonXAxis: grid }) })],
  };
  for (const [name, [made, fit]] of Object.entries(alone)) {
    const template = pw.pipeline(made, pw.snv(), pls1);
    const byHand = async (train, data) => {
      const own = await fit(train);
      return predicted(pw.pipeline(pw.snv(), pls1), await own.transform(train), await own.transform(data));
    };
    check(`${name}: fit() and predict() are those of the rest on what it gives alone, bit for bit`, same(await predicted(template, bands, unseen), await byHand(bands, unseen)));
    const cv = await pw.crossValidate(template, bands, { folds: 4 });
    let wrong = 0;
    for (let k = 0; k < 4; k++) {
      const [train, held] = [(f) => f !== k, (f) => f === k].map((of) => bands.take([...bands.ids.keys()].filter((i) => of(cv.foldIds[i]))));
      const values = await byHand(train, held);
      held.ids.forEach((id, i) => (wrong += !Object.is(values[i], cv.predictions.values[bands.ids.indexOf(id)])));
    }
    check("... and in every fold of crossValidate(), fitted to its training rows", wrong === 0, `${wrong} rows differ`);
    const rows = await pw.pipeline(made, pls1).fit(bands);
    check("... and one new spectrum alone is predicted as among others", Object.is((await rows.predict(unseen.take([4]))).values[0], (await rows.predict(unseen)).values[4]));
    rows.dispose();
  }
  const aligned = await pw.pipeline(pw.piecewiseSpectralRegistration(windows), pls1).fit(bands);
  const { baselineScore, meanImportance } = await pw.permutationImportance(aligned, bands, { variableGroups: [list(41, (j) => j), list(40, (j) => 41 + j)], numRepeats: 2 }); // (each band in one group)
  const rmse = Math.sqrt((await aligned.predict(bands)).values.reduce((t, v, i) => t + (v - bands.y[i]) ** 2, 0) / 24);
  check("permutationImportance() explains a model behind a registration: the band of the protein counts more", Math.abs(Math.abs(baselineScore) - rmse) < 1e-12 && meanImportance[0] > meanImportance[1], JSON.stringify([baselineScore, rmse, Array.from(meanImportance)]));
  aligned.dispose();
  const train = bands.take(list(15, (i) => i));
  const f = await pw.pipeline(pw.spectralRegistration({ maxShift: 5 }), pls1).fit(train);
  const [learned] = f.stepDetails;
  const mean = nm.map((_, j) => list(15, (i) => bands.X[i * 81 + j]).reduce((t, v) => t + v, 0) / 15);
  within("the reference is the mean of the rows it is fitted on", apart(learned.referenceSpectrum, mean), 1e-15);
  check("the columns that are left are those of the axis less maxShift at each end", same(Array.from(f.outputAxis), nm.filter((v) => v >= 1005 && v <= 1195)) && same(f.keptColumns, list(77, (j) => j + 2)), `${f.outputAxis.length}`);
  // What it is for: the bands moved, the content did not.
  const plain = pw.pipeline(pw.snv(), pls1);
  const errors = await Promise.all([pw.pipeline(pw.piecewiseSpectralRegistration(windows), pw.snv(), pls1), plain].map(async (t) => (await pw.crossValidate(t, bands, { folds: 4 })).rmse));
  check(`the bands put back in their places are predicted better (${errors.map((v) => v.toPrecision(3)).join(" against ")})`, errors[0] < errors[1]);
  f.dispose();
}

console.log("\ninterpolateAxisStep(): spectra on another axis (acceptsAnyInputWidth, AppVariableSelectionTest)\n");
{
  const other = pw.interpolateAxis(unseen, { commonXAxis: list(120, (j) => 1195 - 1.6 * j) }); // of an instrument that counts down
  const linear = { commonXAxis: grid, method: "linear" };
  const fitted = await pw.pipeline(pw.interpolateAxisStep(linear), pw.snv(), pls1).fit(bands);
  const hand = await pw.pipeline(pw.snv(), pls1).fit(pw.interpolateAxis(bands, linear));
  check("as the first step it takes new spectra of any width, on their own axis", same((await fitted.predict(other)).values, (await hand.predict(pw.interpolateAxis(other, linear))).values));
  check("the model stands on the grid, its variables called x_ and the value", same(fitted.outputAxis, grid) && fitted.features[1].name === "x_1014.25" && fitted.features[1].axis === 1014.25 && fitted.keptColumns === null, JSON.stringify(fitted.features[1]));
  const { rows } = await fitted.diagnostics(other);
  const own = await hand.diagnostics(pw.interpolateAxis(other, linear));
  check("diagnostics() takes them too", rows.length === 9 && rows.every((row, i) => Object.is(row.t2, own.rows[i].t2) && Object.is(row.q, own.rows[i].q)), JSON.stringify(rows[0]));
  const steps = await pw.fitSteps([pw.interpolateAxisStep(linear), pw.snv()], bands);
  const out = await steps.transform(other);
  check("fitSteps() gives spectra on the grid, in the unit of the data", same(Array.from(out.axis), grid) && out.axisUnit === "nm" && out.axisName === "Wavelength");
  // By the definition: a straight line between the two channels beside each value of the grid.
  const straight = grid.map((v) => {
    const j = nm.findLastIndex((a) => a <= v);
    const [a, b] = [bands.X[j], bands.X[j + 1] ?? 0];
    return a + ((b - a) * (v - nm[j])) / 2.5;
  });
  const bare = await (await pw.fitSteps([pw.interpolateAxisStep(linear)], bands)).transform(bands);
  within('method: "linear" is the straight line between two channels', apart(Array.from(bare.X.subarray(0, 40)), straight), 1e-14);
  await refuses("behind another step the axis is the model's own", async () => (await pw.pipeline(pw.snv(), pw.interpolateAxisStep(linear), pls1).fit(bands)).predict(other), "AXIS_MISMATCH");
  await refuses("spectra in another unit", () => fitted.predict(new pw.Dataset({ ...other, axisUnit: "cm-1" })), "AXIS_MISMATCH", "nm", "cm-1");
  await refuses("spectra that end before the grid does", () => fitted.predict(unseen.window(1000, 1150)), "NON_FINITE_OUTPUT", "above 1150 nm", "right: null");
  await refuses("a grid beyond the calibration spectra", () => pw.pipeline(pw.interpolateAxisStep({ commonXAxis: [990, 1000, 1010] }), pls1).fit(bands), "NON_FINITE_OUTPUT", "1 of the 3 values", "left: null");
  await refuses("behind pca(), whose scores stand at no wavelength", () => pw.pipeline(pw.pca(), pw.interpolateAxisStep(linear), pls1).fit(bands), "INVALID_AXIS patworks:adaptation:MissingAxis", "computed by PCA");
  for (const commonXAxis of [[1], [1, 2, 2], [1, 3, 2], [], null, ["1", "2"], [1, NaN]]) await refuses(`commonXAxis ${JSON.stringify(commonXAxis)}`, async () => pw.interpolateAxisStep({ commonXAxis }), "INVALID_AXIS patworks:adaptation:InvalidAxis");
  await refuses("a fill that is no number", async () => pw.interpolateAxisStep({ ...linear, left: "0" }), "INVALID_OPTION patworks:adaptation:InvalidFill");
  await refuses("exportModel", () => pw.exportModel(fitted), "UNSUPPORTED_EXPORT", "XAxisInterpolator");
  for (const f of [fitted, hand, steps]) f.dispose();
}

console.log("\nRegistration: what is refused\n");
{
  const flat = new pw.Dataset({ ...unseen, X: unseen.X.map((v, k) => ([2, 5].includes(Math.floor(k / 81)) ? 1 : v)) });
  const noUnit = new pw.Dataset({ ...bands, axisUnit: "" });
  for (const [name, made, code, id] of [["spectralRegistration()", pw.spectralRegistration({ maxShift: 5 }), "FLAT_SPECTRUM", "NoSpectralStructure"], ["piecewiseSpectralRegistration()", pw.piecewiseSpectralRegistration(windows), "UNRESOLVED_ANCHOR", "UnresolvedAnchor"]]) {
    const f = await pw.pipeline(made, pls1).fit(bands);
    await refuses(`${name}: every spectrum it cannot align is named`, () => f.predict(flat), `${code} patworks:adaptation:${id}`, "m2-2", "m2-5");
    const { values, failed } = await f.predict(flat, { onError: "row" });
    const whole = (await f.predict(unseen)).values;
    check('... with onError: "row" the others are predicted as ever', failed.map((e) => e.id).join() === "m2-2,m2-5" && values.every((v, i) => ([2, 5].includes(i) ? Number.isNaN(v) : Object.is(v, whole[i]))), JSON.stringify(failed));
    await refuses("... spectra in another unit", () => f.predict(new pw.Dataset({ ...unseen, axisUnit: "um" })), "AXIS_MISMATCH patworks:adaptation:RegistrationUnits");
    await refuses("... an axis without a unit", () => pw.pipeline(made, pls1).fit(noUnit), "AXIS_MISMATCH patworks:adaptation:RegistrationUnits");
    await refuses("... behind pca()", () => pw.pipeline(pw.pca(), made, pls1).fit(bands), "AXIS_MISMATCH patworks:adaptation:RegistrationAxis", "computed by PCA");
    const own = await made.fit(bands);
    for (const [where, run] of [
      ["in a pipeline", async () => pw.pipeline(own, pls1)],
      ["in fitSteps()", () => pw.fitSteps([pw.snv(), own], bands)],
      ["in a view of sport(), when it is made", async () => pw.sport({ views: [[], [own]] })],
      ["in domainInvariantPls(), when it is made", async () => pw.domainInvariantPls({ preprocessing: [own] })],
    ]) await refuses(`... one that is fitted already, ${where}`, run, "UNSUPPORTED_PIPELINE", "it is fitted already", "without fit()");
    check("... which keeps its options, and the step its fit()", JSON.stringify(own.options) === JSON.stringify(made.options) && !Object.keys(made).includes("fit"));
    await refuses("... exportModel", () => pw.exportModel(f), "UNSUPPORTED_EXPORT", "Registration");
    f.dispose();
    own.dispose();
  }
}

console.log("\ndomainInvariantPls(): its steps know the rows of source and target (Metadata and TargetMetadata of DomainInvariantPLS.m)\n");
{
  const target = new pw.Dataset({ ...unseen, y: new Float64Array(9).fill(NaN), groups: unseen.groups.slice().reverse() });
  const centred = pw.domainInvariantPls({ components: 2, preprocessing: [pw.snv(), pw.groupCenterStep()] });
  const f = await centred.fit(bands, target);
  const apartFrom = await pw.fitSteps([pw.snv(), pw.groupCenterStep()], bands);
  const byHand = await pw.domainInvariantPls({ components: 2 }).fit(await apartFrom.transform(bands), await apartFrom.transform(target));
  check("groupCenterStep() in mode within: every row by the mean of its own batch, in both", same((await f.predict(target)).values, (await byHand.predict(await apartFrom.transform(target))).values));
  const mixed = await centred.fit(bands, new pw.Dataset({ ...target, groups: unseen.groups }));
  check("... other batches of the target give another model", !same((await mixed.predict(target)).values, (await f.predict(target)).values));
  const none = (d) => new pw.Dataset({ ...d, groups: null });
  await refuses("a target without batches is refused, and named", () => centred.fit(bands, none(target)), "INVALID_STEP", "The target spectra: ", "MissingGroupLabels");
  await refuses("a source without them", () => centred.fit(none(bands), target), "INVALID_STEP", "MissingGroupLabels");
  await refuses("new spectra without them", () => f.predict(none(unseen)), "INVALID_STEP", "MissingGroupLabels");
  await refuses("a batch of the target that the source does not have", () => centred.fit(bands, new pw.Dataset({ ...target, groups: target.groups.map((g, i) => (i ? g : "new")) })), "INVALID_STEP patworks:preprocessing:UnseenGroup", "m2-0", "unseenGroup");
  const column = (d) => none(d).withSamples([{ name: "Line", values: d.groups.slice() }]);
  const byColumn = await pw.domainInvariantPls({ components: 2, preprocessing: [pw.snv(), pw.groupCenterStep({ groupField: "Line" })] }).fit(column(bands), column(target));
  check("a groupField reads the column of each of the two", same((await byColumn.predict(column(target))).values, (await f.predict(target)).values));
  for (const m of [f, byHand, mixed, byColumn, apartFrom]) m.dispose();
}

finish();
