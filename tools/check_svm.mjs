#!/usr/bin/env node
// The support vector machines (pw.svr(); crates/patworks-core/src/svm in the
// engine's third module, web/svm.js) through the public API.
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
// crates/patworks-core/tests/svm.rs. Then what every model of a pipeline must
// do (tools/family_checks.mjs), and what is said when a fit is no use.

import { readFileSync } from "node:fs";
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
  const cut = await pw.pipeline(pw.svr({ maxIterations: 3 })).fit(cal);
  check("too few steps: the last one is kept, said so", !cut.details.converged && cut.details.convergence.stopReason === "iteration-limit" && /stopped at its limit of 3 steps/.test(cut.warnings[0]), cut.warnings.join(" "));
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

finish("Support vector machine checks passed.");
