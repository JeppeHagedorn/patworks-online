#!/usr/bin/env node
// Explaining a fitted model (pw.predictionGateway(), pw.permutationImportance();
// web/explain.js) through the public API.
//
//   node tools/check_explain.mjs
//
// The numbers and refusals that PATworks' own tests state
// (explain_patworks.json, tools/extract_explain_fixtures.py; their
// tolerances). The score of a class against the limits, distances, votes and
// centroids that independent NumPy calculations gave for the same models
// (classifiers_reference.json, plsda_reference.json; the limits are those of
// check_classifiers.mjs and check_plsda.mjs for the same numbers).
// permutationImportance() of SNV and PLS on beer against an independent NumPy
// calculation that draws the same orders (explain_reference.json,
// tools/make_explain_reference.py). Then what a caller sees: every kind of
// fitted model is taken, and what cannot be explained is refused with what to
// do.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, called } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}explain_patworks.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const [cal, test] = [beer.role("calibration"), beer.role("test")];
const datasetOf = (X, y = X.map(() => NaN)) => {
  const [rows, cols] = [X.length, X[0].length];
  return new pw.Dataset({ name: "small", axis: Float64Array.from({ length: cols }, (_, j) => j), axisName: "variable", axisUnit: "index", X: Float64Array.from(X.flat()), y: Float64Array.from(y), ids: X.map((_, i) => `r${i}`), roles: Array(rows).fill("test"), sourceRows: X.map((_, i) => i) });
};
const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const alike = (a, b) => a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));

/** The scores X * coef + offset of the rows of a dataset, a list per row: the model of PATworks' tests. */
const scores = ({ coef, offset }, d) => Array.from({ length: d.rows }, (_, i) => coef[0].map((_, k) => coef.reduce((sum, row, j) => sum + d.X[i * d.cols + j] * row[k], offset)));
/** It as a function: numbers, or with one column a plain list. */
const asFunction = (model) => (d) => (model.invalid === "text" ? d.ids.map(() => "class") : scores(model, d).map((row) => (row.length === 1 ? row[0] : row)));
/** It as a fitted model, which counts its fits (there must be none) and can go wrong as theirs. */
function asModel(model) {
  const { coef, classes, invalid } = model;
  return {
    modelType: "linear",
    axis: Float64Array.from(coef, (_, j) => j),
    ...(classes ? { classes } : {}),
    fit() {
      throw new Error("An explanation must never fit.");
    },
    async predict(d) {
      const all = scores(model, d);
      if (classes) {
        const labels = all.map((row) => classes[row.indexOf(Math.max(...row))]);
        if (invalid === "labelsOnly") return { labels };
        return { labels, decision: Float64Array.from(invalid === "wrongScores" ? all.map((row) => row[0]) : all.flat()) };
      }
      const values = Float64Array.from(all.flat());
      if (invalid === "infinite") values.fill(Infinity);
      if (invalid === "text") return { values: d.ids.map(() => "bad") };
      return { values: invalid === "wrongRows" ? values.subarray(0, 1) : values };
    },
  };
}
const made = ({ as, model }) => (as === "function" ? asFunction(model) : asModel(model));

// ------------------------------------------------------------------ the gateway

/** Beer in classes by its extract, on 30 wavelengths (three samples of a class are needed for a covariance). */
const inClasses = (cuts, d = cal) => {
  const names = ["omega", "alpha", "zeta"];
  const window = Array.from(d.axis, (_, j) => j).filter((j) => j >= 350 && j < 380);
  return new pw.Dataset({ ...d, axis: Float64Array.from(window, (j) => d.axis[j]), X: Float64Array.from(d.ids.flatMap((_, i) => window.map((j) => d.X[i * d.cols + j]))), classes: Array.from(d.y, (v) => names[cuts.filter((cut) => v > cut).length]), className: "strength" });
};

console.log(`\nPredictionGateway: PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
for (const c of upstream.gateway) {
  const { name, as, options = {}, X, error, tol } = c;
  if (as === "two classes on beer" || as === "three classes on beer") {
    const data = inClasses(as === "two classes on beer" ? [11] : [9.5, 12.5]);
    for (const steps of [[], [pw.standardScale()]]) {
      const fitted = await pw.pipeline(...steps, pw.plsda({ components: 2 })).fit(data);
      const { decision, decisionColumns } = await fitted.predict(data);
      const { classes } = fitted;
      let worst = 0;
      for (const [k, classLabel] of classes.entries()) {
        const gateway = await pw.predictionGateway(fitted, { classLabel });
        const expected = classes.length === 2 ? decision.map((v) => (k ? v : -v)) : decision.filter((_, i) => i % decisionColumns === k);
        worst = Math.max(worst, apart((await gateway.predict(data)).values, expected));
        if (!(gateway.outputKind === "class-score" && gateway.scoreDefinition.includes(classes.length === 2 ? `margin multiplied by ${k ? 1 : -1};` : "negative centroid distance"))) worst = Infinity;
      }
      within(`${name}${steps.length ? ", behind a scaler" : ""}`, worst, tol);
    }
    continue;
  }
  if (as === "scaled classifier") {
    // (Their classifier is a test's own; here PLS-DA behind the same scaler, and the scaler by hand.)
    const data = new pw.Dataset({ ...datasetOf(X), classes: c.labels, className: "class" });
    const whole = await pw.pipeline(pw.standardScale(), pw.plsda({ components: 2 })).fit(data);
    const scaler = await pw.fitSteps([pw.standardScale()], data);
    const last = await pw.pipeline(pw.plsda({ components: 2 })).fit(await scaler.transform(data));
    const { values } = await (await pw.predictionGateway(whole, options)).predict(data);
    within(name, apart(values, (await last.predict(await scaler.transform(data))).decision.map((v) => (last.classes[1] === options.classLabel ? v : -v))), tol);
    continue;
  }
  const make = () => pw.predictionGateway(as === "template" ? pw.pipeline(pw.pls({ components: 1 })) : made(c), options);
  if (error) {
    const said = await refusal(async () => (await make()).predict(datasetOf(X ?? [[1]])));
    check(`${name}: refused, ${error}`, said.includes(` ${error}: `), said);
    continue;
  }
  const gateway = await make();
  const { values, labels } = await gateway.predict(datasetOf(X));
  check(name, alike(values ?? labels, c.values ?? c.labels) && gateway.outputKind === (c.outputKind ?? "response"), JSON.stringify(values ?? labels));
}

console.log("\nPredictionGateway: the score of a class against independent calculations\n");
{
  const { data, simca, knn, da } = json(`${fixtures}classifiers_reference.json`);
  const labelled = ({ X, labels }) => new pw.Dataset({ ...datasetOf(X), classes: labels, className: "class" });
  /** The largest difference, over the classes and the rows but `skip`, between the gateway of a model fitted on `train` and `expected(row, k)`. */
  const compare = async (steps, train, rows, expected, skip = []) => {
    const fitted = await pw.pipeline(...steps).fit(train);
    let worst = 0;
    for (const [k, classLabel] of fitted.classes.entries()) {
      const { values } = await (await pw.predictionGateway(fitted, { classLabel })).predict(rows);
      for (let i = 0; i < rows.rows; i++) if (!skip.includes(i)) worst = Math.max(worst, Math.abs(values[i] - expected(i, k, fitted.classes.length)));
    }
    fitted.dispose();
    return worst;
  };
  const onIris = (list) => list.filter((c) => c.data === "iris");
  const [iris, fresh] = [labelled(data.iris), datasetOf(data.iris.test)];
  for (const c of onIris(simca)) within(`simca, ${c.name}`, await compare([pw.simca(c.options)], iris, fresh, (i, k) => -Math.sqrt((c.q[i][k] / c.qLimits[k]) ** 2 + (c.t2[i][k] / c.t2Limits[k]) ** 2)), 1e-10);
  // (Where two neighbours are at one distance to the last bits, which one is taken decides the votes: those rows are left out.)
  for (const c of onIris(knn).filter(({ proba }) => proba.length === fresh.rows)) within(`knn, ${c.name}`, await compare([pw.knn(c.options)], iris, fresh, (i, k) => c.proba[i][k], c.nearTies), 1e-9);
  for (const c of onIris(da)) within(`discriminantAnalysis, ${c.name}`, await compare([pw.discriminantAnalysis(c.options)], iris, fresh, (i, k) => c.posteriors[i][k]), 1e-10);
  const plsda = json(`${fixtures}plsda_reference.json`);
  for (const c of plsda.models.filter(({ name }) => !name.startsWith("beer"))) {
    const [set, every] = c.name.startsWith("iris") ? [labelled(plsda.iris), 7] : [labelled(plsda.synthetic), 5];
    const rows = set.take(Array.from({ length: Math.ceil(set.rows / every) }, (_, i) => i * every));
    const { decision } = c.path[c.numComponents - 1];
    within(`plsda, ${c.name}`, await compare([pw.plsda({ components: c.numComponents, scale: c.scale })], set, rows, (i, k, count) => decision.flat()[i * count + k]), 1e-10);
  }
}

console.log("\nPredictionGateway: what it takes and what it refuses\n");
const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
{
  const own = (await fitted.predict(test)).values;
  const values = async (model, options, d = test) => (await (await pw.predictionGateway(model, options)).predict(d)).values;
  check("a pipeline: its own predictions, with all its steps", alike(await values(fitted), own));
  check("a function that waits and gives what predict() gives", alike(await values((d) => fitted.predict(d)), own));
  const line = async (model) => alike(await values(model), (await model.predict(test)).values);
  const members = await pw.predictionEnsemble([pw.pls({ components: 2 }), pw.pipeline(pw.snv(), pw.pls({ components: 3 }))]).fit(cal);
  const conformal = await pw.splitConformal(pw.pipeline(pw.snv(), pw.pls({ components: 3 }))).fit(cal);
  const corrected = await pw.biasCorrected(fitted).fit(test);
  const transfer = (await pw.directStandardization().fit({ primary: cal, secondary: cal })).withModel(fitted);
  check("an ensemble, a conformal model, a bias correction and a model behind a transfer", (await line(members)) && (await line(conformal)) && (await line(corrected)) && (await line(transfer)));
  const strong = inClasses([11]);
  const classifier = await pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 })).fit(strong);
  const behind = (await pw.directStandardization().fit({ primary: strong, secondary: strong })).withModel(classifier);
  check("a classifier behind a transfer has the classes of the classifier", alike(await values(behind, { classLabel: "alpha" }, strong), await values(classifier, { classLabel: "alpha" }, await behind.transfer.transform(strong))));
  // Two pure spectra: a model of two responses.
  const mixture = await pw.fitCLS(cal, undefined, { pureSpectra: [cal.X.slice(0, cal.cols), cal.X.slice(cal.cols, 2 * cal.cols)], algorithm: "ls" });
  const { concentrations } = await mixture.predict(test);
  check("a mixture model: one of its concentrations, by response", alike(await values(mixture, { response: 1 }), concentrations.X.filter((_, i) => i % 2 === 1)) && (await refusal(() => values(mixture))).includes("patworks:explain:TargetRequired"));
  const strict = await pw.pipeline(pw.simca({ components: 1 })).fit(strong);
  const labels = await (await pw.predictionGateway(strict, { predictionType: "labels" })).predict(strong);
  check("the labels of simca(), null where no class or several take the row", labels.labels.includes(null) && alike(labels.labels, (await strict.predict(strong)).labels) && !("values" in labels));
  const gateway = await pw.predictionGateway(classifier, { classLabel: "alpha" });
  const said = gateway.describe();
  check("describe() is plain data that says what is explained", JSON.stringify(JSON.parse(JSON.stringify(said))) === JSON.stringify(said) && said.op === "PredictionGateway" && said.outputKind === "class-score" && said.classLabel === "alpha" && said.modelClass === "knn" && /vote share/.test(said.scoreDefinition) && Object.isFrozen(gateway), JSON.stringify(said));

  const refused = async (what, run, ...words) => {
    const text = await refusal(run);
    check(`refused: ${what}`, words.every((word) => text.includes(word)), text);
  };
  await refused("a template, with what to do", () => pw.predictionGateway(pw.pipeline(pw.pls({ components: 2 }))), "NOT_FITTED", "await template.fit(calibration)");
  await refused("nothing at all", () => pw.predictionGateway(), "NOT_FITTED", "patworks:explain:UnfittedModel");
  const gone = await pw.pipeline(pw.pls({ components: 2 })).fit(cal);
  gone.dispose();
  await refused("a disposed model", () => pw.predictionGateway(gone), "STALE_HANDLE");
  const across = await pw.pipeline(pw.savgol({ window: 5, polyOrder: 2, dimension: 1 }), pw.pls({ components: 2 })).fit(cal);
  await refused("a step that works across the rows", () => pw.predictionGateway(across), "UNSUPPORTED_MODEL", "SavGol", "beside it");
  const halves = (d) => ({ low: d.window(400, 1398), high: d.window(1400, 2250) });
  const blocks = await pw.multiBlockRegressor().fit(halves(cal));
  await refused("a model of several blocks, with a way round it", () => pw.predictionGateway(blocks), "UNSUPPORTED_MODEL", "function that makes the blocks");
  check("... which works", alike(await values((d) => blocks.predict(halves(d))), (await blocks.predict(halves(test))).values));
  await refused("classLabel of a regression model", () => pw.predictionGateway(fitted, { classLabel: "a" }), "patworks:explain:ClassLabel");
  await refused('predictionType "labels" of a regression model', () => pw.predictionGateway(fitted, { predictionType: "labels" }), "patworks:explain:ClassificationRequired");
  await refused("classLabel for a function", () => pw.predictionGateway(() => 1, { classLabel: "a" }), "patworks:explain:ClassLabel", "leave out classLabel");
  await refused("labels and a class", () => pw.predictionGateway(classifier, { predictionType: "labels", classLabel: "alpha" }), "patworks:explain:ClassLabel");
  await refused("a class and a response", () => pw.predictionGateway(classifier, { classLabel: "alpha", response: 0 }), "patworks:explain:TargetIndex");
  await refused("a class it does not have, with those it has", () => pw.predictionGateway(classifier, { classLabel: "beta" }), "UNKNOWN_CLASS", '"alpha", "omega"');
  for (const response of [-1, 0.5, "0", [0], NaN]) await refused(`response ${typeof response === "number" ? response : JSON.stringify(response)}`, () => pw.predictionGateway(fitted, { response }), "INVALID_OPTION patworks:explain:TargetIndex");
  await refused("a response beyond those of the model", () => values(fitted, { response: 1 }), "patworks:explain:TargetIndex", "response: 0");
  await refused("other predictionType", () => pw.predictionGateway(fitted, { predictionType: "label" }), "INVALID_OPTION", '"labels"');
  await refused("an option of another name", () => pw.predictionGateway(fitted, { metadata: {} }), "INVALID_OPTION", "metadata");
  await refused("other wavelengths", () => values(fitted, {}, test.window(400, 1000)), "AXIS_MISMATCH patworks:explain:FeatureWidth", "926 variables");
  await refused("spectra that are no dataset", () => values(fitted, {}, test.X), "INVALID_OPTION", "dataset");
  await refused("a prediction that is no number, by the name of the spectrum", () => values((d) => d.ids.map((_, i) => (i === 2 ? NaN : i))), "NON_FINITE patworks:explain:Prediction", test.ids[2]);
  await refused("rows of different length", () => values((d) => d.ids.map((_, i) => (i ? [1] : [1, 2]))), "SHAPE_MISMATCH patworks:explain:Prediction");
}
const ready = await pw.predictionGateway(fitted);
await called("predict() of a gateway", (d) => ready.predict(d), { data: test });

// ------------------------------------------------------- permutationImportance

console.log("\npermutationImportance: PATworks' own tests\n");
/** The scoring functions of those tests. */
const failing = Object.assign(new Error("Deliberate metric failure."), { id: "explaintest:MetricFailure" });
const SCORING = {
  "mean difference": (y, p) => y.reduce((sum, v, i) => sum + (v - p[i]) / y.length, 0),
  "minus mse": (y, p) => -y.reduce((sum, v, i) => sum + (v - p[i]) ** 2 / y.length, 0),
  weighted: (y, p, w) => y.reduce((sum, v, i) => sum + w[i] * (v - p[i]) ** 2, 0) / w.reduce((sum, v) => sum + v, 0),
  NaN: () => NaN,
  zero: () => 0,
  failing: () => {
    throw failing;
  },
};
/** The mean over the rows of `of(row, the row its values came from)`, for every repeat. */
const perRepeat = (found, of) => found.rowPermutations.map((order) => order.reduce((sum, from, row) => sum + of(row, from), 0) / order.length);
/** What must hold, by its name in the fixture: { found: wanted } as lists of numbers. */
const HOLDS = {
  "squared error of the first column": (c, found) => [[found.importance[0], perRepeat(found, (row, from) => (2 * c.X[from][0] - c.y[row]) ** 2)], [found.importance[1], [0, 0, 0]], [[found.baselineScore], [0]]],
  "four times": async (c, found, run) => [[(await run({ ...c.options, variableGroups: c.grouped })).importance[0], found.importance[0].map((v) => 4 * v)]],
  blocks: (c, found) => found.rowPermutations.map((order) => [Array.from(order, (from) => c.options.rowBlocks[from]), c.options.rowBlocks]),
  "same as minus mse": async (c, found, run) => {
    const high = await run({ ...c.options, scoring: SCORING["minus mse"], direction: "maximize" });
    check(`${c.name}: above 0, by a function of the caller's`, high.meanImportance[0] > 0 && high.scoring === "callback" && high.metric === "callback");
    return [[high.importance[0], found.importance[0]]];
  },
  "weighted squares": (c, found) => [[found.permutedScores[0], perRepeat(found, (row, from) => (4 * c.options.weights[row] * c.X[from][0] ** 2) / 10)]],
  "labels changed": (c, found) => [[found.importance[0], perRepeat(found, (row, from) => +(c.labels[row] !== c.labels[from]))], [found.importance[1], [0, 0, 0, 0]]],
};
for (const c of upstream.importance) {
  let calls = 0;
  const inner = made(c);
  const model = c.as === "function" ? (d) => (calls++, inner(d)) : inner;
  const data = datasetOf(c.X, c.y);
  const set = c.labels ? new pw.Dataset({ ...data, classes: c.labels, className: "class" }) : data;
  const run = async (options) => pw.permutationImportance(c.gateway ? await pw.predictionGateway(model, c.gateway) : model, set, options);
  const options = { ...c.options, ...(c.scoring ? { scoring: SCORING[c.scoring] } : {}) };
  if (c.error) {
    const error = await run(options).then(() => null, (e) => e);
    const id = error?.id ?? error?.details?.id;
    check(`${c.name}: refused, ${c.error}`, id === c.error && (c.calls === undefined || calls === c.calls), `${id}, ${calls} calls: ${error?.message}`);
    continue;
  }
  const found = await run(options);
  for (const [field, name] of [["baselineScore", "baselineScore"], ["direction", "direction"], ["metric", "metric"]]) if (c[field] !== undefined) check(`${c.name}: ${name} ${c[field]}`, found[name] === c[field], found[name]);
  if (c.predictionRows) check(`${c.name}: ${c.predictionRows} predictions`, found.work.predictionRows === c.predictionRows && found.work.fits === 0);
  if (c.outputKind) check(`${c.name}: ${c.outputKind}`, found.provenance.outputKind === c.outputKind);
  if (c.holds) {
    const pairs = await HOLDS[c.holds](c, found, run);
    within(c.name, Math.max(...pairs.map(([a, b]) => apart(a, b))), c.tol ?? 0);
  }
}

console.log("\npermutationImportance: SNV and PLS on beer, against an independent calculation\n");
const reference = json(`${fixtures}explain_reference.json`);
const listed = ([first, end]) => Array.from({ length: end - first }, (_, k) => first + k);
const bandNames = (groups) => groups.map(([first, end]) => `${beer.axis[first]} to ${beer.axis[end - 1]}`);
for (const c of reference.importance) {
  const found = await pw.permutationImportance(fitted, test, {
    variableGroups: c.groups.map(listed),
    variableGroupNames: bandNames(c.groups),
    ...Object.fromEntries(["numRepeats", "seed", "scoring", "rowBlocks", "weights"].map((name) => [name, c[name]])),
  });
  check(`${c.name}: the same orders`, JSON.stringify(found.rowPermutations.map((order) => Array.from(order))) === JSON.stringify(c.rowPermutations) && found.direction === c.direction);
  const flat = (rows) => rows.flatMap((row) => Array.from(row));
  const gaps = [[[found.baselineScore], [c.baselineScore]], [flat(found.permutedScores), c.permutedScores.flat()], [flat(found.importance), c.importance.flat()], [found.meanImportance, c.meanImportance], [found.standardDeviation, c.standardDeviation]].map(([a, b]) => apart(a, b));
  // (Both models come from doubles through other algorithms: the predictions, about 10, agree to about 1e-11.)
  within(`${c.name}: scores, changes, means and standard deviations`, Math.max(...gaps), 1e-10);
}

console.log("\npermutationImportance: what a caller sees\n");
{
  const bands = [{ start: 1100, end: 1398 }, { start: 1500, end: 1400 }, [0, 1, 2]];
  const events = [];
  const found = await pw.permutationImportance(fitted, test, { variableGroups: bands, numRepeats: 2, onProgress: (event) => events.push(event) });
  check("ranges on the axis, both ends in, in either order, beside columns", alike([found.groups[0].length, found.groups[1].length, found.groups[2].length], [150, 51, 3]) && found.groupRanges[1].start === 1400 && found.groupRanges[1].end === 1500);
  check("names, places and ids for a plot", found.groupNames.join() === "group_1,group_2,group_3" && found.variableGroupNames === found.groupNames && found.axisUnit === "nm" && alike(found.ids, test.ids) && found.responseName === beer.responseName);
  check("one report per shuffle, with what is done and what there is", alike(events.map(({ done }) => done), [1, 2, 3, 4, 5, 6]) && events.every(({ stage, total }) => stage === "permutations" && total === 6));
  check("a result is plain data", JSON.stringify(structuredClone(found)) === JSON.stringify(found));
  const again = await pw.permutationImportance(await pw.predictionGateway(fitted), test, { variableGroups: bands, numRepeats: 2 });
  check("a gateway gives what its model gives, and every run the same", JSON.stringify(again) === JSON.stringify(found));
  check("another seed gives other shuffles", JSON.stringify((await pw.permutationImportance(fitted, test, { variableGroups: bands, numRepeats: 2, seed: 1 })).importance) !== JSON.stringify(found.importance));
  let made = 0;
  const stopped = await pw.permutationImportance((d) => (made++, d.ids.map(() => 1)), test, { variableGroups: bands, onProgress: ({ done }) => { if (done === 4) throw new Error("enough"); } }).catch((e) => e.message);
  check("an error in onProgress ends the run", stopped === "enough" && made === 5, `${stopped}, ${made} predictions`);
  let seen = null;
  await pw.permutationImportance((d) => ((seen = d), d.ids.map(() => 1)), inClasses([11]), { variableGroups: [[0]], numRepeats: 1 });
  check("a function sees no reference values and no classes", seen.classes === null && seen.y.every(Number.isNaN) && alike(seen.ids, cal.ids));

  const classed = inClasses([11]);
  const classifier = await pw.pipeline(pw.simca({ components: 1 })).fit(classed);
  const labels = await pw.permutationImportance(classifier, classed, { predictionType: "labels", variableGroups: [[0, 1, 2]], numRepeats: 2 });
  const own = (await classifier.predict(classed)).labels;
  check("labels of simca(): a row of no class counts as wrong", own.includes(null) && labels.baselineScore === own.filter((v, i) => v === classed.classes[i]).length / classed.rows && labels.scoring === "accuracy", `${labels.baselineScore}`);
  const batches = new pw.Dataset({ ...test, groups: test.ids.map((_, i) => (i % 2 ? "b" : "a")), groupName: "batch" });
  const [byGroups, byName, byList] = await Promise.all([true, "batch", batches.groups].map((rowBlocks) => pw.permutationImportance(fitted, batches, { variableGroups: [[0]], numRepeats: 2, rowBlocks })));
  check("rowBlocks: the groups of the dataset, a column by its name or a list", JSON.stringify(byGroups) === JSON.stringify(byList) && JSON.stringify(byName) === JSON.stringify(byList) && byList.rowPermutations.every((order) => order.every((from, row) => (from - row) % 2 === 0)));

  const refused = async (what, options, words, { model = fitted, data = test } = {}) => {
    const text = await refusal(() => pw.permutationImportance(model, data, options));
    check(`refused: ${what}`, words.every((word) => text.includes(word)), text);
  };
  await refused("every variable by itself with the default budget, and what to do", {}, ["TOO_LARGE", "185220 predictions", "20 spectra", "926 groups shuffled 10 times", "allows 100000", "raise maxEvaluations"]);
  await refused("a range where no variable is", { variableGroups: [[0], { start: 100, end: 200 }] }, ["patworks:explain:Groups", "Group 2", "from 100 to 200", "926 variables, 400 to 2250"]);
  await refused("a range with a missing end", { variableGroups: [{ start: 1200 }] }, ["patworks:explain:Groups", '{"start":1200}']);
  await refused("a column beyond the last", { variableGroups: [[926]] }, ["whole numbers from 0 to 925"]);
  await refused("a column twice", { variableGroups: [[4, 4]] }, ["column 4", "in it twice"]);
  await refused("a column in two groups, by its place on the axis", { variableGroups: [[0], { start: 400, end: 402 }] }, ["column 0 (400)", "in group 1 too"]);
  await refused("an empty group", { variableGroups: [[]] }, ["it holds no variable"]);
  for (const numRepeats of [0, 1.5, "3", NaN]) await refused(`numRepeats ${numRepeats}`, { variableGroups: [[0]], numRepeats }, ["INVALID_OPTION", "numRepeats"]);
  for (const seed of [-1, 4294967296, 0.5]) await refused(`seed ${seed}`, { variableGroups: [[0]], seed }, ["INVALID_OPTION", "seed"]);
  for (const maxEvaluations of [0, 10.5, Infinity]) await refused(`maxEvaluations ${maxEvaluations}`, { variableGroups: [[0]], maxEvaluations }, ["INVALID_OPTION patworks:explain:Budget"]);
  await refused("a metric without a better direction", { variableGroups: [[0]], scoring: "slope" }, ["patworks:explain:Direction", "a scoring function"]);
  await refused("a metric of labels for a number", { variableGroups: [[0]], scoring: "mcc" }, ["patworks:explain:Metric", 'predictionType: "labels"']);
  await refused("an unknown metric", { variableGroups: [[0]], scoring: "best" }, ["UNKNOWN_METRIC"]);
  await refused("another direction", { variableGroups: [[0]], direction: "up" }, ["INVALID_OPTION", '"maximize"']);
  await refused("weights under both names", { variableGroups: [[0]], weights: test.y, sampleWeights: test.y }, ["once"]);
  await refused("block labels for some rows", { variableGroups: [[0]], rowBlocks: ["a", "b"] }, ["INVALID_LABELS patworks:explain:RowBlocks", "(20)"]);
  await refused("a missing block label", { variableGroups: [[0]], rowBlocks: test.ids.map((id, i) => (i ? id : null)) }, ["patworks:explain:RowBlocks"]);
  await refused("too few reference values", { variableGroups: [[0]], reference: [1, 2] }, ["SHAPE_MISMATCH patworks:explain:Response", "got 2"]);
  await refused("a row without a reference value, by its name", { variableGroups: [[0]] }, ["NON_FINITE patworks:explain:Response", test.ids[3]], { data: new pw.Dataset({ ...test, y: test.y.map((v, i) => (i === 3 ? NaN : v)) }) });
  await refused("the score of a class with nothing to compare it with", { variableGroups: [[0]], classLabel: "alpha" }, ["patworks:explain:Response", "reference"], { model: classifier, data: classed });
  await refused("labels without classes to compare them with", { variableGroups: [[0]], predictionType: "labels" }, ["INVALID_LABELS", "withClasses"], { model: (d) => d.ids, data: test });
  await refused("a gap in a spectrum", { variableGroups: [[0]] }, ["NON_FINITE", test.ids[0]], { data: new pw.Dataset({ ...test, X: test.X.map((v, k) => (k === 7 ? NaN : v)) }) });
  await refused("options of a gateway given again", { variableGroups: [[0]], response: 0 }, ["patworks:explain:GatewayOptions"], { model: again && (await pw.predictionGateway(fitted)) });
  await refused("labels asked of a gateway of numbers", { variableGroups: [[0]], predictionType: "labels" }, ["patworks:explain:GatewayOptions"], { model: await pw.predictionGateway(fitted) });
  await refused("a score that does not exist, and for which spectra", { variableGroups: [[0]], scoring: "syx", reference: test.y.map(() => 1) }, ["INVALID_SCORE patworks:explain:Metric", "the spectra as they are"]);
  await refused("an option of another name", { groups: [[0]] }, ["INVALID_OPTION", "variableGroups"]);
}
await called("permutationImportance()", (d) => pw.permutationImportance(fitted, d, { variableGroups: [[0, 1], { start: 1400, end: 1500 }], numRepeats: 2 }), { data: test });

finish("Checks of the explanations passed.");
