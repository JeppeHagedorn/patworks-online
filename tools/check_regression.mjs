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

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, model } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}regression_patworks.json`);
const reference = json(`${fixtures}regression_reference.json`);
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

  const scores = given("scores")[0];
  await model("GaussianProcess", pw.gaussianProcess, { data: scores, settings: [{ numRestarts: 1 }, { ard: true, kernel: "matern32", numRestarts: 0 }, { optimize: false, lengthScale: 1, noiseSD: 0.5 }] });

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
    check("a search that ends at maxIterations says so", whole.details.converged === false && whole.warnings.some((w) => /still improved after 3 steps/.test(w)), whole.warnings.join(" "));
  }
  {
    const line = Array.from({ length: 12 }, (_, i) => [i / 11]);
    const exact = await gp().fit(datasetOf(line, line.map(([x]) => Math.sin(5 * x))));
    check("references without any noise: said that the SDs may be too small", exact.warnings.some((w) => /free of error/.test(w)), exact.warnings.join(" "));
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
    fitted.dispose();
    const gone = await refusal(() => fitted.predictInterval(datasetOf(line)));
    check("after dispose() it says so", gone.startsWith("STALE_HANDLE"), gone);
    for (const options of [{ kernel: "rbf" }, { ard: 1 }, { lengthScale: [] }, { signalSD: "big" }, { minNoiseSD: 0 }, { numRestarts: -1 }, { seed: 2 ** 32 }, { maxIterations: 0 }, { tolerance: 0 }, { optimize: "no" }, { scale: null }]) {
      const said = await refusal(() => pw.gaussianProcess(options));
      check(`${JSON.stringify(options)} is refused by the option's name`, said.startsWith("INVALID_OPTION") && said.includes(Object.keys(options)[0]), said);
    }
  }
}

finish("Checks of the later regressors passed.");
