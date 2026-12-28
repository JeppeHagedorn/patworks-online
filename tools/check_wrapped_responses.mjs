// Models of several responses that combine or correct other models, or take the
// responses as concentrations, through the public API: cls() and pacls() in a
// pipeline.
//
// Each is held to (a) PATworks' own tests of several responses, where it has
// one; (b) NumPy and SciPy, written from the definitions
// (tools/make_wrapped_responses_reference.py); and (c) what must hold: the same
// numbers by another route, and the responses found by name.
//
//   node tools/check_wrapped_responses.mjs
//
// tools/check_responses.mjs has pls(), and what every other function says of
// several responses. Exits non-zero on any failure.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const wasm = (name) => readFileSync(`${root}web/pkg/${name}_bg.wasm`);
await pw.load({ module: wasm("patworks_wasm"), extra: wasm("patworks_extra"), more: wasm("patworks_more") });

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const errorOf = async (run) => {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
};
/** `run` is refused with this code, and a message that holds `words`. */
const refused = async (what, run, code, words, id) => {
  const error = await errorOf(run);
  check(what, error?.code === code && error.message.includes(words) && (id === undefined || error.details?.id === id), error ? `${error.code ?? error.stack}: ${error.message} (${error.details?.id ?? "no id"})` : "it is not refused");
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const list = (values) => Array.from(values, (v) => (Number.isNaN(v) ? "NaN" : v));
const P = (...steps) => pw.pipeline(...steps);
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const ofColumn = (values, j, q = 3) => Array.from(values).filter((_, k) => k % q === j);
/** The largest difference between rows of `q` numbers, each relative to the largest of its column: the responses differ by five decades. */
const apart = (got, wanted, q = 3) => (got.length !== wanted.length ? Infinity : Math.max(...Array.from({ length: q }, (_, j) => Math.max(...ofColumn(got, j, q).map((v, i) => Math.abs(v - ofColumn(wanted, j, q)[i]))) / Math.max(...ofColumn(wanted, j, q).map(Math.abs)))));

const fixture = (name) => JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/${name}.json`, "utf8"));
const numbers = fixture("responses_reference");
const reference = fixture("wrapped_responses_reference");
const LIMIT = reference.tolerance;
const { responseNames: NAMES, responseUnits: UNITS, channels } = numbers;
const dataOf = (X, Y, prefix, role) => {
  const ids = Array.from({ length: X.length / channels }, (_, i) => `${prefix}${i + 1}`);
  return new pw.Dataset({ name: "made up", axis: Float64Array.from({ length: channels }, (_, j) => 1000 + 10 * j), axisName: "Wavelength", axisUnit: "nm", X: Float64Array.from(X), Y: Float64Array.from(Y), responseNames: NAMES, responseUnits: UNITS, ids, roles: ids.map(() => role), sourceRows: ids.map((_, i) => i), source: {} });
};
const cal = dataOf(numbers.X, numbers.Y, "C", "calibration");
const test = dataOf(numbers.XTest, numbers.YTest, "T", "test");
const ORDER = [2, 0, 1];
/** The same with the responses in another order. */
const turned = (d) => d.response(ORDER);
const lacking = new pw.Dataset({ ...cal, Y: cal.Y.map((v, k) => (k === 7 ? NaN : v)) });

// ------------------------------------------------------------ mixtures

console.log("\ncls() and pacls() in a pipeline: a component for each response\n");
{
  // (The first call of the file: the part that knows several responses is not here yet.)
  const wanted = reference.mixtures;
  const largest = {};
  for (const [name, model] of Object.entries({ ls: pw.cls({ algorithm: "ls" }), cnnls: pw.cls(), pacls: pw.pacls({ numResidualComponents: 2 }) })) {
    const fitted = await P(model).fit(cal);
    const p = await fitted.predict(test);
    largest[name] = apart(p.values, wanted[name]);
    if (name === "ls") {
      largest.spectra = apart(Float64Array.from({ length: 3 * channels }, (_, k) => fitted.spectra.X[(k % 3) * channels + Math.floor(k / 3)]), Array.from({ length: 3 * channels }, (_, k) => wanted.spectra[(k % 3) * channels + Math.floor(k / 3)]));
      check("the model and its predictions have the names and units of all", same([fitted.responseNames, fitted.responseUnits, fitted.component, fitted.numComponents, "responseName" in fitted], [NAMES, UNITS, null, 3, false]) && same([p.rows, p.cols, p.responseNames, p.responseUnits, p.ids], [9, 3, NAMES, UNITS, test.ids]) && same(list(p.response("Lactate").values), ofColumn(p.values, 1)));
      const { concentrations } = await fitted.concentrations(test);
      const [direct, one] = [await pw.fitCLS(cal, undefined, { algorithm: "ls" }), await P(model).fit(cal.response("Lactate"))];
      check("they are those of fitCLS() of the dataset, and of concentrations(), to the last bit", same(list(p.values), list(concentrations.X)) && same(list(p.values), list((await direct.predict(test)).concentrations.X)));
      check("one response is a component alone, another model", one.responseName === "Lactate" && one.component === 0 && !same(list((await one.predict(test)).values), ofColumn(p.values, 1)));
      const apartOf = await fitted.predict(new pw.Dataset({ ...test, X: test.X.map((v, k) => (k === 40 ? NaN : v)) }), { onError: "row" });
      check('onError: "row" leaves out the row that cannot be predicted', same(apartOf.failed.map(({ id }) => id), ["T2"]) && list(apartOf.values).every((v, k) => (Math.floor(k / 3) === 1 ? v === "NaN" : v === p.values[k])));
    }
  }
  check(`NumPy and SciPy: relative differences ${Object.entries(largest).map(([name, v]) => `${name} ${v.toExponential(1)}`).join(", ")} (limit ${LIMIT})`, Object.values(largest).every((v) => v <= LIMIT));

  const template = P(pw.cls({ algorithm: "ls" }));
  const cv = await pw.crossValidate(template, cal, { folds: 5 });
  const off = [apart(cv.predictions.values, wanted.heldOut), apart(cv.rmsePerResponse, wanted.rmsePerResponse), apart(cv.rmsecPerResponse.map(([v]) => v), wanted.rmsecPerResponse)];
  check(`crossValidate(): held-out predictions, RMSECV and RMSEC of each against NumPy (${off.map((v) => v.toExponential(1)).join(", ")}), and their means`, off.every((v) => v <= LIMIT) && Math.abs(cv.rmse / mean(cv.rmsePerResponse) - 1) < 1e-14 && same([cv.rmsecv[0], cv.rmsecv.length, cv.rmsec[0]], [cv.rmse, 1, mean(cv.rmsecPerResponse.map(([v]) => v))]), JSON.stringify([off, cv.rmse, cv.rmsecv, cv.rmsec]));
  const one = await pw.crossValidate(template, cal.response(0), { folds: 5 });
  const missing = Object.keys(one).filter((key) => !(key in cv));
  check("... with every field of one response, and neither components nor a best number of them", !missing.length && cv.components === null && cv.bestComponents === null && !("bestComponentsPerResponse" in cv) && cv.warnings.some((text) => text.startsWith("rmse is the mean over responses in different units, so the one with the largest numbers decides it.")), missing.join(", ") || JSON.stringify(cv.warnings));
  const scored = await pw.crossValidate(template, cal, { folds: 5, scoring: "r2", weights: cal.ids.map((_, i) => 1 + (i % 3)) });
  const evaluated = await pw.evaluate(cal, cv.predictions, { weights: cal.ids.map((_, i) => 1 + (i % 3)) });
  check("... scored as evaluate() scores the predictions, weighted too", Math.abs(scored.score - evaluated.r2) < 1e-13 && Math.abs(scored.rmse / evaluated.rmse - 1) < 1e-13 && Math.abs(scored.scores[0] - scored.score) < 1e-13 && scored.bestComponents === null);

  // Fractions that sum to one, which one response alone cannot be
  const mixed = Array.from({ length: 26 }, (_, i) => [1 + (i % 3), 1 + ((i * 5) % 7), 2 + ((i * 3) % 5)].map((v, _, all) => v / all.reduce((a, b) => a + b)));
  const blends = new pw.Dataset({ ...cal, Y: Float64Array.from(mixed.flat()), responseUnits: "", X: Float64Array.from(mixed.flatMap((c, i) => Array.from({ length: channels }, (_, j) => c.reduce((sum, v, k) => sum + v * Math.exp(-(((j - 8 - 9 * k) / 5) ** 2)), 0) + 0.002 * Math.sin(i + 7 * j)))) });
  const iot = await P(pw.cls({ algorithm: "iot" })).fit(blends);
  const fractions = (await iot.predict(blends)).values;
  check('algorithm "iot": fractions that are not negative and sum to one, near those of the blends', mixed.every((_, i) => Math.abs(fractions.slice(3 * i, 3 * i + 3).reduce((a, b) => a + b) - 1) < 1e-12) && fractions.every((v) => v >= 0) && fractions.every((v, k) => Math.abs(v - blends.Y[k]) < 0.01));
  await refused("... which one response is not", () => P(pw.cls({ algorithm: "iot" })).fit(blends.response(0)), "INVALID_CALIBRATION", "summing to one", "patworks:regression:MixtureFractions");
  const scaled = await P(pw.cls({ algorithm: "iot", estimateScale: true })).fit(blends);
  const dark = await scaled.predict(new pw.Dataset({ ...blends, X: blends.X.map((v, k) => (k < channels ? -1 : v)) }));
  check("... and a spectrum without a positive fit has none, which is said", list(dark.values.slice(0, 3)).every((v) => v === "NaN") && dark.values.slice(3).every(Number.isFinite) && dark.warnings?.length === 1 && dark.warnings[0].startsWith("1 spectra have no positive fit"), JSON.stringify(dark.warnings));

  // What goes through it
  const search = await pw.gridSearch(({ r }) => P(pw.pacls({ numResidualComponents: r })), { r: [0, 1, 2, 3] }, cal, { folds: 5, scoring: "r2" });
  const alone = [];
  for (const r of [0, 1, 2, 3]) alone.push((await pw.crossValidate(P(pw.pacls({ numResidualComponents: r })), cal, { folds: 5, scoring: "r2" })).score);
  check("gridSearch() ranks by those cross-validations, and refits the best", same(search.results.map((r) => r.score), alone) && search.bestIndex === alone.indexOf(Math.max(...alone)) && same(search.bestEstimator.responseNames, NAMES));
  const splits = [0, 1, 2].map((k) => ({ trainIndices: [...Array(26).keys()].filter((i) => i % 4 !== k), testIndices: [...Array(26).keys()].filter((i) => i % 4 === k) }));
  const bySplits = await pw.crossValidate(template, cal, { splits });
  const own = await (await template.fit(cal.take(splits[1].trainIndices))).predict(cal.take(splits[1].testIndices));
  check("... and splits that are no partition refit it on each", same(list(bySplits.splitPredictions[1].values), list(own.values)) && bySplits.predictions === null && bySplits.rmsePerResponse.length === 3);
  const chance = await pw.permutationTest(template, cal, { numPermutations: 19, cv: { folds: 5, scoring: "r2" } });
  check("permutationTest() moves whole rows of references", Math.abs(chance.observedStatistic - (await pw.crossValidate(template, cal, { folds: 5, scoring: "r2" })).score) < 1e-14 && chance.pValue === 1 / 20, `${chance.observedStatistic}, ${chance.pValue}`);
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(({ r }) => P(pw.pacls({ numResidualComponents: r })), { r: [0, 2] }, train, { ...inner, scoring: "r2" }), cal, { folds: 4 });
  check("nestedValidate() scores what its searches choose", Math.abs(nested.score - (await pw.evaluate(cal, nested.predictions)).r2) < 1e-13 && nested.predictions.cols === 3);
  const text = JSON.stringify(pw.recipe({ study: cal, window: [1000, 1330], template: P(pw.snv(), pw.cls({ algorithm: "nnls" })) }));
  const opened = pw.openRecipe(text);
  check("recipe() and openRecipe()", same(JSON.parse(text).input.responses.map((r) => r.name), NAMES) && same(opened.template.describe(), P(pw.snv(), pw.cls({ algorithm: "nnls" })).describe()));

  // What it refuses
  await refused("a missing reference is refused by its row", () => template.fit(lacking), "NON_FINITE", "C3");
  await refused("... in a cross-validation too", () => pw.crossValidate(template, lacking), "NON_FINITE", "cls() needs a finite reference value of every response, and these rows lack one: C3. Leave them out with data.whereReferences().");
  await refused("responses that say the same are no three components", () => template.fit(new pw.Dataset({ ...cal, Y: cal.Y.map((_, k) => cal.Y[k - (k % 3)]) })), "INVALID_CALIBRATION", "identify all component spectra", "patworks:regression:RankDeficientConcentrations");
  await refused("a component is chosen of a fixed library alone", () => pw.cls({ component: 1 }), "INVALID_OPTION", "must be 0 without pureSpectra");
}

console.log(failures ? `\n${failures} failed` : "\nAll checks of combined and corrected models of several responses passed");
process.exit(failures ? 1 : 0);
