#!/usr/bin/env node
// Explaining a fitted model (pw.predictionGateway(), pw.permutationImportance(),
// pw.permutationShapley(), pw.partialDependence(),
// pw.accumulatedLocalEffects(); web/explain.js) through the public API.
//
//   node tools/check_explain.mjs
//
// The numbers and refusals that PATworks' own tests state
// (explain_patworks.json, tools/extract_explain_fixtures.py; their
// tolerances). The score of a class against the limits, distances, votes and
// centroids that independent NumPy calculations gave for the same models
// (classifiers_reference.json, plsda_reference.json; the limits are those of
// check_classifiers.mjs and check_plsda.mjs for the same numbers).
// The others with SNV and PLS on beer against an independent NumPy
// calculation, which draws the same orders, and the Shapley values also
// against their definition (explain_reference.json,
// tools/make_explain_reference.py); and with PLS alone against its
// coefficients. Then what a caller sees, and what cannot be explained is
// refused with what to do. At the end all five functions on every model and
// every step of web/contract.js, those of the later families too.

import { readFileSync } from "node:fs";
import { MODELS, STEPS, declared, declaredModel } from "../web/contract.js";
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
  const named = async (model) => (await pw.predictionGateway(model)).provenance.modelClass;
  check("a model that wraps another has a name of its own", (await named(conformal)) === "SplitConformalRegressor" && (await named(corrected)) === "BiasCorrectedRegressor" && (await named(members)) === "PredictionEnsemble" && (await named(mixture)) === "CLS", (await Promise.all([conformal, corrected, members, mixture].map(named))).join());
  // What predict() of a later classifier may give, two classes and two rows: PATworks explains the scores that it gives beside the labels, whatever else is there.
  const [scores, probabilities] = [[0.9, -0.9, -0.8, 0.8], [0.7, 0.3, 0.2, 0.8]].map((v) => Float64Array.from(v));
  const classScore = async (output) => {
    const gateway = await pw.predictionGateway({ modelType: "other", classes: ["a", "b"], predict: async () => ({ labels: ["a", "b"], ...output }) }, { classLabel: "a" });
    return gateway.predict(datasetOf([[1], [2]])).then(({ values }) => values.join(), (error) => error.code);
  };
  const [decided, scored, both, shares] = [await classScore({ decision: scores, scores: probabilities, probabilities }), await classScore({ scores }), await classScore({ scores, probabilities }), await classScore({ probabilities })];
  check("a classifier's own score: its decision, else its scores, else its probabilities", decided === "0.9,-0.8" && scored === decided && both === decided && shares === "0.7,0.2", [decided, scored, both, shares].join(" | "));
  {
    // Two classes and one component: beyond the two centroids the margin is the distance between them, whatever the spectrum. (What docs/library/explain.md and README.md warn of.)
    const two = new pw.Dataset({ ...cal, classes: Array.from(cal.y, (v) => (v > 11 ? "high" : "low")), className: "strength" });
    const flat = async (components) => {
      const gateway = await pw.predictionGateway(await pw.pipeline(pw.snv(), pw.plsda({ components })).fit(two), { classLabel: "high" });
      const { values: own } = await gateway.predict(two);
      const most = Math.max(...own.map(Math.abs));
      const curves = (await Promise.all([120, 420, 720].map((feature) => pw.partialDependence(gateway, two, { feature, numGridPoints: 5 })))).flatMap(({ ice }) => ice);
      return [own.filter((v) => Math.abs(v) > most - 1e-12).length, curves.filter((curve) => Math.max(...curve) - Math.min(...curve) < 1e-12).length, curves.length];
    };
    const [one, more] = [await flat(1), await flat(2)];
    check("the margin of plsda() with two classes: with one component a ceiling where most curves are flat, with two none", one[0] > 20 && one[1] > one[2] / 2 && more[0] === 1 && more[1] === 0, `${one} | ${more}`);
  }
  // The two classifiers of trees: which number of predict() it is, and its name.
  for (const [name, options, number, words] of [["randomForestClassifier", { numTrees: 20 }, "probabilities", /share of the trees' votes.*probabilities of predict\(\)/], ["gradientBoostingClassifier", { numTrees: 5 }, "decision", /before the softmax \(decision of predict\(\)\).*not a probability/]]) {
    const fitted = await pw.pipeline(pw[name](options)).fit(strong);
    const said = await fitted.predict(strong);
    let right = true;
    for (const [k, classLabel] of fitted.classes.entries()) {
      const gateway = await pw.predictionGateway(fitted, { classLabel });
      right &&= words.test(gateway.scoreDefinition) && alike((await gateway.predict(strong)).values, said[number].filter((_, i) => i % fitted.classes.length === k));
    }
    check(`${name}(): its ${number} are explained, and scoreDefinition says so`, right);
  }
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
  await refused("a gateway, whose copy would forget that its number is the score of a class", () => pw.predictionGateway(gateway), "patworks:explain:UnfittedModel", "class-score", "pw.predictionGateway(gateway.model");
  await refused("labels of a conformal model, by the name of the model", () => pw.predictionGateway(conformal, { predictionType: "labels" }), "patworks:explain:ClassificationRequired", "this model is SplitConformalRegressor");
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
  await refused("no spectra", () => values(fitted, {}, test.take([])), "EMPTY");
  await refused("a prediction that is no number, by the name of the spectrum", () => values((d) => d.ids.map((_, i) => (i === 2 ? NaN : i))), "NON_FINITE patworks:explain:Prediction", test.ids[2]);
  await refused("rows of different length", () => values((d) => d.ids.map((_, i) => (i ? [1] : [1, 2]))), "SHAPE_MISMATCH patworks:explain:Prediction");
}
const ready = await pw.predictionGateway(fitted);
await called("predict() of a gateway", (d) => ready.predict(d), { data: test });

// A model that predicts spectra with gaps, one with a gap, and what each explaining function says of it: PATworks refuses it too.
const gapsTaken = await pw.pipeline(pw.pls({ components: 3, missingX: "em" })).fit(cal);
const gapped = new pw.Dataset({ ...test, X: test.X.map((v, k) => (k === 7 ? NaN : v)) });
const GAPS = ["NON_FINITE", test.ids[0], "needs them all", "also of a model that fills gaps", "pw.fittedImputer().fit(calibration)"];
{
  const filled = await (await pw.fittedImputer().fit(cal)).transform(gapped);
  const [{ values }, found] = [await (await pw.predictionGateway(gapsTaken)).predict(gapped), await pw.partialDependence(gapsTaken, filled, { feature: 35, grid: [0.5] })];
  check("a spectrum with a gap: predict() of the gateway takes it, and the others once it is filled as they say", values.every(Number.isFinite) && found.ice.flatMap((row) => Array.from(row)).every(Number.isFinite));
}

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
  // PATworks takes true and false as labels all the way, as 1 and 0.
  const strongOnes = (d) => Array.from({ length: d.rows }, (_, i) => d.X[i * d.cols + 100] > 0.5);
  const truth = strongOnes(test).map((v, i) => (i % 5 ? v : !v));
  const scoresOf = (model, reference, scoring) => pw.permutationImportance(model, test, { predictionType: "labels", variableGroups: [[100]], numRepeats: 3, scoring, reference }).then(({ baselineScore, permutedScores }) => [baselineScore, ...permutedScores[0]], (error) => [error.message]);
  for (const scoring of ["accuracy", "balancedAccuracy", "mcc"]) {
    const [logical, numbers] = [await scoresOf(strongOnes, truth, scoring), await scoresOf((d) => strongOnes(d).map(Number), truth.map(Number), scoring)];
    check(`true and false as labels: ${scoring} is that of 1 and 0`, logical[0] > 0 && logical[0] < 1 && alike(logical, numbers), `${logical} | ${numbers}`);
  }
  const [unassigned] = await scoresOf((d) => strongOnes(d).map((v, i) => (i === 1 ? null : v)), truth, "auto");
  check("... and a row of no class counts as wrong", unassigned === 15 / 20, String(unassigned));
  let given = null;
  await pw.permutationImportance(strongOnes, test, { predictionType: "labels", variableGroups: [[100]], numRepeats: 1, reference: truth, scoring: (y, p) => ((given = [y, p]), 1), direction: "maximize" });
  check("... and a scoring function of the caller's gets them as they are", given.every((labels) => labels.every((v) => typeof v === "boolean")));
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
  for (const [what, model, reference, other] of [["1 and 0", strongOnes, truth.map(Number), "1"], ["texts, with a row of no class,", (d) => strongOnes(d).map((v, i) => (i ? String(v) : null)), truth, '"']]) {
    await refused(`true and false beside ${what} as labels`, { variableGroups: [[0]], predictionType: "labels", reference }, ["INVALID_LABELS", "labels of one kind", `beside ${other}`, "patworks:metrics:InvalidLabels"], { model });
  }
  await refused("other wavelengths than those of the model, before the budget is looked at", { maxEvaluations: 1 }, ["AXIS_MISMATCH patworks:explain:FeatureWidth"], { data: test.window(400, 1000) });
  await refused("a gap in a spectrum, and what to do", { variableGroups: [[0]] }, GAPS, { data: gapped, model: gapsTaken });
  await refused("options of a gateway given again", { variableGroups: [[0]], response: 0 }, ["patworks:explain:GatewayOptions"], { model: again && (await pw.predictionGateway(fitted)) });
  await refused("labels asked of a gateway of numbers", { variableGroups: [[0]], predictionType: "labels" }, ["patworks:explain:GatewayOptions"], { model: await pw.predictionGateway(fitted) });
  await refused("a score that does not exist, and for which spectra", { variableGroups: [[0]], scoring: "syx", reference: test.y.map(() => 1) }, ["INVALID_SCORE patworks:explain:Metric", "the spectra as they are"]);
  await refused("no spectra", { variableGroups: [[0]] }, ["EMPTY"], { data: test.take([]) });
  await refused("an option of another name", { groups: [[0]] }, ["INVALID_OPTION", "variableGroups"]);
}
await called("permutationImportance()", (d) => pw.permutationImportance(fitted, d, { variableGroups: [[0, 1], { start: 1400, end: 1500 }], numRepeats: 2 }), { data: test });

// --------------------------------------------------------- permutationShapley

console.log("\npermutationShapley: PATworks' own tests\n");
/** The functions of those tests that are no linear model. */
const FUNCTIONS = {
  product: (x) => x[0] * x[1],
  "product and sine": (x) => x[0] * x[1] + Math.sin(x[2]),
  square: (x) => x[0] ** 2,
  large: (x) => 1e308 * (x[0] - x[1] + 0.5),
  "large sign": (x) => 1e308 * Math.sign(x.reduce((a, b) => a + b, 0) - 0.5),
};
const rowsOf = (d) => Array.from({ length: d.rows }, (_, i) => Array.from(d.X.subarray(i * d.cols, (i + 1) * d.cols)));
/** The largest gap between the parts of every row and its prediction minus the base. */
const unexplained = (found) => Math.max(...found.values.map((row, i) => Math.abs(found.baseValue + row.reduce((a, b) => a + b, 0) - found.prediction[i])));
for (const c of upstream.shapley) {
  const model = c.function ? (d) => rowsOf(d).map(FUNCTIONS[c.function]) : made(c);
  const run = async () => pw.permutationShapley(c.gateway ? await pw.predictionGateway(model, c.gateway) : model, datasetOf(c.X), datasetOf(c.background), c.options);
  if (c.error) {
    const error = await run().then(() => null, (e) => e);
    check(`${c.name}: refused, ${c.error}`, error?.details?.id === c.error, `${error?.details?.id}: ${error?.message}`);
    continue;
  }
  const found = await run();
  const gaps = [];
  for (const field of ["values", "standardDeviation"]) if (c[field]) gaps.push(apart(found[field].flatMap((row) => Array.from(row)), c[field].flat()));
  if (c.baseValue !== undefined) gaps.push(Math.abs(found.baseValue - c.baseValue));
  if (c.prediction) gaps.push(apart(found.prediction, c.prediction));
  within(c.name, Math.max(unexplained(found), ...gaps), c.tol ?? 0);
  if (c.predictionRows) check(`${c.name}: ${c.predictionRows} predictions`, found.work.predictionRows === c.predictionRows);
  if (c.repeatable) check(`${c.name}: a second run gives the same`, JSON.stringify(await run()) === JSON.stringify(found) && found.conditional === false && found.method === "empirical-interventional-group-permutation");
}

console.log("\npermutationShapley: SNV and PLS on beer, against an independent calculation\n");
const upTo = (d, n) => d.take(Array.from({ length: n }, (_, i) => i));
for (const c of reference.shapley) {
  const found = await pw.permutationShapley(fitted, upTo(test, c.queries), upTo(cal, c.background), { variableGroups: c.groups.map(listed), numPermutations: c.numPermutations, seed: c.seed });
  check(`${c.name}: the same orders`, JSON.stringify(found.groupOrders.map((order) => Array.from(order))) === JSON.stringify(c.groupOrders));
  const flat = (rows) => rows.flatMap((row) => Array.from(row));
  const gaps = [[[found.baseValue], [c.baseValue]], [found.prediction, c.prediction], [flat(found.values), c.values.flat()], [flat(found.standardDeviation), c.standardDeviation.flat()], [found.meanAbsoluteValue, c.meanAbsoluteValue]].map(([a, b]) => apart(a, b));
  within(`${c.name}: base, predictions, parts and standard deviations`, Math.max(...gaps), 1e-10);
  within(`${c.name}: the parts add up to the prediction`, unexplained(found), 1e-10);
}
{
  // The exact values, a weighted sum over all 32 coalitions: the mean over 512 random orders is within 5 standard errors of them.
  const c = reference.exact;
  const found = await pw.permutationShapley(fitted, upTo(test, c.queries), upTo(cal, c.background), { variableGroups: c.groups.map(listed), numPermutations: 512, maxEvaluations: 1e6 });
  const off = c.rows.flatMap(({ values }, i) => values.map((v, g) => Math.abs(found.values[i][g] - v) / (found.standardDeviation[i][g] / Math.sqrt(512))));
  within("512 orders: the exact Shapley values, in standard errors", Math.max(...off), 5);
}
{
  // PLS alone is linear: the part of a band is what its coefficients make of the spectrum minus the mean background, whatever the order. (A test of PATworks, on 20 bands of the same study.)
  const linear = await pw.pipeline(pw.pls({ components: 4 })).fit(cal);
  const groups = reference.shapley[0].groups;
  const found = await pw.permutationShapley(linear, test, cal, { variableGroups: groups.map(listed), numPermutations: 8 });
  const middle = Array.from({ length: cal.cols }, (_, j) => cal.ids.reduce((sum, _id, i) => sum + cal.X[i * cal.cols + j], 0) / cal.rows);
  const b = linear.coef;
  const wanted = test.ids.flatMap((_, i) => groups.map((group) => listed(group).reduce((sum, j) => sum + (test.X[i * test.cols + j] - middle[j]) * b[j], 0)));
  within("PLS without a step before it: x minus the mean background, times the coefficients", apart(found.values.flatMap((row) => Array.from(row)), wanted), 1e-9);
  within("... and no order differs from another", Math.max(...found.standardDeviation.flatMap((row) => Array.from(row))), 1e-9);
  within("... and the base is the mean reference value of the calibration", Math.abs(found.baseValue - cal.y.reduce((a, b) => a + b, 0) / cal.rows), 1e-9);
}

console.log("\npermutationShapley: what a caller sees\n");
{
  const bands = [{ start: 400, end: 1098 }, { start: 1100, end: 1698 }, { start: 1700, end: 2250 }];
  const [some, base] = [upTo(test, 3), upTo(cal, 10)];
  const events = [];
  const found = await pw.permutationShapley(fitted, some, base, { variableGroups: bands, numPermutations: 20, onProgress: (event) => events.push(event) });
  check("a report per batch of coalitions, up to all of them", events.every(({ stage, total }) => stage === "coalitions" && total === 3 * 20 * 2) && events.at(-1).done === 120 && events.length === Math.ceil(120 / 25), JSON.stringify(events));
  check("names, places and ids for a plot", found.groupNames.join() === "group_1,group_2,group_3" && found.groupRanges[2].start === 1700 && alike(found.ids, some.ids) && alike(found.backgroundIds, base.ids) && found.responseUnit === beer.responseUnit && found.values.length === 3 && found.values[0].length === 3);
  check("the work: predictions asked for, and in how many calls", found.work.predictionRows === 10 + 3 + 120 * 10 && found.work.predictionCalls === 2 + events.length && found.work.fits === 0, JSON.stringify(found.work));
  check("a result is plain data", JSON.stringify(structuredClone(found)) === JSON.stringify(found));
  const again = await pw.permutationShapley(await pw.predictionGateway(fitted), some, base, { variableGroups: bands, numPermutations: 20 });
  check("a gateway gives what its model gives, and every run the same", JSON.stringify(again) === JSON.stringify(found));
  const stopped = await pw.permutationShapley(fitted, some, base, { variableGroups: bands, onProgress: async ({ done }) => { if (done >= 50) throw new Error("enough"); } }).catch((e) => e.message);
  check("an error in an onProgress that waits ends the run too", stopped === "enough", stopped);
  const whole = await pw.permutationShapley(fitted, some, base, { variableGroups: [{ start: 400, end: 2250 }], numPermutations: 2 });
  check("one group has the whole difference, without a coalition", unexplained(whole) < 1e-12 && whole.work.predictionRows === 13);
  const classed = inClasses([10, 12.5]);
  const classifier = await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(classed);
  const score = await pw.permutationShapley(classifier, classed.take([0, 1]), classed.take([2, 3, 4]), { classLabel: "alpha", variableGroups: [Array.from({ length: 15 }, (_, k) => k), Array.from({ length: 15 }, (_, k) => 15 + k)], numPermutations: 4 });
  const own = await (await pw.predictionGateway(classifier, { classLabel: "alpha" })).predict(classed.take([0, 1]));
  check("the score of a class: its parts add up", unexplained(score) < 1e-12 && alike(score.prediction, own.values) && score.provenance.classLabel === "alpha" && score.responseName === null);
  let seen = null;
  await pw.permutationShapley((d) => ((seen = d), d.ids.map(() => 1)), some, base, { variableGroups: bands, numPermutations: 1 });
  check("a function sees spectra, the axis and what each row is made of", seen.groups === null && seen.y.every(Number.isNaN) && seen.axisUnit === "nm" && /^T3 in C10 \(permutation 1, step 2\)$/.test(seen.ids.at(-1)), seen.ids.at(-1));

  const refused = async (what, options, words, { model = fitted, data = some, background = base } = {}) => {
    const text = await refusal(() => pw.permutationShapley(model, data, background, { variableGroups: bands, ...options }));
    check(`refused: ${what}`, words.every((word) => text.includes(word)), text);
  };
  await refused("every variable by itself, and what to do", { variableGroups: undefined }, ["TOO_LARGE patworks:explain:Limits", "926 groups of variables, at most 32", "variableGroups"]);
  await refused("all that is too much at once", { numPermutations: 513 }, ["40 spectra to explain, at most 32", "80 spectra in the background, at most 64", "513 permutations, at most 512"], { data: cal, background: new pw.Dataset({ ...cal, X: Float64Array.from([...cal.X, ...cal.X]), y: Float64Array.from([...cal.y, ...cal.y]), ids: [...cal.ids, ...cal.ids.map((id) => `${id}b`)], roles: [...cal.roles, ...cal.roles], sourceRows: [...cal.sourceRows, ...cal.sourceRows] }) });
  await refused("groups that leave variables out: how many and which first", { variableGroups: bands.slice(1) }, ["patworks:explain:GroupPartition", "350 of 926", "column 0 (400)"]);
  await refused("more predictions than allowed, and how they come about", { maxEvaluations: 100 }, ["TOO_LARGE patworks:explain:Budget", "3853 predictions", "3 spectra × 64 permutations × 2 steps × 10 spectra of the background", "allows 100"]);
  await refused("a background on another axis", {}, ["AXIS_MISMATCH patworks:explain:FeatureWidth", "the background has 301 variables, 400 to 1000 nm"], { background: base.window(400, 1000) });
  await refused("spectra on another axis than the model, before the budget is looked at", { variableGroups: [{ start: 400, end: 700 }, { start: 702, end: 1000 }], maxEvaluations: 1 }, ["AXIS_MISMATCH patworks:explain:FeatureWidth", "The model was fitted on 926 variables"], { data: some.window(400, 1000), background: base.window(400, 1000) });
  await refused("no background", {}, ["INVALID_OPTION", "background"], { background: null });
  await refused("a background without spectra", {}, ["EMPTY", "background"], { background: cal.take([]) });
  await refused("labels, and what to do", { variableGroups: [Array.from({ length: 30 }, (_, k) => k)] }, ["patworks:explain:ContinuousRequired", "classLabel"], { model: await pw.predictionGateway(classifier, { predictionType: "labels" }), data: classed.take([0]), background: classed.take([1]) });
  await refused("a classifier without a class", {}, ["patworks:explain:ClassRequired"], { model: classifier });
  for (const numPermutations of [0, 2.5]) await refused(`numPermutations ${numPermutations}`, { numPermutations }, ["INVALID_OPTION", "numPermutations"]);
  await refused("a gap in the background", {}, ["NON_FINITE", "the background", "C1"], { background: new pw.Dataset({ ...base, X: base.X.map((v, k) => (k === 7 ? NaN : v)) }) });
  await refused("a gap in a spectrum to explain, and what to do", {}, ["the spectra to explain", ...GAPS], { data: gapped.take([0]), model: gapsTaken });
  const infinite = await refusal(() => pw.permutationShapley(fitted, some, new pw.Dataset({ ...base, X: base.X.map((v, k) => (k === 7 ? Infinity : v)) }), { variableGroups: bands }));
  check("refused: a value that is infinite, which no imputer fills", infinite.startsWith("NON_FINITE") && !infinite.includes("fittedImputer"), infinite);
  await refused("a mixture that the model cannot take, by what it is made of", {}, ["NON_FINITE patworks:explain:Prediction", "T1 in C2 (permutation 1, step 1)"], { model: (d) => d.ids.map((id) => (id === "T1 in C2 (permutation 1, step 1)" ? NaN : 1)) });
  const byBatch = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `batch ${i % 4}`), groupName: "batch" });
  const centred = await pw.pipeline(pw.groupCenterStep(), pw.pls({ components: 2 })).fit(byBatch);
  await refused("a model that reads the batch of a sample, which a mixture does not have", {}, ["UNSUPPORTED_MODEL", "GroupCenter", "(dataset) => fitted.predict(...)"], { model: centred });
}
await called("permutationShapley()", (d) => pw.permutationShapley(fitted, d, upTo(cal, 4), { variableGroups: [{ start: 400, end: 1200 }, { start: 1202, end: 2250 }], numPermutations: 3 }), { data: upTo(test, 2) });

// --------------------------------------------------------- partialDependence

console.log("\npartialDependence: PATworks' own tests\n");
/** The lists of a result one after another. */
const flatOf = (rows) => rows.flatMap((row) => Array.from(row));
/** A case that must be refused: with its error, and before the model is asked where the case says so. */
async function refusedCase(c, run, calls) {
  const error = await run().then(() => null, (e) => e);
  check(`${c.name}: refused, ${c.error}`, error?.details?.id === c.error && (c.calls === undefined || calls() === c.calls), `${error?.details?.id}, ${calls()} calls: ${error?.message}`);
}
/** The largest gap between the fields of a result and those of a case, empty bins (NaN and null) as one number. */
const gapOf = (found, c, fields) => Math.max(...fields.filter((field) => c[field] !== undefined).map((field) => apart(...[found[field], c[field]].map((v) => (v[0]?.length === undefined ? Array.from(v) : flatOf(v)).map((x) => (Number.isNaN(x) || x === null ? 1e300 : x))))));
for (const c of upstream.dependence) {
  if (c.as === "scaled pls") {
    const data = datasetOf(c.X, c.y);
    const whole = await pw.pipeline(pw.standardScale(), pw.pls({ components: 2, scale: false })).fit(data);
    const { ice } = await pw.partialDependence(whole, data, c.options);
    const altered = await Promise.all(c.options.grid.map(async (value) => (await whole.predict(datasetOf(c.X.map((row) => [value, row[1]])))).values));
    within(c.name, Math.max(...altered.map((values, k) => apart(ice.map((row) => row[k]), values))), c.tol);
    continue;
  }
  let calls = 0;
  const inner = made(c);
  const model = c.as === "function" ? (d) => (calls++, inner(d)) : inner;
  const run = async () => pw.partialDependence(c.gateway ? await pw.predictionGateway(model, c.gateway) : model, datasetOf(c.X), c.options);
  if (c.error) {
    await refusedCase(c, run, () => calls);
    continue;
  }
  const found = await run();
  within(c.name, gapOf(found, c, ["grid", "ice", "partialDependence"]), c.tol ?? 0);
  if (c.predictionRows) check(`${c.name}: ${c.predictionRows} predictions`, found.work.predictionRows === c.predictionRows);
}

console.log("\npartialDependence: SNV and PLS on beer, against an independent calculation\n");
for (const c of reference.dependence) {
  const own = c.grid.length !== c.numGridPoints || c.numGridPoints === 4;
  const found = await pw.partialDependence(fitted, test, { feature: c.feature, ...(own ? { grid: c.grid } : { numGridPoints: c.numGridPoints }) });
  within(`${c.name}: the grid`, gapOf(found, c, ["grid"]), 1e-15);
  within(`${c.name}: every curve and their mean`, gapOf(found, c, ["ice", "partialDependence"]), 1e-10);
}
const plain = await pw.pipeline(pw.pls({ components: 4 })).fit(cal);
{
  // PLS alone is linear: every curve is a straight line with the coefficient as its slope, through the prediction of the spectrum itself.
  const own = (await plain.predict(test)).values;
  let worst = 0;
  for (const feature of [35, 400, 925]) {
    const { grid, ice, partialDependence } = await pw.partialDependence(plain, test, { feature, grid: [-1, 0, 0.5, 2] });
    const line = (from, base) => Array.from(grid, (value) => base + (value - from) * plain.coef[feature]);
    ice.forEach((curve, i) => (worst = Math.max(worst, apart(curve, line(test.X[i * test.cols + feature], own[i])))));
    const middle = test.ids.reduce((sum, _id, i) => sum + test.X[i * test.cols + feature], 0) / test.rows;
    worst = Math.max(worst, apart(partialDependence, line(middle, own.reduce((a, b) => a + b, 0) / test.rows)));
  }
  within("PLS without a step before it: lines with the slope of the coefficient", worst, 1e-9);
}

console.log("\npartialDependence: what a caller sees\n");
/** Beer in four batches, with a column about the samples. */
const inBatches = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `batch ${i % 4}`), groupName: "batch", samples: [{ name: "temperature", values: cal.ids.map((_, i) => 20 + (i % 5)), unit: "°C" }] });
const centred = await pw.pipeline(pw.groupCenterStep(), pw.pls({ components: 2 })).fit(inBatches);
/** What both effects refuse, by a function that calls one of them and the option that holds its values. */
async function refusedEffects(call, count, list) {
  const refused = async (what, options, words, { model = fitted, data = test, never = "none of this" } = {}) => {
    const text = await refusal(() => call(model, data, options));
    check(`refused: ${what}`, words.every((word) => text.includes(word)) && !text.includes(never), text);
  };
  await refused("a value that is not on the axis, looked for with indexOf(), and how to find the one near it", { feature: test.axis.indexOf(1401) }, ["got -1, which indexOf() gives for a value that is not on the axis", "within 2 nm of it: dataset.axis.findIndex((v) => Math.abs(v - 1326) <= 2)"]);
  const found = test.axis.findIndex((v) => Math.abs(v - 1401) <= 2);
  check("... which finds it", found >= 0 && Math.abs(test.axis[found] - 1401) <= 2, `column ${found}`);
  await refused("a second variable of one", { feature: 1 }, ["from 0 to 0; got 1. (patworks:explain:Feature)"], { model: (d) => d.ids.map(() => 1), data: datasetOf([[1], [2]]) });
  for (const feature of [926, -1, 1.5, "35", [35], null]) await refused(`feature ${JSON.stringify(feature)}`, { feature }, ["INVALID_OPTION patworks:explain:Feature", "from 0 to 925", "dataset.axis.indexOf(1326)"]);
  await refused("a variable of a band, with the band and what to do", { feature: 401, variableGroups: [[0, 1], { start: 1200, end: 1300 }] }, ["patworks:explain:GroupedFeature", "Column 401 (1202)", "group 2", "51 variables", "permutationImportance()"]);
  await refused("groups that overlap", { feature: 9, variableGroups: [[0, 1], [1]] }, ["patworks:explain:Groups", "in group 1 too"]);
  await refused(`${count} above 128`, { [count]: 129 }, ["TOO_LARGE patworks:explain:Limits", `${count} can be at most 128`]);
  for (const v of [0, 2.5, "3"]) await refused(`${count} ${JSON.stringify(v)}`, { [count]: v }, ["INVALID_OPTION", count]);
  for (const [values, word] of [[[0, 2, 1], "number 3 is 1, after 2"], [[0, 0, 9], "number 2 is 0, after 0"], [[0, NaN], "number 2 is NaN"], [["0", 9], 'number 1 is "0"'], [7, "got 7"], [Array.from({ length: 130 }, (_, k) => k), "got 130"]]) {
    await refused(`${list} ${JSON.stringify(values).slice(0, 20)}`, { [list]: values }, ["INVALID_OPTION patworks:explain:Grid", list, word]);
  }
  await refused("labels, and what to do", { feature: 0 }, ["patworks:explain:ContinuousRequired", "no curve", "classLabel"], { model: await pw.predictionGateway((d) => d.ids, { predictionType: "labels" }) });
  await refused("a budget that is no whole number", { maxEvaluations: 0.5 }, ["INVALID_OPTION patworks:explain:Budget"]);
  // What has nothing to do with the changed variable is not said to come with it.
  const never = "With the variable";
  await refused("other wavelengths than those of the model, before the budget is looked at", { maxEvaluations: 1 }, ["AXIS_MISMATCH patworks:explain:FeatureWidth"], { data: test.window(400, 1000), never });
  await refused("two responses and none chosen", {}, ["patworks:explain:TargetRequired: The model predicts 2 responses"], { model: (d) => new Float64Array(2 * d.rows), never });
  await refused("a prediction that is no number for a spectrum as it was measured", {}, [`patworks:explain:Prediction: The prediction of ${test.ids[4]} is NaN`], { model: (d) => d.ids.map((id) => (id === test.ids[4] ? NaN : 1)), never });
  await refused("a model that needs the batches, for spectra without", {}, ["INVALID_STEP: Provide one known group ID per row"], { model: centred, never });
  await refused("a gap in a spectrum, and what to do", {}, GAPS, { data: gapped, model: gapsTaken });
  await refused("no spectra", {}, ["EMPTY"], { data: test.take([]) });
  await refused("no dataset", {}, ["INVALID_OPTION", "dataset"], { data: test.X });
  await refused("a prediction that is no number, by the name of the spectrum and what was changed in it", {}, ["NON_FINITE patworks:explain:Prediction", ": With the variable at ", test.ids[4]], { model: (d) => d.ids.map((id, i) => (id === test.ids[4] && d.X[i * d.cols] !== test.X[4 * test.cols] ? NaN : 1)) });
  await refused("an onProgress that is no function", { onProgress: true }, ["INVALID_OPTION", "onProgress"]);
  await refused("a seed, as nothing is drawn", { seed: 1 }, ["INVALID_OPTION", "seed"]);
}
/** What holds for the results of both effects. */
async function effectHolds(call, options, reports) {
  const events = [];
  const found = await call(fitted, test, { ...options, onProgress: (event) => events.push(event) });
  check("a report per call of the model, with what is done and what there is", JSON.stringify(events) === JSON.stringify(reports), JSON.stringify(events));
  check("the variable, its place and the ids for a plot", found.feature === 35 && found.axisValue === beer.axis[35] && found.axisUnit === "nm" && found.axisName === beer.axisName && alike(found.ids, test.ids) && found.responseName === beer.responseName && found.responseUnit === beer.responseUnit);
  check("a result is plain data", JSON.stringify(structuredClone(found)) === JSON.stringify(found));
  check("a gateway gives what its model gives", JSON.stringify(await call(await pw.predictionGateway(fitted), test, options)) === JSON.stringify(found));
  const stopped = await call(fitted, test, { ...options, onProgress: async () => { throw new Error("enough"); } }).catch((e) => e.message);
  check("an error in an onProgress that waits ends the run", stopped === "enough", stopped);
  let seen = null;
  await call((d) => ((seen = d), d.ids.map(() => 1)), new pw.Dataset({ ...inBatches, classes: inBatches.groups, className: "batch" }), options);
  check("a function sees no reference values and no classes, but the batch and the columns of each sample", seen.classes === null && seen.y.every(Number.isNaN) && alike(seen.groups, inBatches.groups) && alike(seen.column("temperature").values, inBatches.column("temperature").values) && alike(seen.ids, cal.ids));
  return found;
}
{
  const call = pw.partialDependence;
  const found = await effectHolds(call, { feature: 35, numGridPoints: 4 }, [1, 2, 3, 4].map((done) => ({ stage: "grid", done, total: 4 })));
  check("the work: a call per value, a prediction per spectrum in it", found.work.predictionRows === 80 && found.work.predictionCalls === 4 && found.work.fits === 0 && found.referenceCount === 20, JSON.stringify(found.work));
  const ownBatch = await call(centred, inBatches, { feature: 35, grid: [0.5] });
  const byHand = new pw.Dataset({ ...inBatches, X: inBatches.X.map((v, k) => (k % cal.cols === 35 ? 0.5 : v)) });
  check("a model that reads the batch of a sample: with its own batch", alike(ownBatch.ice.map((row) => row[0]), (await centred.predict(byHand)).values));
  const classed = inClasses([10, 12.5]);
  const classifier = await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(classed);
  const score = await call(classifier, classed, { classLabel: "alpha", feature: 3, grid: [classed.X[3]] });
  const own = await (await pw.predictionGateway(classifier, { classLabel: "alpha" })).predict(classed);
  check("the score of a class; a spectrum that has the value keeps its score", score.ice[0][0] === own.values[0] && score.provenance.classLabel === "alpha" && score.responseName === null);
  const same = await Promise.all([[[35], [1, 2]], [[1, 2]], []].map((variableGroups) => call(fitted, test, { feature: 35, numGridPoints: 4, variableGroups })));
  check("a variable in a group of its own, or in none", same.every((other) => JSON.stringify(other) === JSON.stringify(found)));
  await refusedEffects(call, "numGridPoints", "grid");
  const text = await refusal(() => call(fitted, test, { maxEvaluations: 299 }));
  check("refused: more predictions than allowed, and how they come about", ["TOO_LARGE patworks:explain:Budget", "300 predictions", "20 spectra with 15 values", "allows 299", "numGridPoints"].every((word) => text.includes(word)), text);
  // A model that refuses a changed copy is asked once for the spectra as measured, but never for more than allowed.
  const asked = async (maxEvaluations) => {
    let rows = 0;
    const said = await refusal(() => call((d) => ((rows += d.rows), d.ids.map(() => NaN)), test, { grid: [0.5], maxEvaluations }));
    return [rows, said.includes("With the variable at 0.5")].join();
  };
  check("a refused copy costs one more question at most, and none beyond maxEvaluations", (await asked(40)) === "40,false" && (await asked(39)) === "20,true", `${await asked(40)} | ${await asked(39)}`);
}
await called("partialDependence()", (d) => pw.partialDependence(fitted, d, { feature: 35, grid: [0.4, 0.6] }), { data: test });

// --------------------------------------------------- accumulatedLocalEffects

console.log("\naccumulatedLocalEffects: PATworks' own tests\n");
const CURVE = ["edges", "binCenters", "binCounts", "localDifferences", "effects", "segment"];
for (const c of upstream.effects) {
  let calls = 0;
  const inner = c.function ? (d) => rowsOf(d).map(FUNCTIONS[c.function]) : made(c);
  const model = typeof inner === "function" ? (d) => (calls++, inner(d)) : inner;
  const run = async () => pw.accumulatedLocalEffects(c.gateway ? await pw.predictionGateway(model, c.gateway) : model, datasetOf(c.X), c.options);
  if (c.error) {
    await refusedCase(c, run, () => calls);
    continue;
  }
  const found = await run();
  if (c.holds) {
    const { edges, binCounts, effects } = found;
    check(`${c.name}: ${c.holds}`, edges.every((v, k) => k === 0 || v > edges[k - 1]) && binCounts.reduce((a, b) => a + b, 0) === c.X.length && effects.every((v, k) => binCounts[k] === 0 || Number.isFinite(v)));
    continue;
  }
  within(c.name, gapOf(found, c, CURVE), c.tol ?? 0);
  for (const field of ["hasGaps", "constantFeature"]) if (c[field] !== undefined) check(`${c.name}: ${field}`, found[field] === c[field]);
  if (c.predictionRows) check(`${c.name}: ${c.predictionRows} predictions`, found.work.predictionRows === c.predictionRows);
  if (c.calls !== undefined) check(`${c.name}: ${c.calls} calls`, calls === c.calls && found.work.predictionRows === 0);
}

console.log("\naccumulatedLocalEffects: SNV and PLS on beer, against an independent calculation\n");
for (const c of reference.effects) {
  const found = await pw.accumulatedLocalEffects(fitted, cal, { feature: c.feature, ...(c.ownEdges ? { edges: c.edges } : { numBins: c.numBins }) });
  within(`${c.name}: edges and middles of the bins`, gapOf(found, c, ["edges", "binCenters"]), 1e-15);
  within(`${c.name}: counts and segments`, gapOf(found, c, ["binCounts", "segment"]), 0);
  within(`${c.name}: changes and effects`, gapOf(found, c, ["localDifferences", "effects"]), 1e-10);
  check(`${c.name}: ${c.binCounts.includes(0) ? "" : "no "}empty bins are said`, found.hasGaps === c.binCounts.includes(0));
}
{
  // PLS alone is linear: a straight line with the coefficient as its slope and mean 0 over the spectra, whatever the bins.
  let worst = 0;
  for (const [feature, options] of [[35, {}], [400, { numBins: 3 }], [925, { numBins: 40 }]]) {
    const { binCenters, binCounts, effects } = await pw.accumulatedLocalEffects(plain, cal, { feature, ...options });
    const middle = binCenters.reduce((sum, v, k) => sum + v * binCounts[k], 0) / cal.rows;
    worst = Math.max(worst, apart(effects, binCenters.map((v) => (v - middle) * plain.coef[feature])));
  }
  within("PLS without a step before it: a line with the slope of the coefficient", worst, 1e-9);
}

console.log("\naccumulatedLocalEffects: what a caller sees\n");
{
  const call = pw.accumulatedLocalEffects;
  const found = await effectHolds(call, { feature: 35, numBins: 4 }, [1, 2].map((done) => ({ stage: "edges", done, total: 2 })));
  check("the work: two calls, a prediction per spectrum in each", found.work.predictionRows === 40 && found.work.predictionCalls === 2 && found.work.fits === 0 && found.binCounts.length === 4, JSON.stringify(found.work));
  // The spectra that the model is asked for: each at the edges of its own bin, and else as it was.
  const asked = [];
  await call((d) => (asked.push(d.X.slice()), d.ids.map(() => 1)), test, { feature: 35, numBins: 4 });
  const [low, high] = asked;
  const inBin = test.ids.every((_, i) => {
    const at = i * test.cols + 35;
    const k = found.edges.indexOf(low[at]);
    return k >= 0 && high[at] === found.edges[k + 1] && low[at] <= test.X[at] && (test.X[at] < high[at] || (k === 3 && test.X[at] === high[at]));
  });
  check("every spectrum is asked for at the edges of its own bin, and is as measured elsewhere", inBin && asked.length === 2 && asked.every((X) => X.every((v, k) => k % test.cols === 35 || v === test.X[k])));
  // 17 of 91 spectra have one value, from where the edge at 0.7 of them falls: in rounded numbers that is just before it, and an empty bin more.
  const tied = await call((d) => Array.from(d.X), datasetOf(Array.from({ length: 91 }, (_, k) => [k < 80 ? Math.min(k, 63) : k])));
  check("many spectra with one value make no empty bin", !tied.hasGaps && tied.binCounts.length === 9, tied.binCounts.join());
  // 101 different values in 20 bins: every edge is a value of a spectrum. In rounded numbers (PATworks: 1 + 100 * 0.55) one lies just above it, and that spectrum falls into the bin before.
  const even = await call((d) => Array.from(d.X), datasetOf(Array.from({ length: 101 }, (_, i) => [i / 7])), { numBins: 20 });
  check("an edge at the value of a spectrum is that value: 5 spectra in each of 20 bins, and the last one", even.binCounts.join() === `${"5,".repeat(19)}6` && even.edges.every((v, k) => v === (5 * k) / 7), even.binCounts.join());
  const ownBatch = await call(centred, inBatches, { feature: 35, numBins: 1 });
  const at = async (value) => (await centred.predict(new pw.Dataset({ ...inBatches, X: inBatches.X.map((v, k) => (k % cal.cols === 35 ? value : v)) }))).values;
  const [from, to] = [await at(ownBatch.edges[0]), await at(ownBatch.edges[1])];
  within("a model that reads the batch of a sample: with its own batch", Math.abs(ownBatch.localDifferences[0] - to.reduce((sum, v, i) => sum + v - from[i], 0) / cal.rows), 1e-12);
  await refusedEffects(call, "numBins", "edges");
  const refused = async (what, options, words) => {
    const text = await refusal(() => call(fitted, test, options));
    check(`refused: ${what}`, words.every((word) => text.includes(word)), text);
  };
  await refused("edges that leave a value out, with the values", { feature: 35, edges: [0.5, 9] }, ["patworks:explain:Grid", "the values go from 0.4", "the edges from 0.5 to 9"]);
  await refused("one edge", { edges: [1] }, ["patworks:explain:Grid", "2 to 129 numbers", "got 1"]);
  await refused("more predictions than allowed, and how they come about", { maxEvaluations: 39 }, ["TOO_LARGE patworks:explain:Budget", "40 predictions", "both edges of its bin", "allows 39"]);
}
await called("accumulatedLocalEffects()", (d) => pw.accumulatedLocalEffects(fitted, d, { feature: 35, numBins: 3 }), { data: test });

// ------------------------------------- every model and step of the contract

/** The data of check_contract.mjs: 36 rows of 40 variables, 6 groups, 2 classes. */
const small = json("tools/fixtures/contract_data.json");
const study = new pw.Dataset({ ...datasetOf(small.X, small.y), axis: Float64Array.from(small.axis), groups: small.y.map((_, i) => `g${Math.floor(i / 6)}`), groupName: "GroupLabels", classes: small.y.map((_, i) => (i % 2 ? "b" : "a")), className: "class",
  samples: [{ name: "SampleID", values: small.y.map((_, i) => `S${Math.floor(i / 3)}`) }, { name: "Temperature", values: small.y.map((_, i) => 20 + 10 * (i % 3)) }, { name: "factor", values: small.y.map((_, i) => 1 + (i % 4) / 10) }] });
const quarters = [0, 1, 2, 3].map((k) => listed([10 * k, 10 * (k + 1)]));

/** All five functions on a fitted model: of each true when it gives what it must, else how it is refused or what is wrong. */
async function allFive(model) {
  const options = model.classes?.length ? { classLabel: model.classes[0] } : {};
  const predicted = await model.predict(study);
  const gateway = await pw.predictionGateway(model, options).catch(() => null);
  const values = gateway && (await gateway.predict(study)).values;
  const [feature, rows] = [7, study.rows];
  const runs = {
    // The numbers of a regression model are its own predictions (of oneClassSvm() its labels, 1 and -1); the scores of the classifiers are compared above.
    predictionGateway: async () => alike((await (await pw.predictionGateway(model, options)).predict(study)).values, model.classes?.length ? values : (predicted.values ?? predicted.concentrations?.X ?? predicted.labels)) && values.every(Number.isFinite),
    // Scored against the predictions themselves, the spectra as they are have no error, and a shuffle has none or some.
    permutationImportance: async () => {
      const { baselineScore, meanImportance } = await pw.permutationImportance(model, study, { ...options, reference: values, variableGroups: quarters, numRepeats: 2 });
      return baselineScore === 0 && meanImportance.every((v) => v >= 0) && meanImportance.some((v) => v > 0);
    },
    permutationShapley: async () => {
      const found = await pw.permutationShapley(model, study.take([0, 13]), study.take([5, 20, 33]), { ...options, variableGroups: quarters, numPermutations: 3 });
      return alike(found.prediction, [values[0], values[13]]) && unexplained(found) <= 1e-12 * Math.max(1, ...values.map(Math.abs)) && found.values.some((row) => row.some((v) => v !== 0));
    },
    // At the value that a spectrum has, its curve is at its prediction.
    partialDependence: async () => {
      const { ice, partialDependence } = await pw.partialDependence(model, study, { ...options, feature, grid: [study.X[feature]] });
      return ice[0][0] === values[0] && Number.isFinite(partialDependence[0]);
    },
    accumulatedLocalEffects: async () => {
      const { effects, binCounts, hasGaps } = await pw.accumulatedLocalEffects(model, study, { ...options, feature, numBins: 4 });
      return !hasGaps && Math.abs(effects.reduce((sum, v, k) => sum + v * binCounts[k], 0)) <= 1e-12 * rows * Math.max(1, ...values.map(Math.abs));
    },
  };
  const found = {};
  for (const [name, run] of Object.entries(runs)) found[name] = await run().then((good) => good || "another result", (error) => `${error.code ?? error.name}${error.details?.id ? ` ${error.details.id}` : ""}`);
  return found;
}
/** `template` fitted on the study; null, with the check failed, for a model or step of a family that is not told apart here and needs more than its defaults. */
async function fittedOn(name, template) {
  try {
    return await template.fit(study);
  } catch (error) {
    check(`${name}: is fitted as it is written here (its options go into check_explain.mjs)`, false, `${error.code}: ${error.message}`);
    return null;
  }
}
/** Say how the five took a model, against `refused`: the functions that must refuse it, each with the code. `why`, when it is not the model that they refuse. */
function told(name, found, refused = {}, why = "") {
  const wrong = Object.entries(found).filter(([f, how]) => how !== (refused[f] ?? true));
  const no = Object.keys(refused);
  check(`${name}: ${no.length === 5 ? `refused by all five, ${refused[no[0]]}` : no.length ? `all but ${no.join(" and ")}${why || ", which refuses it"} (${refused[no[0]]})` : "all five"}`, !wrong.length, JSON.stringify(Object.fromEntries(wrong)));
}

console.log("\nEvery model of the contract through all five functions\n");
{
  const mixture = { pureSpectra: small.pure, component: 0 };
  const models = {
    pls: pw.pls({ components: 2 }), "pls(em)": pw.pls({ components: 2, missingX: "em" }), "pls(simpls)": pw.pls({ components: 2, algorithm: "simpls" }), "pls(dspls)": pw.pls({ components: 2, algorithm: "dspls" }), pcr: pw.pcr({ components: 2 }), mlr: pw.mlr(),
    plsda: pw.plsda({ components: 2 }), "plsda(em)": pw.plsda({ components: 2, missingX: "em" }), simca: pw.simca({ components: 2 }), knn: pw.knn({ neighbors: 3 }), discriminantAnalysis: pw.discriminantAnalysis({ regularization: 0.5 }),
    knnRegression: pw.knnRegression({ neighbors: 3 }), cls: pw.cls({ algorithm: "ls" }), pacls: pw.pacls(), "cls(library)": pw.cls({ ...mixture, algorithm: "ls" }), "pacls(library)": pw.pacls(mixture),
    huberPls: pw.huberPls({ components: 2 }), kernelPls: pw.kernelPls({ components: 2 }), lwpls: pw.locallyWeightedPls({ components: 2, numNeighbors: 12 }), lssvm: pw.lssvm(), sport: pw.sport({ views: [[pw.snv()], []], components: [1, 1] }),
  };
  // Of the later families each with its defaults (PredictorEnvelope, RobustPLS and so on) and what it cannot do without: NPLS reads a row as 8 x 5.
  const needed = { NPLS: { featureShape: [8, 5] } };
  const later = Object.keys(MODELS).filter((op) => declaredModel({ op }).module === "more");
  for (const op of later) models[op] = { op, version: 1, ...needed[op] };
  const seen = new Set(["PredictionEnsemble"]);
  for (const [name, step] of Object.entries(models)) {
    seen.add(step.op);
    const fitted = await fittedOn(name, pw.pipeline(step));
    if (!fitted) continue;
    told(name, await allFive(fitted));
    if (fitted.classes?.length) {
      const { baselineScore } = await pw.permutationImportance(fitted, study, { predictionType: "labels", variableGroups: quarters, numRepeats: 1 });
      const { labels } = await fitted.predict(study);
      check("... and its labels, by the share that is right", baselineScore === labels.filter((label, i) => label === study.classes[i]).length / study.rows);
    }
    fitted.dispose();
  }
  check(`these are all ${Object.keys(MODELS).length} models of the contract, ${later.length} of them of later families, and the ensemble`, Object.keys(MODELS).every((op) => seen.has(op)), Object.keys(MODELS).filter((op) => !seen.has(op)).join());
  const pls = () => pw.pipeline(pw.snv(), pw.pls({ components: 2 }));
  const one = await pls().fit(study);
  told("predictionEnsemble", await allFive(await pw.predictionEnsemble([pls(), pw.pipeline(pw.pcr({ components: 2 }))]).fit(study)));
  told("splitConformal", await allFive(await pw.splitConformal(pls(), { coverage: 0.8 }).fit(study)));
  told("biasCorrected", await allFive(await pw.biasCorrected(one).fit(study)));
  const parts = (d) => ({ low: d.window(d.axis[0], d.axis[19]), high: d.window(d.axis[20], d.axis[39]) });
  const blocks = await pw.multiBlockRegressor().fit(parts(study));
  const five = [() => pw.predictionGateway(blocks), () => pw.permutationImportance(blocks, study), () => pw.permutationShapley(blocks, study.take([0]), study, { variableGroups: quarters }), () => pw.partialDependence(blocks, study), () => pw.accumulatedLocalEffects(blocks, study)];
  const said = [];
  for (const run of five) said.push(await refusal(run));
  check("a model of several blocks: refused by all five, with the function that makes the blocks", said.every((text) => text.startsWith("UNSUPPORTED_MODEL") && text.includes("function that makes the blocks")), said.join(" | "));
  told("a model behind a transfer", await allFive((await pw.directStandardization().fit({ primary: study, secondary: study })).withModel(one)));
}

console.log("\nEvery step of the contract before pls(), through all five functions\n");
{
  const held = await pw.pipeline(pw.pls({ components: 2 })).fit(study);
  const between = (start, end) => ({ start, end });
  /** Options of the steps that do nothing here, or cannot be made, with their defaults; and the variants that the contract tells apart. */
  const OPTIONS = {
    SavGol: [{ window: 7, polyOrder: 2 }, { window: 5, polyOrder: 2, dimension: 1 }],
    ModifiedSincFilter: [{ window: 9 }, { window: 9, dimension: 1 }],
    IntensityConverter: [{ inputUnit: "transmittance", outputUnit: "absorbance" }], RangeSelector: [between(1050, 1300)], IndexSelector: [{ features: [2, 5, 7, 8, 11, 25] }], BandNormalizer: [between(1050, 1150)], PeakNormalizer: [{ point: 1120 }],
    GaussianSmoother: [{ sigma: 15 }], LOWESSSmoother: [{ span: 0.3 }], PSplineSmoother: [{ numKnots: 12 }], BEADS: [{ cutoff: 0.05, maxIterations: 5 }], BackgroundFit: [{ background: small.pure[0] }], VSN: [{ numCouples: 20, numIterations: 30 }],
    SpectralBandFeatures: [{ bands: [[1050, 1150], [1200, 1300]] }], EISC: [{}, { constituentSpectra: small.pure }], EPO: [{ xExternal: small.external }], GLSW: [{ xExternal: small.external }, { mode: "grouped" }], GroupCenter: [{ mode: "within" }, { mode: "centroid" }, { mode: "within", groupField: "SampleID" }, { mode: "centroid", groupField: "SampleID" }], MetadataFunctionTransformer: [{ func: "scaleByFactor", metadataFields: ["factor"] }, { func: (x) => x }],
    IntervalPLSSelector: [{ width: 10, components: 2 }], CARSSelector: [{ numIterations: 8, numComponents: 2 }], MCUVESelector: [{ numResamples: 20, numComponents: 2 }], SPASelector: [{ numVariables: 6 }], CovSelSelector: [{ topK: 6 }], PCA: [{ numComponents: 4 }],
    ColumnTransformer: [{ branches: pw.columnTransformer([["low", pw.snv(), between(1050, 1150)], ["high", pw.meanCenter(), between(1200, 1300)]]).branches }],
    FeatureUnion: [{ branches: pw.featureUnion([["spectra", pw.snv()], ["scores", pw.pca({ numComponents: 3 })]]).branches }, { branches: pw.featureUnion([["all", "passthrough"], ["batches", pw.groupCenterStep()]]).branches }],
    PiecewiseSpectralRegistration: [{ anchorWindows: [[1040, 1190], [1210, 1360]], maxShift: 60, reference: Array.from(study.axis, (v) => Math.exp(-(((v - 1110) / 40) ** 2)) + Math.exp(-(((v - 1290) / 40) ** 2))) }],
    XAxisInterpolator: [{ commonXAxis: listed([0, 30]).map((k) => 1005 + 12 * k) }],
    VIPSelector: [pw.vipSelector(held, { threshold: 0.5 })], SRSelector: [pw.srSelector(held, { threshold: 0.0001 })],
  };
  const functions = ["predictionGateway", "permutationImportance", "permutationShapley", "partialDependence", "accumulatedLocalEffects"];
  /** Steps with a limit of their own that a mixed spectrum can miss: OPLEC a path length above 0, the place of a peak that there is one highest value. */
  const CANNOT = { OPLEC: { permutationImportance: "NON_FINITE_OUTPUT" }, SpectralBandFeatures: Object.fromEntries(["permutationImportance", "permutationShapley"].map((f) => [f, "TRANSFORM_FAILED patworks:preprocessing:BandPeak"])) };
  /** A step that these spectra do not suit: four of them have one band, and it needs two in each (tools/check_columns.mjs explains one that has them). */
  const UNFIT = { PiecewiseSpectralRegistration: "UNRESOLVED_ANCHOR patworks:adaptation:UnresolvedAnchor" };
  let count = 0;
  for (const op of Object.keys(STEPS)) {
    if (UNFIT[op]) {
      const said = await refusal(() => pw.pipeline({ version: 1, ...OPTIONS[op][0], op }, pw.pls({ components: 2 })).fit(study));
      check(`${op}: refuses these spectra by name`, said.startsWith(UNFIT[op]) && said.includes(study.ids[0]), said);
      count++;
      continue;
    }
    for (const options of OPTIONS[op] ?? [{}]) {
      const step = { version: 1, ...options, op };
      const { mixesRows, rows, columns, columnsAt } = declared(step);
      const said = Object.entries(options).filter(([key, value]) => ["dimension", "mode", "groupField", "metadataFields"].includes(key) && value !== undefined).map(([key, value]) => `${key}: ${value}`);
      const refused = mixesRows ? functions : rows.some(({ at }) => at !== "fit") || (columns.length && columnsAt !== "fit") ? ["permutationShapley"] : [];
      count++;
      const fitted = await fittedOn(op, pw.pipeline(step, pw.pls({ components: 2 })));
      if (!fitted) continue;
      told(`${op}${said.length ? ` (${said.join(", ")})` : ""}`, await allFive(fitted), CANNOT[op] ?? Object.fromEntries(refused.map((f) => [f, "UNSUPPORTED_MODEL"])), CANNOT[op] && ": the step cannot take a spectrum put together from two");
      if (!CANNOT[op]) continue;
      const text = await refusal(() => pw.permutationImportance(fitted, study, { variableGroups: quarters, numRepeats: 2 }));
      if (op === "SpectralBandFeatures") {
        const variableGroups = [0, 1].map((k) => listed([20 * k, 20 * (k + 1)])); // each of its bands within one of them
        const [importance, shapley] = [await pw.permutationImportance(fitted, study, { variableGroups, numRepeats: 5 }), await pw.permutationShapley(fitted, study.take([0, 13]), study.take([5, 20, 33]), { variableGroups, numPermutations: 3 })];
        check("... groups that do not cut its bands are taken by both", importance.meanImportance.every(Number.isFinite) && unexplained(shapley) <= 1e-10);
      }
      check("... and the message says which variables are those of another spectrum", /: With group_\d shuffled \(repeat [12]\): /.test(text), text);
    }
  }
  console.log(`    ${count} steps in ${Object.keys(STEPS).length} kinds`);
}

finish("Checks of the explanations passed.");
