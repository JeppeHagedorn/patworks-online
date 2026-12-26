#!/usr/bin/env node
// The steps that read columns about the samples (web/column-steps.js) through
// the public API: pw.loadingSpaceStandardizationStep(), a correction by every
// spectrum's own temperature.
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
  await refuses("the function's own object as a step", () => pw.pipeline(pw.loadingSpaceStandardization({ numComponents: 3 }), pls), "UNSUPPORTED_PIPELINE", "which every fold fits again, it is loadingSpaceStandardizationStep()");
  const inside = [["bootstrapPLS", () => pw.bootstrapPLS(pw.pipeline(lss({ numComponents: 3, xExternal: design }), pls), calibration, { numBootstraps: 50 })], ["columnTransformer()", () => pw.pipeline(pw.columnTransformer([["a", lss({ numComponents: 3, xExternal: design }), "all"]]), pls).fit(calibration)]];
  for (const [name, run] of inside) {
    const said = await refusal(run);
    check(`${name} takes no step of a later family`, /^(UNSUPPORTED_PIPELINE|INVALID_OPTION|INVALID_STEP)/.test(said) && said.includes("LoadingSpaceStandardization"), said);
  }
}

finish();
