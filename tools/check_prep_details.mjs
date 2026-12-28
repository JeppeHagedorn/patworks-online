#!/usr/bin/env node
// What the data and the preprocessing steps say beside their numbers, through
// the public API (web/patworks.js) on the built WebAssembly modules:
//
// 1. Dataset.window() keeps what PATworks keeps, and refuses a range without a
//    channel (SpectralDataTest.m);
// 2. the warnings of a zero divisor (RNV, PeakNormalizer, BandNormalizer), of
//    variables without a scale (ParetoScaler) and of values below 0
//    (IntensityConverter), by sample id, wherever a fitted step says something,
//    and nowhere on the beer study;
// 3. the lambda that whittaker() chooses, with its criteria;
// 4. the spectra after the first steps of a fitted pipeline (transformThrough);
// 5. what the scalers and scatter corrections learned, and the inverse of the
//    column scalers.
//
// The values and identifiers that PATworks' own tests assert are in
// prep_details_patworks.json (tools/extract_prep_details_fixtures.py), with the
// tests' tolerances; the independent NumPy calculation on beer spectra is
// prep_details_reference.json (tools/make_prep_details_reference.py): 1e-9
// relative for the criteria (a dense inverse there, a banded system here), 1e-12
// for the statistics. The rest are two routes to one answer.
//
//   node tools/check_prep_details.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/${name}.json`, "utf8"));
const patworks = fixture("prep_details_patworks");
const reference = fixture("prep_details_reference");
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const [cal, test] = ["calibration", "test"].map((role) => beer.role(role));

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const refusal = async (run) => {
  try {
    await run();
    return { message: "no error" };
  } catch (error) {
    return error;
  }
};
const refused = async (what, run, code, ...words) => {
  const error = await refusal(run);
  check(what, error.code === code && words.every((word) => error.message.includes(word) || error.details?.id === word), `${error.code}: ${error.message}`);
};
const same = (a, b) => a.length === b.length && Array.prototype.every.call(a, (v, i) => Object.is(v, b[i]));
const near = (a, b, tolerance) => a.length === b.length && Array.prototype.every.call(a, (v, i) => Math.abs(v - b[i]) <= tolerance * Math.max(1, Math.abs(b[i])));
const within = (a, b, tolerance) => a.length === b.length && Array.prototype.every.call(a, (v, i) => Math.abs(v - b[i]) <= tolerance);
/** A dataset of a matrix, its rows s1, s2, ... */
const made = (X, more = {}) =>
  new pw.Dataset({ name: "made", X: Float64Array.from(X.flat()), axis: Float64Array.from(X[0], (_, j) => 500 + 2 * j), axisName: "Wavelength", axisUnit: "nm", y: Float64Array.from(X, (_, i) => i), responseName: "y", responseUnit: "", ids: X.map((_, i) => `s${i + 1}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), ...more });
/** `data` with some of its spectra changed: change(X, start of a row, its id). */
const changed = (data, change) => {
  const X = data.X.slice();
  data.ids.forEach((id, i) => change(X, i * data.cols, id));
  return new pw.Dataset({ ...data, X });
};
const stepOf = ({ op, ...options }) => pw.step(op, options);

console.log("A range of the axis\n");
{
  const { axis, from, to, columns, empty, id } = patworks.window;
  const data = made([[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]], { axis: Float64Array.from(axis) });
  const part = data.window(from, to);
  check("both ends belong to it", same(part.axis, columns.map((j) => axis[j])) && same(part.X, [2, 3, 4, 7, 8, 9]), String(part.axis));
  check("... in either order", same(data.window(to, from).axis, part.axis));
  await refused("a range outside the axis", () => data.window(...empty), "EMPTY_WINDOW", id, "between 5000 and 6000", "5 points, 1000 to 1400 nm");
  await refused("... on the other side", () => data.window(1, 999), "EMPTY_WINDOW", id);
  await refused("a range between two channels", () => beer.window(1100.5, 1100.7), "EMPTY_WINDOW", id);
  for (const [from, to] of [[NaN, 1200], ["1100", 1200], [1100, undefined]]) await refused(`limits that are no numbers: ${from} and ${to}`, () => beer.window(from, to), "INVALID_OPTION", "two numbers");
  check("Infinity leaves an end open, on an axis that runs down too", beer.window(1200, Infinity).axis[0] === 1200 && beer.window(1200, Infinity).axis.at(-1) === beer.axis.at(-1) && same(beer.window(-Infinity, 1200).axis, beer.window(beer.axis[0], 1200).axis) && beer.window(-Infinity, Infinity).cols === beer.cols && same(made([[1, 2, 3]], { axis: Float64Array.from([4000, 3000, 2000]) }).window(3000, Infinity).axis, [4000, 3000]));
  check("a limit between two channels takes the nearest one, as before", same(beer.window(1100.9, 1110.9).axis, [1100, 1102, 1104, 1106, 1108, 1110]));
  check("one channel, and an axis that runs down", beer.window(1100, 1100).cols === 1 && same(made([[1, 2, 3]], { axis: Float64Array.from([4000, 3000, 2000]) }).window(2000, 3100).axis, [3000, 2000]));
}

console.log("\nWarnings of the steps\n");
const said = (list, id) => list.filter((text) => text.includes(`(${id})`));
{
  for (const { step, X, id, rows, expected, absTol, source } of patworks.warnings) {
    const data = made(X);
    const fitted = await pw.fitSteps([stepOf(step)], data);
    const [text = "", ...more] = said(fitted.warnings, id);
    check(`${source.test}: ${text}`, !more.length && fitted.warnings.length === 1 && (rows.length ? rows.every((i) => text.includes(data.ids[i])) && !data.ids.some((name, i) => text.includes(name) && !rows.includes(i)) : text.includes(": 500.")), fitted.warnings.join(" / ") || "nothing");
    if (expected) check("... and the values are PATworks'", within(fitted.transformed.X, expected.flat(), absTol), String(fitted.transformed.X));
    await fitted.transform(data);
    check("... rowWarnings says it of new rows, and nothing of variables", same(fitted.rowWarnings, rows.length ? [text] : []), fitted.rowWarnings.join(" / "));
  }
  for (const { step, X, at, value } of patworks.refused) {
    await refused(`${step.InputUnit} of ${value} has no ${step.OutputUnit}: refused, by its place`, () => pw.fitSteps([stepOf(step)], made(X)), "NON_FINITE_OUTPUT", ` ${value} at ${500 + 2 * at} cannot be converted`, "s1", "InputUnit");
  }
  const [{ step: small, scale }] = patworks.quiet;
  check("small values are no zeros", !(await pw.fitSteps([stepOf(small)], changed(cal, (X, at) => { for (let j = at; j < at + cal.cols; j++) X[j] *= scale; }))).warnings.length);
}
{
  // Beer with C3 (T3) almost constant, 0 at 420 nm in C4 (T4), and -1 at 402 nm in C5 (T5).
  const odd = (data) => changed(data, (X, at, id) => {
    if (/3$/.test(id) && id.length === 2) X.fill(1, at, at + 900);
    if (/^.4$/.test(id)) X[at + 10] = 0;
    if (/^.5$/.test(id)) X[at + 1] = -1;
  });
  const steps = {
    "rnv()": [pw.rnv(), "ZeroRobustSpread", 3],
    "peakNormalize()": [pw.peakNormalize({ point: 420 }), "ZeroPeakFactor", 4],
    "bandNormalize()": [pw.bandNormalize({ start: 420, end: 420 }), "ZeroBandFactor", 4],
    "Kubelka-Munk": [pw.step("IntensityConverter", { inputUnit: "reflectance", outputUnit: "kubelka_munk" }), "NonPhysicalInput", 5],
  };
  const [oddCal, oddTest] = [odd(cal).select(cal.ids.filter((id) => id !== "C4")), odd(test)]; // (a reflectance of 0 is refused)
  for (const [name, [step, id, k]] of Object.entries(steps)) {
    const own = name === "Kubelka-Munk" ? oddCal : odd(cal);
    const model = await pw.pipeline(step, pw.pls({ components: 2 })).fit(own);
    const fresh = name === "Kubelka-Munk" ? oddTest.take([4, 5, 6]) : oddTest;
    const [atFit, atPredict] = [said(model.warnings, `patworks:preprocessing:${id}`), (await model.predict(fresh)).warnings ?? []];
    check(`${name}: a fitted pipeline names C${k}, and predict() T${k}`, atFit.length === 1 && atFit[0].includes(`C${k}`) && atPredict.length === 1 && atPredict[0].includes(`T${k}`), [...atFit, ...atPredict].join(" / "));
    const quiet = await pw.pipeline(step, pw.pls({ components: 2 })).fit(cal);
    const [clean, silent] = [await quiet.predict(test), await pw.fitSteps([step], cal)];
    check(`... and nothing on beer`, !quiet.warnings.length && !("warnings" in clean) && !silent.warnings.length, [...quiet.warnings, ...(clean.warnings ?? [])].join(" / "));
    check("... a call without such a row says nothing after one with it", (await model.predict(test)).warnings === undefined);
  }
  const chain = await pw.pipeline(pw.peakNormalize({ point: 420 }), pw.osc({ numComponents: 1 }), pw.pls({ components: 1 })).fit(odd(cal));
  check("in the chains of the extras module too", chain.warnings.length === 1 && chain.warnings[0].includes("C4") && (await chain.predict(oddTest)).warnings.length === 1, chain.warnings.join(" / "));
  const branch = await pw.fitSteps([pw.featureUnion([["a", pw.rnv()], ["b", pw.snv()]])], odd(cal));
  check("... in a branch", branch.warnings.length === 1 && branch.warnings[0].includes("C3"), branch.warnings.join(" / "));
  const later = await pw.pipeline(pw.peakNormalize({ point: 420 }), pw.robustPca({ numComponents: 2 }), pw.pls({ components: 2 })).fit(odd(cal));
  check("... and before a step of a later family", later.warnings.filter((text) => text.includes("C4 ") || text.includes("C4;")).length === 1 && (await later.predict(oddTest)).warnings.filter((text) => text.includes("T4;")).length === 1, later.warnings.join(" / "));
  const classes = pw.datasets.withClasses(odd(cal), (row) => (row.reference > 11.5 ? "high" : "low"));
  const sorts = await pw.pipeline(pw.rnv(), pw.plsda({ components: 2 })).fit(classes);
  check("... of a classifier", sorts.warnings.some((text) => text.includes("C3")) && (await sorts.predict(oddTest)).warnings.some((text) => text.includes("T3")), sorts.warnings.join(" / "));
  const many = await pw.fitSteps([pw.paretoScale()], changed(cal, (X, at) => X.fill(1, at + 3, at + 10)));
  check("paretoScale() names five of seven constant variables", many.warnings.length === 1 && many.warnings[0].includes("zero for 7 variables") && many.warnings[0].includes("406, 408, 410, 412, 414 and 2 more"), many.warnings.join(" / "));
  check("... and scales none when P is 0", !(await pw.fitSteps([pw.paretoScale({ p: 0 })], many.transformed)).warnings.length);
  await refused("a refused conversion behind a selection names its wavelength", () => pw.fitSteps([pw.selectRange({ ranges: [[1000, 1200]] }), pw.step("IntensityConverter", { inputUnit: "transmittance", outputUnit: "absorbance" })], changed(cal, (X, at, id) => { if (id === "C7") X[at + 310] = -0.5; })), "NON_FINITE_OUTPUT", "transmittance -0.5 at 1020 cannot", "C7");
}

console.log("\nThe lambda of whittaker()\n");
{
  const part = (data) => data.window(beer.axis[reference.columns[0]], beer.axis[reference.columns[1] - 1]);
  // (With the noise of make_prep_details_reference.py: the spectra of beer are too smooth to need a lambda.)
  const noisy = (data) => new pw.Dataset({ ...data, X: data.X.map((v, k) => v + 0.0004 * (Math.floor(k / data.cols) + 1) * Math.sin((k * k) % 1009)) });
  const [narrow, five] = [noisy(part(cal)), noisy(part(test).take([0, 1, 2, 3, 4]))];
  for (const { lambda, criteria, lambdas, calibrationLambda } of reference.whittaker) {
    const own = await pw.fitStep(pw.whittaker({ lambda, lambdaGrid: reference.lambdaGrid }), narrow);
    const told = await own.details(five);
    check(`"${lambda}": the criterion of five spectra at ${reference.lambdaGrid.length} lambdas, against NumPy`, told.criteria.every((row, i) => Array.prototype.every.call(row, (v, k) => Math.abs(v - criteria[i][k]) <= 1e-9 * criteria[i][k])) && told.ids.join() === five.ids.join(), JSON.stringify(told.criteria[0]));
    check("... and the lambda of each", same(told.lambdas, lambdas) && own.properties.FittedLambda === null, String(told.lambdas));
    const shared = await pw.fitStep(pw.whittaker({ lambda, lambdaGrid: reference.lambdaGrid, lambdaScope: "calibration" }), narrow);
    const steps = await pw.fitSteps([pw.whittaker({ lambda, lambdaGrid: reference.lambdaGrid, lambdaScope: "calibration" })], narrow);
    check(`... one for all calibration spectra: ${calibrationLambda}`, shared.properties.FittedLambda === calibrationLambda && steps.stepDetails[0].fittedLambda === calibrationLambda, String(shared.properties.FittedLambda));
    const smoothed = await own.transform(five);
    let off = 0;
    for (const [i, l] of lambdas.entries()) {
      const fixed = await (await pw.fitStep(pw.whittaker({ lambda: l }), narrow)).transform(five.take([i]));
      fixed.X.forEach((v, j) => (off = Math.max(off, Math.abs(v - smoothed.X[i * five.cols + j]))));
    }
    check(`autoLambdaOutputsUseChosenLambda: each spectrum is smoothed with its own (${off.toExponential(1)})`, off <= patworks.whittaker.own.absTol);
    const fixed = await pw.fitStep(pw.whittaker({ lambda: calibrationLambda }), narrow);
    check("... and all with the shared one, bit for bit", same((await shared.transform(five)).X, (await fixed.transform(five)).X) && same((await steps.transform(five)).X, (await shared.transform(five)).X));
  }
  const { lambda, lambdas } = patworks.whittaker.fixed;
  const fixed = await pw.fitStep(pw.whittaker({ lambda }), narrow);
  const { lambdas: repeated, criteria: none } = await fixed.details(five.take([0, 1]));
  check("numericLambdaMatchesClosedForm: a number is repeated, without criteria", fixed.properties.FittedLambda === lambda && same(repeated, lambdas) && none.length === 0);
  let state = 7;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const signal = (noise) => Array.from({ length: 300 }, (_, j) => Math.sin(j / 25) + noise * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()));
  const data = made(patworks.whittaker.noisier.noise.map(signal));
  for (const rule of ["gcv", "cv"]) {
    const told = await (await pw.fitStep(pw.whittaker({ lambda: rule }), data)).details(data);
    check(`gcvChoosesLargerLambdaForNoisierData, "${rule}": ${[...told.lambdas].map((v) => v.toPrecision(3)).join(" and ")}, of 41`, told.lambdas[1] > told.lambdas[0] && told.criteria.every((row) => row.length === 41));
  }
  await refused("another step still has fitSteps()", () => pw.fitStep(pw.snv(), cal), "INVALID_OPTION", "whittaker()", "pw.fitSteps");
  {
    const grid = await pw.fitStep(pw.whittaker({ lambda: "gcv", lambdaGrid: [1e-20, 1, 100] }), data);
    const { criteria } = await grid.details(data);
    check("a lambda of the grid that cannot be used has the criterion Infinity, as in PATworks", criteria.some((row) => row[0] === Infinity) && criteria.every((row) => !row.some(Number.isNaN)));
  }
  await refused("spectra on another axis", () => fixed.details(test), "AXIS_MISMATCH");
}

console.log("\nThe spectra after the first steps\n");
{
  const template = pw.pipeline(pw.msc(), pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), pw.standardScale(), pw.pls({ components: patworks.through.components }));
  const model = await template.fit(cal);
  let data = cal;
  let fresh = test;
  for (const [k, step] of template.steps.slice(0, -1).entries()) {
    const own = await pw.fitSteps([step], data);
    [data, fresh] = [own.transformed, await own.transform(fresh)];
    const got = await model.preprocessed(test, { steps: k + 1 });
    check(`pipelineAndCompositionEndToEndParity: after ${k + 1}, step by step by hand`, same(got.X, fresh.X) && same(got.axis, fresh.axis) && got.ids.join() === test.ids.join() && got.source.preprocessing.length === k + 1);
  }
  check("all steps unless told how many; none gives the spectra", same((await model.preprocessed(test)).X, fresh.X) && same((await model.preprocessed(test, { steps: 0 })).X, test.X));
  check("the references, the roles and the unit stay", same((await model.preprocessed(test)).y, test.y) && fresh.axisUnit === "nm");
  await refused("more steps than there are", () => model.preprocessed(test, { steps: 4 }), "INVALID_OPTION", "patworks:pipeline:InvalidStep", "from 0 to 3");
  await refused("spectra on another axis", () => model.preprocessed(test.window(500, 900)), "AXIS_MISMATCH");

  // What the model predicts is its coefficients on the filtered spectra: another way to them.
  const linear = (fitted, { X, rows, cols }) => Float64Array.from({ length: rows }, (_, i) => fitted.intercept + fitted.coef.reduce((sum, b, j) => sum + b * X[i * cols + j], 0));
  const filters = { "osc()": pw.osc({ numComponents: 1 }), "oplsFilter()": pw.oplsFilter(), "directOrthogonalization()": pw.directOrthogonalization() };
  for (const [name, filter] of Object.entries(filters)) {
    const fitted = await pw.pipeline(pw.snv(), pw.selectRange({ ranges: [[1100, 1300]] }), filter, pw.pls({ components: 2 })).fit(cal);
    const filtered = await fitted.preprocessed(test);
    const { values } = await fitted.predict(test);
    check(`the spectra behind ${name}, on their wavelengths: with the coefficients they give the predictions`, near(linear(fitted, filtered), values, 1e-9) && filtered.axis[0] === 1100 && filtered.cols === 101 && !same(filtered.X, (await fitted.preprocessed(test, { steps: 2 })).X));
    // ... and by hand from what the filter learned: t = (x - mean) w, x - t p.
    if (name === "oplsFilter()") {
      const before = await fitted.preprocessed(test, { steps: 2 });
      const rows = await fitted.preprocessed(cal, { steps: 2 });
      const [{ weights: [w], loadings: [p] }] = fitted.filters;
      const mean = w.map((_, j) => cal.ids.reduce((sum, _, i) => sum + rows.X[i * rows.cols + j], 0) / cal.rows);
      const byHand = before.X.map((v, k) => {
        const row = Math.floor(k / before.cols) * before.cols;
        return v - w.reduce((sum, weight, j) => sum + weight * (before.X[row + j] - mean[j]), 0) * p[k % before.cols];
      });
      check("... and it is x - t p' of the weights and loadings in fitted.filters", near(filtered.X, byHand, 1e-10));
    }
  }
  const scores = await pw.pipeline(pw.snv(), pw.pca({ numComponents: 3 }), pw.mlr()).fit(cal);
  const three = await scores.preprocessed(test);
  check("behind pca() the axis counts the features", three.cols === 3 && same(three.axis, [0, 1, 2]) && three.axisName === "feature" && (await scores.preprocessed(test, { steps: 1 })).cols === test.cols);
  const later = await pw.pipeline(pw.snv(), pw.msc(), pw.robustPca({ numComponents: 2 }), pw.standardScale(), pw.mlr()).fit(cal);
  for (const [steps, cols] of [[1, 926], [2, 926], [3, 2], [4, 2]]) {
    const got = await later.preprocessed(test, { steps });
    const own = await (await pw.fitSteps(later.steps.slice(0, steps), cal)).transform(test);
    check(`around a step of a later family: after ${steps}`, got.cols === cols && same(got.X, own.X) && same(got.axis, own.axis));
  }
  check("... and the model still predicts", (await later.predict(test)).values.every(Number.isFinite));
  const grouped = pw.datasets.withClasses(cal, (row) => (row.reference > 11.5 ? "high" : "low"));
  const lots = (d) => new pw.Dataset({ ...d, groups: d.ids.map((_, i) => "ABC"[i % 3]) });
  const centred = await pw.pipeline(pw.groupCenterStep(), pw.snv(), pw.plsda({ components: 2 })).fit(lots(grouped));
  check("of a classifier, with a step that reads the groups", same((await centred.preprocessed(lots(test), { steps: 1 })).X, (await (await pw.fitSteps([pw.groupCenterStep()], lots(cal))).transform(lots(test))).X));
  const two = new pw.Dataset({ ...cal, y: undefined, responseName: undefined, responseUnit: undefined, Y: Float64Array.from(cal.ids.flatMap((_, i) => [cal.y[i], Math.sin(i)])), responseNames: ["a", "b"], responseUnits: ["", ""] });
  const both = await pw.pipeline(pw.osc({ numComponents: 1 }), pw.pls({ components: 2 })).fit(two);
  check("of a model of several responses", (await both.preprocessed(test)).cols === 926);
  const gaps = changed(test, (X, at) => (X[at + 5] = NaN));
  const filled = await pw.pipeline(pw.fittedImputerStep(), pw.snv(), pw.pls({ components: 2 })).fit(cal);
  check("gaps are filled where the first step fills them", (await filled.preprocessed(gaps, { steps: 1 })).X.every(Number.isFinite));
  await refused("... and refused elsewhere", () => model.preprocessed(gaps), "NON_FINITE");
  const flat = changed(test, (X, at, id) => { if (id === "T3") X.fill(1, at, at + 900); });
  const robust = await pw.pipeline(pw.rnv(), pw.pls({ components: 1 })).fit(cal);
  check("what a step has to say of the rows is in the notes", (await robust.preprocessed(flat)).source.notes.some((text) => text.includes("T3")) && !(await robust.preprocessed(test)).source.notes?.length);
  model.dispose();
  await refused("a disposed model", () => model.preprocessed(test), "STALE_HANDLE");
}

console.log("\nWhat the scalers learned\n");
{
  const { step, X, mean, scale, absTol } = patworks.fitted;
  const [told] = (await pw.fitSteps([stepOf(step)], made(X))).stepDetails;
  check("paretoUsesPopulationDeviation: mean and scale", within(told.mean, mean, absTol) && within(told.scale, scale, absTol) && told.op === "ParetoScaler" && told.step === 0, JSON.stringify(told));
  const narrow = cal.window(beer.axis[reference.columns[0]], beer.axis[reference.columns[1] - 1]);
  for (const { step: written, ...want } of reference.learned) {
    const [{ op, step: at, ...here }] = (await pw.fitSteps([stepOf(written)], narrow)).stepDetails;
    check(`${op}: ${Object.keys(want).join(", ")}, against NumPy`, at === 0 && Object.keys(here).join() === Object.keys(want).join() && Object.entries(want).every(([key, value]) => (key === "usableVariables" ? same(here[key], value) : near(here[key], value, 1e-12))));
  }
  const model = await pw.pipeline(pw.snv(), pw.osc({ numComponents: 1 }), pw.standardScale(), pw.meanCenter(), pw.pls({ components: 1 })).fit(cal);
  check("in a fitted pipeline, each at its place", model.stepDetails.map((s) => `${s.step} ${s.op}`).join() === "2 StandardScaler,3 MeanCenter" && model.stepDetails[0].mean.length === cal.cols, model.stepDetails.map((s) => s.op).join());
  const later = await pw.pipeline(pw.msc(), pw.robustPca({ numComponents: 2 }), pw.standardScale(), pw.mlr()).fit(cal);
  check("... before and behind a step of a later family", later.stepDetails.map((s) => s.op).join() === "RobustPCA,MSC,StandardScaler" && later.stepDetails.map((s) => s.step).join() === "1,0,2", later.stepDetails.map((s) => `${s.step} ${s.op}`).join());
  check("a step that learns nothing is not in it", !(await pw.fitSteps([pw.snv()], cal)).stepDetails.length);
  model.stepDetails[0].mean.fill(0);
  check("changing what it gives changes nothing", model.stepDetails[0].mean[0] !== 0);
}
{
  const { step, X, absTol } = patworks.inverse;
  const fitted = await pw.fitSteps([stepOf(step)], made(X));
  check("paretoInvertsTransformation", within((await fitted.inverseTransform(fitted.transformed)).X, X.flat(), absTol));
  const constant = changed(cal, (values, at) => (values[at + 3] = 2));
  for (const [name, one] of Object.entries({ "standardScale()": pw.standardScale(), "standardScale({ withMean: false })": pw.standardScale({ withMean: false }), "standardScale({ withStd: false })": pw.standardScale({ withStd: false }), "paretoScale()": pw.paretoScale(), "meanCenter()": pw.meanCenter() })) {
    const own = await pw.fitSteps([one], constant);
    const back = await own.inverseTransform(await own.transform(test));
    check(`${name}: back to the spectra, a constant variable too`, within(back.X, test.X, 1e-14 * 8) && !back.source.preprocessing.length && same(back.axis, test.axis));
  }
  await refused("it takes no options", () => fitted.inverseTransform(fitted.transformed, { factors: [1, 1, 1] }), "INVALID_OPTION", "MATLAB:TooManyInputs", "no options");
  await refused("paretoInverseChecksWidth", () => fitted.inverseTransform(cal), "AXIS_MISMATCH");
  await refused("snv() has none", async () => (await pw.fitSteps([pw.snv()], cal)).inverseTransform(cal), "UNSUPPORTED_MODEL", "StandardScaler");
}

console.log(failures ? `\n${failures} of the checks failed.` : "\nThe steps say what they did.");
process.exit(failures ? 1 : 0);
