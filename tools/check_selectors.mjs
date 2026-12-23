#!/usr/bin/env node
// CARS, MC-UVE and SPA (patworks.featureSelection.CARSSelector,
// MCUVESelector, SPASelector) through the built WebAssembly module and the
// public API (web/patworks.js): on their own (carsSelect, mcuveSelect,
// spaSelect) and as pipeline steps refitted in every training fold
// (carsSelector, mcuveSelector, spaSelector).
//
//   node tools/check_selectors.mjs
//
// References: crates/patworks-core/tests/fixtures/selectors_reference.json
// (independent NumPy on MATLAB's mt19937ar stream,
// tools/make_selectors_reference.py) and selectors_patworks.json (the cases
// of PATworks' MATLAB tests, tools/extract_selectors_fixtures.py).
// Limits: every random draw (rows per round or draw, wavelength draws, the
// selected variables, the rounds' subsets, the chosen round) must be
// identical; numbers a PLS model computes 1e-10 relative to max(1, |value|)
// for RMSECV and 1e-9 relative to the largest magnitude of the vector for
// MC-UVE coefficient moments and scores (NIPALS in NumPy, IKPLS here:
// different algorithms; observed below 1e-12); SPA residual norms 1e-12
// relative (the same projections, tracked norms here, an explicit QR basis
// in NumPy; observed 1e-15); PATworks' own tolerances for its cases.
// gridSearch, permutationTest and nestedValidate with selector templates
// against crossValidate of each candidate or shuffle: 1e-14 relative (the
// same out-of-fold predictions, checked bit for bit for the best candidate,
// scored with sums in another order). With
// local-data/glucose it also times the defaults at the glucose study's shape.
// Exits non-zero when a check fails.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pw = await import(new URL("../web/patworks.js", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const reference = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/selectors_reference.json", "utf8"));
const upstream = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/selectors_patworks.json", "utf8"));
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");

let failures = 0;
const num = (v) => (v === null ? NaN : v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : v);
const relWorst = (actual, expected, scale = (e) => Math.max(1, Math.abs(e))) => {
  if (actual.length !== expected.length) return Infinity;
  let worst = 0;
  for (let i = 0; i < actual.length; i++) {
    const e = num(expected[i]);
    const a = actual[i];
    if (Object.is(a, e) || (Number.isNaN(a) && Number.isNaN(e))) continue;
    worst = Math.max(worst, Math.abs(a - e) / scale(e));
  }
  return worst;
};
const vectorWorst = (actual, expected) => {
  const top = Math.max(...expected.map((v) => (Number.isFinite(num(v)) ? Math.abs(num(v)) : 0)), Number.MIN_VALUE);
  return relWorst(actual, expected, () => top);
};
const check = (what, observed, limit) => {
  const ok = observed <= limit;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what.padEnd(66)} ${observed.toExponential(2)}  (limit ${limit.toExponential(0)})`);
};
const same = (what, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${JSON.stringify(actual)?.slice(0, 300)} vs ${JSON.stringify(expected)?.slice(0, 300)}`}`);
};
const truth = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${detail}`}`);
};
const expectError = async (code, id, run) => {
  try {
    await run();
    return `no error (expected ${code} ${id ?? ""})`;
  } catch (error) {
    if (error.code !== code) return `${error.code}: ${error.message}`;
    if (id && !error.message.includes(`(${id})`)) return `${error.code} without ${id}: ${error.message}`;
    return 0;
  }
};
const typed = (what, outcome) => truth(what, outcome === 0, outcome);
const datasetOf = (X, y, { groups = null, axis = null, name = "fixture" } = {}) => {
  const n = X.length;
  const p = X[0].length;
  return new pw.Dataset({
    name, axis: Float64Array.from(axis ?? Array.from({ length: p }, (_, j) => j)), axisName: "variable", axisUnit: "index",
    responseName: "y", responseUnit: "", X: Float64Array.from(X.flat()), y: Float64Array.from(y),
    ids: Array.from({ length: n }, (_, i) => `R${i + 1}`), roles: Array(n).fill("calibration"),
    sourceRows: Array.from({ length: n }, (_, i) => i), source: {},
    ...(groups ? { groups: groups.map((g) => `G${g}`), groupName: "group" } : {}),
  });
};
const columnsOf = (mask) => mask.flatMap((m, j) => (m ? [j] : []));
const groupsOfRows = (rows, groups) => [...new Set(rows.map((i) => groups[i]))];
const allRowsOf = (present, groups) => groups.flatMap((g, i) => (present.includes(g) ? [i] : []));

// ------------------------------------------------------------------ NumPy reference
console.log("NumPy reference (tools/make_selectors_reference.py, same mt19937ar stream)");
console.log(`    stream: rng default rand(1,5) ${reference.stream.rngDefaultRand5.map((v) => v.toFixed(4)).join(" ")}, rng(1) rand ${reference.stream.rng1Rand}`);
const compareCars = (label, r, c) => {
  same(`${label}: rows drawn per round`, r.sampleRows, c.sampleRows);
  same(`${label}: subsets of every round`, r.path.map((p) => p.columns), c.path.map((p) => p.selected));
  same(`${label}: EDF targets, eligible counts, LVs`, r.path.map((p) => [p.edfTarget, p.numEligible, p.componentsUsed]), c.path.map((p) => [p.edfTarget, p.numEligible, p.componentsUsed]));
  same(`${label}: best iteration ${c.bestIteration} and selection`, [r.bestIteration, r.selected.columns], [c.bestIteration, c.selected]);
  check(`${label}: RMSECV per round`, relWorst(Array.from(r.rmsecv), c.path.map((p) => p.rmsecv)), 1e-10);
};
const compareMcuve = (label, r, c) => {
  same(`${label}: rows of every draw`, r.sampleRows, c.sampleRows);
  check(`${label}: coefficient mean`, vectorWorst(Array.from(r.coefficientMean), c.coefficientMean), 1e-9);
  check(`${label}: coefficient SD`, vectorWorst(Array.from(r.coefficientSD), c.coefficientSD), 1e-9);
  check(`${label}: scores`, vectorWorst(Array.from(r.scores), c.featureScores), 1e-9);
  same(`${label}: selection`, r.selected.columns, c.selected);
};
for (const c of reference.beer.cars) {
  const r = await pw.carsSelect(cal, { ...c.options, returnSamples: true });
  compareCars(`beer CARS ${JSON.stringify(c.options)}`, r, c);
}
for (const c of reference.beer.mcuve) {
  const r = await pw.mcuveSelect(cal, { ...c.options, returnSamples: true });
  compareMcuve(`beer MC-UVE ${JSON.stringify(c.options)}`, r, c);
}
for (const c of reference.beer.spa) {
  const r = await pw.spaSelect(cal, c.options);
  same(`beer SPA ${JSON.stringify(c.options)}: projection order`, r.projectionOrder, c.projectionOrder);
  check(`beer SPA ${JSON.stringify(c.options)}: residual norms`, relWorst(Array.from(r.residualNorms), c.residualNorms, (e) => Math.abs(e)), 1e-12);
}
{
  const g = reference.grouped;
  const data = datasetOf(g.X, g.y, { groups: g.groups.map((s) => s.slice(1)) });
  compareCars("grouped CARS (40 groups of 2)", await pw.carsSelect(data, { ...g.cars.options, returnSamples: true }), g.cars);
  compareMcuve("grouped MC-UVE", await pw.mcuveSelect(data, { ...g.mcuve.options, returnSamples: true }), g.mcuve);
  const z = reference.zero;
  compareMcuve("MC-UVE with a zero column", await pw.mcuveSelect(datasetOf(z.X, z.y), { ...z.mcuve.options, returnSamples: true }), z.mcuve);
  // Rules the larger problems never reach.
  const small = reference.small;
  const rc = small.rankCap;
  const r = await pw.carsSelect(datasetOf(rc.X, rc.y), { ...rc.cars.options, returnSamples: true });
  compareCars("CARS rank cap min(A, rows - 1, columns): 4 LV asked, draws of 3 rows", r, rc.cars);
  same("CARS rank cap: at most rows - 1 = 2 LVs per round", Math.max(...r.path.map((p) => p.componentsUsed)), 2);
  const dc = small.drawCap;
  const m = await pw.mcuveSelect(datasetOf(dc.X, dc.y), { ...dc.mcuve.options, returnSamples: true });
  compareMcuve("MC-UVE draw cap min(units - 1, round(units f)): f = 0.95 of 10 rows", m, dc.mcuve);
  same("MC-UVE draw cap: 9 of 10 rows per draw", [...new Set(m.sampleRows.map((rows) => rows.length))], [9]);
  const cc = small.constantCoefficient;
  const k = await pw.mcuveSelect(datasetOf(cc.X, cc.y), { ...cc.mcuve.options, returnSamples: true });
  compareMcuve("MC-UVE coefficient exactly 2 in every draw ([x, 0], y = 2x)", k, cc.mcuve);
  same("MC-UVE nonzero coefficient that never varies: score Infinity; zero column 0", Array.from(k.scores), [Infinity, 0]);
}
console.log("");

// ------------------------------------------------------------------ PATworks' cases
console.log(`PATworks' tests (tools/extract_selectors_fixtures.py, PATworks ${upstream.patworksCommit.slice(0, 7)})`);
const P = upstream.problems;
const carsData = (groups) => datasetOf(P.cars.X, P.cars.y, { groups });
const mcuveData = (groups) => datasetOf(P.mcuve.X, P.mcuve.y, { groups });
const cases = Object.fromEntries([...upstream.cars, ...upstream.mcuve, ...upstream.spa].map((c) => [c.name, c]));
{
  const c = cases["first round equals independent weighted draws"];
  const r = await pw.carsSelect(carsData(), c.options);
  same("CARS first round: SampleRows{1} = sort(randperm(stream, n, round(.8 n)))", r.sampleRows[0], c.expect.sampleRows);
  same("CARS first round: support = unique(columns drawn by the slope CDF)", r.selected.columns, c.expect.support);
  truth("CARS first round: NumSelected < p", r.path[0].numSelected < 12);
}
{
  const c = cases["path is nested and keeps the signal"];
  const full = await pw.carsSelect(carsData(), c.full);
  const short = await pw.carsSelect(carsData(), c.short);
  same("CARS short.Path = full.Path(1:5)", short.path, full.path.slice(0, c.expect.prefix));
  same("CARS EDFTarget([1, end]) = [p; 2]", [full.path[0].edfTarget, full.path.at(-1).edfTarget], c.expect.edfTargetEnds);
  truth("CARS SampleRows empty without returnSamples", full.sampleRows === undefined);
  truth("CARS path nested", full.path.every((p, k) => k === 0 || p.columns.every((j) => full.path[k - 1].columns.includes(j))));
  truth("CARS NumSelected(end) <= 2", full.path.at(-1).numSelected <= c.expect.lastAtMost);
  truth("CARS keeps the signal column 4 (0-based 3)", full.supportMask[c.expect.kept]);
  const fitted = await pw.pipeline(pw.carsSelector(c.full), pw.pls({ components: 1 })).fit(datasetOf(P.cars.X, P.cars.y, { axis: Array.from({ length: 12 }, (_, j) => 1001 + j) }));
  same("CARS as a step: transformMetadata XAxis = 1000 + support", Array.from(fitted.selectors[0].axis), full.selected.columns.map((j) => 1001 + j));
}
{
  const c = cases["whole groups in every round"];
  const r = await pw.carsSelect(carsData(c.groups), c.options);
  const groups = c.groups.map((g) => `G${g}`);
  truth(`CARS groups: ${c.expect.groupsPerRound} of 40 groups in every round, all their rows`,
    r.sampleRows.every((rows) => {
      const present = groupsOfRows(rows, groups);
      return present.length === c.expect.groupsPerRound && JSON.stringify(rows) === JSON.stringify(allRowsOf(present, groups));
    }));
  typed("CARS groupField without groups: NO_GROUPS (CARSGroups)", await expectError("NO_GROUPS", c.expect.withoutGroups, () => pw.carsSelect(carsData(), c.options)));
  typed("CARS groupField naming other groups: INVALID_OPTION (CARSGroups)", await expectError("INVALID_OPTION", c.expect.withoutGroups, () => pw.carsSelect(carsData(c.groups), { ...c.options, groupField: "lot" })));
}
{
  const c = cases["invalid draws and options"];
  const X = P.cars.X;
  const data = {
    problem: () => carsData(),
    firstColumn: () => datasetOf(X.map((r) => [r[0]]), P.cars.y),
    constantY: () => datasetOf(X, P.cars.y.map(() => 1)),
    constantX: () => datasetOf(X.map((r) => r.map(() => 1)), P.cars.y),
  };
  for (const e of c.errors) {
    const code = /Schedule/.test(e.id) ? "INVALID_OPTION" : "SELECTION_FAILED";
    typed(`CARS ${e.what}: ${code} (${e.id.split(":").pop()})`, await expectError(code, e.id, () => pw.carsSelect(data[e.data](), e.options)));
  }
}
{
  // Refitted in every training fold: the out-of-fold predictions of
  // crossValidate are those of the pipeline fitted on each fold's training
  // rows (selector included) by hand.
  const c = cases["refitted inside every training fold"];
  const data = carsData(c.groups);
  const template = pw.pipeline(pw.carsSelector(c.options), pw.pls({ components: c.plsComponents }));
  const cv = await pw.crossValidate(template, data, { method: "venetian", folds: 4, blockSize: 2 });
  same("CARS in crossValidate: the test's fold ids", cv.foldIds, c.foldIds);
  const manual = new Float64Array(data.rows);
  for (let k = 0; k < 4; k++) {
    const train = c.foldIds.flatMap((f, i) => (f !== k ? [i] : []));
    const test = c.foldIds.flatMap((f, i) => (f === k ? [i] : []));
    const fitted = await template.fit(data.take(train));
    const alone = await pw.carsSelect(data.take(train), c.options);
    same(`CARS fold ${k + 1}: the step's path = the selector fitted on the training rows`, fitted.selectors[0].path, alone.path);
    const pred = await fitted.predict(data.take(test));
    test.forEach((i, t) => (manual[i] = pred.values[t]));
  }
  check("CARS in crossValidate: predictions = per-fold refits by hand", relWorst(Array.from(cv.predictions.values), Array.from(manual)), 1e-12);
}
{
  const c = cases["internal CV picks the lowest RMSECV"];
  const data = datasetOf(c.X, c.y);
  const r = await pw.carsSelect(data, c.options);
  same("CARS height(Path) = 10", r.path.length, c.expect.rounds);
  const lowest = Math.min(...r.rmsecv);
  same("CARS BestIteration = argmin RMSECV", r.bestIteration, r.rmsecv.indexOf(lowest) + 1);
  // Independent RMSECV of the chosen subset: venetian 5-fold, 1..2 LVs, by
  // pipelines of selectFeatures and pls in crossValidate.
  const keep = r.selected.columns;
  const errors = [];
  for (let lv = 1; lv <= Math.min(2, keep.length); lv++) {
    const cv = await pw.crossValidate(pw.pipeline(pw.selectFeatures({ features: keep }), pw.pls({ components: lv })), data, { method: "venetian", folds: 5 });
    errors.push(cv.rmse === 0 ? Infinity : cv.rmse);
  }
  check("CARS lowest RMSECV = independent RMSECV of the chosen subset", Math.abs(lowest - Math.min(...errors)) / Math.min(...errors), c.expect.relTol);
  truth("CARS keeps fewer than 12 columns", keep.length < 12);
  let kept = 0;
  for (const seed of c.expect.seeds) {
    const run = await pw.carsSelect(data, { ...c.options, seed });
    kept += c.expect.signal.every((j) => run.supportMask[j]);
  }
  truth(`CARS keeps both signal columns for at least ${c.expect.atLeast} of 10 seeds (${kept})`, kept >= c.expect.atLeast);
  const staged = await pw.carsSelect(data, c.staged);
  truth("CARS StopIteration=3: BestIteration 3, RMSECV all NaN", staged.bestIteration === c.expect.stagedBest && staged.path.every((p) => Number.isNaN(p.rmsecv)));
}
{
  const c = cases["moments equal per-draw PLS fits"];
  const data = mcuveData();
  const a = await pw.mcuveSelect(data, c.options);
  const B = [];
  for (const rows of a.sampleRows) {
    const fitted = await pw.pipeline(pw.pls({ components: 1 })).fit(data.take(rows));
    B.push(Array.from(fitted.coef));
  }
  const p = 6;
  const R = B.length;
  const mean = Array.from({ length: p }, (_, j) => B.reduce((s, b) => s + b[j], 0) / R);
  const sd = mean.map((m, j) => Math.sqrt(B.reduce((s, b) => s + (b[j] - m) ** 2, 0) / (R - 1)));
  check("MC-UVE CoefficientMean = mean(B) (AbsTol)", Math.max(...mean.map((m, j) => Math.abs(m - a.coefficientMean[j]))), c.expect.absTol);
  check("MC-UVE CoefficientSD = std(B) (AbsTol)", Math.max(...sd.map((s, j) => Math.abs(s - a.coefficientSD[j]))), c.expect.absTol);
  check("MC-UVE FeatureScores(1:5) = |mean| / std (RelTol)", relWorst(Array.from(a.scores).slice(0, 5), mean.slice(0, 5).map((m, j) => Math.abs(m) / sd[j]), (e) => Math.abs(e)), c.expect.relTol);
  same("MC-UVE FeatureScores(6) = 0 (zero column)", a.scores[c.expect.zeroColumn], 0);
  same("MC-UVE support = 3 (0-based 2)", a.selected.columns, c.expect.support);
}
{
  const c = cases["seeded whole groups"];
  const data = mcuveData(c.groups);
  const first = await pw.mcuveSelect(data, c.options);
  const second = await pw.mcuveSelect(data, c.options);
  same("MC-UVE same seed: same draws and scores", [first.sampleRows, Array.from(first.scores)], [second.sampleRows, Array.from(second.scores)]);
  const groups = c.groups.map((g) => `G${g}`);
  truth(`MC-UVE groups: every draw ${c.expect.groupsPerDraw} whole groups`, first.sampleRows.every((rows) => {
    const present = groupsOfRows(rows, groups);
    return present.length === c.expect.groupsPerDraw && JSON.stringify(rows) === JSON.stringify(allRowsOf(present, groups));
  }));
  typed("MC-UVE groupField without groups: NO_GROUPS (MonteCarloGroups)", await expectError("NO_GROUPS", c.expect.withoutGroups, () => pw.mcuveSelect(mcuveData(), c.options)));
}
{
  const c = cases["equal scores keep the earlier column; constants excluded"];
  const X = P.mcuve.X.map((r) => [0, r[2], r[2]]);
  const data = datasetOf(X, P.mcuve.y);
  const f = await pw.mcuveSelect(data, c.options);
  check("MC-UVE duplicate columns score equally", Math.abs(f.scores[1] - f.scores[2]) / f.scores[1], c.expect.relTol);
  same("MC-UVE tie keeps the earlier column", f.selected.columns, c.expect.support);
  typed("MC-UVE TopK above the eligible columns: INVALID_OPTION (InvalidTopK)", await expectError("INVALID_OPTION", c.expect.badId, () => pw.mcuveSelect(data, c.bad)));
  typed("MC-UVE TopK and Threshold: INVALID_OPTION (MonteCarloCutoff)", await expectError("INVALID_OPTION", c.expect.cutoffId, () => pw.mcuveSelect(data, { topK: 1, threshold: 1 })));
}
{
  const c = cases["strict cut-off and infeasible draws"];
  const data = mcuveData();
  const f = await pw.mcuveSelect(data, c.options);
  typed("MC-UVE Threshold = the top score keeps nothing: MonteCarloEmpty", await expectError("SELECTION_FAILED", c.expect.emptyId, () => pw.mcuveSelect(data, { ...c.options, topK: undefined, threshold: f.scores[2] })));
  typed("MC-UVE 4 LVs on one-row draws: MonteCarloRank", await expectError("SELECTION_FAILED", c.expect.rankId, () => pw.mcuveSelect(data.take([...Array(10).keys()]), c.small)));
  typed("MC-UVE constant response: MonteCarloResponse", await expectError("SELECTION_FAILED", c.expect.responseId, () => pw.mcuveSelect(datasetOf(P.mcuve.X, P.mcuve.y.map(() => 2)), c.options)));
}
{
  const c = cases["refitted inside the training rows only"];
  const data = mcuveData(c.groups);
  const changed = datasetOf(P.mcuve.X.map((r, i) => (i >= 60 ? r.map((v) => 1e3 - v) : r)), P.mcuve.y.map((v, i) => (i >= 60 ? -5 * v : v)), { groups: c.groups });
  const template = pw.pipeline(pw.mcuveSelector(c.options), pw.pls({ components: 1 }));
  const a = await template.fit(data.take(c.train));
  const b = await template.fit(changed.take(c.train));
  same("MC-UVE step: test-row values cannot change the training selection", [a.selectors[0].columns, Array.from(a.selectors[0].coefficientMean)], [b.selectors[0].columns, Array.from(b.selectors[0].coefficientMean)]);
  const cv = await pw.crossValidate(template, data, { method: "venetian", folds: 4 });
  const manual = new Float64Array(80);
  for (let k = 0; k < 4; k++) {
    const train = cv.foldIds.flatMap((f, i) => (f !== k ? [i] : []));
    const test = cv.foldIds.flatMap((f, i) => (f === k ? [i] : []));
    const pred = await (await template.fit(data.take(train))).predict(data.take(test));
    test.forEach((i, t) => (manual[i] = pred.values[t]));
  }
  check("MC-UVE in crossValidate: predictions = per-fold refits by hand", relWorst(Array.from(cv.predictions.values), Array.from(manual)), 1e-12);
}
{
  const c = cases["rank-deficient draws raise"];
  typed("MC-UVE draws of 6 distinct rows cannot carry 6 LVs: MonteCarloRank", await expectError("SELECTION_FAILED", c.expect.id, () => pw.mcuveSelect(datasetOf(c.X, c.y), c.options)));
}
{
  const c = cases["projection chain removes collinearity"];
  const data = datasetOf(c.X, c.y, { axis: c.axis });
  const fitted = await pw.pipeline(pw.spaSelector(c.options), pw.pls({ components: 1 })).fit(data);
  same("SPA ProjectionOrder [3 2] (0-based [2 1])", fitted.selectors[0].projectionOrder, c.expect.projectionOrder);
  same("SPA keeps X(:, [2 3]) with axis [110 125]", Array.from(fitted.selectors[0].axis), c.expect.axis);
  typed("SPA on [x x]: ProjectionRank", await expectError("SELECTION_FAILED", c.rankId, () => pw.spaSelect(datasetOf(c.rankX, [1, 2, 3, 4]), { numVariables: 2 })));
  const c2 = cases["the start index leads the chain; same result twice"];
  const s1 = await pw.spaSelect(cal, c2.options);
  const s2 = await pw.spaSelect(cal, c2.options);
  same("SPA StartIndex leads the chain; same order twice", [s1.projectionOrder[0], s1.projectionOrder], [c2.expect.first, s2.projectionOrder]);
}
console.log("");

// ------------------------------------------------------------------ workflows with selector steps
console.log("gridSearch, nestedValidate and permutationTest with selector steps (refitted in every fold)");
{
  const folds = { method: "venetian", folds: 5 };
  // The RMSE of crossValidate's out-of-fold predictions. The workflows score
  // the same predictions (checked bit for bit for the best candidate) with
  // their sums in fold order, so scores agree to rounding: limit 1e-14.
  const cvRmse = async (template, data, options = folds) => (await pw.evaluate(data, (await pw.crossValidate(template, data, options)).predictions)).rmse;
  const check1 = async (label, factory, grid, data) => {
    const g = await pw.gridSearch(factory, grid, data, folds);
    const byHand = [];
    for (const settings of pw.parameterGrid(grid)) byHand.push(await cvRmse(factory(settings), data));
    check(`${label}: scores = crossValidate of each candidate`, relWorst(g.results.map((r) => r.score), byHand, (e) => Math.abs(e)), 1e-14);
    const best = byHand.indexOf(Math.min(...byHand));
    const bestCV = await pw.crossValidate(factory(pw.parameterGrid(grid)[g.bestIndex]), data, folds);
    check(`${label}: the best candidate's out-of-fold predictions = crossValidate's`, Math.max(...bestCV.predictions.values.map((v, i) => Math.abs(v - g.bestCV.predictions.values[i]))), 0);
    same(`${label}: best candidate and refit`, [g.bestIndex, g.bestEstimator.selectors[0].columns], [best, (await factory(pw.parameterGrid(grid)[best]).fit(data)).selectors[0].columns]);
    return g;
  };
  await check1("gridSearch over carsSelector stopIteration",
    (p) => pw.pipeline(pw.snv(), pw.carsSelector({ numIterations: 30, stopIteration: p.k }), pw.pls({ components: 2 })), { k: [5, 10, 20, 30] }, cal);
  await check1("gridSearch over spaSelector numVariables and startIndex",
    (p) => pw.pipeline(pw.snv(), pw.spaSelector({ numVariables: p.n, startIndex: p.s }), pw.mlr()), { n: [3, 5, 8], s: [0, 100] }, cal);
  const g = reference.grouped;
  const grouped = datasetOf(g.X, g.y, { groups: g.groups.map((v) => v.slice(1)) });
  await check1("gridSearch over mcuveSelector topK with groupField",
    (p) => pw.pipeline(pw.mcuveSelector({ topK: p.k, numResamples: 20, groupField: "group" }), pw.pls({ components: 2 })), { k: [2, 4, 6] }, grouped);
  const mixed = await pw.gridSearch((p) => pw.pipeline(pw.snv(), ...(p.sel ? [pw.foldPLSSelector({ topK: 100 })] : []), pw.pls({ components: 3 })), { sel: [false, true] }, cal, folds);
  const plain = await cvRmse(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), cal);
  const fold = await cvRmse(pw.pipeline(pw.snv(), pw.foldPLSSelector({ topK: 100 }), pw.pls({ components: 3 })), cal);
  check("gridSearch mixing plain and foldPLSSelector candidates", relWorst(mixed.results.map((r) => r.score), [plain, fold], (e) => Math.abs(e)), 1e-14);
  const failing = await pw.gridSearch((p) => pw.pipeline(pw.carsSelector({ numIterations: 10 }), pw.pls({ components: p.c })), { c: [1, 40] }, cal, folds);
  same("gridSearch: a selector candidate that fails is recorded (40 LV after CARS)", failing.results.map((r) => r.status), ["passed", "failed"]);

  // permutationTest: the observed and every null statistic are the
  // crossValidate RMSE of the template on the (shuffled) responses.
  const template = pw.pipeline(pw.snv(), pw.carsSelector({ numIterations: 15 }), pw.pls({ components: 2 }));
  const perm = await pw.permutationTest(template, cal, { numPermutations: 4, seed: 7, returnPermutations: true, cv: folds });
  const observed = await cvRmse(template, cal);
  const nulls = [];
  for (const rows of perm.permutations) nulls.push(await cvRmse(template, new pw.Dataset({ ...cal, y: Float64Array.from(rows, (r) => cal.y[r]) })));
  check("permutationTest with carsSelector: observed = crossValidate", Math.abs(perm.observedStatistic - observed) / observed, 1e-14);
  check("permutationTest with carsSelector: null statistics = crossValidate of each shuffle", relWorst(Array.from(perm.nullStatistics), nulls, (e) => Math.abs(e)), 1e-14);
  same("permutationTest with carsSelector: p-value by hand", perm.pValue, (1 + nulls.filter((v) => v <= observed).length) / 5);
  const gperm = await pw.permutationTest(pw.pipeline(pw.mcuveSelector({ topK: 4, numResamples: 10, groupField: "group" }), pw.pls({ components: 2 })), grouped, { numPermutations: 3, groups: true, returnPermutations: true, cv: { method: "groups" } });
  const gnull = [];
  for (const rows of gperm.permutations) gnull.push(await cvRmse(pw.pipeline(pw.mcuveSelector({ topK: 4, numResamples: 10, groupField: "group" }), pw.pls({ components: 2 })), new pw.Dataset({ ...grouped, y: Float64Array.from(rows, (r) => grouped.y[r]) }), { method: "groups" }));
  check("permutationTest, whole groups, mcuveSelector with groupField: null statistics", relWorst(Array.from(gperm.nullStatistics), gnull, (e) => Math.abs(e)), 1e-14);

  // nestedValidate around a grid over spaSelector: each outer fold's search
  // is gridSearch on its training rows with the inner folds.
  const factory = (p) => pw.pipeline(pw.snv(), pw.spaSelector({ numVariables: p.n }), pw.mlr());
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(factory, { n: [3, 5, 8] }, train, inner), cal, { folds: 4 });
  const outer = nested.outerFolds[1];
  const again = await pw.gridSearch(factory, { n: [3, 5, 8] }, cal.select(outer.trainIds), outer.inner);
  same("nestedValidate over spaSelector numVariables: outer fold 2's search by hand", [outer.bestParameters, outer.bestScore], [again.bestParameters, again.bestScore]);
}
console.log("");

// ------------------------------------------------------------------ API
console.log("API");
{
  typed("carsSelector: unknown option", await expectError("INVALID_OPTION", null, () => pw.carsSelector({ iterations: 5 })));
  typed("carsSelector: numIterations 1 is refused at fit", await expectError("INVALID_OPTION", null, () => pw.carsSelect(cal, { numIterations: 1 })));
  typed("mcuveSelector: sampleFraction 1 is refused", await expectError("INVALID_OPTION", null, () => pw.mcuveSelect(cal, { sampleFraction: 1 })));
  typed("spaSelector: startIndex beyond the variables", await expectError("INVALID_OPTION", "patworks:featureSelection:ProjectionStart", () => pw.spaSelect(cal, { startIndex: 926 })));
  typed("spaSelector: more variables than the centred rank", await expectError("SELECTION_FAILED", "patworks:featureSelection:ProjectionRank", () => pw.spaSelect(cal, { numVariables: 40 })));
  typed("carsSelect: seed above 2^32 - 1", await expectError("INVALID_OPTION", "MATLAB:validators:mustBeLessThanOrEqual", () => pw.carsSelect(cal, { seed: 2 ** 32 })));
  for (const [what, run, id] of [
    ["carsSelect seed -1", () => pw.carsSelect(cal, { seed: -1 }), "mustBeNonnegative"],
    ["carsSelect seed 1.5", () => pw.carsSelect(cal, { seed: 1.5 }), "mustBeInteger"],
    ["carsSelect sampleFraction 0", () => pw.carsSelect(cal, { sampleFraction: 0 }), "mustBeGreaterThan"],
    ["carsSelect sampleFraction 1.5", () => pw.carsSelect(cal, { sampleFraction: 1.5 }), "mustBeLessThanOrEqual"],
    ["carsSelect numIterations 1.5", () => pw.carsSelect(cal, { numIterations: 1.5 }), "mustBeInteger"],
    ["mcuveSelect sampleFraction -0.1", () => pw.mcuveSelect(cal, { sampleFraction: -0.1 }), "mustBeGreaterThan"],
    ["mcuveSelect sampleFraction 1", () => pw.mcuveSelect(cal, { sampleFraction: 1 }), "mustBeLessThan"],
    ["mcuveSelect topK 0", () => pw.mcuveSelect(cal, { topK: 0 }), "mustBePositive"],
    ["spaSelect numVariables 0", () => pw.spaSelect(cal, { numVariables: 0 }), "mustBePositive"],
    ["spaSelect startIndex -1 (PATworks' StartIndex 0)", () => pw.spaSelect(cal, { startIndex: -1 }), "mustBePositive"],
  ]) {
    typed(`${what}: INVALID_OPTION (MATLAB:validators:${id})`, await expectError("INVALID_OPTION", `MATLAB:validators:${id}`, run));
  }
  {
    const g = reference.grouped;
    const named = new pw.Dataset({ ...datasetOf(g.X, g.y, { groups: g.groups.map((v) => v.slice(1)) }), groupName: "specimen" });
    const step = pw.carsSelector({ numIterations: 5, groupField: "batch" });
    const tpl = pw.pipeline(step, pw.pls({ components: 1 }));
    const codes = [];
    for (const run of [() => tpl.fit(named), () => pw.crossValidate(tpl, named, { folds: 4 }), () => pw.carsSelect(named, { numIterations: 5, groupField: "batch" })]) {
      try {
        await run();
        codes.push("no error");
      } catch (error) {
        codes.push(`${error.code} ${error.details?.id ?? ""}`);
      }
    }
    same("groupField naming other groups: one code from fit, crossValidate and carsSelect", codes, Array(3).fill("INVALID_OPTION patworks:featureSelection:CARSGroups"));
    const none = [];
    for (const run of [() => tpl.fit(cal), () => pw.crossValidate(tpl, cal, { folds: 4 }), () => pw.carsSelect(cal, { numIterations: 5, groupField: "batch" })]) {
      try {
        await run();
        none.push("no error");
      } catch (error) {
        none.push(`${error.code} ${error.details?.id ?? ""}`);
      }
    }
    same("groupField on a dataset without groups: one code from fit, crossValidate and carsSelect", none, Array(3).fill("NO_GROUPS patworks:featureSelection:CARSGroups"));
  }
  typed("preprocess with spaSelector: an accurate refusal (use spaSelect)", await expectError("INVALID_OPTION", null, async () => {
    try {
      pw.preprocess(cal, [pw.spaSelector()]);
    } catch (error) {
      if (!/SPASelector needs no reference values.*spaSelect/.test(error.message)) throw new pw.PatworksError("WRONG_MESSAGE", error.message);
      throw error;
    }
  }));
  typed("preprocess with snv and carsSelector: the reference-values refusal", await expectError("INVALID_OPTION", null, async () => {
    try {
      pw.preprocess(cal, [pw.snv(), pw.carsSelector()]);
    } catch (error) {
      if (!/^preprocess takes steps that do not need reference values; FoldPLSSelector, IntervalPLSSelector, CARSSelector, MCUVESelector, CovSelSelector and RecursivePLSSelector do/.test(error.message)) throw new pw.PatworksError("WRONG_MESSAGE", error.message);
      throw error;
    }
  }));
  // Where only plain preprocessing runs, selector steps are refused by name
  // (UNSUPPORTED_PIPELINE), not left to the engine's unknown step.
  const selectorSteps = () => [pw.foldPLSSelector({ topK: 60 }), pw.intervalPLSSelector({ width: 100, components: [2], maxIntervals: 2 }), pw.carsSelector({ numIterations: 10 }), pw.mcuveSelector({ topK: 40, numResamples: 10 }), pw.spaSelector({ numVariables: 8 })];
  const refusedAs = async (what, where, step, run) => {
    try {
      await run();
      truth(`${what}: UNSUPPORTED_PIPELINE naming ${step.op} and ${where}`, false, "no error");
    } catch (error) {
      truth(`${what}: UNSUPPORTED_PIPELINE naming ${step.op} and ${where}`, error.code === "UNSUPPORTED_PIPELINE" && error.message.startsWith(`${step.op} is not available in ${where}`), `${error.code}: ${error.message}`);
    }
  };
  const classes = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => (cal.y[i] > 12 ? "hi" : "lo")) });
  for (const step of selectorSteps()) {
    if (step.op === "SPASelector") {
      // It learns no response: a step before plsda(), refitted in every fold (tools/check_combinations.mjs has its numbers).
      const cv = await pw.crossValidate(pw.pipeline(step, pw.plsda({ components: 2 })), classes, { folds: 5 });
      const path = await pw.plsdaPathSearch([[pw.snv()], [step]], [1, 2], classes, { folds: 5 });
      truth("SPASelector before plsda(): crossValidate and plsdaPathSearch give one score per count", path.results.slice(2).every((r, a) => r.status === "passed" && r.selectionScore === cv.scores[a]));
    } else {
      // PATworks gives the steps before plsda() the class labels, which these refuse: refused when built.
      await refusedAs(`${step.op} in a plsda() pipeline`, "plsda()", step, async () => pw.pipeline(step, pw.plsda({ components: 2 })));
      await refusedAs(`${step.op} in a plsdaPathSearch candidate`, "plsdaPathSearch", step, () => pw.plsdaPathSearch([[pw.snv()], [step]], [1, 2], classes, { folds: 5 }));
    }
    if (step.op === "SPASelector") {
      const monitor = await pw.batchMonitor({ preprocessing: [pw.snv(), step] }).fit(cal);
      truth("SPASelector in batchMonitor's preprocessing: it learns no response, and the monitor keeps its variables", monitor.axis.length === step.numVariables && monitor.limitQ.every(Number.isFinite), `${monitor.axis.length} variables`);
      monitor.dispose();
    } else await refusedAs(`${step.op} in batchMonitor's preprocessing`, "batchMonitor()", step, async () => pw.batchMonitor({ preprocessing: [pw.snv(), step] }));
    const f = await pw.pipeline(pw.snv(), step, pw.pls({ components: 2 })).fit(cal);
    if (["VIPSelector", "SRSelector", "FoldPLSSelector"].includes(step.op)) {
      // PATworks (influenceRefit) takes no step there that keeps a fitted model.
      await refusedAs(`${step.op}: regressionInfluence, method "refit"`, 'the deletion refit (method: "refit")', step, () => f.regressionInfluence(cal, { method: "refit" }));
      await refusedAs(`${step.op}: cooksDistance, method "refit"`, 'the deletion refit (method: "refit")', step, () => f.cooksDistance(cal, { method: "refit" }));
    } else {
      // tools/check_contract.mjs has the numbers of the refit by hand.
      const refit = await f.regressionInfluence(cal, { method: "refit", refitRows: cal.ids.slice(0, 3) });
      truth(`${step.op}: the deletion refit selects again without the row`, refit.refitFailures.length === 0 && refit.paths[0].rows.slice(0, 3).every((r) => r.refitStatus === "ok" && r.cooksDistance > 0));
    }
    const conditional = await f.regressionInfluence(cal);
    truth(`${step.op}: regressionInfluence (conditional) still runs`, conditional.paths[0].rows.length === cal.rows);
    f.dispose();
  }
  // The classifiers that refit the whole pipeline per fold keep selector steps.
  {
    const cv = await pw.crossValidate(pw.pipeline(pw.spaSelector({ numVariables: 8 }), pw.simca({ components: 2 })), classes, { folds: 5 });
    truth("spaSelector in a simca() pipeline still cross-validates", cv.predictions.labels.length === cal.rows);
  }
  {
    // MC-UVE's path ranks by the selection's rule: equal scores keep column order.
    const X = upstream.problems.mcuve.X.map((r) => [0, r[2], r[2], r[0]]);
    const f = await pw.mcuveSelect(datasetOf(X, upstream.problems.mcuve.y), { topK: 1, numComponents: 1, numResamples: 9 });
    same("MC-UVE path: the duplicate columns rank 1 and 2 in column order, as selected", [f.path[0].column, f.path[1].column, f.selected.columns], [1, 2, [1]]);
  }
  const resolved = pw.resolveSteps([pw.carsSelector(), pw.mcuveSelector({ topK: 5 }), pw.spaSelector()]);
  same("resolveSteps fills PATworks' defaults", resolved.map(({ op, ...o }) => [op, o.NumIterations ?? o.NumResamples ?? o.NumVariables, o.Seed ?? null]), [["CARSSelector", 50, 2300], ["MCUVESelector", 100, 2300], ["SPASelector", 2, null]]);
  const spa = await pw.spaSelect(cal, { numVariables: 6 });
  same("spaSelect scores: residual norm of the chosen, NaN elsewhere", spa.projectionOrder.map((j) => spa.scores[j]), Array.from(spa.residualNorms));
  const cars = await pw.carsSelect(cal, { numIterations: 20 });
  same("carsSelect scores: rounds survived (the chosen survive the best round)", cars.selected.columns.every((j) => cars.scores[j] >= cars.bestIteration), true);
  const fitted = await pw.pipeline(pw.snv(), pw.mcuveSelector({ topK: 15 }), pw.pls({ components: 3 })).fit(cal);
  const alone = await pw.mcuveSelect(pw.preprocess(cal, [pw.snv()]), { topK: 15 });
  same("SNV then MC-UVE step: the step's selection = mcuveSelect on the SNV spectra", fitted.selectors[0].columns, alone.selected.columns);
}
console.log("");

// ------------------------------------------------------------------ timings
const timed = async (label, run) => {
  const t = performance.now();
  const r = await run();
  console.log(`    ${label}: ${((performance.now() - t) / 1000).toFixed(2)} s (${r.selected.columns.length} variables kept${r.bestIteration ? `, round ${r.bestIteration}` : ""})`);
};
console.log(`beer calibration (${cal.rows} x ${cal.cols}; wall times on a shared VM)`);
await timed("carsSelect defaults (50 rounds, 2 LV, 5-fold inner CV)", () => pw.carsSelect(cal));
await timed("mcuveSelect defaults (100 draws, 2 LV), topK 20", () => pw.mcuveSelect(cal, { topK: 20 }));
await timed("spaSelect 20 variables", () => pw.spaSelect(cal, { numVariables: 20 }));
console.log("");
if (existsSync(root + "local-data/glucose.json")) {
  const meta = JSON.parse(readFileSync(root + "local-data/glucose.json", "utf8"));
  const raw = readFileSync(root + "local-data/glucose.X.f64");
  const X = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8).slice();
  const { rows: n, cols: p } = meta;
  const glucose = new pw.Dataset({
    name: "glucose", axis: Float64Array.from({ length: p }, (_, j) => j), axisName: "variable", axisUnit: "index", responseName: "glucose", responseUnit: "g/L",
    X, y: Float64Array.from(meta.y), ids: Array.from({ length: n }, (_, i) => `G${i + 1}`), roles: Array(n).fill("calibration"),
    sourceRows: Array.from({ length: n }, (_, i) => i), source: {},
  });
  console.log(`glucose study shape (${n} x ${p}; wall times on a shared VM)`);
  await timed("carsSelect defaults (50 rounds, 2 LV, 5-fold inner CV)", () => pw.carsSelect(glucose));
  await timed("carsSelect 100 rounds, 10 LV", () => pw.carsSelect(glucose, { numIterations: 100, numComponents: 10 }));
  await timed("mcuveSelect defaults (100 draws, 2 LV), topK 100", () => pw.mcuveSelect(glucose, { topK: 100 }));
  await timed("mcuveSelect 100 draws, 10 LV, topK 100", () => pw.mcuveSelect(glucose, { topK: 100, numComponents: 10 }));
  await timed("spaSelect 20 variables", () => pw.spaSelect(glucose, { numVariables: 20 }));
  await timed("spaSelect 100 variables", () => pw.spaSelect(glucose, { numVariables: 100 }));
  {
    const t = performance.now();
    const cv = await pw.crossValidate(pw.pipeline(pw.carsSelector(), pw.pls({ components: 1 })), glucose, { folds: 5 });
    console.log(`    crossValidate of carsSelector() + pls(1 LV), 5 folds: ${((performance.now() - t) / 1000).toFixed(2)} s (RMSECV ${cv.rmse.toFixed(3)} g/L)`);
  }
  console.log("");
} else {
  console.log("glucose: local-data/ not found (python3 tools/convert_glucose.py /path/to/patworks), timing skipped\n");
}

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("all selector checks passed");
