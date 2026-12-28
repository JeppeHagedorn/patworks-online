#!/usr/bin/env node
// The regressors of wave 12 (web/regression.js and the engine's third module)
// through the public API.
//
//   node tools/check_regression.mjs
//
// pw.gaussianProcess() (gaussian_process.rs): its numbers against what
// PATworks' own tests state (regression_patworks.json,
// tools/extract_regression_fixtures.py; their tolerances) and against
// calculations of our own in NumPy, SciPy and 60-digit arithmetic
// (regression_reference.json, tools/make_regression_reference.py). The limits
// and what was observed are in crates/patworks-core/tests/regression.rs, which
// compares the same numbers in Rust, and the gradient too. Then what every
// model of a pipeline must do (tools/family_checks.mjs), and what is said when
// something is off.
//
// pw.consistencyRegressor() (consistency.rs) and pw.pairedBarlowRegressor()
// (paired_barlow.rs), models of two datasets and no steps of a pipeline:
// PATworks' own tests of them, and NumPy's solution of the same least-squares
// problems and the same descent, from the same two files.
//
// pw.bayesianCLS() (bayesian_cls.rs), a function: PATworks' own tests of it;
// posteriors that need no sampling and the same sampler written again with
// NumPy (bayesian_cls_reference.json, tools/make_bayesian_cls_reference.py).

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, model } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}regression_patworks.json`);
const reference = json(`${fixtures}regression_reference.json`);
const posteriors = json(`${fixtures}bayesian_cls_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const [cal, test] = [beer.role("calibration"), beer.role("test")];
const datasetOf = (X, y = X.map(() => NaN), axis = X[0].map((_, j) => j)) =>
  new pw.Dataset({ name: "small", axis: Float64Array.from(axis), axisName: "variable", axisUnit: "index", X: Float64Array.from(X.flat()), y: Float64Array.from(y), ids: X.map((_, i) => `r${i}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i) });
const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const relative = (a, b) => Math.abs(a / b - 1);
const largest = (v) => v.reduce((m, x) => Math.max(m, x), -Infinity);
const KERNELS = ["squaredexponential", "matern32", "matern52"];

// ---------------------------------------------------------- GaussianProcess

{
  const gp = (options) => pw.pipeline(pw.gaussianProcess(options));
  const { interpolates, density, search, interval, score, spectra } = upstream.gaussianProcess;
  console.log(`\nGaussianProcess: PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
  for (const kernel of KERNELS) {
    const { X, y, between, far, options, expect } = interpolates;
    const fitted = await gp({ ...options, kernel }).fit(datasetOf(X, y));
    const own = await fitted.predictInterval(datasetOf(X));
    within(`${kernel}: goes through data without noise`, apart(own.values, y), expect.tol);
    const middle = await fitted.predictInterval(datasetOf(between));
    check(`${kernel}: the SD is small at the data and larger between`, own.sd.every((v) => v < expect.sdBelow) && middle.sd.every((v) => v > largest(own.sd)));
    const away = await fitted.predictInterval(datasetOf(far));
    within(`${kernel}: far away the prediction is the mean of the calibration`, apart(away.values, [expect.far]), expect.farTol);
    within(`${kernel}: ... and the SD that of signal and noise (relative)`, relative(away.sd[0], expect.sdFar), expect.sdFarRel);
    const latent = await fitted.predictInterval(datasetOf(X), { includeNoise: false });
    check(`${kernel}: without the noise the SD is no larger`, latent.sd.every((v, i) => v <= own.sd[i] + 1e-15) && latent.includeNoise === false);
  }
  {
    const { X, y, new: fresh, options, expect } = density;
    const fitted = await gp(options).fit(datasetOf(X, y));
    const { logMarginalLikelihood, signalSD, noiseSD, optimization, converged } = fitted.details;
    within("the log marginal likelihood is the density of the response (relative)", relative(logMarginalLikelihood, expect.logMarginalLikelihood), expect.likelihoodRel);
    within("signalSD and noiseSD are in the unit of the response (relative)", Math.max(relative(signalSD, expect.signalSD), relative(noiseSD, expect.noiseSD)), expect.sdRel);
    within("predictions = the formula of the conditional mean", apart((await fitted.predict(datasetOf(fresh))).values, expect.predictions), expect.predictionsTol);
    check("optimize: false searches nothing", optimization.length === 0 && converged);
  }
  {
    const { X, y, expect } = search;
    const data = datasetOf(X, y);
    const [fixed, tuned, ard] = [await gp({ optimize: false }).fit(data), await gp().fit(data), await gp({ ARD: true, Kernel: "Matern52" }).fit(data)];
    check("the search improves the likelihood", tuned.details.logMarginalLikelihood >= fixed.details.logMarginalLikelihood, `${tuned.details.logMarginalLikelihood} < ${fixed.details.logMarginalLikelihood}`);
    check(`... from ${expect.searches} starts, with the noise SD above its limit`, tuned.details.optimization.length === expect.searches && tuned.details.noiseSD >= expect.noiseAtLeast);
    check("ard: true (or ARD) gives a length scale for each variable, and predicts well", ard.details.lengthScale.length === 2 && (await ard.diagnostics(data)).metrics.r2 > expect.r2Above);
  }
  {
    const { X, y, new: fresh, coverage, expect } = interval;
    const fitted = await gp().fit(datasetOf(X, y));
    const found = await fitted.predictInterval(datasetOf(fresh), { coverage });
    within("the quantile of a 90 % interval (relative)", relative(found.quantile, expect.quantile), expect.rel);
    within("the limits are that many SDs from the prediction (relative)", largest(found.sd.map((s, i) => Math.max(relative(found.upper[i] - found.values[i], expect.quantile * s), relative(found.values[i] - found.lower[i], expect.quantile * s)))), 1e-12);
    check("... whose values are those of predict(), with the ids", apart(found.values, (await fitted.predict(datasetOf(fresh))).values) === 0 && found.ids.join() === "r0,r1,r2,r3,r4" && found.coverage === 0.9);
  }
  {
    const { X, y, options, expect } = score;
    const data = datasetOf(X, y);
    const fitted = await gp(options).fit(data);
    const { values } = await fitted.predict(data);
    const mean = y.reduce((a, b) => a + b) / y.length;
    const r2 = 1 - y.reduce((sum, v, i) => sum + (v - values[i]) ** 2, 0) / y.reduce((sum, v) => sum + (v - mean) ** 2, 0);
    const found = await fitted.diagnostics(data);
    within("the R2 of diagnostics() on a response of 8 rows", Math.abs(found.metrics.r2 - r2), expect.tol);
    check("... its residuals are reference - prediction, squared, and over the SD", found.residuals.every((e, i) => e === y[i] - values[i] && found.squaredResiduals[i] === e * e && found.standardizedResiduals[i] === e / found.predictionSD[i]));
  }
  {
    const data = datasetOf(spectra.X, spectra.y, spectra.axis);
    const template = pw.pipeline(pw.meanCenter(), pw.gaussianProcess({ ard: true, numRestarts: 0 }));
    const cv = await pw.crossValidate(template, data, { foldIds: spectra.y.map((_, i) => i % 4) });
    check("in a pipeline after meanCenter(), cross-validated in 4 folds", Number.isFinite(cv.rmse) && cv.rmse < 0.5, String(cv.rmse));
    const three = { ...data, axis: data.axis.slice(0, 2), X: Float64Array.from(spectra.X.flatMap((row) => row.slice(0, 2))) };
    const [axis, noise, two, counts, missing] = [
      await refusal(async () => (await template.fit(data)).predict(new pw.Dataset(three))),
      await refusal(() => pw.gaussianProcess({ noiseSD: -1 })),
      await refusal(() => pw.gaussianProcess({ lengthScale: [1, 2] })),
      await refusal(() => gp({ ard: true, lengthScale: [1, 2] }).fit(data)),
      await refusal(() => template.fit(datasetOf(spectra.X))),
    ];
    check("spectra of another length are refused", axis.startsWith("AXIS_MISMATCH"), axis);
    const id = "INVALID_OPTION patworks:regression:InvalidHyperparameter: ";
    check("a negative start is refused, by name and value", noise.startsWith(id) && /noiseSD.*got -1/.test(noise), noise);
    check("two length scales need ard: true", two.startsWith(id) && /ard: true/.test(two), two);
    check("... and one for each variable", counts.startsWith(id) && /one per variable \(8\)/.test(counts), counts);
    check("missing reference values are refused", missing.startsWith("NON_FINITE"), missing);
  }

  console.log("\nGaussianProcess: calculations of our own\n");
  const { data, fixed, search: searches } = reference.gaussianProcess;
  const given = (name) => (name === "beer" ? [cal, test] : [datasetOf(data[name].X, data[name].y), datasetOf(data[name].new)]);
  for (const c of fixed) {
    const [train, fresh] = given(c.data);
    const { kernel, ard, signalSD, noiseSD, scale } = c;
    const fitted = await gp({ kernel, ard, signalSD, noiseSD, scale, optimize: false, ...(c.given ? { lengthScale: c.given } : {}) }).fit(train);
    const [all, latent] = [await fitted.predictInterval(fresh), await fitted.predictInterval(fresh, { includeNoise: false })];
    within(`${c.data}, ${kernel}, ${ard ? "a length scale each" : c.given ? "one length scale" : "the median distance"}: predictions, SDs, likelihood`, Math.max(apart(all.values, c.predicted), apart(all.sd, c.sd), apart(latent.sd, c.sdLatent), Math.abs(fitted.details.logMarginalLikelihood - c.logMarginalLikelihood)), 1e-11);
  }
  for (const c of searches) {
    const [train] = given(c.data);
    const { details } = await gp({ kernel: c.kernel, ard: c.ard }).fit(train);
    const [ours, theirs] = [details.optimization, c.ends].map((ends) => Math.min(...ends.map(({ value }) => value)));
    const starts = details.optimization.every(({ start }, k) => apart(start, c.ends[k].start) < 1e-12);
    check(`${c.data}, ${c.kernel}${c.ard ? ", a length scale each" : ""}: from the same three starts the best end is no worse than SciPy's (${theirs.toFixed(6)})`, starts && ours <= theirs + 1e-8 && details.converged, `${ours}, same starts ${starts}`);
  }

  console.log("\nGaussianProcess: a process for each of several responses\n");
  {
    // GaussianProcessTest.m, multipleResponsesGetTheirOwnHyperparameters, on smoothData() of its form (NumPy's draws). check_responses.mjs holds every method and route to the bit.
    const twoOf = (d, second) => {
      const { y, responseName: _, responseUnit: __, ...rest } = d;
      return new pw.Dataset({ ...rest, Y: Float64Array.from({ length: 2 * d.rows }, (_, k) => (k % 2 ? second(k >> 1) : y[k >> 1])), responseNames: ["Acid", "Sugar"] });
    };
    const small = datasetOf(data.small.X, data.small.y);
    const both = twoOf(small, (i) => 10 * small.X[2 * i] - 3);
    const [together, alone] = [await gp({ numRestarts: 0 }).fit(both), await gp({ numRestarts: 0 }).fit(both.response("Sugar"))];
    const some = small.take([0, 1, 2]);
    within("multipleResponsesGetTheirOwnHyperparameters: the second is predicted as alone", apart((await together.predict(some)).response("Sugar").values, (await alone.predict(some)).values), 1e-10);
    const d = await together.diagnostics(both);
    check("... diagnostics() has a residual and an SD of each", d.standardizedResiduals.length === 2 * small.rows && d.predictionSD.length === 2 * small.rows && d.perResponse.length === 2 && d.perResponse[0].lengthScale[0] !== d.perResponse[1].lengthScale[0]);
    // Random starts: the first response has those it has alone, the second those that NumPy draws next.
    for (const c of searches) {
      const [train] = given(c.data);
      const { perResponse: [first, second] } = (await gp({ kernel: c.kernel, ard: c.ard, maxIterations: 1 }).fit(twoOf(train, (i) => Math.sin(i)))).details;
      const startsOf = (own) => own.optimization.slice(1).map(({ start }) => start).flat();
      within(`${c.data}, ${c.kernel}${c.ard ? ", a length scale each" : ""}: the random starts of both responses are NumPy's, one after the other`, Math.max(apart(startsOf(first), c.ends.slice(1).flatMap(({ start }) => start)), apart(startsOf(second), c.secondStarts.flat())), 1e-12);
    }
    const lacks = await together.diagnostics(new pw.Dataset({ ...both, Y: both.Y.map((v, k) => (k === 5 ? NaN : v)) }));
    check("diagnostics() of rows of which one lacks a reference: no metrics of that response, and those of the other", lacks.perResponse[1].metrics === null && lacks.perResponse[0].metrics.rmse === d.perResponse[0].metrics.rmse && Number.isNaN(lacks.residuals[5]) && Number.isNaN(lacks.squaredResiduals[2]));
  }

  const scores = given("scores")[0];
  // (Two responses: random starts would end elsewhere for the second.)
  await model("GaussianProcess", pw.gaussianProcess, { data: scores, settings: [{ numRestarts: 1 }, { ard: true, kernel: "matern32", numRestarts: 0 }, { optimize: false, lengthScale: 1, noiseSD: 0.5 }], twice: { numRestarts: 0 } });

  console.log("\nGaussianProcess: behind pca(), and what is said\n");
  {
    const fitted = await pw.pipeline(pw.snv(), pw.pca({ numComponents: 4 }), pw.gaussianProcess({ ard: true })).fit(cal);
    const { lower, upper } = await fitted.predictInterval(test);
    const inside = lower.filter((low, i) => test.y[i] >= low && test.y[i] <= upper[i]).length;
    check(`beer, 4 components of the spectra after SNV: ${inside} of the ${test.rows} test references lie in their 95 % interval`, inside >= 17, String(inside));
    check("... and nothing is off, so nothing is said", fitted.warnings.length === 0, fitted.warnings.join(" "));
    const report = await fitted.diagnostics(test);
    within("diagnostics() has the metrics of evaluate()", Math.abs(report.metrics.rmse - (await pw.evaluate(test, await fitted.predict(test))).rmse), 1e-14);
    const whole = await gp({ ard: true, optimize: true, numRestarts: 0, maxIterations: 3 }).fit(cal);
    check("a length scale for each of 926 variables from 40 samples: said to fit chance", whole.warnings.some((w) => /each of the 926 variables/.test(w)), whole.warnings.join(" "));
    const smooth = Array.from({ length: 10 }, (_, i) => Array.from({ length: 9 }, (_, j) => Math.sin(i / 3 + j) + (i * j) / 9));
    const ordered = (await gp({ ard: true, maxIterations: 10, numRestarts: 0 }).fit(datasetOf(smooth, smooth.map((_, i) => Math.sin((4 * i) / 9))))).warnings;
    check("... after what is said of the search, before what is said of the noise", ordered.length === 3 && [/^The search for/, /^ard: true/, /^The search took/].every((words, k) => words.test(ordered[k])), ordered.join(" | "));
    check("a search that ends at maxIterations says so", whole.details.converged === false && whole.warnings.some((w) => /still improved after 3 steps/.test(w)), whole.warnings.join(" "));
  }
  {
    const line = Array.from({ length: 12 }, (_, i) => [i / 11]);
    const exact = await gp().fit(datasetOf(line, line.map(([x]) => Math.sin(5 * x))));
    const free = (fitted) => fitted.warnings.some((w) => /free of error/.test(w));
    check("references without any noise: said that the SDs may be too small", free(exact), exact.warnings.join(" "));
    // The slope of the likelihood vanishes near no noise, so a search may end a little above minNoiseSD, with a model that passes through every sample all the same.
    const eight = datasetOf([[-0.35, -0.76, 2.46, 0.56], [-1.57, 0.3, 0.06, 0.16], [-0.25, -0.43, -0.1, 0.59], [0.73, 0.61, -0.07, 0.8], [-0.58, 0.99, -0.08, 1.19], [-0.54, -1.4, 1.8, -0.1], [0.07, 0.1, 0.45, -0.41], [-2.07, 1.04, -2.03, 0.83]], [-0.23, 0.62, 0.51, 0.23, -0.3, 0.11, -0.43, 2.31]);
    let [through, above, said] = [0, 0, 0];
    for (const seed of [2300, 1, 2, 3, 4, 5]) {
      const fitted = await gp({ seed }).fit(eight);
      const { noiseSD, yScale } = fitted.details;
      if (apart((await fitted.predict(eight)).values, eight.y) < 1e-5 * yScale) through++;
      if (noiseSD > 1.01e-4 * yScale) above++;
      if (free(fitted)) said++;
    }
    check(`six fits of 8 samples pass through all of them, ${above} with the noise a little above its lower limit: said of each`, through === 6 && above > 0 && said === 6, `${through}, ${above}, ${said}`);
    const repeats = await pw.pipeline(pw.snv(), pw.pca({ numComponents: 4 }), pw.gaussianProcess({ minNoiseSD: 0.3 })).fit(cal);
    const missed = Math.sqrt((await repeats.diagnostics(cal)).squaredResiduals.reduce((a, b) => a + b) / cal.rows);
    check("the error of repeat analyses as minNoiseSD: the noise is that, the model misses its samples, and nothing is said", relative(repeats.details.noiseSD, 0.3 * repeats.details.yScale) < 1e-9 && missed > 0.3 && repeats.warnings.length === 0, `${missed} ${repeats.warnings.join(" ")}`);
    const twice = await gp({ optimize: false, noiseSD: 1e-12 }).fit(datasetOf([[0], [0], [1], [2]], [1, 2, 3, 5]));
    check("two equal spectra and no noise: what was added is said, and is in details.jitter", twice.details.jitter > 0 && twice.warnings.some((w) => /was added/.test(w)), twice.warnings.join(" "));
    const same = await gp().fit(datasetOf(line, line.map(() => 3)));
    check("a response that does not vary is its own prediction", (await same.predict(datasetOf(line))).values.every((v) => v === 3));
    const fitted = await gp().fit(datasetOf(line, line.map(([x], i) => x + 0.05 * (i % 3))));
    for (const coverage of [0, 1, "95", NaN]) {
      const said = await refusal(() => fitted.predictInterval(datasetOf(line), { coverage }));
      check(`coverage ${JSON.stringify(coverage)} is refused`, said.startsWith("INVALID_OPTION") && /between 0 and 1/.test(said), said);
    }
    const [other, none, unknown] = [await refusal(() => fitted.predictInterval(datasetOf(line), { alpha: 0.1 })), await refusal(() => fitted.diagnostics()), await refusal(() => fitted.diagnostics(datasetOf(line)))];
    check("another option is refused by name", /alpha/.test(other), other);
    check("diagnostics() without samples or references says what it needs", /diagnostics\(dataset\)/.test(none) && unknown.startsWith("NON_FINITE"), `${none} / ${unknown}`);
    const empty = await fitted.predictInterval(datasetOf(line).take([]));
    check("of no samples the intervals are empty, as predict() is", empty.values.length === 0 && empty.upper.length === 0 && empty.ids.length === 0 && relative(empty.quantile, 1.959963984540054) < 1e-9, JSON.stringify(empty));
    const nothing = await fitted.diagnostics(datasetOf(line, line.map(() => 1)).take([])).catch((error) => ({ error: `${error.code} ${error.message}` }));
    check("... and diagnostics() too, with no metrics, as that of svr()", nothing.metrics === null && ["ids", "predictions", "predictionSD", "residuals", "squaredResiduals", "standardizedResiduals"].every((key) => nothing[key].length === 0) && nothing.noiseSD === fitted.details.noiseSD, nothing.error ?? JSON.stringify(nothing));
    const without = await refusal(() => fitted.predictInterval());
    check("predictInterval() without samples says what it needs", without.startsWith("INVALID_OPTION") && /the data of predictInterval\(\) must be a dataset/.test(without), without);
    fitted.dispose();
    const gone = await refusal(() => fitted.predictInterval(datasetOf(line)));
    check("after dispose() it says so", gone.startsWith("STALE_HANDLE"), gone);
    for (const options of [{ kernel: "rbf" }, { ard: 1 }, { lengthScale: [] }, { signalSD: "big" }, { minNoiseSD: 0 }, { numRestarts: -1 }, { seed: 2 ** 32 }, { maxIterations: 0 }, { tolerance: 0 }, { optimize: "no" }, { scale: null }]) {
      const said = await refusal(() => pw.gaussianProcess(options));
      check(`${JSON.stringify(options)} is refused by the option's name`, said.startsWith("INVALID_OPTION") && said.includes(Object.keys(options)[0]), said);
    }
  }
}

// ------------------------------------------------ two views of every sample

/** The second view of the reference script: another gain, a sloping background, a shifted channel. */
const otherInstrument = (d) => new pw.Dataset({ ...d, X: d.X.map((v, k) => 1.02 * v + 0.01 * Math.sin((k % d.cols) / 150) + (k % d.cols ? 0.3 * (d.X[k - 1] - v) : 0)) });
const every = (d, step) => new pw.Dataset({ ...d, axis: d.axis.filter((_, j) => j % step === 0), X: d.X.filter((_, k) => (k % d.cols) % step === 0) });
const few = cal.y.map((v, i) => (i % 3 ? NaN : v));
const norm = (v) => Math.sqrt(v.reduce((sum, b) => sum + b * b, 0));

// ----------------------------------------------------- ConsistencyRegressor

{
  const { X, y, supervised, teacher, synthetic } = upstream.consistency;
  const known = y.filter((v) => v !== null);
  const first = datasetOf(X, y.map((v) => v ?? NaN));
  const fit = (options, V, ...rest) => pw.consistencyRegressor(options).fitPaired(first, datasetOf(V), ...rest);
  console.log(`\nConsistencyRegressor: PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
  {
    const ridge = await fit(supervised.options, X);
    const { coef, labeledCount, pairCount, viewOffset } = ridge.details;
    within("without a weight for the agreement it is ridge regression on the assayed rows", apart(coef, supervised.expect.coefficients), supervised.expect.tol);
    check(`it counts ${known.length} assayed of ${X.length} pairs, and has no offset`, labeledCount === known.length && pairCount === X.length && viewOffset === 0);
    const { other } = supervised;
    const pulled = await fit(other.options, other.V);
    check("a channel in which the views differ gets a smaller coefficient", Math.abs(pulled.details.coef[2]) < Math.abs(coef[2]));
    const none = await refusal(() => fit({}, X, y.map(() => NaN)));
    check("pairs without any reference value are refused", none.startsWith("NON_FINITE patworks:regression:Labels") && /got none/.test(none), none);
    const short = await refusal(() => pw.consistencyRegressor().fitPaired(first, datasetOf(X.slice(1))));
    check("views with other numbers of rows are refused", short.startsWith("SHAPE_MISMATCH patworks:regression:Pairs"), short);
  }
  {
    const { V, options, expect, settled, shift } = teacher;
    const one = await fit(options, V);
    within("one round of the teacher: coefficients", apart(one.details.coef, expect.coefficients), expect.tol);
    within("... the offset of the second view", Math.abs(one.details.viewOffset - expect.viewOffset), expect.tol);
    within("... and the mean of the assayed references", Math.abs(one.details.intercept - expect.intercept), expect.interceptTol);
    const last = await fit(settled.options, V);
    const { coef, viewOffset } = last.details;
    within("after 50 rounds the offset is what the views differ by", Math.abs(viewOffset + shift.reduce((sum, s, j) => sum + s * coef[j], 0)), settled.tol);
    within("... the coefficients are near those the data were made with", apart(coef, settled.coefficients), settled.coefficientsTol);
    const [a, b] = [await last.predict(first), await last.predict(datasetOf(V), { view: "second" })];
    within("... and predict() gives both views the same values, each told its view", apart(a.values, b.values), settled.tol);
    const plain = await last.predict(datasetOf(V));
    within("without that the second view is off by details.viewOffset", apart(plain.values, a.values.map((v) => v - viewOffset)), settled.tol);
  }
  {
    const { V, options, expect } = synthetic;
    const made = await fit(options, V);
    const { syntheticCountUsed, pseudoLabelCounts } = made.details;
    check("with made-up pairs: they are counted, and predictions are finite", syntheticCountUsed === expect.syntheticCountUsed && pseudoLabelCounts.length === options.teacherUpdates && pseudoLabelCounts.every((n) => n <= expect.most) && (await made.predict(first)).values.every(Number.isFinite));
    const [again, other] = [await fit(options, V), await fit({ ...options, seed: 5 }, V)];
    check("the same seed gives the same model, another seed another", apart(again.details.coef, made.details.coef) === 0 && apart(other.details.coef, made.details.coef) > 0);
  }

  console.log("\nConsistencyRegressor: calculations of our own\n");
  const { small, cases } = reference.consistency;
  for (const c of cases) {
    const step = { beer: 1, quarter: 4, counts: 4 }[c.data];
    const unit = (d) => (c.data === "counts" ? new pw.Dataset({ ...d, X: d.X.map((v) => Math.floor(1e6 * v + 0.5)) }) : d);
    const [a, b, labels, freshA, freshB] = step ? [cal, otherInstrument(cal), few, test, otherInstrument(test)].map((d) => (d === few ? few : unit(every(d, step)))) : [datasetOf(small.X), datasetOf(small.V), small.y, datasetOf(small.X), datasetOf(small.V)];
    const fitted = await pw.consistencyRegressor(c.options).fitPaired(a, b, labels);
    const { coef, viewOffset, pseudoLabelCounts } = fitted.details;
    const far = Math.max(apart((await fitted.predict(freshA)).values, c.first), apart((await fitted.predict(freshB)).values, c.second), Math.abs(viewOffset - c.viewOffset), Math.abs(norm(coef) / c.norm - 1));
    within(`${{ quarter: "beer, every 4th channel", counts: "beer in counts (times 1e6)" }[c.data] ?? c.data}, ${Object.entries(c.options).map((pair) => pair.join(" ")).join(", ") || "defaults"}`, far, 1e-7);
    check("... with as many pairs taken in every round", pseudoLabelCounts.join() === c.pseudoLabelCounts.join(), pseudoLabelCounts.join());
  }

  console.log("\nConsistencyRegressor: what is said\n");
  {
    const template = pw.consistencyRegressor({ Method: "Teacher", MaxDisagreement: Infinity, GANEpochs: 50 });
    check("PATworks' names work, and describe() gives a plain copy that JSON holds", JSON.stringify(JSON.parse(JSON.stringify(template.describe()))) === JSON.stringify({ op: "ConsistencyRegressor", version: 1, method: "teacher", regularization: 1e-4, consistencyWeight: 1, teacherUpdates: 8, maxDisagreement: "Infinity", syntheticCount: 0, ganEpochs: 50, seed: 271 }), JSON.stringify(template.describe()));
    for (const options of [{ method: "both" }, { regularization: 0 }, { consistencyWeight: -1 }, { teacherUpdates: 0 }, { maxDisagreement: 0 }, { syntheticCount: 1.5 }, { ganEpochs: 0 }, { seed: -1 }, { syntheticCount: 5 }, { components: 2 }]) {
      const said = await refusal(() => pw.consistencyRegressor(options));
      check(`${JSON.stringify(options)} is refused by the option's name`, said.startsWith("INVALID_OPTION") && said.includes(Object.keys(options)[0]), said);
    }
    const second = otherInstrument(cal);
    const gapped = new pw.Dataset({ ...cal, y: few });
    const own = await pw.consistencyRegressor().fitPaired(gapped, second);
    const given = await pw.consistencyRegressor().fitPaired(cal, second, few);
    check("y is that of the first view unless given", own.details.labeledCount === 14 && apart(own.details.coef, given.details.coef) === 0);
    const [crossed, axis, gap, views, infinite, single, count] = [
      await refusal(() => pw.consistencyRegressor().fitPaired(gapped, second.take([1, 0, ...cal.ids.map((_, i) => i).slice(2)]))),
      await refusal(() => pw.consistencyRegressor().fitPaired(gapped, every(second, 2))),
      await refusal(() => pw.consistencyRegressor().fitPaired(gapped, new pw.Dataset({ ...second, X: second.X.map((v, k) => (k === 5 ? NaN : v)) }))),
      await refusal(() => pw.consistencyRegressor().fitPaired(gapped)),
      await refusal(() => pw.consistencyRegressor().fitPaired(gapped, second, few.map((v, i) => (i === 1 ? Infinity : v)))),
      await refusal(() => pw.consistencyRegressor().fitPaired(gapped, second, few.map((_, i) => (i < 2 ? 3 : NaN)))),
      await refusal(() => pw.consistencyRegressor().fitPaired(gapped, second, [1, 2])),
    ];
    check("samples in another order in the second view are refused", crossed.startsWith("PAIRING_MISMATCH") && crossed.includes(cal.ids[0]), crossed);
    check("another axis is refused", axis.startsWith("AXIS_MISMATCH"), axis);
    check("a gap in a view is refused, and the view named", gap.startsWith("NON_FINITE") && /second view/.test(gap), gap);
    check("a missing view is refused", /second view/.test(views), views);
    check("an infinite reference is refused, and the sample named", infinite.startsWith("NON_FINITE") && infinite.includes(cal.ids[1]), infinite);
    check("references that are all the same are refused", /one value only/.test(single), single);
    check("a wrong number of references is refused", /each of the 40 pairs/.test(count), count);
    for (const template of [pw.consistencyRegressor(), pw.pairedBarlowRegressor()]) {
      for (const [blank, words] of [["", 'is "", not a number'], [" ", 'is " ", not a number'], ["n.a.", 'is "n.a.", not a number'], [false, "is a boolean, not a number"]]) {
        const said = await refusal(() => template.fitPaired(cal, second, Array.from(few, (v) => (Number.isNaN(v) ? blank : v))));
        check(`${template.method}: ${JSON.stringify(blank)} as a reference is refused, not taken as 0`, said.startsWith("INVALID_OPTION patworks:regression:Labels") && said.includes(`y[1], of ${cal.ids[1]}, ${words}`), said);
      }
      const nulls = await template.fitPaired(cal, second, Array.from(few, (v) => (Number.isNaN(v) ? null : v)));
      check("... and null is a pair without one", nulls.details.labeledCount === 14);
    }
    const strict = await pw.consistencyRegressor({ method: "teacher", maxDisagreement: 1e-6 }).fitPaired(gapped, second);
    check("a maxDisagreement below the constant difference of the views: said that no pair was used", strict.warnings.length === 1 && /round 1 .* for no pair/.test(strict.warnings[0]), strict.warnings.join(" "));
    const full = await pw.consistencyRegressor({ method: "teacher" }).fitPaired(cal, second);
    check("a reference for every pair: said that the teacher adds nothing", full.warnings.length === 1 && /nothing to add/.test(full.warnings[0]) && own.warnings.length === 0, full.warnings.join(" "));
    const [step, view] = [await refusal(() => pw.pipeline(pw.snv(), pw.consistencyRegressor())), await refusal(() => own.predict(test, { view: 2 }))];
    check("in a pipeline it is refused, with what to do instead", step.startsWith("UNSUPPORTED_PIPELINE") && step.includes("fitPaired(first, second)"), step);
    check("a view that is neither is refused", view.startsWith("INVALID_OPTION") && /"first" or "second"/.test(view), view);
    own.dispose();
    const gone = await refusal(() => own.predict(test));
    check("after dispose() it says so", gone.startsWith("STALE_HANDLE"), gone);
  }
}

// ---------------------------------------------------- PairedBarlowRegressor

{
  const { X, V, y, options, expect } = upstream.pairedBarlow;
  const [first, second] = [datasetOf(X, y.map((v) => v ?? NaN)), datasetOf(V)];
  const linear = ({ intercept, center, coef }, rows) => rows.map((row) => row.reduce((sum, v, j) => sum + (v - center[j]) * coef[j], intercept));
  console.log(`\nPairedBarlowRegressor: PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
  {
    const template = pw.pairedBarlowRegressor(options);
    const [one, again] = [await template.fitPaired(first, second), await template.fitPaired(first, second)];
    const { labeledCount, pairCount, loss, encoder } = one.details;
    const { values } = await one.predict(first);
    within("fitted twice it is the same model", apart(values, (await again.predict(first)).values), expect.againTol);
    check("it counts the assayed pairs, and all", labeledCount === expect.labeledCount && pairCount === X.length);
    check("the loss does not rise", loss.at(-1) <= loss[0] + expect.lossTol, loss.join(" "));
    within("predictions are intercept + (x - center) coef", apart(values, linear(one.details, X)), expect.linearTol);
    check("details.encoder has a row for each channel and a column for each variable", encoder.length === X[0].length && encoder.every((row) => row.length === options.dimension));
    const short = await refusal(() => template.fitPaired(first, datasetOf(V.slice(1))));
    check("views with other numbers of rows are refused", short.startsWith("SHAPE_MISMATCH patworks:regression:Pairs"), short);
  }

  console.log("\nPairedBarlowRegressor: a calculation of our own\n");
  const { small, cases } = reference.pairedBarlow;
  for (const c of cases) {
    const step = { beer: 1, quarter: 4 }[c.data];
    const [a, b, labels, freshA, freshB] = step ? [every(cal, step), every(otherInstrument(cal), step), few, every(test, step), every(otherInstrument(test), step)] : [datasetOf(small.X), datasetOf(small.V), small.y, datasetOf(small.X), datasetOf(small.V)];
    const fitted = await pw.pairedBarlowRegressor(c.options).fitPaired(a, b, labels);
    const { coef, loss, converged } = fitted.details;
    const far = Math.max(apart((await fitted.predict(freshA)).values, c.first), apart((await fitted.predict(freshB)).values, c.second), apart(loss, c.loss), Math.abs(norm(coef) / c.norm - 1));
    within(`${c.data === "quarter" ? "beer, every 4th channel" : c.data}, ${Object.entries(c.options).map((pair) => pair.join(" ")).join(", ") || "defaults"}: ${loss.length - 1} steps, predictions of both views`, far, 1e-7);
    check("... converged says whether it ended before the last step", converged === loss.length - 1 < (c.options.epochs ?? 80));
  }

  console.log("\nPairedBarlowRegressor: what is said\n");
  {
    const template = pw.pairedBarlowRegressor({ Dimension: 2, NumBasis: 9, SupervisedWeight: 2 });
    check("PATworks' names work, and describe() gives a plain copy", JSON.stringify(template.describe()) === JSON.stringify({ op: "PairedBarlowRegressor", version: 1, dimension: 2, numBasis: 9, epochs: 80, redundancy: 0.05, supervisedWeight: 2 }), JSON.stringify(template.describe()));
    for (const given of [{ dimension: 0 }, { numBasis: 2.5 }, { epochs: "80" }, { redundancy: -1 }, { supervisedWeight: Infinity }, { components: 2 }]) {
      const said = await refusal(() => pw.pairedBarlowRegressor(given));
      check(`${JSON.stringify(given)} is refused by the option's name`, said.startsWith("INVALID_OPTION") && said.includes(Object.keys(given)[0]), said);
    }
    const fitted = await template.fitPaired(cal, otherInstrument(cal), few);
    const [rank, basis, step, none, view] = [
      await refusal(() => pw.pairedBarlowRegressor({ dimension: 4 }).fitPaired(first, second)),
      await refusal(() => pw.pairedBarlowRegressor({ dimension: 6, numBasis: 5 }).fitPaired(cal, otherInstrument(cal), few)),
      await refusal(() => pw.pipeline(pw.snv(), template)),
      await refusal(() => template.fitPaired(cal)),
      await refusal(() => fitted.predict(test, { view: "second" })),
    ];
    check("more variables than the spectra have directions are refused, with both numbers", rank.startsWith("COMPONENTS_UNAVAILABLE patworks:regression:Rank") && /\(4\) exceeds the 3 /.test(rank), rank);
    check("... and more than numBasis", basis.startsWith("COMPONENTS_UNAVAILABLE") && /\(6\) exceeds the 5 /.test(basis), basis);
    check("in a pipeline it is refused, with what to do instead", step.startsWith("UNSUPPORTED_PIPELINE") && step.includes("fitPaired(first, second)"), step);
    check("a missing view is refused, and the call named", /second view/.test(none) && /pairedBarlowRegressor\(\)/.test(none), none);
    check("one model serves both views, so predict() takes no view", view.startsWith("INVALID_OPTION") && /view/.test(view), view);
    fitted.dispose();
    const gone = await refusal(() => fitted.predict(test));
    check("after dispose() it says so", gone.startsWith("STALE_HANDLE"), gone);
  }
}

// -------------------------------------------------------------- bayesianCLS

{
  const cases = upstream.bayesianCLS;
  const table = ({ X, rows, cols }) => Array.from({ length: rows }, (_, i) => Array.from(X.slice(i * cols, (i + 1) * cols)));
  const relativeTo = (actual, expected) => actual.reduce((far, v, i) => Math.max(far, Math.abs(v / expected[i] - 1)), 0);
  const run = async (name) => [await pw.bayesianCLS(cases[name].X, cases[name].S, cases[name].options), cases[name].expect];
  console.log(`\nbayesianCLS: PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
  {
    const [free, conjugate] = await run("conjugate");
    within("without limits: map is the least-squares solution", apart(free.map.X, conjugate.map.flat()), conjugate.mapAbs);
    within("... the SDs are those of the t distribution (relative)", relativeTo(free.posteriorSD.X, conjugate.posteriorSD.flat()), conjugate.sdRel);
    within("... and the noise SD that of the residuals (relative)", relativeTo(free.noiseSigmaMean, conjugate.noiseSigmaMean), conjugate.noiseRel);
    const [shrunk, prior] = await run("shrinkage");
    within("priorPrecision adds its dimensions: map (relative)", relativeTo(shrunk.map.X, prior.map.flat()), prior.mapRel);
    within("... and SD (relative)", relativeTo(shrunk.posteriorSD.X, prior.posteriorSD.flat()), prior.sdRel);
    const [simplex, grid] = await run("simplex");
    within("simplex with priorPrecision: the mean is that of a grid", Math.abs(simplex.posteriorMean.X[0] - grid.mean), grid.meanAbs);
    within("... and the SD (relative)", Math.abs(simplex.posteriorSD.X[0] / grid.sd - 1), grid.sdRel);
    const [positive, truncated] = await run("nonnegative");
    within("nonnegative: the mean is that of the truncated posterior (relative)", relativeTo(positive.posteriorMean.X, truncated.posteriorMean.flat()), truncated.meanRel);
    check("... and no limit is below zero", positive.credibleLower.X.every((v) => v >= 0));
    for (const name of ["drift", "repeats"]) {
      const [found, expect] = await run(name);
      const truth = expect.truth.flat();
      const what = name === "drift" ? "three bands over a slope" : "two bands over a constant";
      within(`${what}: the means are the amounts mixed`, apart(found.posteriorMean.X, truth), expect.meanAbs);
      within("... they sum to one", Math.max(...table(found.posteriorMean).map((row) => Math.abs(row.reduce((a, b) => a + b) - 1))), expect.sumAbs);
      if (name === "drift") {
        check("... within 3 SD (another draw of the noise than in PATworks' test), the limits between 0 and 1", truth.every((v, i) => Math.abs(found.posteriorMean.X[i] - v) < expect.withinSD * found.posteriorSD.X[i] && found.credibleLower.X[i] >= 0 && found.credibleUpper.X[i] <= 1));
        check("... and the chains agree", found.diagnostics.splitRHat.X.every((v) => v < expect.splitRHatBelow) && found.diagnostics.ess.X.every((v) => v > expect.essAbove), `R-hat to ${Math.max(...found.diagnostics.splitRHat.X).toFixed(3)}, ${Math.min(...found.diagnostics.ess.X).toFixed(0)} effective draws`);
      }
      const [again] = await run(name);
      check("... the same seed gives the same numbers", apart(found.posteriorMean.X, again.posteriorMean.X) === 0);
    }
  }

  console.log("\nbayesianCLS: calculations of our own\n");
  for (const { X, S, options, spectra } of posteriors.draws) {
    const found = await pw.bayesianCLS(X, S, { ...options, keepDraws: true });
    const k = S.length;
    const named = { posteriorMean: found.posteriorMean, posteriorMedian: found.posteriorMedian, posteriorSD: found.posteriorSD, credibleLower: found.credibleLower, credibleUpper: found.credibleUpper, map: found.map, splitRHat: found.diagnostics.splitRHat, mcse: found.diagnostics.mcse };
    const far = Object.entries(named).map(([name, m]) => apart(m.X, spectra.flatMap((s) => s[name])));
    far.push(relativeTo(found.diagnostics.ess.X, spectra.flatMap((s) => s.ess)), apart(found.noiseSigmaMean, spectra.map((s) => s.noiseSigmaMean)));
    far.push(...spectra.map((s, i) => apart(found.posteriorCorrelation[i].X, s.posteriorCorrelation.flat())), ...spectra.map((s, i) => apart(found.draws[i].X.slice(-k), s.last)));
    within(`draw for draw as NumPy: ${Object.entries(options).map((pair) => pair.join(" ")).join(", ")}`, Math.max(...far), 1e-9);
    check("... and it accepts the same proposals", spectra.every((s, i) => s.acceptanceRate === found.diagnostics.acceptanceRate[i]));
  }
  for (const c of posteriors.exact.slice(0, 5).concat(posteriors.exact.slice(-2))) {
    const found = await pw.bayesianCLS([c.x], c.S, { ...c.options, numDraws: 5000 });
    const errors = found.diagnostics.ess.X.map((n, i) => c.posterior.sd[i] / Math.sqrt(n));
    within(`the posterior without sampling, ${c.name}: mean and SD in standard errors`, Math.max(...errors.map((e, i) => Math.max(Math.abs(found.posteriorMean.X[i] - c.posterior.mean[i]), Math.abs(found.posteriorSD.X[i] - c.posterior.sd[i])) / e)), 5);
  }

  console.log("\nbayesianCLS: what is said\n");
  {
    const { X, S, truth } = { ...cases.repeats, truth: cases.repeats.expect.truth };
    const [mixtures, pure] = [datasetOf(X), datasetOf(S)];
    const found = await pw.bayesianCLS(mixtures, pure, { NumDraws: 100, KeepDraws: true });
    check("datasets go in, their ids come out, and a matrix for each number", found.ids.join() === mixtures.ids.join() && found.posteriorMean.rows === 4 && found.posteriorMean.cols === 2 && found.posteriorCorrelation.length === 4 && found.draws[3].rows === 400);
    check("... options says what was used", JSON.stringify(found.options) === JSON.stringify({ constraint: "simplex", baselineOrder: -1, confidence: 0.95, numDraws: 100, numWarmup: 400, numChains: 4, priorAlpha: 1, priorPrecision: 0, keepDraws: true, seed: 2300 }), JSON.stringify(found.options));
    check("... and it is plain data", structuredClone(found).posteriorMean.X.length === 8);
    check("one component on the simplex is all of the spectrum", (await pw.bayesianCLS(X, S.slice(0, 1))).posteriorMean.X.every((v) => v === 1));
    const bare = truth.map((row) => S[0].map((v, j) => row[0] * v + row[1] * S[1][j]));
    const settled = (await pw.bayesianCLS(X, S)).warnings;
    check("a clean run has no warnings", settled.length === 0, settled.join(" "));
    check("mixtures without noise are named", (await pw.bayesianCLS(bare, S)).warnings.some((w) => /all 4 spectra to the last digits/.test(w)));
    for (const constraint of ["unconstrained", "nonnegative", "simplex"]) {
      const twice = await pw.bayesianCLS(X, [S[0], S[0], S[1]], { constraint });
      const said = twice.warnings.join(" ");
      check(`${constraint}: pure spectra that depend on each other are named, and more draws are not the advice`, /depend on each other.*Leave one of them out/.test(twice.warnings[0]) && !/constraint: |Use more numDraws/.test(said), said);
    }
    const priorAlpha = [1, 2];
    const kept = await pw.bayesianCLS(X, S, { priorAlpha });
    priorAlpha[0] = 77;
    check("options holds a copy of the caller's list, which cannot be changed", kept.options.priorAlpha.join() === "1,2" && Object.isFrozen(kept.options.priorAlpha), kept.options.priorAlpha.join());
    const short = await pw.bayesianCLS(mixtures, pure, { numDraws: 50, numWarmup: 0, numChains: 1 });
    check("chains that have not settled are named, with the spectra", short.warnings.some((w) => /have not settled for/.test(w)), short.warnings.join(" "));
    for (const [given, words] of [
      [{ constraint: "sum" }, /constraint/], [{ baselineOrder: 5 }, /baselineOrder/], [{ confidence: 95 }, /confidence/], [{ numDraws: 49 }, /numDraws/], [{ numWarmup: -1 }, /numWarmup/], [{ numChains: 0 }, /numChains/],
      [{ priorAlpha: [1, 0] }, /priorAlpha/], [{ priorAlpha: [1, 2, 3] }, /2 components; got 3/], [{ priorPrecision: -1 }, /priorPrecision/], [{ keepDraws: 1 }, /keepDraws/], [{ seed: -1 }, /seed/], [{ draws: 10 }, /"draws"/], [{ numDraws: 1e8 }, /fewer NumDraws/],
    ]) {
      const said = await refusal(() => pw.bayesianCLS(X, S, given));
      check(`${JSON.stringify(given)} is refused by its name`, said.startsWith("INVALID_OPTION") && words.test(said), said);
    }
    const wide = await refusal(() => pw.bayesianCLS(X, S.map((row) => row.slice(1))));
    check("pure spectra of another width are refused", wide.startsWith("AXIS_MISMATCH patworks:regression:FeatureMismatch"), wide);
    const moved = await refusal(() => pw.bayesianCLS(mixtures, new pw.Dataset({ ...pure, axis: pure.axis.map((v) => v + 1) })));
    check("... and those on another axis", moved.startsWith("AXIS_MISMATCH"), moved);
    const few = await refusal(() => pw.bayesianCLS(X.map((row) => row.slice(0, 2)), S.map((row) => row.slice(0, 2))));
    check("as many components as channels are refused", few.startsWith("SHAPE_MISMATCH patworks:regression:InsufficientChannels"), few);
    const gap = await refusal(() => pw.bayesianCLS([[...X[0].slice(1), NaN]], S));
    check("a gap in a spectrum is refused", gap.startsWith("NON_FINITE"), gap);
    const none = await refusal(() => pw.bayesianCLS(X));
    check("pure spectra are needed", none.startsWith("INVALID_OPTION") && none.includes("pure spectra"), none);
  }
}

finish("Checks of the later regressors passed.");
