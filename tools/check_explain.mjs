#!/usr/bin/env node
// Explaining a fitted model (pw.predictionGateway(); web/explain.js) through
// the public API.
//
//   node tools/check_explain.mjs
//
// The numbers and refusals that PATworks' own tests state
// (explain_patworks.json, tools/extract_explain_fixtures.py; their
// tolerances). The score of a class against the limits, distances, votes and
// centroids that independent NumPy calculations gave for the same models
// (classifiers_reference.json, plsda_reference.json; the limits are those of
// check_classifiers.mjs and check_plsda.mjs for the same numbers). Then what a caller sees:
// every kind of fitted model is taken, and what cannot be explained is refused
// with what to do.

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
const ascending = (list) => [...new Set(list)].sort();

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

finish("Checks of the explanations passed.");
