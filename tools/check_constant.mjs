#!/usr/bin/env node
// Channels that repeat one value, through the public API (web/patworks.js) on
// the built WebAssembly modules: they get scale 1 and change nothing. And
// channels that a derivative or a baseline makes 0 by definition: they are
// exactly 0, so no scaler makes a predictor of the rounding there. And spectra
// without contrast: the steps that divide by it refuse them by name.
//
// The mean of repeated decimals is off by rounding, so their computed standard
// deviation is about 1e-14 or 1e-13 and not 0. Divided by it, a new row that
// differs there by 1e-9 came out near 1e4 (PATworks before 1.2.0 and this port
// before it followed).
//
// 1. PATworks 004e1f4 (constant_patworks.json, tools/extract_constant_fixtures.py:
//    ConstantChannelScalingTest and PLSModelTest): every scaled model with 17
//    and with 150 constant channels equals the model without them, also when
//    they move by 1e-9 in new rows; ranks; constant responses; SIMPLS units.
// 2. NumPy (constant_reference.json, tools/make_constant_reference.py): the
//    predictions, SIMCA, BatchMonitor, SBC and SpectralSpaceTransform numbers,
//    and the scales of VastScaler, ParetoScaler, BlockScaler, FeatureModeScaler
//    and GroupCenter.
// 3. The routes that refit: cross-validation, searches, the bootstrap and the
//    comparison of all four PLS algorithms.
// 4. Exact zeros: PATworks' FiltersTest and RemainingBaselineTest, SciPy, the
//    beer errors of a linear baseline before autoscaling (NumPy), and every
//    chain of the page's preprocessing on beer: none may leave a channel of
//    rounding to an autoscaler.
// 5. Flat spectra: PATworks' ScatterTest and ScalingTest, weighted MSC and
//    EMSC against NumPy, spectra that the baseline terms describe completely,
//    the words and codes of every refusal, normalizationReport, and norms
//    whose powers leave the range of a double.
//
//   node tools/check_constant.mjs
//
// Exits non-zero on any failure. The same cases run on the Rust core in
// crates/patworks-core/tests/constant_reference.rs.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parsePreprocess, preprocessCalls } from "../web/analysis.js";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const patworks = fixture("constant_patworks.json");
const numpy = fixture("constant_reference.json");

let failures = 0;
let count = 0;
const check = (what, ok, detail = "") => {
  count++;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
/** The largest difference, element by element; NaN or another length never passes. */
const apart = (a, b) => (a.length === b.length ? Array.from(a).reduce((m, v, i) => (Math.abs(v - b[i]) <= m ? m : Math.abs(v - b[i])), 0) : Infinity);
const close = (what, actual, expected, tolerance) => {
  const d = apart(actual, expected);
  check(`${what} (${d.toExponential(1)})`, d <= tolerance, `difference ${d}, tolerance ${tolerance}`);
};
const refused = async (what, run, code) => {
  let e = null;
  try {
    await run();
  } catch (error) {
    e = error;
  }
  check(`${what}: ${code}`, e instanceof pw.PatworksError && e.code === code, e ? `${e.code}: ${e.message}` : "no error");
};

const { X, y, Xnew, dead, wide } = patworks.data;
const p = X[0].length;
/** The rows with the channels `extra` (plus `add`) behind them. */
const join = (rows, extra = [], add = 0) => rows.map((r) => [...r, ...extra.map((v) => v + add)]);
const data = (rows, response = null, more = {}) =>
  new pw.Dataset({
    name: "made-up",
    axis: Float64Array.from(rows[0], (_, j) => j + 1),
    axisName: "channel",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(rows.flat()),
    y: Float64Array.from(response ?? rows.map(() => 0)),
    ids: rows.map((_, i) => `s${i + 1}`),
    roles: rows.map(() => "calibration"),
    sourceRows: rows.map((_, i) => i),
    groups: null,
    classes: null,
    className: null,
    ...more,
  });
const predict = async (fitted, rows) => (await fitted.predict(data(rows))).values;
const column = (n, v) => Array.from({ length: n }, () => v);
const ALGORITHMS = ["ikpls1", "ikpls2", "simpls", "dspls"];

// ------------------------------------------------------------------ 1 and 2: regression
console.log("Every scaled model: with constant channels as without them");
const MODELS = { pls: pw.pls, pcr: pw.pcr, pcr3: pw.pcr, pcrUnscaled: pw.pcr, mlr: pw.mlr, mlrScaled: pw.mlr, lssvm: pw.lssvm, kernelPls: pw.kernelPls, locallyWeightedPls: pw.locallyWeightedPls, knnRegression: pw.knnRegression };
check("the reference holds these models and no others", JSON.stringify(Object.keys(numpy.regression)) === JSON.stringify(Object.keys(MODELS)));
const DISTANCES = ["lssvm", "kernelPls", "locallyWeightedPls", "knnRegression"];
for (const [name, reference] of Object.entries(numpy.regression)) {
  const template = () => pw.pipeline(MODELS[name](reference.options));
  const alone = await template().fit(data(X, y));
  close(`${name}: against NumPy`, await predict(alone, Xnew), reference.predictions, 1e-9);
  for (const extra of [dead, wide]) {
    const what = `${name} with ${extra.length} constant channels`;
    const fitted = await template().fit(data(join(X, extra), y));
    const same = await predict(fitted, join(Xnew, extra));
    close(`${what}: new rows`, same, reference.predictions, 1e-9);
    close(`${what}: new rows, moved there by 1e-9`, await predict(fitted, join(Xnew, extra, numpy.moved)), reference.moved, DISTANCES.includes(name) ? 1e-8 : 1e-9);
  }
}
// Huber PLS and autoscaling as a step had PATworks' older test and stay right.
for (const [name, steps] of [["huberPls", () => [pw.huberPls({ components: 2, scale: true })]], ["standardScale and pls", () => [pw.standardScale(), pw.pls({ components: 2 })]]]) {
  const alone = await predict(await pw.pipeline(...steps()).fit(data(X, y)), Xnew);
  const fitted = await pw.pipeline(...steps()).fit(data(join(X, dead), y));
  close(`${name} with ${dead.length} constant channels, moved by 1e-9`, await predict(fitted, join(Xnew, dead, 1e-9)), alone, 1e-6);
}

console.log("Least squares: constant channels add no rank");
for (const extra of [wide, dead]) {
  for (const scale of [false, true]) {
    const what = `${extra.length} constant channels, scale ${scale}`;
    const set = data(join(X, extra), y);
    const mlr = await pw.pipeline(pw.mlr({ scale })).fit(set);
    check(`mlr(), ${what}: rank ${patworks.leastSquares.rank}`, mlr.rank === patworks.leastSquares.rank, `rank ${mlr.rank}`);
    close(`mlr(), ${what}: coefficients`, mlr.coef.slice(0, p), patworks.leastSquares.coef, patworks.leastSquares.absTol);
    close(`mlr(), ${what}: none for the constant channels`, mlr.coef.slice(p), column(extra.length, 0), patworks.leastSquares.deadAbsTol);
    await pw.pipeline(pw.pcr({ components: 3, scale })).fit(set);
    await refused(`pcr() with 4 components, ${what}`, () => pw.pipeline(pw.pcr({ components: 4, scale })).fit(set), "COMPONENTS_UNAVAILABLE");
  }
}

console.log("PLS: the four algorithms, constant responses, small units");
{
  const k = patworks.pls.components;
  for (const algorithm of ALGORITHMS) {
    const make = (options = {}) => pw.pipeline(pw.pls({ components: k, scale: true, algorithm, ...options }));
    const alone = await make().fit(data(X, y));
    const fitted = await make().fit(data(join(X, dead), y));
    check(`${algorithm}: ${k} components, all stable`, fitted.maxStableComponents === k && fitted.warnings.length === 0, `${fitted.maxStableComponents}: ${fitted.warnings}`);
    close(`${algorithm}: coefficients, 0 for the constant channels`, fitted.coef, [...alone.coef, ...column(dead.length, 0)], 1e-10);
    const flat = await make().fit(data(join(X, dead), column(X.length, 1000.1)));
    close(`${algorithm}: a constant response is predicted as itself`, await predict(flat, join(Xnew, dead)), column(Xnew.length, 1000.1), patworks.pls.absTol);
    for (const unit of patworks.simpls.units) {
      const rows = patworks.simpls.Z.map((r) => r.map((v) => v * unit));
      const f = await pw.pipeline(pw.pls({ components: patworks.simpls.components, algorithm })).fit(data(rows, patworks.simpls.y));
      close(`${algorithm}: predictors in units of ${unit}`, await predict(f, rows), patworks.simpls.expected, 1e-8);
    }
  }
}

// ------------------------------------------------------------------ 2: the other models
console.log("SIMCA, BatchMonitor, SBC and SpectralSpaceTransform against NumPy");
{
  const { options, own, moved, qLimit, t2Limit } = numpy.simca;
  const classed = (rows) => data(rows, null, { classes: rows.map(() => "a"), className: "kind" });
  for (const extra of [[], dead, wide]) {
    const what = `simca() with ${extra.length} constant channels`;
    const fitted = await pw.pipeline(pw.simca(options)).fit(classed(join(X, extra)));
    for (const [rows, add, reference] of [["own rows", 0, own], ["moved by 1e-9", patworks.simca.moved, moved]]) {
      if (!extra.length && add) continue;
      const d = await fitted.predict(classed(join(X, extra, add)));
      if (extra !== wide || !add) {
        close(`${what}, ${rows}: Q`, d.q, reference.q, 1e-9);
        close(`${what}, ${rows}: T²`, d.t2, reference.t2, 1e-9);
      }
      close(`${what}, ${rows}: limits`, [d.qLimits[0], d.t2Limits[0]], [qLimit, t2Limit], 1e-9);
    }
  }
  const same = classed(patworks.simca.identicalRows);
  for (const scale of [false, true]) {
    const fitted = await pw.pipeline(pw.simca({ components: 2, scale })).fit(same);
    check(`simca() on identical rows, scale ${scale}: rank 0, Q exactly 0`, Array.from((await fitted.predict(same)).q).every((v) => v === 0));
  }
}
{
  const m = numpy.monitor;
  for (const name of ["crossvalidated", "resubstitution"]) {
    const monitor = await pw.batchMonitor({ numComponents: 2, confidence: 0.95, limitMethod: name }).fit(data(join(m.X, dead)));
    close(`batchMonitor(), ${name}: scale 1`, monitor.referenceScale.slice(m.X[0].length), column(dead.length, 1), 0);
    close(`batchMonitor(), ${name}: limits`, [monitor.qLimit, monitor.t2Limit], [m[name].qLimit, m[name].t2Limit], 1e-10);
    for (const [batch, add] of [["own", 0], ["moved", m.moved]]) {
      const report = await monitor.compare(data(join(m.X.slice(0, m.batchRows), dead, add)));
      close(`batchMonitor(), ${name}, ${batch} rows: Q`, report.q, m[name].q[batch], 1e-10);
      close(`batchMonitor(), ${name}, ${batch} rows: T²`, report.t2, m[name].t2[batch], 1e-10);
    }
  }
}
{
  const { analyteSpectrum, numNoiseComponents, scale } = numpy.sbc.options;
  const fitted = await pw.sbc({ analyteSpectrum, numNoiseComponents, scale }).fit(data(join(X, dead)));
  close("sbc(): coefficients", fitted.details.coef, numpy.sbc.coef, 1e-9);
  close("sbc(): intercept", [fitted.details.intercept], [numpy.sbc.intercept], 1e-9);
}
{
  const { components, sourceFactor, sourceDeadFactor, mapped, moved } = numpy.sst;
  const primary = data(X.map((r) => [...r.map((v) => sourceFactor * v), ...dead.map((v) => sourceDeadFactor * v)]));
  const fitted = await pw.spectralSpaceTransform({ numComponents: components, withStd: true }).fit({ primary, secondary: data(join(X, dead)) });
  check("spectralSpaceTransform({ withStd: true }): both constant-channel warnings", fitted.warnings.length === 2, fitted.warnings.join(" | "));
  close("spectralSpaceTransform(): new rows", (await fitted.transform(data(join(Xnew, dead)))).X, mapped.flat(), 1e-9);
  close("spectralSpaceTransform(): new rows, moved by 1e-9", (await fitted.transform(data(join(Xnew, dead, 1e-9)))).X, moved.flat(), 1e-9);
}

// ------------------------------------------------------------------ 2: the scalers
console.log("Scalers: constant channels keep scale 1");
{
  const rows = join(X, dead);
  const blocks = rows[0].map((_, j) => (j < p ? 1 : 2));
  const calls = {
    "vastScale sample-std": pw.vastScale({ scaling: "sample-std" }),
    "vastScale iqr": pw.vastScale({ scaling: "iqr" }),
    "vastScale vast": pw.vastScale({ scaling: "vast" }),
    paretoScale: pw.paretoScale(),
    "blockScale, their own block": pw.blockScale({ variableGroups: blocks }),
    "featureModeScale sample-std": pw.featureModeScale({ scaling: "sample-std", center: "none" }),
  };
  for (const [name, step] of Object.entries(calls)) {
    const fitted = await pw.fitSteps([step], data(rows));
    const own = await fitted.transform(data(rows));
    const up = await fitted.transform(data(join(X, dead, 1)));
    const change = Array.from(own.X, (v, k) => up.X[k] - v).filter((_, k) => k % rows[0].length >= p);
    close(`${name} (PATworks): a constant channel that moves by 1 moves by 1`, change, column(change.length, 1), 1e-12);
  }
  for (const { spec, center, scale } of numpy.scalers) {
    const { step, ...options } = spec;
    const fitted = await pw.fitSteps([pw.step(step, options)], data(rows));
    for (const add of [0, numpy.moved]) {
      const query = join(Xnew, dead, add);
      const want = query.flatMap((r) => r.map((v, j) => (v - center[j]) / scale[j]));
      close(`${step} ${JSON.stringify(options).slice(0, 48)}${add ? ", moved by 1e-9" : ""}: against NumPy`, (await fitted.transform(data(query))).X, want, 1e-10);
    }
  }
  const { spec, X: levels, scale } = numpy.featureMode;
  const { step, ...options } = spec;
  const [stride] = spec.FeatureShape;
  const out = await (await pw.fitSteps([pw.step(step, options)], data(levels))).transform(data(levels));
  close(`${step} on ${spec.FeatureShape.join(" x ")} channels: one scale per level`, out.X, levels.flatMap((r) => r.map((v, j) => v / scale[Math.floor(j / stride)])), 1e-10);
}
{
  const { groups, groupMeans, scale } = numpy.groupCenter;
  const rows = X.map((r, i) => [...r, ...dead.map((v) => v * groups[i])]);
  const fitted = await pw.groupCenter({ pooledScale: true }).fit(data(rows), { groups });
  close("groupCenter({ pooledScale: true }), constant within the groups: group means", fitted.groupMeans, groupMeans.flat(), 1e-12);
  close("groupCenter({ pooledScale: true }): pooled scale", fitted.scale, scale, 1e-12);
  // Autoscale and Pareto as steps of a model, in folds.
  const make = (prep) => pw.pipeline(prep(), pw.pls({ components: 2 }));
  for (const [name, prep] of [["standardScale", pw.standardScale], ["paretoScale", pw.paretoScale]]) {
    const [a, b] = [await pw.crossValidate(make(prep), data(X, y), { folds: 5 }), await pw.crossValidate(make(prep), data(join(X, dead), y), { folds: 5 })];
    close(`crossValidate, ${name} and pls: RMSECV with constant channels as without`, [b.rmse], [a.rmse], 1e-9);
  }
}

// ------------------------------------------------------------------ 3: the routes that refit
console.log("Routes that refit in folds and resamples");
{
  const plain = data(X, y);
  const full = data(join(X, dead), y);
  const venetian = { method: "venetian", folds: 5 };
  for (const [name, make] of [["pls", pw.pls], ["pcr", pw.pcr]]) {
    const cv = await pw.crossValidate(pw.pipeline(make({ components: 2, scale: true })), full, venetian);
    close(`crossValidate, ${name}: RMSECV against NumPy`, [cv.rmse], [numpy.regression[name].rmsecv], 1e-9);
  }
  const grid = (d) => pw.gridSearch((o) => pw.pipeline(pw.pls({ components: o.components, scale: true, algorithm: o.algorithm })), pw.parameterGrid({ components: [1, 2], algorithm: ALGORITHMS }), d, venetian);
  const [a, b] = [await grid(plain), await grid(full)];
  close("gridSearch over components and algorithms: every score", b.results.map((r) => r.score), a.results.map((r) => r.score), 1e-9);
  const boot = (d) => pw.bootstrapPLS(pw.pipeline(pw.pls({ components: 2, scale: true })), d, { numBootstraps: 50 });
  const [c, e] = [await boot(plain), await boot(full)];
  const intervals = (r) => ["lower", "upper", "simultaneousLower", "simultaneousUpper"].flatMap((k) => Array.from(r.regressionCoefficients[k].values.slice(0, p)));
  close("bootstrapPLS: the intervals of the coefficients", intervals(e), intervals(c), 1e-8);
}

// ------------------------------------------------------------------ 4: exact zeros
console.log("Zero by definition: derivatives and baselines");
{
  const run = async ({ step, ...options }, rows) => {
    const { X, rows: n } = await (await pw.fitSteps([pw.step(step, options)], data(rows))).transform(data(rows));
    return Array.from({ length: n }, (_, i) => Array.from(X.subarray((i * X.length) / n, ((i + 1) * X.length) / n)));
  };
  const name = ({ step, ...options }) => `${step} ${Object.values(options).join(" ")}`;
  const { mirrored, constants, baselines } = patworks.zeros;
  const zero = (Z, columns) => Z.every((r) => columns.every((j) => r[j] === 0));
  for (const step of mirrored.steps) check(`${name(step)}: both ends exactly 0`, zero(await run(step, mirrored.X), mirrored.ends));
  check(`${name(mirrored.even)}: the last channel exactly 0`, zero(await run(mirrored.even, mirrored.X), mirrored.evenEnds));
  for (const step of constants.steps) {
    const Z = await run(step, constants.X);
    check(`${name(step)}: a constant spectrum gives exactly 0`, constants.rows.every((i) => Z[i].every((v) => v === 0)) && Z[4].some((v) => Math.abs(v) > (step.step === "SavGol" ? constants.atLeast : 0)));
  }
  const { step, width, at, expected, absTol } = constants.zeroPadding;
  const [ones] = await run(step, [column(width, 1)]);
  close("... but not beside padding with zeros", at.map((j) => ones[j]), expected, absTol);
  for (const { step: s, zeros } of baselines.steps) check(`${name(s)}: exactly 0 where the baseline touches`, zero(await run(s, baselines.X), zeros));
  let largest = 0;
  for (const c of numpy.zeros) largest = Math.max(largest, apart((await run(c.step, patworks.zeros[c.case].X)).slice(0, 6).flat(), c.expected.flat()));
  check(`${numpy.zeros.length} steps against SciPy (${largest.toExponential(1)})`, largest <= 1e-12);
}
{
  const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
  const [cal, test] = [beer.role("calibration"), beer.role("test")];
  const steps = (token) => preprocessCalls(token).map(({ fn, options }) => (options ? pw[fn](options) : pw[fn]()));
  for (const { chain, model, components, rmsep, rmsecv } of numpy.beer) {
    const make = () => pw.pipeline(...steps(chain), pw[model]({ components }));
    const { rmse } = await (await make().fit(cal)).score(test);
    const cv = await pw.crossValidate(make(), cal, { method: "venetian", folds: 5 });
    close(`beer, ${chain}, ${model} ${components}: RMSEP ${rmsep.toFixed(4)} and RMSECV ${rmsecv.toFixed(4)} from NumPy`, [rmse, cv.rmse], [rmsep, rmsecv], 1e-9);
  }
  // A rubber band leaves nothing at the last channel for a model that scales to work with: README's table, and the same without it.
  const readme = readFileSync(root + "README.md", "utf8");
  const cut = pw.selectRange({ start: cal.axis[0], end: cal.axis[cal.cols - 2] });
  for (const [said, make] of [
    ['`lssvm({ kernel: "linear" })`', () => [pw.lssvm({ kernel: "linear" })]],
    ["`lssvm()`", () => [pw.lssvm()]],
    ['`svr({ kernel: "linear" })`', () => [pw.svr({ kernel: "linear" })]],
    ["`svr()`", () => [pw.svr()]],
    ["`gaussianProcess()`", () => [pw.gaussianProcess()]],
    ["`standardScale()`, `pls({ components: 4 })`", () => [pw.standardScale(), pw.pls({ components: 4 })]],
  ]) {
    const [all, without] = await Promise.all([[], [cut]].map(async (steps) => (await pw.crossValidate(pw.pipeline(pw.snv(), pw.rubberband(), ...steps, ...make()), cal, { folds: 5 })).rmse));
    close(`beer, SNV, rubber band, ${said}: RMSECV as without the last channel`, [all], [without], 1e-9);
    check(`... ${all.toFixed(4)}, as README.md has it`, new RegExp(`^\\| ${said.replace(/[^\w ]/g, "\\$&")} \\| [\\d.]+ \\| ${all.toFixed(4)} \\|$`, "m").test(readme), all);
  }
  // Every chain of a baseline, a scatter correction and a filter before Autoscale.
  const baseline = ["", "linear", "rubberband", "detrend(1)", "detrend(2)", "asls(1e5,0.01)"];
  const scatter = ["", "snv", "msc", "emsc(2)", "rnv(25)", "band(1100,1300)", "peak(1200)", "vector(2)", "range(minmax)", "range(max)"];
  const filter = ["", "sg(15,2,0)", "sg(15,2,1)", "sg(15,2,2)", "nw(5,3,1)", "nw(5,3,2)", "whittaker(1e3)", "mean(5)"];
  let [chains, exact, noise] = [0, 0, []];
  for (const b of baseline) for (const s of scatter) for (const f of filter) {
    const token = [b, s, f].filter(Boolean).join(">") || "none";
    if (parsePreprocess(token) === null) throw new Error(`not a chain of the page: ${token}`);
    const { X } = token === "none" ? cal : await (await pw.fitSteps(steps(token), cal)).transform(cal);
    chains++;
    const sds = Array.from({ length: cal.cols }, (_, j) => {
      const values = Array.from({ length: cal.rows }, (_, i) => X[i * cal.cols + j]);
      const mean = values.reduce((a, v) => a + v, 0) / cal.rows;
      return values.every((v) => v === values[0]) ? 0 : Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / (cal.rows - 1));
    });
    const top = Math.max(...sds);
    if (sds.some((sd) => sd === 0)) exact++;
    if (sds.some((sd) => sd > 0 && sd < 1e-11 * top)) noise.push(token);
  }
  check(`beer: ${chains} chains leave no channel of rounding before Autoscale (${exact} have a constant one)`, chains === 480 && exact > 0 && noise.length === 0, noise.join(", "));
}

// ------------------------------------------------------------------ 5: flat spectra
console.log("Flat spectra: scatter corrections and row normalisers");
{
  const { rounded, scatter, highNorm } = patworks.flat;
  const { described, norms } = numpy.flat;
  const stepOf = ({ step, ...options }) => pw.step(step, options);
  const nameOf = ({ step }) => step;
  const run = async (step, fitOn, rows) => {
    const { X, cols } = await (await pw.fitSteps([stepOf(step)], data(fitOn))).transform(data(rows));
    return rows.map((_, i) => Array.from(X.subarray(i * cols, (i + 1) * cols)));
  };
  const refusal = async (call) => {
    try {
      await call();
      return { message: "accepted" };
    } catch (error) {
      return error;
    }
  };
  const says = (what, error, message, ids, id) =>
    check(`${what}: ${message}`, error.code === "FLAT_SPECTRUM" && (message instanceof RegExp ? message.test(error.message) : error.message === message) && String(error.details?.ids) === String(ids) && error.details?.id === id, `${error.code} ${error.message} ${JSON.stringify(error.details)}`);
  const { noisy, shape } = rounded;
  const good = [shape, shape.map((v) => 2 * v), shape.map((v) => v * v)];
  close("SNV beside a flat spectrum", (await run({ step: "SNV" }, good, [shape]))[0], rounded.snv, rounded.absTol);
  // In units whose squares are no doubles a spectrum with contrast is not flat.
  for (const unit of [1e-300, 1e-170, 1e160]) {
    const rows = good.map((r) => r.map((v) => v * unit));
    for (const step of [{ step: "SNV" }, { step: "RangeNormalizer" }, { step: "SubsetSNV", variables: rounded.variables }, { step: "CenteredVectorNormalizer" }]) {
      const [here, one] = [(await run(step, rows, rows)).flat(), (await run(step, good, good)).flat()];
      close(`${nameOf(step)} in units of ${unit}: as in units of 1`, here, one, 1e-12 * Math.max(...one.map(Math.abs)));
    }
    says(`SNV in units of ${unit}`, await refusal(() => run({ step: "SNV" }, rows, [rows[0], noisy.map((v) => v * unit)])), "SNV is undefined for flat spectra: s2.", ["s2"]);
  }
  // MSC stops earlier, at PATworks' rank test of its reference beside a column of ones.
  const small = await refusal(() => run({ step: "MSC" }, good.map((r) => r.map((v) => v * 1e-16)), [shape]));
  check("MSC in units of 1e-16: no reference, not a flat spectrum", small.code === "INVALID_STEP" && small.message.includes("SingularReference"), `${small.code} ${small.message}`);
  const subset = { step: "SubsetSNV", variables: rounded.variables };
  // At a fit, at a prediction, in the folds of a cross-validation: by name.
  const chain = (step) => pw.pipeline(stepOf(step), pw.pls({ components: 1 }));
  for (const step of [{ step: "SNV" }, { step: "MSC" }, { step: "EMSC", Order: 1 }, { step: "RangeNormalizer" }]) {
    const name = nameOf(step);
    says(`${name}, fit`, await refusal(() => chain(step).fit(data([...good, noisy], [1, 2, 3, 4]))), `${name} is undefined for flat spectra: s4.`, ["s4"]);
    const fitted = await chain(step).fit(data(good, [1, 2, 3]));
    says(`${name}, predict`, await refusal(() => fitted.predict(data([shape, noisy]))), `${name} is undefined for flat spectra: s2.`, ["s2"]);
    const { values, failed } = await fitted.predict(data([shape, noisy]), { onError: "row" });
    check(`${name}, predict with onError "row": only the flat one fails`, Number.isFinite(values[0]) && Number.isNaN(values[1]) && failed.length === 1);
  }
  const many = [...good, ...good.map((r) => r.map((v, j) => v + j)), noisy];
  says("SNV, crossValidate", await refusal(() => pw.crossValidate(chain({ step: "SNV" }), data(many, [1, 2, 3, 4, 5, 6, 7]), { method: "venetian", folds: 3 })), "SNV is undefined for flat spectra: s7.", ["s7"]);
  for (const step of [subset, { step: "CenteredVectorNormalizer" }]) {
    const zero = "patworks:preprocessing:ZeroNormalizationScale";
    says(nameOf(step), await refusal(() => run(step, good, [shape, noisy])), /^Selected spectral variables have zero .*row s2.*\(patworks:preprocessing:ZeroNormalizationScale\)$/, ["s2"], zero);
    const Z = await run({ ...step, zeroScale: "zero" }, good, [shape, noisy]);
    check(`${nameOf(step)}, zeroScale "zero": zeros for it`, Z[1].every((v) => v === 0) && Z[0].some((v) => v !== 0));
  }
  // Weighted: flat only where the weight is not 0.
  for (const { step, expected } of numpy.flat.scatter) {
    const name = nameOf(step);
    const Z = await run(step, scatter.X, scatter.X);
    close(`weighted ${name} against NumPy`, Z.flat(), expected.flat(), 1e-9);
    const masked = scatter.flat[3];
    says(`weighted ${name}, first step`, await refusal(() => chain(step).fit(data([...scatter.X, masked, scatter.X[1], masked], [1, 2, 3, 4, 5, 6, 7, 8, 9]))), `${name} is undefined for spectra s7, s9: they are flat on the channels it uses.`, ["s7", "s9"]);
    // Constant on the first 14 channels, after the filter on the first 12.
    const start = masked.map((v, j) => (j < 14 ? 3 : v + j));
    const own = { ...step, Weights: step.Weights.map((_, j) => (j < 12 ? 1 : 0)) };
    const later = pw.fitSteps([pw.savgol({ window: 5, polyOrder: 2 }), stepOf(own)], data(scatter.X));
    says(`weighted ${name} after a filter`, await refusal(async () => (await later).transform(data([scatter.X[0], start]))), `${name} is undefined for spectrum s2: it is flat on the channels it uses.`, ["s2"]);
    const report = await pw.normalizationReport([stepOf(step)], data([scatter.X[0], ...scatter.flat]), { fitOn: data(scatter.X) });
    check(`normalizationReport of weighted ${name}: divisor 0, needs review`, String(report.scans.map((s) => s.needsReview)) === "false,true,true,true,true" && report.scans.slice(1).every((s) => s.divisor === 0));
  }
  // Nothing of the reference in the spectrum.
  const emsc = { step: "EMSC", Reference: described.reference };
  for (let i = 1; i < described.X.length; i++) {
    says(`EMSC of a spectrum of baseline terms (${i})`, await refusal(() => run(emsc, [described.X[i]], [described.X[i]])), "EMSC is undefined for spectrum s1: it has no slope against the reference, as when the baseline terms describe a spectrum completely.", ["s1"]);
  }
  close("EMSC of the same with a trace of the reference: the reference", (await run(emsc, described.almost, described.almost)).flat(), described.almost.flatMap(() => described.reference), 1e-7);
  says("MSC of a spectrum uncorrelated with the reference", await refusal(() => run({ step: "MSC", Reference: described.even }, [described.odd], [described.odd])), "MSC is undefined for spectrum s1: it has no slope against the reference.", ["s1"]);
  const branches = [["a", stepOf(emsc)], ["b", pw.meanCenter()]];
  says("EMSC in a branch", await refusal(() => pw.fitSteps([pw.featureUnion(branches)], data([described.almost[2], described.X[2]]))), 'Branch "a": EMSC is undefined for spectrum s2: it has no slope against the reference, as when the baseline terms describe a spectrum completely.', ["s2"]);
  // README, *Flat spectra*: behind these the scan is rounding, and SNV takes it; behind a linear baseline it is 0.
  const behind = (base) => refusal(() => pw.fitSteps([base, pw.snv()], data([...good, shape.map(() => 2.7)])));
  for (const [name, base] of Object.entries({ "detrend()": pw.detrend({ order: 1 }), "asls()": pw.asls(), "arpls()": pw.arpls(), "airpls()": pw.airpls() })) {
    const { message } = await behind(base);
    check(`a scan without contrast behind ${name} is not refused, as the README says`, message === "accepted", message);
  }
  says("... behind linearBaseline()", await behind(pw.linearBaseline()), "SNV is undefined for flat spectra: s4.", ["s4"]);
  // Norms.
  close("vectorNormalize, L100 (PATworks)", (await run(highNorm.step, highNorm.X, highNorm.X)).flat(), highNorm.X.flatMap(() => highNorm.expected), highNorm.absTol);
  for (const { lNorm, X, expected } of norms) close(`vectorNormalize, L${lNorm} at the edge of a double`, (await run({ step: "VectorNormalizer", lNorm }, X, X)).flat(), expected.flat(), 1e-15);
}

console.log(failures ? `\n${failures} of ${count} checks failed.` : `\nConstant channels, exact zeros and flat spectra: ${count} checks passed.`);
process.exit(failures ? 1 : 0);
