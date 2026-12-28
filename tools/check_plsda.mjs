#!/usr/bin/env node
// PLS-DA, its path search and the classification metrics through the built
// WebAssembly module and the public API (web/patworks.js), against
//   * PATworks' own cases (crates/patworks-core/tests/fixtures/plsda_patworks.json,
//     from tools/extract_plsda_fixtures.py): the five PLS-DA cases of
//     models_reference.json, the MCC fixture and the cases written into the
//     MATLAB metric, report and PLS-DA tests;
//   * the independent Python reference (plsda_reference.json, from
//     tools/make_plsda_reference.py): iris, a synthetic set and the beer
//     study with classes from the extract (below 10.6, below 11.5, above),
//     fitted, cross-validated and searched through pw.pipeline,
//     pw.crossValidate, pw.plsdaPathSearch and pw.evaluate;
//   * for vip(), selectivityRatio(), vipSelector() and srSelector(): PATworks' two PLS-DA cases of
//     ModelSelectionReferenceTest (patworks_selection.json) and a NumPy
//     calculation (plsda_importance_reference.json, from
//     tools/make_plsda_importance_reference.py);
//   * for diagnostics(): PATworks' three PLS-DA cases of OutliersReferenceTest
//     (outliers_reference.json; T², Q, DModX) and NumPy/SciPy (the same file as
//     for VIP).
//   * for foldPLSSelector() with a plsda() as its supportModel: the case of
//     PATworks' FoldPLSSelectorTest, the same NumPy file ("selection"), and the
//     functions that refit it against each other and against a refit by hand.
//
//   node tools/check_plsda.mjs
//
// Exits non-zero on any failure. Tolerances: PATworks' own (2e-10 absolute
// or 2e-9 relative for models_reference, 1e-12 for the MCC fixture, 1e-14 or
// 1e-15 for the written cases); against Python, labels, ranks and the best
// row exactly, metric values 1e-14, scores 1e-10 relative to the largest
// score of the case (two different PLS2 algorithms; see
// crates/patworks-core/tests/plsda_reference.rs); for VIP and the ratios
// PATworks' 1e-8, and 1e-11 against NumPy (ratios as the share they stand for:
// crates/patworks-core/tests/plsda_importance.rs); for T², Q and DModX its 2e-9
// or 5e-9 relative, and 1e-9 relative against NumPy, as outliers_independent.rs.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import * as wasm from "../web/pkg/patworks_wasm.js";
import { extra } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const bytes = readFileSync(root + "web/pkg/patworks_wasm_bg.wasm");
await pw.load({ module: bytes });
const fixture = (name) => JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/" + name, "utf8"));
const patworks = fixture("plsda_patworks.json");
const python = fixture("plsda_reference.json");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v);
/** Largest |a - b| (NaN must match NaN), or Infinity on a length mismatch. */
const gap = (a, b) => {
  const x = Array.from(a).flat(Infinity);
  const y = Array.from(b).flat(Infinity).map(num);
  if (x.length !== y.length) return Infinity;
  let worst = 0;
  for (let i = 0; i < x.length; i++) {
    if (Number.isNaN(x[i]) || Number.isNaN(y[i])) {
      if (Number.isNaN(x[i]) !== Number.isNaN(y[i])) return Infinity;
    } else worst = Math.max(worst, Math.abs(x[i] - y[i]));
  }
  return worst;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const throws = (run, code) => {
  try {
    run();
    return "no error";
  } catch (error) {
    return error.code === code ? true : `${error.code}: ${error.message}`;
  }
};
const rejects = async (run, code) => {
  try {
    await run();
    return "no error";
  } catch (error) {
    return error.code === code ? true : `${error.code}: ${error.message}`;
  }
};
const flat = (rows) => Float64Array.from(rows.flat());
/** Column signs that align `a` (rows x k, flat) with `b` (nested rows). */
const signs = (a, b, k) => Array.from({ length: k }, (_, j) => (b.reduce((s, row, i) => s + a[i * k + j] * row[j], 0) < 0 ? -1 : 1));
const signed = (a, s) => Float64Array.from(a, (v, i) => v * s[i % s.length]);
/** A dataset of spectra `X` (nested rows) with class labels. */
const dataset = (name, X, classes) =>
  new pw.Dataset({
    name,
    axis: Float64Array.from(X[0], (_, j) => j + 1),
    axisName: "variable",
    axisUnit: "",
    responseName: "none",
    responseUnit: "",
    X: flat(X),
    y: new Float64Array(X.length).fill(NaN),
    ids: X.map((_, i) => `R${i + 1}`),
    roles: X.map(() => "calibration"),
    sourceRows: X.map((_, i) => i),
    source: {},
    classes,
  });

console.log(`patworks-wasm ${wasm.version()}, ${bytes.length} bytes of WebAssembly, Node ${process.version}`);
console.log(`PATworks ${patworks.patworksCommit.slice(0, 7)}; Python ${Object.entries(python.versions).map(([k, v]) => `${k} ${v}`).join(", ")}\n`);

// ------------------------------------------------------------------ PATworks
console.log("PATworks models_reference.json, the five PLS-DA cases (raw PlsdaModel binding)");
let worstModels = 0;
for (const c of patworks.models) {
  const X = flat(c.Xtrain);
  const Xt = flat(c.Xtest);
  const p = c.Xtrain[0].length;
  const model = extra.PlsdaModel.fit(X, c.Xtrain.length, p, JSON.stringify(c.labels), c.numComponents, c.scale, c.algorithm);
  const k = c.numComponents;
  const s = signs(model.scores, c.trainXScores, k);
  const classes = JSON.parse(model.classes);
  const d = Math.max(
    gap(signed(model.scores, s), c.trainXScores) / Math.max(1, ...c.trainXScores.flat().map(Math.abs)),
    gap(signed(model.transform(Xt, c.Xtest.length), s), c.testXScores),
    gap(signed(model.centroids, s), c.centroids),
    gap(model.predictProba(Xt, c.Xtest.length), c.probabilities),
    gap(model.decisionFunction(Xt, c.Xtest.length), c.decision),
  );
  worstModels = Math.max(worstModels, d);
  const labels = Array.from(model.predict(Xt, c.Xtest.length), (i) => classes[i]);
  check(`${c.name}: classes, labels, maxStableComponents`, same(classes, c.classes) && same(labels, c.prediction) && model.maxStableComponents === c.maxStableComponents);
  check(`${c.name}: scores, centroids, probabilities, decisions`, d <= 2e-10, `max |difference| ${d}`);
  model.free();
}
console.log(`    worst |difference| ${worstModels.toExponential(1)} (limit 2e-10)\n`);

console.log("PATworks ClassificationMetricsTest MCC fixture (scikit-learn matthews_corrcoef)");
let worstMcc = 0;
for (const c of patworks.mcc) {
  const options = c.weights ? { weights: c.weights } : {};
  worstMcc = Math.max(worstMcc, Math.abs(pw.matthewsCorrelation(c.truth, c.predicted, options) - c.mcc));
  worstMcc = Math.max(worstMcc, Math.abs(pw.matthewsCorrelation(c.truth.map(String), c.predicted.map(String), options) - c.mcc));
}
check(`${patworks.mcc.length} cases, as numbers and as text`, worstMcc <= 1e-12, `max |difference| ${worstMcc}`);

console.log("PATworks MetricsTest / ClassificationMetricsTest cases");
for (const c of patworks.metrics) {
  const what = `${c.source.test}: ${c.call} ${c.metric}${c.error ? ` -> ${c.error}` : ""}`;
  const options = { ...(c.weights ? { weights: c.weights } : {}), ...(c.classOrder ? { classOrder: c.classOrder } : {}) };
  const truth = c.truth.map(num);
  if (c.error) {
    const code = { "patworks:metrics:InvalidLabels": "INVALID_LABELS", "patworks:metrics:UnknownClass": "UNKNOWN_CLASS", "patworks:metrics:ClassOrder": "INVALID_OPTION" }[c.error];
    const outcome = throws(() => (c.call === "confusionMatrix" ? pw.confusionMatrix(truth, c.predicted, options) : pw.classificationScore(truth, c.predicted, { ...options, metric: c.metric })), code);
    check(what, outcome === true, outcome);
    continue;
  }
  if (c.call === "confusionMatrix") {
    const m = pw.confusionMatrix(truth, c.predicted, options);
    check(what, gap(m.counts, c.expect.counts) <= c.absTol && same(m.classes, c.expect.classOrder));
    continue;
  }
  const s = pw.classificationScore(truth, c.predicted, { ...options, metric: c.metric });
  const e = c.expect;
  let ok = true;
  if ("value" in e) ok &&= gap([s.value], [e.value]) <= c.absTol;
  if (e.between) ok &&= s.value > e.between[0] && s.value < e.between[1];
  if (e.classRecall) ok &&= gap(s.classRecall, e.classRecall) <= c.absTol;
  if (e.classMcc) ok &&= gap(s.classMcc, e.classMcc) <= c.absTol;
  if (e.classMccFinite) ok &&= same(s.classMcc.map(Number.isFinite), e.classMccFinite);
  if (e.classOrder) ok &&= same(s.classOrder, e.classOrder);
  if (e.positiveWeightCount !== undefined) ok &&= s.positiveWeightCount === e.positiveWeightCount;
  check(what, ok, JSON.stringify(s));
}

console.log("PATworks ClassificationReportTest cases");
for (const c of patworks.reports) {
  const what = `${c.source.test}${c.error ? ` -> ${c.error}` : ""}`;
  const truth = c.truth.map((v, i) => (c.truthInfinite?.includes(i) ? Infinity : num(v)));
  const predicted = c.membership ? c.membership.map((row) => row.map(Boolean)) : c.predicted.map(num);
  const options = c.classes ? { classes: c.classes } : {};
  if (c.error) {
    const code = { "patworks:metrics:InvalidLabels": "INVALID_LABELS", "patworks:metrics:UnknownClass": "UNKNOWN_CLASS", "patworks:metrics:ClassOrder": "INVALID_OPTION" }[c.error];
    const outcome = throws(() => pw.classificationReport(truth, predicted, options), code);
    check(what, outcome === true, outcome);
    continue;
  }
  const r = pw.classificationReport(truth, predicted, options);
  const e = c.expect;
  const column = (field) => r.perClass.map((row) => row[field === "classMcc" ? "mcc" : field]);
  let ok = true;
  for (const field of ["support", "assigned", "tp", "fn", "fp", "tn", "sensitivity", "specificity", "precision", "f1", "classMcc", "notAssigned", "multiple"]) {
    if (e[field]) ok &&= gap(column(field), e[field]) <= c.absTol;
  }
  for (const field of ["accuracy", "balancedAccuracy", "macroF1", "mcc"]) if (field in e) ok &&= gap([r[field]], [e[field]]) <= c.absTol;
  if (e.precisionNaN) ok &&= same(column("precision").map(Number.isNaN), e.precisionNaN);
  if (e.classes) ok &&= same(r.classes, e.classes);
  if (e.rowClasses) ok &&= same(r.rowClasses, e.rowClasses);
  if (e.counts) ok &&= same(r.counts, e.counts);
  if (e.notAssignedColumn) ok &&= same(r.counts.map((row) => row[row.length - 1]), e.notAssignedColumn);
  if (e.mode) ok &&= r.mode === e.mode;
  if (e.numbers) ok &&= same([r.numSamples, r.numNotAssigned, r.numMultiple, r.numOutside], e.numbers);
  check(what, ok, JSON.stringify(r));
}

console.log("PATworks PLSModelTest / PLSDAPathSearchTest / CrossValidationTest cases (public API)");
{
  const three = patworks.plsda.threeClasses;
  for (const algorithm of [1, 2]) {
    const data = dataset("three", three.X, three.labels);
    const fitted = await pw.pipeline(pw.plsda({ components: 2, algorithm })).fit(data);
    const p = await fitted.predict(data);
    const sums = Array.from({ length: data.rows }, (_, i) => p.probabilities.slice(i * 3, i * 3 + 3).reduce((a, b) => a + b, 0));
    check(`classifiesStringsUsingScoreCentroids (algorithm ${algorithm})`, same(fitted.classes, three.classes) && same(p.labels, three.labels) && gap(sums, sums.map(() => 1)) <= 1e-12);
    fitted.dispose();
  }
  const bad = await rejects(() => pw.pipeline(pw.plsda({ components: 2 })).fit(dataset("tenths", three.X, three.rejectLabels)), "INVALID_LABELS");
  check("classificationRejectsContinuousAndMultilabelTargets", bad === true, bad);
  const binary = patworks.plsda.binary;
  const fitted = await pw.pipeline(pw.plsda({ components: 1 })).fit(dataset("binary", binary.X, binary.labels));
  const p = await fitted.predict(dataset("binary", binary.X, binary.labels));
  check("binaryDecisionSignsMatchPredictedLabels", p.decisionColumns === 1 && p.labels.every((l, i) => (l === 10 ? p.decision[i] < 0 : p.decision[i] > 0)));
  const path = patworks.plsda.pathSearch;
  const data = dataset("classData", path.X, path.labels);
  const options = { method: "venetian", folds: 3, refit: false };
  const search = await pw.plsdaPathSearch([[]], path.infeasible.components, data, options);
  check(
    "infeasibleHighCountsLeaveLowerCandidatesAvailable",
    same(search.results.map((r) => r.status), path.infeasible.status) && search.results[1].errorId === path.infeasible.errorId,
  );
  const wrong = await rejects(() => pw.plsdaPathSearch([[]], [1, 2], data, { ...options, scoring: "rmse" }), "INVALID_OPTION");
  const shifted = await rejects(() => pw.plsdaPathSearch([[]], [1, 2], pw.datasets.withClasses(data, path.labels.map((v) => v + 0.1)), options), "INVALID_LABELS");
  check("wrongScoringAndInvalidLabelsHaveExplicitErrors", wrong === true && shifted === true, `${wrong}; ${shifted}`);
  const single = await pw.pipeline(pw.plsda({ components: 3 })).fit(pw.datasets.withClasses(data, path.labels.map(() => path.single.label)));
  const one = await single.predict(data.take([0, 1, 2, 3]));
  check(
    "singleClassDegeneratePathsRetainLabelAndProbabilityMeaning",
    one.labels.every((l) => l === path.single.label) && one.probabilities.every((v) => v === 1) && one.decision.every((v) => v === 0) && single.warnings.length === 1,
  );
  // CrossValidationTest: fold ids 30/10/20 as groups (leave one group out).
  const cv = patworks.plsda.crossValidation;
  for (const labels of [cv.labels, cv.numericLabels]) {
    const grouped = new pw.Dataset({ ...dataset("cv", cv.X, labels), groups: cv.foldValues.map(String) });
    const template = pw.pipeline(pw.standardScale(), pw.plsda({ components: 2 }));
    const result = await pw.crossValidate(template, grouped, { method: "groups", scoring: "accuracy" });
    let manual = true;
    for (const group of grouped.groupNames()) {
      const train = grouped.ids.filter((_, i) => grouped.groups[i] !== group);
      const test = grouped.ids.filter((_, i) => grouped.groups[i] === group);
      const model = await template.fit(grouped.select(train));
      const p = await model.predict(grouped.select(test));
      manual &&= test.every((id, k) => result.predictions.labels[grouped.ids.indexOf(id)] === p.labels[k]);
      model.dispose();
    }
    check(`classifierPipelineRetainsStringLabelsAndFoldScores (${typeof labels[0]} labels)`, manual);
  }
}

// ------------------------------------------------------------------ Python
console.log("\nPython reference: classification metrics (scikit-learn) and reports");
let worstMetrics = 0;
let reportsOk = true;
const reportGap = (r, e) => {
  let worst = gap([r.accuracy, r.balancedAccuracy, r.macroF1, r.mcc], [e.accuracy, e.balancedAccuracy, e.macroF1, e.mcc]);
  for (const field of ["support", "assigned", "tp", "fn", "fp", "tn", "sensitivity", "specificity", "precision", "f1", "mcc", "notAssigned"]) {
    worst = Math.max(worst, gap(r.perClass.map((row) => row[field]), e.perClass.map((row) => row[field])));
  }
  return same(r.classes, e.classes) && r.numNotAssigned === e.numNotAssigned ? worst : Infinity;
};
for (const c of python.metrics) {
  const options = { ...(c.weights ? { weights: c.weights } : {}), ...(c.classOrder ? { classOrder: c.classOrder } : {}) };
  for (const metric of ["accuracy", "balancedAccuracy", "mcc"]) {
    const s = pw.classificationScore(c.truth, c.predicted, { ...options, metric });
    let d = Math.max(gap([s.value], [c[metric]]), gap(s.classRecall, c.classRecall), gap(s.classMcc, c.classMcc), gap(s.confusionMatrix, c.confusion) / Math.max(1, ...c.confusion.flat()));
    if (!same(s.classOrder, c.classOrder)) d = Infinity;
    worstMetrics = Math.max(worstMetrics, d);
  }
  worstMetrics = Math.max(worstMetrics, reportGap(pw.classificationReport(c.truth, c.predicted), c.report));
}
for (const c of python.reports) worstMetrics = Math.max(worstMetrics, reportGap(pw.classificationReport(c.truth, c.predicted), c.report));
check(`${python.metrics.length} metric cases, ${python.metrics.length + python.reports.length} reports`, worstMetrics <= 1e-14, `max |difference| ${worstMetrics}`);
console.log(`    worst |difference| ${worstMetrics.toExponential(1)} (limit 1e-14)`);

const beerJson = JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"));
const [lo, hi] = python.beer.thresholds;
const beer = pw.datasets.withClasses(pw.datasets.fromJSON(beerJson), (row) => (row.reference < lo ? "low" : row.reference < hi ? "medium" : "high"), { name: "extract class" });
const window = (d) => d.window(...python.beer.window);
const cal = window(beer.role("calibration"));
const test = window(beer.role("test"));
check("beer: classes from the thresholds and the window", same(cal.classes, python.beer.calibrationLabels) && same(test.classes, python.beer.testLabels) && cal.cols === python.beer.columns.length);

console.log("Python reference: PLS-DA models through pw.pipeline");
let worstScores = 0;
let worstValues = 0;
for (const c of python.models) {
  let train;
  let rows;
  if (c.name.startsWith("iris")) [train, rows] = [dataset("iris", python.iris.X, python.iris.labels), 7];
  else if (c.name.startsWith("synthetic")) [train, rows] = [dataset("synthetic", python.synthetic.X, python.synthetic.labels), 5];
  const steps = c.name.startsWith("beer") ? [pw.snv()] : [];
  const data = train ?? cal;
  const testRows = train ? data.take(Array.from({ length: Math.ceil(data.rows / rows) }, (_, i) => i * rows)) : test;
  const fitted = await pw.pipeline(...steps, pw.plsda({ components: c.numComponents, scale: c.scale })).fit(data);
  const k = c.numComponents;
  const s = signs(fitted.scores, c.trainScores, k);
  const top = Math.max(...c.trainScores.flat().map(Math.abs));
  const p = await fitted.predict(testRows);
  const d = Math.max(gap(signed(fitted.scores, s), c.trainScores), gap(signed(fitted.centroids, s), c.centroids), gap(signed(p.scores, s), c.testScores)) / top;
  worstScores = Math.max(worstScores, d);
  const last = c.path[k - 1];
  const v = Math.max(gap(p.probabilities, last.probabilities), gap(p.decision, last.decision));
  worstValues = Math.max(worstValues, v);
  const own = await fitted.predict(data);
  check(`${c.name}: classes and labels`, same(fitted.classes, c.classes) && same(p.labels, last.labels) && same(own.labels, c.trainLabels));
  fitted.dispose();
}
check("scores and centroids (relative), probabilities and decisions", worstScores <= 1e-10 && worstValues <= 1e-10, `${worstScores}, ${worstValues}`);
console.log(`    worst: scores ${worstScores.toExponential(1)} relative, probabilities/decisions ${worstValues.toExponential(1)} (limits 1e-10)`);

console.log("Python reference: path searches through pw.plsdaPathSearch and pw.crossValidate");
const stepsOf = { none: [], snv: [pw.snv()], msc: [pw.msc()], standardScale: [pw.standardScale()] };
let worstSearch = 0;
for (const [k, s] of python.searches.entries()) {
  const data = s.data === "iris" ? dataset("iris", python.iris.X, python.iris.labels) : s.data === "synthetic" ? dataset("synthetic", python.synthetic.X, python.synthetic.labels) : cal;
  const folds = Math.max(...s.foldIds) + 1;
  const result = await pw.plsdaPathSearch(
    s.candidates.map((name) => stepsOf[name]),
    s.components,
    data,
    {
      method: "venetian",
      folds,
      scoring: s.scoring,
      aggregation: s.aggregation,
      ...(s.weights ? { weights: s.weights } : {}),
      ...(s.scoreTolerance !== null ? { scoreTolerance: s.scoreTolerance } : {}),
      modelOptions: { scale: s.scale },
    },
  );
  let d = 0;
  let ok = same(result.foldIds, s.foldIds) && result.bestIndex === s.bestIndex && result.optimalIndex === s.optimalIndex;
  result.results.forEach((r, i) => {
    const e = s.rows[i];
    ok &&= r.status === "passed" && r.rank === e.rank && r.components === e.numComponents && r.candidate === e.candidate;
    d = Math.max(d, gap([r.selectionScore, r.pooledScore, r.meanScore], [e.selectionScore, e.pooledScore, e.meanScore]), gap(r.foldScores, e.foldScores));
  });
  ok &&= same(result.bestPredictions.labels, s.rows[s.bestIndex].predictions);
  const best = s.rows[s.bestIndex];
  ok &&= result.bestEstimator.components === best.numComponents && same(result.bestSteps, s.candidates.map((name) => stepsOf[name])[best.candidate]);
  result.bestEstimator.dispose();
  worstSearch = Math.max(worstSearch, d);
  check(`search ${k} (${s.data}, ${s.candidates.join("/")}, ${s.scoring}, ${s.aggregation}${s.weights ? ", weighted" : ""}${s.scoreTolerance !== null ? `, tolerance ${s.scoreTolerance}` : ""}): rows, ranks, best`, ok && d <= 1e-14, `max |difference| ${d}`);
}
console.log(`    worst |difference| of scores ${worstSearch.toExponential(1)} (limit 1e-14)`);
{
  // crossValidate of SNV + PLS-DA with 8 components: the SNV rows of the beer search.
  const s = python.searches.find((x) => x.data === "beer");
  const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.plsda({ components: 8 })), cal, { method: "venetian", folds: 5 });
  const rows = s.rows.filter((r) => r.candidate === 0);
  const d = gap(cv.scores, rows.map((r) => r.selectionScore));
  const labels = cv.outOfFold.every((l, a) => same(l, rows[a].predictions));
  const best = rows.reduce((b, r) => (r.selectionScore > b.selectionScore ? r : b));
  const accuracy = gap(cv.curve.accuracy, rows.map((r) => pw.accuracy(cal.classes, r.predictions)));
  check("beer crossValidate: out-of-fold labels, balanced accuracy curve, bestComponents", labels && d <= 1e-14 && accuracy <= 1e-14 && cv.bestComponents === best.numComponents && cv.score === cv.scores[7]);
}

console.log("Python reference: beer test set through fit, predict and pw.evaluate");
{
  let ok = true;
  let worst = 0;
  for (const c of python.beer.test) {
    const fitted = await pw.pipeline(pw.snv(), pw.plsda({ components: c.numComponents })).fit(cal);
    const p = await fitted.predict(test);
    const e = await pw.evaluate(test, p);
    ok &&= same(p.labels, c.predicted) && same(e.classes, c.classOrder) && same(e.confusion, c.confusion);
    worst = Math.max(worst, gap([e.accuracy, e.balancedAccuracy, e.mcc], [c.accuracy, c.balancedAccuracy, c.mcc]), reportGap(e.report, c.report));
    fitted.dispose();
  }
  check(`${python.beer.test.length} models (1-8 LV): labels, confusion, accuracy, balanced accuracy, MCC, report`, ok && worst <= 1e-14, `max |difference| ${worst}`);
}

// ------------------------------------------------------------------ VIP and selectivity ratio
console.log("\nVIP and selectivity ratio of plsda()");
const importance = fixture("plsda_importance_reference.json");
/** Largest |a - b| / max(1, |b|). */
const relative = (a, b) => (a.length === b.length ? Math.max(...Array.from(a, (v, i) => Math.abs(v - b[i]) / Math.max(1, Math.abs(b[i])))) : Infinity);
const shares = (ratios) => Array.from(ratios, (r) => r / (1 + r));
const placesAbove = (scores, threshold) => Array.from(scores.keys()).filter((j) => scores[j] > threshold);
const selection = fixture("patworks_selection.json").modelSelection;
for (const c of selection.severalCases.filter((c) => c.modelKind === "classification")) {
  const X = selection.arrays[c.data.Xtrain];
  const fitted = await pw.pipeline(pw.plsda({ components: c.numComponents, scale: c.scale, algorithm: c.algorithm })).fit(dataset(c.name, X, selection.arrays[c.data.Ytrain]));
  const own = c.selector === "VIPSelector" ? await fitted.vip({ threshold: c.threshold }) : await fitted.selectivityRatio({ threshold: c.threshold, center: false });
  check(`PATworks ModelSelectionReferenceTest ${c.name}: scores and kept variables`, relative(own.scores, c.featureScores) <= 1e-8 && same(own.selected.positions, c.supportIndices), `${relative(own.scores, c.featureScores)}`);
  fitted.dispose();
}
{
  const of = {
    iris: () => [dataset("iris", python.iris.X, python.iris.labels)],
    synthetic: () => [dataset("synthetic", python.synthetic.X, python.synthetic.labels)],
    beer: () => [cal, pw.snv()],
    beerTwo: () => [pw.datasets.withClasses(cal, cal.classes.map((v) => (v === "low" ? v : "other"))), pw.snv()],
    foldTest: () => [dataset("FoldPLSSelectorTest", importance.foldTest.X, importance.foldTest.labels)],
  };
  let worst = 0;
  let kept = true;
  for (const c of importance.models) {
    const [data, ...steps] = of[c.data]();
    const fitted = await pw.pipeline(...steps, pw.plsda({ components: c.numComponents, scale: c.scale })).fit(data);
    const [vip, sr, raw] = [await fitted.vip(), await fitted.selectivityRatio(), await fitted.selectivityRatio({ center: false })];
    worst = Math.max(worst, relative(vip.scores, c.vip), relative(fitted.explainedY, c.explainedY), relative(shares(sr.scores), shares(c.sr)), relative(shares(raw.scores), shares(c.srUncentred)));
    kept &&= [[vip, c.vip], [sr, c.sr], [raw, c.srUncentred]].every(([own, expected]) => same(own.selected.positions, placesAbove(expected, 1)));
    fitted.dispose();
  }
  check(`${importance.models.length} models of NumPy: VIP, explainedY, ratios; the variables above 1`, worst <= 1e-11 && kept, `${worst}`);
  console.log(`    worst ${worst.toExponential(1)} (limit 1e-11)`);
}
{
  // Behind a step that keeps some variables: places in the study's own columns.
  const template = pw.pipeline(pw.snv(), pw.selectRange({ start: 1150, end: 1250 }), pw.plsda({ components: 2 }));
  const fitted = await template.fit(cal);
  const vip = await fitted.vip({ threshold: 1.2 });
  const { axis, columns, selected, method, threshold, components } = vip;
  check(
    "vip(): method, threshold, components, axis and columns as of pls()",
    method === "vip" && threshold === 1.2 && components === 2 && axis[0] >= 1150 && axis.at(-1) <= 1250 && columns.every((j, k) => cal.axis[j] === axis[k]) && same(selected.positions, placesAbove(vip.scores, 1.2)) && same(selected.columns, selected.positions.map((j) => columns[j])) && same(Array.from(selected.axis), selected.positions.map((j) => axis[j])),
  );
  check("the mean of VIP² is 1", Math.abs(vip.scores.reduce((sum, v) => sum + v * v, 0) / vip.scores.length - 1) <= 1e-12);
  const before = [vip.scores, (await fitted.selectivityRatio()).scores];
  const renamed = await template.fit(pw.datasets.withClasses(cal, cal.classes.map((v) => ({ low: "z", medium: "y", high: "x" })[v])));
  const after = [(await renamed.vip()).scores, (await renamed.selectivityRatio()).scores];
  check("other names, and so another order, of the classes change nothing", after.every((scores, k) => relative(scores, before[k]) <= 1e-10), `${after.map((scores, k) => relative(scores, before[k]))}`);
  // The rows of the fit count, not what the caller does with the dataset or the model's copy afterwards.
  const copy = new pw.Dataset({ ...cal, X: cal.X.slice() });
  const held = await template.fit(copy);
  copy.X.fill(7);
  check("the dataset of the fit may change afterwards", gap((await held.selectivityRatio()).scores, before[1]) === 0);
  for (const model of [renamed, held]) model.dispose();
  let outcome = await rejects(() => fitted.vip({ threshold: -1 }), "INVALID_OPTION");
  check("a negative threshold: INVALID_OPTION", outcome === true, outcome);
  outcome = await rejects(() => fitted.selectivityRatio({ centre: true }), "INVALID_OPTION");
  check("an unknown option: INVALID_OPTION", outcome === true, outcome);
  fitted.dispose();
  outcome = await rejects(() => fitted.vip(), "STALE_HANDLE");
  check("a disposed model: STALE_HANDLE", outcome === true, outcome);
}
{
  // Gaps filled by missingX: "em": the ratios are of the completed rows.
  const X = Array.from({ length: cal.rows }, (_, i) => Array.from(cal.X.subarray(i * cal.cols, (i + 1) * cal.cols)));
  X[3][5] = X[17][40] = NaN;
  const fitted = await pw.pipeline(pw.plsda({ components: 2, missingX: "em" })).fit(dataset("gaps", X, cal.classes));
  const { missingEntries, imputedValues } = fitted.imputation;
  missingEntries.forEach(({ row, column }, k) => (X[row][column] = imputedValues[k]));
  const complete = await pw.pipeline(pw.plsda({ components: 2 })).fit(dataset("complete", X, cal.classes));
  const [a, b] = [await fitted.selectivityRatio(), await complete.selectivityRatio()];
  check("plsda({ missingX: \"em\" }): VIP and ratios of the completed spectra, bit for bit", gap(a.scores, b.scores) === 0 && gap((await fitted.vip()).scores, (await complete.vip()).scores) === 0);
  // One class: nothing to separate.
  const single = await pw.pipeline(pw.plsda({ components: 2 })).fit(pw.datasets.withClasses(cal, cal.classes.map(() => "beer")));
  const vip = await single.vip();
  check("one class: every VIP is NaN and none is kept", vip.scores.every(Number.isNaN) && vip.selected.positions.length === 0);
  const outcome = await rejects(() => single.selectivityRatio(), "SELECTION_FAILED");
  check("one class: the ratio is refused, SELECTION_FAILED", outcome === true, outcome);
  for (const model of [fitted, complete, single]) model.dispose();
}

// ------------------------------------------------------------------ vipSelector() and srSelector() of plsda()
console.log("\nvipSelector() and srSelector() of a fitted plsda()");
{
  // FoldPLSSelectorTest.supportsClassificationSupportingModels: a PLSDA(NumComponents=2, Scale=false), threshold 0.
  const c = importance.models.find(({ data }) => data === "foldTest");
  const data = new pw.Dataset({ ...dataset("FoldPLSSelectorTest", importance.foldTest.X, importance.foldTest.labels), y: Float64Array.from(importance.foldTest.X, (row) => row[0]) });
  const model = await pw.pipeline(pw.plsda({ components: 2 })).fit(data);
  const picks = { vip: pw.vipSelector(model, { threshold: 0 }), sr: pw.srSelector(model, { threshold: 0 }) };
  check("the classes of PATworks' FoldPLSSelectorTest", same(model.classes, ["high", "low"]));
  for (const [method, step] of Object.entries(picks)) {
    const fitted = await pw.pipeline(step, pw.pls({ components: 2 })).fit(data);
    const [{ scores }] = fitted.prepSteps;
    const own = method === "vip" ? await model.vip({ threshold: 0 }) : await model.selectivityRatio({ threshold: 0 });
    check(`FoldPLSSelectorTest, ${method}: the scores of fitted.${method === "vip" ? "vip" : "selectivityRatio"}() bit for bit, those of NumPy, every variable above 0`, gap(scores, own.scores) === 0 && relative(shares(scores), shares(c[method])) <= 1e-11 && same(fitted.keptColumns, own.selected.positions));
    fitted.dispose();
  }
  check("the step of srSelector() holds a vector per class and how many are independent", same(picks.sr.coef.map((row) => row.length), [6, 6]) && picks.sr.rank === 1);
  model.dispose();
}
{
  // Three classes, beer: the model sees SNV spectra, so does the step; then a plsda(), a pls() and a fitSteps() behind it.
  const model = await pw.pipeline(pw.snv(), pw.plsda({ components: 3 })).fit(cal);
  const steps = { vip: pw.vipSelector(model, { threshold: 1.1 }), selectivityRatio: pw.srSelector(model, { threshold: 2 }), uncentred: pw.srSelector(model, { threshold: 2000, center: false }) };
  const direct = { vip: await model.vip({ threshold: 1.1 }), selectivityRatio: await model.selectivityRatio({ threshold: 2 }), uncentred: await model.selectivityRatio({ threshold: 2000, center: false }) };
  model.dispose();
  for (const [name, step] of Object.entries(steps)) {
    const { positions } = direct[name].selected;
    const template = pw.pipeline(pw.snv(), step, pw.plsda({ components: 2 }));
    const fitted = await template.fit(cal);
    const byHand = await pw.pipeline(pw.snv(), pw.selectFeatures({ features: positions }), pw.plsda({ components: 2 })).fit(cal);
    const [a, b] = [await fitted.predict(test), await byHand.predict(test)];
    const number = await pw.pipeline(pw.snv(), step, pw.pls({ components: 2 })).fit(cal);
    const alone = await pw.fitSteps([pw.snv(), step], cal);
    check(
      `${name}: before plsda(), pls() and in fitSteps() it keeps the variables of the model (${positions.length} of ${cal.cols}), and predicts as those by hand, bit for bit`,
      positions.length > 0 && positions.length < cal.cols && same(Array.from(number.keptColumns), positions) && same(Array.from((await alone.transform(cal)).axis), positions.map((j) => cal.axis[j])) && gap(number.prepSteps[0].scores, direct[name].scores) === 0 && same(a.labels, b.labels) && gap(a.scores, b.scores) === 0,
    );
    // A recipe holds it, and a script that says so opens it: the same step, the same predictions.
    const text = JSON.stringify(pw.recipe({ study: cal, window: python.beer.window, template }));
    const opened = pw.openRecipe(text, { fittedSelectors: true });
    const again = await opened.template.fit(cal);
    check(`${name}: a recipe gives the same step and the same predictions`, same(opened.template.describe(), template.describe()) && gap((await again.predict(test)).scores, a.scores) === 0);
    let outcome = throws(() => pw.openRecipe(text), "RECIPE_FITTED");
    check(`${name}: without { fittedSelectors: true } it is refused, RECIPE_FITTED`, outcome === true, outcome);
    outcome = await pw.crossValidate(template, cal, { folds: 5 }).then(() => "no error", (error) => error.code === "CV_FAILED" && error.message.includes("patworks:modelSelection:FittedTemplate") || error.message);
    check(`${name}: crossValidate refuses it, FittedTemplate`, outcome === true, outcome);
    for (const one of [fitted, byHand, number, alone, again]) one.dispose();
  }
  // What PATworks' constructor refuses.
  const simca = await pw.pipeline(pw.simca({ components: 2 })).fit(cal);
  for (const [what, run, code, words] of [
    ["a simca() model", () => pw.vipSelector(simca), "INVALID_OPTION", "patworks:featureSelection:InvalidModel"],
    ["a template", () => pw.srSelector(pw.pipeline(pw.plsda({ components: 2 }))), "INVALID_OPTION", "patworks:featureSelection:InvalidModel"],
    ["a disposed model", () => pw.srSelector(model), "STALE_HANDLE", "disposed"],
  ]) {
    let error;
    try {
      run();
    } catch (caught) {
      error = caught;
    }
    check(`${what}: ${code}`, error?.code === code && error.message.includes(words), String(error?.message));
  }
  simca.dispose();
  const wrong = await rejects(async () => pw.pipeline(pw.snv(), { ...steps.selectivityRatio, rank: 4 }, pw.plsda({ components: 2 })).fit(cal), "INVALID_STEP");
  check("more independent vectors than there are: INVALID_STEP", wrong === true, wrong);
  // One class: a step of coefficients that are all zero is made, as from a pls() of a constant, and refused in the fit.
  const single = await pw.pipeline(pw.plsda({ components: 2 })).fit(pw.datasets.withClasses(cal, cal.classes.map(() => "beer")));
  for (const step of [pw.vipSelector(single), pw.srSelector(single)]) {
    const outcome = await pw.pipeline(step, pw.plsda({ components: 1 })).fit(cal).then(() => "no error", (error) => /\((patworks|MATLAB):[\w:]+\)$/.test(error.message) || error.message);
    check(`${step.op} of a model of one class: refused in the fit`, outcome === true, outcome);
  }
  single.dispose();
}

// ------------------------------------------------------------------ T², Q and DModX
console.log("\ndiagnostics() of plsda()");
{
  // PATworks' own departures from chemotools' numbers, as OutliersReferenceTest applies them (crates/patworks-core/tests/outliers_reference.rs).
  const within = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= Math.max(2e-9, 5e-9 * Math.abs(b[i])));
  const times = (list, factor) => list.map((v) => v * factor);
  const cases = fixture("outliers_reference.json").cases.filter((c) => c.modelKind === "plsda" && c.detectorKind !== "Leverage");
  for (const c of cases) {
    const fitted = await pw.pipeline(pw.plsda({ components: c.numComponents, scale: true })).fit(dataset(c.name, c.Xtrain, c.Ytrain));
    const [own, fresh] = [await fitted.diagnostics(), await fitted.diagnostics(dataset("new", c.Xtest, null))];
    const n = c.numSamples;
    const [field, limit, ownFactor, freshFactor, limitFactor] = {
      HotellingT2: ["t2", "t2", (n - 1) / n, (n - 1) / n, (n + 1) / n],
      QResiduals: ["q", "q", 1, 1, 1],
      DModX: ["dmodx", "dmodx", Math.sqrt(n / (n - c.numComponents - 1)), 1, 1],
    }[c.detectorKind];
    check(
      `PATworks OutliersReferenceTest ${c.name}: ${own.rows.length} calibration rows, ${fresh.rows.length} new rows, the limit`,
      within(own.rows.map((row) => row[field]), times(c.calStats, ownFactor)) && within(fresh.rows.map((row) => row[field]), times(c.testStats, freshFactor)) && within([fresh.limits[limit]], times(c.criticalValue, limitFactor)),
    );
    fitted.dispose();
  }
  check("three cases of PATworks", cases.length === 3);

  const two = (data) => pw.datasets.withClasses(data, data.classes.map((v) => (v === "low" ? v : "other")));
  const apart = (a, b) => (a.length === b.length ? Math.max(...Array.from(a, (v, i) => Math.abs(v - b[i]) / Math.abs(b[i]))) : Infinity);
  let worst = 0;
  let alike = true;
  for (const c of importance.outliers) {
    const [ours, theirs] = c.data === "beer" ? [cal, test] : [two(cal), two(test)];
    const fitted = await pw.pipeline(pw.snv(), pw.plsda({ components: c.numComponents, scale: c.scale })).fit(ours);
    const { confidence } = c;
    const [own, fresh] = [await fitted.diagnostics(undefined, { confidence }), await fitted.diagnostics(theirs, { confidence })];
    for (const [result, expected] of [[own, c.own], [fresh, c.new]]) for (const field of ["t2", "q", "dmodx"]) worst = Math.max(worst, apart(result.rows.map((row) => row[field]), expected[field]));
    worst = Math.max(worst, apart(Object.keys(c.limits).map((name) => own.limits[name]), Object.values(c.limits)));
    // The table of sampleDiagnostics() has the same T² and Q of both, and the archetypes come from the same ratios.
    const rows = [...own.rows, ...fresh.rows];
    const joined = (await fitted.sampleDiagnostics(c.data === "beer" ? window(beer) : two(window(beer)), { confidence })).rows;
    const byId = new Map(joined.map((row) => [row.id, row]));
    alike &&= joined.length === rows.length && rows.every((row) => byId.get(row.id).t2 === row.t2 && byId.get(row.id).q === row.q && byId.get(row.id).reducedT2 === row.t2Ratio && byId.get(row.id).reducedQ === row.qRatio);
    fitted.dispose();
  }
  check(`${importance.outliers.length} models of NumPy: T², Q, DModX and six limits`, worst <= 1e-9, `${worst}`);
  console.log(`    worst ${worst.toExponential(1)} relative (limit 1e-9)`);
  check("T², Q and their ratios are those of sampleDiagnostics(), bit for bit", alike);
}
{
  const template = pw.pipeline(pw.snv(), pw.plsda({ components: 3 }));
  const fitted = await template.fit(cal);
  const own = await fitted.diagnostics();
  check("the calibration rows given again, as such, are those without a dataset", same(await fitted.diagnostics(cal, { cohort: "calibration" }), own) && own.cohort === "calibration" && same(own.rows.map((row) => row.id), cal.ids) && own.components === 3);
  const fresh = await fitted.diagnostics(cal);
  check("... and otherwise new ones: their T², against the limit for new rows", gap(fresh.rows.map((row) => row.t2), own.rows.map((row) => row.t2)) === 0 && fresh.rows.every((row) => row.t2Ratio === row.t2 / fresh.limits.t2) && fresh.limits.t2 > fresh.limits.t2Calibration);
  // A sample that is something else.
  const other = new pw.Dataset({ ...test, X: test.X.map((v, k) => (k > 40 && k < 60 ? v + 0.05 : v)) });
  const [strange, usual] = (await fitted.diagnostics(other)).rows;
  check("a band that no class has: far beyond the Q limit, where the class says nothing", strange.beyond && strange.qRatio > 10 && usual.qRatio < 10 && (await fitted.predict(other)).labels[0] !== null, `${strange.qRatio} ${usual.qRatio}`);
  {
    // ... but a blend of the classes, here of marks on every third variable, stays in the plane of the model: README and the Library say so.
    let state = 1;
    const u = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const spectra = (rows, mark) => Array.from({ length: rows }, (_, i) => {
      const [a, b] = [3 * u(), 2 * u()];
      return Array.from({ length: 12 }, (_, j) => 2 + a * Math.sin(j / 3) + b * Math.cos(j / 2) + mark(i, j) + 0.2 * (u() - 0.5));
    });
    const known = dataset("three classes", spectra(60, (i, j) => (j % 3 === i % 3 ? 1.2 : 0)), Array.from({ length: 60 }, (_, i) => `c${i % 3}`));
    const blends = dataset("blends", spectra(20, () => 0.4), null);
    const byPls = await pw.pipeline(pw.plsda({ components: 4 })).fit(known);
    const bySimca = await pw.pipeline(pw.simca({ components: 2 })).fit(known);
    const inside = (await byPls.diagnostics(blends)).rows.filter((row) => !row.beyond && row.dmodxRatio <= 1).length;
    const given = async (model, data) => (await model.predict(data)).labels.filter((label) => label !== null).length;
    const counts = [inside, await given(byPls, blends), await given(bySimca, blends), await given(bySimca, known)];
    check(`20 blends of the classes: ${counts[0]} inside every limit, ${counts[1]} given a class by plsda(), ${counts[2]} by simca(), which knows ${counts[3]} of its own 60`, counts[0] >= 18 && counts[1] === 20 && counts[2] === 0 && counts[3] >= 55);
    const advice = readFileSync(new URL("../docs/library/classification.md", import.meta.url), "utf8").split(/^## /m).find((entry) => entry.startsWith("PLSDA\n"));
    check("the Library does not offer Q in the place of SIMCA", /use SIMCA\. The Q residual misses a blend/.test(advice));
    for (const model of [byPls, bySimca]) model.dispose();
  }
  const unlabelled = await fitted.diagnostics(new pw.Dataset({ ...test, classes: null, className: null }));
  check("new rows need no class", same(unlabelled, await fitted.diagnostics(test)));
  for (const [what, run, code] of [
    ["other rows as those of the calibration", () => fitted.diagnostics(test, { cohort: "calibration" }), "NOT_CALIBRATION"],
    ["a confidence of 1", () => fitted.diagnostics(test, { confidence: 1 }), "INVALID_OPTION"],
    ["an unknown option", () => fitted.diagnostics(test, { limit: 1 }), "INVALID_OPTION"],
    ["another axis", () => fitted.diagnostics(beer.role("test")), "AXIS_MISMATCH"],
    ["missingX behind a step", () => fitted.diagnostics(test, { missingX: "pmp" }), "INVALID_OPTION"],
  ]) {
    const outcome = await rejects(run, code);
    check(`${what}: ${code}`, outcome === true, outcome);
  }
  fitted.dispose();
  const outcome = await rejects(() => fitted.diagnostics(), "STALE_HANDLE");
  check("a disposed model: STALE_HANDLE", outcome === true, outcome);
}
{
  // Gaps behind an imputer: as the spectra that the imputer filled.
  const holes = (data, at) => new pw.Dataset({ ...data, X: data.X.map((v, k) => (at.includes(k) ? NaN : v)) });
  const [calGaps, testGaps] = [holes(cal, [5, 3 * cal.cols + 40]), holes(test, [77, 2 * cal.cols + 9])];
  const behind = await pw.pipeline(pw.fittedImputerStep(), pw.snv(), pw.plsda({ components: 2 })).fit(calGaps);
  const imputer = await pw.fitSteps([pw.fittedImputerStep()], calGaps);
  const whole = await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(await imputer.transform(calGaps));
  check(
    "gaps behind fittedImputerStep(): as the spectra it filled, bit for bit",
    same(await behind.diagnostics(testGaps), await whole.diagnostics(await imputer.transform(testGaps))) && same(await behind.diagnostics(), await whole.diagnostics()),
  );
  // The model's own missingX: T² of the scores of predict(), Q over what was measured.
  const em = await pw.pipeline(pw.plsda({ components: 2, missingX: "em" })).fit(calGaps);
  const waiting = em.diagnostics(testGaps);
  const { scores } = await em.predict(testGaps);
  const variance = [0, 1].map((a) => {
    const t = Array.from({ length: cal.rows }, (_, i) => em.scores[i * 2 + a]);
    const mean = t.reduce((sum, v) => sum + v, 0) / t.length;
    return t.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (t.length - 1);
  });
  em.dispose(); // at once: the statistics are of the model as it was at the call
  const { rows } = await waiting;
  const t2 = rows.map((_, i) => scores[2 * i] ** 2 / variance[0] + scores[2 * i + 1] ** 2 / variance[1]);
  check("new rows with gaps: T² of the scores that predict() estimates, numMissing, no DModX, and Q; also when dispose() follows the call", relative(rows.map((row) => row.t2), t2) <= 1e-9 && same(rows.map((row) => row.numMissing ?? 0), rows.map((_, i) => ([0, 2].includes(i) ? 1 : 0))) && Number.isNaN(rows[0].dmodx) && rows[0].q > 0 && rows[1].dmodx > 0, `${relative(rows.map((row) => row.t2), t2)}`);
  for (const model of [behind, imputer, whole]) model.dispose();
  // One class: no component, so no T² limit; said, not taken for "inside".
  const single = await pw.pipeline(pw.plsda({ components: 2 })).fit(pw.datasets.withClasses(cal, cal.classes.map(() => "beer")));
  const none = await single.diagnostics(test);
  check("one class: no T² limit, no row beyond it, and a warning that says why", Number.isNaN(none.limits.t2) && none.warnings.some((text) => text.startsWith("The T² limit is undefined: no component could be extracted")), JSON.stringify(none.warnings));
  single.dispose();
}

// ------------------------------------------------------------------ where T² and Q come from
console.log("\nmodelContributions() of plsda()");
{
  // Two routes: the pls() of several responses whose references are the class indicators (its contributions are held to NumPy in check_responses.mjs), and the sums, which are T² and Q of diagnostics().
  const lists = ["qAmplitude", "t2Amplitude", "qContributions", "t2Contributions"];
  const { y: _y, responseName: _name, responseUnit: _unit, ...bare } = cal;
  const ofLargest = (a, b) => (a.length === b.length ? Math.max(...a.map((v, i) => Math.abs(v - b[i]))) / Math.max(...b.map(Math.abs)) : Infinity);
  let [worst, worstSum] = [0, 0];
  let alike = true;
  for (const [components, scale, algorithm] of [[1, false, 1], [3, false, 1], [3, true, 1], [2, true, 2]]) {
    const fitted = await pw.pipeline(pw.snv(), pw.plsda({ components, scale, algorithm })).fit(cal);
    const indicators = new pw.Dataset({ ...bare, classes: null, className: null, Y: Float64Array.from(cal.classes.flatMap((one) => fitted.classes.map((other) => Number(one === other)))), responseNames: fitted.classes.map((one) => `is ${one}`) });
    const twin = await pw.pipeline(pw.snv(), pw.pls({ components, scale, algorithm: `ikpls${algorithm}` })).fit(indicators);
    for (const data of [cal, test]) {
      const [split, other, { rows }] = [await fitted.modelContributions(data), await twin.modelContributions(data), await fitted.diagnostics(data)];
      for (const list of lists) worst = Math.max(worst, ofLargest(split[list].flatMap((row) => Array.from(row)), other[list].flatMap((row) => Array.from(row))));
      for (const [list, field, whole] of [["qContributions", "q", "qResiduals"], ["t2Contributions", "t2", "hotellingT2"]]) {
        const own = rows.map((row) => row[field]);
        worstSum = Math.max(worstSum, ofLargest(split[list].map((row) => row.reduce((sum, v) => sum + v, 0)), own), ofLargest(Array.from(split[whole]), own));
      }
      alike &&= split.definedT2 && same([split.ids, split.columns.length, split.validComponents], [data.ids, cal.cols, Array(components).fill(true)]) && same(Array.from(split.axis), Array.from(cal.axis));
    }
    fitted.dispose(), twin.dispose();
  }
  check("those of the pls() of the class indicators, 4 models, calibration and new rows, 1e-9 of the largest", worst <= 1e-9, `${worst}`);
  check("... whose sums are T² and Q of diagnostics(), 1e-9 of the largest", worstSum <= 1e-9, `${worstSum}`);
  check("... with the axis and the ids of the rows", alike);
  const chosen = await pw.pipeline(pw.selectFeatures({ features: [3, 40, 41, 90] }), pw.plsda({ components: 2 })).fit(cal);
  check("behind a selection they are of the wavelengths that reach the model", same(Array.from((await chosen.modelContributions(test)).columns), [3, 40, 41, 90]));
  const single = await pw.pipeline(pw.plsda({ components: 2 })).fit(pw.datasets.withClasses(cal, cal.classes.map(() => "beer")));
  const alone = await single.modelContributions(test);
  check("one class has no component: Q is all there is, and T² is said to be undefined", alone.definedT2 === false && same(alone.validComponents, [false, false]) && Array.from(alone.hotellingT2).every(Number.isNaN) && ofLargest(Array.from(alone.qResiduals), (await single.diagnostics(test)).rows.map((row) => row.q)) <= 1e-9);
  for (const [what, run, code] of [
    ["a class, which a plsda() has no model of", () => chosen.modelContributions(test, { class: "low" }), "INVALID_OPTION"],
    ["another convention", () => chosen.modelContributions(test, { convention: "vendor" }), "INVALID_OPTION"],
    ["another axis", () => chosen.modelContributions(beer.role("test")), "AXIS_MISMATCH"],
    ["a disposed model", () => (chosen.dispose(), chosen.modelContributions(test)), "STALE_HANDLE"],
  ]) {
    const outcome = await rejects(run, code);
    check(`${what}: ${code}`, outcome === true, outcome);
  }
}

// ------------------------------------------------------------------ foldPLSSelector with a plsda() behind it
console.log("\nfoldPLSSelector({ supportModel: plsda() }) before a classifier");
const chooses = (options, components = 2, scale = false, algorithm = 1) => pw.foldPLSSelector({ ...options, supportModel: pw.plsda({ components, scale, algorithm }) });
const venetian = { method: "venetian", folds: 5 };
{
  // FoldPLSSelectorTest.supportsClassificationSupportingModels: AbsTol=0.
  const data = dataset("FoldPLSSelectorTest", importance.foldTest.X, importance.foldTest.labels);
  for (const method of ["vip", "sr"]) {
    const fitted = await pw.pipeline(chooses({ method, threshold: 0 }), pw.plsda({ components: 2 })).fit(data);
    const model = await pw.pipeline(pw.plsda({ components: 2 })).fit(data);
    const own = method === "vip" ? await model.vip({ threshold: 0 }) : await model.selectivityRatio({ threshold: 0 });
    const [selector] = fitted.selectors;
    check(`PATworks FoldPLSSelectorTest, "${method}": the scores of the fitted model, bit for bit, and its variables`, same(fitted.classes, ["high", "low"]) && gap(selector.scores, own.scores) === 0 && same(selector.columns, own.selected.columns));
    fitted.dispose();
    model.dispose();
  }
}
{
  let worst = 0;
  let labels = true;
  let kept = true;
  let bits = true;
  const two = pw.datasets.withClasses(cal, cal.classes.map((v) => (v === "low" ? v : "other")));
  for (const c of importance.selection) {
    const data = c.data === "beer" ? cal : two;
    const selector = chooses({ method: c.method, ...(c.topK === null ? { threshold: c.threshold } : { topK: c.topK }) }, c.supportComponents, c.scale);
    const template = pw.pipeline(pw.snv(), selector, pw.plsda({ components: c.outOfFold.length }));
    const fitted = await template.fit(data);
    const [{ scores, columns }] = fitted.selectors;
    worst = Math.max(worst, c.method === "sr" ? relative(shares(scores), shares(c.scores)) : relative(scores, c.scores));
    kept &&= same(columns, c.kept) && same(fitted.keptColumns, c.kept);
    const model = await pw.pipeline(pw.snv(), pw.plsda({ components: c.supportComponents, scale: c.scale })).fit(data);
    bits &&= gap(scores, (c.method === "sr" ? await model.selectivityRatio() : await model.vip()).scores) === 0;
    const cv = await pw.crossValidate(template, data, venetian);
    labels &&= cv.outOfFold.every((own, a) => same(own, c.outOfFold[a]));
    fitted.dispose();
    model.dispose();
  }
  check(`${importance.selection.length} selectors of NumPy: scores, variables kept, and the labels of every fold with 1 to 4 components, chosen in each fold`, worst <= 1e-11 && kept && labels, `${worst}, kept ${kept}, labels ${labels}`);
  console.log(`    worst ${worst.toExponential(1)} (limit 1e-11)`);
  check("the scores are those of vip() and selectivityRatio() of the same model, bit for bit", bits);
}
{
  const byHand = async (template, data) => {
    const labels = new Array(data.rows);
    for (let f = 0; f < 5; f++) {
      const [train, held] = [true, false].map((trains) => Array.from({ length: data.rows }, (_, i) => i).filter((i) => (i % 5 !== f) === trains));
      const fitted = await template.fit(data.take(train));
      (await fitted.predict(data.take(held))).labels.forEach((label, k) => (labels[held[k]] = label));
      fitted.dispose();
    }
    return labels;
  };
  const selector = chooses({ topK: 20 });
  const template = (model = pw.plsda({ components: 3 })) => pw.pipeline(pw.snv(), selector, model);
  for (const model of [pw.plsda({ components: 3 }), pw.simca({ components: 2 }), pw.knn({ neighbors: 3 }), pw.discriminantAnalysis({ regularization: 0.5 }), pw.randomForestClassifier({ numTrees: 20 })]) {
    const cv = await pw.crossValidate(template(model), cal, venetian);
    check(`before ${model.op}: crossValidate is the refit of every fold by hand`, same(cv.predictions.labels, await byHand(template(model), cal)));
  }
  // What the held-out rows are must not reach the choice: other classes for them change no prediction, and spectra dealt out among them take theirs along.
  const [train, held] = [true, false].map((trains) => Array.from({ length: cal.rows }, (_, i) => i).filter((i) => (i % 4 !== 0) === trains));
  const splits = [{ trainIndices: train, testIndices: held }];
  const X = cal.X.slice();
  held.forEach((row, k) => X.set(cal.X.subarray(held.at(-1 - k) * cal.cols, (held.at(-1 - k) + 1) * cal.cols), row * cal.cols));
  const classes = cal.classes.map((v, i) => (train.includes(i) ? v : v === "low" ? "high" : "low"));
  const [before, after] = await Promise.all([cal, new pw.Dataset({ ...cal, X, classes })].map(async (d) => (await pw.crossValidate(template(), d, { splits })).splitPredictions[0].labels));
  check("held-out rows with other classes and in another order: every spectrum keeps its label", same(after.toReversed(), before) && !same(after, before), JSON.stringify([before, after]));

  const cv = await pw.crossValidate(template(), cal, venetian);
  const counts = [10, 20, 60];
  const grid = await pw.gridSearch((s) => pw.pipeline(pw.snv(), chooses({ topK: s.topK }), pw.plsda({ components: s.components })), { topK: counts, components: [1, 2, 3] }, cal, { ...venetian, scoring: "balancedAccuracy" });
  const path = await pw.plsdaPathSearch(counts.map((topK) => [pw.snv(), chooses({ topK })]), [1, 2, 3], cal, venetian);
  check("gridSearch: its candidate is that crossValidate", grid.results.find((r) => r.parameters.topK === 20 && r.parameters.components === 3).score === cv.score && grid.results.every((r) => r.status === "passed"));
  check("plsdaPathSearch: the scores and the choice of gridSearch", path.results.every((r) => r.selectionScore === grid.results.find(({ parameters: s }) => s.topK === counts[r.candidate] && s.components === r.components).score) && path.bestScore === grid.bestScore && counts[path.bestCandidate] === grid.bestParameters.topK && path.bestComponents === grid.bestParameters.components && same(path.bestEstimator.keptColumns, grid.bestEstimator.keptColumns), JSON.stringify([path.results.map((r) => r.selectionScore), grid.results.map((r) => r.score)]));
  // The classes are shuffled before the selector sees them.
  const settings = { numPermutations: 5, seed: 4 };
  const permuted = await pw.permutationTest(template(), cal, { ...settings, cv: { ...venetian, scoring: "balancedAccuracy" } });
  const asFunction = await pw.permutationTest(async (d) => ({ score: (await pw.crossValidate(template(), d, venetian)).score, scoring: "balancedAccuracy" }), cal, settings);
  check("permutationTest: the statistic of crossValidate, and every shuffle chooses for itself", permuted.observedStatistic === cv.score && same(Array.from(permuted.nullStatistics), Array.from(asFunction.nullStatistics)) && permuted.nullStatistics.some((v) => v !== cv.score));
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch((s) => pw.pipeline(pw.snv(), chooses({ topK: s.topK }), pw.plsda({ components: 3 })), { topK: counts }, train, inner), cal, { ...venetian, numInnerFolds: 4 });
  check("nestedValidate chooses topK in every outer fold", nested.foldScores.length === 5 && nested.predictions.labels.every((v) => cal.classes.includes(v)));

  // A recipe and back; a file may write the options as PATworks does.
  const recipe = pw.recipe({ study: beer, window: python.beer.window, template: template(), validation: venetian });
  check("recipe(): the selector with every option", same(recipe.steps[1], { op: "FoldPLSSelector", version: 1, Method: "vip", TopK: 20, SupportModel: { op: "plsda", NumComponents: 2, Scale: false, Algorithm: 1 } }), JSON.stringify(recipe.steps[1]));
  const opened = pw.openRecipe(JSON.stringify(recipe)).template;
  const [a, b] = [await template().fit(cal), await opened.fit(cal)];
  const [p, q] = [await a.predict(test), await b.predict(test)];
  check("openRecipe(): the same template, variables and predictions", same(opened.describe(), template().describe()) && same(a.keptColumns, b.keptColumns) && same(p.labels, q.labels) && gap(p.decision, q.decision) === 0);
  for (const model of [a, b, path.bestEstimator, grid.bestEstimator]) model.dispose();

  // Class labels that are numbers, algorithm 2, and an imputer of a later family before the selector.
  const numbered = pw.datasets.withClasses(cal, cal.classes.map((v) => ({ high: 10, medium: 9, low: 2 })[v]));
  const keeps = async (data, ...steps) => {
    const fitted = await pw.pipeline(...steps, pw.plsda({ components: 3 })).fit(data);
    const columns = fitted.keptColumns.slice();
    fitted.dispose();
    return columns;
  };
  const usual = await keeps(cal, pw.snv(), selector);
  check("numbers as classes, algorithm 2, or a step of another family before it: the same variables", same(await keeps(numbered, pw.snv(), selector), usual) && same(await keeps(cal, pw.snv(), chooses({ topK: 20 }, 2, false, 2)), usual) && same(await keeps(cal, pw.pcaImputerStep({ numComponents: 2 }), pw.snv(), selector), usual));
  check("the reference values do not count", same(await keeps(new pw.Dataset({ ...cal, y: Float64Array.from(cal.y).reverse() }), pw.snv(), selector), usual));

  // screenPLSDA() gives its stages the classes: every model is that of crossValidate(), on folds and on splits.
  const stages = { scatter: [null, pw.snv()], select: [null, selector, chooses({ method: "sr", topK: 12 }, 3, true), pw.featureUnion([["picked", selector], ["scores", pw.pca({ numComponents: 2 })]])] };
  const repeated = (await pw.makeSplits(cal, { method: "stratified", labels: true, numFolds: 4, numRepeats: 2 })).splits;
  for (const [how, folds] of [["folds", { foldIds: cal.ids.map((_, i) => i % 5) }], ["repeated splits", { splits: repeated }]]) {
    const screen = await pw.screenPLSDA(stages, [1, 3], cal, { ...folds, topK: 16 });
    const alike = await Promise.all(screen.models.map(async (m) => {
      const cv = await pw.crossValidate(pw.pipeline(...(screen.plan[m.pipelineId].recipe === "none" ? [] : Object.values(screen.plan[m.pipelineId].steps).filter(Boolean)), pw.plsda({ components: m.numComponents })), cal, { ...folds, scoring: "balancedAccuracy" });
      return Math.abs(1 - m.balancedErrorCV - cv.score) <= 1e-12;
    }));
    const best = screen.models[screen.bestModelId];
    const again = await pw.pipeline(...Object.values(screen.plan[best.pipelineId].steps).filter(Boolean), pw.plsda({ components: best.numComponents })).fit(cal);
    check(`screenPLSDA() with it in a stage and in a branch, on ${how}: the ${screen.models.length} balanced errors of crossValidate(), and its model`, screen.models.length === 16 && screen.models.every((m) => m.status === "passed") && alike.every(Boolean) && same((await screen.bestEstimator.predict(cal)).labels, (await again.predict(cal)).labels), JSON.stringify(alike));
  }

  // A dataset with several numeric responses besides: a classifier reads none of them.
  const several = new pw.Dataset({ ...Object.fromEntries(Object.entries(cal).filter(([key]) => !["y", "responseName", "responseUnit"].includes(key))), Y: Float64Array.from({ length: 2 * cal.rows }, (_, k) => cal.y[k >> 1] * (k % 2 ? 100 : 1)), responseNames: ["first", "second"], responseUnits: ["%", "mg"] });
  const ends = pw.pipeline(pw.snv(), selector, pw.plsda({ components: 3 }));
  for (const [route, run, of] of [
    ["fit", async (d) => (await (await ends.fit(d)).predict(cal)).labels],
    ["crossValidate, folds", async (d) => pw.crossValidate(ends, d, { folds: 5 }), (r) => [r.predictions.labels, r.metrics, r.warnings]],
    ["crossValidate, splits", async (d) => pw.crossValidate(ends, d, { splits: repeated }), (r) => [r.pooledPredictions.labels, r.metrics, r.warnings, "rmsePerResponse" in r]],
    ["gridSearch", (d) => pw.gridSearch(({ k }) => pw.pipeline(pw.snv(), selector, pw.plsda({ components: k })), { k: [1, 3] }, d, { splits: repeated }), (r) => [r.results.map((x) => x.score), r.warnings]],
    ["permutationTest", (d) => pw.permutationTest(ends, d, { numPermutations: 5, cv: { splits: repeated } }), (r) => [r.pValue, r.warnings]],
    ["screenPLSDA", (d) => pw.screenPLSDA(stages, [1], d, { splits: repeated, refit: false }), (r) => [r.models.map((m) => m.balancedErrorCV), r.warnings]],
    ["plsdaPathSearch", (d) => pw.plsdaPathSearch([[selector]], [1, 2], d, { splits: repeated }), (r) => [r.bestScore, r.warnings]],
  ]) {
    const [one, both] = await Promise.all([cal, several].map(async (d) => (of ?? ((r) => r))(await run(d))));
    check(`a dataset with two numeric responses besides its classes, ${route}: what one gives`, same(one, both), JSON.stringify([one, both]).slice(0, 300));
  }

  for (const [what, run, code, words] of [
    ['method "coefficient"', () => chooses({ method: "coefficient", topK: 5 }), "INVALID_OPTION", /InvalidSupportingModel/],
    ['"sr" without a limit', () => pw.pipeline(chooses({ method: "sr" }), pw.plsda({ components: 2 })).fit(cal), "INVALID_STEP", /ThresholdRequired/],
    ["before pls()", () => pw.pipeline(selector, pw.pls({ components: 2 })), "UNSUPPORTED_PIPELINE", /learns from class labels, and a pipeline that ends with no classifier has none/],
    ["before pls(), in a branch", () => pw.pipeline(pw.featureUnion([["picked", selector]]), pw.pls({ components: 2 })), "UNSUPPORTED_PIPELINE", /^Branch "picked": /],
    ["in fitSteps()", () => pw.fitSteps([selector], cal), "UNSUPPORTED_PIPELINE", /and fitSteps\(\) has none/],
    ["a pls() behind it, in screenPLSDA()", () => pw.screenPLSDA({ select: [null, pw.foldPLSSelector({ topK: 5 })] }, [1, 2], cal), "UNSUPPORTED_PIPELINE", /Use foldPLSSelector with a plsda\(\) as its supportModel/],
    ["a pls() behind it, before plsda()", () => pw.pipeline(pw.foldPLSSelector({ topK: 5 }), pw.plsda({ components: 2 })), "UNSUPPORTED_PIPELINE", /Use foldPLSSelector with a plsda\(\) as its supportModel/],
    ["one class", () => pw.pipeline(selector, pw.plsda({ components: 2 })).fit(pw.datasets.withClasses(cal, cal.classes.map(() => "beer"))), "INVALID_STEP", /patworks:featureSelection:/],
    ["no classes", () => pw.pipeline(selector, pw.plsda({ components: 2 })).fit(pw.datasets.fromJSON(beerJson).role("calibration")), "NO_CLASSES", /./],
    ["rows of one class", () => pw.pipeline(chooses({ topK: 5 }), pw.simca({ components: 2 })).fit(pw.datasets.withClasses(cal, cal.classes.map(() => "beer"))), "INVALID_STEP", /These rows are all of one class, and the PLS-DA behind FoldPLSSelector finds the variables that separate at least two.*InvalidTopK/],
    ["... with a threshold", () => pw.pipeline(chooses({ threshold: 1 }), pw.simca({ components: 2 })).fit(pw.datasets.withClasses(cal, cal.classes.map(() => "beer"))), "INVALID_STEP", /These rows are all of one class.*NoFeaturesSelected/],
    ['... with "sr"', () => pw.pipeline(chooses({ method: "sr", topK: 5 }), pw.simca({ components: 2 })).fit(pw.datasets.withClasses(cal, cal.classes.map(() => "beer"))), "INVALID_STEP", /These rows are all of one class/],
    ["a supporting model with too many components, which says whose they are", () => pw.pipeline(chooses({ topK: 5 }, 41), pw.plsda({ components: 2 })).fit(cal), "INVALID_STEP", /The supporting model of the selector: .*TooManyComponents/],
    ["in an interval search, which takes no selector", () => pw.intervalPLSSearch(cal, { width: 10, steps: [selector] }), "INVALID_OPTION", /^The preprocessing of an interval search holds preprocessing steps only/],
    ["more components than rows", () => pw.pipeline(chooses({ topK: 5 }, 41), pw.plsda({ components: 2 })).fit(cal), "INVALID_STEP", /TooManyComponents/],
    ["a plsda() that fills gaps", () => pw.pipeline(pw.foldPLSSelector({ topK: 5, supportModel: pw.plsda({ components: 2, missingX: "em" }) }), pw.plsda({ components: 2 })).fit(cal), "INVALID_STEP", /missingX/],
  ]) {
    let error = null;
    try {
      await run();
    } catch (e) {
      error = e;
    }
    check(`refused, ${what}: ${code}`, error?.code === code && words.test(error.message), error ? `${error.code}: ${error.message}` : "no error");
  }
}

// ------------------------------------------------------------------ the PLS inside
console.log("\nThe latent variables, coefficients and rebuilt spectra of a fitted plsda()");
{
  for (const c of patworks.models) {
    const model = await pw.pipeline(pw.plsda({ components: c.numComponents, scale: c.scale, algorithm: c.algorithm })).fit(dataset("train", c.Xtrain, c.labels));
    const latent = await model.latentVariables();
    const k = c.numComponents;
    const s = signs(latent.xWeights, c.xWeights, k);
    // (The oracle's intercept is that of centred spectra; PATworks gives the one that adds to spectra as they are.)
    const { scores, columns } = await model.transform(dataset("new", c.Xtest, null));
    const far = Math.max(gap(signed(latent.xWeights, s), c.xWeights), gap(latent.coefficients, c.coef), gap(latent.intercept, c.intercept.map(([mean], j) => mean - c.coef[j].reduce((sum, b, i) => sum + b * c.xMean[0][i], 0))), gap(signed(scores, s), c.testXScores));
    check(`${c.name}: PATworks' weights, coefficients, intercept and scores of new rows (${far.toExponential(1)} <= 2e-10)`, far <= 2e-10 && same(latent.classes, c.classes) && columns === k && latent.algorithm === `ikpls${c.algorithm}` && latent.yLoadings.length === c.classes.length * k);
    model.dispose();
  }
  // The same model by another door: a pls() of several responses, the indicators of the classes.
  const model = await pw.pipeline(pw.snv(), pw.plsda({ components: 3 })).fit(cal);
  const classes = model.classes;
  const Y = Float64Array.from(cal.classes.flatMap((label) => classes.map((one) => Number(one === label))));
  const { y, responseName, responseUnit, ...rest } = cal;
  const twin = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(new pw.Dataset({ ...rest, Y, responseNames: classes.map(String) }));
  const [own, theirs] = [await model.latentVariables(), await twin.latentVariables()];
  const keys = ["xScores", "xWeights", "xRotations", "xLoadings", "yLoadings", "explainedXVarianceRatio", "explainedYVarianceRatio"];
  check("as a pls() of the class indicators: every number of latentVariables()", keys.every((key) => gap(own[key], theirs[key]) <= 1e-12) && gap(own.coefficients, twin.coef) <= 1e-11 && gap(own.intercept, twin.intercept) <= 1e-11);
  const { scores } = await model.transform(test);
  check("transform(): the scores that predict() gives", gap(scores, (await model.predict(test)).scores) === 0);
  const [back, other] = [await model.inverseTransform(scores), await twin.inverseTransform(scores)];
  const { rows } = await model.diagnostics(test);
  const seen = pw.preprocess(test, [pw.snv()]);
  const q = rows.map((_, i) => back.X.subarray(i * back.cols, (i + 1) * back.cols).reduce((sum, v, j) => sum + (seen.X[i * back.cols + j] - v) ** 2, 0));
  check("inverseTransform(): the spectra that Q is measured from, and those of the pls()", gap(back.X, other.X) <= 1e-12 && gap(q, rows.map((row) => row.q)) <= 1e-12 && gap(back.axis, test.axis) === 0);
  // Indicators from indicator scores: with as many components as the indicators have directions they come back.
  const u = (await twin.transform(new pw.Dataset({ ...rest, Y, responseNames: classes.map(String) }), { yScores: true })).yScores;
  check("... and the class indicators from their own scores", gap((await model.inverseTransform(own.xScores, { yScores: u })).Y, Y) <= 1e-9);
  const coefficients = Array.from(test.ids, (_, i) => classes.map((_, k) => own.intercept[k] + seen.X.subarray(i * seen.cols, (i + 1) * seen.cols).reduce((sum, v, j) => sum + v * own.coefficients[k * seen.cols + j], 0)));
  check("the coefficients give the class values of the pls()", gap(coefficients, (await twin.predict(test)).values) <= 1e-9);
  const holed = new pw.Dataset({ ...test, X: test.X.map((v, k) => (k === 3 ? NaN : v)) });
  const em = await pw.pipeline(pw.plsda({ components: 2, missingX: "em" })).fit(new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (k === 7 ? NaN : v)) }));
  check("a new row with gaps has scores after a fit that takes them", gap((await em.transform(holed)).scores, (await em.predict(holed)).scores) === 0);
  let outcome = await rejects(() => model.transform(test, { yScores: true }), "UNSUPPORTED_MODEL");
  check("yScores are refused: PATworks takes no labels there", outcome === true, outcome);
  model.dispose();
  for (const run of [() => model.latentVariables(), () => model.transform(test), () => model.inverseTransform(scores)]) {
    outcome = await rejects(run, "STALE_HANDLE");
    check("after dispose(): STALE_HANDLE", outcome === true, outcome);
  }
}

// ------------------------------------------------------------------ API rules
console.log("\nAPI rules");
{
  const noClasses = pw.datasets.fromJSON(beerJson).role("calibration");
  let outcome = await rejects(() => pw.pipeline(pw.plsda({ components: 2 })).fit(noClasses), "NO_CLASSES");
  check("fitting without class labels: NO_CLASSES", outcome === true, outcome);
  outcome = throws(() => pw.plsda({ components: 0 }), "INVALID_OPTION");
  check("plsda() without a valid component count: INVALID_OPTION", outcome === true, outcome);
  outcome = throws(() => pw.plsda({ components: 2, algorithm: 3 }), "INVALID_OPTION");
  check("plsda() algorithm 3: INVALID_OPTION", outcome === true, outcome);
  outcome = throws(() => pw.plsda({ components: 2, numComponents: 2 }), "INVALID_OPTION");
  check("plsda() unknown option: INVALID_OPTION", outcome === true, outcome);
  outcome = throws(() => pw.pipeline(pw.plsda({ components: 2 }), pw.pls({ components: 2 })), "UNSUPPORTED_PIPELINE");
  check("plsda() before another model: UNSUPPORTED_PIPELINE", outcome === true, outcome);
  outcome = throws(() => pw.pipeline(pw.plsda({ components: 2 }), pw.snv(), pw.plsda({ components: 2 })), "UNSUPPORTED_PIPELINE");
  check("plsda() before a step: UNSUPPORTED_PIPELINE", outcome === true, outcome);
  outcome = throws(() => pw.datasets.withClasses(cal, cal.classes.slice(1)), "SHAPE_MISMATCH");
  check("withClasses with one label too few: SHAPE_MISMATCH", outcome === true, outcome);
  outcome = throws(() => pw.datasets.withClasses(cal, cal.classes.map((c, i) => (i ? c : ""))), "INVALID_LABELS");
  check("withClasses with an empty label: INVALID_LABELS", outcome === true, outcome);
  outcome = await rejects(() => pw.pipeline(pw.plsda({ components: 41 })).fit(cal), "COMPONENTS_UNAVAILABLE");
  check("more components than rows: COMPONENTS_UNAVAILABLE", outcome === true, outcome);
  outcome = await rejects(() => pw.crossValidate(pw.pipeline(pw.plsda({ components: 40 })), cal, { folds: 5 }), "COMPONENTS_UNAVAILABLE");
  check("crossValidate beyond the training folds: COMPONENTS_UNAVAILABLE", outcome === true, outcome);
  outcome = await rejects(() => pw.plsdaPathSearch([[]], [1, 2], cal, { modelOptions: { components: 2 } }), "INVALID_OPTION");
  check("components in modelOptions: INVALID_OPTION", outcome === true, outcome);
  const fitted = await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(cal);
  outcome = await rejects(() => fitted.predict(beer.role("test")), "AXIS_MISMATCH");
  check("predicting another axis: AXIS_MISMATCH", outcome === true, outcome);
  const p = await fitted.predict(test);
  outcome = await rejects(() => pw.evaluate(window(pw.datasets.fromJSON(beerJson).role("test")), p), "NO_CLASSES");
  check("evaluating against a dataset without classes: NO_CLASSES", outcome === true, outcome);
  const steps = pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).describe();
  check("describe() records the plsda step with its defaults", same(steps[1], { op: "plsda", version: 1, components: 2, scale: false, algorithm: 1 }));
  const sub = cal.take([0, 5, 9]);
  const moved = beer.assignRoles({ ids: ["T1"], testIds: ["C1"] });
  check(
    "classes follow take(), role(), window(), assignRoles()",
    same(sub.classes, [0, 5, 9].map((i) => cal.classes[i])) && sub.className === "extract class" && moved.role("calibration").classes.length === 40 && moved.role("test").classes[0] === beer.classes[0],
  );
  fitted.dispose();
  const weighted = await pw.evaluate(test, p, { weights: test.ids.map((_, i) => (i % 2 ? 2 : 1)) });
  check("weighted evaluate reports totalWeight", weighted.totalWeight === 30 && weighted.positiveWeightCount === 20);
}

// ------------------------------------------------------------------ review fixes
console.log("\nReview fixes (each failed on 506997c)");
// Each fix runs on its own: an unexpected exception is a failure of that fix.
const guard = async (what, run) => {
  try {
    await run();
  } catch (error) {
    check(what, false, `${error.name}: ${error.message}`);
  }
};
{
  const fitted = await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(cal);
  const p = await fitted.predict(test);
  const direct = await pw.evaluate(test, p);
  await guard("1. Numeric dataset classes are whole numbers, the rule plsda() applies.", async () => {
    let outcome;
    // 1. Numeric dataset classes are whole numbers, the rule plsda() applies.
    outcome = throws(() => pw.datasets.withClasses(cal, (r) => [1.5, 2.5][r.position % 2]), "INVALID_LABELS");
    check("withClasses refuses non-integer numeric classes (INVALID_LABELS)", outcome === true, outcome);
  });
  await guard("2. Class predictions after a structured clone, JSON or as a plain object.", async () => {
    let outcome;
    // 2. Class predictions after a structured clone, JSON or as a plain object.
    let same2 = true;
    for (const copy of [structuredClone({ ...p }), JSON.parse(JSON.stringify(p)), { ids: p.ids, labels: p.labels }]) {
      const e = await pw.evaluate(test, copy);
      same2 &&= e.accuracy === direct.accuracy && e.mcc === direct.mcc && same(e.confusion, direct.confusion);
    }
    check("evaluate of cloned, JSON and plain class predictions", same2);
    outcome = await rejects(() => pw.evaluate(test, { ids: p.ids }), "INVALID_OPTION");
    check("evaluate of predictions with neither values nor labels: INVALID_OPTION", outcome === true, outcome);
  });
  await guard("3. Many distinct labels: a typed refusal, not a trap or gigabytes.", async () => {
    let outcome;
    // 3. Many distinct labels: a typed refusal, not a trap or gigabytes.
    const many = Array.from({ length: 20000 }, (_, i) => `c${i}`);
    outcome = throws(() => pw.accuracy(many, many), "TOO_MANY_CLASSES");
    check("20000 distinct labels: TOO_MANY_CLASSES", outcome === true, outcome);
    outcome = throws(() => pw.classificationReport(many, many), "TOO_MANY_CLASSES");
    check("report of 20000 distinct labels: TOO_MANY_CLASSES", outcome === true, outcome);
    const wide = dataset("one class per row", Array.from({ length: 1001 }, (_, i) => [i, i % 7, 1]), Array.from({ length: 1001 }, (_, i) => i));
    outcome = await rejects(() => pw.pipeline(pw.plsda({ components: 2 })).fit(wide), "TOO_MANY_CLASSES");
    check("plsda() with 1001 classes: TOO_MANY_CLASSES", outcome === true, outcome);
    const thousand = Array.from({ length: 1000 }, (_, i) => i);
    check("1000 classes are scored", pw.accuracy(thousand, thousand) === 1);
  });
  await guard("4. A plsda() recipe records the classes and classification metrics.", async () => {
    let outcome;
    // 4. A plsda() recipe records the classes and classification metrics.
    const r = pw.recipe({ study: beer, window: python.beer.window, template: pw.pipeline(pw.snv(), pw.plsda({ components: 2 })), validation: { method: "venetian", folds: 5 } });
    check(
      "recipe() of a plsda() template records classes and class metrics",
      r.input.response === null && r.input.classes.name === "extract class" && same(r.input.classes.order, ["high", "low", "medium"]) && same(r.evaluation.metrics, ["balancedAccuracy", "accuracy", "mcc"]),
      JSON.stringify(r.input),
    );
    const regression = pw.recipe({ study: beer, window: [400, 2250], template: pw.pipeline(pw.snv(), pw.pls({ components: 4 })) });
    check("recipe() of a pls() template is unchanged", regression.input.response === beer.responseName && same(regression.evaluation.metrics, ["rmse", "bias", "r2"]) && !("classes" in regression.input));
  });
  await guard("5. withClasses options.", async () => {
    let outcome;
    // 5. withClasses options.
    for (const bad of [null, { nmae: "x" }, { name: null }, { name: "" }]) {
      outcome = throws(() => pw.datasets.withClasses(cal, cal.classes, bad), "INVALID_OPTION");
      check(`withClasses options ${JSON.stringify(bad)}: INVALID_OPTION`, outcome === true, outcome);
    }
  });
  await guard("6. Regression-only methods and messages.", async () => {
    // 6. Regression-only methods and messages.
    try {
      pw.pipeline(pw.snv());
      check("a pipeline without a model is refused", false);
    } catch (error) {
      check("a pipeline without a model names plsda()", error.code === "UNSUPPORTED_PIPELINE" && /plsda\(\)/.test(error.message), error.message);
    }
    try {
      await pw.crossValidate(pw.pipeline(pw.plsda({ components: 33 })), cal, { folds: 5 });
      check("crossValidate beyond the folds is refused", false);
    } catch (error) {
      check("crossValidate beyond the folds names the limit", error.code === "COMPONENTS_UNAVAILABLE" && /choose at most 32 components/.test(error.message), error.message);
    }
    fitted.dispose();
  });
  await guard("7. An infinite prediction is the label Inf, not not-assigned.", async () => {
    let outcome;
    // 7. An infinite prediction is the label "Inf", not "not assigned".
    const inf = pw.classificationReport([1, 1, 2, 2], [1, Infinity, 2, 2]);
    check(
      "classificationReport: Infinity is the class \"Inf\"",
      same(inf.classes, ["1", "2", "Inf"]) && inf.numNotAssigned === 0 && same(inf.counts, [[1, 0, 1, 0], [0, 2, 0, 0], [0, 0, 0, 0]]),
      JSON.stringify(inf.counts),
    );
    outcome = throws(() => pw.accuracy([1, Infinity], [1, 1]), "INVALID_LABELS");
    check("an infinite true label is refused (INVALID_LABELS)", outcome === true, outcome);
  });
  await guard("8. A ragged membership matrix is refused.", async () => {
    let outcome;
    // 8. A ragged membership matrix is refused.
    outcome = throws(() => pw.classificationReport(["a", "b", "a"], [[true, false], [true], [false, true, true]], { classes: ["a", "b"] }), "INVALID_LABELS");
    check("ragged membership matrix: INVALID_LABELS", outcome === true, outcome);

  });
}

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
