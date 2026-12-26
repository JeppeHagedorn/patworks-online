#!/usr/bin/env node
// Random forests (pw.randomForestRegressor(), pw.randomForestClassifier();
// crates/patworks-core/src/trees in the engine's third module, web/trees.js)
// through the public API.
//
//   node tools/check_trees.mjs
//
// The numbers against what PATworks' own tests state (trees_patworks.json,
// tools/extract_trees_fixtures.py; their tolerances) and against forests made
// in NumPy from the same random numbers (trees_reference.json,
// tools/make_trees_reference.py). The trees themselves, node by node, equal
// splits and the level of scikit-learn's error are compared in
// crates/patworks-core/tests/trees.rs. Then what every model of a pipeline must
// do (tools/family_checks.mjs), what a fitted forest gives, its progress and
// stop, and what is said of bad options and of forests without out-of-bag
// results.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, model } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const { patworksCommit, cases } = json(`${fixtures}trees_patworks.json`);
const reference = json(`${fixtures}trees_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const [cal, test] = [beer.role("calibration"), beer.role("test")];
const datasetOf = (X, { y = Array(X.length).fill(NaN), classes = null } = {}) => {
  const [rows, cols] = [X.length, X[0].length];
  return new pw.Dataset({ name: "small", axis: Float64Array.from({ length: cols }, (_, j) => j), axisName: "variable", axisUnit: "index", X: Float64Array.from(X.flat()), y: Float64Array.from(y), ids: X.map((_, i) => `r${i}`), roles: Array(rows).fill("calibration"), sourceRows: X.map((_, i) => i), classes, ...(classes ? { className: "class" } : {}) });
};
const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => (Number.isNaN(v) !== (b[i] === null || Number.isNaN(b[i])) ? Infinity : Number.isNaN(v) ? worst : Math.max(worst, Math.abs(v - b[i]))), 0) : Infinity);
const same = (a, b) => JSON.stringify(Array.from(a)) === JSON.stringify(Array.from(b));
const top = (values) => values.indexOf(Math.max(...values));
const rms = (errors) => Math.sqrt(errors.reduce((sum, e) => sum + e * e, 0) / errors.length);
/** What a tree says of a row, by its lists: `width` numbers. */
const said = (tree, row, width = 1) => {
  let node = 0;
  while (tree.variable[node] >= 0) node = row[tree.variable[node]] <= tree.threshold[node] ? tree.left[node] : tree.right[node];
  return tree.value.slice(node * width, (node + 1) * width);
};
/** The means over the trees that left a row out, by the definition: rows of `width` numbers, NaN where there is none. */
const outOfBag = (fitted, X, width = 1) => {
  const [trees, drawn] = [fitted.trees(), fitted.inBag()];
  return X.flatMap((row, i) => {
    const those = trees.filter((_, t) => drawn[t][i] === 0).map((tree) => said(tree, row, width));
    return Array.from({ length: width }, (_, k) => those.reduce((sum, v) => sum + v[k], 0) / those.length);
  });
};
const forest = (options) => pw.pipeline(pw.randomForestRegressor(options));
const classForest = (options) => pw.pipeline(pw.randomForestClassifier(options));

console.log(`\nPATworks' own tests (${patworksCommit.slice(0, 7)})\n`);
{
  const { X, y, options, alsoWith, new: fresh, expect, name } = cases.steps;
  for (const more of [{}, alsoWith]) {
    const fitted = await forest({ ...options, ...more }).fit(datasetOf(X, { y }));
    check(`${name}${"numBins" in more ? ", every midpoint a cut" : ""}: exactly`, same((await fitted.predict(datasetOf(X))).values, y) && same((await fitted.predict(datasetOf(fresh))).values, expect.new));
    const { variable } = fitted.trees()[0];
    const used = variable.filter((v) => v >= 0);
    check(`${name}: ${expect.splits} splits, all on the variable with the steps`, used.length === expect.splits && used.every((v) => v === expect.variable), used.join());
  }
}
{
  const { X, y, outOfBag: own, seeds, importance, edges } = cases.response;
  const data = datasetOf(X, { y });
  const fitted = await forest(own.options).fit(data);
  check("every tree draws as many samples as there are", fitted.inBag().length === own.options.numTrees && fitted.inBag().every((drawn) => drawn.reduce((a, b) => a + b, 0) === X.length));
  const byHand = outOfBag(fitted, X);
  within("out-of-bag predictions are the means over the trees that left a sample out", apart(fitted.details.oobPredictions, byHand), own.tolerance);
  const errors = y.map((v, i) => v - byHand[i]).filter((e) => !Number.isNaN(e));
  within("the out-of-bag error is their root mean squared error", Math.abs(fitted.details.oobError - rms(errors)), own.tolerance);
  const training = (await fitted.predict(data)).values;
  check("it is larger than the error of calibration", fitted.details.oobError > rms(y.map((v, i) => v - training[i])));

  const [first, again, other] = await Promise.all([seeds.options[0], seeds.options[0], seeds.options[1]].map((o) => forest(o).fit(data)));
  const values = async (f) => (await f.predict(data)).values;
  check("one seed gives one forest, another seed another", same(await values(first), await values(again)) && !same(first.inBag().flatMap((v) => [...v]), other.inBag().flatMap((v) => [...v])));

  const important = (await forest(importance.options).fit(data)).details;
  check("both importances find the variable with the step", top(important.impurityImportance) === importance.top && top(important.oobPermutationImportance) === importance.top, `${important.impurityImportance} / ${important.oobPermutationImportance}`);
  const few = await forest(edges.options).fit(data);
  const cuts = few.binEdges();
  check("with 4 bins every threshold is one of the 3 edges of its variable", cuts.length === 5 && cuts.every((c) => c.length === 3) && few.trees().every((t) => t.variable.every((v, k) => v < 0 || cuts[v].includes(t.threshold[k]))));
}
{
  const { X, labels, outOfBag: own } = cases.classes;
  const data = datasetOf(X, { classes: labels });
  const [fitted, entropy] = await Promise.all(own.options.map((o) => classForest(o).fit(data)));
  const { labels: predicted, probabilities } = await fitted.predict(data);
  check("the classes in order; the calibration samples get their own, with entropy too", same(fitted.classes, ["a", "b", "c"]) && same(predicted, labels) && same((await entropy.predict(data)).labels, labels));
  const sums = labels.map((_, i) => probabilities[3 * i] + probabilities[3 * i + 1] + probabilities[3 * i + 2]);
  within("the class shares of a sample add up to one", apart(sums, sums.map(() => 1)), own.tolerance);
  within("out-of-bag shares are the means over the trees that left a sample out", apart(fitted.details.oobProbabilities, outOfBag(fitted, X, 3)), own.tolerance);
  check(`the out-of-bag error is below ${own.errorBelow}`, fitted.details.oobError < own.errorBelow, String(fitted.details.oobError));
}
for (const { options, error } of cases.refused) {
  const text = await refusal(() => pw.randomForestRegressor(options));
  check(`${JSON.stringify(options)} is refused (${error})`, text.startsWith("INVALID_OPTION") && text.includes("numPredictorsToSample") && text.includes(error), text);
}

console.log("\nForests made in NumPy from the same random numbers\n");
const scale = (values) => Math.max(1, ...values.filter(Number.isFinite).map(Math.abs));
const optionsOf = ({ minLeaf, mtry, maxSplits, criterion, classes, ...others }) => ({
  ...others,
  permutationImportance: true,
  ...(minLeaf === undefined ? {} : { minLeafSize: minLeaf }),
  ...(mtry === undefined ? {} : { numPredictorsToSample: mtry }),
  ...(maxSplits === undefined ? {} : { maxNumSplits: maxSplits }),
  ...(criterion === "entropy" ? { splitCriterion: criterion } : {}),
});
const kept = [];
for (const c of reference.forests.filter(({ options }) => !options.criterion)) {
  const [data, fresh] = c.data === "beer" ? [cal, test] : [datasetOf(c.X, { y: c.target }), datasetOf(c.new)];
  const fitted = await forest(optionsOf(c.options)).fit(data);
  const { details: d } = fitted;
  const near = (what, a, b) => within(`${c.name}: ${what}`, apart(a, b) / scale(b), 1e-9);
  check(`${c.name}: the same samples drawn, the same number of nodes`, same(fitted.inBag().map((v) => [...v]), c.inBag) && same(fitted.trees().map((t) => t.variable.length), c.nodes));
  near("predictions", (await fitted.predict(fresh)).values, c.predicted.flat());
  near("out-of-bag predictions", d.oobPredictions, c.oob.flat());
  near("impurity importance", d.impurityImportance, c.impurityImportance);
  if (c.permutationImportance) near("permutation importance", d.oobPermutationImportance, c.permutationImportance);
  if (c.oobError !== null) near("out-of-bag error and R²", [d.oobError, d.oobR2], [c.oobError, c.oobR2]);
  near("how far apart the trees are", (await fitted.diagnostics(fresh)).treeStd, c.treeStd);
  kept.push({ c, fitted });
}
for (const c of reference.forests.filter(({ options }) => options.criterion)) {
  const named = c.target.map((k) => ["high", "low", "middle"][k]);
  const [data, fresh] = c.data === "beer" ? [new pw.Dataset({ ...cal, classes: named, className: "class" }), test] : [datasetOf(c.X, { classes: named }), datasetOf(c.new)];
  const fitted = await classForest(optionsOf(c.options)).fit(data);
  const { details: d } = fitted;
  const near = (what, a, b) => within(`${c.name}: ${what}`, apart(a, b) / scale(b), 1e-9);
  check(`${c.name}: the same samples drawn, the same number of nodes`, same(fitted.inBag().map((v) => [...v]), c.inBag) && same(fitted.trees().map((t) => t.variable.length), c.nodes));
  const p = await fitted.predict(fresh);
  near("class shares", p.probabilities, c.predicted.flat());
  const largest = (row) => (row[0] === null ? null : fitted.classes[top(row)]);
  check(`${c.name}: the class is the first of the largest share, for new samples and out of bag`, same(p.labels, c.predicted.map(largest)) && same(d.oobLabels, c.oob.map(largest)));
  near("out-of-bag shares", d.oobProbabilities, c.oob.flat());
  near("impurity importance", d.impurityImportance, c.impurityImportance);
  near("permutation importance", d.oobPermutationImportance, c.permutationImportance);
  near("out-of-bag error", [d.oobError], [c.oobError]);
}

console.log("\nWhat a fitted forest gives\n");
{
  const fitted = await pw.pipeline(pw.snv(), pw.randomForestRegressor({ numTrees: 30, permutationImportance: true })).fit(cal);
  const d = await fitted.diagnostics(test);
  const { values } = await fitted.predict(test);
  const score = await pw.evaluate(test, await fitted.predict(test));
  check("diagnostics(): the predictions, residuals of the reference and the metrics of evaluate()", same(d.predictions, values) && d.residuals.every((r, i) => r === test.y[i] - values[i]) && d.metrics.rmse === score.rmse, `${d.metrics.rmse} ${score.rmse}`);
  const unknown = await fitted.diagnostics(new pw.Dataset({ ...test, y: new Float64Array(test.rows).fill(NaN) }));
  check("... without references: no metrics, and the trees' spread all the same", unknown.metrics === null && same(unknown.treeStd, d.treeStd));
  const none = await fitted.diagnostics(test.take([]));
  check("... and of no sample: nothing", none.ids.length === 0 && none.treeStd.length === 0 && none.metrics === null);
  const asked = await refusal(() => fitted.diagnostics());
  check("diagnostics() without samples says what it needs", asked.startsWith("INVALID_OPTION") && asked.includes("diagnostics(dataset)"), asked);
  check("the importances have a value for each wavelength of outputAxis", fitted.outputAxis.length === cal.cols && fitted.details.impurityImportance.length === cal.cols && fitted.details.oobPermutationImportance.length === cal.cols);
  check("details cannot be changed", Object.isFrozen(fitted.details));
  const without = await forest({ numTrees: 3 }).fit(cal);
  check("permutation importance is null unless asked for", without.details.oobPermutationImportance === null);
  fitted.dispose();
  for (const what of ["trees", "inBag", "binEdges"]) check(`${what}() after dispose() says that the model is gone`, (await refusal(() => fitted[what]())).startsWith("STALE_HANDLE"));
}

console.log("\nProgress and stop\n");
/** `make(options)`: a pipeline; `answer(fitted)`: its results to compare. */
async function watched(make, data, answer) {
  const events = [];
  const total = 100;
  // (A clock that goes on 40 ms at each look: what is told does not depend on the machine.)
  const { now } = performance;
  let clock = 0;
  performance.now = () => (clock += 40);
  const changed = new pw.Dataset({ ...data, X: Float64Array.from(data.X), y: Float64Array.from(data.y), classes: data.classes?.slice() });
  const coming = make({ numTrees: total }).fit(changed, { onProgress: async (event) => void events.push(event) });
  changed.X.fill(1);
  changed.y.fill(1);
  changed.classes?.reverse();
  const fitted = await coming.finally(() => (performance.now = now));
  const plain = await make({ numTrees: total }).fit(data);
  check("a watched fit gives the same forest, whatever happens to the data meanwhile", same(await answer(fitted), await answer(plain)));
  check(`onProgress is told every 100 ms and at the end how many of the trees are grown (${events.length} times)`, events.length === 34 && events.every(({ stage, done, total: of }, k) => stage === "trees" && of === total && done === Math.min(3 * (k + 1), total)), JSON.stringify(events.slice(-2)));
  const stop = new Error("enough");
  let calls = 0;
  const error = await make({ numTrees: 1e6 }).fit(data, { onProgress: () => { if (++calls === 2) throw stop; } }).then(() => null, (e) => e);
  check("an error thrown there stops the fit and reaches the caller as it is", error === stop && calls === 2, String(error));
  const text = await refusal(() => make({ numTrees: 2 }).fit(data, { onProgress: "log" }));
  check("onProgress that is no function is refused", text.startsWith("INVALID_OPTION") && text.includes("onProgress"), text);
  const other = await refusal(() => make({ numTrees: 2 }).fit(data, { progress: () => {} }));
  check("so is another option of fit()", other.startsWith("INVALID_OPTION") && other.includes("progress"), other);
}
await watched((o) => pw.pipeline(pw.snv(), pw.randomForestRegressor(o)), cal, async (fitted) => (await fitted.predict(test)).values);
const thirds = new pw.Dataset({ ...cal, classes: Array.from(cal.y, (v) => (v < 9 ? "low" : v < 13 ? "middle" : "high")), className: "third" });
await watched((o) => pw.pipeline(pw.snv(), pw.randomForestClassifier(o)), thirds, async (fitted) => (await fitted.predict(test)).probabilities);

await model("RandomForestClassifier", pw.randomForestClassifier, { data: thirds, settings: [{ numTrees: 12 }, { numTrees: 5, splitCriterion: "entropy", numPredictorsToSample: "all", minLeafSize: 3, seed: 9 }, { numTrees: 8, numPredictorsToSample: 20, maxDepth: 2, maxNumSplits: 2, numBins: 6, permutationImportance: true }] });
await model("RandomForestRegressor", pw.randomForestRegressor, { data: cal, settings: [{ numTrees: 12 }, { numTrees: 5, numPredictorsToSample: "all", minLeafSize: 2, seed: 9 }, { numTrees: 8, numPredictorsToSample: 20, maxDepth: 2, maxNumSplits: 2, numBins: 6, permutationImportance: true }] });

console.log("\nWhat is said\n");
/** Bad options of a factory, each refused by its name. */
async function refuses(factory, options) {
  for (const option of options) {
    const text = await refusal(() => factory(option));
    check(`${JSON.stringify(option)} is refused by the option's name`, text.startsWith("INVALID_OPTION") && text.includes(Object.keys(option)[0]), text);
  }
}
await refuses(pw.randomForestRegressor, [{ numTrees: 0 }, { numTrees: 2.5 }, { numPredictorsToSample: 0 }, { numPredictorsToSample: 1.5 }, { minLeafSize: 0 }, { maxDepth: -1 }, { maxNumSplits: 0.5 }, { numBins: 1 }, { bootstrap: 1 }, { permutationImportance: "yes" }, { seed: -1 }, { seed: 4294967296 }]);
{
  const open = pw.randomForestRegressor({ maxDepth: Infinity, maxNumSplits: "inf", numBins: Infinity });
  check("Infinity is no limit, and a step keeps it as null", open.maxDepth === null && open.maxNumSplits === null && open.numBins === null, JSON.stringify(open));
  const all = await forest({ numTrees: 3, bootstrap: false, permutationImportance: true }).fit(cal);
  check("without a bootstrap: no out-of-bag results, and it says so", all.warnings.length === 1 && /every tree learns from every sample/.test(all.warnings[0]) && Number.isNaN(all.details.oobError) && all.details.oobPredictions.every(Number.isNaN) && all.details.oobPermutationImportance.every(Number.isNaN), all.warnings.join(" "));
  const two = await forest({ numTrees: 2 }).fit(cal);
  check("with two trees some samples are never left out, and it says how many", two.warnings.length === 1 && two.warnings[0].startsWith(`${two.details.oobPredictions.filter(Number.isNaN).length} of ${cal.rows} samples were drawn by all 2 trees`), two.warnings.join(" "));
  const many = await forest().fit(cal);
  check("with a hundred it has nothing to say", !many.warnings.length && many.details.numOutOfBag === cal.rows, many.warnings.join(" "));
  const one = await refusal(() => forest().fit(cal.take([3])));
  check("one sample is refused", one.startsWith("TOO_FEW_ROWS patworks:regression:TooFewSamples"), one);
}
await refuses(pw.randomForestClassifier, [{ splitCriterion: "deviance" }, { numPredictorsToSample: "half" }, { minLeafSize: 0 }]);
{
  const alone = new pw.Dataset({ ...cal, classes: Array(cal.rows).fill("one"), className: "class" });
  const one = await classForest({ numTrees: 4 }).fit(alone);
  check("a single class is taken, as in PATworks: every sample gets it", (await one.predict(test)).labels.every((v) => v === "one") && one.details.oobError === 0);
  const lost = await refusal(() => classForest().fit(cal));
  check("data without classes are refused", lost.includes("class") && !lost.startsWith("no error"), lost);
}

finish("Checks of the random forests passed.");
