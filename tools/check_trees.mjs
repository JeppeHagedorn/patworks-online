#!/usr/bin/env node
// Random forests (pw.randomForestRegressor(), pw.randomForestClassifier()) and
// gradient boosting (pw.gradientBoostingRegressor(),
// pw.gradientBoostingClassifier()) through the public API;
// crates/patworks-core/src/trees in the engine's third module, web/trees.js.
//
//   node tools/check_trees.mjs
//
// The numbers against what PATworks' own tests state (trees_patworks.json,
// tools/extract_trees_fixtures.py; their tolerances) and against forests made
// in NumPy from the same random numbers (trees_reference.json,
// tools/make_trees_reference.py). The trees themselves, node by node, equal
// splits and the level of scikit-learn's error are compared in
// crates/patworks-core/tests/trees.rs. Boosting stage by stage against a
// calculation in Python (boosting_reference.json,
// tools/make_boosting_reference.py), its trees in tests/boosting.rs. Then what every model of a pipeline must
// do (tools/family_checks.mjs), what a fitted model gives, its progress and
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
const boosted = json(`${fixtures}boosting_reference.json`).cases;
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
const boosting = (options) => pw.pipeline(pw.gradientBoostingRegressor(options));
const classBoosting = (options) => pw.pipeline(pw.gradientBoostingClassifier(options));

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
{
  const { stump, stages, stopped, keptTrees, score } = cases.boosting;
  const { X, y } = cases.response;
  const data = datasetOf(X, { y });
  const one = await boosting(stump.options).fit(data);
  const [tree] = one.trees();
  within("one boosted stump is the best single split of all", apart((await one.predict(data)).values, stump.expect.predicted), stump.tolerance);
  check("... on that variable and at that value, from the mean response", tree.variable[0] === stump.expect.variable && Math.abs(tree.threshold[0] - stump.expect.threshold) <= stump.tolerance && Math.abs(one.details.initialPrediction - stump.expect.initialPrediction) <= stump.tolerance);

  const many = await boosting(stages.options).fit(data);
  const { trainLoss, numTreesFitted } = many.details;
  const said = await many.predictStages(data);
  const { values } = await many.predict(data);
  check("sixty trees on subsamples: all kept, the loss below that of the first", numTreesFitted === 60 && many.trees().length === 60 && trainLoss.length === 60 && trainLoss[59] < trainLoss[0]);
  within("predictStages() ends at predict()", said.values.length === 60 ? apart(said.values[59], values) : Infinity, stages.tolerance);
  check("one seed gives one model", same((await (await boosting(stages.options).fit(data)).predict(data)).values, values));

  const { details: early } = await boosting(stopped.options).fit(data);
  check("with rows held out it stops before the last tree and keeps those up to the least loss", early.numTreesFitted < 500 && early.numTreesFitted === early.validationLoss.indexOf(Math.min(...early.validationLoss)) + 1, String(early.numTreesFitted));
  check("... a quarter of the rows held out", early.validationRows.length === X.length && early.validationRows.reduce((a, b) => a + b, 0) === stopped.held);

  const kept = (await boosting(keptTrees.options).fit(datasetOf(keptTrees.X, { y: keptTrees.y })));
  const fitting = keptTrees.y.map((v, i) => ({ v, level: keptTrees.X[i][0] })).filter((_, i) => !kept.details.validationRows[i]);
  const mean = (rows) => rows.reduce((sum, { v }) => sum + v, 0) / rows.length;
  const between = fitting.reduce((sum, { level }) => sum + (mean(fitting.filter((r) => r.level === level)) - mean(fitting)) ** 2, 0);
  check("two trees made, one kept", kept.details.numTreesFitted === 1 && kept.trees().length === 1 && kept.details.trainLoss.length === 2);
  within("... the importance is the sum of squares that this one explains", apart(kept.details.impurityImportance, [between]), between > 0 ? keptTrees.tolerance : -1);

  const small = datasetOf(score.X, { y: score.y });
  within("R² of a stump on four rows is 6/7", Math.abs((await pw.evaluate(small, await (await boosting(score.options).fit(small)).predict(small))).r2 - score.r2), score.tolerance);
}
{
  const own = cases.boostedClasses;
  const flatly = (rows) => rows.flat();
  /** The mean of -ln(probability of the own class), at least the distance of doubles at 1. */
  const logLoss = (p, labels, classes) => labels.reduce((sum, label, i) => sum - Math.log(Math.max(p[i * classes.length + classes.indexOf(label)], Number.EPSILON)), 0) / labels.length;
  for (const { test, X, labels, options, tolerance, expect } of own.closedForms) {
    const data = datasetOf(X, { classes: labels });
    const fitted = await classBoosting(options).fit(data);
    const p = await fitted.predict(data);
    within(`${test}: probabilities and scores`, Math.max(apart(p.probabilities, flatly(expect.probabilities)), apart(p.decision, flatly(expect.decision)), apart(fitted.details.initialScores, expect.initialScores)), tolerance);
    const [stage, ...more] = fitted.trees();
    check("... the classes in order, every sample its own, one stage of the right number of trees", same(fitted.classes, expect.classes) && same(p.labels, labels) && !more.length && stage.length === (expect.tree ? 1 : 3) && p.decisionColumns === expect.classes.length);
    if (expect.tree) check("... and that tree: its cut and what its leaves add", same(stage[0].variable, expect.tree.variable) && stage[0].threshold[0] === expect.tree.threshold && apart(stage[0].value.slice(1), expect.tree.leaves) <= tolerance && stage[0].value[0] === 0);
  }
  for (const { test, X, labels, new: fresh, classes, options, tolerance, expect } of [own.threeClasses, own.twoClasses]) {
    const data = datasetOf(X, { classes: labels });
    const fitted = await classBoosting(options).fit(data);
    const [p, q, { details: d }] = [await fitted.predict(data), await fitted.predict(datasetOf(fresh)), fitted];
    within(`${test}: initial scores, losses and importance`, Math.max(apart(d.initialScores, expect.initialScores), apart(d.trainLoss, expect.trainLoss), apart(d.impurityImportance, expect.impurityImportance)), tolerance);
    within("... probabilities, of new rows too", Math.max(apart(p.probabilities, flatly(expect.probabilities)), apart(q.probabilities, flatly(expect.new))), tolerance);
    if (expect.newScores) within("... scores of new rows", apart(q.decision, flatly(expect.newScores)), tolerance);
    else within("... the two scores of a row add up to nothing", Math.max(...labels.map((_, i) => Math.abs(p.decision[2 * i] + p.decision[2 * i + 1]))), 1e-12);
    check(`... ${expect.treesAStage} tree${expect.treesAStage > 1 ? "s" : ""} a stage; the class is that of the largest probability`, same(fitted.classes, classes) && fitted.trees().length === 3 && fitted.trees().every((stage) => stage.length === expect.treesAStage) && same(p.labels, expect.probabilities.map((row) => classes[top(row)])));
    const { probabilities: stages } = await fitted.predictStages(data);
    check("... predictStages() ends at predict()", same(stages.at(-1), p.probabilities) && stages.length === 3);
    within("... and its probabilities have the losses", apart(stages.map((v) => logLoss(v, labels, classes)), expect.trainLoss), tolerance);
  }
  const { X, labels } = own.overlapping;
  const data = datasetOf(X, { classes: labels });
  const [first, again, other] = await Promise.all(own.seeds.seeds.map(async (seed) => (await (await classBoosting({ ...own.seeds.options, seed }).fit(data)).predict(data)).probabilities));
  check("one seed gives one model of classes, another seed another", same(first, again) && !same(first, other));

  const rare = datasetOf(own.missingClass.X, { classes: own.missingClass.labels });
  const without = await classBoosting(own.missingClass.options).fit(rare);
  const { probabilities, labels: predicted } = await without.predict(rare);
  const sums = predicted.map((_, i) => probabilities[3 * i] + probabilities[3 * i + 1] + probabilities[3 * i + 2]);
  check("a class that many subsamples miss: proper probabilities all the same", probabilities.every((v) => v >= 0 && v <= 1) && apart(sums, sums.map(() => 1)) <= 1e-12 && without.details.trainLoss.every(Number.isFinite) && same(without.classes, ["a", "b", "c"]));
  const e = Array.from(without.details.initialScores, Math.exp);
  within("... it starts from the shares of the classes", apart(e.map((v) => v / e.reduce((a, b) => a + b, 0)), own.missingClass.shares), own.missingClass.tolerance);

  const { options, heldOfAClass, tolerance } = own.stopped;
  const stopped = await classBoosting(options).fit(data);
  const { numTreesFitted: kept, validationLoss, trainLoss, validationRows, impurityImportance } = stopped.details;
  const patience = options.numIterationsNoChange;
  check(`early stopping keeps the best of its stages (${kept} of ${trainLoss.length})`, kept < options.numTrees - patience && kept === validationLoss.indexOf(Math.min(...validationLoss)) + 1 && validationLoss.length === kept + patience && trainLoss.length === kept + patience && stopped.trees().length === kept);
  check(`... with ${heldOfAClass} rows of every class held out`, ["a", "b", "c"].every((name) => labels.filter((label, i) => label === name && validationRows[i]).length === heldOfAClass));
  for (const [what, held, losses] of [["held out", 1, validationLoss], ["fitted", 0, trainLoss]]) {
    const rows = labels.map((_, i) => i).filter((i) => validationRows[i] === held);
    const { probabilities: stages } = await stopped.predictStages(data.take(rows));
    within(`... the losses are those of the rows ${what}`, apart(stages.map((v) => logLoss(v, rows.map((i) => labels[i]), stopped.classes)), losses.slice(0, kept)), tolerance);
  }
  const gains = [0, 0, 0];
  for (const tree of stopped.trees().flat()) tree.variable.forEach((v, k) => v >= 0 && (gains[v] += tree.gain[k]));
  within("... the importance is the sum of the gains of the trees kept", apart(impurityImportance, gains), tolerance);
  const short = await classBoosting({ ...options, numTrees: kept }).fit(data);
  check("... and the model is the one that was never given the others", same(short.details.validationRows, validationRows) && same(short.details.impurityImportance, impurityImportance) && same((await short.predict(data)).probabilities, (await stopped.predict(data)).probabilities));

  const some = data.take(Array.from({ length: own.limits.rows }, (_, i) => i));
  const limited = (await classBoosting(own.limits.options).fit(some)).trees().flat();
  check("limits of splits and of samples in a leaf hold in every tree", limited.length === 12 && limited.every((t) => t.variable.filter((v) => v >= 0).length <= 3 && Math.min(...t.numSamples) >= 2));

  const clusters = datasetOf(own.separable.X, { classes: own.separable.labels });
  const pipeline = pw.pipeline(pw.standardScale(), pw.gradientBoostingClassifier(own.separable.options));
  const cv = await pw.crossValidate(pipeline, clusters, { foldIds: own.separable.foldIds });
  check("in a pipeline, and in its cross-validation, three clusters are parted without a fault", same((await (await pipeline.fit(clusters)).predict(clusters)).labels, own.separable.labels) && same(cv.predictions.labels, own.separable.labels) && cv.scoring === "accuracy" && cv.meanScore === 1);

  for (const { rows, labels: other, options: o, error } of own.refused) {
    const text = await refusal(() => classBoosting(o).fit(datasetOf(X.slice(0, rows), { classes: other ?? labels.slice(0, rows) })));
    check(`${JSON.stringify(o)} on ${rows} rows is refused (${error})`, text.includes(` ${error}: `) && !text.startsWith("FIT_FAILED"), text);
  }
  for (const { options: o } of own.refusedOptions) {
    const text = await refusal(() => pw.gradientBoostingClassifier(o));
    check(`${JSON.stringify(o)} is refused for classes too`, text.startsWith("INVALID_OPTION") && text.includes(Object.keys(o)[0]), text);
  }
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

console.log("\nBoosting, stage by stage, as calculated in Python\n");
const boostingOptionsOf = ({ rate, minLeaf, mtry, maxSplits, validation, patience, ...others }) => ({
  ...others,
  ...Object.fromEntries(Object.entries({ learningRate: rate, minLeafSize: minLeaf, numPredictorsToSample: mtry, maxNumSplits: maxSplits, validationFraction: validation, numIterationsNoChange: patience }).filter(([, value]) => value !== undefined)),
});
for (const c of boosted.filter(({ classes }) => !classes)) {
  const [data, fresh] = c.data === "beer" ? [cal, test] : [datasetOf(c.X, { y: c.target }), datasetOf(c.new)];
  const fitted = await boosting(boostingOptionsOf(c.options)).fit(data);
  const { details: d } = fitted;
  const near = (what, a, b) => within(`${c.name}: ${what}`, apart(a, b) / scale(b), 1e-9);
  const trees = fitted.trees();
  check(`${c.name}: ${c.trees.length} trees, every split the same`, same(d.validationRows, c.validationRows) && trees.length === c.trees.length && trees.every((t, k) => same(t.variable, c.trees[k][0].map((node) => node[0])) && same(t.threshold, c.trees[k][0].map((node) => node[1]))));
  const { values } = await fitted.predictStages(fresh);
  near("predictions after every tree", values.flatMap((v) => [...v]), c.stages.flat(2));
  near("predictions", (await fitted.predict(fresh)).values, c.stages.at(-1).flat());
  near("the loss after every tree, of the rows held out too", [...d.trainLoss, ...d.validationLoss], [...c.trainLoss, ...c.validationLoss]);
  near("impurity importance", d.impurityImportance, c.impurityImportance);
}
for (const c of boosted.filter(({ classes }) => classes)) {
  const named = c.target.map((k) => ["high", "low", "middle"][k]);
  const [data, fresh] = c.data === "beer" ? [new pw.Dataset({ ...cal, classes: named, className: "class" }), test] : [datasetOf(c.X, { classes: named }), datasetOf(c.new)];
  const fitted = await classBoosting(boostingOptionsOf(c.options)).fit(data);
  const { details: d } = fitted;
  const near = (what, a, b) => within(`${c.name}: ${what}`, apart(a, b) / scale(b), 1e-9);
  const [trees, wanted] = [fitted.trees().flat(), c.trees.flat()];
  check(`${c.name}: ${c.trees.length} stages, ${wanted.length} trees, every split the same`, same(d.validationRows, c.validationRows) && trees.length === wanted.length && trees.every((t, k) => same(t.variable, wanted[k].map((node) => node[0])) && same(t.threshold, wanted[k].map((node) => node[1]))));
  const { probabilities } = await fitted.predictStages(fresh);
  near("probabilities after every stage", probabilities.flatMap((v) => [...v]), c.stages.flat(2));
  const p = await fitted.predict(fresh);
  near("probabilities", p.probabilities, c.stages.at(-1).flat());
  check(`${c.name}: the class of the largest`, same(p.labels, c.stages.at(-1).map((row) => fitted.classes[top(row)])));
  near("the loss after every stage, of the rows held out too", [...d.trainLoss, ...d.validationLoss], [...c.trainLoss, ...c.validationLoss]);
  near("initial scores and impurity importance", [...d.initialScores, ...d.impurityImportance], [...c.initial, ...c.impurityImportance]);
}

console.log("\nWhat a fitted model gives\n");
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
{
  const fitted = await pw.pipeline(pw.snv(), pw.gradientBoostingRegressor({ numTrees: 12, numBins: 6 })).fit(cal);
  const d = await fitted.diagnostics(test);
  const { values } = await fitted.predict(test);
  check("diagnostics() of a boosted model: predictions, residuals and the metrics of evaluate()", same(d.predictions, values) && d.residuals.every((r, i) => r === test.y[i] - values[i]) && d.squaredResiduals.every((r, i) => r === d.residuals[i] ** 2) && d.metrics.rmse === (await pw.evaluate(test, await fitted.predict(test))).rmse);
  const stages = await fitted.predictStages(test);
  const { rmse } = await pw.evaluate(cal, await fitted.predict(cal));
  within("the last training loss is the mean squared error of calibration", Math.abs(fitted.details.trainLoss.at(-1) - rmse ** 2), 1e-12);
  check("predictStages() names the samples, the response and its unit", same(stages.ids, test.ids) && stages.responseName === test.responseName && stages.responseUnit === test.responseUnit && stages.values.length === 12);
  check("... and gives nothing for no sample", (await fitted.predictStages(test.take([]))).values.every((v) => v.length === 0));
  const cuts = fitted.binEdges();
  check("every threshold is one of the edges of its variable", cuts.length === cal.cols && cuts.every((c) => c.length <= 5) && fitted.trees().every((t) => t.variable.every((v, k) => v < 0 || cuts[v].includes(t.threshold[k]))));
  check("details cannot be changed, and hold a value for each wavelength", Object.isFrozen(fitted.details) && fitted.details.impurityImportance.length === fitted.outputAxis.length && !fitted.details.validationRows.some(Boolean) && fitted.details.validationLoss.length === 0);
  for (const nothing of [undefined, [1, 2]]) {
    const text = await refusal(() => fitted.predictStages(nothing));
    check(`predictStages(${nothing ? "[1, 2]" : ""}) says what it needs`, text.startsWith("INVALID_OPTION") && text.includes("predictStages(dataset)"), text);
  }
  const huge = await boosting({ numTrees: 3 }).fit(datasetOf(cases.response.X, { y: cases.response.y.map((v, i) => 1e200 * (1 + (i % 5))) }));
  check("a loss too large for a number is NaN, not 0", huge.details.trainLoss.length === 3 && huge.details.trainLoss.every(Number.isNaN), huge.details.trainLoss.join());
  const elsewhere = await refusal(() => fitted.predictStages(new pw.Dataset({ ...test, axis: test.axis.map((v) => v + 1) })));
  check("predictStages() of other wavelengths is refused as predict() is", elsewhere.startsWith("AXIS_MISMATCH"), elsewhere);
  fitted.dispose();
  for (const what of ["trees", "binEdges"]) check(`${what}() after dispose() says that the model is gone`, (await refusal(() => fitted[what]())).startsWith("STALE_HANDLE"));
  check("so does predictStages()", (await refusal(() => fitted.predictStages(test))).startsWith("STALE_HANDLE"));
}

/** Calibration samples of the beer study with a class for each third of the extract. */
const thirds = new pw.Dataset({ ...cal, classes: Array.from(cal.y, (v) => (v < 9 ? "low" : v < 13 ? "middle" : "high")), className: "third" });
{
  const fitted = await pw.pipeline(pw.snv(), pw.gradientBoostingClassifier({ numTrees: 4 })).fit(thirds);
  const p = await fitted.predict(test);
  const shares = Array.from({ length: test.rows }, (_, i) => {
    const e = Array.from(p.decision.slice(3 * i, 3 * i + 3), Math.exp);
    return e.map((v) => v / e.reduce((a, b) => a + b, 0));
  }).flat();
  within("probabilities are the softmax of the scores", apart(p.probabilities, shares), 1e-12);
  const stages = await fitted.predictStages(test);
  check("predictStages() of classes names the samples and the classes", same(stages.ids, test.ids) && same(stages.classes, fitted.classes) && stages.probabilities.length === 4 && stages.probabilities[0].length === 3 * test.rows);
  check("... and gives nothing for no sample", (await fitted.predictStages(test.take([]))).probabilities.every((v) => v.length === 0));
  check("details hold what a model of classes learned", Object.isFrozen(fitted.details) && fitted.details.initialScores.length === 3 && !("initialPrediction" in fitted.details) && fitted.details.impurityImportance.length === cal.cols);
  check("the accuracy of evaluate() is the share of right labels", (await pw.evaluate(thirds, await fitted.predict(thirds))).accuracy === (await fitted.predict(thirds)).labels.filter((label, i) => label === thirds.classes[i]).length / thirds.rows);
  const none = await refusal(() => fitted.diagnostics(test));
  check("diagnostics() is refused, as for every classifier without one", none.startsWith("UNSUPPORTED_MODEL"), none);
  fitted.dispose();
  for (const what of ["trees", "binEdges", "predictStages"]) check(`${what}() after dispose() says that the model is gone`, (await refusal(() => fitted[what](test))).startsWith("STALE_HANDLE"));
}

console.log("\nWhat the Library says of them\n");
{
  // Five variables, drawn; class B lies on both sides of class A along the first.
  let state = 7;
  const draw = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const normal = () => Math.sqrt(-2 * Math.log(1 - draw())) * Math.cos(2 * Math.PI * draw());
  const X = Array.from({ length: 90 }, (_, i) => Array.from({ length: 5 }, normal).map((v, j) => v + (j ? 0 : [-3, 0, 3][i % 3])));
  const around = datasetOf(X, { classes: X.map((_, i) => "BAB"[i % 3]) });
  const right = async (model) => (await pw.crossValidate(pw.pipeline(model), around, { folds: 10 })).predictions.labels.filter((label, i) => label === around.classes[i]).length;
  const said = [await right(pw.plsda({ components: 3 })), await right(pw.randomForestClassifier()), await right(pw.gradientBoostingClassifier({ numTrees: 50, maxDepth: 2 }))];
  check("where a class lies on both sides of another: PLS-DA 50 of 90 right, the forest 77, boosted trees 79", same(said, [50, 77, 79]), said.join());

  // On beer the numbers depend on the folds: those with the least and the largest among leave one out, and 5 and 10 folds, venetian and shuffled with five seeds (for the errors on whole spectra contiguous ones too).
  const library = readFileSync(new URL("docs/library/trees.md", root), "utf8");
  const [scores, tenth] = [pw.pca({ numComponents: 6, solver: "auto" }), { numPredictorsToSample: 93 }];
  const [everyFifth, everyTenth, one, two] = [{ method: "venetian", folds: 5 }, { method: "venetian", folds: 10 }, { method: "kfold", folds: 5, seed: 1 }, { method: "kfold", folds: 5, seed: 2 }];
  const judged = (data, folds, ...steps) => pw.crossValidate(pw.pipeline(pw.snv(), ...steps), data, folds);
  /** The two numbers that `pattern` finds in the text are the least and the largest of `values`, as rounded there. */
  const stated = (what, pattern, values, digits) => {
    const found = library.match(pattern)?.slice(1);
    const range = [Math.min(...values), Math.max(...values)].map((v) => v.toFixed(digits));
    check(`${what}: ${range.join(" to ")}`, same(found ?? [], range), `the text says ${found?.join(" to ")}`);
  };
  const [forests, boosts] = [[], []];
  for (const folds of [everyFifth, everyTenth, one]) {
    const pls = Math.min(...(await judged(cal, folds, pw.pls({ components: 10 }))).rmsecv);
    for (const o of [{}, { minLeafSize: 3 }, { minLeafSize: 3, ...tenth }]) forests.push((await judged(cal, folds, pw.randomForestRegressor(o))).rmse / pls);
    for (const o of [{}, { numTrees: 200, maxDepth: 2, subsample: 0.5 }, { numTrees: 200, maxDepth: 1, subsample: 0.5, ...tenth }]) boosts.push((await judged(cal, folds, pw.gradientBoostingRegressor(o))).rmse / pls);
  }
  stated("the error of a forest on whole spectra of beer over that of PLS", /on beer its error was ([\d.]+) to ([\d.]+) times that of PLS/, forests, 1);
  stated("that of boosted trees", /on beer its error was then ([\d.]+) to ([\d.]+) times that of PLS/, boosts, 1);
  const [onScores, tuned] = [[], []];
  for (const folds of [everyTenth, two]) {
    onScores.push((await judged(cal, folds, scores, pw.randomForestRegressor({ minLeafSize: 3 }))).rmse);
    const errors = [];
    for (const numTrees of [50, 200]) for (const maxDepth of [1, 2, 3]) errors.push((await judged(cal, folds, scores, pw.gradientBoostingRegressor({ numTrees, maxDepth, subsample: 0.5 }))).rmse);
    tuned.push(Math.min(...errors));
  }
  stated("on PCA scores the error of a forest", /that of the forest ([\d.]+) to ([\d.]+)\./, onScores, 1);
  stated("... and of boosted trees at the best of six settings", /on six PCA scores of the beers its error in cross-validation was ([\d.]+) to ([\d.]+)/, tuned, 1);

  const ordered = Array.from(cal.y).sort((a, b) => a - b);
  /** How many of the beers in three groups by extract, the first two up to the places given, a model calls right. */
  const called = async ([low, middle], folds, ...steps) => {
    const groups = new pw.Dataset({ ...cal, classes: Array.from(cal.y, (v) => (v < ordered[low] ? "low" : v < ordered[middle] ? "middle" : "high")), className: "third" });
    return (await judged(groups, folds, ...steps)).predictions.labels.filter((label, i) => label === groups.classes[i]).length;
  };
  const [A, B, C] = [[13, 27], [14, 27], [13, 26]];
  const shuffled = (folds, seed) => ({ method: "kfold", folds, seed });
  const lda = [await called(A, everyFifth, scores, pw.discriminantAnalysis()), await called(C, shuffled(10, 3), scores, pw.discriminantAnalysis())];
  for (const [what, name] of [["LDA beside the forests", "RandomForest"], ["LDA beside boosted trees", "GradientBoosting"]]) stated(`right of 40 beers, ${what}`, new RegExp(`## ${name} classification[^#]*?called (\\d+) to (\\d+) right in cross-validation`), lda, 0);
  stated("... the forest on whole spectra", /the forest on whole spectra (\d+) to (\d+)/, [await called(A, two, pw.randomForestClassifier()), await called(A, shuffled(10, 1), pw.randomForestClassifier()), await called(C, shuffled(5, 5), pw.randomForestClassifier())], 0);
  const ahead = [await called(B, two, scores, pw.randomForestClassifier()) - (await called(B, two, scores, pw.discriminantAnalysis())), await called(A, two, scores, pw.randomForestClassifier()) - (await called(A, two, scores, pw.discriminantAnalysis()))];
  check("... and on the scores the forest is ahead of LDA with some groups and folds, and behind with others", Math.max(...ahead) > 0 && Math.min(...ahead) < 0, ahead.join());
  stated("... boosted trees", /boosted trees (\d+) to (\d+); with contiguous folds/, [await called(B, everyTenth, scores, pw.gradientBoostingClassifier({ numTrees: 50, maxDepth: 3 })), await called(C, shuffled(10, 2), scores, pw.gradientBoostingClassifier({ numTrees: 50, maxDepth: 2 }))], 0);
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
  check("a watched fit gives the same model, whatever happens to the data meanwhile", same(await answer(fitted), await answer(plain)));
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
await watched((o) => pw.pipeline(pw.snv(), pw.gradientBoostingClassifier(o)), thirds, async (fitted) => (await fitted.predict(test)).probabilities);
await watched((o) => pw.pipeline(pw.snv(), pw.gradientBoostingRegressor(o)), cal, async (fitted) => (await fitted.predict(test)).values);
{
  const events = [];
  const fitted = await boosting({ numTrees: 5000, learningRate: 0.5, validationFraction: 0.25, numIterationsNoChange: 3 }).fit(cal, { onProgress: (event) => void events.push(event) });
  const { done, total } = events.at(-1);
  check("one that the held-out rows end before says at the end that all is done", fitted.details.trainLoss.length < 5000 && done === 5000 && total === 5000, JSON.stringify(events.at(-1)));
}
await watched((o) => pw.pipeline(pw.snv(), pw.randomForestClassifier(o)), thirds, async (fitted) => (await fitted.predict(test)).probabilities);

await model("RandomForestClassifier", pw.randomForestClassifier, { data: thirds, settings: [{ numTrees: 12 }, { numTrees: 5, splitCriterion: "entropy", numPredictorsToSample: "all", minLeafSize: 3, seed: 9 }, { numTrees: 8, numPredictorsToSample: 20, maxDepth: 2, maxNumSplits: 2, numBins: 6, permutationImportance: true }] });
await model("RandomForestRegressor", pw.randomForestRegressor, { data: cal, settings: [{ numTrees: 12 }, { numTrees: 5, numPredictorsToSample: "all", minLeafSize: 2, seed: 9 }, { numTrees: 8, numPredictorsToSample: 20, maxDepth: 2, maxNumSplits: 2, numBins: 6, permutationImportance: true }] });

await model("GradientBoostingClassifier", pw.gradientBoostingClassifier, { data: thirds, settings: [{ numTrees: 8 }, { numTrees: 6, learningRate: 0.5, maxDepth: 1, minLeafSize: 3, seed: 9 }, { numTrees: 30, subsample: 0.6, numPredictorsToSample: 20, maxDepth: null, maxNumSplits: 2, numBins: 6, validationFraction: 0.2, numIterationsNoChange: 4 }] });
await model("GradientBoostingRegressor", pw.gradientBoostingRegressor, { data: cal, settings: [{ numTrees: 15 }, { numTrees: 6, learningRate: 0.5, maxDepth: 1, minLeafSize: 3, seed: 9 }, { numTrees: 30, subsample: 0.6, numPredictorsToSample: 20, maxDepth: null, maxNumSplits: 2, numBins: 6, validationFraction: 0.2, numIterationsNoChange: 4 }] });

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
await refuses(pw.gradientBoostingRegressor, [{ numTrees: 0 }, { learningRate: 0 }, { learningRate: 1.5 }, { learningRate: "auto" }, { maxDepth: 0 }, { maxDepth: 1.5 }, { minLeafSize: 0 }, { maxNumSplits: 0 }, { numPredictorsToSample: "auto" }, { numPredictorsToSample: 0 }, { subsample: 0 }, { subsample: 1.01 }, { subsample: NaN }, { numBins: 1 }, { validationFraction: 1 }, { validationFraction: -0.1 }, { numIterationsNoChange: 0 }, { seed: 0.5 }]);
{
  const open = pw.gradientBoostingRegressor({ maxDepth: Infinity, maxNumSplits: "inf", numBins: Infinity });
  check("Infinity is no limit here too", open.maxDepth === null && open.maxNumSplits === null && open.numBins === null, JSON.stringify(open));
  const id = await refusal(() => pw.gradientBoostingRegressor({ numPredictorsToSample: "half" }));
  check("a word for a number of variables is refused under PATworks' name", id.includes("(patworks:regression:NumPredictorsToSample)") && id.includes('"all"'), id);
  const one = await refusal(() => boosting().fit(cal.take([3])));
  check("one sample is refused", one.startsWith("TOO_FEW_ROWS patworks:regression:TooFewSamples"), one);
  for (const [share, rows] of [[0.1, 4], [0.9, 10]]) {
    const text = await refusal(() => boosting({ validationFraction: share }).fit(cal.take(Array.from({ length: rows }, (_, i) => i))));
    check(`holding out ${share} of ${rows} rows is refused with both numbers`, text.startsWith("INVALID_OPTION patworks:regression:ValidationFraction") && text.includes(`${share} of ${rows} rows`), text);
  }
}
await refuses(pw.randomForestClassifier, [{ splitCriterion: "deviance" }, { numPredictorsToSample: "half" }, { minLeafSize: 0 }]);
{
  const alone = new pw.Dataset({ ...cal, classes: Array(cal.rows).fill("one"), className: "class" });
  const one = await classForest({ numTrees: 4 }).fit(alone);
  check("a single class is taken, as in PATworks: every sample gets it", (await one.predict(test)).labels.every((v) => v === "one") && one.details.oobError === 0);
  const only = await classForest({ numTrees: 10 }).fit(alone.take([3]));
  check("a forest of one sample says that more trees give no out-of-bag results", only.warnings.length === 1 && only.warnings[0].startsWith("The only sample is drawn by every tree") && !only.warnings[0].includes("With more trees") && Number.isNaN(only.details.oobError), only.warnings.join(" "));
  const pair = await classForest({ numTrees: 1, seed: 1 }).fit(alone.take([3, 4]));
  check("... and one whose samples are all drawn speaks of no others", pair.warnings.length === 1 && pair.warnings[0].startsWith("Every sample was drawn by the one tree: there are no out-of-bag results") && Number.isNaN(pair.details.oobError), pair.warnings.join(" "));
  const lost = await refusal(() => classForest().fit(cal));
  check("data without classes are refused", lost.includes("class") && !lost.startsWith("no error"), lost);
}
await refuses(pw.gradientBoostingClassifier, [{ learningRate: 2 }, { subsample: 0 }, { validationFraction: 1 }, { numPredictorsToSample: "auto" }, { splitCriterion: "gini" }]);
{
  const lost = await refusal(() => classBoosting().fit(cal));
  check("data without classes are refused by boosting too", lost.includes("class") && !lost.startsWith("no error"), lost);
}

finish("Checks of the models of trees passed.");
