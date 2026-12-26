#!/usr/bin/env node
// The support vector machines (pw.svr(), pw.oneClassSvm(); crates/patworks-core/src/svm in the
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
  // What the Library says of beer: the lower RMSECV, and the higher error on the test samples.
  const folds = { method: "venetian", folds: 5 };
  const errorOf = async (...steps) => (await pw.evaluate(test, await (await pw.pipeline(pw.snv(), ...steps).fit(cal)).predict(test))).rmse;
  const { rmsecv, bestComponents } = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 10 })), cal, folds);
  const machine = [pw.pca({ numComponents: 6 }), pw.svr({ boxConstraint: 100 })];
  const [inside, kept] = [(await pw.crossValidate(pw.pipeline(pw.snv(), ...machine), cal, folds)).rmse / Math.min(...rmsecv), (await errorOf(...machine)) / (await errorOf(pw.pls({ components: bestComponents })))];
  check(`on 6 scores of beer its RMSECV is about a tenth lower than that of PLS (${inside.toFixed(2)} times), its error on the test samples a tenth higher (${kept.toFixed(2)} times)`, Math.abs(inside - 0.89) < 0.01 && Math.abs(kept - 1.13) < 0.01);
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

finish("Support vector machine checks passed.");
