#!/usr/bin/env node
// SIMCA, k-NN (classification and regression) and discriminant analysis
// through the built WebAssembly module and the public API (web/patworks.js),
// against
//   * PATworks' own cases (crates/patworks-core/tests/fixtures/classifiers_patworks.json,
//     from tools/extract_classifiers_fixtures.py): NativeClassifiersTest's
//     SIMCA cases, KNNAndDiscriminantTest's votes, weights and ties, the
//     properties it checks on randn data (on deterministic stand-ins and
//     iris), ClassificationReportTest's SIMCA membership on iris, and their
//     error identifiers;
//   * the independent Python reference (classifiers_reference.json, from
//     tools/make_classifiers_reference.py): iris, a synthetic set with an
//     unknown class and the beer study with classes from the extract,
//     fitted and predicted through pw.pipeline, and cross-validated (with
//     column autoscaling refitted in every fold) through pw.crossValidate.
//
//   node tools/check_classifiers.mjs
//
// Exits non-zero on any failure. Tolerances (see
// crates/patworks-core/tests/classifiers_reference.rs for the reasons):
// labels, memberships, numbers of components, neighbours and the applied
// shrinkage exactly; PATworks' own tolerances for its cases (T² limit 1e-10
// relative, eigenvalue 1e-14, rescaled limits 1e-12 relative, votes and
// averages 1e-12, Fisher direction 1e-10 relative, QDA densities 1e-9,
// pooled QDA = LDA 1e-10); against Python: SIMCA limits, Q and T² 1e-10
// relative, k-NN distances, vote shares and averages 1e-9 relative, DA
// 1e-10 relative (1e-4 where a covariance was shrunk by only 1e-10, labels
// still exact), cross-validated labels exactly and their metrics 1e-14.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import * as wasm from "../web/pkg/patworks_wasm.js";
import { extra } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const bytes = readFileSync(root + "web/pkg/patworks_wasm_bg.wasm");
await pw.load({ module: bytes });
const fixture = (name) => JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/" + name, "utf8"));
const patworks = fixture("classifiers_patworks.json");
const python = fixture("classifiers_reference.json");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const flat = (rows) => Float64Array.from(rows.flat(Infinity));
/** Largest |a - b| / scale. */
const relGap = (a, b, scale = 1) => {
  const x = Array.from(a).flat(Infinity);
  const y = Array.from(b).flat(Infinity);
  if (x.length !== y.length) return Infinity;
  return x.reduce((m, v, i) => Math.max(m, Math.abs(v - y[i]) / scale), 0);
};
const maxAbs = (v) => Array.from(v).flat(Infinity).reduce((m, x) => Math.max(m, Math.abs(x)), 0);
/** Per column (class) relative gap of rows x K matrices (flat actual, nested expected). */
const columnGap = (actual, expected) => {
  const K = expected[0].length;
  let worst = 0;
  for (let k = 0; k < K; k++) {
    const scale = Math.max(...expected.map((r) => Math.abs(r[k]))) || Number.MIN_VALUE;
    expected.forEach((r, i) => (worst = Math.max(worst, Math.abs(actual[i * K + k] - r[k]) / scale)));
  }
  return worst;
};
const outcome = async (run, code) => {
  try {
    await run();
    return "no error";
  } catch (error) {
    return error.code === code ? true : `${error.code}: ${error.message}`;
  }
};
/** A dataset of rows `X` (nested) with class labels (and responses y). */
const dataset = (name, X, classes, y) =>
  new pw.Dataset({
    name,
    axis: Float64Array.from(X[0], (_, j) => j + 1),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: flat(X),
    y: y ? Float64Array.from(y) : new Float64Array(X.length).fill(NaN),
    ids: X.map((_, i) => `${name[0].toUpperCase()}${i + 1}`),
    roles: X.map(() => "calibration"),
    sourceRows: X.map((_, i) => i),
    source: {},
    classes,
  });

console.log(`patworks-wasm ${wasm.version()}, ${bytes.length} bytes of WebAssembly, Node ${process.version}`);
console.log(`PATworks ${patworks.patworksCommit.slice(0, 7)}; Python ${Object.entries(python.versions).map(([k, v]) => `${k} ${v}`).join(", ")}\n`);

// ------------------------------------------------------------------ PATworks
console.log("PATworks NativeClassifiersTest: SIMCA (raw SimcaModel binding and pw.simca())");
{
  const s = patworks.simca;
  const d = s.simcaData;
  const fitRaw = (X, labels, components = 1, confidence = 0.95) => extra.SimcaModel.fit(flat(X), X.length, X[0].length, JSON.stringify(labels), Float64Array.of(components), false, confidence, "both");
  let m = fitRaw(d.X, d.labels);
  let out = m.diagnostics(flat(s.recognize.queries), 3);
  const membership = Array.from(out.membership);
  check(
    "centres accepted by their own class only, [100 100 100 100] rejected, strict labels",
    same(membership.slice(0, 4), [1, 0, 0, 1]) && same(membership.slice(4), [0, 0]) && same(Array.from(out.strict, (k) => (k < 0 ? "" : d.labels[k * 40])), s.recognize.strict),
    JSON.stringify(membership),
  );
  out.free();
  // Through the public API: null for the strict "".
  const amberViolet = dataset("simca", d.X, d.labels);
  const fitted = await pw.pipeline(pw.simca({ components: 1 })).fit(amberViolet);
  const q = await fitted.predict(dataset("queries", s.recognize.queries, ["amber", "violet", "amber"]));
  check("pw.simca(): strict labels [amber, violet, null], rejected [false, false, true]", same(q.labels, ["amber", "violet", null]) && same(q.rejected, s.recognize.rejected) && same(q.membership.slice(0, 2), s.recognize.membership));
  const mostProbable = await pw.pipeline(pw.simca({ components: 1, predictionRule: "mostprobable" })).fit(amberViolet);
  const mp = await mostProbable.predict(dataset("centres", d.centers, ["amber", "violet"]));
  check("predictionRule \"mostprobable\": the nearest class", same(mp.labels, s.mostProbable.labels) && same(mp.nearest, s.mostProbable.labels) && same(mp.strict, s.mostProbable.labels));
  mostProbable.dispose();
  fitted.dispose();
  m.free();

  const a = s.ambiguous;
  m = fitRaw(a.X, a.labels);
  out = m.diagnostics(flat(a.query), 1);
  check("one class under two names: ambiguous, not rejected, strict \"\"", same(Array.from(out.membership), [1, 1]) && out.strict[0] === -1);
  out.free();
  m.free();

  const r = s.rankOne;
  m = extra.SimcaModel.fit(flat(r.X), r.X.length, 4, JSON.stringify(r.labels), Float64Array.of(2), false, 0.95, "both");
  out = m.diagnostics(flat(r.queries), 2);
  const models = JSON.parse(m.models);
  check("rank one: 1 component fitted, the origin accepted, [0 0 0 10] rejected", models[0].numComponents === 1 && same(Array.from(out.membership), [1, 0]));
  out.free();
  m.free();

  const t = s.t2Limit;
  m = fitRaw(t.X, t.labels);
  const cm = JSON.parse(m.models)[0];
  const rel = Math.abs(cm.t2Limit - t.t2Limit) / t.t2Limit;
  const eig = Math.abs(cm.eigenvalues[0] - t.eigenvalue);
  check(`T² limit (35/30)·6.6079 (|rel| ${rel.toExponential(1)}, limit 1e-10), eigenvalue 18/5 (|diff| ${eig.toExponential(1)}, limit 1e-14)`, rel <= t.t2RelTol && eig <= t.eigenAbsTol);
  m.free();

  const re = s.rescale;
  const base = fitRaw(re.X, re.labels);
  const expected = base.diagnostics(flat(re.queries), 3);
  let ok = true;
  let worst = 0;
  for (const f of re.factors) {
    const scaled = fitRaw(re.X.map((row) => row.map((v) => v * f)), re.labels);
    const got = scaled.diagnostics(flat(re.queries.map((row) => row.map((v) => v * f))), 3);
    const ql = got.qLimits[0] / (f * f);
    const dq = Math.abs(ql - expected.qLimits[0]) / expected.qLimits[0];
    const dt = Math.abs(got.t2Limits[0] - expected.t2Limits[0]) / expected.t2Limits[0];
    worst = Math.max(worst, dq, dt);
    ok &&= Number.isFinite(ql) && dq <= re.relTol && dt <= re.relTol && same(Array.from(got.membership), Array.from(expected.membership));
    got.free();
    scaled.free();
  }
  check(`limits and membership unchanged by rescaling by 1e80 and 1e-80 (|rel| ${worst.toExponential(1)}, limit 1e-12)`, ok);
  expected.free();
  base.free();

  for (const e of s.errors.cases) {
    const code = { "patworks:classification:InvalidLabels": "INVALID_LABELS", "patworks:classification:ClassSamples": "TOO_FEW_SAMPLES" }[e.error];
    let got = "no error";
    try {
      extra.SimcaModel.fit(flat(e.X), e.X.length, 3, JSON.stringify(e.labels), Float64Array.of(1), false, 0.95, "both").free();
    } catch (error) {
      got = /\((patworks:[\w:]+)\)$/.exec(error.message)?.[1];
    }
    check(`raw binding: ${e.error}`, got === e.error, got);
    if (e.labels.every((v) => v !== null)) {
      const result = await outcome(() => pw.pipeline(pw.simca({ components: 1 })).fit(dataset("bad", e.X, e.labels)), code);
      check(`pw.simca(): ${code}`, result === true, result);
    }
  }

  const iris = s.irisMembership;
  const irisData = dataset("iris", iris.X, iris.labels);
  const model = await pw.pipeline(pw.simca({ components: 2 })).fit(irisData);
  const p = await model.predict(irisData);
  const membershipReport = pw.classificationReport(iris.labels, p.membership, { classes: p.classes });
  const strict = pw.classificationReport(iris.labels, p.labels);
  const evaluated = await pw.evaluate(irisData, p);
  const sens = membershipReport.perClass.map((row, k) => p.membership.filter((m2, i) => m2[k] && iris.labels[i] === p.classes[k]).length / row.support);
  check(
    "ClassificationReportTest: iris 1:3:150 supports [17 17 16], strict accuracy = membership accuracy, sensitivities from the membership",
    same(membershipReport.perClass.map((r2) => r2.support), iris.support) &&
      Math.abs(strict.accuracy - membershipReport.accuracy) <= iris.absTol &&
      relGap(membershipReport.perClass.map((r2) => r2.sensitivity), sens) <= iris.absTol &&
      Math.abs(evaluated.membershipReport.accuracy - membershipReport.accuracy) <= iris.absTol &&
      Math.abs(evaluated.accuracy - strict.accuracy) <= iris.absTol,
    `${strict.accuracy} vs ${membershipReport.accuracy}`,
  );
  model.dispose();
}

console.log("PATworks KNNAndDiscriminantTest: votes, weights and ties (raw bindings and pw.knn())");
{
  const c = patworks.knn;
  const X = flat(c.X);
  let worst = 0;
  let ok = true;
  for (const k of c.classify) {
    const m = extra.KnnModel.fit(X, 5, 1, JSON.stringify(c.labels), k.neighbors, "euclidean", k.weight, false, 0);
    const classes = JSON.parse(m.classes);
    if (k.label) ok &&= classes[m.predict(Float64Array.of(k.query), 1)[0]] === k.label;
    if (k.proba) {
      const got = m.predictProba(Float64Array.of(k.query), 1);
      if (k.exact) ok &&= same(Array.from(got), k.proba);
      else worst = Math.max(worst, relGap(got, k.proba));
    }
    m.free();
  }
  const m = extra.KnnModel.fit(X, 5, 1, JSON.stringify(c.labels), 3, "euclidean", "inverse", false, 0);
  const n = m.findNeighbors(Float64Array.of(c.neighbors.query), 1);
  ok &&= same(Array.from(n.index), c.neighbors.index);
  worst = Math.max(worst, relGap(n.distance, c.neighbors.distance));
  n.free();
  m.free();
  for (const r of c.regress) {
    const reg = extra.KnnRegressorModel.fit(X, Float64Array.from(c.y), 5, 1, 1, r.neighbors, "euclidean", r.weight, false, 0);
    const v = reg.predict(Float64Array.of(r.query), 1)[0];
    if (r.exact) ok &&= v === r.value;
    else worst = Math.max(worst, Math.abs(v - r.value));
    reg.free();
  }
  check(`labels, nearer neighbour on ties, zero distance, findNeighbors, regression (|diff| ${worst.toExponential(1)}, limit 1e-12)`, ok && worst <= c.absTol);
  // The same through the public API.
  const data = dataset("votes", c.X, c.labels, c.y);
  const tie = await pw.pipeline(pw.knn({ neighbors: 2 })).fit(data);
  const tied = await tie.predict(dataset("q", [[1.6], [1.4]], ["b", "a"]));
  const inverse = await pw.pipeline(pw.knn({ neighbors: 3, distanceWeight: "inverse" })).fit(data);
  const nb = await inverse.neighbors(dataset("q", [[0.9]], ["a"]));
  const reg = await pw.pipeline(pw.knnRegression({ neighbors: 2, distanceWeight: "squaredinverse" })).fit(data);
  const rv = await reg.predict(dataset("q", [[0.5], [10]], ["a", "b"]));
  check(
    "pw.knn(): tie to the nearer neighbour, neighbors() ids nearest first; pw.knnRegression(): 1.5 and 4",
    same(tied.labels, ["b", "a"]) && same(nb.neighbors[0], ["V2", "V1", "V3"]) && Math.abs(rv.values[0] - 1.5) <= 1e-12 && rv.values[1] === 4,
  );
  // KNN.m's tie tolerance (1e-12 relative): 1/0.3 + 1/1.2 = 1/0.4 + 1/0.6 exactly,
  // but the rounded vote sums put B one ulp ahead; the nearest neighbour's class A wins.
  const ulp = await pw.pipeline(pw.knn({ neighbors: 4, distanceWeight: "inverse" })).fit(dataset("ulp", [[0.3], [0.4], [0.6], [1.2]], ["A", "B", "B", "A"]));
  const up = await ulp.predict(dataset("q", [[0]], ["A"]));
  check("votes equal up to rounding are tied: the class of the nearest neighbour", up.probabilities[0] < up.probabilities[1] && up.labels[0] === "A");
  for (const f of [tie, inverse, reg, ulp]) f.dispose();
}

console.log("PATworks KNNAndDiscriminantTest properties (on iris and deterministic stand-ins for its randn data)");
{
  const pr = patworks.properties;
  const iris = dataset("iris", python.data.iris.X, python.data.iris.labels);
  let ok = true;
  for (const distance of pr.oneNeighbour.distances) {
    const f = await pw.pipeline(pw.knn({ neighbors: 1, distance })).fit(iris);
    ok &&= same((await f.predict(iris)).labels, iris.classes);
    f.dispose();
  }
  check("1-NN reproduces the training labels (euclidean, cosine, mahalanobis)", ok);

  const fi = pr.fisher;
  const two = dataset("two", fi.X, fi.labels.map((v) => v));
  const lda = await pw.pipeline(pw.discriminantAnalysis()).fit(two);
  const p = fi.X[0].length;
  const rows = (k) => fi.X.filter((_, i) => fi.labels[i] === k);
  const mean = (R) => R[0].map((_, j) => R.reduce((s, r) => s + r[j], 0) / R.length);
  const [m1, m2] = [mean(rows(1)), mean(rows(2))];
  const Sw = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => [[rows(1), m1], [rows(2), m2]].reduce((s, [R, m]) => s + R.reduce((t, r) => t + (r[a] - m[a]) * (r[b] - m[b]), 0), 0) / (fi.X.length - 2)));
  const solve = (A, b) => {
    const M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < p; c++) {
      const piv = M.reduce((best, r, i) => (i >= c && Math.abs(r[c]) > Math.abs(M[best][c]) ? i : best), c);
      [M[c], M[piv]] = [M[piv], M[c]];
      for (let r = c + 1; r < p; r++) {
        const f = M[r][c] / M[c][c];
        for (let k = c; k <= p; k++) M[r][k] -= f * M[c][k];
      }
    }
    const x = new Array(p).fill(0);
    for (let c = p - 1; c >= 0; c--) x[c] = (M[c][p] - M[c].slice(c + 1, p).reduce((s, v, k) => s + v * x[c + 1 + k], 0)) / M[c][c];
    return x;
  };
  const fisher = solve(Sw, m1.map((v, j) => v - m2[j]));
  const direction = fisher.map((_, a) => lda.coefficients[a * 2] - lda.coefficients[a * 2 + 1]);
  const dirGap = Math.max(...direction.map((v, a) => Math.abs(v - fisher[a]) / Math.abs(fisher[a])));
  const quad = (m) => m.reduce((s, v, j) => s + v * solve(Sw, m)[j], 0);
  const constant = -0.5 * (quad(m1) - quad(m2)) + Math.log(lda.priors[0] / lda.priors[1]);
  const pred = await lda.predict(two);
  const closed = fi.X.map((r) => r.reduce((s, v, j) => s + v * fisher[j], 0) + constant > 0);
  let scoreGap = 0;
  fi.X.forEach((r, i) => {
    const lin = (k) => r.reduce((s, v, a) => s + v * lda.coefficients[a * 2 + k], 0) + lda.constants[k];
    scoreGap = Math.max(scoreGap, Math.abs(pred.decision[i * 2] - pred.decision[i * 2 + 1] - (lin(0) - lin(1))));
  });
  check(
    `two-class LDA is Fisher's discriminant (direction |rel| ${dirGap.toExponential(1)}, limit 1e-10; scores ${scoreGap.toExponential(1)}, limit 1e-9), no shrinkage`,
    dirGap <= fi.directionRelTol && scoreGap <= fi.scoreAbsTol && same(Array.from(lda.appliedRegularization), [0, 0]) && same(pred.labels.map((l) => l === 1), closed),
  );
  lda.dispose();

  const qd = pr.qda;
  const qda = await pw.pipeline(pw.discriminantAnalysis({ type: "quadratic" })).fit(iris);
  const P = await qda.predict(iris);
  const K = P.classes.length;
  const sums = Array.from({ length: iris.rows }, (_, i) => P.probabilities.slice(i * K, (i + 1) * K).reduce((s, v) => s + v, 0));
  const accuracy = P.labels.filter((l, i) => l === iris.classes[i]).length / iris.rows;
  const pooled = await pw.pipeline(pw.discriminantAnalysis({ type: "quadratic", pooling: 1 })).fit(iris);
  const linear = await pw.pipeline(pw.discriminantAnalysis()).fit(iris);
  const uniform = await pw.pipeline(pw.discriminantAnalysis({ priors: "uniform" })).fit(iris);
  const pooledGap = relGap((await pooled.predict(iris)).probabilities, (await linear.predict(iris)).probabilities);
  const diag = await qda.diagnostics(iris);
  check(
    `QDA posteriors sum to 1, accuracy ${accuracy.toFixed(3)} >= 0.95, Pooling=1 is LDA (${pooledGap.toExponential(1)}, limit 1e-10), uniform priors, diagnostics = predictProba`,
    sums.every((s) => Math.abs(s - 1) <= qd.sumAbsTol) && accuracy >= qd.minAccuracy && pooledGap <= qd.pooledAbsTol &&
      Array.from(uniform.priors).every((v) => Math.abs(v - 1 / 3) <= qd.uniformAbsTol) && same(Array.from(diag.posteriors), Array.from(P.probabilities)),
  );
  for (const f of [qda, pooled, linear, uniform]) f.dispose();

  const sg = pr.singular;
  const wide = dataset("wide", sg.X, sg.labels);
  const shrunk = await pw.pipeline(pw.discriminantAnalysis()).fit(wide);
  const qreg = await pw.pipeline(pw.discriminantAnalysis({ type: "quadratic", regularization: sg.qdaRegularization })).fit(wide);
  const right = (await qreg.predict(wide)).labels.filter((l, i) => l === sg.labels[i]).length / sg.labels.length;
  const knnMaha = await pw.pipeline(pw.knn({ neighbors: 1, distance: "mahalanobis" })).fit(wide);
  check(
    "singular covariances: LDA shrunk (with a warning), QDA at Regularization 0.5 kept, accuracy >= 0.75, Mahalanobis k-NN shrunk",
    shrunk.appliedRegularization[0] > 0 && shrunk.warnings.length === 1 && same(Array.from(qreg.appliedRegularization), [0.5, 0.5]) && right >= sg.minAccuracy && knnMaha.appliedRegularization > 0,
  );
  const badPriors = await outcome(() => pw.pipeline(pw.discriminantAnalysis({ priors: sg.badPriors })).fit(wide), "INVALID_OPTION");
  const flatPriors = await outcome(() => pw.discriminantAnalysis({ priors: "flat" }), "INVALID_OPTION");
  check("Priors=[1 2 3] for two classes and Priors=\"flat\": INVALID_OPTION (patworks:classification:Priors)", badPriors === true && flatPriors === true, `${badPriors}; ${flatPriors}`);
  for (const f of [shrunk, qreg, knnMaha]) f.dispose();
}

// ------------------------------------------------------------------ Python reference
const beerJson = JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"));
const [lo, hi] = python.data.beer.thresholds;
const beer = pw.datasets.withClasses(pw.datasets.fromJSON(beerJson), (row) => (row.reference < lo ? "low" : row.reference < hi ? "medium" : "high"), { name: "extract class" });
const cal = beer.role("calibration").window(...python.data.beer.window);
const test = beer.role("test").window(...python.data.beer.window);
check("beer: classes from the thresholds and the window", same(cal.classes, python.data.beer.labels) && same(test.classes, python.data.beer.testLabels) && cal.cols === python.data.beer.columns.length);
const sets = {
  iris: [dataset("iris", python.data.iris.X, python.data.iris.labels, python.data.iris.X.map((r) => r[3])), dataset("query", python.data.iris.test, python.data.iris.labels)],
  synthetic: [dataset("synthetic", python.data.synthetic.X, python.data.synthetic.labels), dataset("query", python.data.synthetic.test, python.data.synthetic.testLabels)],
  beer: [cal, test],
  // The full spectrum, without SNV: SIMCA's scaled chi-square Q-limit fallback.
  beerFull: [beer.role("calibration"), beer.role("test")],
};
// Edge sets: four rows per class (n - 2 caps the components), setosa under
// two names (exact ties go to the first class), a class of one row (QDA's
// fallback shrinkage target).
for (const name of ["irisSmall", "twins", "irisLone"]) {
  const d = python.data[name];
  sets[name] = [dataset(name, d.X, d.labels), dataset("query", d.test, d.testLabels)];
}
const setOf = (c) => {
  const [train, query] = sets[c.data];
  return [train, c.testRows ? query.take(Array.from({ length: c.testRows }, (_, i) => i)) : query];
};
const prep = (c) => (c.prep === "snv" ? [pw.snv()] : []);

console.log("Python reference: SIMCA through pw.pipeline");
{
  let worst = 0;
  for (const c of python.simca) {
    const [train, query] = setOf(c);
    const o = c.options;
    const fitted = await pw.pipeline(...prep(c), pw.simca({ components: o.components, scale: o.scale, confidence: o.confidence, rule: o.rule })).fit(train);
    const p = await fitted.predict(query);
    const g = Math.max(
      ...fitted.classModels.map((m, k) => relGap(m.eigenvalues.slice(0, c.eigenvalues[k].length), c.eigenvalues[k], m.eigenvalues[0])),
      ...c.qLimits.map((v, k) => Math.abs(p.qLimits[k] - v) / v),
      ...c.t2Limits.map((v, k) => Math.abs(p.t2Limits[k] - v) / v),
      columnGap(p.q, c.q),
      columnGap(p.t2, c.t2),
    );
    worst = Math.max(worst, g);
    const ok =
      same(fitted.classes, c.classes) && same(fitted.numComponentsFitted, c.numComponents) && same(fitted.classModels.map((m) => m.qLimitMethod), c.qLimitMethods) &&
      same(p.membership, c.membership) && same(p.nearest, c.nearest) && same(p.labels.map((l) => l ?? ""), c.strict);
    check(`${c.name}: components, limit methods, membership, nearest and strict labels; limits, Q, T² (${g.toExponential(1)})`, ok && g <= 1e-10);
    fitted.dispose();
  }
  console.log(`    worst relative difference ${worst.toExponential(1)} (limit 1e-10)`);
}

console.log("Python reference: k-NN through pw.pipeline");
{
  let worst = 0;
  let worstIll = 0;
  for (const c of python.knn) {
    const [train, query] = setOf(c);
    const o = c.options;
    const fitted = await pw.pipeline(...prep(c), pw.knn(o)).fit(train);
    const p = await fitted.predict(query);
    const nb = await fitted.neighbors(query);
    const ill = o.distance === "mahalanobis" && fitted.appliedRegularization === 1e-10;
    let ok = same(fitted.classes, c.classes) && fitted.appliedRegularization === c.appliedRegularization;
    let g = 0;
    let differing = 0;
    for (let i = 0; i < query.rows; i++) {
      const k = nb.k;
      g = Math.max(g, relGap(nb.distance.subarray(i * k, (i + 1) * k), c.distance[i], maxAbs(c.distance[i]) || 1));
      if (!same(Array.from(nb.index.subarray(i * k, (i + 1) * k)), c.index[i])) {
        differing++;
        ok &&= c.nearTies.includes(i);
        continue;
      }
      g = Math.max(g, relGap(p.probabilities.subarray(i * c.classes.length, (i + 1) * c.classes.length), c.proba[i]));
      ok &&= p.labels[i] === c.labels[i];
    }
    if (ill) worstIll = Math.max(worstIll, g);
    else worst = Math.max(worst, g);
    check(`${c.name}: neighbours, labels${differing ? ` (${differing} rows ordered differently at a near tie)` : ""}; distances, vote shares (${g.toExponential(1)})`, ok && g <= (ill ? 1e-4 : 1e-9));
    fitted.dispose();
  }
  for (const c of python.knnRegression) {
    let [train, query] = setOf(c);
    if (c.data === "iris") {
      const three = (d) => new pw.Dataset({ ...d, axis: d.axis.slice(0, 3), X: Float64Array.from({ length: d.rows * 3 }, (_, t) => d.X[Math.floor(t / 3) * 4 + (t % 3)]) });
      [train, query] = [three(train), three(query)];
    }
    const fitted = await pw.pipeline(...prep(c), pw.knnRegression(c.options)).fit(train);
    const p = await fitted.predict(query);
    const g = relGap(p.values, c.predictions, maxAbs(c.y));
    worst = Math.max(worst, g);
    check(`regression ${c.name}: predictions (${g.toExponential(1)})`, g <= 1e-9 && fitted.appliedRegularization === c.appliedRegularization);
    fitted.dispose();
  }
  console.log(`    worst relative difference ${worst.toExponential(1)} (limit 1e-9), ${worstIll.toExponential(1)} with a metric shrunk by only 1e-10 (limit 1e-4)`);
}

console.log("Python reference: discriminant analysis through pw.pipeline");
{
  let worst = 0;
  let worstIll = 0;
  for (const c of python.da) {
    const [train, query] = setOf(c);
    const o = c.options;
    const fitted = await pw.pipeline(...prep(c), pw.discriminantAnalysis({ type: o.type, pooling: o.pooling, regularization: o.regularization, priors: o.priors })).fit(train);
    const p = await fitted.predict(query);
    const ill = Array.from(fitted.appliedRegularization).includes(1e-10);
    let g = Math.max(
      relGap(p.decision, c.scores, maxAbs(c.scores)),
      relGap(p.squaredMahalanobis, c.mahalanobis, maxAbs(c.mahalanobis)),
      relGap(fitted.priors, c.priors),
      relGap(fitted.means, c.means, maxAbs(c.means)),
      relGap(fitted.logDeterminants, c.logDeterminants, Math.max(1, maxAbs(c.logDeterminants))),
      fitted.coefficients ? relGap(fitted.coefficients, c.coefficients, maxAbs(c.coefficients)) : 0,
    );
    if (!ill) g = Math.max(g, relGap(p.probabilities, c.posteriors));
    if (ill) worstIll = Math.max(worstIll, g);
    else worst = Math.max(worst, g);
    const ok = same(fitted.classes, c.classes) && same(Array.from(fitted.appliedRegularization), c.appliedRegularization) && same(p.labels, c.labels);
    check(`${c.name}: shrinkage, labels; scores, posteriors, distances (${g.toExponential(1)})`, ok && g <= (ill ? 1e-4 : 1e-10));
    fitted.dispose();
  }
  console.log(`    worst relative difference ${worst.toExponential(1)} (limit 1e-10), ${worstIll.toExponential(1)} with a covariance shrunk by only 1e-10 (limit 1e-4)`);
}

console.log("Python reference: pw.crossValidate (venetian folds, autoscaling refitted in every fold)");
{
  let worst = 0;
  for (const c of python.crossValidation) {
    const [train] = sets[c.data];
    const steps = [...(c.data === "beer" ? [pw.snv()] : []), ...(c.prep === "standardScale" ? [pw.standardScale()] : [])];
    const o = c.options;
    const model = c.model === "simca" ? pw.simca(o) : c.model === "knn" ? pw.knn(o) : pw.discriminantAnalysis({ type: o.kind });
    const cv = await pw.crossValidate(pw.pipeline(...steps, model), train, { method: "venetian", folds: c.folds });
    const g = relGap([cv.metrics.accuracy, cv.metrics.balancedAccuracy, cv.metrics.mcc], [c.accuracy, c.balancedAccuracy, c.mcc]);
    worst = Math.max(worst, g);
    check(`${c.name}: out-of-fold labels, accuracy ${cv.score.toFixed(4)} (${g.toExponential(1)})`, same(cv.predictions.labels.map((l) => l ?? ""), c.labels) && g <= 1e-14 && cv.scoring === "accuracy" && cv.score === cv.metrics.accuracy);
  }
  console.log(`    worst |difference| of the metrics ${worst.toExponential(1)} (limit 1e-14)`);
}

// ------------------------------------------------------------------ API rules
const guard = async (what, run) => {
  try {
    await run();
  } catch (error) {
    check(what, false, `${error.name}: ${error.message}`);
  }
};
console.log("API: options, typed errors, evaluate, recipes, disposal");
await guard("option checks", async () => {
  const bad = [
    () => pw.simca({ components: 0 }),
    () => pw.simca({ components: [2, 1.5] }),
    () => pw.simca({ confidence: 1 }),
    () => pw.simca({ rule: "T2" }),
    () => pw.simca({ predictionRule: "nearest" }),
    () => pw.simca({ numComponents: 2 }),
    () => pw.knn({ neighbors: 0 }),
    () => pw.knn({ distance: "manhattan" }),
    () => pw.knn({ distanceWeight: "gaussian" }),
    () => pw.knn({ regularization: 1.5 }),
    () => pw.knn({ scale: 1 }),
    () => pw.knnRegression({ neighbors: 2.5 }),
    () => pw.discriminantAnalysis({ type: "diagonal" }),
    () => pw.discriminantAnalysis({ pooling: -0.1 }),
    () => pw.discriminantAnalysis({ priors: [1, 0] }),
  ];
  const results = await Promise.all(bad.map((f) => outcome(f, "INVALID_OPTION")));
  check(`${bad.length} invalid options: INVALID_OPTION`, results.every((r) => r === true), results.filter((r) => r !== true).join("; "));
  const steps = [pw.simca({ components: [1, 2, 2], rule: "combined" }), pw.knn({ distance: "cosine" }), pw.discriminantAnalysis({ priors: [1, 2, 3] })];
  check("defaults recorded and steps round-trip through pw.pipeline(...describe())", steps.every((s) => same(pw.pipeline(pw.snv(), s).describe().at(-1), { ...s })) && same(pw.knn(), { op: "knn", version: 1, neighbors: 5, distance: "euclidean", distanceWeight: "equal", scale: false, regularization: 0 }));
  const r = await outcome(() => pw.pipeline(pw.knn(), pw.snv()), "UNSUPPORTED_PIPELINE");
  check("a model before a preprocessing step: UNSUPPORTED_PIPELINE", r === true, r);
});
await guard("typed errors", async () => {
  const none = beer.role("calibration");
  const noClasses = pw.datasets.withClasses(none, null);
  let r = await outcome(() => pw.pipeline(pw.knn()).fit(noClasses), "NO_CLASSES");
  check("no class labels: NO_CLASSES", r === true, r);
  r = await outcome(() => pw.pipeline(pw.simca()).fit(pw.datasets.withClasses(cal, (row) => (row.position < 2 ? "rare" : "common"))), "TOO_FEW_SAMPLES");
  check("a SIMCA class with two rows: TOO_FEW_SAMPLES (patworks:classification:ClassSamples)", r === true, r);
  r = await outcome(() => pw.pipeline(pw.simca({ components: [1, 2] })).fit(cal), "INVALID_OPTION");
  check("simca() with two counts for three classes: INVALID_OPTION (patworks:classification:Components)", r === true, r);
  r = await outcome(() => pw.pipeline(pw.knnRegression()).fit(cal.take([0])), "TOO_FEW_SAMPLES");
  check("knnRegression() on one row: TOO_FEW_SAMPLES (patworks:regression:TooFewSamples)", r === true, r);
  r = await outcome(() => pw.pipeline(pw.discriminantAnalysis()).fit(pw.datasets.withClasses(cal, () => "one")), "TOO_FEW_CLASSES");
  check("discriminant analysis of one class: TOO_FEW_CLASSES (patworks:classification:Classes)", r === true, r);
  const fitted = await pw.pipeline(pw.snv(), pw.knn()).fit(cal);
  r = await outcome(() => fitted.predict(beer.role("test")), "AXIS_MISMATCH");
  check("another axis: AXIS_MISMATCH", r === true, r);
  r = await outcome(() => fitted.vip(), "UNSUPPORTED_MODEL");
  const r2 = await outcome(() => fitted.diagnostics(test), "UNSUPPORTED_MODEL");
  check("vip() and diagnostics() of knn(): UNSUPPORTED_MODEL", r === true && r2 === true, `${r}; ${r2}`);
  fitted.dispose();
  r = await outcome(() => fitted.predict(test), "STALE_HANDLE");
  check("predict after dispose: STALE_HANDLE", r === true, r);
  r = await outcome(() => pw.crossValidate(pw.pipeline(pw.simca({ components: 2 })), pw.datasets.withClasses(cal, (row) => (row.position < 3 ? "rare" : "common")), { folds: 5 }), "TOO_FEW_SAMPLES");
  check("crossValidate with a fold short of a class: TOO_FEW_SAMPLES naming the fold", r === true, r);
  try {
    await pw.crossValidate(pw.pipeline(pw.simca({ components: 2 })), pw.datasets.withClasses(cal, (row) => (row.position < 3 ? "rare" : "common")), { folds: 5 });
  } catch (error) {
    check("  the message names the fold's rows", /Training rows of fold \d of 5 \(without C/.test(error.message), error.message);
  }
});
await guard("evaluate and metrics of strict SIMCA labels", async () => {
  const fitted = await pw.pipeline(pw.snv(), pw.simca({ components: 2 })).fit(cal);
  const p = await fitted.predict(test);
  const e = await pw.evaluate(test, p);
  const text = p.labels.map((l) => l ?? "");
  const truthText = test.classes.map(String);
  check(
    `beer test: ${e.notAssigned} of ${test.rows} not assigned; accuracy counts them wrong; the confusion matrix has a "" class; the report and the membership report`,
    e.notAssigned === p.labels.filter((l) => l === null).length &&
      Math.abs(e.accuracy - pw.accuracy(truthText, text)) === 0 &&
      e.classes[0] === "" &&
      e.report.numNotAssigned === e.notAssigned &&
      e.membershipReport.mode === "membership" &&
      e.rows.filter((row) => row.predicted === null).every((row) => !row.correct),
  );
  const plain = JSON.parse(JSON.stringify(p));
  const again = await pw.evaluate(test, plain);
  check("evaluate of the predictions after JSON (null labels, membership lists)", again.accuracy === e.accuracy && again.notAssigned === e.notAssigned && again.membershipReport.accuracy === e.membershipReport.accuracy);
  const numeric = pw.datasets.withClasses(cal, (row) => (row.reference < lo ? 1 : row.reference < hi ? 2 : 3));
  const fn = await pw.pipeline(pw.snv(), pw.simca({ components: 2 })).fit(numeric);
  const pn = await fn.predict(pw.datasets.withClasses(test, (row) => (row.reference < lo ? 1 : row.reference < hi ? 2 : 3)));
  const en = await pw.evaluate(pw.datasets.withClasses(test, (row) => (row.reference < lo ? 1 : row.reference < hi ? 2 : 3)), pn, { classOrder: [3, 2, 1] });
  check("numeric classes with not-assigned rows: scored as text, classOrder extended by \"\"", same(en.classes, ["3", "2", "1", ""]) && pn.labels.some((l) => l === null) && pn.labels.filter((l) => l !== null).every((l) => typeof l === "number"));
  for (const f of [fitted, fn]) f.dispose();
});
await guard("recipes", async () => {
  const r = pw.recipe({ study: beer, window: python.data.beer.window, template: pw.pipeline(pw.snv(), pw.simca({ components: 2 })), validation: { method: "venetian", folds: 5 } });
  check("recipe() of a simca() template records the classes, the class metrics and the step", r.input.response === null && same(r.input.classes.order, ["high", "low", "medium"]) && same(r.steps.at(-1), { op: "simca", version: 1, components: 2, scale: false, confidence: 0.95, rule: "both", predictionRule: "strict" }));
  const plsda = pw.recipe({ study: beer, window: python.data.beer.window, template: pw.pipeline(pw.snv(), pw.plsda({ components: 2 })) });
  const knn = pw.recipe({ study: beer, window: python.data.beer.window, template: pw.pipeline(pw.snv(), pw.knn()) });
  const mcc = pw.recipe({ study: beer, window: python.data.beer.window, template: pw.pipeline(pw.snv(), pw.knn()), validation: { scoring: "mcc" } });
  check(
    "recipe() records the scoring crossValidate uses: balancedAccuracy for plsda(), accuracy for simca()/knn()/discriminantAnalysis(), or validation.scoring",
    r.validation.scoring === "accuracy" && same(r.evaluation.metrics, ["accuracy", "balancedAccuracy", "mcc"]) &&
      plsda.validation.scoring === "balancedAccuracy" && same(plsda.evaluation.metrics, ["balancedAccuracy", "accuracy", "mcc"]) &&
      knn.validation.scoring === "accuracy" && mcc.validation.scoring === "mcc" && mcc.evaluation.metrics[0] === "mcc",
  );
  const cvPlsda = await pw.crossValidate(pw.pipeline(pw.snv(), pw.plsda({ components: 2 })), cal, { folds: 5 });
  const cvKnn = await pw.crossValidate(pw.pipeline(pw.snv(), pw.knn()), cal, { folds: 5 });
  check("crossValidate names its scoring (cv.scoring): balancedAccuracy for plsda(), accuracy for knn()", cvPlsda.scoring === plsda.validation.scoring && cvKnn.scoring === knn.validation.scoring);
  let message = "";
  try {
    pw.recipe({ study: pw.datasets.withClasses(beer, null), window: python.data.beer.window, template: pw.pipeline(pw.knn()) });
  } catch (error) {
    message = error.message;
  }
  check("a knn() recipe without classes names knn()", /A knn\(\) recipe needs/.test(message), message);
  const k = pw.recipe({ study: beer, window: python.data.beer.window, template: pw.pipeline(pw.snv(), pw.knnRegression({ neighbors: 3 })) });
  check("recipe() of a knnRegression() template is a regression recipe", k.input.response === beer.responseName && same(k.evaluation.metrics, ["rmse", "bias", "r2"]));
});
await guard("SIMCA crossValidate counts, priors as a typed array, quoted ids, group spellings, NaN in the raw binding", async () => {
  const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.simca({ components: 2 })), cal, { folds: 5 });
  // Beer, strict: 26 of 40 not assigned out of fold (21 ambiguous, 5 rejected); hence the 0.275 accuracy.
  check(
    `beer SIMCA out of fold: ${cv.notAssigned} not assigned (${cv.ambiguous} ambiguous, ${cv.rejected} rejected) = the null labels, and the warning`,
    cv.notAssigned === cv.predictions.labels.filter((l) => l === null).length && cv.ambiguous === cv.predictions.ambiguous.filter(Boolean).length &&
      cv.rejected === cv.predictions.rejected.filter(Boolean).length && cv.warnings.some((w) => /mostprobable/.test(w)),
  );
  const typed = await pw.pipeline(pw.discriminantAnalysis({ priors: Float64Array.of(1, 2, 3) })).fit(sets.iris[0]);
  check("priors as a Float64Array", relGap(typed.priors, [1 / 6, 2 / 6, 3 / 6]) < 1e-15 && same(typed.steps.at(-1).priors, [1, 2, 3]));
  typed.dispose();
  const odd = new pw.Dataset({ ...cal, ids: cal.ids.map((id, i) => (i < 3 ? `${id}, x` : id)) });
  let message = "";
  try {
    await pw.crossValidate(pw.pipeline(pw.simca({ components: 2 })), pw.datasets.withClasses(odd, (row) => (row.position < 3 ? "rare" : "common")), { folds: 5 });
  } catch (error) {
    message = error.message;
  }
  check("an id with a comma is quoted in a fold's error message", /without "C1, x"/.test(message), message);
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => ["B1", "b1", "B01", "B2"][i % 4]), groupName: "batch" });
  const reg = await pw.crossValidate(pw.pipeline(pw.snv(), pw.knnRegression({ neighbors: 3 })), grouped, { method: "groups" });
  check("knnRegression() crossValidate warns about group names that differ only in case or leading zeros", reg.warnings.some((w) => /differ only in case or leading zeros/.test(w)), JSON.stringify(reg.warnings));
  const X = Float64Array.from([0, 0, 1, 0.2, 0.1, 1, 5, 5, 6, 5.3, 5.2, 6.1]);
  const raw = extra.DiscriminantModel.fit(X, 6, 2, '["a","a","a","b","b","b"]', "linear", 0, 0, '"empirical"');
  let id = "no error";
  try {
    raw.predict(Float64Array.from([NaN, 5]), 1);
  } catch (error) {
    id = /\(([\w:]+)\)$/.exec(error.message)?.[1];
  }
  raw.free();
  check("raw DiscriminantModel refuses a NaN row (MATLAB:validators:mustBeFinite)", id === "MATLAB:validators:mustBeFinite", id);
});
await guard("k-NN regression crossValidate", async () => {
  const template = pw.pipeline(pw.snv(), pw.knnRegression({ neighbors: 3 }));
  const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
  // By hand: fit on each training fold, predict the held-out rows.
  const values = new Float64Array(cal.rows);
  for (let f = 0; f < 5; f++) {
    const trainRows = [];
    const testRows = [];
    for (let i = 0; i < cal.rows; i++) (i % 5 === f ? testRows : trainRows).push(i);
    const fitted = await template.fit(cal.take(trainRows));
    const p = await fitted.predict(cal.take(testRows));
    testRows.forEach((row, j) => (values[row] = p.values[j]));
    fitted.dispose();
  }
  const ev = await pw.evaluate(cal, cv.predictions);
  check(`out-of-fold predictions equal fold-by-fold fits; RMSECV ${cv.rmse.toFixed(4)} = evaluate's RMSE`, same(Array.from(cv.predictions.values), Array.from(values)) && Math.abs(ev.rmse - cv.rmse) <= 1e-14);
});

console.log("API: selectors that learn from a response, and knnRegression() in the refitting workflows");
{
  // PATworks' Pipeline gives a classifier pipeline's steps the class labels,
  // which CARS, MC-UVE, CovSel, rPLS, interval and fold PLS refuse (numeric
  // responses only): refused when built, naming the step and the model,
  // instead of selecting from the dataset's numeric reference values.
  const responseSelectors = [pw.carsSelector({ stopIteration: 15 }), pw.mcuveSelector({ topK: 20 }), pw.covSelSelector({ topK: 20 }), pw.recursivePLSSelector(), pw.intervalPLSSelector({ width: 100 }), pw.foldPLSSelector({ topK: 20 })];
  for (const model of [() => pw.simca({ components: 2 }), () => pw.knn({ neighbors: 3 }), () => pw.discriminantAnalysis({ type: "linear", regularization: 0.1 })]) {
    for (const step of responseSelectors) {
      let error = null;
      try {
        pw.pipeline(pw.snv(), step, model());
      } catch (e) {
        error = e;
      }
      check(
        `${step.op} in a ${model().op}() pipeline: UNSUPPORTED_PIPELINE when built, naming both`,
        error?.code === "UNSUPPORTED_PIPELINE" && error.message.startsWith(`${step.op} is not available in a ${model().op}() pipeline`),
        error ? `${error.code}: ${error.message}` : "built",
      );
    }
    // SPASelector learns no response: it stays, and selects the same columns whatever y holds.
    const spa = pw.pipeline(pw.snv(), pw.spaSelector({ numVariables: 6 }), model());
    const a = await spa.fit(cal);
    const b = await spa.fit(new pw.Dataset({ ...cal, y: Float64Array.from(cal.y).reverse() }));
    check(`spaSelector in a ${model().op}() pipeline still fits, the same columns for any y`, same(a.keptColumns, b.keptColumns) && a.keptColumns.length === 6, JSON.stringify([a.keptColumns, b.keptColumns]));
    a.dispose();
    b.dispose();
  }
  // knnRegression() in gridSearch, permutationTest and correctBias: refitted
  // on every training fold, as its crossValidate is (same out-of-fold values).
  const reg = cal.take(Array.from({ length: cal.rows }, (_, i) => i));
  const knnReg = (k) => pw.pipeline(pw.snv(), pw.knnRegression({ neighbors: k }));
  const cv = await pw.crossValidate(knnReg(3), reg, { method: "venetian", folds: 5 });
  const grid = await pw.gridSearch((s) => knnReg(s.k), { k: [3, 5] }, reg, { method: "venetian", folds: 5 });
  const row = grid.results.find((r) => r.parameters.k === 3);
  check(
    "gridSearch of knnRegression() candidates: passed, the k = 3 score equals crossValidate's RMSE (1e-12)",
    grid.results.every((r) => r.status === "passed") && Math.abs(row.score - cv.rmse) <= 1e-12 * cv.rmse,
    JSON.stringify(grid.results.map((r) => [r.status, r.score, r.errorMessage])) + ` cv ${cv.rmse}`,
  );
  grid.bestEstimator?.dispose();
  const perm = await pw.permutationTest(knnReg(3), reg, { numPermutations: 4, cv: { method: "venetian", folds: 5 } });
  check("permutationTest of a knnRegression() pipeline: its observed RMSE is crossValidate's", Math.abs(perm.observedStatistic - cv.rmse) <= 1e-12 * cv.rmse && perm.nullStatistics.length === 4, `${perm.observedStatistic} vs ${cv.rmse}`);
  const fittedReg = await knnReg(3).fit(reg);
  const shifted = new pw.Dataset({ ...test, y: Float64Array.from(test.y, (v) => v + 0.5) });
  const bias = await pw.correctBias(fittedReg, shifted);
  check("correctBias of a fitted knnRegression() pipeline: fitted, predictions shifted by its intercept", Number.isFinite(bias.statistics.intercept) && (await bias.model.predict(test)).values.length === test.rows);
  fittedReg.dispose();
  // A classifier pipeline is permuted by its classes, and named in correctBias' refusal.
  const byClass = await pw.permutationTest(pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 })), cal, { numPermutations: 2 });
  check("permutationTest of a knn() pipeline: the accuracy of crossValidate", byClass.scoring === "accuracy" && byClass.observedStatistic === (await pw.crossValidate(pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 })), cal, { method: "venetian", folds: 5 })).score, String(byClass.observedStatistic));
  const knnCls = await pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 })).fit(cal);
  for (const [what, run, code, pattern] of [
    ["correctBias of a fitted knn() pipeline", () => pw.correctBias(knnCls, test), "BIAS_MODEL", /needs a regression model; knn\(\) predicts class labels/],
  ]) {
    let error = null;
    try {
      await run();
    } catch (e) {
      error = e;
    }
    check(`${what}: ${code} naming it`, error?.code === code && pattern.test(error.message), error ? `${error.code}: ${error.message}` : "no error");
  }
  knnCls.dispose();
}

// ------------------------------------------------------------------ timings
console.log("Timings (wall time on a shared VM)");
{
  const time = async (label, run) => {
    const t = performance.now();
    const out = await run();
    console.log(`    ${label}: ${(performance.now() - t).toFixed(1)} ms`);
    return out;
  };
  for (const [name, model] of [["simca(2 PCs)", pw.simca({ components: 2 })], ["knn(5)", pw.knn()], ["discriminantAnalysis() (115 variables, shrunk)", pw.discriminantAnalysis()]]) {
    const template = pw.pipeline(pw.snv(), model);
    const fitted = await time(`beer ${name}: fit on 40 rows`, () => template.fit(cal));
    await time(`beer ${name}: predict 20 rows`, () => fitted.predict(test));
    await time(`beer ${name}: crossValidate, 5 folds`, () => pw.crossValidate(template, cal, { folds: 5 }));
    fitted.dispose();
  }
  if (existsSync(root + "local-data/glucose.json")) {
    const meta = JSON.parse(readFileSync(root + "local-data/glucose.json", "utf8"));
    const raw = readFileSync(root + "local-data/glucose.X.f64");
    const X = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8).slice();
    const { rows: n, cols: p } = meta;
    const sorted = Float64Array.from(meta.y).sort();
    const [t1, t2] = [sorted[Math.floor(n / 3)], sorted[Math.floor((2 * n) / 3)]];
    const glucose = pw.datasets.withClasses(
      new pw.Dataset({
        name: "glucose", axis: Float64Array.from({ length: p }, (_, j) => j), axisName: "variable", axisUnit: "index", responseName: "glucose", responseUnit: "g/L",
        X, y: Float64Array.from(meta.y), ids: Array.from({ length: n }, (_, i) => `G${i + 1}`), roles: Array(n).fill("calibration"),
        sourceRows: Array.from({ length: n }, (_, i) => i), source: {},
      }),
      (row) => (row.reference < t1 ? "low" : row.reference < t2 ? "mid" : "high"),
    );
    console.log(`    glucose study shape (${n} x ${p}), classes by glucose tertile:`);
    for (const [name, model] of [["simca(3 PCs)", pw.simca({ components: 3 })], ["knn(5)", pw.knn()]]) {
      const template = pw.pipeline(pw.snv(), model);
      const fitted = await time(`  glucose ${name}: fit on ${n} rows`, () => template.fit(glucose));
      await time(`  glucose ${name}: predict ${n} rows`, () => fitted.predict(glucose));
      fitted.dispose();
      const cv = await time(`  glucose ${name}: crossValidate, 5 folds`, () => pw.crossValidate(template, glucose, { folds: 5 }));
      console.log(`      out-of-fold accuracy ${cv.score.toFixed(3)}${cv.notAssigned === undefined ? "" : `; not assigned ${cv.notAssigned} (ambiguous ${cv.ambiguous}, rejected ${cv.rejected})`}`);
      if (cv.notAssigned !== undefined) {
        // The tertile classes overlap: 3-PC class models accept most rows
        // into two or three classes (608 of 786 ambiguous, 28 rejected out
        // of fold), and a strict label not assigned counts as wrong, hence
        // an accuracy of 0.149 (117 of the 150 assigned rows are right).
        // The nearest class ("mostprobable") is right for about two thirds.
        const assigned = cv.predictions.labels.filter((l) => l !== null);
        const right = cv.predictions.labels.filter((l, i) => l !== null && l === glucose.classes[i]).length;
        check(
          `glucose SIMCA out of fold: notAssigned = ambiguous + rejected = ${cv.notAssigned}, ${right} of ${assigned.length} assigned right, a warning naming predictionRule "mostprobable"`,
          cv.notAssigned === cv.ambiguous + cv.rejected && cv.notAssigned + assigned.length === n && Math.abs(cv.score - right / n) < 1e-15 && cv.warnings.some((w) => /mostprobable/.test(w) && /membershipReport/.test(w)),
        );
        const nearest = await time(`  glucose simca(3 PCs, mostprobable): crossValidate, 5 folds`, () => pw.crossValidate(pw.pipeline(pw.snv(), pw.simca({ components: 3, predictionRule: "mostprobable" })), glucose, { folds: 5 }));
        console.log(`      out-of-fold accuracy ${nearest.score.toFixed(3)} (the nearest class; no warning: ${nearest.warnings.length === 0})`);
      }
    }
    const narrow = glucose.take(Array.from({ length: n }, (_, i) => i));
    const window = new pw.Dataset({ ...narrow, axis: narrow.axis.slice(0, 200), X: Float64Array.from({ length: n * 200 }, (_, t) => narrow.X[Math.floor(t / 200) * p + (t % 200)]) });
    const da = pw.pipeline(pw.snv(), pw.discriminantAnalysis({ type: "quadratic", regularization: 0.01 }));
    const fittedDa = await time(`  glucose QDA on the first 200 variables: fit on ${n} rows`, () => da.fit(window));
    fittedDa.dispose();
  } else {
    console.log("    glucose: local-data/ not found (python3 tools/convert_glucose.py /path/to/patworks), timing skipped");
  }
}

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
