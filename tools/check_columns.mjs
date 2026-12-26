#!/usr/bin/env node
// The steps that read columns about the samples (web/column-steps.js) through
// the public API: pw.loadingSpaceStandardizationStep(), a correction by every
// spectrum's own temperature, pw.metadataFunctionStep(), one by a function of
// the user's and what is known of each sample, and pw.groupCenterStep() with a
// groupField, the centre of each of the groups that a column names.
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
      check(`${name}${more.mode ? ", centroid" : ""}: cross-validation and prediction are, bit for bit, those of withGroups("Instrument")`, same(said(cvA.predictions), said(cvB.predictions)) && same(said(await x.predict(later)), said(await y.predict(later.withGroups("Instrument")))));
    }
  }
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

{
  // The page, which has only batches and classes to give, reads there what a recipe needs.
  const { declared } = await import("../web/contract.js");
  const columns = (step) => (({ columns, rows }) => `${columns} ${rows.length}`)(declared(step));
  const says = [pw.loadingSpaceStandardizationStep({ temperatureField: "T" }), pw.metadataFunctionStep({ func: "addOffset", metadataFields: { offset: "Dark" } }), pw.groupCenterStep({ groupField: "Instrument" }), pw.groupCenterStep(), { op: "GroupCenter", metadatafield: "Lot" }].map(columns);
  check("web/contract.js says which columns a step reads, and that a GroupCenter with a groupField does not read the groups", says.join("|") === "T,SampleID 0|Dark 0|Instrument 0| 1|Lot 0", says.join("|"));
}

finish();
