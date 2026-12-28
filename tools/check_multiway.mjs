#!/usr/bin/env node
// Three-way data (pw.parafac(), pw.tucker(), pw.npls()) and a matrix with an
// error for every value (pw.mlpca()): parafac.rs, tucker.rs, npls.rs, mlpca.rs
// and tensor.rs in the engine's third module, web/multiway.js, through the
// public API.
//
//   node tools/check_multiway.mjs
//
// The numbers against what PATworks' own tests state (multiway_patworks.json,
// tools/extract_multiway_fixtures.py; their tolerances) and against an
// independent calculation in NumPy and SciPy (multiway_reference.json,
// npls_reference.json and mlpca_reference.json, made by
// tools/make_multiway_reference.py, make_npls_reference.py and
// make_mlpca_reference.py; the limits are those of multiway_models.rs,
// npls_models.rs and mlpca_models.rs in crates/patworks-core/tests, which
// compare more of it in Rust). Then the form of the data (sizes, labels, gaps, nested lists), what a
// fitted model gives, and what is refused.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, called, model } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}multiway_patworks.json`);
const reference = json(`${fixtures}multiway_reference.json`);
const nplsReference = json(`${fixtures}npls_reference.json`);
const mlpcaReference = json(`${fixtures}mlpca_reference.json`);
const arrayOf = ({ data, shape }, unit = 1) => ({ data: data.map((v) => (v === null ? NaN : v * unit)), shape });
const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const farthest = (a, b) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i]) / Math.abs(b[i])), a.length === b.length ? 0 : Infinity);
const square = (v) => v.reduce((sum, x) => sum + x * x, 0);
const column = ({ X, rows, cols }, r) => Array.from({ length: rows }, (_, i) => X[i * cols + r]);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);

console.log(`\nPATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
for (const { model, name, array, options, expect: e } of upstream.cases) {
  const what = `${model}: ${name}`;
  const of = (key) => arrayOf(upstream.arrays[key]);
  const x = of(array);
  const fit = (more) => pw[model]({ ...options, ...more }).fit(x);
  if (e.error) {
    // (A gap without missingX "em" is refused before the engine sees it, with the same identifier.)
    const said = await refusal(() => fit());
    check(`${what}: ${e.error}`, said.includes(` ${e.error}: `), said);
    continue;
  }
  const fitted = await fit();
  const rebuilt = (await fitted.reconstruct()).data;
  const history = fitted.objectiveHistory;
  if (e.reconstructs) within(`${what}: the array`, apart(rebuilt, of(e.reconstructs).data), e.reconstructTol);
  if (e.objectiveBelow) within(`${what}: the objective`, history.at(-1), e.objectiveBelow);
  if (e.objectiveIsReconstruction) within(`${what}: objective`, Math.abs(history.at(-1) - square(x.data.map((v, i) => v - rebuilt[i]))), e.objectiveIsReconstruction);
  for (const [mode, truth] of Object.entries(e.matches ?? {})) {
    const own = fitted.factors[mode - 1];
    const best = Array.from({ length: own.cols }, (_, r) => Math.max(...truth[0].map((_, c) => Math.abs(dot(column(own, r), truth.map((row) => row[c]))))));
    within(`${what}: profiles of mode ${mode}`, apart(best, best.map(() => 1)), e.matchesTol);
  }
  if (e.unit) within(`${what}: profiles of length 1`, Math.max(...fitted.factors.filter((_, m) => m !== fitted.sampleMode - 1).flatMap((f) => Array.from({ length: f.cols }, (_, r) => Math.abs(Math.sqrt(square(column(f, r))) - 1)))), e.unit);
  if (e.orthonormal) within(`${what}: orthonormal bases`, Math.max(...fitted.factors.flatMap((f) => Array.from({ length: f.cols * f.cols }, (_, k) => Math.abs(dot(column(f, k % f.cols), column(f, Math.floor(k / f.cols))) - (k % (f.cols + 1) === 0))))), e.orthonormal);
  if (e.history) check(`${what}: the objective never rises`, history.every((v, i) => i === 0 || v - history[i - 1] <= e.history));
  if (e.mean) within(`${what}: the mean`, apart(fitted.mean.data, e.mean), e.meanTol);
  if (e.residualsOf) {
    const y = of(e.residualsOf);
    const d = await fitted.diagnostics(y);
    const n = y.shape.at(-1);
    const q = Array(n).fill(0);
    y.data.forEach((v, k) => (q[k % n] += (v - d.reconstruction.data[k]) ** 2));
    within(`${what}: residuals per sample`, apart(d.qResiduals, q), e.residualsTol);
  }
  if (e.ownScores) within(`${what}: scores`, apart((await fitted.transform(x)).X, fitted.trainingScores.X), e.ownScores);
  if (e.patterns) {
    const [[I, J], [P, Q, S], { data }] = [x.shape, fitted.core.shape, fitted.featureBasis];
    let worst = 0;
    for (let i = 0; i < I; i++) for (let j = 0; j < J; j++) for (let s = 0; s < S; s++) {
      let sum = 0;
      for (let p = 0; p < P; p++) for (let q = 0; q < Q; q++) sum += fitted.factors[0].X[i * P + p] * fitted.factors[1].X[j * Q + q] * fitted.core.data[(p * Q + q) * S + s];
      worst = Math.max(worst, Math.abs(sum - data[(i * J + j) * S + s]));
    }
    within(`${what}: patterns`, worst, e.patterns);
  }
  for (const query of e.queries ?? []) {
    const y = of(query.array);
    const scores = await fitted.transform(y);
    const back = await fitted.inverseTransform(scores);
    within(`${what}: ${query.array}, ${query.samples} samples`, scores.rows === query.samples ? apart(back.data, of(query.gives ?? query.array).data) : Infinity, query.tol);
  }
  if (e.refusedQuery) {
    const { shape, error } = e.refusedQuery;
    const said = await refusal(() => fitted.transform({ data: Array(shape.reduce((a, b) => a * b)).fill(1), shape }));
    check(`${what}: ${error}`, said.startsWith(`SHAPE_MISMATCH ${error}: `), said);
    const { rows, cols } = e.refusedScores;
    const scores = await refusal(() => fitted.inverseTransform({ X: Array(rows * cols).fill(1), rows, cols }));
    check(`${what}: ${e.refusedScores.error}`, scores.startsWith(`SHAPE_MISMATCH ${e.refusedScores.error}: `), scores);
  }
  if (e.relativeError) {
    const { units, value, relTol } = e.relativeError;
    const found = [];
    for (const unit of units) found.push((await fitted.diagnostics(arrayOf(upstream.arrays[e.relativeError.array], unit))).relativeReconstructionError);
    within(what, farthest(found, found.map(() => value)), relTol);
  }
  if (e.scores) check(`${what}: scores ${e.scores.join(" x ")}`, fitted.trainingScores.rows === e.scores[0] && fitted.trainingScores.cols === e.scores[1]);
  if (e.reason) check(`${what}: ${e.reason}`, fitted.converged === e.converged && fitted.terminationReason === e.reason && fitted.warnings.length === (e.reason === "maximum-iterations" ? 1 : 0), JSON.stringify([fitted.converged, fitted.terminationReason, fitted.warnings]));
  if (e.iterations !== undefined) check(`${what}: ${e.iterations} iterations`, fitted.numIterations === e.iterations && history.length === e.iterations + 1, `${fitted.numIterations}`);
  if (e.sameWithEm) {
    const other = await fit({ missingX: "em" });
    check(what, JSON.stringify([other.factors, other.objectiveHistory, other.core]) === JSON.stringify([fitted.factors, history, fitted.core]));
  }
  if (e.missing) {
    check(`${what}: the places of the gaps`, String(fitted.missingIndices) === String(e.missing) && fitted.numMissing === e.missing.length && fitted.missingFraction === e.missing.length / x.data.length);
    const off = fitted.imputedValues.map((v, i) => v - e.imputed[i]);
    if (e.imputedTol) within(`${what}: what is in them`, apart(fitted.imputedValues, e.imputed), e.imputedTol);
    if (e.imputedNorm) within(`${what}: what is in them (length)`, Math.sqrt(square(off)), e.imputedNorm);
  }
  fitted.dispose();
}

const table = (rows) => ({ data: rows.flat(), shape: [rows.length, rows[0].length] });
for (const { name, array, y, options, expect: e } of upstream.npls) {
  const what = `npls: ${name}`;
  const of = (key) => arrayOf(upstream.arrays[key]);
  const [x, Y] = [of(array), arrayOf(table(y))];
  if (e.error) {
    // (NaN among the responses is refused before the engine sees it, with the same identifier.)
    const said = await refusal(() => pw.npls(options).fit(x, Y));
    check(`${what}: ${e.error}`, said.includes(` ${e.error}: `), said);
    continue;
  }
  const fitted = await pw.npls(options).fit(x, Y);
  for (const { array: query, gives, tol } of e.predicts ?? []) {
    const { data, shape } = await fitted.predict(of(query));
    within(`${what}: ${query}`, String(shape) === String([gives.length, gives[0].length]) ? apart(data, gives.flat()) : Infinity, tol);
    if (e.r2Tol) within(`${what}: R² of ${query}`, Math.abs((await fitted.score(of(query), table(gives))) - 1), e.r2Tol);
  }
  const q = y[0].length;
  if (e.yMeanTol) within(`${what}: the means`, apart(fitted.yMean, y[0].map((_, j) => y.reduce((sum, row) => sum + row[j], 0) / y.length)), e.yMeanTol);
  if (e.ownScores) within(`${what}: scores`, apart((await fitted.transform(x)).X, fitted.trainingScores.X), e.ownScores);
  if (e.reconstructNorm) within(`${what}: the array (length of the difference)`, Math.sqrt(square((await fitted.reconstruct()).data.map((v, i) => v - x.data[i]))), e.reconstructNorm);
  if (e.components !== undefined) check(`${what}: ${e.components} component${e.components === 1 ? "" : "s"}`, fitted.numComponentsFitted === e.components && fitted.warnings.length === (e.components < options.numComponents ? 1 : 0), JSON.stringify(fitted.warnings));
  if (e.converged !== undefined) check(`${what}: ${e.converged ? "it settled" : "it did not settle"}`, fitted.converged === e.converged);
  if (e.reason) check(`${what}: ${e.reason}`, fitted.terminationReason === e.reason && fitted.warnings.length === 1, JSON.stringify([fitted.terminationReason, fitted.warnings]));
  if (e.factorSizes) check(`${what}: a matrix per mode, ${e.factorSizes.map((s) => s.join(" x ")).join(", ")}`, JSON.stringify(fitted.factors.map(({ rows, cols }) => [rows, cols])) === JSON.stringify(e.factorSizes));
  if (e.refusedQuery) {
    const { shape, error } = e.refusedQuery;
    const said = await refusal(() => fitted.predict({ data: Array(shape.reduce((a, b) => a * b)).fill(1), shape }));
    check(`${what}: ${error}`, said.startsWith(`SHAPE_MISMATCH ${error}: `), said);
  }
  if (e.samePls) {
    const dataset = ({ data, shape: [rows, cols] }, own) => new pw.Dataset({ name: "matrix", axis: Float64Array.from({ length: cols }, (_, j) => j), axisName: "variable", axisUnit: "index", X: Float64Array.from(data), y: Float64Array.from(own ?? Array(rows).fill(NaN)), ids: Array.from({ length: rows }, (_, i) => `r${i}`), roles: Array(rows).fill("calibration"), sourceRows: Array.from({ length: rows }, (_, i) => i) });
    const pls = await pw.pipeline(pw.pls({ components: e.samePls.components, scale: false })).fit(dataset(x, y.flat()));
    const query = of(e.samePls.query);
    within(`${what}: the predictions of pls()`, apart((await fitted.predict(query)).data, (await pls.predict(dataset(query))).values), e.samePls.tol);
  }
  if (e.crossValidation) {
    const { foldIds, scoring, foldScoresBelow, predictionsTol } = e.crossValidation;
    const cv = await pw.npls(options).crossValidate(x, Y, { foldIds, scoring });
    within(`${what}: the RMSE of every fold`, Math.max(...cv.foldScores), foldScoresBelow);
    within(`${what}: the predictions of the samples left out`, cv.foldScores.length === 3 ? apart(cv.predictions.data, y.flat()) : Infinity, predictionsTol);
    // In a pipeline, behind the centering of every variable: one response of a dataset, and both together.
    const dataset = (from, own) => new pw.Dataset({ name: "rows", axis: Float64Array.from({ length: 20 }, (_, j) => j), axisName: "variable", axisUnit: "index", X: Float64Array.from(from.data), y: Float64Array.from(own), ids: own.map((_, i) => `r${i}`), roles: own.map(() => "calibration"), sourceRows: own.map((_, i) => i) });
    for (let j = 0; j < q; j++) {
      const pipeline = await pw.pipeline(pw.standardScale({ withStd: false }), pw.npls(options)).fit(dataset(x, y.map((row) => row[j])));
      const { array: query, gives, tol } = e.predicts[0];
      within(`${what}: response ${j + 1} by a pipeline`, apart((await pipeline.predict(dataset(of(query), [0, 0, 0]))).values, gives.map((row) => row[j])), tol);
    }
    const { y: _, ...rest } = dataset(x, y.map(() => 0));
    const both = new pw.Dataset({ ...rest, Y: Float64Array.from(y.flat()) });
    const template = pw.pipeline(pw.standardScale({ withStd: false }), pw.npls(options));
    const { array: query, gives, tol } = e.predicts[0];
    const { values, cols } = await (await template.fit(both)).predict(dataset(of(query), [0, 0, 0]));
    within(`${what}: both by one pipeline`, cols === 2 ? apart(values, gives.flat()) : Infinity, tol);
    const held = await pw.crossValidate(template, both, { foldIds, scoring });
    within(`${what}: ... and by its crossValidate(), every fold and sample`, Math.max(...held.foldScores, apart(held.predictions.values, y.flat())), predictionsTol);
  }
  fitted.dispose();
}

console.log("\nThe independent calculation in NumPy and SciPy\n");
const measured = arrayOf(reference.array);
const [N, J, K] = measured.shape;
/** The array with the samples in the second mode. */
const turned = { shape: [J, N, K], data: Array.from({ length: N * J * K }, (_, at) => measured.data[(Math.floor(at / K) % N) * J * K + Math.floor(at / (N * K)) * K + (at % K)]) };
const end = { tolerance: 1e-15, maxIterations: 20000 };
const said = (options) => JSON.stringify(options).replace(/["{}]/g, "").replace(/([:,])/g, "$1 ");
for (const c of reference.parafac.optima) {
  const fitted = await pw.parafac({ ...c.options, ...end }).fit(c.turned ? turned : measured);
  within(`parafac ${said(c.options)}: the least sum of squares`, farthest([fitted.objectiveHistory.at(-1)], [c.objective]), 1e-10);
  within(`parafac ${said(c.options)}: the profiles and amounts`, Math.max(...fitted.factors.map((f, m) => apart(f.X, c.factors[m].flat()))), 1e-5);
  within(`parafac ${said(c.options)}: core consistency ${c.coreConsistency.toFixed(1)} %`, farthest([fitted.coreConsistency], [c.coreConsistency]), 1e-4);
}
{
  // Not quite trilinear, one component weak: the value depends on how the sizes are shared, and must not on which mode the samples are.
  const { array, options, coreConsistency, objective, oneMode } = reference.parafac.shared;
  for (const sampleMode of [1, 2, 3]) {
    const fitted = await pw.parafac({ ...options, sampleMode, ...end }).fit(array);
    within(`parafac, samples in mode ${sampleMode}: core consistency ${coreConsistency.toFixed(1)} % (all of the size in the scores: ${oneMode[sampleMode - 1].toFixed(1)} %)`, Math.max(farthest([fitted.coreConsistency], [coreConsistency]), farthest([fitted.objectiveHistory.at(-1)], [objective])), 1e-4);
  }
  const four = await pw.parafac({ numComponents: 1 }).fit(arrayOf(upstream.arrays.fourWay));
  within("parafac, four modes: core consistency of one component", Math.abs(four.coreConsistency - 100), 1e-9);
}
for (const c of reference.parafac.paths) {
  const fitted = await pw.parafac(c.options).fit(c.turned ? turned : measured);
  // (The sum of squares of a start from singular vectors depends on their signs, which nothing fixes; that of the sweeps does not.)
  const from = c.options.initialization === "random" ? 0 : 1;
  within(`parafac ${said(c.options)}: ${c.history.length - 1} sweeps, one by one`, fitted.objectiveHistory.length === c.history.length ? farthest(fitted.objectiveHistory.slice(from), c.history.slice(from)) : Infinity, 1e-9);
}
for (const c of reference.tucker.complete) {
  for (const algorithm of ["hosvd", "hooi"]) {
    const fitted = await pw.tucker({ ...c.options, algorithm, ...end }).fit(c.turned ? turned : measured);
    within(`tucker ${said(c.options)}, ${algorithm}: the sum of squares`, farthest([fitted.objectiveHistory.at(-1)], [c[algorithm].objective]), 1e-10);
    const off = fitted.factors.map(({ X, rows, cols }, m) => {
      const own = Array.from({ length: rows * rows }, (_, k) => dot(X.slice(Math.floor(k / rows) * cols, (Math.floor(k / rows) + 1) * cols), X.slice((k % rows) * cols, ((k % rows) + 1) * cols)));
      return apart(own, c[algorithm].projectors[m].flat());
    });
    within(`tucker ${said(c.options)}, ${algorithm}: the three subspaces`, Math.max(...off), 1e-6);
  }
}
const holed = { shape: measured.shape, data: measured.data.slice() };
for (const k of reference.gaps) holed.data[k] = NaN;
for (const c of reference.parafac.gaps) {
  const fitted = await pw.parafac({ ...c.options, ...end, missingX: "em" }).fit(holed);
  within(`parafac ${said(c.options)}, ${reference.gaps.length} gaps: the least sum of squares`, farthest([fitted.objectiveHistory.at(-1)], [c.objective]), 1e-9);
  within(`parafac ${said(c.options)}, ${reference.gaps.length} gaps: what is in them`, apart(fitted.imputedValues, c.imputed), 1e-4);
}
for (const c of reference.tucker.gaps) {
  const fitted = await pw.tucker({ ...c.options, missingX: "em" }).fit(holed);
  within(`tucker ${said(c.options)}, gaps: ${c.history.length - 1} rounds`, farthest(fitted.objectiveHistory, c.history), 1e-10);
}
{
  const size = (v) => v.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  const near = (a, b) => apart(a, b) / size(b);
  const settled = { tolerance: 1e-14, maxIterations: 5000 };
  const responses = (count) => nplsReference.y.map((row) => row.slice(0, count));
  for (const { name, array, new: fresh, responses: count, options, ...e } of nplsReference.models) {
    const limit = array === "x4" ? 1e-9 : 1e-12; // (four modes: see npls_models.rs)
    const Y = table(array === "x4" ? nplsReference.y4 : responses(count));
    const fitted = await pw.npls({ ...options, ...settled }).fit(nplsReference[array], Y);
    within(`npls, ${name}: the weights of a direct search`, Math.max(...fitted.factors.slice(1).map(({ X }, m) => near(X, e.weights[m].flat()))), limit);
    within(`npls, ${name}: the scores, and those of new samples`, Math.max(near(fitted.trainingScores.X, e.scores.flat()), near((await fitted.transform(nplsReference[fresh])).X, e.newScores.flat())), limit);
    within(`npls, ${name}: the predictions of new samples`, near((await fitted.predict(nplsReference[fresh])).data, e.predictions.flat()), limit);
    within(`npls, ${name}: what is left of the responses and of the array`, Math.max(near(fitted.yResidualSumSquares, e.yResidualSumSquares), near(fitted.xResidualSumSquares, e.xResidualSumSquares)), 1e-9);
    within(`npls, ${name}: the core`, String(fitted.core.shape) === String(e.core.shape) ? near(fitted.core.data, e.core.data) : Infinity, 1e-9);
  }
  const { rounds, pls2, crossValidation: c } = nplsReference;
  const plain = await pw.npls({ numComponents: rounds.numComponents }).fit(nplsReference.x, nplsReference.y);
  check(`npls: the scores and responses take turns ${rounds.counts.join(", ")} times`, String(plain.componentIterations) === String(rounds.counts), String(plain.componentIterations));
  for (const [count, wanted] of Object.entries(pls2.predictions)) {
    const fitted = await pw.npls({ numComponents: Number(count), featureShape: [pls2.x.shape[1], 1], ...settled }).fit(pls2.x, nplsReference.y);
    within(`npls with a mode of size one: PLS2 of ${count} component${count === "1" ? "" : "s"}`, near((await fitted.predict(pls2.new)).data, wanted.flat()), 1e-12);
  }
  const cv = await pw.npls({ numComponents: c.numComponents, ...settled }).crossValidate(nplsReference.x, nplsReference.y, { foldIds: c.foldIds });
  within("npls().crossValidate(): the predictions by refits", near(cv.predictions.data, c.predictions.flat()), 1e-10);
  within("npls().crossValidate(): the RMSE of each response", farthest(cv.perResponse.map(({ rmse }) => rmse), c.rmse), 1e-10);
  within("npls().crossValidate(): the RMSE of each fold", farthest(cv.foldScores, c.foldRmse), 1e-10);

  // The same by a pipeline, of a dataset with both responses: the rows of the array, whose last mode runs fastest.
  const flat = (array, y) => {
    const { data, shape: [rows, ...sizes] } = arrayOf(array);
    const cols = sizes.reduce((a, b) => a * b, 1);
    const names = ["Protein", "Fat"].slice(0, y?.[0].length);
    return new pw.Dataset({ name: "rows", axis: Float64Array.from({ length: cols }, (_, j) => j), axisName: "variable", axisUnit: "index", X: Float64Array.from(data), ids: Array.from({ length: rows }, (_, i) => `r${i}`), roles: Array(rows).fill("calibration"), sourceRows: Array.from({ length: rows }, (_, i) => i), ...(y ? { Y: Float64Array.from(y.flat()), responseNames: names } : { y: new Float64Array(rows).fill(NaN) }) });
  };
  for (const { name, array, new: fresh, responses: count, options, ...e } of nplsReference.models) {
    const featureShape = arrayOf(nplsReference[array]).shape.slice(1).reverse();
    const fitted = await pw.pipeline(pw.npls({ ...options, ...settled, featureShape })).fit(flat(nplsReference[array], array === "x4" ? nplsReference.y4 : responses(count)));
    const limit = array === "x4" ? 1e-9 : 1e-12;
    const { values } = await fitted.predict(flat(nplsReference[fresh]));
    within(`npls in a pipeline, ${name}: the predictions of new samples, and their scores`, Math.max(near(values, e.predictions.flat()), near((await fitted.transform(flat(nplsReference[fresh]))).scores, e.newScores.flat())), limit);
  }
  const rows = flat(nplsReference.x, nplsReference.y);
  const template = pw.pipeline(pw.npls({ numComponents: c.numComponents, featureShape: arrayOf(nplsReference.x).shape.slice(1).reverse(), ...settled }));
  const folds = await pw.crossValidate(template, rows, { foldIds: c.foldIds, scoring: "rmse", aggregation: "mean-fold" });
  within("npls in a pipeline, crossValidate(): the predictions by refits, the RMSE of each response and of each fold", Math.max(near(folds.predictions.values, c.predictions.flat()), farthest(folds.rmsePerResponse, c.rmse), farthest(folds.foldScores, c.foldRmse)), 1e-10);
  const { details } = await template.fit(rows);
  check("npls in a pipeline: details has yMean, yLoadings and scoreCoefficients of both", details.numResponses === 2 && details.yMean.length === 2 && details.yLoadings.length === 2 && details.scoreCoefficients.length === c.numComponents && details.scoreCoefficients[0].length === 2);
  const lacking = await refusal(() => template.fit(new pw.Dataset({ ...rows, Y: rows.Y.map((v, k) => (k === 7 ? NaN : v)) })));
  check("npls in a pipeline: a missing reference is refused, and the sample named", lacking.startsWith("NON_FINITE") && lacking.includes("npls() needs a finite reference value of every response") && lacking.includes("r3"), lacking);
}

{
  // MLPCA: a matrix with the standard deviation of every value.
  const { matrices, cases } = upstream.mlpca;
  const flat = (rows) => rows.flat();
  const times = (rows, scale = 1) => rows?.map((row) => row.map((v) => v * scale));
  const absolute = (v) => v.map(Math.abs);
  const relative = (a, b) => apart(a, b) / Math.max(...absolute(b));
  /** The weighted regression of each row of `x` on the columns of `v`, by the normal equations of one or two. */
  const weighted = (x, s, { X: v, cols }) => x.flatMap((row, i) => {
    const along = (a, b) => row.reduce((sum, _, j) => sum + (a(j) * b(j)) / s[i][j] ** 2, 0);
    const [one, two, own] = [(j) => v[j * cols], (j) => v[j * cols + 1], (j) => row[j]];
    if (cols === 1) return [along(one, own) / along(one, one)];
    const [aa, ab, bb, ax, bx] = [along(one, one), along(one, two), along(two, two), along(one, own), along(two, own)];
    return [(ax * bb - bx * ab) / (aa * bb - ab * ab), (bx * aa - ax * ab) / (aa * bb - ab * ab)];
  });
  for (const { name, x: data, s: errors, xScale, sScale, options, expect: e } of cases) {
    const what = `mlpca: ${name}`;
    const of = (key) => (key === null ? undefined : matrices[key]);
    const [x, s] = [times(of(data), xScale), times(of(errors), sScale)];
    if (e.error) {
      const said = await refusal(() => pw.mlpca(options).fit(x, s));
      check(`${what}: ${e.error}`, said.includes(` ${e.error}: `), said);
      continue;
    }
    const fitted = await pw.mlpca(options).fit(x, s);
    const rebuilt = (await fitted.reconstruct()).X;
    const history = fitted.objectiveHistory;
    const rise = Math.max(...history.slice(1).map((v, i) => v - history[i]));
    const { loadings, trainingScores: scores } = fitted;
    if (e.reconstructs) within(`${what}: the rows`, apart(rebuilt, flat(of(e.reconstructs.gives))), e.reconstructs.tol);
    if (e.objective) within(`${what}: the sum of squares`, Math.abs(fitted.objective - e.objective.value), e.objective.tol);
    if (e.logObjective) within(`${what}: its logarithm`, Math.abs(fitted.logObjective - e.logObjective.value), e.logObjective.tol);
    if (e.converged !== undefined) check(`${what}: ${e.converged ? "it settled" : "it did not settle"}`, fitted.converged === e.converged && fitted.warnings.length === (e.converged ? 0 : 1), JSON.stringify(fitted.warnings));
    if (e.reason) check(`${what}: ${e.reason}`, fitted.terminationReason === e.reason && (e.iterations === undefined || fitted.numIterations === e.iterations));
    if (e.iterationsAbove) check(`${what}: more than ${e.iterationsAbove} iteration`, fitted.numIterations > e.iterationsAbove);
    if (e.historyRise !== undefined) check(`${what}: ${history.length} sums of squares, none above the one before`, rise <= e.historyRise, String(rise));
    if (e.endRelTol) within(`${what}: the last of them is the sum of the model`, Math.abs(history.at(-1) / fitted.objective - 1), e.endRelTol);
    for (const { x: query, s: noise, tol } of e.projections ?? []) within(`${what}`, apart((await fitted.transform(of(query), of(noise))).X, weighted(of(query), of(noise), loadings)), tol);
    if (e.ownScores) {
      const d = await fitted.diagnostics(x, s);
      const wanted = weighted(x, s, loadings);
      within(what, Math.max(apart(scores.X, wanted), apart(d.scores.X, wanted)), e.ownScores);
      if (e.residualSum) within(`${what}: they add up to the sum of squares`, Math.abs(d.weightedResiduals.reduce((a, b) => a + b, 0) - fitted.objective), e.residualSum);
      if (e.patternCount) check(`${what}: patternCount ${e.patternCount}`, d.patternCount === e.patternCount);
    }
    if (e.sameFit) {
      const base = await pw.mlpca(options).fit(of(data), of(errors));
      within(`${what}: the rows`, apart(rebuilt.map((v) => v / xScale), (await base.reconstruct()).X), e.sameFit.tol);
      within(`${what}: the sum of squares`, Math.abs((fitted.objective * (sScale / xScale) ** 2) / base.objective - 1), e.sameFit.objectiveRelTol);
    }
    for (const { x: query, s: noise, row, tol } of e.sameScores ?? []) {
      const found = (await fitted.transform(of(query), of(noise))).X;
      within(`${what}: ${query} with ${noise}`, apart(found, scores.X.slice(row * scores.cols, row * scores.cols + found.length)), tol);
    }
    if (e.sizes) within(what, farthest(absolute((await fitted.transform(of(e.sizes.x), of(e.sizes.s))).X), e.sizes.gives), e.sizes.relTol);
    if (e.startAtMost) check(what, fitted.objective <= e.startAtMost && history[0] <= e.startAtMost);
    if (e.stationary) within(what, apart(weighted(x[0].map((_, j) => x.map((row) => row[j])), s[0].map((_, j) => s.map((row) => row[j])), scores), loadings.X), e.stationary);
    for (const { x: query, s: noise, error } of e.refused ?? []) {
      const said = await refusal(() => fitted.transform(of(query), of(noise)));
      check(`${what}: ${error}`, said.includes(` ${error}: `), said);
    }
    fitted.dispose();
  }
  for (const { name, x, s, numComponents, ...e } of mlpcaReference.problems) {
    const what = `mlpca, ${name}`;
    const fitted = await pw.mlpca({ numComponents }).fit(x, s);
    within(`${what}: ${fitted.numIterations} iterations, the sum after each`, relative(fitted.objectiveHistory, e.secondStart ?? e.firstStart), 1e-9);
    check(`${what}: no further than 1e-8 of it above the least sum that a direct search finds`, fitted.objective <= e.objective * (1 + 1e-8) && fitted.objective < e.pcaLoadings, String(fitted.objective / e.objective - 1));
    const settled = await pw.mlpca({ numComponents, tolerance: 1e-15, maxIterations: 20000 }).fit(x, s);
    within(`${what}: that sum, run to the end`, Math.abs(settled.objective / e.objective - 1), 1e-12);
    within(`${what}: the loadings and singular values`, Math.max(relative(settled.loadings.X, flat(e.loadings)), relative(settled.singularValues, e.singularValues)), 1e-6);
    within(`${what}: the rows, and scores of new ones`, Math.max(relative((await settled.reconstruct()).X, flat(e.model)), relative((await settled.transform(e.new, e.newS)).X, flat(e.newScores))), 1e-6);
  }
}

console.log("\nThe form of the data, and what a model gives\n");
const labels = [Array.from({ length: N }, (_, i) => `sample ${i + 1}`), Array.from({ length: J }, (_, j) => 300 + 12 * j), null];
const named = { ...measured, labels };
{
  const fitted = await pw.parafac({ numComponents: 3 }).fit(named);
  check("every mode has its matrix, with its labels", fitted.factors.length === 3 && fitted.factors.every((f, m) => f.rows === measured.shape[m] && f.cols === 3 && JSON.stringify(f.labels) === JSON.stringify(labels[m])));
  check("the amounts are the scores, and the factor of the samples", JSON.stringify(fitted.trainingScores) === JSON.stringify(fitted.factors[0]));
  const profiles = fitted.factors.slice(1).flatMap((f) => [0, 1, 2].map((r) => column(f, r)));
  check("parafac: every profile has length one and a positive largest value", profiles.every((v) => Math.abs(square(v) - 1) < 1e-12 && v.reduce((top, x) => (Math.abs(x) > Math.abs(top) ? x : top)) > 0));
  const sizes = [0, 1, 2].map((r) => Math.sqrt(square(column(fitted.trainingScores, r))));
  check("parafac: ... and the component with the largest amounts comes first", sizes[0] > sizes[1] && sizes[1] > sizes[2], sizes.join(", "));
  check("the array it describes, and that of new samples, have shape and labels", await fitted.reconstruct().then(({ shape, labels: own }) => String(shape) === String(measured.shape) && JSON.stringify(own) === JSON.stringify(labels)));
  const two = { data: measured.data.slice(J * K, 3 * J * K), shape: [2, J, K], labels: [["sample 2", "sample 3"], null, null] };
  const scores = await fitted.transform(two);
  within("new samples score as they did in the fit", apart(scores.X, fitted.trainingScores.X.slice(3, 9)), 1e-10);
  check("... under their own labels", String(scores.labels) === "sample 2,sample 3" && String((await fitted.inverseTransform(scores)).labels[0]) === "sample 2,sample 3");
  const d = await fitted.diagnostics(two);
  within("diagnostics(): residuals and relative error of one another", Math.abs(Math.sqrt(square(two.data) && d.qResiduals.reduce((a, b) => a + b, 0) / square(two.data)) - d.relativeReconstructionError), 1e-12);
  const rows = await fitted.inverseTransform([[1, 0, 0]]);
  const { data, shape } = fitted.featureBasis;
  within("the pattern of a component is the array of one unit of it", String(shape) === String([3, J, K]) ? apart(rows.data, data.slice(0, J * K)) : Infinity, 1e-15);
  within("... and the outer product of its profiles", apart(rows.data, Float64Array.from({ length: J * K }, (_, k) => fitted.factors[1].X[Math.floor(k / K) * 3] * fitted.factors[2].X[(k % K) * 3])), 1e-12);
  const other = await refusal(() => fitted.transform({ ...two, labels: [null, labels[1].map((v) => v + 1), null] }));
  check("new samples at other wavelengths are refused", /^AXIS_MISMATCH: .*entry 1 of mode 2 is 301, but 300 /.test(other), other);
  const holes = await refusal(() => fitted.transform({ data: two.data.map((v, i) => (i === 17 ? NaN : v)), shape: two.shape }));
  check("new samples with a gap are refused, by place", /^NON_FINITE patworks:multiway:TensorShape: .*first at place 1, 2, 7 .*New samples must be complete/.test(holes), holes);
  check("describe()", JSON.stringify(fitted.describe()) === JSON.stringify({ op: "PARAFAC", version: 1, numComponents: 3, sampleMode: 1, center: false, modeSizes: measured.shape }), JSON.stringify(fitted.describe()));
  fitted.dispose();
  const gone = await refusal(() => fitted.transform(two));
  check("after dispose() the numbers stay, and the methods say so", gone.startsWith("STALE_HANDLE: ") && fitted.factors[0].X.length === 3 * N, gone);

  const nested = Array.from({ length: N }, (_, i) => Array.from({ length: J }, (_, j) => measured.data.slice((i * J + j) * K, (i * J + j + 1) * K)));
  const own = await pw.tucker({ ranks: [2, 2, 2] }).fit(nested);
  const flat = await pw.tucker({ ranks: [2, 2, 2] }).fit(named);
  check("nested lists are the same array", JSON.stringify([own.core, own.trainingScores.X]) === JSON.stringify([flat.core, flat.trainingScores.X]));
  check("the same object goes into multiwayPCA()", (await pw.multiwayPCA({ numComponents: 2 }).fit(named).then((m) => m.transform(named))) !== undefined);
}
{
  // A channel that no sample has: no other cell says anything of it. (reference.gaps has one cell that no sample has: that is no such thing.)
  const without = (mode, ...entries) => ({ ...named, data: measured.data.map((v, at) => (entries.includes([Math.floor(at / (J * K)), Math.floor(at / K) % J, at % K][mode - 1]) ? NaN : v)) });
  const warnings = async (array, make = pw.parafac({ missingX: "em", maxIterations: 1000 })) => (await make.fit(array)).warnings.join(" | ");
  const [one, two] = [await warnings(without(2, J - 1)), await warnings(without(3, 0, 4), pw.tucker({ ranks: [2, 2, 2], missingX: "em", maxIterations: 1000 }))];
  check("a channel without any value has a warning, with its label", new RegExp(`^Mode 2 has no value at all at entry ${J} \\(${labels[1].at(-1)}\\)\\. Nothing says what belongs there.*Leave it out of the array\\.$`).test(one), one);
  check("... two of them too, in tucker()", /^Mode 3 has 2 entries without any value, the first of them entry 1\. .*Leave them out/.test(two), two);
  const some = await warnings(holed);
  check("... and gaps that others fill have none", some === "", some);
}
{
  // Cells that no sample has, as when scatter is cut out of every landscape at the same place: of an array made of three profiles, so what belongs there is known.
  const bump = (at, place, width) => Math.exp(-(((at - place) / width) ** 2));
  const shape = [12, 9, 8];
  const [n, j, k] = shape;
  const parts = [[2, 2, 1.5, 2], [4.5, 2.5, 5, 2], [7, 2, 3, 1.5]];
  const full = Array.from({ length: n * j * k }, (_, at) => parts.reduce((sum, [a, b, c, d], r) => sum + (1 + ((Math.floor(at / (j * k)) * (r + 2)) % 5)) * bump(Math.floor(at / k) % j, a, b) * bump(at % k, c, d), 0));
  const top = Math.max(...full);
  const wavelengths = Array.from({ length: j }, (_, i) => 300 + 10 * i);
  const cut = (at) => Math.abs((Math.floor(at / k) % j) - (at % k)) < 1; // the diagonal: one cell of each of the 8 columns
  const without = (test) => ({ data: full.map((v, at) => (test(at) ? NaN : v)), shape, labels: [null, wavelengths, null] });
  const off = (fitted) => fitted.missingIndices.reduce((worst, at, i) => Math.max(worst, Math.abs(fitted.imputedValues[i] - full[at])), 0) / top;
  const long = { missingX: "em", maxIterations: 5000, tolerance: 1e-13 };
  const models = { "parafac()": (options) => pw.parafac({ numComponents: 3, ...long, ...options }), "tucker()": (options) => pw.tucker({ ranks: [3, 3, 3], ...long, ...options }) };
  for (const [name, make] of Object.entries(models)) {
    const kept = await make({ center: false }).fit(without(cut));
    within(`${name} with center: false fills cells that no sample has (part of the largest value)`, off(kept), 1e-6);
    check(`... without a warning`, kept.converged && kept.warnings.length === 0, kept.warnings.join(" | "));
    const centred = await make(name === "tucker()" ? {} : { center: true }).fit(without(cut)); // (tucker() centres when nothing is said)
    check(`${name} with center: true cannot, and says so, with the way out`, off(centred) > 0.1 && centred.converged && centred.warnings.length === 1 && /^8 cells have no value in any sample, the first of them at entry 1 \(300\) of mode 2, entry 1 of mode 3\. With center: true .* With center: false the model fills them/.test(centred.warnings[0]), centred.warnings.join(" | "));
  }
  const one = await models["tucker()"]().fit(without((at) => at % (j * k) === 4 * k + 6));
  check("... of a single cell too", /^One cell has no value in any sample \(entry 5 \(340\) of mode 2, entry 7 of mode 3\)\. .*fills it from the other cells, as long as it has fewer components than the sizes of the modes allow\.$/.test(one.warnings.join(" | ")), one.warnings.join(" | "));
  const some = await models["tucker()"]().fit(without((at) => at % (j * k) === 4 * k + 6 && at > j * k));
  check("... and has none for a cell that one sample has", some.warnings.length === 0, some.warnings.join(" | "));
  // The samples in another mode; and a channel without a value, whose cells are not counted again.
  const other = { data: Float64Array.from({ length: j * n * k }, (_, at) => (Math.floor(at / (n * k)) === 4 && at % k === 6 ? NaN : full[(Math.floor(at / k) % n) * j * k + Math.floor(at / (n * k)) * k + (at % k)])), shape: [j, n, k], labels: [wavelengths, null, null] };
  const moved = await models["tucker()"]({ sampleMode: 2 }).fit(other);
  check("... with the samples in mode 2", /^One cell has no value in any sample \(entry 5 \(340\) of mode 1, entry 7 of mode 3\)\. /.test(moved.warnings.join(" | ")), moved.warnings.join(" | "));
  const both = await models["tucker()"]().fit(without((at) => at % k === 0 || at % (j * k) === 4 * k + 6));
  check("... beside a channel without a value, a warning each", both.warnings.length === 2 && /^Mode 3 has no value at all at entry 1\. /.test(both.warnings[0]) && /^One cell has no value in any sample \(entry 5 \(340\) of mode 2, entry 7 of mode 3\)/.test(both.warnings[1]), both.warnings.join(" | "));
}
{
  const fit = (options) => pw.parafac({ numComponents: 2, initialization: "random", ...options }).fit(measured).then((m) => JSON.stringify(m.objectiveHistory));
  const [a, b, c] = [await fit({ seed: 1 }), await fit({ seed: 1 }), await fit({ seed: 2 })];
  check("a random start repeats with its seed, and another seed is another start", a === b && a !== c);
}
{
  // N-PLS: names, the forms of the responses, the numbers of one another.
  const { x, y, new: fresh } = nplsReference;
  const [n, j, k] = x.shape;
  const ids = Array.from({ length: n }, (_, i) => `batch ${i + 1}`);
  const array = { ...x, labels: [ids, Array.from({ length: j }, (_, i) => 300 + i), null] };
  const Y = { ...table(y), labels: [ids, ["protein", "fat"]] };
  const fitted = await pw.npls({ numComponents: 3 }).fit(array, Y);
  const predicted = await fitted.predict({ ...fresh, labels: [["a", "b", "c", "d", "e"], null, null] });
  check("npls: predictions have the form of the responses, with the names of both", String(predicted.shape) === "5,2" && JSON.stringify(predicted.labels) === JSON.stringify([["a", "b", "c", "d", "e"], ["protein", "fat"]]), JSON.stringify(predicted.labels));
  check("npls: a matrix per mode with its labels, the samples' is the scores", JSON.stringify(fitted.factors.map(({ rows, cols, labels: own }) => [rows, cols, own])) === JSON.stringify([[n, 3, ids], [j, 3, array.labels[1]], [k, 3, null]]) && fitted.factors[0] === fitted.trainingScores);
  const d = await fitted.diagnostics(array, Y);
  within("npls: diagnostics(): references less predictions", apart(d.residuals.data, d.predictions.data.map((v, i) => Y.data[i] - v)), 1e-15);
  const left = d.residuals.data.reduce((sums, v, i) => ((sums[i % 2] += v * v), sums), [0, 0]);
  within("npls: diagnostics(): the RMSE of each response", farthest(d.perResponse.map(({ rmse }) => rmse), left.map((v) => Math.sqrt(v / n))), 1e-12);
  within("npls: diagnostics(): the residuals of the array add up to what the fit left", farthest([d.qResiduals.reduce((a, b) => a + b, 0)], [fitted.xResidualSumSquares.at(-1)]), 1e-10);
  within("npls: score() is the mean R²", Math.abs((await fitted.score(array, Y)) - (d.perResponse[0].r2 + d.perResponse[1].r2) / 2), 1e-15);
  within("npls: the scores stand for the reconstruction", apart((await fitted.inverseTransform(await fitted.transform(array))).data, d.reconstruction.data), 1e-12);
  const one = y.map((row) => row[0]);
  const forms = [one, Float64Array.from(one), one.map((v) => [v]), { data: one, shape: [n, 1] }, { data: one, shape: [1, n] }];
  const same = [];
  for (const form of forms) same.push(JSON.stringify(Array.from((await (await pw.npls().fit(x, form)).predict(fresh)).data)));
  check("npls: one response as a list, a typed array, rows or an array is the same", new Set(same).size === 1);
  // Rows of samples and featureShape: the sizes in the order in which they run, the fastest first.
  const flipped = await pw.npls({ numComponents: 3, featureShape: [k, j] }).fit({ data: x.data, shape: [n, j * k] }, y);
  within("npls: the same samples as rows, with featureShape", apart((await flipped.predict({ data: fresh.data, shape: [5, j * k] })).data, predicted.data), 1e-11);
  check("npls: ... whose reconstruction is an array of the sizes given", String((await flipped.reconstruct()).shape) === String([n, k, j]));
  const other = await refusal(() => fitted.predict({ ...fresh, labels: [null, Array.from({ length: j }, (_, i) => 301 + i), null] }));
  check("npls: new samples at other wavelengths are refused", /^AXIS_MISMATCH: .*entry 1 of mode 2 is 301, but 300 /.test(other), other);
  // A size of 1 at the end does not count, for the labels either.
  const long1 = { data: x.data, shape: [n, j, k, 1], labels: [...array.labels, null] };
  const last = await pw.npls({ numComponents: 3 }).fit(long1, Y);
  check("npls: an array with a size of 1 at the end keeps its labels", JSON.stringify(last.factors.map(({ labels: own }) => own)) === JSON.stringify([ids, array.labels[1], null]));
  const shifted = await refusal(() => last.predict({ data: fresh.data, shape: [5, j, k, 1], labels: [null, array.labels[1].map((v) => v + 50), null, null] }));
  check("npls: ... and refuses new samples at other wavelengths", /^AXIS_MISMATCH: .*entry 1 of mode 2 is 350, but 300 /.test(shifted), shifted);
  // Rows with names of their columns: they are compared as those of an array are. A mode that has all the columns has their names.
  const columns = Array.from({ length: j * k }, (_, i) => 1000 + i);
  const asRows = (own, values = x.data) => ({ data: values, shape: [values.length / (j * k), j * k], labels: [null, own] });
  const byRows = await pw.npls({ numComponents: 3, featureShape: [k, j] }).fit(asRows(columns), y);
  const back = columns.slice().reverse();
  for (const method of ["predict", "transform", "diagnostics", "score"]) {
    const said = await refusal(() => byRows[method](asRows(back), ...(method === "score" ? [y] : [])));
    check(`npls: ${method}() refuses rows whose columns have other names than in the fit`, new RegExp(`^AXIS_MISMATCH: ${method}\\(\\): column 1 is ${back[0]}, but 1000 in the rows the model was fitted on`).test(said), said);
  }
  check("npls: ... and takes those with the same names, or without", String((await byRows.predict(asRows(columns, fresh.data))).data) === String((await byRows.predict(asRows(null, fresh.data))).data));
  const flat1 = await pw.npls({ featureShape: [j * k, 1] }).fit(asRows(columns), y);
  check("npls: with a mode of size one the other has the names of the columns", String(flat1.factors[1].labels) === String(columns) && flat1.factors[2].labels === null);
  const flat2 = await refusal(() => flat1.predict({ ...asRows(null), shape: [n, j * k, 1], labels: [null, back, null] }));
  check("npls: ... which an array must have too", /^(AXIS_MISMATCH): predict\(\): .* 1 .*, but 1000 in the /.test(flat2), flat2);
  // One new sample: its reference values are 1 x 1, or 1 x 2, samples x responses, never a response in a row.
  {
    const own = { ...table(y.map((row) => [row[0]])), labels: [ids, ["protein"]] };
    const single = await pw.npls({ numComponents: 3 }).fit(array, own);
    const [plain, named] = [null, [["new 1"], null, null]].map((labels) => ({ data: fresh.data.slice(0, j * k), shape: [1, j, k], ...(labels && { labels }) }));
    const predicted = await single.predict(named);
    const value = { data: [predicted.data[0] + 0.5], shape: [1, 1] };
    for (const [what, given, reference, name] of [
      ["both named", named, { ...value, labels: [["new 1"], ["protein"]] }, "new 1"],
      ["the reference value named", plain, { ...value, labels: [["new 1"], ["protein"]] }, "new 1"],
      ["only the response named", plain, { ...value, labels: [null, ["protein"]] }, undefined],
      ["what predict() gave", named, { ...predicted, data: value.data }, "new 1"],
      ["a list", named, value.data, "new 1"],
    ]) {
      const d = await single.diagnostics(given, reference).catch((error) => ({ error: error.message }));
      check(`npls: one new sample and its reference value, ${what}`, !d.error && Math.abs(d.residuals.data[0] - 0.5) < 1e-12 && Math.abs(d.perResponse[0].rmse - 0.5) < 1e-12 && d.predictions.labels[0]?.[0] === name && String(d.predictions.labels[1]) === "protein", d.error ?? JSON.stringify(d.predictions.labels));
    }
    check("npls: ... by score() too, where R² of one value is no number", Number.isNaN(await single.score(named, { ...value, labels: [["new 1"], ["protein"]] }).catch((error) => error.message)));
    const wrong = await refusal(() => single.diagnostics(named, { ...value, labels: [["new 1"], ["fat"]] }));
    check("npls: ... and another response is still refused", /^AXIS_MISMATCH: diagnostics\(\): response 1 is "fat", but "protein" in the fit/.test(wrong), wrong);
    const row = await pw.npls({ numComponents: 3 }).fit(array, { data: own.data, shape: [1, n], labels: [["protein"], ids] });
    check("npls: ... while several samples can have theirs in a row, with its names", String(row.trainingScores.labels) === String(ids) && String(row.responseNames) === "protein" && String(row.trainingScores.X) === String(single.trainingScores.X));
  }
  // The reference values under other names than in the fit, or in another order.
  const swapped = { data: Y.data.map((_, i) => Y.data[i ^ 1]), shape: Y.shape, labels: [ids, ["fat", "protein"]] };
  for (const method of ["diagnostics", "score"]) {
    const said = await refusal(() => fitted[method](array, swapped));
    check(`npls: ${method}() refuses responses in another order than in the fit`, new RegExp(`^AXIS_MISMATCH: ${method}\\(\\): response 1 is "fat", but "protein" in the fit`).test(said), said);
  }
  check("npls: ... and takes them without names", (await fitted.score(array, table(y))) === (await fitted.score(array, Y)));
  const cv = await pw.npls({ numComponents: 3 }).crossValidate(array, Y, { method: "kfold", folds: 7, seed: 5, scoring: "r2" });
  check("npls().crossValidate(): the split, the names and one score per fold", cv.method === "kfold" && cv.folds === 7 && cv.foldScores.length === 7 && cv.numComponentsFitted.length === 7 && JSON.stringify(cv.predictions.labels) === JSON.stringify(Y.labels) && cv.perResponse[1].response === "fat");
  within("npls().crossValidate(): R² is the mean over the responses", Math.abs(cv.score - (cv.perResponse[0].r2 + cv.perResponse[1].r2) / 2), 0);
  const mean = await pw.npls({ numComponents: 3 }).crossValidate(array, Y, { folds: 7, aggregation: "mean-fold" });
  within("npls().crossValidate(): aggregation mean-fold", Math.abs(mean.score - mean.foldScores.reduce((a, b) => a + b, 0) / 7), 0);
  // Weights count in the scores alone; splits are any design of makeSplits().
  const weights = Array.from({ length: n }, (_, i) => i % 3);
  const weighted = await pw.npls({ numComponents: 3 }).crossValidate(array, Y, { folds: 7, weights });
  const even = await pw.npls({ numComponents: 3 }).crossValidate(array, Y, { folds: 7 });
  const rmseOf = (predictions, w) => [0, 1].map((r) => Math.sqrt(w.reduce((sum, v, i) => sum + v * (predictions[i * 2 + r] - Y.data[i * 2 + r]) ** 2, 0) / w.reduce((a, b) => a + b, 0)));
  check("npls().crossValidate(): weights change no prediction", String(weighted.predictions.data) === String(even.predictions.data));
  within("npls().crossValidate(): ... and the scores as they should", farthest(weighted.perResponse.map(({ rmse }) => rmse), rmseOf(even.predictions.data, weights)), 1e-13);
  within("npls: score() with weights", Math.abs((await fitted.score(array, Y, { weights })) - [0, 1].reduce((sum, r) => {
    const [total, mean] = [weights.reduce((a, b) => a + b, 0), weights.reduce((a, w, i) => a + w * Y.data[2 * i + r], 0) / weights.reduce((a, b) => a + b, 0)];
    const about = weights.reduce((a, w, i) => a + w * (Y.data[2 * i + r] - mean) ** 2, 0);
    return sum + (1 - (rmseOf(d.predictions.data, weights)[r] ** 2 * total) / about) / 2;
  }, 0)), 1e-13);
  within("npls: score() with weights of 1 is that without", Math.abs((await fitted.score(array, Y, { weights: weights.map(() => 1) })) - (await fitted.score(array, Y))), 1e-15);
  const twice = await pw.npls({ numComponents: 3 }).crossValidate(array, Y, { splits: await pw.makeSplits(n, { method: "kfold", numFolds: 7, numRepeats: 2, seed: 5 }) });
  const second = Array.from({ length: n }, (_, i) => twice.splits.slice(7).findIndex(({ testIndices }) => testIndices.includes(i)));
  const alone = await pw.npls({ numComponents: 3 }).crossValidate(array, Y, { foldIds: second });
  within("npls().crossValidate(): the second of two repeats is that split by itself", apart(alone.predictions.data, twice.pooledPredictions.data.slice(2 * n).reduce((inOrder, v, k) => ((inOrder[2 * twice.pooledSampleIndices[n + (k >> 1)] + (k % 2)] = v), inOrder), [])), 0);
  check("npls().crossValidate(): ... with two predictions of every sample, and none in one row each", twice.numSplits === 14 && twice.foldIds === null && twice.predictions === null && twice.testCounts.every((c) => c === 2) && twice.splitPredictions[3].labels[0][0] === ids[twice.splits[3].testIndices[0]]);
  const groups = Array.from({ length: n }, (_, i) => `lot ${i >> 1}`);
  const whole = await pw.npls({ numComponents: 3 }).crossValidate(array, Y, { splits: await pw.makeSplits(n, { method: "group", groups, numFolds: 4 }) });
  check("npls().crossValidate(): groups by makeSplits() stay together", whole.isPartition && groups.every((g, i) => whole.foldIds[i] === whole.foldIds[groups.indexOf(g)]) && whole.predictions.data.length === 2 * n);
  // As many samples as a call cannot take as arguments.
  const many = 150_000;
  const long = { data: Float64Array.from({ length: 4 * many }, (_, i) => ((i >> 2) % 7) * (1 + (i % 4)) + ((i >> 2) % 5) * (i % 4 === 2)), shape: [many, 2, 2] };
  const lots = await pw.npls({ numComponents: 1 }).crossValidate(long, Float64Array.from({ length: many }, (_, i) => i % 7), { method: "contiguous", folds: 2 });
  check("npls().crossValidate(): 150,000 samples", lots.predictions.data.length === many && lots.foldScores.length === 2 && lots.score < 0.5, String(lots.score));
  const step = pw.npls({ featureShape: [6, 4] });
  {
    // Gaps filled as the refusal says: only they change. The model at every place would lose the third substance, which is weak and the one asked for.
    let state = 1;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const shape = [20, 12, 8];
    const amounts = Array.from({ length: shape[0] }, () => [random(), random(), 0.2 * random()]);
    const band = (at, place, width) => Math.exp(-(((at - place) / width) ** 2));
    const full = amounts.flatMap((own) => Array.from({ length: shape[1] * shape[2] }, (_, at) => [[3, 2.5, 2, 2], [7, 2.5, 5, 2], [10, 2, 1, 1.5]].reduce((sum, [a, b, c, d], r) => sum + own[r] * band(Math.floor(at / shape[2]), a, b) * band(at % shape[2], c, d), 0.002 * (random() - 0.5))));
    const data = full.map((v, i) => (i % 23 === 5 ? NaN : v));
    const third = amounts.map((own) => own[2]);
    const filler = await pw.parafac({ missingX: "em", maxIterations: 2000 }).fit({ data, shape });
    const filled = data.slice();
    filler.missingIndices.forEach((at, i) => (filled[at] = filler.imputedValues[i]));
    const errors = [];
    for (const given of [full, filled, (await filler.reconstruct()).data]) errors.push((await pw.npls({ numComponents: 3 }).crossValidate({ data: given, shape }, third, { method: "venetian", folds: 5 })).rmse);
    {
      // Rows: parafac() needs the shape that the refusal names, and the places of the gaps stay.
      const model = pw.npls({ numComponents: 3, featureShape: [shape[2], shape[1]] });
      const rows = { data, shape: [shape[0], shape[1] * shape[2]] };
      for (const [name, run] of [["fit", () => model.fit(rows, third)], ["crossValidate", () => model.crossValidate(rows, third)]]) {
        const said = await refusal(run);
        const named = JSON.parse(/ to the same data with shape: (\[[\d, ]+\]) and put its imputedValues\[k\] at place missingIndices\[k\] of data/.exec(said)?.[1] ?? "null");
        const again = named && (await pw.parafac({ missingX: "em", maxIterations: 2000 }).fit({ data, shape: named }));
        check(`npls().${name}(): rows with a gap are refused with the shape that parafac() needs`, String(named) === String(shape) && String(again.missingIndices) === String(filler.missingIndices) && String(again.imputedValues) === String(filler.imputedValues), said);
      }
      const [a, b] = [await model.fit({ ...rows, data: filled }, third), await pw.npls({ numComponents: 3 }).fit({ data: filled, shape }, third)];
      within("npls: ... and filled so they give the model of the array", apart((await a.predict({ ...rows, data: filled })).data, (await b.predict({ data: filled, shape })).data), 1e-11);
    }
    check("npls: with the gaps alone filled the error stays small, with reconstruct() it does not", filled.every((v, i) => Number.isFinite(v) && (Number.isNaN(data[i]) || v === data[i])) && errors[1] < 0.1 * errors[2], errors.map((v) => v.toExponential(1)).join(", "));
  }
  check("npls() is a plain step besides", JSON.stringify(step) === JSON.stringify({ op: "NPLS", version: 1, numComponents: 2, sampleMode: 1, center: true, featureShape: [6, 4], maxIterations: 200, tolerance: 1e-8, seed: 2300, maxBytes: 536870912 }) && Object.isFrozen(step), JSON.stringify(step));
  fitted.dispose();
  const gone = await refusal(() => fitted.predict(fresh));
  check("npls: after dispose() the methods say so", gone.startsWith("STALE_HANDLE: "), gone);
}

console.log("\nWhat is refused\n");
const refused = async (what, run, pattern) => {
  const text = await refusal(run);
  check(what, pattern.test(text), text);
};
const at = (options, data = measured) => () => pw.parafac({ numComponents: 2, ...options }).fit(data);
await refused("a misspelt option", () => pw.parafac({ components: 2 }), /^INVALID_OPTION: "components" is not an option of parafac\(\)/);
await refused("half a component", () => pw.parafac({ numComponents: 1.5 }), /^INVALID_OPTION: numComponents of parafac\(\)/);
await refused("a start it does not have", () => pw.parafac({ initialization: "nndsvd" }), /^INVALID_OPTION: initialization of parafac\(\)/);
await refused("a seed below 0", () => pw.parafac({ seed: -1 }), /^INVALID_OPTION: seed of parafac\(\)/);
await refused("ranks that are one number", () => pw.tucker({ ranks: 2 }), /^INVALID_OPTION: ranks of tucker\(\)/);
for (const ranks of [[7, 2, 2], [5, 1, 1]]) {
  const most = ranks[1] * ranks[2];
  await refused(`tucker: ranks ${ranks.join(", ")}, with what is wrong`, () => pw.tucker({ ranks }).fit(measured), new RegExp(`^COMPONENTS_UNAVAILABLE patworks:multiway:DegenerateTensor: The rank of the samples is ${ranks[0]}, but the other ranks make only ${most} .*at most ${most}`));
}
await refused("a mode that is not there", at({ sampleMode: 4 }), /^\w+ patworks:multiway:\w+: /);
await refused("more components than the array has", at({ numComponents: 1000 }), /^\w+ patworks:multiway:\w+: /);
await refused("too few numbers for the shape", at({}, { data: [1, 2, 3], shape: [2, 2, 2] }), /^SHAPE_MISMATCH patworks:arguments:Size: .*needs 8 values; it has 3/);
await refused("null for a number", at({}, { data: [1, 2, 3, null, 5, 6, 7, 8], shape: [2, 2, 2] }), /patworks:multiway:InvalidTensor: .*NaN, not null/);
await refused("... by multiwayPCA() too", () => pw.multiwayPCA({ numComponents: 1 }).fit({ data: [1, 2, 3, null, 5, 6, 7, 8], shape: [2, 2, 2] }), /patworks:multiway:InvalidTensor: /);
await refused("a table", at({}, { data: [1, 2, 3, 4], shape: [2, 2] }), /^SHAPE_MISMATCH patworks:multiway:TensorShape: /);
await refused("a gap, with what to do", at({}, holed), /^NON_FINITE patworks:multiway:TensorShape: .*Set missingX: "em"/);
await refused("Infinity, also with missingX em", at({ missingX: "em" }, { ...measured, data: measured.data.map((v, i) => (i === 0 ? Infinity : v)) }), /^NON_FINITE patworks:multiway:TensorShape: 1 of the|^NON_FINITE patworks:multiway:TensorShape: parafac\(\)\.fit\(\): 1 of the \d+ values are not finite, the first at place 1, 1, 1/);
await refused("labels for two of three modes", at({}, { ...measured, labels: [null, null] }), /^SHAPE_MISMATCH: .*one entry per dimension/);
await refused("too few labels", at({}, { ...measured, labels: [["a"], null, null] }), /^SHAPE_MISMATCH: .*mode 1 has 12 entries, but 1 labels/);
await refused("labels of mixed kinds", at({}, { ...measured, labels: [null, null, Array.from({ length: K }, (_, k) => (k ? k : "a"))] }), /^INVALID_OPTION: .*labels of mode 3/);

{
  const { x, y } = nplsReference;
  const [n] = x.shape;
  const fit = (Y, data = x, options) => () => pw.npls(options).fit(data, Y);
  await refused("npls: no responses", fit(undefined), /^INVALID_OPTION: npls\(\)\.fit\(\) needs the responses after the array/);
  await refused("npls: too few of them", fit(y.slice(1)), new RegExp(`^SHAPE_MISMATCH patworks:multiway:Responses: .*${n} samples, and there are ${n - 1} rows`));
  await refused("npls: one that is missing, by place", fit(y.map((row, i) => (i === 2 ? [row[0], NaN] : row))), /^NON_FINITE patworks:multiway:Responses: .*first at place 3, 2 .*Leave a sample without a reference value out/);
  await refused("npls: other samples than the array's", fit({ ...table(y), labels: [y.map((_, i) => `b${i}`), null] }, { ...x, labels: [y.map((_, i) => `a${i}`), null, null] }), /^AXIS_MISMATCH: .*sample 1 is "a0" in the array and "b0" in the responses/);
  await refused("npls: a gap in the array, with what to do", fit(y, { ...x, data: x.data.map((v, i) => (i === 5 ? NaN : v)) }), /^NON_FINITE patworks:multiway:TensorShape: .*first at place 1, 1, 6 .*Fill the gaps, and only them: .*imputedValues\[k\] at place missingIndices\[k\].*reconstruct\(\) would replace the measured values too/);
  await refused("npls: a table without featureShape, with what to do", fit(y, { data: x.data, shape: [n, x.data.length / n] }), /^SHAPE_MISMATCH patworks:multiway:TensorShape: .*featureShape/);
  await refused("npls: featureShape of another size", fit(y, { data: x.data, shape: [n, x.data.length / n] }, { featureShape: [5, 5] }), /^SHAPE_MISMATCH patworks:multiway:ShapeMismatch: .*makes 25 values per sample, but the rows have 63/);
  await refused("npls: featureShape of one size, with the order of the sizes", () => pw.npls({ featureShape: [5] }), /^INVALID_OPTION: featureShape of npls\(\) .*the one that runs fastest first, such as \[12, 25\] for the rows of an array of shape \[samples, 25, 12\]/);
  await refused("npls: tolerance 1", () => pw.npls({ tolerance: 1 }), /^INVALID_OPTION: tolerance of npls\(\) must be a positive finite number below 1/);
  await refused("npls: too little memory, with what to do", fit(y, x, { maxBytes: 1000 }), /^INVALID_OPTION patworks:multiway:MemoryLimit: .*raise maxBytes/);
  const cv = (options) => () => pw.npls().crossValidate(x, y, options);
  await refused("npls().crossValidate(): a misspelt option", cv({ fold: 3 }), /^INVALID_OPTION: .*"fold"/);
  await refused("npls().crossValidate(): a metric of classes", cv({ scoring: "accuracy" }), /^INVALID_OPTION: Scoring accuracy is for classes/);
  await refused("npls().crossValidate(): a function to score by, with what to do", cv({ scoring: () => 1 }), /^INVALID_OPTION: .*use the predictions and foldIds/);
  await refused("npls().crossValidate(): groups, with what to do", cv({ method: "groups" }), /^INVALID_SPLIT: .*pw\.makeSplits\(n, \{ method: "group", groups \}\)/);
  await refused("npls().crossValidate(): splits and folds", cv({ splits: await pw.makeSplits(n), folds: 3 }), /^INVALID_SPLIT patworks:modelSelection:AmbiguousSplits: /);
  await refused("npls().crossValidate(): too few weights", cv({ weights: [1, 2] }), new RegExp(`^INVALID_OPTION patworks:modelSelection:InvalidWeights: .*one number per row \\(${n}\\)`));
  const fitted = await pw.npls().fit(x, y);
  await refused("npls: score() of another number of responses", () => fitted.score(x, y.map((row) => row[0])), /^SHAPE_MISMATCH patworks:multiway:Responses: .*14 x 2 predictions, and the reference values are 14 x 1/);
  fitted.dispose();
  await refused("npls().crossValidate(): R² of folds of one sample", cv({ method: "loo", scoring: "r2", aggregation: "mean-fold" }), /^INVALID_SCORE patworks:modelSelection:InvalidScore: .*pooled/);
}

const small = new pw.Dataset({ name: "small", axis: Float64Array.from({ length: 24 }, (_, j) => j), axisName: "variable", axisUnit: "index", X: Float64Array.from({ length: 10 * 24 }, (_, i) => Math.sin(i * 1.7) + (i % 7)), y: Float64Array.from({ length: 10 }, (_, i) => i), ids: Array.from({ length: 10 }, (_, i) => `r${i}`), roles: Array(10).fill("calibration"), sourceRows: Array.from({ length: 10 }, (_, i) => i) });
const folded = (d) => ({ data: d.X, shape: [d.rows, 6, 4] });
await called("parafac()", (d) => pw.parafac({ numComponents: 2 }).fit(folded(d)), { data: small, keeps: true });
await called("tucker()", (d) => pw.tucker({ ranks: [2, 2, 2], algorithm: "hooi" }).fit(folded(d)), { data: small, keeps: true });
await called("npls()", (d) => pw.npls().fit(folded(d), d.y), { data: small, keeps: true });
await model("NPLS", pw.npls, { data: small, settings: [{ numComponents: 1, featureShape: [4, 6] }, { numComponents: 3, featureShape: [4, 6] }, { featureShape: [4, 3, 2] }] });
{
  const fitted = await pw.pipeline(pw.npls({ featureShape: [4, 6] })).fit(small);
  const { scores, columns } = await fitted.transform(small);
  const own = await pw.npls({ featureShape: [4, 6] }).fit({ data: small.X, shape: [small.rows, 24] }, small.y);
  check("a pipeline has the scores of the model by itself", columns === 2 && apart(scores, own.trainingScores.X) < 1e-12);
  await refused("a pipeline without featureShape, with what to do", () => pw.pipeline(pw.npls()).fit(small), /^SHAPE_MISMATCH patworks:multiway:TensorShape: .*needs featureShape for it.*\(24\)/);
}

{
  // MLPCA: a dataset in, its names out; what is refused; equal errors are PCA.
  const equal = { X: new Float64Array(240).fill(0.5), rows: 10, cols: 24 };
  const errors = { X: Float64Array.from({ length: 240 }, (_, i) => 0.1 + (i % 5) / 10), rows: 10, cols: 24 };
  const fitted = await pw.mlpca().fit(small, errors);
  check("mlpca: the names of a dataset", JSON.stringify(fitted.trainingScores.labels) === JSON.stringify(small.ids) && JSON.stringify(fitted.loadings.labels) === JSON.stringify(Array.from(small.axis)) && fitted.loadings.rows === 24 && fitted.loadings.cols === 2);
  const d = await fitted.diagnostics(small, errors);
  within("mlpca: diagnostics() of the training rows", Math.abs(d.weightedResiduals.reduce((a, b) => a + b, 0) / fitted.objective - 1), 1e-12);
  check("mlpca: a matrix as rows is the same", apart((await pw.mlpca().fit(Array.from({ length: 10 }, (_, i) => Array.from(small.X.slice(i * 24, i * 24 + 24))), errors)).loadings.X, fitted.loadings.X) === 0);
  // PCA is centred; so the matrix is, for MLPCA with equal errors to be the same.
  const pca = await pw.pca({ numComponents: 3 }).fit(small);
  const means = Array.from({ length: 24 }, (_, j) => Array.from({ length: 10 }, (_, i) => small.X[i * 24 + j]).reduce((a, b) => a + b, 0) / 10);
  const plain = await pw.mlpca({ numComponents: 3 }).fit({ X: small.X.map((v, i) => v - means[i % 24]), rows: 10, cols: 24 }, equal);
  const unsigned = (v) => Array.from(v, Math.abs);
  within("mlpca: with equal errors the scores of pca()", apart(unsigned(plain.trainingScores.X), unsigned(pca.scores)), 1e-12);
  const step = pw.mlpca();
  check("mlpca(): PATworks' defaults, frozen", JSON.stringify(step) === JSON.stringify({ numComponents: 2, maxIterations: 1000, tolerance: 1e-10 }) && step.describe().op === "MLPCA" && Object.isFrozen(step));
  await refused("mlpca: without standard deviations", () => pw.mlpca().fit(small), /^INVALID_OPTION patworks:multiway:Uncertainties: mlpca\(\)\.fit\(\) needs the standard deviation of every value/);
  await refused("mlpca: of another size, with both", () => pw.mlpca().fit(small, [[1, 2]]), /^INVALID_OPTION patworks:multiway:Uncertainties: .*10 x 24, and the standard deviations are 1 x 2/);
  await refused("mlpca: one of them zero, by place", () => pw.mlpca().fit(small, { ...errors, X: errors.X.map((v, i) => (i === 25 ? 0 : v)) }), /^INVALID_OPTION patworks:multiway:Uncertainties: .*row 2, column 2 is 0/);
  {
    // null, as JSON writes NaN, is no 0: not among the values, the standard deviations or the scores, in rows or in { X }.
    const [holes, s] = [{ X: Array.from(small.X, (v, i) => (i === 3 ? null : v)), rows: 10, cols: 24 }, { X: Array.from(errors.X, (v, i) => (i === 25 ? null : v)), rows: 10, cols: 24 }];
    const rows = ({ X, cols }) => Array.from({ length: X.length / cols }, (_, i) => X.slice(i * cols, (i + 1) * cols));
    for (const [form, of] of [["{ X, rows, cols }", (v) => v], ["rows", rows]]) {
      const [gap, spread] = [/^NON_FINITE patworks:multiway:MLPCAData: .*row 1, column 4 is not a finite number/, /^INVALID_OPTION patworks:multiway:Uncertainties: .*row 2, column 2 is NaN/];
      await refused(`mlpca: null for a value, ${form}`, () => pw.mlpca().fit(of(holes), errors), gap);
      await refused(`mlpca: ... in transform()`, () => fitted.transform(of(holes), errors), gap);
      await refused(`mlpca: ... in diagnostics()`, () => fitted.diagnostics(of(holes), errors), gap);
      await refused(`mlpca: null for a standard deviation, ${form}`, () => pw.mlpca().fit(small, of(s)), spread);
      await refused(`mlpca: null for a score, ${form}`, () => fitted.inverseTransform(of({ X: [1, null], rows: 1, cols: 2 })), /^SHAPE_MISMATCH patworks:multiway:Scores: /);
    }
    const three = await pw.parafac().fit(measured);
    await refused("parafac: null for a score", () => three.inverseTransform([[1, null]]), /^SHAPE_MISMATCH patworks:multiway:ScoreShape: /);
  }
  {
    // What the refusal advises, on tables of two components with 5 % of the values missing: the model is as good as with the right values there. With 0 it is not always.
    let state = 7;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const noise = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
    const worst = { mean: 0, zero: 0 };
    for (let k = 0; k < 40; k++) {
      const [a, b] = [Array.from({ length: 16 }, () => [1 + random(), random()]), Array.from({ length: 9 }, () => [random(), random()])];
      const X = a.map((r) => b.map((c) => r[0] * c[0] + r[1] * c[1] + 0.01 * noise()));
      const gap = X.map((r) => r.map(() => random() < 0.05));
      const means = b.map((_, j) => X.flatMap((r, i) => (gap[i][j] ? [] : [r[j]])).reduce((sum, v, _k, { length }) => sum + v / length, 0));
      const left = async (put) => {
        const { X: model } = await (await pw.mlpca().fit(X.map((r, i) => r.map((v, j) => (gap[i][j] ? put(v, j) : v))), gap.map((r) => r.map((g) => (g ? 10 : 0.01))))).reconstruct();
        return X.flat().reduce((sum, v, i) => sum + (gap.flat()[i] ? 0 : (v - model[i]) ** 2), 0);
      };
      const right = await left((v) => v);
      worst.mean = Math.max(worst.mean, (await left((_, j) => means[j])) / right - 1);
      worst.zero = Math.max(worst.zero, (await left(() => 0)) / right - 1);
    }
    within("mlpca: the mean of its variable for a missing value: 40 tables, the most that the sum of squares of the others grows by", worst.mean, 0.01);
    check("mlpca: ... with 0 it more than doubles in one of them", worst.zero > 1, worst.zero.toFixed(2));
  }
  {
    // One sample ten times as strong as the others: from the means alone the search ends in a poor model now and then. As the refusal goes on, one component at a time, it does not.
    let state = 7;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const noise = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
    const [rows, cols, components] = [16, 9, 3];
    const worst = { mean: 0, steps: 0 };
    let poor = 0;
    for (let k = 0; k < 40; k++) {
      const amounts = Array.from({ length: rows }, (_, i) => [1 + random(), random(), random()].map((v) => (i === 4 ? 10 : 1) * v));
      const profiles = Array.from({ length: cols }, () => [random(), random(), random()]);
      const X = Float64Array.from({ length: rows * cols }, (_, at) => dot(amounts[Math.floor(at / cols)], profiles[at % cols]) + 0.01 * noise());
      const gaps = Array.from(X.keys()).filter(() => random() < 0.05);
      const missing = new Set(gaps);
      const S = { X: X.map((_, at) => (missing.has(at) ? 300 : 0.01)), rows, cols };
      const means = Array.from({ length: cols }, (_, j) => {
        const own = Array.from({ length: rows }, (_, i) => i * cols + j).filter((at) => !missing.has(at));
        return own.reduce((sum, at) => sum + X[at], 0) / own.length;
      });
      const given = () => ({ X: X.map((v, at) => (missing.has(at) ? means[at % cols] : v)), rows, cols });
      const modelOf = async (numComponents, x) => (await (await pw.mlpca({ numComponents }).fit(x, S)).reconstruct()).X;
      const left = (values) => X.reduce((sum, v, at) => sum + (missing.has(at) ? 0 : (v - values[at]) ** 2), 0);
      const right = left(await modelOf(components, { X, rows, cols }));
      const alone = left(await modelOf(components, given())) / right - 1;
      const x = given();
      let values;
      for (let count = 1; count <= components; count++) {
        values = await modelOf(count, x);
        for (const at of gaps) x.X[at] = values[at];
      }
      worst.steps = Math.max(worst.steps, left(values) / right - 1);
      worst.mean = Math.max(worst.mean, alone);
      if (alone > 0.05) poor++;
    }
    within("mlpca: one strong sample, one component more at a time: 40 tables, the most that the sum of squares of the others grows by", worst.steps, 0.01);
    check("mlpca: ... from the means alone it more than doubles in one of them", worst.mean > 1 && poor > 0, `${poor} tables, ${worst.mean.toFixed(2)}`);
  }
  await refused("mlpca: a gap, with what to do", () => pw.mlpca().fit({ X: small.X.map((v, i) => (i === 3 ? NaN : v)), rows: 10, cols: 24 }, errors), /^NON_FINITE patworks:multiway:MLPCAData: .*row 1, column 4 .*put the mean of its variable in its place, with a standard deviation far above the others and above the values themselves: then it hardly counts\. The fit starts from the number there.*: fit one component first, put the values of its reconstruct\(\) in the gaps, and go on with one component more at a time\./);
  await refused("mlpca: ... in new rows, which are not searched for", () => fitted.transform({ X: small.X.map((v, i) => (i === 3 ? NaN : v)), rows: 10, cols: 24 }, errors), /^NON_FINITE patworks:multiway:MLPCAData: .*above the values themselves: then it hardly counts\. \(patworks/);
  await refused("mlpca: too many components, with the most", () => pw.mlpca({ numComponents: 10 }).fit(small, errors), /^COMPONENTS_UNAVAILABLE patworks:multiway:Ranks: .*allows at most 9/);
  await refused("mlpca: tolerance 1", () => pw.mlpca({ tolerance: 1 }), /^INVALID_OPTION: tolerance of mlpca\(\) must be a positive finite number below 1/);
  await refused("mlpca: another axis", () => fitted.transform(new pw.Dataset({ ...small, axis: small.axis.map((v) => v + 1) }), errors), /^AXIS_MISMATCH: .*variable 1 is 1, but 0/);
  await refused("mlpca: scores of another number of components", () => fitted.inverseTransform([[1, 2, 3]]), /^SHAPE_MISMATCH patworks:multiway:Scores: /);
  await refused("mlpca: standard deviations alone", () => fitted.reconstruct(undefined, errors), /^INVALID_OPTION patworks:multiway:Uncertainties: /);
  await refused("mlpca: as a pipeline step", () => pw.pipeline(pw.mlpca(), pw.pls({ components: 1 })), /^UNSUPPORTED_PIPELINE: .*MLPCA .*fitted and applied on its own/);
  fitted.dispose();
  await refused("mlpca: after dispose()", () => fitted.transform(small, errors), /^STALE_HANDLE: /);
}
await called("mlpca()", (d) => pw.mlpca().fit(d, { X: Float64Array.from({ length: 240 }, (_, i) => 0.1 + (i % 5) / 10), rows: 10, cols: 24 }), { data: small, keeps: true });

console.log("\nWhat the Library says of it\n");
{
  const library = readFileSync(new URL("docs/library/multiway.md", root), "utf8");
  const says = (name, what, pattern) => check(`${name}: ${what}`, pattern.test(library.split(`\n## ${name}\n`)[1].split("\n## ")[0]));
  says("PARAFAC", "the scale and the order of the components", /every profile has length one and a positive largest value, and the component with the largest amounts comes first/);
  says("PARAFAC", "a channel without a value cannot be filled", /A channel without a single value cannot be filled/);
  says("NPLS", "how gaps are filled", /Gaps must be filled first, and only they: with imputedValues of parafac\(\), not with its reconstruct\(\)/);
  for (const name of ["PARAFAC", "Tucker"]) says(name, "a cell that no sample has needs center: false", /missingX \|[^\n]*a cell that no sample has, as when scatter is cut out at the same place everywhere[^\n]*center: false/i);
  says("MLPCA", "what stands for a missing value, and how to go on", /A missing value, or one to be ignored, gets a very large standard deviation and at first the mean of its variable; fit one component, put its reconstruct\(\) there, and add one component at a time/);
  says("MLPCA", "a few large standard deviations are enough for a poor model", /differ more than about tenfold, be it only for a few values/);
}

finish();
