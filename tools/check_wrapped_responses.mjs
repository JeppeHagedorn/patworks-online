// Models of several responses that combine or correct other models, or take the
// responses as concentrations, through the public API: cls() and pacls() in a
// pipeline, predictionEnsemble(), splitConformal(), biasCorrected(),
// multiBlockRegressor(), and the refits of bootstrapPLS().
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

// ------------------------------------------------------------ PATworks' tests

/** Rows of numbers as a dataset, the responses "y1", "y2". */
const matrixData = (X, Y, prefix = "s") => new pw.Dataset({ name: "test", axis: Float64Array.from(X[0], (_, j) => j + 1), axisName: "Variable", axisUnit: "", X: Float64Array.from(X.flat()), Y: Float64Array.from(Y.flat()), responseNames: Y[0].map((_, j) => (Y[0].length > 1 ? `y${j + 1}` : "y")), ids: X.map((_, i) => `${prefix}${i + 1}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), source: {} });
const close = (a, b, tolerance) => a.length === b.length && Array.from(a).every((v, i) => Math.abs(v - b[i]) <= tolerance);
const pls = (components) => P(pw.pls({ components }));

// ------------------------------------------------------------ predictionEnsemble

console.log("\npredictionEnsemble()\n");
{
  // EnsembleExpansionTest.m, its data() and members()
  const waves = (ts) => ts.map((t) => [10, 5, 3, 1, 0.5, 0.2].map((size, j) => Math.cos((Math.PI * (t - 0.5) * (j + 1)) / 36) * size));
  const X = waves(Array.from({ length: 36 }, (_, i) => i + 1));
  const y = X.map((row) => row[0] / 10 + (5 * row[2]) / 3);
  const XTest = waves(Array.from({ length: 11 }, (_, i) => 1.2 + 3.1 * i));
  const [own, query] = [matrixData(X, y.map((v) => [v, 10 * v])), matrixData(XTest, XTest.map(() => [0, 0]), "t")];
  const fitted = await pw.predictionEnsemble([pls(1), pls(3)]).fit(own);
  const [each, p] = [await fitted.predictMembers(query), await fitted.predict(query)];
  check("multiresponseModelsRetainTheirTargets: a row of values for each member and for all", each.length === 2 && each.every((v) => v.length === 22) && same([p.rows, p.cols, p.responseNames], [11, 2, ["y1", "y2"]]) && close(p.values, each[0].map((v, k) => (v + each[1][k]) / 2), 1e-12));

  // NumPy
  const wanted = reference.ensemble;
  const members = [P(pw.snv(), pw.pls({ components: 3 })), pls(2), P(pw.cls({ algorithm: "ls" }))];
  const weighted = await pw.predictionEnsemble(members, { cvWeighting: true }).fit(cal);
  const middle = await pw.predictionEnsemble(members, { method: "median" }).fit(cal);
  const off = { errors: apart(weighted.cvErrors, wanted.cvErrors, 1), weights: apart(weighted.memberWeights, wanted.weights, 1), mean: apart((await weighted.predict(test)).values, wanted.mean), median: apart((await middle.predict(test)).values, wanted.median) };
  check(`cvWeighting by the errors of all responses together, the weighted mean and the median: NumPy, ${Object.entries(off).map(([name, v]) => `${name} ${v.toExponential(1)}`).join(", ")} (limit ${LIMIT})`, same(weighted.weightFoldIds, wanted.foldIds) && Object.values(off).every((v) => v <= LIMIT), JSON.stringify(weighted.weightFoldIds));
  check("it has the names and units of all", same([weighted.responseNames, weighted.responseUnits, "responseName" in weighted], [NAMES, UNITS, false]));

  // The other ways to the same numbers
  const cv = await Promise.all(members.map((m) => pw.crossValidate(m, cal, { foldIds: wanted.foldIds, scoring: "mse" })));
  check("cvWeightsUseIndependentOutOfFoldErrors: the errors are those of crossValidate() on these folds, all values together", close(weighted.cvErrors, cv.map(({ predictions }) => mean(list(predictions.values).map((v, k) => (v - cal.Y[k]) ** 2))), 1e-6));
  const scores = await pw.evaluate(test, await weighted.predict(test));
  const heavy = test.ids.map((_, i) => i % 3);
  check("score() is the mean R² of the responses, found by name, weighted too", Math.abs((await weighted.score(test)) - scores.r2) < 1e-14 && (await weighted.score(turned(test))) === (await weighted.score(test)) && Math.abs((await weighted.score(test, { weights: heavy })) - (await pw.evaluate(test, await weighted.predict(test), { weights: heavy })).r2) < 1e-14);
  const one = await pw.predictionEnsemble([pls(2), pls(2)], { cvWeighting: true }).fit(cal);
  check("equal members are the one", same(list((await one.predict(test)).values), list((await (await pls(2).fit(cal)).predict(test)).values)) && same(list(one.memberWeights), [0.5, 0.5]));

  // Refitted in the folds of others
  const template = pw.predictionEnsemble([pls(1), pls(3)], { cvWeighting: true });
  const outer = await pw.crossValidate(template, cal, { folds: 4 });
  const [train, held] = [0, 1].map((k) => cal.ids.flatMap((_, i) => ((outer.foldIds[i] === 2) === Boolean(k) ? [i] : [])));
  const byHand = await (await template.fit(cal.take(train))).predict(cal.take(held));
  check("entireEnsembleFitsInsideOuterValidation: every fold learns its weights anew", same(held.flatMap((i) => list(outer.predictions.values.slice(3 * i, 3 * i + 3))), list(byHand.values)) && Number.isFinite(outer.rmse) && same([outer.components, outer.rmsecv, outer.rmsec, outer.bestComponents, outer.rmsePerResponse.length, "outOfFold" in outer], [null, null, null, null, 3, false]));
  const single = await pw.crossValidate(template, cal.response(0), { folds: 4 });
  check("... with the fields of one response", Object.keys(single).every((key) => key in outer), Object.keys(single).filter((key) => !(key in outer)).join(", "));
  const search = await pw.gridSearch(({ k }) => (k ? pw.predictionEnsemble([pls(1), pls(k)]) : pls(2)), { k: [0, 2, 3, 3] }, cal, { folds: 4, scoring: "r2" });
  check("gridSearch() compares it with a pls()", search.results.every((r) => r.status === "passed") && search.results[2].score === search.results[3].score && Math.abs(search.results[0].score - (await pw.crossValidate(pls(2), cal, { folds: 4, scoring: "r2" })).score) < 1e-14, JSON.stringify(search.results.map((r) => r.errorMessage)));
  const chance = await pw.permutationTest(pw.predictionEnsemble([pls(1), pls(3)]), cal, { numPermutations: 19, cv: { folds: 4, scoring: "r2" } });
  check("permutationTest() too", chance.pValue === 0.05, String(chance.pValue));

  // What it refuses
  const pure = Array.from({ length: 2 }, (_, k) => Array.from({ length: channels }, (_, j) => Math.exp(-(((j - 10 - 12 * k) / 5) ** 2))));
  const library = pw.predictionEnsemble([pls(2), P(pw.cls({ pureSpectra: pure }))]);
  for (const [what, run] of Object.entries({ "fit()": () => library.fit(cal), "crossValidate()": () => pw.crossValidate(library, cal) })) await refused(`a member that predicts one component is refused: ${what}`, run, "SEVERAL_RESPONSES", 'cls() with pureSpectra predicts one component, and this dataset has 3 ("Glucose", "Lactate", "Cells")');
  await refused("... a member that takes one response, by its name", () => pw.predictionEnsemble([pls(2), P(pw.huberPls())]).fit(cal), "SEVERAL_RESPONSES", "huberPls() takes one response");
  await refused("... a missing reference", () => template.fit(lacking), "NON_FINITE", "C3");
  await refused("... which missingY of a member does not leave out, as in PATworks", () => pw.crossValidate(pw.predictionEnsemble([P(pw.pls({ components: 1, missingY: "omit" })), pls(2)]), lacking), "NON_FINITE", "predictionEnsemble() needs a finite reference value of every response, and these rows lack one: C3.");
  await refused("... a score without one of its responses", () => weighted.score(test.response(0)), "UNKNOWN_RESPONSE", "score() needs the references of all that the model predicts");
  weighted.dispose();
  await refused("... and what was disposed", () => weighted.score(test), "STALE_HANDLE", "disposed");
}

// ------------------------------------------------------------ splitConformal

console.log("\nsplitConformal()\n");
{
  // ConformalExpansionTest.m, its data()
  const curve = (ts) => ts.map((t) => [t, t * t]);
  const ts = Array.from({ length: 20 }, (_, i) => -1 + (2 * i) / 19);
  const tc = [-0.9, -0.4, 0.1, 0.5, 0.95];
  const more = [0.1, 0.2, 0.4, 0.8, 1.6];
  const base = await pls(1).fit(matrixData(curve(ts), ts.map((t) => [2 * t])));
  const yc = Array.from((await base.predict(matrixData(curve(tc), tc.map(() => [0]), "c"))).values, (v, i) => v + more[i]);
  const train = matrixData(curve(ts), ts.map((t) => [2 * t, 20 * t]));
  const query = matrixData(curve([-0.7, 0.3, 0.8]), [[0, 0], [0, 0], [0, 0]], "q");
  const widths = (p) => list(p.upper.map((v, k) => v - p.lower[k]));
  const marginal = await pw.splitConformal(pls(1), { coverage: 0.8 }).fitCalibration(train, matrixData(curve(tc), yc.map((v) => [v, 10 * v]), "c"));
  const p = await marginal.predict(query);
  check("multiresponseMarginalIntervalsKeepResponseUnits: widths 3.2 and 32", close(widths(p), [3.2, 32, 3.2, 32, 3.2, 32], 2e-10) && same([p.rows, p.cols, p.responseNames], [3, 2, ["y1", "y2"]]) && close(p.width, [1.6, 16], 1e-10), JSON.stringify(widths(p)));
  const joint = await pw.splitConformal(pls(1), { coverage: 0.5, method: "joint" }).fitCalibration(train, matrixData(curve(tc), yc.map((v, i) => [v, 20 * tc[i] + 10 * more[4 - i]]), "c"));
  const j = await joint.predict(query);
  check('jointScoresCalibrateAllResponsesTogether: widths 1.6 and 16, one score for a row', close(widths(j), [1.6, 16, 1.6, 16, 1.6, 16], 2e-10) && j.method === "joint" && joint.calibrationScores.length === 5 && typeof j.quantile === "number", JSON.stringify(widths(j)));

  // NumPy
  const wanted = reference.conformal;
  const [proper, others] = [cal.take([...Array(14).keys()]), cal.take(Array.from({ length: 12 }, (_, i) => 14 + i))];
  const fitted = await pw.splitConformal(pls(3), { coverage: 0.8 }).fitCalibration(proper, turned(others));
  const together = await pw.splitConformal(pls(3), { coverage: 0.8, method: "joint" }).fitCalibration(proper, others);
  const [q, t] = [await fitted.predict(test), await together.predict(test)];
  const off = { predictions: apart(q.values, wanted.predictions), scores: apart(fitted.calibrationScores, wanted.scores), widths: apart(q.width, wanted.marginal), "joint widths": apart(t.width, wanted.joint), "joint score": Math.abs(t.quantile / wanted.jointQuantile - 1) };
  check(`NumPy, with the calibration rows' responses in another order: ${Object.entries(off).map(([name, v]) => `${name} ${v.toExponential(1)}`).join(", ")} (limit ${LIMIT})`, Object.values(off).every((v) => v <= LIMIT) && q.quantileRank === 11 && same(list(q.quantile), list(q.width)));
  check("the limits are a width on either side of each response's value", q.values.every((v, k) => q.lower[k] === v - q.width[k % 3] && q.upper[k] === v + q.width[k % 3]) && same([fitted.responseNames, fitted.responseUnits, fitted.calibrationCount, fitted.responseScale.length], [NAMES, UNITS, 12, 3]));

  const lactate = q.response("Lactate");
  const oneConformal = await pw.splitConformal(P(pw.cls({ algorithm: "ls" }))).fit(cal.response("Lactate"));
  const oneAlone = await oneConformal.predict(test);
  check(".response() gives one with the fields of a model of one", same(Object.keys(lactate).sort(), Object.keys(oneAlone).sort()) && lactate.responseName === "Lactate" && lactate.width === q.width[1] && same(list(lactate.lower), ofColumn(q.lower, 1)), Object.keys(lactate).join(", "));
  const copied = await pw.evaluate(test, q);
  check("evaluate() scores the predictions, and score() is its R²", Math.abs((await fitted.score(test)) - copied.r2) < 1e-14 && (await fitted.score(turned(test))) === (await fitted.score(test)));

  // The split of fit(), whole batches, and too few rows
  const batches = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `b${Math.floor(i / 2)}`), groupName: "Batch" });
  const [whole, ofOne] = [await pw.splitConformal(pls(2), { groups: true, coverage: 0.5 }).fit(batches), await pw.splitConformal(pls(2), { groups: true, coverage: 0.5 }).fit(batches.response(0))];
  const model = await pls(2).fit(batches.take(whole.trainingIndices));
  const errors = Array.from((await model.predict(batches.take(whole.calibrationIndices))).values, (v, k) => Math.abs(batches.Y[3 * whole.calibrationIndices[Math.floor(k / 3)] + (k % 3)] - v));
  const largest = [...new Set(whole.calibrationIndices.map((i) => batches.groups[i]))].map((g) => [0, 1, 2].map((k) => Math.max(...whole.calibrationIndices.flatMap((i, place) => (batches.groups[i] === g ? [errors[3 * place + k]] : [])))));
  check("groupCalibrationUsesIndependentGroupMaxima: of each response, on the split of one", same([whole.trainingIndices, whole.calibrationIndices], [ofOne.trainingIndices, ofOne.calibrationIndices]) && whole.calibrationUnit === "groups" && [0, 1, 2].every((k) => same(ofColumn(whole.calibrationScores, k), largest.map((row) => row[k]).sort((a, b) => a - b))));
  const wide = await fitted.predict(test, { coverage: 0.95 });
  check("unattainableFiniteQuantileReturnsUnboundedIntervals, for all", wide.unbounded && list(wide.width).every((v) => v === Infinity) && wide.lower.every((v) => v === -Infinity) && wide.response(1).width === Infinity);
  const around = await (await pw.splitConformal(pw.predictionEnsemble([pls(2), pls(3)]), { coverage: 0.8 }).fitCalibration(proper, others)).predict(test);
  const inside = await (await pw.predictionEnsemble([pls(2), pls(3)]).fit(proper)).predict(test);
  check("around an ensemble it predicts as the ensemble", same(list(around.values), list(inside.values)) && around.width.length === 3);

  // What it refuses
  const template = pw.splitConformal(pls(2));
  await refused("calibration rows without one of the responses", () => template.fitCalibration(proper, others.response(["Glucose", "Cells"])), "UNKNOWN_RESPONSE", "Lactate");
  await refused("... with several beside a model of one", () => template.fitCalibration(proper.response(0), others), "SEVERAL_RESPONSES", 'training only "Glucose": choose it with calibration.response("Glucose")');
  await refused("... a missing reference", () => template.fit(lacking), "NON_FINITE", "C3");
  await refused("... a model with a fixed library, which predicts one component", () => pw.splitConformal(P(pw.cls({ pureSpectra: [Array.from({ length: channels }, (_, k) => 1 + k)] }))).fit(cal), "SEVERAL_RESPONSES", 'cls() with given spectra predicts one value of a spectrum, and this dataset has 3 ("Glucose", "Lactate", "Cells")');
}

// ------------------------------------------------------------ biasCorrected

console.log("\nbiasCorrected() and correctBias()\n");
{
  const wanted = reference.bias;
  const model = await pls(4).fit(cal);
  const shifted = new pw.Dataset({ ...test.take([0, 1, 2, 3, 4]), Y: Float64Array.from(wanted.reference) });
  const rest = test.take([5, 6, 7, 8]);
  const off = {};
  for (const [name, useSlope] of [["slope", true], ["bias", false]]) {
    const { model: corrected, statistics } = await pw.correctBias(model, turned(shifted), { useSlope });
    const own = wanted[name];
    off[name] = Math.max(apart(corrected.intercept, own.intercept), apart(corrected.slope, own.slope), apart((await corrected.predict(rest)).values, own.corrected), apart(statistics.calibrationRMSEBefore, own.before), apart(statistics.calibrationRMSEAfter, own.after));
    if (useSlope) check("the statistics hold a number for each response, and a row of weights and residuals for each sample", same([statistics.usedSlope, statistics.converged, statistics.weights.length, statistics.residuals.length, corrected.responseNames, corrected.responseUnits, statistics.intercept === corrected.intercept], [[true, true, true], [true, true, true], 15, 15, NAMES, UNITS, true]) && !("responseName" in corrected));
  }
  check(`NumPy, with the references in another order: slope and bias ${off.slope.toExponential(1)}, bias alone ${off.bias.toExponential(1)} (limit ${LIMIT})`, Object.values(off).every((v) => v <= LIMIT));

  // Each response is corrected as by itself, to the last bit
  const predictions = await model.predict(shifted);
  for (const method of ["least-squares", "robust"]) {
    const given = method === "robust" ? new pw.Dataset({ ...shifted, Y: shifted.Y.map((v, k) => (k === 7 ? 3 * v : v)) }) : shifted;
    const all = await pw.biasCorrected(model, { method }).fit(given);
    const after = await all.predict(rest);
    const wrong = [];
    for (const [j, name] of NAMES.entries()) {
      const alone = await pw.biasCorrected(await pls(4).fit(cal.response(name)), { method }).fit(given.response(name), { input: "predictions", predictions: predictions.response(name) });
      const raw = ofColumn((await model.predict(rest)).values, j);
      const { intercept, slope, statistics } = alone;
      if (!same([intercept, slope, statistics.iterations, statistics.calibrationRMSEAfter], [all.intercept[j], all.slope[j], all.statistics.iterations[j], all.statistics.calibrationRMSEAfter[j]]) || !same(list(statistics.weights), ofColumn(all.statistics.weights, j)) || !same(ofColumn(after.values, j), raw.map((v) => (v - intercept) / slope))) wrong.push(name);
    }
    check(`${method}: of each response what a correction of it alone gives, to the last bit`, !wrong.length, wrong.join(", "));
  }
  const flat = await pw.biasCorrected(model).fit(new pw.Dataset({ ...shifted, Y: shifted.Y.map((v, k) => (k % 3 === 1 ? 0.03 : v)) }));
  check("a response whose references are all equal gets a bias alone, the others a slope", same(flat.statistics.usedSlope, [true, false, true]) && flat.slope[1] === 1 && flat.slope[0] !== 1);

  const given = await pw.biasCorrected(model).fit(turned(shifted), { input: "predictions", predictions: { ...predictions.response(ORDER[0]), values: Float64Array.from(shifted.ids.flatMap((_, i) => ORDER.map((j) => predictions.values[3 * i + j]))), rows: 5, cols: 3, responseName: undefined, responseNames: ORDER.map((j) => NAMES[j]) } });
  const usual = await pw.biasCorrected(model).fit(shifted);
  check('input: "predictions" takes the predictions of the model, their responses by name, or rows of numbers', same(list(given.intercept), list(usual.intercept)) && same(list((await pw.biasCorrected(model).fit(shifted, { input: "predictions", predictions: shifted.ids.map((_, i) => predictions.values.slice(3 * i, 3 * i + 3)) })).slope), list(usual.slope)));
  const twice = await pw.biasCorrected(usual).fit(shifted);
  check("a correction can be corrected, which changes nothing on the same rows", close(twice.slope, [1, 1, 1], 1e-10));
  const weights = [1, 0, 2, 3];
  check("score() is the mean R² of evaluate(), weighted too", Math.abs((await usual.score(rest)) - (await pw.evaluate(rest, await usual.predict(rest))).r2) < 1e-14 && Math.abs((await usual.score(turned(rest), { weights })) - (await pw.evaluate(rest, await usual.predict(rest), { weights })).r2) < 1e-14);
  const few = await pw.biasCorrected(await pw.predictionEnsemble([pls(2), pls(3)]).fit(cal)).fit(shifted.take([0, 1]));
  check("few samples are said, around an ensemble too", few.warnings.some((text) => text.startsWith("The slope rests on 2 samples")) && (await few.predict(rest)).cols === 3);

  await refused("references of one response", () => pw.correctBias(model, shifted.response(0)), "UNKNOWN_RESPONSE", "fit() needs the references of all that the model predicts");
  await refused("... a missing one", () => pw.correctBias(model, new pw.Dataset({ ...shifted, Y: shifted.Y.map((v, k) => (k === 4 ? NaN : v)) })), "NON_FINITE", "T2");
  await refused("... predictions of one response", () => pw.correctBias(model, shifted, { input: "predictions", predictions: predictions.response(0) }), "SHAPE_MISMATCH", "needs a row of 3 values", "patworks:regression:BiasResponses");
  await refused("... predictions of other rows", () => pw.correctBias(model, shifted, { input: "predictions", predictions: { ...predictions, ids: [...predictions.ids].reverse(), values: predictions.values, rows: 5, cols: 3 } }), "SHAPE_MISMATCH", "same ids");
}

// ------------------------------------------------------------ multiBlockRegressor

console.log("\nmultiBlockRegressor()\n");
{
  const wanted = reference.blocks;
  const cut = (d) => ({ left: d.window(1000, 1190), right: d.window(1200, 1330) });
  const template = pw.multiBlockRegressor({ estimator: pls(4), preprocessing: { left: [pw.standardScale()] }, blockScaling: "unit-variance" });
  const fitted = await template.fit(cut(cal));
  const p = await fitted.predict(cut(test));
  const off = { "block scales": apart(fitted.blockScale, wanted.scale, 1), predictions: apart(p.values, wanted.predictions) };
  check(`NumPy, two blocks scaled apart: ${Object.entries(off).map(([name, v]) => `${name} ${v.toExponential(1)}`).join(", ")} (limit ${LIMIT})`, Object.values(off).every((v) => v <= LIMIT));
  check("the model and its predictions have the names and units of all", same([fitted.responseNames, fitted.responseUnits, p.responseNames, p.responseUnits, p.rows, p.cols, p.ids], [NAMES, UNITS, NAMES, UNITS, 9, 3, test.ids]) && same(list(p.response("Cells").values), ofColumn(p.values, 2)));

  const order = [...Array(26).keys()].reverse();
  const table = order.map((i) => cal.Y.slice(3 * i, 3 * i + 3));
  const byId = await template.fit(cut(cal), { y: table, sampleIds: order.map((i) => cal.ids[i]), responseNames: NAMES, responseUnits: UNITS });
  const bare = await template.fit(cut(cal), { y: order.reverse().map((i) => Array.from(cal.Y.slice(3 * i, 3 * i + 3))) });
  const fromData = await template.fit(cut(cal.response(1)), { y: cal.take([...order].reverse()) });
  check("responseRowOrderIsTakenFromExplicitSampleIds: rows of numbers, by the ids of their rows, and a dataset by its own", same(list(bare.model.coef), list(fitted.model.coef)) && [byId, fromData].every((m) => close(m.model.coef, fitted.model.coef, 1e-12 * Math.max(...fitted.model.coef.map(Math.abs)))) && same(byId.trainingSampleIds, [...cal.ids].reverse()) && same(byId.responseNames, NAMES) && same([bare.responseNames, bare.responseUnits], [["y1", "y2", "y3"], ["", "", ""]]));

  const d = await fitted.diagnostics(cut(test));
  const scores = await pw.evaluate(test, p);
  check("diagnostics(): residuals row by row and the numbers of evaluate() for each", same(list(d.residuals), list(test.Y.map((v, k) => v - p.values[k]))) && same(d.metrics.map((m) => [m.response, m.rmse, m.r2, m.bias]), scores.perResponse.map((m) => [m.response, m.rmse, m.r2, m.bias])) && same([d.rows, d.cols, d.responseNames], [9, 3, NAMES]));
  check("... with the references by name, or rows of numbers in the order of the model", (await fitted.score(cut(test), { y: turned(test) })) === (await fitted.score(cut(test))) && Math.abs((await fitted.score(cut(test))) - scores.r2) < 1e-14 && (await fitted.score(cut(test), { y: test.ids.map((_, i) => test.Y.slice(3 * i, 3 * i + 3)) })) === (await fitted.score(cut(test))));
  const blind = await fitted.diagnostics(cut(new pw.Dataset({ ...test, Y: test.Y.map(() => NaN) })));
  check("... and without references the predictions alone", blind.residuals === null && blind.metrics === null && same(list(blind.values), list(p.values)));
  const mixed = await pw.multiBlockRegressor({ estimator: pw.cls({ algorithm: "ls" }), preprocessing: { left: [], right: [] } }).fit(cut(cal));
  check("a cls() of the joined blocks is that of the whole spectra", apart((await mixed.predict(cut(test))).values, reference.mixtures.ls) <= LIMIT);

  await refused("a sample that lacks one reference has no residuals", () => fitted.diagnostics(cut(new pw.Dataset({ ...test, Y: test.Y.map((v, k) => (k === 4 ? NaN : v)) }))), "NON_FINITE", "T2");
  await refused("... and no part in a fit", () => template.fit(cut(lacking)), "NON_FINITE", "C3");
  await refused("references of one response", () => fitted.score(cut(test), { y: test.response(0).y }), "SHAPE_MISMATCH", "Expected 3 response columns", "patworks:regression:ResponseSize");
  await refused("... of others", () => fitted.score(cut(test.response(["Glucose", "Cells"]))), "UNKNOWN_RESPONSE", "Lactate");
  const single = await template.fit(cut(cal.response(0)));
  await refused("... of several for a model of one", () => single.score(cut(test)), "SEVERAL_RESPONSES", "choose");
  await refused("rows of unequal length", () => template.fit(cut(cal), { y: cal.ids.map((_, i) => (i ? [1, 2] : [1])) }), "SHAPE_MISMATCH", "same, non-zero number");
  await refused("names that are not as many as the columns", () => template.fit(cut(cal), { y: table, responseNames: ["a"] }), "INVALID_OPTION", "a name for each of the 3 columns");
  await refused("a step of a block that learns from one response", () => pw.multiBlockRegressor({ preprocessing: { left: [pw.oplec()] } }).fit(cut(cal)), "SEVERAL_RESPONSES", 'Block "left": oplec() takes one response');
  {
    // ... and one that learns from several together: a single block is the pipeline of it
    const [alone, chain] = [await pw.multiBlockRegressor({ estimator: pw.pls({ components: 2 }), preprocessing: { all: [pw.osc()] } }).fit({ all: cal }), await P(pw.osc(), pw.pls({ components: 2 })).fit(cal)];
    check("osc() in a block learns from all responses, as in a pipeline", apart((await alone.predict({ all: test })).values, (await chain.predict(test)).values) <= 1e-12);
  }
  await refused("a model with a fixed library", () => pw.multiBlockRegressor({ estimator: pw.cls({ pureSpectra: [Array.from({ length: channels }, (_, k) => 1 + k)] }) }).fit(cut(cal)), "SEVERAL_RESPONSES", "cls() with pureSpectra predicts one component");
}

// ------------------------------------------------------------ bootstrapPLS

console.log("\nbootstrapPLS() of several responses\n");
{
  const quick = { numBootstraps: 50, method: "percentile", keepBootstraps: true, seed: 5 };
  const LIMITS = ["original", "lower", "upper", "simultaneousLower", "simultaneousUpper", "standardDeviation"];
  /** Every third row of a matrix. */
  const third = ({ values, cols }) => Array.from(values).filter((_, k) => Math.floor(k / cols) % 3 === 0);
  const results = {};
  /** The rows of a draw, which come more than once, under names of their own. */
  const drawn = (d, rows) => {
    const part = Object.fromEntries(["X", "Y"].map((key) => [key, Float64Array.from({ length: (rows.length * d[key].length) / d.rows }, (_, k, w = d[key].length / d.rows) => d[key][rows[Math.floor(k / w)] * w + (k % w)])]));
    return new pw.Dataset({ ...d, ...part, ids: rows.map((_, i) => `D${i}`), roles: undefined, samples: undefined, groups: d.groups && rows.map((i) => d.groups[i]) });
  };
  for (const [name, wanted] of Object.entries(reference.bootstrap)) {
    const { components, scale, groups, options } = wanted;
    const r = (results[name] = await pw.bootstrapPLS(P(pw.pls({ components, scale })), cal, { ...options, ...(groups ? { groups } : { queryX: test }) }));
    let largest = 0;
    for (const [key, field, q] of [["reg", "regressionCoefficients", 3], ["vip", "vip", 3], ["loadings", "loadings", components], ["weights", "weights", components]]) {
      // The sign of a component is free: that of the engine, for the limits too.
      const [got, by] = [r[field], wanted[key]];
      const signs = Array.from({ length: q }, (_, j) => (q === 3 && key !== "loadings" && key !== "weights" ? 1 : Math.sign(ofColumn(third(got.original), j, q).reduce((sum, v, i) => sum + v * ofColumn(by.original, j, q)[i], 0))));
      const mirrored = { lower: "upper", upper: "lower", simultaneousLower: "simultaneousUpper", simultaneousUpper: "simultaneousLower" };
      for (const limit of LIMITS) {
        const values = by[limit].map((v, k) => (signs[k % q] > 0 || limit === "standardDeviation" ? v : -by[mirrored[limit] ?? limit][k]));
        largest = Math.max(largest, apart(third(got[limit]), values, q));
      }
      largest = Math.max(largest, apart(got.simultaneousCriticalValue, by.simultaneousCriticalValue, q));
    }
    if (wanted.oob) {
      const { oobPrediction: out, queryPrediction: query } = r;
      if (!same(Array.from(out.counts), wanted.oob.counts)) largest = Infinity;
      for (const [got, by] of [[out.mean, wanted.oob.mean], [out.median, wanted.oob.median], [out.rmsePerResponse, wanted.oob.rmsePerResponse], ...["nominal", "lower", "upper"].map((key) => [query[key], wanted.query[key]])]) largest = Math.max(largest, apart(got, by));
      largest = Math.max(largest, Math.abs(out.rmse / mean(wanted.oob.rmsePerResponse) - 1));
    }
    check(`${name}: NumPy with the same draws, largest relative difference ${largest.toExponential(1)} (limit ${LIMIT})`, largest <= LIMIT && same(Array.from(r.resampleIndices[0]), wanted.firstResample) && r.numValid === options.numBootstraps);
  }

  const { percentile: r } = results;
  const named = ({ responseNames, responseUnits }) => [responseNames, responseUnits];
  check("a column for each response in the coefficients and VIP, a value for each in the predictions, with their names", same([r.regressionCoefficients, r.vip, r.loadings].map(({ original: { rows, cols } }) => [rows, cols]), [[channels, 3], [channels, 3], [channels, 3]]) && same([r, r.oobPrediction, r.queryPrediction].map(named), [[NAMES, UNITS], [NAMES, UNITS], [NAMES, UNITS]]) && r.oobPrediction.cols === 3 && r.oobPrediction.mean.length === 78 && r.queryPrediction.lower.length === 27 && same(r.queryPrediction.ids, test.ids));
  check("the residuals are reference minus median", same(list(r.oobPrediction.residuals), list(cal.Y.map((v, k) => v - r.oobPrediction.median[k]))));
  const squares = [0, 1, 2].map((j) => mean(ofColumn(r.vip.original.values, j).map((v) => v * v)));
  check("the VIP of each response has a mean square of 1, and they differ", squares.every((v) => Math.abs(v - 1) < 1e-12) && apart(ofColumn(r.vip.original.values, 0), ofColumn(r.vip.original.values, 1), 1) > 1e-3, squares.join());
  check("the wild bootstrap predicts no row left out", results["wild, whole groups"].oobPrediction === undefined);

  // PATworks' tests of the bootstrap that have two responses (NativeBootstrapTest)
  const { regressionCoefficients: scaled, resampleIndices } = await pw.bootstrapPLS(P(pw.standardScale(), pw.pls({ components: 2 })), cal, quick);
  const byHand = await P(pw.standardScale(), pw.pls({ components: 2 })).fit(drawn(cal, resampleIndices[0]));
  const transposed = Array.from({ length: channels * 3 }, (_, k) => byHand.coef[(k % 3) * channels + Math.floor(k / 3)]);
  check("nativePreprocessingIsRefittedForEveryBootstrapDraw: the first is the pipeline fitted on its rows, to the last bit", same(list(scaled.bootstraps.values.subarray(0, channels * 3)), transposed));
  const [plain, aligned] = await Promise.all(["none", "procrustes"].map((alignment) => pw.bootstrapPLS(2, cal, { ...quick, alignment })));
  check("plsRegressionAndVipAreInvariantToComponentAlignment", ["regressionCoefficients", "vip"].every((key) => same(list(plain[key].bootstraps.values), list(aligned[key].bootstraps.values))));
  const limits = async (rows, confidence) => (await pw.bootstrapPLS(2, cal.take([...Array(rows).keys()]), { ...quick, confidence, quantities: "reg", queryX: test })).queryPrediction;
  const [wide, narrow, edge] = [await limits(18, 0.95), await limits(18, 0.9), await limits(19, 0.95)];
  check("jackknifePlusLimitsAreInfiniteWhenTheRankDoesNotExist: 18 rows at 0.95 for every response, not at 0.9, nor 19 rows", wide.lower.every((v) => v === -Infinity) && wide.upper.every((v) => v === Infinity) && [narrow, edge].every(({ lower, upper }) => lower.every((v, k) => Number.isFinite(v) && Number.isFinite(upper[k]) && v < upper[k])));

  // Two routes to one answer
  const twice = new pw.Dataset({ ...cal.response(0), y: undefined, responseName: undefined, responseUnit: undefined, Y: Float64Array.from({ length: 52 }, (_, k) => cal.Y[3 * Math.floor(k / 2)]), responseNames: ["a", "b"], responseUnits: ["", ""] });
  const options = { ...quick, method: "bca", queryX: test, quantities: ["reg", "vip", "loadings", "weights", "scores"] };
  const [both, single] = [await pw.bootstrapPLS(3, twice, options), await pw.bootstrapPLS(3, cal.response(0), options)];
  let largest = 0;
  for (const key of ["regressionCoefficients", "vip"]) for (const limit of ["lower", "upper", "simultaneousLower"]) for (const j of [0, 1]) largest = Math.max(largest, apart(ofColumn(both[key][limit].values, j, 2), single[key][limit].values, 1));
  for (const key of ["loadings", "scores"]) largest = Math.max(largest, apart(both[key].upper.values, single[key].upper.values, 3));
  for (const key of ["lower", "upper", "nominal"]) for (const j of [0, 1]) largest = Math.max(largest, apart(ofColumn(both.queryPrediction[key], j, 2), single.queryPrediction[key], 1));
  check(`one response given twice has the intervals of the one (${largest.toExponential(1)}, limit 1e-9)`, largest <= 1e-9 && both.oobPrediction.rmsePerResponse.every((v) => Math.abs(v / single.oobPrediction.rmse - 1) < 1e-9) && !("rmsePerResponse" in single.oobPrediction) && !("responseNames" in single));
  const second = await pw.bootstrapPLS(P(pw.pls({ components: 3, algorithm: 2 })), cal, { ...reference.bootstrap.percentile.options, queryX: test });
  const between = Math.max(...["regressionCoefficients", "vip", "loadings"].map((key) => apart(second[key].upper.values, r[key].upper.values)));
  check(`pls({ algorithm: 2 }) refits with it (${between.toExponential(1)}, limit ${LIMIT})`, between > 0 && between <= LIMIT);
  const other = await pw.bootstrapPLS(3, turned(cal), { ...reference.bootstrap.percentile.options });
  check("the responses in another order: their columns in that order", Math.max(...ORDER.map((from, j) => apart(ofColumn(other.regressionCoefficients.upper.values, j), ofColumn(r.regressionCoefficients.upper.values, from), 1))) <= LIMIT && same(other.responseNames, ORDER.map((j) => NAMES[j])));

  // The other route of the engine: a step that reads the batches
  const batches = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `b${i % 4}`), groupName: "Batch" });
  const centred = P(pw.groupCenterStep({ unseenGroup: "centroid" }), pw.pls({ components: 2 }));
  const chained = await pw.bootstrapPLS(centred, batches, { ...quick, groups: true, resample: "groups" });
  const first = await centred.fit(drawn(batches, chained.resampleIndices[0]));
  const own = Array.from({ length: channels * 3 }, (_, k) => first.coef[(k % 3) * channels + Math.floor(k / 3)]);
  check("groupCenterStep() before it, whole batches: the first refit is the pipeline fitted on its rows", apart(chained.regressionCoefficients.bootstraps.values.subarray(0, channels * 3), own) <= 1e-12 && chained.oobPrediction.mean.length === 78);

  await refused("a row that lacks one reference", () => pw.bootstrapPLS(2, lacking, quick), "NON_FINITE", "C3");
  // Steps that learn from all responses together, and the other algorithms: every refit is the pipeline of its rows (which check_responses.mjs holds to NumPy)
  for (const [name, template] of Object.entries({
    "osc()": P(pw.osc(), pw.pls({ components: 2 })), "oplsFilter()": P(pw.oplsFilter(), pw.pls({ components: 1 })), "directOrthogonalization()": P(pw.directOrthogonalization(), pw.pls({ components: 2 })), "eisc()": P(pw.eisc(), pw.pls({ components: 2 })),
    'pls({ algorithm: "simpls" })': P(pw.pls({ components: 3, algorithm: "simpls" })), 'pls({ algorithm: "dspls" })': P(pw.pls({ components: 3, algorithm: "dspls" })),
  })) {
    const { regressionCoefficients: { original, bootstraps }, resampleIndices: rows, numValid } = await pw.bootstrapPLS(template, cal, quick);
    const own = async (d) => ((coef) => Array.from({ length: channels * 3 }, (_, k) => coef[(k % 3) * channels + Math.floor(k / 3)]))((await template.fit(d)).coef);
    const largest = Math.max(apart(original.values, await own(cal)), ...(await Promise.all([0, 7].map(async (k) => apart(bootstraps.values.subarray(k * channels * 3, (k + 1) * channels * 3), await own(drawn(cal, rows[k])))))));
    check(`${name} is refitted with all responses on every draw (${largest.toExponential(1)}, limit 1e-10)`, largest <= 1e-10 && numValid === 50);
  }
  await refused("a step that learns from one response", () => pw.bootstrapPLS(P(pw.oplec(), pw.pls({ components: 2 })), cal, quick), "SEVERAL_RESPONSES", "oplec() takes one response");
}

// ------------------------------------------------------------ around the models of the later families

console.log("\nCombined, corrected and with intervals: the models of the later families\n");
for (const [name, last] of Object.entries({ "svr()": pw.svr(), "gaussianProcess()": pw.gaussianProcess({ numRestarts: 1 }), "robustPls()": pw.robustPls({ numComponents: 2 }), "npls()": pw.npls({ featureShape: [channels / 2, 2] }) })) {
  const template = P(pw.meanCenter(), last);
  const values = async (fitted, d = test) => list((await fitted.predict(d)).values);
  const own = await values(await template.fit(cal));
  const around = await pw.splitConformal(template, { coverage: 0.8 }).fit(cal);
  const { width } = around.interval();
  check(`splitConformal() of ${name}: fitted on the training rows, with a width for each response`, same(await values(around), await values(await template.fit(cal.take(around.trainingIndices)))) && width.length === 3 && same(list((await around.predict(test)).upper), (await values(around)).map((v, k) => v + width[k % 3])));
  const other = P(pw.pls({ components: 2 }));
  const [two, second] = [await values(await pw.predictionEnsemble([template, other]).fit(cal)), await values(await other.fit(cal))];
  check(`predictionEnsemble() with ${name}: the mean of the members`, two.length === own.length && two.every((v, k) => Math.abs(v - (own[k] + second[k]) / 2) <= 1e-12 * Math.max(1, Math.abs(v))));
  const { model, statistics } = await pw.correctBias(await template.fit(cal), test);
  const scored = await pw.evaluate(test, await model.predict(test));
  check(`correctBias() of ${name}: a line for each response, after which no bias is left`, statistics.slope.length === 3 && scored.perResponse.every(({ bias, referenceSD }) => Math.abs(bias) <= 1e-9 * referenceSD), scored.perResponse.map(({ bias }) => bias).join());
  const test_ = await pw.permutationTest(template, cal, { numPermutations: 1, cv: { folds: 3 } });
  const { rmse } = await pw.crossValidate(template, cal, { folds: 3 });
  check(`permutationTest() of ${name}: its statistic is the mean RMSECV`, Math.abs(test_.observedStatistic - rmse) <= 1e-12 * rmse);
}

// ------------------------------------------------------------ what is told of them

/** Models of all three responses: what is around others, and what they are made of. */
const members = [P(pw.snv(), pw.pls({ components: 3 })), P(pw.pcr({ components: 2 }))];
const joint = await members[0].fit(cal);
const MODELS = {
  "a pls() pipeline": joint,
  "predictionEnsemble()": await pw.predictionEnsemble(members, { cvWeighting: true }).fit(cal),
  "splitConformal()": await pw.splitConformal(members[0], { coverage: 0.8 }).fit(cal),
  "biasCorrected() of a pls()": await pw.biasCorrected(joint).fit(test),
  "biasCorrected() of an ensemble": await pw.biasCorrected(await pw.predictionEnsemble(members, { method: "median" }).fit(cal), { useSlope: false }).fit(test),
  "a knnRegression() pipeline": await P(pw.knnRegression({ neighbors: 3 })).fit(cal),
  "an svr() pipeline": await P(pw.svr()).fit(cal),
  "a gaussianProcess() pipeline": await P(pw.pca({ numComponents: 3 }), pw.gaussianProcess()).fit(cal),
  "a robustPls() pipeline": await P(pw.robustPls({ numComponents: 2 })).fit(cal),
  "an npls() pipeline": await P(pw.npls({ featureShape: [channels / 2, 2] })).fit(cal),
};
const blocks = await pw.multiBlockRegressor({ estimator: pw.pls({ components: 2 }) }).fit({ low: cal, high: cal });

console.log("\nsummarizeWorkflow() of combined and corrected models\n");
{
  const crossValidation = await pw.crossValidate(pw.predictionEnsemble(members), cal, { folds: 5 });
  for (const [name, model] of Object.entries(MODELS)) {
    const cv = name.startsWith("predictionEnsemble") ? { crossValidation } : {};
    const { summary, json } = await pw.summarizeWorkflow(model, cal, { test: turned(test), ...cv });
    const [own, held] = await Promise.all([cal, test].map(async (d) => pw.evaluate(d, await model.predict(d))));
    const { calibration: c, externalTest: t, crossValidation: v } = summary.performance;
    const near = (a, b) => Math.abs(a - b) <= 1e-10 * Math.max(1, Math.abs(b));
    const agrees = (got, wanted) => ["rmse", "mae", "r2", "sep", "rpd", "slope", "syx"].every((key) => near(got[key], wanted[key])) && got.rpdPerOutput.every((value, j) => near(value, wanted.perResponse[j].rpd));
    check(`${name}: the means over the responses, as evaluate(), the test set found by name`, agrees(c, own) && agrees(t, held) && c.referenceSD.length === 3 && near(t.overfitRatio, held.rmse / own.rmse) && same([summary.data.responseNames, summary.data.responseUnits, JSON.parse(json).data.responseNames], [NAMES, UNITS, NAMES]) && (!cv.crossValidation || near(v.rmse, crossValidation.rmse)), JSON.stringify([c, own, t, held]).slice(0, 600));
  }
  const { model, outlierTriage } = (await pw.summarizeWorkflow(MODELS["biasCorrected() of a pls()"], cal)).summary;
  check("a corrected pls() is one step, and has no triage, as in PATworks", same([model.topLevelClass, model.numSteps, model.steps, model.numComponents, outlierTriage], ["BiasCorrectedRegressor", 1, [{ index: 0, op: "BiasCorrectedRegressor", role: "estimator" }], null, { available: false }]));
  await refused("a cross-validation of one response", async () => pw.summarizeWorkflow(MODELS["predictionEnsemble()"], cal, { crossValidation: await pw.crossValidate(pw.predictionEnsemble(members), cal.response(1), { folds: 5 }) }), "SEVERAL_RESPONSES", `crossValidation is of ${JSON.stringify(NAMES[1])}, and the model predicts 3`);
  await refused("a model of several blocks", () => pw.summarizeWorkflow(blocks, cal), "INVALID_OPTION", "predicts named blocks (low, high)", "patworks:diagnostics:NotFitted");
}

console.log("\nchallengeModel() of several responses\n");
{
  const grid = [-0.02, 0, 0.03];
  const scaled = (d, s) => new pw.Dataset({ ...d, X: d.X.map((v) => v * (1 + s)) });
  for (const [name, model] of Object.entries(MODELS)) {
    const nominal = await model.predict(test);
    const swept = await Promise.all(grid.map((s) => model.predict(scaled(test, s))));
    let largest = 0;
    let right = true;
    for (const [j, response] of NAMES.entries()) {
      const r = await pw.challengeModel(model, test, "gain", grid, { limit: 1e6, response });
      const [original, truth] = [ofColumn(nominal.values, j), ofColumn(test.Y, j)];
      const size = Math.max(...original.map(Math.abs));
      right &&= same(list(r.originalPrediction), original) && same([r.design.response, r.design.responseName], [j + 1, response]) && same(list(r.design.references), truth) && same(list((await pw.challengeModel(model, test, "gain", grid, { limit: 1e6, response: j + 1 })).change[2][0]), list(r.change[2][0]));
      for (const [k, { values }] of swept.entries()) {
        const own = ofColumn(values, j);
        const errors = own.map((v, i) => v - truth[i]);
        for (const [got, wanted] of [[r.summary[k].maxAbsChange, Math.max(...own.map((v, i) => Math.abs(v - original[i])))], [r.summary[k].rmsep, Math.sqrt(mean(errors.map((e) => e * e)))], [r.summary[k].bias, mean(errors)]]) largest = Math.max(largest, Math.abs(got - wanted) / size);
      }
    }
    check(`${name}: each response by its name and by its place, against spectra scaled by hand (${largest.toExponential(1)}, limit 1e-12)`, right && largest <= 1e-12);
  }
  const ensemble = MODELS["predictionEnsemble()"];
  check("the first response when none is named", (await pw.challengeModel(ensemble, test, "offset", [0.01], { limit: 1 })).design.responseName === NAMES[0]);
  check("the references are found by name", same((await pw.challengeModel(ensemble, turned(test), "gain", grid, { limit: 1, response: "Lactate" })).summary, (await pw.challengeModel(ensemble, test, "gain", grid, { limit: 1, response: "Lactate" })).summary));

  // pcr() learns each response by itself: the study of one is that of a model of it alone, T² and Q too.
  const pcr = P(pw.pcr({ components: 2 }));
  const [together, alone] = await Promise.all([cal, cal.response("Cells")].map((d) => pcr.fit(d)));
  const studies = await Promise.all([[together, cal, test], [alone, cal.response("Cells"), test.response("Cells")]].map(([model, calibration, d]) => pw.challengeModel(model, d, "noise", [0.001, 0.01], { limit: 1, response: d === test ? "Cells" : 1, calibration, numRepeats: 3 })));
  const parts = ({ summary, boundaries, t2, q, alarm, limits, originalPrediction, repeatCriterion }) => JSON.stringify([summary, boundaries, t2, q, alarm, limits, originalPrediction, repeatCriterion].map((part) => part), (_, v) => (ArrayBuffer.isView(v) ? list(v) : v));
  check("a response of a pcr() of three, with noise, repeats, T² and Q: the study of its own pcr(), to the last bit", studies[0].diagnosticsAvailable && parts(studies[0]) === parts(studies[1]));
  const d = await joint.diagnostics(scaled(test, 0.03));
  const watched = await pw.challengeModel(joint, test, "gain", [0.03], { limit: 1e-6, response: "Lactate", calibration: cal });
  check("a pls() of three: T² and Q of diagnostics(), and its limits", same(list(watched.t2[1][0]), d.rows.map((row) => row.t2)) && same(list(watched.q[1][0]), d.rows.map((row) => row.q)) && watched.limits.t2 === d.limits.t2 && watched.limits.q === d.limits.q);

  // A channel that moves another response than the one judged is one the procedure uses (rawOriginal of challengeModel.m has all columns).
  const first = P(pw.selectRange({ start: 1000, end: 1000 + 10 * (channels - 3) }), pw.pls({ components: 2 }));
  const used = [...Array(channels - 2).keys()];
  check("channels that the model leaves out may be declared so", (await pw.challengeModel(await first.fit(cal), test, "shift", [5], { limit: 1e9, requiredChannels: used })).summary.length === 2);
  await refused("... those it uses may not, whichever response is judged", () => pw.challengeModel(ensemble, test, "gain", grid, { limit: 1, response: 3, requiredChannels: used }), "REQUIRED_CHANNELS_INFLUENCE", "The predictions change when channels outside requiredChannels change", "patworks:validation:RequiredChannelsInfluence");

  // A spectrum that a step cannot take gives no prediction of any response, and the others keep theirs.
  const X = test.X.slice();
  X.fill(0.5, 2 * channels, 3 * channels);
  const flat = await pw.challengeModel(joint, new pw.Dataset({ ...test, X }), "gain", [0.03], { limit: 1e9, response: "Lactate" });
  check("a flat spectrum before snv() is a failed sample, the others are predicted", same(flat.failedSample[1][0], test.ids.map((_, i) => i === 2)) && flat.summary[1].numNonFinite === 1 && same(list(flat.challengedPrediction[1][0]).filter((v) => v !== "NaN"), ofColumn((await joint.predict(scaled(test, 0.03))).values, 1).filter((_, i) => i !== 2)));

  const go = (options, model = ensemble, d2 = test) => () => pw.challengeModel(model, d2, "gain", grid, { limit: 1, ...options });
  await refused("a response that is not there", go({ response: 4 }), "INVALID_OPTION", `The model predicts 3 responses (${NAMES.join(", ")}); response 4 is not available`, "patworks:validation:InvalidResponse");
  await refused("... by name", go({ response: "Fat" }), "UNKNOWN_RESPONSE", 'No response is called "Fat"');
  await refused("a place counted from 0", go({ response: 0 }), "INVALID_OPTION", "at least 1 (they count from 1)");
  await refused("references of another response", go({ response: "Cells" }, ensemble, test.response("Lactate")), "UNKNOWN_RESPONSE", 'data has no reference values of "Cells", the response that is judged (it has Lactate): give y, or y: null for none');
  check("... none asked for", (await go({ response: "Cells", y: null }, ensemble, test.response("Lactate"))()).summary.every((row) => row.numWithReference === 0));
  await refused("T² and Q of an ensemble", go({ calibration: cal }), "UNSUPPORTED_MODEL", "T² and Q limits need a fitted pls() or pcr() pipeline", "patworks:validation:DiagnosticsUnavailable");
  await refused("... and of a corrected pls()", go({ calibration: cal }, MODELS["biasCorrected() of a pls()"]), "UNSUPPORTED_MODEL", "T² and Q limits need", "patworks:validation:DiagnosticsUnavailable");
  await refused("a model of several blocks", go({}, blocks), "UNSUPPORTED_MODEL", "predicts named blocks (low, high)");

  // compareChallenges(): two of different responses are told apart by their references, and without any by their names
  const turnedModel = await P(pw.pls({ components: 2 })).fit(turned(cal));
  const place = NAMES.findIndex((name, j) => turnedModel.responseNames[j] !== name);
  const against = (one, other) => async () => pw.compareChallenges(await go(one, joint)(), await go(other, turnedModel)());
  await refused("compareChallenges(): one place of two models, which is another response in each, without references", against({ response: place + 1, y: null }, { response: place + 1, y: null }), "CHALLENGE_MISMATCH", `The two challenges judge different responses, A "${NAMES[place]}" and B "${turnedModel.responseNames[place]}": name one of them in both`, "patworks:validation:ChallengeMismatch");
  await refused("... with references", against({ response: place + 1 }, { response: place + 1 }), "CHALLENGE_MISMATCH", "differ in references", "patworks:validation:ChallengeMismatch");
  // Without references the names alone tell, and one name may be written in two ways.
  const named = async (names, response) => pw.challengeModel(await P(pw.pls({ components: 2 })).fit(new pw.Dataset({ ...cal, responseNames: names })), test, "gain", grid, { limit: 1, y: null, response });
  const [plain, other] = [NAMES, NAMES.map((name) => ` ${name.toUpperCase()}`)];
  check("... in capitals or not is one name", (await pw.compareChallenges(await named(plain, 1), await named(other, 1))).procedures.length === 2);
  const twins = ["CO", "Co", "Fat"];
  await refused("... but CO and Co of one model are two", async () => pw.compareChallenges(await named(twins, 1), await named(twins, 2)), "CHALLENGE_MISMATCH", 'A "CO" and B "Co": name one of them in both, challengeModel(..., { response: "CO" })');
  await refused("... two names that no model has both: what to give", async () => pw.compareChallenges(await named(twins, 1), await named(plain, 1)), "CHALLENGE_MISMATCH", `A "CO" and B "${NAMES[0]}": if these are two names of one, give both challenges its reference values, challengeModel(..., { y }), which then tell.`);
  // Models of one response say which it is too.
  const aloneOf = async (name, names = NAMES) => pw.challengeModel(await P(pw.pls({ components: 2 })).fit(new pw.Dataset({ ...cal, responseNames: names }).response(name)), new pw.Dataset({ ...test, responseNames: names }).response(name), "gain", grid, { limit: 1, y: null });
  const [ofFirst, ofSecond] = await Promise.all(NAMES.slice(0, 2).map((name) => aloneOf(name)));
  check("... a model of one response has its name in the design", ofFirst.design.responseName === NAMES[0] && !("responseNames" in ofFirst.design), ofFirst.design.responseName);
  await refused("... two models of one response each, of different ones, without references", async () => pw.compareChallenges(ofFirst, ofSecond), "CHALLENGE_MISMATCH", `The two challenges judge different responses, A "${NAMES[0]}" and B "${NAMES[1]}": if these are two names of one, give both challenges its reference values`);
  check("... of the same one they are compared, also with that of a model of several", (await Promise.all([[ofFirst, await aloneOf(` ${NAMES[0].toUpperCase()}`, NAMES.map((name) => ` ${name.toUpperCase()}`))], [ofFirst, await named(NAMES, 1)]].map((pair) => pw.compareChallenges(...pair)))).every(({ procedures }) => procedures.length === 2));
  await refused("... and one of several in which another is judged is not", async () => pw.compareChallenges(ofFirst, await named(NAMES, 2)), "CHALLENGE_MISMATCH", "judge different responses");
  check("... one response by its name, at another place in each, is compared, with and without references", (await Promise.all([{}, { y: null }].map((o) => against({ response: NAMES[place], ...o }, { response: NAMES[place], ...o })()))).every(({ procedures }) => procedures.length === 2));
}

console.log("\nplots.predicted() of combined and corrected models\n");
{
  for (const [name, model] of Object.entries(MODELS)) {
    const p = await model.predict(test);
    const right = await Promise.all(NAMES.map(async (response, j) => {
      const [byName, byPlace, alone, given] = await Promise.all([pw.plots.predicted(model, turned(test), { response }), pw.plots.predicted(model, test, { response: j }), pw.plots.predicted(model, test.response(response)), pw.plots.predicted(p, test, { response, subtitle: "" })]);
      const [reference, predicted] = byName.tables[0].columns.slice(2, 4).map(({ values }) => list(values));
      const scores = await pw.evaluate(test.response(response), p.response(response));
      return same(reference, ofColumn(test.Y, j)) && same(predicted, ofColumn(p.values, j)) && Math.abs(byName.info.metrics[0].rmse - scores.rmse) <= 1e-12 * scores.rmse && byName.info.response === response && same([byName.panels, byName.card, byName.says], [byPlace.panels, byPlace.card, byPlace.says]) && same([byName.panels, byName.card, byName.subtitle], [alone.panels, alone.card, alone.subtitle]) && same(given.panels, byName.panels) && byName.panels[0].x.label.includes(response);
    }));
    check(`${name}: each response by name and by place, its predictions the same, the errors of evaluate()`, right.every(Boolean), right.join());
  }
  const pair = await pw.plots.predicted(await blocks.predict({ low: test, high: test }), test, { response: "Lactate" });
  check("what a model of several blocks predicts", same(list(pair.tables[0].columns[3].values), ofColumn((await blocks.predict({ low: test, high: test })).values, 1)));
  await refused("... the model itself needs its blocks", () => pw.plots.predicted(blocks, test), "UNSUPPORTED_MODEL", "Give what its predict({ low, high }) gives");
}

console.log(failures ? `\n${failures} failed` : "\nAll checks of combined and corrected models of several responses passed");
process.exit(failures ? 1 : 0);
