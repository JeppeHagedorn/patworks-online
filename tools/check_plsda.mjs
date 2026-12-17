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
//     pw.crossValidate, pw.plsdaPathSearch and pw.evaluate.
//
//   node tools/check_plsda.mjs
//
// Exits non-zero on any failure. Tolerances: PATworks' own (2e-10 absolute
// or 2e-9 relative for models_reference, 1e-12 for the MCC fixture, 1e-14 or
// 1e-15 for the written cases); against Python, labels, ranks and the best
// row exactly, metric values 1e-14, scores 1e-10 relative to the largest
// score of the case (two different PLS2 algorithms; see
// crates/patworks-core/tests/plsda_reference.rs).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import * as wasm from "../web/pkg/patworks_wasm.js";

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
  const model = wasm.PlsdaModel.fit(X, c.Xtrain.length, p, JSON.stringify(c.labels), c.numComponents, c.scale, c.algorithm);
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
  outcome = await rejects(() => fitted.diagnostics(), "UNSUPPORTED_MODEL");
  check("diagnostics of plsda(): UNSUPPORTED_MODEL", outcome === true, outcome);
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

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
