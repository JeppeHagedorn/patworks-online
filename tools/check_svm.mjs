#!/usr/bin/env node
// The support vector machines (pw.svr(), pw.svmda(), pw.oneClassSvm(); crates/patworks-core/src/svm
// in the engine's third module, web/svm.js) through the public API.
//
//   node tools/check_svm.mjs
//
// The numbers against what PATworks' own tests state for data given by
// formula (svm_patworks.json, tools/extract_svm_fixtures.py; their
// tolerances) and against libsvm on beer and on drawn data
// (svm_reference.json, tools/make_svm_reference.py). The dual problems are
// convex, so the optimality conditions, computed here from the predictions
// alone, hold at the optimum and nowhere else. The solvers themselves, the
// cases worked out by hand and the nu-property are in
// crates/patworks-core/tests/svm.rs and svmda.rs. Then what every model of a pipeline must
// do (tools/family_checks.mjs), and what is said when a fit is no use.

import { readFileSync } from "node:fs";
import { searchOf } from "../web/library.js";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, model } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}svm_patworks.json`);
const reference = json(`${fixtures}svm_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const [cal, test] = [beer.role("calibration"), beer.role("test")];
const datasetOf = (X, y, axis = X[0].map((_, j) => j)) =>
  new pw.Dataset({ name: "small", axis: Float64Array.from(axis), axisName: "variable", axisUnit: "index", X: Float64Array.from(X.flat()), y: Float64Array.from(y), ids: X.map((_, i) => `r${i}`), roles: Array(X.length).fill("calibration"), sourceRows: X.map((_, i) => i) });
const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
/** `data` with its rows in `count` orders, the first as they are. */
const reordered = (data, count) => {
  let state = 1;
  const drawn = (below) => ((state = (state * 16807) % 2147483647), state % below);
  return Array.from({ length: count }, (_, k) => {
    const rows = data.ids.map((_, i) => i);
    if (k) for (let i = rows.length - 1; i > 0; i--) {
      const j = drawn(i + 1);
      [rows[i], rows[j]] = [rows[j], rows[i]];
    }
    return data.take(rows);
  });
};
const range = (values) => `${Math.min(...values)} to ${Math.max(...values)}`;
const named = (options) => Object.entries(options).map(([k, v]) => `${k} ${v}`).join(", ");

/** The multipliers of a fitted machine on every calibration row. */
const multipliers = ({ details, trainIds }) => {
  const out = new Float64Array(trainIds.length);
  details.supportIndices.forEach((i, k) => (out[i] = details.coefficients[k]));
  return out;
};

/**
 * SVR: how far from optimal (all in standard deviations of the response). The
 * coefficients add up to 0 and lie within +/- C; a sample inside the tube has
 * 0, one on its edge anything of its side, one outside all of C.
 */
function offTheTube(fitted, predicted, y, C) {
  const { yScale, fittedEpsilon } = fitted.details;
  const b = multipliers(fitted);
  let worst = Math.abs(b.reduce((sum, v) => sum + v, 0));
  y.forEach((v, i) => {
    const [r, epsilon] = [(v - predicted[i]) / yScale, fittedEpsilon / yScale];
    if (Math.abs(b[i]) > C) worst = Infinity;
    if (b[i] < C) worst = Math.max(worst, r - epsilon);
    if (b[i] > -C) worst = Math.max(worst, -r - epsilon);
    if (b[i] > 0) worst = Math.max(worst, epsilon - r);
    if (b[i] < 0) worst = Math.max(worst, epsilon + r);
  });
  return worst;
}

console.log("\nSVR against libsvm\n");
{
  const { wave } = reference;
  const sets = [[wave.cases, datasetOf(wave.X, wave.y), datasetOf(wave.Xnew, wave.Xnew.map(() => NaN)), "a noisy sine"], [reference.beer.regression, cal, test, "beer"]];
  for (const [cases, data, fresh, what] of sets) {
    for (const c of cases) {
      const fitted = await pw.pipeline(pw.svr({ ...c.options, tolerance: 1e-10 })).fit(data);
      const { details } = fitted;
      const own = (await fitted.predict(data)).values;
      const at = `${what}, ${c.options.kernel}, ${c.options.type}`;
      within(`${at}: the dual objective, relative`, Math.abs(details.convergence.dualObjective / c.dualObjective - 1), 1e-12);
      within(`${at}: predictions`, Math.max(apart(own, c.fitted), apart((await fitted.predict(fresh)).values, c.predictions)), 1e-8);
      within(`${at}: the tube, the width of the kernel`, Math.max(Math.abs(details.fittedEpsilon - c.fittedEpsilon), Math.abs((details.fittedKernelScale ?? 0) / (c.kernelScale ?? 1) - (c.kernelScale === null ? 0 : 1))), 1e-8);
      within(`${at}: the optimality conditions`, offTheTube(fitted, own, data.y, c.options.boxConstraint), 1e-9);
      if (c.options.kernel === "linear") {
        const straight = Array.from({ length: fresh.rows }, (_, i) => details.coef.reduce((sum, w, j) => sum + w * fresh.X[i * fresh.cols + j], details.intercept));
        within(`${at}: coefficients and intercept give the predictions`, apart(straight, c.predictions), 1e-8);
      }
      // The tolerance that comes by default is good to about its size.
      const usual = await pw.pipeline(pw.svr(c.options)).fit(data);
      within(`${at}: the default tolerance, difference in the predictions / SD`, apart((await usual.predict(data)).values, own) / details.yScale, 5e-3);
    }
  }
}

console.log(`\nPATworks' own tests of SVR (${upstream.patworksCommit.slice(0, 7)})\n`);
const spectra = datasetOf(upstream.spectra.X, upstream.spectra.y, upstream.spectra.axis);
{
  const { X, y, options, expect } = upstream.line;
  const data = datasetOf(X, y);
  const fitted = await pw.pipeline(pw.svr(options)).fit(data);
  const { details } = fitted;
  const out = await fitted.diagnostics(data);
  const e = details.fittedEpsilon;
  within("a line: the half-width is epsilon standard deviations, relative", Math.abs(e / expect.fittedEpsilon - 1), expect.fittedEpsilonRelTol);
  within("a line: no residual beyond the tube", apart(out.residuals, y.map(() => 0)), e + expect.residualTol);
  within("a line: slope and intercept", Math.max(Math.abs(details.coef[0] - expect.slope), Math.abs(details.intercept - expect.intercept)), 2 * e);
  within("a line: the coefficients give the predictions", apart(out.predictions, X.map(([x]) => x * details.coef[0] + details.intercept)), expect.linearTol);
  const mean = y.reduce((a, b) => a + b, 0) / y.length;
  const r2 = 1 - out.squaredResiduals.reduce((a, b) => a + b, 0) / y.reduce((a, v) => a + (v - mean) ** 2, 0);
  within("a line: R2 is that of its own predictions (score)", Math.abs(out.metrics.r2 - r2), 1e-10);
  check("diagnostics() gives the solution by sample", out.supportIds.length === details.coefficients.length && out.supportIds.every((id, k) => id === data.ids[details.supportIndices[k]]) && out.converged && out.epsilon === e, JSON.stringify(out.supportIds));

  const flat = upstream.constantChannels;
  const wider = (rows, move) => datasetOf(rows.map((row) => [...row, ...flat.constant.map((v) => v + move)]), rows.map((_, i) => flat.y[i]));
  const alone = await pw.pipeline(pw.svr(flat.options)).fit(datasetOf(flat.X, flat.y));
  const beside = await pw.pipeline(pw.svr(flat.options)).fit(wider(flat.X, 0));
  within("channels that never vary change nothing", apart((await beside.predict(wider(flat.Xnew, flat.moved))).values, (await alone.predict(datasetOf(flat.Xnew, flat.Xnew.map(() => NaN)))).values), flat.tol);
  check("... and keep a scale of 1", beside.details.xScale.slice(3).every((s) => s === 1));

  const grid = await pw.gridSearch(({ boxConstraint, epsilon }) => pw.pipeline(pw.pca({ numComponents: 3 }), pw.svr({ boxConstraint, epsilon })), { boxConstraint: [1, 10], epsilon: [0.05, 0.2] }, spectra, { foldIds: spectra.ids.map((_, i) => i % 4), scoring: "rmse" });
  check("a grid of four behind pca(): every one scored, and the best predicts", grid.results.length === 4 && grid.results.every((r) => Number.isFinite(r.score ?? r.rmse)) && (await grid.bestEstimator.predict(spectra)).values.length === spectra.rows, JSON.stringify(grid.results[0]));
  const few = await refusal(async () => (await pw.pipeline(pw.svr()).fit(spectra)).predict(datasetOf(upstream.spectra.X.map((row) => row.slice(0, 3)), upstream.spectra.y, upstream.spectra.axis.slice(0, 3))));
  check("spectra of another width are refused", few.startsWith("AXIS_MISMATCH"), few);
  const width = await refusal(() => pw.svr({ kernelScale: -1 }));
  check("kernelScale -1: refused, patworks:regression:KernelScale", width.startsWith("INVALID_OPTION patworks:regression:KernelScale: "), width);
}

await model("SVR", pw.svr, { data: cal, settings: [{}, { boxConstraint: 10, epsilon: 0.05 }, { type: "nu", nu: 0.3, kernel: "linear", boxConstraint: 0.01 }] });

console.log("\nWhat is said\n");
{
  const interval = await pw.splitConformal(pw.pipeline(pw.svr()), { coverage: 0.8 }).fit(cal);
  const { lower, values, upper } = await interval.predict(test);
  check("splitConformal() puts an interval around it", values.length === test.rows && values.every((v, i) => lower[i] < v && v < upper[i]));
  const wide = await pw.pipeline(pw.svr({ epsilon: 5 })).fit(cal);
  // (Any value that the tube allows is optimal; the solver takes the middle of them, as libsvm does.)
  const middle = (Math.max(...cal.y) + Math.min(...cal.y)) / 2;
  check("a tube wider than the response: one value for every spectrum, the middle of the range, said so", wide.warnings.length === 1 && /predicts that value for every spectrum/.test(wide.warnings[0]) && (await wide.predict(test)).values.every((v) => Math.abs(v - middle) < 1e-12), `${wide.warnings.join(" ")} ${middle}`);
  // What the Library says of beer: the lower RMSECV, and the higher error on the test samples.
  const folds = { method: "venetian", folds: 5 };
  const errorOf = async (...steps) => (await pw.evaluate(test, await (await pw.pipeline(pw.snv(), ...steps).fit(cal)).predict(test))).rmse;
  const { rmsecv, bestComponents } = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 10 })), cal, folds);
  const machine = [pw.pca({ numComponents: 6 }), pw.svr({ boxConstraint: 100 })];
  const [inside, kept] = [(await pw.crossValidate(pw.pipeline(pw.snv(), ...machine), cal, folds)).rmse / Math.min(...rmsecv), (await errorOf(...machine)) / (await errorOf(pw.pls({ components: bestComponents })))];
  check(`on 6 scores of beer its RMSECV is about a tenth lower than that of PLS (${inside.toFixed(2)} times), its error on the test samples a tenth higher (${kept.toFixed(2)} times)`, Math.abs(inside - 0.89) < 0.01 && Math.abs(kept - 1.13) < 0.01);
  const cut = await pw.pipeline(pw.svr({ maxIterations: 3 })).fit(cal);
  check("too few steps: the last one is kept, said so", !cut.details.converged && cut.details.convergence.stopReason === "iteration-limit" && /stopped at its limit of 3 steps/.test(cut.warnings[0]), cut.warnings.join(" "));
  for (const options of [{}, { epsilon: 0 }, { type: "nu" }]) {
    const flat = (await pw.pipeline(pw.svr(options)).fit(new pw.Dataset({ ...cal, y: cal.y.map(() => 7) }))).warnings;
    check(`references that are all 7 (${named(options)}): that is what is said, and no epsilon is asked for`, flat.length === 1 && /^Every calibration sample has the reference value 7,/.test(flat[0]) && !/epsilon/.test(flat[0]), flat.join(" "));
  }
  const coarse = (await pw.pipeline(pw.svr({ type: "nu", tolerance: 10 })).fit(cal)).warnings;
  check('type "nu" with a tube that holds every sample: no epsilon is asked for, which it does not use', coarse.length === 1 && /Choose a smaller tolerance or a larger nu/.test(coarse[0]) && !/epsilon/.test(coarse[0]), coarse.join(" "));

  // A solver that stops too early in a fit that nobody sees: each route says so, and where.
  const short = (options) => pw.pipeline(pw.pca({ numComponents: 3 }), pw.svr({ kernel: "linear", boxConstraint: 1000, maxIterations: 20, ...options }));
  const straight = pw.pipeline(pw.pls({ components: 2 }));
  const search = (template, data, inner) => pw.gridSearch(({ maxIterations }) => template({ maxIterations }), { maxIterations: [20, 1e6] }, data, inner);
  const all = "In cross-validation folds 1, 2, 3, 4 and 5 of 5 ";
  const routes = {
    "crossValidate()": [() => pw.crossValidate(short(), cal, folds), [all]],
    "crossValidate() with splits": [() => pw.crossValidate(short(), cal, { splits: [{ trainIndices: Array.from({ length: 30 }, (_, i) => i), testIndices: [30, 31] }] }), ["In cross-validation fold 1 of 1 "]],
    "crossValidate() of an ensemble": [() => pw.crossValidate(pw.predictionEnsemble([straight, short()]), cal, folds), [all]],
    "gridSearch()": [() => search(short, cal, folds), [`Candidate 0: ${all}`]],
    "gridSearch(), its refit": [() => pw.gridSearch(() => short(), { k: [1] }, cal, folds), [`Candidate 0: ${all}`, "In the refit on all rows "]],
    "nestedValidate()": [() => pw.nestedValidate((train, inner) => pw.gridSearch(() => short(), { k: [1] }, train, inner), cal, { ...folds, folds: 2 }), ["In outer fold 1 of 2 ", "In outer fold 2 of 2 "]],
    "permutationTest()": [() => pw.permutationTest(short(), cal, { numPermutations: 3, cv: folds }), [all, "With the reference values shuffled, 3 times: "]],
    "splitConformal()": [() => pw.splitConformal(short()).fit(cal), ["In the fit on the proper-training rows "]],
    "predictionEnsemble()": [() => pw.predictionEnsemble([straight, short()]).fit(cal), ["In member 2 "]],
    "predictionEnsemble() with weights from a cross-validation": [() => pw.predictionEnsemble([straight, short()], { cvWeighting: true }).fit(cal), ["In member 2 ", "Weight of member 2: In cross-validation folds 1, 2 and 3 of 3 "]],
  };
  for (const [route, [run, places]] of Object.entries(routes)) {
    const said = (await run()).warnings;
    check(`${route} says that the solver stopped too early, and where`, said.length === places.length && said.every((text, k) => text.startsWith(`${places[k]}the solver stopped at its limit of 20 steps`) && /Raise maxIterations; a smaller boxConstraint/.test(text)), said.join(" | "));
  }
  const settled = [await pw.crossValidate(short({ boxConstraint: 1, maxIterations: 1e5 }), cal, folds), await pw.permutationTest(short({ boxConstraint: 1, maxIterations: 1e5 }), cal, { numPermutations: 2, cv: folds }), await pw.predictionEnsemble([straight, short({ boxConstraint: 1, maxIterations: 1e5 })]).fit(cal)];
  check("... and nothing where it was done", settled.every(({ warnings }) => warnings.length === 0), JSON.stringify(settled.map(({ warnings }) => warnings)));

  const first = searchOf(json("web/library-list.json"))("robust regression").found[0]?.n;
  check('the Library does not answer "robust regression" with svr()', first && first !== "SVR", first);
  const none = await (await pw.pipeline(pw.svr()).fit(cal)).diagnostics(new pw.Dataset({ ...test, y: new Float64Array(test.rows).fill(NaN) }));
  check("diagnostics() without references: predictions, and no metrics", none.metrics === null && none.predictions.every(Number.isFinite) && none.residuals.every(Number.isNaN));
  const nothing = await refusal(async () => (await pw.pipeline(pw.svr()).fit(cal)).diagnostics());
  check("diagnostics() without samples is refused", nothing.startsWith("INVALID_OPTION"), nothing);
  const huge = await refusal(() => pw.pipeline(pw.svr({ kernel: "linear", scale: false })).fit(new pw.Dataset({ ...cal, X: cal.X.map((v) => v * 1e200) })));
  check("spectra beyond the range of numbers are refused", huge.startsWith("FIT_FAILED patworks:regression:NumericalRange"), huge);
  const alone = await refusal(() => pw.pipeline(pw.svr()).fit(cal.take([0])));
  check("one sample is refused", /TooFewSamples|at least two/i.test(alone), alone);
  for (const options of [{ type: "c" }, { boxConstraint: 0 }, { epsilon: -0.1 }, { nu: 0 }, { nu: 1.2 }, { kernel: "gauss" }, { degree: 1.5 }, { coef0: Infinity }, { scale: 1 }, { tolerance: 0 }, { maxIterations: 0 }, { cacheSizeMB: -1 }]) {
    const said = await refusal(() => pw.svr(options));
    check(`svr(${named(options)}) is refused by the option's name`, said.startsWith("INVALID_OPTION") && said.includes(Object.keys(options)[0]), said);
  }
}

/** `X` with class names and no reference values. */
const classedOf = (X, classes) => new pw.Dataset({ ...datasetOf(X, X.map(() => NaN)), classes: classes.map(String) });
/** Column `k` of `flat`, `cols` wide. */
const column = (flat, cols, k) => flat.filter((_, i) => i % cols === k);

/**
 * SVMDA: how far from optimal the machine of pair `t` is, from its decision
 * values f on the calibration rows. With s = 1 for the first class of the pair
 * and -1 for the second, a row has multiplier 0 beyond the margin (s f above 1),
 * all of its price inside it, and anything between on its edge; they balance.
 */
function offTheMargin(fitted, { pairwiseMargins, classPairs }, classes, t) {
  const { supportIndices, coefficients, upperBounds } = fitted.details.binaryModels[t];
  const own = new Map(supportIndices.map((i, k) => [i, [coefficients[k], upperBounds[k]]]));
  let worst = Math.abs(coefficients.reduce((sum, v) => sum + v, 0));
  classes.forEach((name, i) => {
    const side = [1, -1][classPairs[t].indexOf(name)] ?? 0;
    const [b, most] = own.get(i) ?? [0, Infinity];
    const inside = 1 - side * pairwiseMargins[i * classPairs.length + t];
    if (b * side < 0 || Math.abs(b) > most || (!side && b)) worst = Infinity;
    if (side && Math.abs(b) < most * (1 - 1e-14)) worst = Math.max(worst, inside); // (all of it, but for rounding)
    if (side && b) worst = Math.max(worst, -inside);
  });
  return worst;
}

console.log("\nSVMDA against libsvm\n");
const extract = new pw.Dataset({ ...cal, classes: reference.beer.extract });
{
  const { threeClouds, twoClouds } = reference;
  const drawn = (d) => [d.cases, classedOf(d.X, d.labels), classedOf(d.Xnew, d.Xnew.map(() => "?"))];
  const sets = [[...drawn(threeClouds), "three clouds"], [...drawn(twoClouds), "two clouds"], [reference.beer.classes, extract, test, "beer"]];
  for (const [cases, data, fresh, what] of sets) {
    for (const c of cases) {
      const template = (more) => pw.pipeline(pw.svmda({ ...c.options, tolerance: 1e-10, ...more }));
      // libsvm's solver: where every multiplier is at an end of its range many offsets are optimal, and both take the middle of them.
      const fitted = await template({ solver: "wss2" }).fit(data);
      const { binaryModels, classWeights } = fitted.details;
      const own = await fitted.diagnostics(data);
      const said = await fitted.diagnostics(fresh);
      const at = `${what}, ${c.options.kernel}, ${c.options.type ?? "c"}`;
      // (The value of the nu form is that of the problem before its division by the margin.)
      const value = (objective, margin) => objective * (margin ?? 1) ** 2;
      const objective = ({ binaryModels: machines }) => machines.reduce((worst, { convergence }, t) => Math.max(worst, Math.abs(value(convergence.dualObjective, convergence.margin) / value(c.machines[t].dualObjective, c.machines[t].margin) - 1)), 0);
      within(`${at}: the dual objective of every pair, relative`, objective(fitted.details), 1e-12);
      within(`${at}: the optimality conditions of every pair`, Math.max(...binaryModels.map((_, t) => offTheMargin(fitted, own, data.classes, t))), 1e-8);
      within(`${at}: decision values of the pairs and scores of the classes`, Math.max(apart(said.pairwiseMargins, c.margins.flat()), apart(said.scores, c.scores.flat())), 1e-7);
      check(`${at}: votes, labels and weights`, String(said.votes) === String(c.votes.flat()) && String(said.labels) === String(c.labels) && apart(classWeights, c.weights) < 1e-14, `${said.labels} / ${c.labels}`);
      if (c.probabilities) {
        within(`${at}: the sigmoids of its inner folds`, apart([...fitted.details.probabilityA, ...fitted.details.probabilityB], [0, 1].flatMap((k) => c.machines.map(({ sigmoid }) => sigmoid[k]))), 2e-5);
        within(`${at}: probabilities`, apart(said.probabilities, c.probabilities.flat()), 1e-5);
      } else check(`${at}: no probabilities unasked`, said.probabilities === null && !("probabilities" in (await fitted.predict(fresh))));
      if (c.options.type === "nu") continue;
      // Platt's solver, the default: another way to the same optimum.
      const platt = await template().fit(data);
      const mine = await platt.diagnostics(data);
      within(`${at}, Platt's solver: the dual objective, the optimality conditions`, Math.max(1e4 * objective(platt.details), ...binaryModels.map((_, t) => offTheMargin(platt, mine, data.classes, t))), 1e-8);
      const settled = c.machines.map((machine, t) => (machine.oneOffset ? t : -1)).filter((t) => t >= 0);
      const theirs = (await platt.diagnostics(fresh)).pairwiseMargins;
      within(`${at}, Platt's solver: decision values of ${settled.length} of ${c.machines.length} pairs, whose offset is one`, Math.max(0, ...settled.map((t) => apart(column(theirs, c.machines.length, t), c.margins.map((row) => row[t])))), 1e-7);
      check("... and each pair says which solver it had", platt.details.binaryModels.every(({ convergence }) => convergence.solver === "platt") && binaryModels.every(({ convergence }) => convergence.solver === "smo-wss2"));
    }
  }
}

console.log("\nPATworks' own tests of SVMDA\n");
{
  const { linear, tinyCost, unequalWeights, exclusiveOr, threeClasses, search, refused } = upstream.classifiers;
  const fit = (c, more) => pw.pipeline(pw.svmda({ ...c.options, ...more })).fit(classedOf(c.X, c.labels));
  {
    const { details, ...fitted } = await fit(linear).then(async (f) => ({ details: f.details, labels: (await f.predict(classedOf(linear.Xnew, ["?", "?"]))).labels }));
    const { convergence } = details.binaryModels[0];
    within("two points on each side of 0: weight -1, intercept 0", Math.max(Math.abs(details.pairwiseWeights[0][0] - linear.expect.weight), Math.abs(details.pairwiseIntercept[0] - linear.expect.intercept)), linear.expect.tol);
    check("... the labels of -3 and 3, the gap between the two problems and the largest violation", String(fitted.labels) === String(linear.expect.labels) && convergence.dualityGap < linear.expect.gap && convergence.kktResidual < linear.expect.kkt, JSON.stringify(convergence));
    const tiny = (await fit(tinyCost)).details;
    within("a price of 1e-12: the weight, relative", Math.abs(tiny.pairwiseWeights[0][0] / tinyCost.expect.weight - 1), tinyCost.expect.relTol);
    const unequal = (await fit(unequalWeights)).details;
    within("class weights 1e12 and 1: weight and intercept", Math.max(Math.abs(unequal.pairwiseWeights[0][0] - unequalWeights.expect.weight), Math.abs(unequal.pairwiseIntercept[0] - unequalWeights.expect.intercept)), unequalWeights.expect.tol);
    const crossed = classedOf(exclusiveOr.X, exclusiveOr.labels);
    check("rbf separates what no line does", String((await (await fit(exclusiveOr)).predict(crossed)).labels) === String(exclusiveOr.labels));
  }
  const three = classedOf(threeClasses.X, threeClasses.labels);
  const cv = await pw.crossValidate(pw.pipeline(pw.svmda()), three, { foldIds: three.ids.map((_, i) => i % 3) });
  check("three classes far apart: all right in cross-validation, in every fold", cv.score === 1 && cv.foldScores.every((v) => v === 1) && String(cv.predictions.labels) === String(three.classes), `${cv.score} ${cv.foldScores}`);
  const two = classedOf(search.X, search.labels);
  const found = await pw.gridSearch(({ boxConstraint }) => pw.pipeline(pw.standardScale(), pw.svmda({ boxConstraint })), { boxConstraint: search.costs }, two, { foldIds: two.ids.map((_, i) => i % search.folds) });
  const scores = String(found.results.map((r) => r.score));
  check("the search of its test, prices 0.1 and 1 behind standardScale(): both name every sample left out, and the best, fitted on all, every sample", scores === "1,1" && String((await found.bestEstimator.predict(two)).labels) === String(search.labels), scores);
  const uneven = classedOf(Array.from({ length: refused.sizes[0] + refused.sizes[1] }, (_, i) => [i, i % 3]), Array.from({ length: refused.sizes[0] + refused.sizes[1] }, (_, i) => (i < refused.sizes[0] ? "a" : "b")));
  const many = await refusal(() => pw.pipeline(pw.svmda({ type: "nu", nu: refused.nu })).fit(uneven));
  check(`nu ${refused.nu} for classes of ${refused.sizes}: refused, with the most that can be`, many.startsWith("INVALID_OPTION patworks:classification:InfeasibleNu") && many.includes(String(refused.limit)), many);
  for (const [options, id] of [[{ type: "nu", classWeights: "balanced" }, "ClassWeights"], [{ type: "nu", solver: "platt" }, "Solver"], [{ kernelScale: 0 }, "KernelScale"], [{ classWeights: [1, 0] }, "ClassWeights"], [{ classWeights: "even" }, "ClassWeights"]]) {
    const said = await refusal(() => pw.svmda(options));
    check(`svmda(${JSON.stringify(options)}) is refused, patworks:classification:${id}`, said.startsWith(`INVALID_OPTION patworks:classification:${id}: `), said);
  }
}

await model("SVMDA", pw.svmda, { data: extract, steps: () => [pw.snv(), pw.pca({ numComponents: 5 })], settings: [{ boxConstraint: 10 }, { kernel: "rbf", classWeights: [1, 2, 0.5], probability: true }, { type: "nu", nu: 0.3, kernel: "polynomial", degree: 2 }] });

console.log("\nSVMDA: what is said, and what a fitted one gives\n");
{
  const scores = await (await pw.fitSteps([pw.snv(), pw.pca({ numComponents: 5 })], extract)).transform(extract);
  const fitted = await pw.pipeline(pw.snv(), pw.pca({ numComponents: 5 }), pw.svmda({ kernel: "rbf", probability: true })).fit(extract);
  const [p, d] = [await fitted.predict(extract), await fitted.diagnostics(extract)];
  check("diagnostics() says what predict() says", String(p.labels) === String(d.labels) && String(p.decision) === String(d.scores) && String(p.probabilities) === String(d.probabilities) && p.decisionColumns === 3 && String(d.classPairs) === "high,low,high,medium,low,medium", JSON.stringify(d.classPairs));
  const highest = (flat, i) => d.classes[[0, 1, 2].reduce((a, b) => (flat[3 * i + b] > flat[3 * i + a] ? b : a))];
  check("the label is the class of the highest score, whose whole part is its votes", d.labels.every((label, i) => label === highest(d.scores, i)) && d.votes.every((v, k) => Math.abs(d.scores[k] - v) < 1 / 3 + 1e-12) && extract.ids.every((_, i) => d.votes[3 * i] + d.votes[3 * i + 1] + d.votes[3 * i + 2] === 3));
  within("probabilities add up to 1", Math.max(...extract.ids.map((_, i) => Math.abs(d.probabilities[3 * i] + d.probabilities[3 * i + 1] + d.probabilities[3 * i + 2] - 1))), 1e-10);
  const plain = await pw.pipeline(pw.svmda({ kernel: "rbf" })).fit(scores);
  check("asking for probabilities changes no label and no score", String((await plain.predict(scores)).labels) === String(p.labels) && apart((await plain.predict(scores)).decision, p.decision) < 1e-12);
  const other = await pw.pipeline(pw.svmda({ kernel: "rbf", probability: true, seed: 1 })).fit(scores);
  const again = await pw.pipeline(pw.svmda({ kernel: "rbf", probability: true })).fit(scores);
  check("another seed other inner folds, the same seed the same probabilities", apart((await other.predict(scores)).probabilities, p.probabilities) > 1e-6 && apart((await again.predict(scores)).probabilities, p.probabilities) < 1e-12);

  const linear = await pw.pipeline(pw.svmda()).fit(scores);
  const { pairwiseWeights, pairwiseIntercept } = linear.details;
  const margins = (await linear.diagnostics(scores)).pairwiseMargins;
  within("linear: weights and intercepts give the decision values", Math.max(...pairwiseWeights.map((w, t) => apart(column(margins, 3, t), scores.ids.map((_, i) => w.reduce((sum, v, j) => sum + v * scores.X[i * scores.cols + j], pairwiseIntercept[t]))))), 1e-10);

  const list = [1, 2, 0.5];
  const step = pw.svmda({ classWeights: list });
  list[0] = 9;
  check("the caller's list of weights may change afterwards", String(step.classWeights) === "1,2,0.5" && Object.isFrozen(step.classWeights));
  check("classWeights []: none, as in PATworks", pw.svmda({ classWeights: [] }).classWeights === null);
  const short = await refusal(() => pw.pipeline(pw.svmda({ classWeights: [1, 2] })).fit(scores));
  check("two weights for three classes are refused", short.startsWith("INVALID_OPTION patworks:classification:ClassWeights"), short);

  const cut = await pw.pipeline(pw.svmda({ maxIterations: 1, tolerance: 1e-9 })).fit(scores);
  check("too few steps: the last one is kept, said so, with the pair of classes", !cut.details.converged && cut.warnings.length === 1 && /^Between "(high|low)" and "(low|medium)" \(and 2 other pairs of classes\): /.test(cut.warnings[0]) && /stopped at its limit of 1 /.test(cut.warnings[0]), cut.warnings.join(" "));
  const cutFolds = (await pw.crossValidate(pw.pipeline(pw.svmda({ maxIterations: 1, tolerance: 1e-9 })), scores, { method: "venetian", folds: 5 })).warnings;
  check("... and in crossValidate(), with the folds", cutFolds.length === 1 && /^In cross-validation folds 1, 2, 3, 4 and 5 of 5 the solver stopped at its limit of 1 steps/.test(cutFolds[0]), cutFolds.join(" "));

  // Type "nu" where the classes overlap more than nu allows: the best margin is 0, and the solver finds noise.
  const two = await (await pw.fitSteps([pw.snv(), pw.pca({ numComponents: 2 })], extract)).transform(extract);
  for (const data of reordered(two, 3)) {
    const noise = await pw.pipeline(pw.svmda({ type: "nu" })).fit(data);
    const found = noise.details.binaryModels.map(({ convergence }) => convergence.marginFound);
    check('type "nu" on 2 scores of beer: no margin is found, said so, with the pairs', noise.details.converged && found.every((r) => r <= 2e-3) && noise.warnings.length === 1 && /^Between "\w+" and "\w+" \(and 2 other pairs of classes\) no margin was found \([\d.e-]+, and the tolerance of the solver is 0\.001\)/.test(noise.warnings[0]) && /Raise nu/.test(noise.warnings[0]), `${found} ${noise.warnings.join(" ")}`);
  }
  const fine = await pw.pipeline(pw.svmda({ type: "nu", tolerance: 1e-8 })).fit(two);
  check("... at a tolerance of 1e-8 too, where the margin found is smaller still", fine.warnings.length === 1 && fine.details.binaryModels.every(({ convergence }) => convergence.marginFound <= 2e-8), fine.warnings.join(" "));
  const noiseFolds = (await pw.crossValidate(pw.pipeline(pw.svmda({ type: "nu" })), two, { method: "venetian", folds: 5 })).warnings;
  check("... and in crossValidate(), with the folds", noiseFolds.length === 1 && /^In cross-validation folds 1, 2, 3, 4 and 5 of 5 no margin was found/.test(noiseFolds[0]), noiseFolds.join(" "));
  const apartEnough = await pw.pipeline(pw.svmda({ type: "nu" })).fit(scores);
  check("... and nothing on 5 scores, where each pair has a margin", apartEnough.warnings.length === 0 && apartEnough.details.binaryModels.every(({ convergence }) => convergence.marginFound === convergence.margin && convergence.margin > 0.1), apartEnough.warnings.join(" "));

  const cased = new pw.Dataset({ ...scores, classes: scores.classes.map((name) => (name === "low" ? "blank" : "Product")) });
  const weighted = await pw.pipeline(pw.svmda({ classWeights: [10, 1] })).fit(cased);
  check("classWeights go by fitted.classes, capitals first", String(weighted.classes) === "Product,blank" && String(weighted.details.classWeights) === "10,1", `${weighted.classes} ${weighted.details.classWeights}`);
  const cheap = await Promise.all(["platt", "wss2"].map((solver) => pw.crossValidate(pw.pipeline(pw.svmda({ boxConstraint: 0.01, solver })), scores, { method: "venetian", folds: 5 })));
  const other2 = cheap[0].predictions.labels.filter((label, i) => label !== cheap[1].predictions.labels[i]).length;
  check(`at a price of 0.01 the two solvers give ${other2} of 40 samples left out another label, as the Library says can be`, other2 > 0 && other2 < 10);

  const lone = scores.take([0, ...scores.classes.flatMap((name, i) => (name === scores.classes[0] ? [] : [i]))]);
  const one = await pw.pipeline(pw.svmda({ probability: true })).fit(lone);
  check("a class of one sample: its probabilities mean nothing, said so", one.warnings.length === 1 && one.warnings[0].includes(scores.classes[0]) && /mean nothing/.test(one.warnings[0]), one.warnings.join(" "));
  check("... and without probabilities nothing is said", (await pw.pipeline(pw.svmda()).fit(lone)).warnings.length === 0);
  const same = await refusal(() => pw.pipeline(pw.svmda()).fit(new pw.Dataset({ ...scores, classes: scores.classes.map(() => "a") })));
  check("one class is refused", /^[A-Z_]+ patworks:classification:Classes/.test(same), same);
  const none = await refusal(() => pw.pipeline(pw.svmda()).fit(cal));
  check("data without classes are refused", /class/i.test(none) && !none.startsWith("no error"), none);
  const huge = await refusal(() => pw.pipeline(pw.svmda({ scale: false })).fit(new pw.Dataset({ ...extract, X: extract.X.map((v) => v * 1e200) })));
  check("spectra beyond the range of numbers are refused", huge.startsWith("NUMERICAL_RANGE patworks:classification:NumericalRange") || huge.startsWith("NUMERICAL_RANGE patworks:classification:KernelRange"), huge);
  const nothing = await refusal(() => fitted.diagnostics());
  check("diagnostics() without samples is refused", nothing.startsWith("INVALID_OPTION"), nothing);
  const empty = await fitted.predict(extract.take([]));
  check("no rows, no labels", empty.labels.length === 0 && empty.decision.length === 0 && empty.probabilities.length === 0);
  const gap = new pw.Dataset({ ...extract, X: Float64Array.from(extract.X, (v, i) => (i === 3 * extract.cols + 1 ? NaN : v)) });
  const apartFrom = await fitted.predict(gap, { onError: "row" });
  check('onError: "row": the sample with a gap is named, the others as without it', apartFrom.failed.length === 1 && apartFrom.failed[0].id === extract.ids[3] && apartFrom.labels.every((label, i) => (i === 3 ? label === null : label === p.labels[i])), JSON.stringify(apartFrom.failed));

  // A permutation test of the classes: the workflow makes them from the reference values, which are shuffled.
  const coded = new pw.Dataset({ ...extract, y: Float64Array.from(extract.classes, (name) => d.classes.indexOf(name)) });
  const workflow = async (data) => (await pw.crossValidate(pw.pipeline(pw.snv(), pw.pca({ numComponents: 5 }), pw.svmda({ boxConstraint: 10 })), new pw.Dataset({ ...data, classes: Array.from(data.y, (k) => d.classes[k]) }), { method: "venetian", folds: 5 })).score;
  const chance = await pw.permutationTest(workflow, coded, { numPermutations: 19, direction: "maximize" });
  check(`permutationTest() of a workflow that shuffles the classes: ${chance.observedStatistic.toFixed(2)} right against ${Math.max(...chance.nullStatistics).toFixed(2)} at most by chance, p ${chance.pValue}`, chance.pValue === 0.05 && new Set(chance.nullStatistics).size > 5, String(chance.nullStatistics));

  // What the Library says of beer: three classes by the extract, 40 samples to learn from and 20 to judge.
  const judge = new pw.Dataset({ ...test, classes: Array.from(test.y, (v) => (v < 10.6 ? "low" : v < 11.5 ? "medium" : "high")) });
  const on = (...steps) => pw.pipeline(pw.snv(), ...steps);
  const five = pw.pca({ numComponents: 5 });
  const right = ({ labels }, data) => labels.filter((label, i) => label === data.classes[i]).length;
  const inside = async (template) => right((await pw.crossValidate(template, extract, { method: "venetian", folds: 5 })).predictions, extract);
  const kept = async (template) => right(await (await template.fit(extract)).predict(judge), judge);
  const machines = ["linear", "rbf"].flatMap((kernel) => [1, 10, 100].map((boxConstraint) => on(five, pw.svmda({ kernel, boxConstraint }))));
  const counts = [];
  for (const template of machines) counts.push([await inside(template), await kept(template)]);
  const others = [await kept(on(five, pw.discriminantAnalysis())), ...(await Promise.all([1, 2, 3, 4, 5, 6].map((components) => kept(on(pw.plsda({ components }))))))];
  check("on 5 scores of beer: straight 26, 27, 28 of 40 left out and 16, 15, 15 of 20 test samples, rbf 24, 29, 28 and 11, 14, 13; LDA 12, PLS-DA 7 or 8 of the test samples", JSON.stringify([counts, others]) === "[[[26,16],[27,15],[28,15],[24,11],[29,14],[28,13]],[12,8,7,7,8,8,8]]", JSON.stringify([counts, others]));
  const chances = [];
  for (const seed of [2300, 1, 2, 3, 4]) chances.push(await (await on(five, pw.svmda({ kernel: "rbf", boxConstraint: 10, probability: true, seed })).fit(extract)).predict(judge));
  const swing = Math.max(...chances.flatMap((a) => chances.map((b) => apart(a.probabilities, b.probabilities))));
  const astray = chances.map(({ labels, probabilities }) => labels.filter((label, i) => label !== highest(probabilities, i)).length);
  // What does not depend on where the solver stops: the order of the samples and a finer tolerance.
  const winner = [];
  for (const tolerance of [1e-3, 1e-8]) for (const data of reordered(extract, 6)) winner.push(right(await (await on(five, pw.svmda({ kernel: "rbf", boxConstraint: 10, tolerance })).fit(data)).predict(judge), judge));
  check(`the winner of the cross-validation names 13 or 14 of the 20, whatever the order of the samples and the tolerance (${[...new Set(winner)]})`, winner.every((n) => n === 13 || n === 14));
  const finer = [];
  for (const seed of [2300, 1, 2, 3, 4]) {
    const { labels, probabilities } = await (await on(five, pw.svmda({ kernel: "rbf", boxConstraint: 10, probability: true, seed, tolerance: 1e-8 })).fit(extract)).predict(judge);
    finer.push(labels.filter((label, i) => label !== highest(probabilities, i)).length);
  }
  check(`at a tolerance of 1e-8 the most probable class is not the label of ${finer} test samples: up to two`, Math.max(...finer) <= 2 && Math.min(...finer) === 0);
  check(`its probabilities move with the seed by up to ${swing.toFixed(2)}; the most probable class is not the label of ${astray} test samples`, Math.abs(swing - 0.165) < 0.005 && Math.min(...astray) === 1 && Math.max(...astray) === 2);

  for (const options of [{ type: "epsilon" }, { boxConstraint: 0 }, { nu: 0 }, { nu: 1.2 }, { kernel: "gauss" }, { degree: 1.5 }, { coef0: Infinity }, { scale: 1 }, { probability: 1 }, { seed: -1 }, { seed: 1.5 }, { solver: "smo" }, { tolerance: 0 }, { maxIterations: 0 }, { cacheSizeMB: -1 }]) {
    const said = await refusal(() => pw.svmda(options));
    check(`svmda(${named(options)}) is refused by the option's name`, said.startsWith("INVALID_OPTION") && said.includes(Object.keys(options)[0]), said);
  }
}

/** OneClassSVM: how far from optimal. The multipliers lie within 0 and 1 and add up to nu n; a sample at 0 is inside, one at 1 outside, any other on the boundary. */
function offTheBoundary(fitted, f, nu) {
  const a = multipliers(fitted);
  let worst = Math.abs(a.reduce((sum, v) => sum + v, 0) - nu * a.length);
  f.forEach((v, i) => {
    if (a[i] < 0 || a[i] > 1) worst = Infinity;
    if (a[i] < 1) worst = Math.max(worst, -v);
    if (a[i] > 0) worst = Math.max(worst, v);
  });
  return worst;
}

console.log("\nOneClassSVM against libsvm\n");
{
  const { cloud } = reference;
  const without = (rows) => datasetOf(rows, rows.map(() => NaN)); // it needs no reference values
  const sets = [[cloud.cases, without(cloud.X), without(cloud.Xnew), "a cloud"], [reference.beer.oneClass, cal, test, "beer"]];
  for (const [cases, data, fresh, what] of sets) {
    for (const c of cases) {
      const fitted = await pw.pipeline(pw.oneClassSvm({ ...c.options, tolerance: 1e-10 })).fit(data);
      const { details } = fitted;
      const own = (await fitted.decisionFunction(data)).values;
      const at = `${what}, ${c.options.kernel}, nu ${c.options.nu}`;
      within(`${at}: the dual objective, relative`, Math.abs(details.convergence.dualObjective / c.dualObjective - 1), 1e-12);
      within(`${at}: the decision function and rho`, Math.max(apart(own, c.fitted), apart((await fitted.decisionFunction(fresh)).values, c.decision), Math.abs(details.rho - c.rho)), 1e-8);
      within(`${at}: the optimality conditions`, offTheBoundary(fitted, own, c.options.nu), 1e-9);
      const { labels, scores } = await fitted.predict(fresh);
      check(`${at}: the score is -f / |rho|, and -1 where it is above 0`, scores.every((score, i) => Math.abs(score + c.decision[i] / Math.abs(c.rho)) < 1e-7 && labels[i] === (score > fitted.criticalValue ? -1 : 1)), String(labels));
    }
  }
}

console.log("\nOneClassSVM: PATworks' tests, and at the end of a pipeline\n");
{
  const settings = [{ nu: 0.1 }, { nu: 0.3, kernel: "linear", scale: false }, { nu: 0.2, kernelScale: 2, tolerance: 1e-8 }];
  const make = (o) => pw.pipeline(pw.snv(), pw.pca({ numComponents: 4 }), pw.oneClassSvm(o));
  const same = (a, b) => JSON.stringify([a.ids, a.labels, Array.from(a.scores)]) === JSON.stringify([b.ids, b.labels, Array.from(b.scores)]);
  const step = pw.oneClassSvm(settings[0]);
  check("the factory gives a plain step of that name, which cannot be changed", step.op === "OneClassSVM" && Object.isFrozen(step) && JSON.stringify(JSON.parse(JSON.stringify(step))) === JSON.stringify(step), JSON.stringify(step));

  // The example of its help text, and the test on spectra: the share flagged is about nu.
  const fitted = await make(settings[0]).fit(cal);
  const all = await fitted.predict(cal);
  // (Samples on the boundary itself fall on either side of it, by less than the tolerance.)
  const { rho, convergence } = fitted.details;
  const beyond = all.scores.filter((score) => score > 1e-3 / Math.abs(rho)).length;
  const { supportVectorCount, boundedSupportVectorCount } = convergence;
  check(`of ${cal.rows} calibration samples ${all.labels.filter((label) => label === -1).length} are outside, ${beyond} by more than the tolerance; at most nu of all are, and at least nu carry the boundary`, beyond <= 0.1 * cal.rows && boundedSupportVectorCount <= 0.1 * cal.rows && supportVectorCount >= 0.1 * cal.rows, `${boundedSupportVectorCount} ${supportVectorCount}`);
  const alone = await pw.pipeline(pw.oneClassSvm({ nu: 0.2 })).fit(spectra);
  const flagged = (await alone.predict(spectra)).labels.filter((label) => label === -1).length / spectra.rows;
  check("PATworks' spectra, nu 0.2: labels 1 and -1, some of each", flagged > 0 && flagged < 1, String(flagged));

  // The steps before it: by hand on what they give, to the last digit.
  const steps = await pw.fitSteps([pw.snv(), pw.pca({ numComponents: 4 })], cal);
  const scores = await steps.transform(cal);
  const behind = await pw.pipeline(pw.oneClassSvm(settings[0])).fit(scores);
  within("behind snv() and pca() it is the boundary around their scores", apart((await behind.predict(scores)).scores, all.scores), 1e-12);
  check("a second fit gives the same", same(await (await make(settings[0]).fit(cal)).predict(cal), all));
  const some = [2, 7, 12, 30];
  const few = await fitted.predict(cal.take(some));
  check("a row's result does not depend on the rows beside it", some.every((i, k) => few.scores[k] === all.scores[i] && few.labels[k] === all.labels[i]));
  const moved = await make(settings[0]).fit(new pw.Dataset({ ...cal, y: cal.y.map((v) => v * 3 + 1) }));
  check("other reference values change nothing", same(await moved.predict(cal), all));

  for (const options of settings) {
    const file = JSON.stringify(pw.recipe({ study: cal, window: [cal.axis[0], cal.axis[cal.cols - 1]], template: make(options) }));
    const opened = pw.openRecipe(file);
    check(`a recipe, saved and opened, gives the same (${named(options)})`, JSON.stringify(opened.recipe) === file && JSON.stringify(opened.template.steps.at(-1)) === JSON.stringify(pw.oneClassSvm(options)) && same(await (await opened.template.fit(cal)).predict(test), await (await make(options).fit(cal)).predict(test)));
  }

  const given = new pw.Dataset({ ...cal, X: Float64Array.from(cal.X) });
  const coming = make(settings[0]).fit(given);
  given.X.fill(1);
  check("the data changed right after the call do not reach the fit", same(await (await coming).predict(cal), all));

  const gap = new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v, i) => (i === 3 * test.cols + 1 ? NaN : v)) });
  const apartFrom = await fitted.predict(gap, { onError: "row" });
  const whole = await fitted.predict(test);
  check('onError: "row": the sample with a gap is named, the others as without it', apartFrom.failed.length === 1 && apartFrom.failed[0].id === test.ids[3] && apartFrom.labels[3] === null && whole.scores.every((v, i) => i === 3 || v === apartFrom.scores[i]), JSON.stringify(apartFrom.failed));
  const noGap = await refusal(() => make(settings[0]).fit(gap));
  check("a missing value is refused, and the sample named", noGap.startsWith("NON_FINITE") && noGap.includes(test.ids[3]), noGap);

  // What scores predicted values does not take it, and says why.
  const foldIds = cal.ids.map((_, i) => i % 4);
  const template = make(settings[0]);
  const routes = {
    "crossValidate()": () => pw.crossValidate(template, cal, { foldIds }),
    "crossValidate() with splits": () => pw.crossValidate(template, cal, { splits: [{ trainIndices: [0, 1, 2, 3, 4, 5], testIndices: [6, 7] }] }),
    "gridSearch()": () => pw.gridSearch(({ nu }) => pw.pipeline(pw.oneClassSvm({ nu })), { nu: [0.1, 0.2] }, cal, { foldIds }),
    "permutationTest()": () => pw.permutationTest(template, cal, { numPermutations: 3, cv: { foldIds } }),
    "nestedValidate()": () => pw.nestedValidate((train, inner) => pw.gridSearch(() => template, { k: [0] }, train, inner), cal, { foldIds }),
    "splitConformal()": () => pw.splitConformal(template).fit(cal),
    "predictionEnsemble()": () => pw.predictionEnsemble([template, pw.pipeline(pw.mlr())]).fit(cal),
    "featureUnion()": () => pw.featureUnion([["a", pw.oneClassSvm()]]),
    "preprocess()": () => pw.preprocess(cal, [pw.oneClassSvm()]),
    "evaluate()": async () => pw.evaluate(cal, await fitted.predict(cal)),
  };
  for (const [route, run] of Object.entries(routes)) {
    const said = await refusal(run);
    const why = /^(crossV|gridS|permut)/.test(route) ? /only says whether a sample is inside its boundary/ : /^splitC/.test(route) ? /OneClassSVM predicts none/ : /./;
    check(`${route} refuses it`, /^[A-Z_]+[ :]/.test(said) && !said.startsWith("no error") && !/is not a function|undefined/.test(said) && why.test(said), said);
    console.log(`           ${said.slice(0, 170)}`);
  }
}

console.log("\nWhat the Library and README say of it on beer\n");
{
  const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, { method: "venetian", folds: 5 });
  const rows = (keep) => cal.take(foldIds.flatMap((fold, i) => (keep(fold) ? [i] : [])));
  const outside = ({ labels }) => labels.filter((label) => label === -1).length;
  /** How many calibration samples are outside when they make the boundary, and when they are left out. */
  const counted = async (make) => {
    let left = 0;
    for (const fold of new Set(foldIds)) left += outside(await (await make().fit(rows((f) => f !== fold))).predict(rows((f) => f === fold)));
    return [outside(await (await make().fit(cal)).predict(cal)), left];
  };
  const on = (numComponents, options) => () => pw.pipeline(pw.snv(), ...(numComponents ? [pw.pca({ numComponents })] : []), pw.oneClassSvm(options));
  const auto = (await on(4, {})().fit(cal)).details.fittedKernelScale;
  const said = [await counted(on(4, {})), await counted(on(4, { kernelScale: 3 * auto })), (await counted(on(0, {})))[1]];
  // How many of its own samples are outside depends on where the solver stops; how many of those left out does not.
  const spread = [];
  for (const kernelScale of ["auto", 3 * auto]) {
    const own = [];
    for (const tolerance of [1e-3, 1e-8]) for (const data of reordered(cal, 6)) own.push(outside(await (await on(4, { kernelScale, tolerance })().fit(data)).predict(cal)));
    spread.push(own);
  }
  check(`in other orders of the samples and at a finer tolerance ${range(spread[0])} of 40 are outside, and ${range(spread[1])} three times as wide`, range(spread[0]) === "4 to 9" && range(spread[1]) === "1 to 3", JSON.stringify(spread));
  const finest = [await counted(on(4, { tolerance: 1e-8 })), await counted(on(4, { tolerance: 1e-8, kernelScale: 3 * auto }))].map(([, left]) => left);
  check("... and of those left out 7 and 3 again", String(finest) === "7,3", String(finest));
  // The score levels off at 1: samples some and very many standard deviations out in every score.
  const ownScores = await (await pw.fitSteps([pw.snv(), pw.pca({ numComponents: 4 })], cal)).transform(cal);
  const sd = [0, 1, 2, 3].map((j) => Math.sqrt(column(ownScores.X, 4, j).reduce((sum, v) => sum + v * v, 0) / (cal.rows - 1)));
  const far = (await (await pw.pipeline(pw.oneClassSvm()).fit(ownScores)).predict(new pw.Dataset({ ...ownScores.take([0, 1]), X: Float64Array.from([...sd.map((v) => 5 * v), ...sd.map((v) => 1000 * v)]) }))).scores;
  check(`the score of a sample 5 SD out is that of one 1000 SD out (${far.map((v) => v.toFixed(6))})`, far.every((v) => Math.abs(v - 1) < 1e-6), String(far));
  check("on 4 scores 7 of 40 are outside, and 7 when left out; three times as wide 2 and 3; on whole spectra 30 when left out", JSON.stringify(said) === "[[7,7],[2,3],30]", JSON.stringify(said));
  // A band that no calibration sample has.
  const strange = new pw.Dataset({ ...test, X: test.X.map((v, i) => v + 0.05 * Math.exp(-(((i % test.cols) - 300) ** 2) / 225)) });
  const pls = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
  const beyond = async (d) => (({ rows: all, limits }) => all.filter(({ q }) => q > limits.q).length)(await pls.diagnostics(d));
  const boundary = await on(4, { kernelScale: 3 * auto })().fit(cal);
  const [q, qStrange, own, ownStrange] = [await beyond(test), await beyond(strange), outside(await boundary.predict(test)), outside(await boundary.predict(strange))];
  check(`a foreign band stays inside the boundary (${own} and with it ${ownStrange} of ${test.rows} outside) where Q finds it (${q} and ${qStrange})`, own === 0 && ownStrange === 0 && qStrange > 2 * q, `${q} ${qStrange} ${own} ${ownStrange}`);
}

console.log("\nOneClassSVM: what is said\n");
{
  const cut = await pw.pipeline(pw.oneClassSvm({ nu: 0.5, maxIterations: 2 })).fit(cal);
  check("too few steps: the last one is kept, said so", !cut.details.converged && /stopped at its limit of 2 steps/.test(cut.warnings[0]) && !/boxConstraint/.test(cut.warnings[0]), cut.warnings.join(" "));
  // Centred data and a straight boundary: the mean is 0, so the best distance is 0, and what is found is noise.
  for (const [what, steps, options] of [["autoscaled spectra", [], { kernel: "linear" }], ["scores", [pw.pca({ numComponents: 4 })], { kernel: "linear", nu: 0.2, scale: false }], ["scores, degree 1", [pw.pca({ numComponents: 4 })], { kernel: "polynomial", degree: 1, coef0: 0 }]]) {
    const noise = await pw.pipeline(...steps, pw.oneClassSvm(options)).fit(cal);
    check(`a ${options.kernel} kernel on ${what}: no boundary is found, said so`, noise.details.converged && Math.abs(noise.details.rho) < 1e-3 && noise.warnings.length === 1 && /^No boundary was found: its distance rho is /.test(noise.warnings[0]) && noise.warnings[0].includes('use kernel: "rbf"'), noise.warnings.join(" "));
  }
  const quiet = [];
  for (const options of [{}, { nu: 0.5 }, { kernel: "linear", scale: false }, { kernel: "polynomial" }]) quiet.push(...(await pw.pipeline(pw.oneClassSvm(options)).fit(cal)).warnings);
  check("... and nothing where there is one", quiet.length === 0, quiet.join(" "));

  const verdict = await (await pw.pipeline(pw.oneClassSvm()).fit(cal)).predict(test);
  const with1 = (name) => new pw.Dataset({ ...test, classes: test.ids.map((_, i) => name(i)) });
  for (const [what, data, code] of [["without classes", test, "NO_CLASSES"], ["with names", with1(() => "good"), "INVALID_LABELS"], ['with "1" and "-1"', with1((i) => (i % 2 ? "1" : "-1")), "INVALID_LABELS"]]) {
    const said = await refusal(() => pw.evaluate(data, verdict));
    check(`evaluate() of its predictions, samples ${what}: asks for the numbers 1 and -1`, said.startsWith(`${code}: `) && said.includes("the classes 1 (belongs inside) and -1, as numbers"), said);
  }
  const counted = await pw.evaluate(with1((i) => (i % 2 ? 1 : -1)), verdict);
  check("... and counts with them", counted.accuracy === verdict.labels.filter((label, i) => label === (i % 2 ? 1 : -1)).length / test.rows, String(counted.accuracy));
  const drawn = await refusal(() => pw.randomSearch(({ nu }) => pw.pipeline(pw.oneClassSvm({ nu })), { nu: [0.1, 0.2] }, cal, { method: "venetian", folds: 5 }));
  check("randomSearch() refuses it by its own name", drawn.includes("randomSearch()") && /only says whether a sample is inside its boundary/.test(drawn), drawn);

  const huge = await refusal(() => pw.pipeline(pw.oneClassSvm({ kernel: "linear", scale: false })).fit(new pw.Dataset({ ...cal, X: cal.X.map((v) => v * 1e200) })));
  check("spectra beyond the range of numbers are refused", huge.startsWith("FIT_FAILED patworks:outliers:NumericalRange"), huge);
  const alone = await refusal(() => pw.pipeline(pw.oneClassSvm()).fit(cal.take([0])));
  check("one sample is refused", alone.startsWith("TOO_FEW_ROWS patworks:outliers:TooFewSamples"), alone);
  const width = await refusal(() => pw.oneClassSvm({ kernelScale: 0 }));
  check("kernelScale 0: refused, patworks:outliers:KernelScale", width.startsWith("INVALID_OPTION patworks:outliers:KernelScale: "), width);
  for (const options of [{ nu: 0 }, { nu: 1.1 }, { kernel: "gauss" }, { degree: 0 }, { coef0: NaN }, { scale: "yes" }, { tolerance: -1 }, { maxIterations: 1.5 }, { cacheSizeMB: 0 }, { boxConstraint: 1 }]) {
    const said = await refusal(() => pw.oneClassSvm(options));
    check(`oneClassSvm(${named(options)}) is refused by the option's name`, said.startsWith("INVALID_OPTION") && said.includes(Object.keys(options)[0]), said);
  }
  const fitted = await pw.pipeline(pw.oneClassSvm()).fit(cal);
  const other = await refusal(() => fitted.predict(datasetOf(upstream.spectra.X, upstream.spectra.y, upstream.spectra.axis)));
  check("spectra of another width are refused", other.startsWith("AXIS_MISMATCH"), other);
  fitted.dispose();
  const gone = await Promise.all([() => fitted.predict(cal), () => fitted.decisionFunction(cal)].map(refusal));
  check("dispose() ends it", gone.every((said) => said.startsWith("STALE_HANDLE")), gone.join(" / "));
}

console.log("\nBehind the steps that fill gaps, read columns and compute features, with several responses, explained and drawn\n");
{
  // 27 spectra of 30 variables: three bands that move with the temperature, three instruments with an offset each, a path length.
  const [rows, cols] = [27, 30];
  const list = (count, value) => Array.from({ length: count }, (_, i) => value(i));
  const amounts = (i) => [1, 2, 3].map((k) => 0.6 + 0.35 * Math.sin(1.3 * (i + 1) * k + 0.7 * k));
  const spectrum = (c, t, offset = 0) => list(cols, (j) => c.reduce((sum, v, k) => sum + v * Math.exp(-(((j / (cols - 1) - 0.2 - 0.3 * k - 0.001 * (t - 40)) / (0.12 + 0.0004 * (t - 40))) ** 2)), offset));
  const temperature = list(rows, (i) => 20 + ((i * 11) % 41));
  const path = list(rows, (i) => 0.8 + 0.05 * ((i * 7) % 9));
  const data = new pw.Dataset({
    ...datasetOf(list(rows, (i) => spectrum(amounts(i), temperature[i], 0.1 * ((i >> 1) % 3)).map((v) => v * path[i])), list(rows, (i) => amounts(i)[0]), list(cols, (j) => 1000 + 10 * j)),
    responseName: "Moisture", classes: list(rows, (i) => (amounts(i)[0] > 0.75 ? "high" : amounts(i)[0] > 0.45 ? "medium" : "low")), className: "Level",
    samples: [{ name: "Temperature", values: temperature }, { name: "Path length", values: path }, { name: "Instrument", values: list(rows, (i) => "ABC"[(i >> 1) % 3]) }],
  });
  const gapped = new pw.Dataset({ ...data, X: data.X.map((v, k) => (Math.floor(k / cols) % 4 === 1 && (k % cols) % 10 === 3 ? NaN : v)) });
  const turns = list(9, (i) => [Math.floor(i / 3), [20, 40, 60][i % 3]]);
  const design = new pw.Dataset({ ...datasetOf(turns.map(([i, t]) => spectrum(amounts(i), t)), turns.map(() => NaN), data.axis), samples: [{ name: "Temperature", values: turns.map(([, t]) => t) }, { name: "SampleID", values: turns.map(([i]) => i) }] });
  const before = {
    "pcaImputerStep()": [pw.pcaImputerStep({ numComponents: 2 }), gapped],
    "loadingSpaceStandardizationStep()": [pw.loadingSpaceStandardizationStep({ xExternal: design })],
    "metadataFunctionStep()": [pw.metadataFunctionStep({ func: "divideByReference", metadataFields: { reference: "Path length" } })],
    "groupCenterStep({ groupField })": [pw.groupCenterStep({ groupField: "Instrument" })],
    "robustPca()": [pw.robustPca({ numComponents: 3 })],
    "kernelPca()": [pw.kernelPca({ numComponents: 3 })],
    "sparsePca()": [pw.sparsePca({ numComponents: 3 })],
    "rotatedPca()": [pw.rotatedPca({ numComponents: 3 })],
  };
  const machines = { "svr()": pw.svr({ boxConstraint: 10 }), "svmda()": pw.svmda({ probability: true }), "oneClassSvm()": pw.oneClassSvm({ nu: 0.2 }) };
  const said = (p) => JSON.stringify([p.ids, Array.from(p.values ?? []), p.labels ?? null, Array.from(p.scores ?? p.decision ?? []), Array.from(p.probabilities ?? [])]);
  const foldIds = list(rows, (i) => i % 3);
  const part = (d, test) => d.take(list(rows, (i) => i).filter((i) => test(foldIds[i])));
  const several = (d) => {
    const { y, responseName: _, responseUnit: __, ...rest } = d;
    return new pw.Dataset({ ...rest, Y: Float64Array.from({ length: 2 * y.length }, (_, k) => (1 + (k % 2)) * y[k >> 1]), responseNames: ["Moisture", "Double"] });
  };
  for (const [name, [step, d = data]] of Object.entries(before)) {
    const wrong = [];
    for (const [machine, model] of Object.entries(machines)) {
      const byHand = async (train, test) => {
        const alone = await pw.fitSteps([step], train);
        return (await pw.pipeline(model).fit(alone.transformed)).predict(await alone.transform(test));
      };
      const fitted = await pw.pipeline(step, model).fit(d);
      if (said(await fitted.predict(d.take([4, 9, 14]))) !== said(await byHand(d, d.take([4, 9, 14])))) wrong.push(`${machine} predicts something else`);
      if (JSON.stringify(fitted.stepDetails.map(({ op }) => op)) !== JSON.stringify(step.op === "GroupCenter" && !fitted.stepDetails.length ? [] : [step.op]) || !fitted.features.length) wrong.push(`${machine} does not tell what its steps learned`);
      if (machine === "oneClassSvm()") {
        if (said(await (await pw.pipeline(step, model).fit(several(d))).predict(several(d))) !== said(await fitted.predict(d))) wrong.push(`${machine} gives something else with two responses`);
        continue;
      }
      const cv = await pw.crossValidate(pw.pipeline(step, model), d, { foldIds });
      const [held, own] = [await byHand(part(d, (f) => f !== 1), part(d, (f) => f === 1)), cv.predictions];
      const at = list(rows, (i) => i).filter((i) => foldIds[i] === 1);
      if (JSON.stringify(at.map((i) => (own.values ?? own.labels)[i])) !== JSON.stringify(Array.from(held.values ?? held.labels))) wrong.push(`${machine} in crossValidate()`);
    }
    check(`${name} before each of the three: as the step alone and the machine behind it, in a fold too`, !wrong.length, wrong.join("; "));
  }

  // Several responses: a machine for each (SVMFamilyTest.m, svrFitsOneModelPerResponse; check_responses.mjs holds every method and route to the bit).
  const two = several(data);
  const each = await pw.pipeline(pw.svr()).fit(two);
  check("svr() fits a machine for each of several responses: the first is that of the response alone", String((await each.predict(two)).response("Moisture").values) === String((await (await pw.pipeline(pw.svr()).fit(data)).predict(data)).values) && each.details.perResponse.map(({ response }) => response).join() === "Moisture,Double");
  const looks = await refusal(async () => (await pw.pipeline(pw.svr()).fit(data)).diagnostics(two));
  check("... of a machine of one, diagnostics() of samples with two is refused by that name", looks.startsWith("SEVERAL_RESPONSES"), looks);
  const beside = await (await pw.pipeline(pw.svmda()).fit(two)).diagnostics(two);
  check("svmda() learns none: the same with two", String(beside.labels) === String((await (await pw.pipeline(pw.svmda()).fit(data)).diagnostics(data)).labels));

  // Both kinds of warning in one run: a row that a step knows too little of, and a solver that stopped too early. Each comes once.
  const hot = data.withSamples([{ name: "Temperature", values: temperature.map((t, i) => (i === 4 ? 75 : t)) }], { replace: true });
  const warm = pw.loadingSpaceStandardizationStep({ xExternal: design, extrapolation: "warn" });
  const cut = pw.pipeline(warm, pw.svr({ kernel: "linear", boxConstraint: 1000, maxIterations: 5 }));
  const plain = pw.pipeline(pw.pls({ components: 2 }));
  const inFold = "Cross-validation fold 2 of 3: 1 spectrum has ";
  const all = "In cross-validation folds 1, 2 and 3 of 3 the solver stopped";
  const both = {
    "crossValidate()": [() => pw.crossValidate(cut, hot, { foldIds }), [inFold, all]],
    "crossValidate() of svmda()": [() => pw.crossValidate(pw.pipeline(warm, pw.svmda({ maxIterations: 1, tolerance: 1e-9 })), hot, { foldIds }), [inFold, all]],
    "gridSearch()": [() => pw.gridSearch(() => cut, { k: [0] }, hot, { foldIds }), [`Candidate 0: ${inFold}`, `Candidate 0: ${all}`, "In the refit on all rows the solver stopped"]],
    "nestedValidate()": [() => pw.nestedValidate((train, inner) => pw.gridSearch(() => cut, { k: [0] }, train, inner), hot, { foldIds }), ["In outer fold 1 of 3 the", "Outer fold 2 of 3: 1 spectrum has ", "In outer fold 2 of 3 the", "In outer fold 3 of 3 the"]],
    "permutationTest()": [() => pw.permutationTest(cut, hot, { numPermutations: 2, cv: { foldIds } }), [inFold, all, "With the reference values shuffled, 2 times: the solver stopped"]],
    "splitConformal()": [() => pw.splitConformal(cut, { coverage: 0.8 }).fitCalibration(hot.take(list(20, (i) => i)), hot.take(list(7, (i) => 20 + i))), ["The proper-training rows: 1 spectrum has ", "In the fit on the proper-training rows the solver stopped"]],
    "predictionEnsemble()": [() => pw.predictionEnsemble([plain, cut]).fit(hot), ["Member 2: 1 spectrum has ", "In member 2 the solver stopped"]],
    "predictionEnsemble(), its weights": [() => pw.predictionEnsemble([plain, cut], { cvWeighting: true, numWeightFolds: 2 }).fit(hot), ["Member 2: 1 spectrum has ", "In member 2 the solver stopped", /^Weight of member 2: Cross-validation fold [12] of 2: 1 spectrum has /, "Weight of member 2: In cross-validation folds 1 and 2 of 2 the solver stopped"]],
  };
  for (const [route, [run, texts]] of Object.entries(both)) {
    const { warnings } = await run();
    check(`${route}: the row outside the design and the solver that stopped, each once`, warnings.length === texts.length && texts.every((text, k) => (typeof text === "string" ? warnings[k].startsWith(text) : text.test(warnings[k]))), warnings.map((text) => text.slice(0, 90)).join(" | "));
  }
  for (const [machine, model] of Object.entries({ ...machines, "svmda()": pw.svmda() })) {
    const fitted = await pw.pipeline(warm, model).fit(data);
    const answers = [await fitted.predict(hot), ...(machine === "oneClassSvm()" ? [await fitted.decisionFunction(hot)] : [await fitted.diagnostics(hot)])];
    const quiet = await fitted.predict(data);
    check(`${machine}: what a step says of a new row comes with its prediction, and nothing of rows in the range`, answers.every(({ warnings }) => warnings?.length === 1 && warnings[0].includes("r4;")) && !("warnings" in quiet), JSON.stringify(answers.map(({ warnings }) => warnings)));
  }

  // Explained: the labels of the boundary as the numbers they are (PATworks), against references that say so.
  const boundary = await pw.pipeline(machines["oneClassSvm()"]).fit(data);
  const { labels } = await boundary.predict(data);
  const gateway = await pw.predictionGateway(boundary);
  check("predictionGateway() of oneClassSvm() gives its labels, 1 and -1, as numbers", String((await gateway.predict(data)).values) === String(labels) && gateway.outputKind === "response" && new Set(labels).size === 2, String(labels));
  const thirds = [0, 1, 2].map((k) => list(10, (j) => 10 * k + j));
  const needed = await pw.permutationImportance(boundary, data, { reference: labels, variableGroups: thirds, numRepeats: 2 });
  check("permutationImportance() scores them against reference: no error as they are", needed.baselineScore === 0 && needed.meanImportance.some((v) => v > 0), String(needed.meanImportance));
  const bare = await refusal(() => pw.permutationImportance(boundary, data, { variableGroups: thirds }));
  check("... and not against the reference values of the data, which mean something else", bare.startsWith("INVALID_OPTION patworks:explain:Response: ") && /give in reference what it should be, 1 or -1 for each row/.test(bare), bare);
  const asLabels = await refusal(() => pw.predictionGateway(boundary, { predictionType: "labels" }));
  check("... predictionType: \"labels\" is for classifiers, as in PATworks, and says what to do", asLabels.startsWith("UNSUPPORTED_MODEL patworks:explain:ClassificationRequired: ") && /leave out predictionType/.test(asLabels), asLabels);
  const classed = await pw.pipeline(machines["svmda()"]).fit(data);
  const { decision, decisionColumns } = await classed.predict(data);
  const place = classed.classes.indexOf("low");
  const score = (await (await pw.predictionGateway(classed, { classLabel: "low" })).predict(data)).values;
  check("predictionGateway() of svmda() gives the score that PATworks' predict gives second, not the probability", String(score) === String(column(decision, decisionColumns, place)));

  // Drawn: what the figures can take, and why not.
  const curve = await pw.pipeline(machines["svr()"]).fit(data);
  const figure = await pw.plots.predicted(curve, data);
  const { rmse } = await pw.evaluate(data, await curve.predict(data));
  check("pw.plots.predicted() draws svr(), with its error", Math.abs(figure.info.metrics[0].rmse - rmse) < 1e-12 && /SVR/.test(figure.figure ? JSON.stringify([figure.title, figure.subtitle]) : ""), JSON.stringify([figure.title, figure.subtitle, figure.info.metrics]));
  for (const [machine, model, what] of [["SVMDA", classed, "predicts classes. plots.confusion() shows"], ["OneClassSVM", boundary, "predicts whether a sample belongs"]]) {
    const no = await refusal(() => pw.plots.predicted(model, data));
    check(`... ${machine} predicts no numbers to draw, said so`, no.startsWith("UNSUPPORTED_MODEL: ") && no.includes(`${machine} ${what}`), no);
  }
  for (const [machine, model] of [["SVR", curve], ["SVMDA", classed], ["OneClassSVM", boundary]]) {
    const no = await refusal(() => pw.plots.scores(model, data));
    check(`pw.plots.scores() of ${machine}: refused, it has none`, no.startsWith("UNSUPPORTED_MODEL") && no.includes(`${machine} has none`), no);
  }
}

console.log("\nThe texts give what was found above\n");
{
  const texts = Object.fromEntries(["docs/library/svm.md", "README.md", "docs/SCRIPT_RECIPES.md", "web/patworks.js"].map((path) => [path, readFileSync(new URL(path, root), "utf8").replace(/\s+(?:\* )?/g, " ")]));
  const held = {
    "docs/library/svm.md": [
      "4 to 9 of the 40 calibration samples of beer were outside, not 2", "three times as wide, 1 to 3 and 3", "named 13 or 14 of 20 test samples", "for up to two test samples the most probable class was not their label",
      "with the rbf kernel it levels off at 1", "in the order of fitted.classes (capitals before small letters", "at a small price more than one boundary can be best, and a sample near it can get another label",
      "Where the classes overlap more than it allows there is no margin", '"linear" finds none where the data are centred', '"nu" limits the share of such samples', "in a cross-validation or search too",
    ],
    "README.md": ["4 to 9 of 40 on beer", "the best margin of the nu form is 0", "finds no boundary on centred data"],
    "docs/SCRIPT_RECIPES.md": ["with `tolerance: 1e-8` the winner names 13 of 20"],
    "web/patworks.js": ["at most this share of the samples of two classes may lie there, and at least this share draws the boundary"],
  };
  for (const [path, phrases] of Object.entries(held)) {
    const missing = phrases.filter((phrase) => !texts[path].includes(phrase));
    check(`${path}: ${phrases.length} of ${phrases.length} statements`, !missing.length, missing.join(" | "));
  }
}

finish("Support vector machine checks passed.");
