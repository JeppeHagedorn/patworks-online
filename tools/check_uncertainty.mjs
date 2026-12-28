#!/usr/bin/env node
// Prediction intervals, limit of detection, bootstrap and paired comparison
// end to end, through the built WebAssembly modules: pw.splitConformal,
// pw.limitOfDetection, pw.pairedModelComparison, pw.bootstrapPLS and
// pw.bootstrapPCA against
//   - the cases of PATworks' MATLAB tests (tools/extract_uncertainty_fixtures.py
//     -> crates/patworks-core/tests/fixtures/uncertainty_patworks.json), with
//     their tolerances and error identifiers, and
//   - an independent NumPy / SciPy recomputation on beer
//     (tools/make_uncertainty_reference.py -> uncertainty_reference.json):
//     conformal splits and widths, detection limits of PLS, PCR and MLR,
//     paired summaries and cluster-bootstrap intervals, bootstrap intervals
//     of PLS (four resampling schemes and interval methods) and PCA;
// then properties of the bootstrap that PATworks' tests check on MATLAB
// randn data (kept replicates, BCa formula, whole groups, jackknife+ ranks),
// the refusals, and timings on beer and at glucose size.
//
//   node tools/check_uncertainty.mjs
//
// Exits non-zero on any failure.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const upstream = fixture("uncertainty_patworks.json");
const reference = fixture("uncertainty_reference.json");
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");
const test = beer.role("test");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : v);
/** Largest difference, absolute below 1 and relative above (NaN and infinities must match). */
const worst = (actual, expected) => {
  const a = Array.from(actual, num);
  const e = Array.from(expected, num);
  if (a.length !== e.length) return Infinity;
  let w = 0;
  for (let i = 0; i < e.length; i++) {
    if (!Number.isFinite(e[i]) || !Number.isFinite(a[i])) {
      if (!Object.is(e[i], a[i]) && !(Number.isNaN(e[i]) && Number.isNaN(a[i]))) return Infinity;
      continue;
    }
    w = Math.max(w, Math.abs(a[i] - e[i]) / Math.max(1, Math.abs(e[i])));
  }
  return w;
};
const within = (what, actual, expected, limit) => {
  const w = worst(actual, expected);
  check(`${what}: max difference ${w.toExponential(2)} (limit ${limit.toExponential(0)})`, w <= limit);
};
const same = (what, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(what, a === e, `got ${a.slice(0, 300)}\n         expected ${e.slice(0, 300)}`);
};
const thrown = async (run) => {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
};
const fails = async (what, run, { code, id }) => {
  const error = await thrown(run);
  const ok = error instanceof pw.PatworksError && (!code || error.code === code) && (!id || error.details?.id === id || error.message.includes(id));
  check(`${what} refused${code ? ` (${code})` : ""}${id ? ` [${id}]` : ""}`, ok, error ? `${error.code}: ${error.message}` : "no error");
};
/** A dataset from rows of numbers. */
const dataset = (rows, y, { ids, groups = null, prefix = "R" } = {}) => {
  const p = rows[0].length;
  return new pw.Dataset({
    name: "fixture",
    axis: Float64Array.from({ length: p }, (_, j) => j + 1),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(rows.flat()),
    y: Float64Array.from(y),
    ids: ids ?? y.map((_, i) => `${prefix}${i + 1}`),
    roles: y.map(() => "calibration"),
    sourceRows: y.map((_, i) => i),
    source: {},
    groups,
  });
};
const flat = (m) => m.values;
/** Rows `kept` of a { rows, cols, values } matrix, row-major. */
const keptRows = (m, kept) => kept.flatMap((i) => Array.from(m.values.subarray(i * m.cols, (i + 1) * m.cols)));
const ms = (t0) => (performance.now() - t0).toFixed(0);

// ============================================================ split conformal
console.log("split conformal: PATworks' tests (ConformalExpansionTest)");
{
  const d = upstream.conformal.data;
  const template = pw.pipeline(pw.pls({ components: d.components }));
  const training = dataset(d.X, d.y);
  const base = await template.fit(training);
  const calX = dataset(d.Xcal, d.Xcal.map(() => 0), { prefix: "K" });
  const basePred = (await base.predict(calX)).values;
  const calibration = dataset(d.Xcal, Array.from(basePred, (p, i) => p + d.calibrationOffsets[i]), { prefix: "K" });
  const testRows = dataset(d.Xtest, d.Xtest.map(() => 0), { prefix: "Q" });
  base.dispose();
  for (const c of upstream.conformal.cases) {
    if (c.coverage !== undefined && c.expect?.width !== undefined) {
      const fitted = await pw.splitConformal(template, { coverage: c.coverage }).fitCalibration(training, calibration);
      const r = await fitted.predict(testRows);
      const width = num(c.expect.width);
      const lowerOk = worst(r.lower, Array.from(r.values, (v) => v - width)) <= c.absTol;
      const upperOk = worst(r.upper, Array.from(r.values, (v) => v + width)) <= c.absTol;
      check(
        `PATworks ${c.name}: width ${r.width} (expected ${width}), rank ${r.quantileRank}, unbounded ${r.unbounded}`,
        lowerOk && upperOk && r.unbounded === c.expect.unbounded && (c.expect.quantileRank === undefined || r.quantileRank === c.expect.quantileRank),
      );
      fitted.dispose();
    } else if (c.coverages) {
      const fitted = await pw.splitConformal(template).fitCalibration(training, calibration);
      const [small, large] = await Promise.all(c.coverages.map((coverage) => fitted.predict(testRows, { coverage })));
      check(`PATworks ${c.name}: the ${c.coverages[1]} interval contains the ${c.coverages[0]} one`, large.lower.every((v, i) => v <= small.lower[i]) && large.upper.every((v, i) => v >= small.upper[i]));
      fitted.dispose();
    } else if (c.shift) {
      const shifted = dataset(d.Xcal, Array.from(calibration.y, (v) => v + c.shift), { prefix: "K" });
      const wrapper = pw.splitConformal(template, { coverage: c.coverage });
      const first = await wrapper.fitCalibration(training, calibration);
      const second = await wrapper.fitCalibration(training, shifted);
      const [p1, p2] = [await first.predict(testRows), await second.predict(testRows)];
      check(`PATworks ${c.name}: same point predictions, wider intervals`, worst(p2.values, p1.values) <= c.absTol && p2.width > p1.width);
      first.dispose();
      second.dispose();
    } else if (c.seed === 33) {
      const fitted = await pw.splitConformal(template, { calibrationFraction: c.calibrationFraction, seed: c.seed }).fit(training);
      const all = [...fitted.trainingIndices, ...fitted.calibrationIndices].sort((a, b) => a - b);
      const mean = [0, 1].map((j) => fitted.trainingIndices.reduce((s, i) => s + d.X[i][j], 0) / fitted.trainingIndices.length);
      check(
        `PATworks ${c.name}: ${fitted.calibrationIndices.length} calibration rows, disjoint, all rows, model centred on the training rows`,
        fitted.calibrationIndices.length === c.expect.calibrationRows && fitted.calibrationIndices.every((i) => !fitted.trainingIndices.includes(i)) && all.every((v, i) => v === i) && worst(fitted.model.xMean, mean) <= c.absTol,
      );
      fitted.dispose();
    } else if (c.groups) {
      const grouped = dataset(c.X, c.y, { groups: c.groups.map(String) });
      const fitted = await pw.splitConformal(template, { calibrationFraction: c.calibrationFraction, groups: true }).fit(grouped);
      const train = new Set(fitted.trainingIndices.map((i) => c.groups[i]));
      const calGroups = new Set(fitted.calibrationIndices.map((i) => c.groups[i]));
      check(
        `PATworks ${c.name}: groups on one side, ${fitted.calibrationCount} group scores (${calGroups.size} groups held out), unit ${fitted.calibrationUnit}`,
        [...calGroups].every((g) => !train.has(g)) && fitted.calibrationCount === calGroups.size && fitted.calibrationCount === c.expect.calibrationCount && fitted.calibrationUnit === c.expect.calibrationUnit,
      );
      fitted.dispose();
    }
  }
}

console.log("\nsplit conformal: independent NumPy reference on beer (SNV + PLS 4)");
for (const c of reference.conformal) {
  const data = c.groups ? new pw.Dataset({ ...cal, groups: c.groups, groupName: "pair" }) : cal;
  const t0 = performance.now();
  // PATworks' defaults case: no options at all (CalibrationFraction 0.25, Seed 2300, Coverage 0.95).
  const wrapper = c.defaults
    ? pw.splitConformal(pw.pipeline(pw.snv(), pw.pls({ components: 4 })))
    : pw.splitConformal(pw.pipeline(pw.snv(), pw.pls({ components: 4 })), { calibrationFraction: c.calibrationFraction, seed: c.seed, groups: Boolean(c.groups) });
  const fitted = await wrapper.fit(data);
  const elapsed = ms(t0);
  if (c.defaults) {
    const { coverage, method, calibrationFraction, seed, groups } = fitted.describe();
    same(`${c.name}: the defaults (SplitConformalRegressor.m: Coverage 0.95, Method marginal, CalibrationFraction 0.25, Seed 2300, no GroupField)`, { coverage, method, calibrationFraction, seed, groups }, { coverage: 0.95, method: "marginal", calibrationFraction: 0.25, seed: 2300, groups: false });
    const r = await fitted.predict(test);
    check(`  predict() at the default coverage: rank ${r.quantileRank} of ${fitted.calibrationCount} scores, unbounded`, r.coverage === 0.95 && r.quantileRank === c.intervals[0].rank && r.unbounded === (num(c.intervals[0].width) === Infinity));
  }
  same(`${c.name}: the calibration rows (makeSplits holdout on mt19937ar)`, fitted.calibrationIds, c.calibrationIds);
  within(`${c.name}: sorted calibration scores (${fitted.calibrationCount} ${fitted.calibrationUnit}, ${elapsed} ms)`, fitted.calibrationScores, c.scores, 1e-10);
  for (const iv of c.intervals) {
    const r = await fitted.predict(test, { coverage: iv.coverage });
    check(`  coverage ${iv.coverage}: rank ${r.quantileRank} (expected ${iv.rank})`, r.quantileRank === iv.rank);
    within(`  coverage ${iv.coverage}: lower limits of the 20 test rows`, r.lower, c.testPrediction.map((p) => p - num(iv.width)), 1e-10);
    within(`  coverage ${iv.coverage}: upper limits`, r.upper, c.testPrediction.map((p) => p + num(iv.width)), 1e-10);
  }
  const joint = await pw.splitConformal(pw.pipeline(pw.snv(), pw.pls({ components: 4 })), { calibrationFraction: c.calibrationFraction, seed: c.seed, groups: Boolean(c.groups), method: "joint" }).fit(data);
  within(`${c.name}: method "joint" gives the marginal widths for one response`, [joint.interval(0.8).width], [fitted.interval(0.8).width], 1e-12);
  const evaluation = await pw.evaluate(test, await fitted.predict(test));
  check(`${c.name}: evaluate() scores the interval predictions (RMSEP ${evaluation.rmse.toFixed(4)})`, Number.isFinite(evaluation.rmse));
  fitted.dispose();
  joint.dispose();
}
{
  // Groups split across the two parts: PATworks keeps them whole only with
  // GroupField; without groups: true the fitted model says so.
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
  const lots = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `lot${Math.floor(i / 4)}`), groupName: "lot" });
  const loose = await pw.splitConformal(template).fit(lots);
  const shared = new Set(loose.trainingIndices.map((i) => lots.groups[i]));
  const across = new Set(loose.calibrationIndices.map((i) => lots.groups[i]).filter((g) => shared.has(g))).size;
  check(`a grouped dataset, groups: false: ${across} lots on both sides, warned in warnings and describe()`, across > 0 && loose.warnings.length === 1 && loose.warnings[0].startsWith(`${across} of 10 groups (lot)`) && /groups: true/.test(loose.warnings[0]) && JSON.stringify(loose.describe().warnings) === JSON.stringify(loose.warnings), loose.warnings.join(" | "));
  const whole = await pw.splitConformal(template, { groups: true }).fit(lots);
  check("the same with groups: true: no warning", whole.warnings.length === 0);
  const plain = await pw.splitConformal(template).fit(cal);
  check("a dataset without groups: no warning", plain.warnings.length === 0);
  const leaky = await pw.splitConformal(template).fitCalibration(lots.take([0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14]), lots.take([3, 7, 11, 15]));
  check("fitCalibration with shared groups: warned", leaky.warnings.length === 1 && leaky.warnings[0].startsWith("4 of 4 groups"));
  const apart = await pw.splitConformal(template).fitCalibration(lots.take([...Array(28).keys()]), lots.take([28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39]));
  check("fitCalibration with disjoint groups, groups: false: no warning", apart.warnings.length === 0, apart.warnings.join(" | "));
  apart.dispose();
  // score(dataset, { weights }) is PATworks' score(X, Y, SampleWeights=w).
  const w = test.ids.map((_, i) => 1 + (i % 3));
  const weighted = await plain.score(test, { weights: w });
  const viaEvaluate = await pw.evaluate(test, await plain.model.predict(test), { weights: w });
  within("score with weights equals evaluate's weighted R²", [weighted, await plain.score(test, { sampleWeights: w })], [viaEvaluate.r2, viaEvaluate.r2], 1e-12);
  check("  and differs from the unweighted R²", Math.abs(weighted - (await plain.score(test))) > 1e-6);
  await fails("crossValidate of a splitConformal template", () => pw.crossValidate(pw.splitConformal(template), cal), { code: "INVALID_OPTION" });
  await fails("crossValidate of a string", () => pw.crossValidate("pls", cal), { code: "INVALID_OPTION" });
  await fails("crossValidate of a fitted splitConformal that carries steps", () => pw.crossValidate(Object.assign(Object.create(Object.getPrototypeOf(plain)), { steps: template.steps }), cal), { code: "INVALID_OPTION" });
  {
    // A fitted pipeline, or { steps }: its template is cross-validated (as before this port).
    const tpl = pw.pipeline(pw.snv(), pw.pls({ components: 2 }));
    const base = await pw.crossValidate(tpl, cal, { folds: 5 });
    const fittedTpl = await tpl.fit(cal);
    const viaFitted = await pw.crossValidate(fittedTpl, cal, { folds: 5 });
    const viaSteps = await pw.crossValidate({ steps: [pw.snv(), pw.pls({ components: 2 })] }, cal, { folds: 5 });
    within("crossValidate of a fitted pipeline and of { steps } equal its template's", [viaFitted.rmse, viaSteps.rmse, ...viaFitted.rmsecv], [base.rmse, base.rmse, ...base.rmsecv], 0);
    await fails("crossValidate of { steps } without a model", () => pw.crossValidate({ steps: [pw.snv()] }, cal), { code: "UNSUPPORTED_PIPELINE" });
    fittedTpl.dispose();
  }
  for (const f of [loose, whole, plain, leaky]) f.dispose();
}
{
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
  await fails("a classifier template", () => pw.splitConformal(pw.pipeline(pw.plsda({ components: 2 }))), { id: "patworks:regression:ConformalEstimator" });
  await fails("a fitted pipeline as template", async () => pw.splitConformal(await template.fit(cal)), { id: "patworks:regression:ConformalEstimator" });
  await fails("coverage 1", () => pw.splitConformal(template, { coverage: 1 }), { code: "INVALID_OPTION" });
  await fails('method "conditional"', () => pw.splitConformal(template, { method: "conditional" }), { code: "INVALID_OPTION" });
  await fails("groups: true on a dataset without groups", () => pw.splitConformal(template, { groups: true }).fit(cal), { code: "NO_GROUPS" });
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${i % 4}`), groupName: "lot" });
  await fails("training and calibration sharing a group", () => pw.splitConformal(template, { groups: true }).fitCalibration(grouped.take([0, 1, 2, 3, 4, 5]), grouped.take([6, 7, 8, 9])), { id: "patworks:regression:ConformalGroupLeakage" });
  const fitted = await pw.splitConformal(template).fit(cal);
  fitted.dispose();
  await fails("predict after dispose()", () => fitted.predict(test), { code: "STALE_HANDLE" });
}

// ============================================================ limit of detection
console.log("\nlimitOfDetection: PATworks' tests (CalibrationTransferDiagnosticsTest)");
const lodPipeline = (c) => {
  const steps = (c.steps ?? []).map(({ step, ...o }) => pw.step(step, o));
  const model = c.model === "pls" ? pw.pls({ components: c.components }) : c.model === "pcr" ? pw.pcr({ components: c.components }) : pw.mlr();
  return pw.pipeline(...steps, model);
};
for (const c of upstream.lod) {
  const data = dataset(c.X, c.y);
  const fitted = await lodPipeline(c).fit(data);
  const options = { ...c.options };
  if (c.error) {
    await fails(`PATworks ${c.name}`, () => pw.limitOfDetection(fitted, data, options), { id: c.error });
    fitted.dispose();
    continue;
  }
  if (c.cvOffsets) options.cvPredictions = c.y.map((v, i) => v + c.cvOffsets[i]);
  if (c.scale) {
    const scaled = dataset(c.X, c.y.map((v) => v * c.scale));
    const fitted2 = await lodPipeline(c).fit(scaled);
    const r1 = await pw.limitOfDetection(fitted, data, options);
    const r2 = await pw.limitOfDetection(fitted2, scaled, c.scaledOptions);
    within(`PATworks ${c.name}: LODMin x 1000, sensitivity / 1000`, [r2.lodMin / 1000, r2.sensitivity * 1000], [r1.lodMin, r1.sensitivity], c.relTol);
    fitted2.dispose();
  } else if (c.testX) {
    for (const s of c.testScales) {
      const testData = dataset(c.testX.map((row) => row.map((v) => v * s)), c.testY, { prefix: "T" });
      const r = await pw.limitOfDetection(fitted, data, { ...options, test: testData });
      within(`PATworks ${c.name}: test signal x ${s}`, [r.testPseudounivariateLod], [c.expect.testPseudounivariateLod], c.absTol.testPseudounivariateLod);
    }
  } else if (c.steps) {
    // The pipeline's limits equal those of its model on the preprocessed rows.
    const scaled = await pw.preprocess(data, c.steps.map(({ step, ...o }) => pw.step(step, o)));
    const inner = await pw.pipeline(pw.pcr({ components: c.components })).fit(scaled);
    const a = await pw.limitOfDetection(fitted, data, options);
    const b = await pw.limitOfDetection(inner, scaled, options);
    within(`PATworks ${c.name}: pipeline LODMax equals its estimator's on the preprocessed rows`, [a.lodMax], [b.lodMax], c.relTol);
    check(`  sensitivityDomain "${a.sensitivityDomain}"`, a.sensitivityDomain === "estimator-input-after-prefix");
    inner.dispose();
  } else {
    const r = await pw.limitOfDetection(fitted, data, options);
    for (const [key, expected] of Object.entries(c.expect)) {
      if (key === "loqMaxOverLodMax") within(`PATworks ${c.name}: LOQMax / LODMax`, [r.loqMax / r.lodMax], [expected], c.absTol[key]);
      else if (typeof expected === "string") check(`PATworks ${c.name}: ${key} "${r[key]}"`, r[key] === expected);
      else within(`PATworks ${c.name}: ${key}`, Array.isArray(expected) ? r[key] : [r[key]], Array.isArray(expected) ? expected : [expected], c.absTol[key]);
    }
  }
  fitted.dispose();
}

console.log("\nlimitOfDetection: independent NumPy reference on beer");
for (const c of reference.lod) {
  const steps = c.steps === "snv" ? [pw.snv()] : c.steps === "select" ? [pw.selectFeatures({ features: c.columns })] : [];
  const model = c.model === "pls" ? pw.pls({ components: c.components }) : c.model === "pcr" ? pw.pcr({ components: c.components }) : pw.mlr();
  const fitted = await pw.pipeline(...steps, model).fit(cal);
  const options = {};
  if ("multiplier" in c.options) options.multiplier = c.options.multiplier;
  if (c.options.spectralVariance) options.spectralVariance = c.options.spectralVariance;
  if (c.options.test) options.test = test;
  if (c.options.blankSpectra) options.blankSpectra = test;
  if (c.options.legacy) options.legacy = true;
  if (c.options.cvPredictions) {
    const cv = await pw.crossValidate(pw.pipeline(...steps, model), cal, { method: "venetian", folds: 5 });
    within(`${c.name}: the CV predictions themselves`, cv.predictions.values, c.cvPredictions, 1e-10);
    options.cvPredictions = cv.predictions;
  }
  const t0 = performance.now();
  const r = await pw.limitOfDetection(fitted, cal, options);
  const elapsed = ms(t0);
  const keys = Object.keys(c.expect).filter((k) => typeof c.expect[k] !== "string" && k !== "leverage");
  within(`${c.name} (${elapsed} ms): ${keys.join(", ")}`, keys.map((k) => r[k]), keys.map((k) => c.expect[k]), 1e-9);
  within(`  leverage of the 40 calibration rows`, r.leverage, c.expect.leverage, 1e-9);
  same(`  variance sources`, [r.spectralVarianceSource, r.responseVarianceSource], [c.expect.spectralVarianceSource, c.expect.responseVarianceSource]);
  if (!Object.keys(c.options).length) {
    same("  the defaults (limitOfDetection.m: Multiplier 3.3, Alpha and Beta 0.05, LOQFactor 10/3.3, Legacy false)", [r.multiplier, r.alpha, r.beta, r.loqFactor, r.legacy], [3.3, 0.05, 0.05, 10 / 3.3, false]);
  }
  fitted.dispose();
}
{
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
  await fails("a disposed model", async () => {
    const f = await pw.pipeline(pw.pls({ components: 2 })).fit(cal);
    f.dispose();
    return pw.limitOfDetection(f, cal);
  }, { id: "patworks:metrics:LODModel" });
  await fails("a template, not a fitted model", () => pw.limitOfDetection(pw.pipeline(pw.pls({ components: 2 })), cal), { id: "patworks:metrics:LODModel" });
  await fails("legacy without blanks", () => pw.limitOfDetection(fitted, cal, { legacy: true }), { id: "patworks:metrics:LODLegacy" });
  await fails("an unknown option", () => pw.limitOfDetection(fitted, cal, { blanks: cal }), { code: "INVALID_OPTION" });
  await fails("cvPredictions of other rows", () => pw.limitOfDetection(fitted, cal, { cvPredictions: { ids: ["X1"], values: [1] } }), { id: "patworks:metrics:LODCVPredictions" });
  const thrice = Array.from(cal.y).flatMap((v) => [v, v + 1, v - 1]);
  const splits = (await pw.makeSplits(cal.rows, { method: "kfold", numFolds: 4, numRepeats: 2 })).splits;
  const repeated = await pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), cal, { splits, scoring: "rmse" });
  check("repeated folds give every id twice", repeated.pooledPredictions.ids.length === 2 * cal.rows && new Set(repeated.pooledPredictions.ids).size === cal.rows);
  for (const [what, cvPredictions] of [["with three values per id", { ids: cal.ids, values: thrice }], ["with fewer values than ids", { ids: cal.ids, values: thrice.slice(1, cal.rows) }], ["of repeated folds, two for every id", repeated.pooledPredictions]]) {
    await fails(`cvPredictions ${what}`, () => pw.limitOfDetection(fitted, cal, { cvPredictions }), { id: "patworks:metrics:LODCVPredictions" });
  }
  await fails("pcr() without intercept", async () => pw.limitOfDetection(await pw.pipeline(pw.pcr({ components: 2, fitIntercept: false })).fit(cal), cal), { id: "patworks:metrics:LODCenteredModel" });
  const own = await pw.limitOfDetection(fitted, cal);
  const other = await pw.limitOfDetection(fitted, test);
  check(`the model's own calibration rows: calibrationMatchesFit, no warning; the test set: flagged and warned`, own.calibrationMatchesFit && own.warnings.length === 0 && !other.calibrationMatchesFit && other.warnings.length === 1 && /not the model's calibration rows/.test(other.warnings[0]), other.warnings.join(" | "));
  const reversed = await pw.limitOfDetection(fitted, cal.take([...Array(cal.rows).keys()].reverse()));
  within("the calibration rows in reverse order: the same limits", [reversed.lodMin, reversed.lodMax], [own.lodMin, own.lodMax], 1e-12);
  check("  and calibrationMatchesFit, no warning (the ids are compared as a set)", reversed.calibrationMatchesFit && reversed.warnings.length === 0);
  const swappedIds = [...cal.ids.slice(1)];
  const swapped = beer.select([...swappedIds, "T1"]);
  const subset = await pw.limitOfDetection(fitted, cal.take([...Array(30).keys()]));
  check(`30 of the 40 calibration rows: flagged (${subset.warnings[0]})`, !subset.calibrationMatchesFit && /10 fitted rows missing/.test(subset.warnings[0] ?? ""));
  const oneOff = await pw.limitOfDetection(fitted, swapped);
  check(`40 rows, one of them not a calibration row: flagged (${oneOff.warnings[0]})`, !oneOff.calibrationMatchesFit && /1 of the given ids not among the fitted ones/.test(oneOff.warnings[0]));
  const blank = await pw.limitOfDetection(fitted, cal, { blankSpectra: test, test, legacy: true });
  check(`legacy with blanks and a test set: sources ${blank.spectralVarianceSource}, ${blank.responseVarianceSource}`, blank.spectralVarianceSource === "legacy-test-column-variance" && blank.responseVarianceSource === "legacy-test-residual" && Number.isFinite(blank.lodMax));
  const blank2 = await pw.limitOfDetection(fitted, cal, { blankSpectra: test });
  check(`blank spectra: source ${blank2.spectralVarianceSource}`, blank2.spectralVarianceSource === "blank-residual");
  fitted.dispose();
}

// ============================================================ paired model comparison
console.log("\npairedModelComparison: PATworks' tests (PairedModelComparisonTest)");
{
  const e = upstream.paired.external;
  const rows = e.ids.map(() => [0]);
  for (const c of upstream.paired.cases.filter((c) => c.name.startsWith("externalData"))) {
    const column = c.column;
    const data = dataset(rows, e.observed.map((o) => o[column]), { ids: e.ids });
    const a = { ids: e.ids, values: e.predictedA.map((p) => p[column]) };
    const order = c.orderB;
    const b = { ids: order.map((k) => e.ids[k]), values: order.map((k) => e.predictedB[k][column]) };
    const r = await pw.pairedModelComparison(data, a, b, { specimenIds: e.specimenIds, batches: e.batches, weights: e.weights, modelNames: ["ordinary", "robust"] });
    const s = r.summary[0];
    const x = c.expect;
    same(`PATworks ${c.name}: pairs, unique samples, missing, zero-weight pairs, weight sum`, [s.pairs, s.uniqueSamples, s.missingPairs, s.zeroWeightPairs, s.weightSum], [x.pairs, x.uniqueSamples, x.missingPairs, x.zeroWeightPairs, x.weightSum]);
    within(`PATworks ${c.name}: RMSE_A, RMSE_B, DeltaMAE, DeltaBias`, [s.rmseA, s.rmseB, s.deltaMAE, s.deltaBias], [x.rmseA, x.rmseB, x.deltaMAE, x.deltaBias], c.absTol);
    same(`PATworks ${c.name}: B's rows of each sample, pairs by batch`, [r.coverage.map((row) => row.rowB), r.byBatch.map((row) => row.pairs)], [x.rowB, x.byBatchPairs]);
    if (x.bySpecimenDeltaRMSENaNAt !== undefined) check(`PATworks ${c.name}: DeltaRMSE of specimen ${r.bySpecimen[x.bySpecimenDeltaRMSENaNAt].specimenId} undefined`, Number.isNaN(r.bySpecimen[x.bySpecimenDeltaRMSENaNAt].deltaRMSE));
    check(`PATworks ${c.name}: no intervals without numBootstraps`, r.intervals.length === 0);
    const single = await pw.pairedModelComparison(data, { ids: [e.ids[1]], values: [a.values[1]] }, { ids: [e.ids[1]], values: [e.predictedB[1][column]] });
    within(`PATworks ${c.name}: one sample alone, DeltaMAE`, [single.summary[0].deltaMAE], [x.singleDeltaMAE], c.absTol);
  }
  {
    const c = upstream.paired.cases.find((c) => c.name.startsWith("completeCase"));
    const data = dataset(rows, e.observed.map((o) => o[1]), { ids: e.ids });
    const r = await pw.pairedModelComparison(data, { ids: e.ids, values: e.predictedA.map((p) => p[1]) }, { ids: e.ids, values: e.ids.map(() => NaN) }, { batches: e.batches, weights: e.weights, ...c.options });
    same(`PATworks ${c.name}: no pairs, no valid replicates, NaN limits`, [r.summary[0].pairs, r.intervals.map((i) => i.validReplicates), r.intervals.every((i) => Number.isNaN(i.lower) && Number.isNaN(i.upper))], [c.expect.pairs, c.expect.validReplicates, true]);
  }
  {
    const c = upstream.paired.cases.find((c) => c.name === "bootstrapDrawsWholeUnitsAndIsPaired");
    const data = dataset(c.ids.map(() => [0]), c.observed, { ids: c.ids });
    const a = { ids: c.ids, values: c.predictedA };
    const b = { ids: c.ids, values: c.predictedB };
    const r = await pw.pairedModelComparison(data, a, b, { batches: c.batches, ...c.options });
    const delta = r.intervals.find((i) => i.metric === "DeltaRMSE");
    same(`PATworks ${c.name}: clusters ${delta.clusters}, valid replicates ${delta.validReplicates}`, [delta.clusters, delta.validReplicates], [c.expect.clusters, c.expect.validReplicates]);
    within(`PATworks ${c.name}: estimate and the limits [-4, -1]`, [delta.estimate, delta.lower, delta.upper], [c.expect.estimate, c.expect.lower, c.expect.upper], c.absTol);
    const swapped = await pw.pairedModelComparison(data, { ids: [...c.ids].reverse(), values: [...c.predictedB].reverse() }, a, { batches: c.batches, ...c.options });
    within(`PATworks ${c.name}: swapping A and B mirrors the limits`, swapped.intervals.flatMap((i) => [i.lower, i.upper]), r.intervals.flatMap((i) => [-i.upper, -i.lower]), c.absTol);
  }
  {
    const c = upstream.paired.cases.find((c) => c.name === "requiresDeclaredIndependentUnits");
    const data = dataset(rows, e.observed.map((o) => o[0]), { ids: e.ids });
    const a = { ids: e.ids, values: e.predictedA.map((p) => p[0]) };
    const b = { ids: e.ids, values: e.predictedB.map((p) => p[0]) };
    for (const x of c.errors) await fails(`PATworks ${c.name} (${JSON.stringify(x.options)})`, () => pw.pairedModelComparison(data, a, b, { batches: x.batches ?? e.batches, ...x.options }), { id: x.error });
  }
}

console.log("\npairedModelComparison: independent NumPy reference on beer");
{
  const ref = reference.paired.cv;
  const folds = { method: "venetian", folds: ref.folds };
  const t0 = performance.now();
  const cvA = await pw.crossValidate(pw.pipeline(pw.pls({ components: ref.a.components })), cal, folds);
  const cvB = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: ref.b.components })), cal, folds);
  within("5-fold CV predictions of PLS 3 (raw) and SNV + PLS 5", [...cvA.predictions.values, ...cvB.predictions.values], [...ref.predictionsA, ...ref.predictionsB], 1e-10);
  const keys = ["pairs", "weightSum", "rmseA", "rmseB", "deltaRMSE", "maeA", "maeB", "deltaMAE", "biasA", "biasB", "deltaBias", "sepA", "sepB", "syxA", "syxB", "slopeA", "slopeB"];
  const bootstrapOptions = ({ numBootstraps, bootstrapUnit, confidence, seed }) => ({ numBootstraps, bootstrapUnit, confidence, seed });
  // The reference's specimen bootstrap uses PATworks' default Seed 2300 and Confidence 0.95: pass neither.
  const { seed: _seed, confidence: _confidence, ...withoutDefaults } = bootstrapOptions(ref.bootstrap);
  const r = await pw.pairedModelComparison(cal, cvA, cvB, { specimenIds: ref.specimenIds, batches: ref.batches, ...withoutDefaults });
  same("the defaults (pairedModelComparison.m: Seed 2300, Confidence 0.95)", [r.seed, r.confidence], [2300, 0.95]);
  const bare = await pw.pairedModelComparison(cal, cvA, cvB);
  same("no options: ModelNames Baseline/Candidate, Response 1, no bootstrap", [bare.modelNames, bare.responseNames, bare.numBootstraps, bare.bootstrapUnit, bare.intervals.length], [["Baseline", "Candidate"], ["Response 1"], 0, "", 0]);
  const elapsed = ms(t0);
  within(`summary (${keys.length} statistics; two CVs and ${ref.bootstrap.numBootstraps} specimen draws in ${elapsed} ms)`, keys.map((k) => r.summary[0][k]), keys.map((k) => ref.summary[k]), 1e-10);
  // Groups come in order of first appearance (fold by fold); the reference lists S0..S19.
  same("specimens in order of first appearance", r.bySpecimen.map((row) => row.specimenId), [...new Set(r.appearances.map((e) => e.specimenId))]);
  const bySpecimen = [...r.bySpecimen].sort((x, y) => Number(x.specimenId.slice(1)) - Number(y.specimenId.slice(1)));
  within("by specimen (20 pairs of rows)", bySpecimen.flatMap((row) => keys.map((k) => row[k])), ref.bySpecimen.flatMap((row) => keys.map((k) => row[k])), 1e-10);
  within("by batch (4 batches)", r.byBatch.flatMap((row) => keys.map((k) => row[k])), ref.byBatch.flatMap((row) => keys.map((k) => row[k])), 1e-10);
  within("specimen bootstrap limits (mt19937ar seed 2300, randi)", r.intervals.flatMap((i) => [i.lower, i.upper]), [0, 1, 2].flatMap((m) => [ref.bootstrap.lower[m], ref.bootstrap.upper[m]]), 1e-10);
  same("clusters with positive weight", r.intervals.map((i) => i.clusters), [20, 20, 20]);
  const weighted = await pw.pairedModelComparison(cal, cvA, cvB, { batches: ref.batches, weights: ref.weights, ...bootstrapOptions(ref.batchBootstrap) });
  within("weighted summary", keys.map((k) => weighted.summary[0][k]), keys.map((k) => ref.weightedSummary[k]), 1e-10);
  within("weighted batch bootstrap limits (seed 7, 90 %)", weighted.intervals.flatMap((i) => [i.lower, i.upper]), [0, 1, 2].flatMap((m) => [ref.batchBootstrap.lower[m], ref.batchBootstrap.upper[m]]), 1e-10);
  const fa = await pw.pipeline(pw.pls({ components: 3 })).fit(cal);
  const fb = await pw.pipeline(pw.snv(), pw.pls({ components: 5 })).fit(cal);
  const pa = await fa.predict(test);
  const pb = await fb.predict(test);
  const reversed = { ids: [...pb.ids].reverse(), values: Float64Array.from(pb.values).reverse() };
  const ext = await pw.pairedModelComparison(test, pa, reversed);
  within("external test-set predictions, B in reverse order", keys.map((k) => ext.summary[0][k]), keys.map((k) => reference.paired.test.summary[k]), 1e-10);
  check(`source "${ext.source}", ${ext.appearances.length} appearances`, ext.source === "external predictions" && ext.appearances.length === 20);
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(() => pw.pipeline(pw.pls({ components: 3 })), [{}], train, inner), cal, folds);
  const self = await pw.pairedModelComparison(cal, cvA, nested);
  within("crossValidate against a nestedValidate of the same model on the same folds: DeltaRMSE 0", [self.summary[0].deltaRMSE], [0], 1e-12);
  await fails("a CV and external predictions", () => pw.pairedModelComparison(cal, cvA, pa), { id: "patworks:metrics:PairEvidence" });
  await fails("different folds", async () => pw.pairedModelComparison(cal, cvA, await pw.crossValidate(pw.pipeline(pw.pls({ components: 3 })), cal, { method: "contiguous", folds: 5 })), { id: "patworks:metrics:PairSplits" });
  await fails("predictions of other samples", () => pw.pairedModelComparison(test, pa, { ids: pa.ids.slice(1), values: pa.values.slice(1) }), { id: "patworks:metrics:PairIdentity" });
  await fails("equal model names", () => pw.pairedModelComparison(cal, cvA, cvB, { modelNames: ["x", "x"] }), { id: "patworks:metrics:PairNames" });
  await fails("a bootstrap unit without its labels", () => pw.pairedModelComparison(cal, cvA, cvB, { numBootstraps: 10, bootstrapUnit: "batch" }), { id: "patworks:metrics:PairBootstrap" });
  fa.dispose();
  fb.dispose();
  nested.outerFolds?.forEach((f) => f.search?.bestEstimator?.dispose());
  // 200,000 external predictions: no Math.max(...) argument spread (RangeError above about 125,000).
  const big = 200000;
  const many = new pw.Dataset({ ...dataset([[0]], [0]), X: new Float64Array(big), y: Float64Array.from({ length: big }, (_, i) => i % 7), ids: Array.from({ length: big }, (_, i) => `B${i}`), roles: new Array(big).fill("calibration"), sourceRows: Array.from({ length: big }, (_, i) => i) });
  const t1 = performance.now();
  const largeRun = await pw.pairedModelComparison(many, { ids: many.ids, values: Float64Array.from(many.y, (v) => v + 1) }, { ids: many.ids, values: Float64Array.from(many.y, (v) => v - 0.5) });
  within(`200,000 paired predictions (${ms(t1)} ms): RMSE 1 and 0.5`, [largeRun.summary[0].rmseA, largeRun.summary[0].rmseB], [1, 0.5], 1e-12);
  const looIds = cal.ids.map((_, i) => i);
  const loo = await pw.pairedModelComparison(cal, { foldIds: looIds, predictions: cvA.predictions }, { foldIds: looIds, predictions: cvB.predictions });
  within("leave-one-out-shaped folds pair the same rows", [loo.summary[0].rmseA, loo.summary[0].rmseB], [r.summary[0].rmseA, r.summary[0].rmseB], 1e-12);
}

console.log("\npairedModelComparison: repeats, hold-outs, time windows");
{
  const { splits: t } = upstream.paired;
  const counted = (rows, n) => rows.reduce((counts, row) => ((counts[row] += 1), counts), new Array(n).fill(0));
  /** A finished run made by hand (fakeCV of PATworks' test). */
  const run = (data, splits, predicted) => {
    const rows = splits.flatMap((split) => split.testIndices);
    return { method: "splits", splits, testCounts: counted(rows, data.rows), foldIds: null, predictions: null, pooledSampleIndices: rows, pooledPredictions: { ids: rows.map((row) => data.ids[row]), values: Float64Array.from(predicted) } };
  };
  const made = ({ rows, observed }) => dataset(Array.from({ length: rows }, () => [0]), observed, { ids: observed.map((v) => `scan${v}`) });
  {
    const data = made(t);
    const [a, b] = [run(data, t.a.splits, t.a.predicted), run(data, t.b.splits, t.b.predicted)];
    const { expect: x } = t;
    const r = await pw.pairedModelComparison(data, a, b);
    same("PATworks matchingRepeatAndPartialCoverage: rows tested 0, 1 and 2 times", r.coverage.map((row) => row.testAppearances), x.testAppearances);
    same("PATworks ... each appearance: row, split, B's split, B's prediction", [r.appearances.map((e) => e.rowA), r.appearances.map((e) => e.split), r.appearances.map((e) => e.candidateSplit), r.appearances.map((e) => e.predictionB)], [x.rowA, x.split, x.candidateSplit, x.predictionB]);
    same("PATworks ... pairs, samples", [r.summary[0].pairs, r.summary[0].uniqueSamples], [x.pairs, x.uniqueSamples]);
    within("PATworks ... RMSE_B = sqrt(28/4)", [r.summary[0].rmseB], [x.rmseB], x.absTol);
    check("a sample tested twice: said, and not beside intervals", /1 of the 6 samples were tested more than once: the 4 pairs are of 3 samples/.test(r.warnings.join()) && !(await pw.pairedModelComparison(data, a, b, { specimenIds: data.ids, bootstrapUnit: "specimen", numBootstraps: 5 })).warnings, r.warnings.join());
    for (const { split, set } of t.conflicts.splits) await fails(`PATworks retainedMembership: other ${Object.keys(set)[0]} of a split`, () => pw.pairedModelComparison(data, a, { ...b, splits: b.splits.map((s, k) => (k === split ? { ...s, ...set } : s)) }), { id: t.conflicts.error });
    await fails("PATworks ... pooled rows in another order", () => pw.pairedModelComparison(data, { ...a, pooledSampleIndices: [...a.pooledSampleIndices].reverse() }, a), { id: t.conflicts.misordered });
    await fails("... with their ids", () => pw.pairedModelComparison(data, { ...a, pooledSampleIndices: [...a.pooledSampleIndices].reverse(), pooledPredictions: { ...a.pooledPredictions, ids: [...a.pooledPredictions.ids].reverse() } }, a), { id: t.conflicts.misordered });
    await fails("a run on another dataset", () => pw.pairedModelComparison(data.take([5, 4, 3, 2, 1, 0]), a, b), { id: "patworks:metrics:PairAlignment" });
  }
  {
    const { identical: c } = t;
    const data = made(c);
    const [a, b] = [run(data, c.splits, c.a), run(data, [...c.splits].reverse(), c.bFlipped)];
    const r = await pw.pairedModelComparison(data, a, b);
    same("PATworks explicitRepeatIDs: repeats of one split pair by their numbers", [r.appearances.map((e) => e.candidateSplit), r.appearances.map((e) => e.repeat), r.appearances.map((e) => e.predictionA)], [c.expect.candidateSplit, c.expect.repeat, r.appearances.map((e) => e.predictionB)]);
    const bare = run(data, c.splits.map(({ trainIndices, testIndices }) => ({ trainIndices, testIndices })), c.a);
    await fails("PATworks ... and not without them", () => pw.pairedModelComparison(data, bare, bare), { id: c.error });
    await fails("numbers in one run alone", () => pw.pairedModelComparison(data, a, bare), { id: c.error });
  }

  const [three, four] = [pw.pipeline(pw.pls({ components: 3 })), pw.pipeline(pw.snv(), pw.pls({ components: 4 }))];
  const both = async (splits, o = {}) => Promise.all([three, four].map((template) => pw.crossValidate(template, cal, { splits, ...o })));
  const stripped = (r) => JSON.stringify(r);
  // Repeats of one and the same split keep their numbers through crossValidate.
  const repeats = await pw.makeSplits(cal, { numFolds: 5, numRepeats: 3 });
  const [ra, rb] = await both(repeats);
  same("crossValidate keeps repeat and fold of the splits", ra.splits.map(({ repeat, fold }) => [repeat, fold]), repeats.splits.map(({ repeat, fold }) => [repeat, fold]));
  const r = await pw.pairedModelComparison(cal, ra, rb, { specimenIds: cal.ids, bootstrapUnit: "specimen", numBootstraps: 200 });
  within("three repeats of five folds: RMSE_A and RMSE_B are the pooled scores of the runs", [r.summary[0].rmseA, r.summary[0].rmseB], [ra.pooledScore, rb.pooledScore], 1e-12);
  same("... 120 pairs of 40 samples, three each", [r.summary[0].pairs, r.summary[0].uniqueSamples, new Set(r.coverage.map((c) => c.testAppearances)).size, r.coverage[0].testAppearances], [120, 40, 1, 3]);
  same("... with the repeat and fold of each", r.appearances.map((e) => [e.repeat, e.foldInRepeat]), repeats.splits.flatMap((s) => s.testIndices.map(() => [s.repeat, s.fold])));
  // One multiplicity for a sample and all its predictions: the interval is that of the mean of its losses.
  const means = cal.ids.map((id) => r.appearances.filter((e) => e.id === id));
  within("... Delta bias by hand from the mean of each sample", [r.intervals.find((i) => i.metric === "DeltaBias").estimate], [means.reduce((sum, list) => sum + list.reduce((s, e) => s + (e.predictionB - e.predictionA) / 3, 0), 0) / 40], 1e-12);
  const self = await pw.pairedModelComparison(cal, ra, ra);
  same("a run with itself: every difference is 0", [self.summary[0].deltaRMSE, self.summary[0].deltaMAE, self.summary[0].deltaBias, self.summary[0].deltaSEP, self.summary[0].deltaSyx], [0, 0, 0, 0, 0]);
  const report = pw.writePairedModelReport(r);
  check("the report's tables have Repeat, FoldInRepeat and TestAppearances", report.files["paired-predictions.csv"].split("\n")[0].includes("Split,CandidateSplit,Repeat,FoldInRepeat,Response") && report.files["sample-coverage.csv"].split("\n")[0].endsWith("TestAppearances"), report.files["paired-predictions.csv"].split("\n")[0]);

  for (const [name, options] of Object.entries({ "a hold-out": { method: "holdout", testFraction: 0.3 }, "time windows with a gap": { method: "time", numFolds: 3, initialTrainSize: 20, testSize: 5, gap: 2 } })) {
    const design = await pw.makeSplits(cal, options);
    const [ha, hb] = await both(design);
    const h = await pw.pairedModelComparison(cal, ha, hb);
    const tested = counted(design.splits.flatMap((s) => s.testIndices), cal.rows);
    check(`${name}: the scores of the runs, and 0 for the rows never tested`, Math.abs(h.summary[0].rmseA - ha.pooledScore) < 1e-12 && Math.abs(h.summary[0].rmseB - hb.pooledScore) < 1e-12 && h.coverage.every((c, i) => c.testAppearances === tested[i]) && tested.includes(0), JSON.stringify(h.summary[0]));
    const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(() => three, [{}], train, inner), cal, { splits: design });
    within(`${name}: a nested validation of the same setting`, [(await pw.pairedModelComparison(cal, ha, nested)).summary[0].deltaRMSE], [0], 1e-12);
  }

  // One partition by its folds, and by its splits alone: the same to the bit, also one of each.
  const venetian = await pw.makeSplits(cal, { method: "venetian", numFolds: 5 });
  const [pa, pb] = await both(venetian, { scoring: "rmse" });
  const [sa, sb] = [pa, pb].map(({ foldIds: _, ...rest }) => rest);
  const o = { specimenIds: cal.ids, bootstrapUnit: "specimen", numBootstraps: 50 };
  // By splits the coverage and the pairs come in the order of the dataset and of the splits, as by folds here.
  const byFolds = stripped(await pw.pairedModelComparison(cal, pa, pb, o));
  same("a partition by its splits = by its folds, to the bit", stripped(await pw.pairedModelComparison(cal, sa, sb, o)), byFolds);
  same("... one by folds, one by splits", [stripped(await pw.pairedModelComparison(cal, pa, sb, o)), stripped(await pw.pairedModelComparison(cal, sa, pb, o))], [byFolds, byFolds]);
  await fails("the same test rows, trained on fewer", async () => pw.pairedModelComparison(cal, pa, await pw.crossValidate(three, cal, { splits: venetian.splits.map(({ trainIndices, testIndices }) => ({ trainIndices: trainIndices.slice(2), testIndices })) })), { id: "patworks:metrics:PairSplits" });
  const moved = { ...pa, predictions: { ...pa.predictions, values: Float64Array.from(pa.predictions.values, (v, i) => v + Number(i === 0)) } };
  await fails("PATworks currentCVAndNested: predictions by row that are not the pooled ones", () => pw.pairedModelComparison(cal, moved, pb), { id: t.outOfFold.error });
  await fails("folds against repeats", () => pw.pairedModelComparison(cal, pa, ra), { id: "patworks:metrics:PairSplits" });
  // The rows of a partition are found by their ids, with a scoring (which keeps the pooled predictions) as without one.
  const turned = cal.take([...cal.ids.keys()].reverse());
  for (const [name, own] of [["with a scoring", {}], ["without", { pooledPredictions: undefined, pooledSampleIndices: undefined }]]) {
    const deltas = [];
    for (const data of [cal, beer, turned]) deltas.push((await pw.pairedModelComparison(data, { ...pa, ...own }, { ...pb, ...own })).summary[0].deltaRMSE);
    within(`a partition ${name} on its rows, on the whole dataset and on its rows in another order`, deltas.slice(1), [deltas[0], deltas[0]], 1e-12);
  }
  await fails("... pooled predictions that are of other samples", () => pw.pairedModelComparison(beer, { ...pa, pooledPredictions: { ...pa.pooledPredictions, ids: [...pa.pooledPredictions.ids].reverse() } }, pb), { id: "patworks:metrics:PairAlignment" });
  // What the warning says to give is taken as it stands.
  const again = await pw.pairedModelComparison(cal, ra, rb);
  const advice = /For an interval give (\{.*?\}), which/.exec(again.warnings.join())?.[1] ?? "null";
  const advised = await pw.pairedModelComparison(cal, ra, rb, new Function("dataset", `return ${advice};`)(cal));
  check("the options that the warning names give an interval", advised.numBootstraps === 1000 && !advised.warnings, advice);
  // Labels of one's own in `repeat` and `fold` say nothing, as before.
  const labelled = venetian.splits.map((split, k) => ({ ...split, repeat: "first", fold: `batch ${k}` }));
  const own = await pw.crossValidate(three, cal, { splits: labelled });
  const plain = await pw.crossValidate(three, cal, { splits: venetian.splits.map(({ trainIndices, testIndices }) => ({ trainIndices, testIndices })) });
  same("splits with labels in repeat and fold: run as those without", [[...own.predictions.values], own.splits], [[...plain.predictions.values], plain.splits]);
}

// ============================================================ bootstrapPLS / bootstrapPCA
console.log("\nbootstrapPLS: independent NumPy reference on beer");
const kept = reference.keptVariables;
const blockKeys = ["original", "lower", "upper", "simultaneousLower", "simultaneousUpper"];
const timings = {};
for (const c of reference.bootstrapPLS) {
  const steps = c.steps === "snv" ? [pw.snv()] : [];
  // PATworks' defaults case: no options; the default block length: blockLength left out.
  const options = c.defaults ? {} : { ...c.options };
  if (c.defaultBlockLength) delete options.blockLength;
  if (c.groups) options.groups = c.groups;
  if (c.query) options.queryX = test;
  const t0 = performance.now();
  const r = await pw.bootstrapPLS(pw.pipeline(...steps, pw.pls({ components: c.components })), cal, options);
  const elapsed = ms(t0);
  timings[c.name] = elapsed;
  if (c.defaults) {
    same("  the defaults (bootstrapPLS.m: 500 draws, BCa with the jackknife, Seed 0, samples, correlation, 0.95, the four quantities)", [r.numBootstraps, r.method, r.jackknife.used, r.seed, r.resample, r.alignment, r.confidence, r.quantities], [500, "bca", true, 0, "samples", "correlation", 0.95, ["loadings", "weights", "reg", "vip"]]);
  }
  if (c.defaultBlockLength) check(`  default block length ${r.blockLength} (max(2, min(n - 1, round(n^(1/3)))) = ${c.options.blockLength})`, r.blockLength === c.options.blockLength);
  same(`${c.name}: the first three resamples (mt19937ar, randi)`, r.resampleIndices.slice(0, 3), c.firstResamples);
  check(`  ${r.numValid} valid of ${r.numBootstraps}, method ${r.method}, jackknife ${r.jackknife.used ? `${r.jackknife.numFits} fits` : "off"} (${elapsed} ms)`, r.numValid === c.options.numBootstraps && r.method === c.options.method);
  for (const [name, key] of [["regression coefficients", "reg"], ["VIP", "vip"], ["loadings", "loadings"], ["weights", "weights"]]) {
    const block = r[{ reg: "regressionCoefficients", vip: "vip", loadings: "loadings", weights: "weights" }[key]];
    const e = c[key];
    const actual = blockKeys.flatMap((k) => keptRows(block[k], kept));
    const expected = blockKeys.flatMap((k) => e[k].flat());
    within(`  ${name}: original, ${c.options.method} limits and sup-t bands (every 9th variable)`, actual, expected, 1e-9);
    within(`  ${name}: sup-t critical values`, block.simultaneousCriticalValue, e.simultaneousCriticalValue, 1e-9);
  }
  if (c.oob) {
    within("  out-of-bag mean, median, counts and RMSE", [...r.oobPrediction.mean, ...r.oobPrediction.median, ...r.oobPrediction.counts, r.oobPrediction.rmse], [...c.oob.mean, ...c.oob.median, ...c.oob.counts, c.oob.rmse], 1e-9);
  } else {
    check("  wild bootstrap: no out-of-bag predictions", r.oobPrediction === undefined);
  }
  if (c.queryPrediction) {
    within("  jackknife+-after-bootstrap limits of the 20 test spectra", [...r.queryPrediction.nominal, ...r.queryPrediction.lower, ...r.queryPrediction.upper], [...c.queryPrediction.nominal, ...c.queryPrediction.lower, ...c.queryPrediction.upper], 1e-9);
  }
}

console.log("\nbootstrapPCA: independent NumPy reference on beer");
for (const c of reference.bootstrapPCA) {
  const t0 = performance.now();
  const r = await pw.bootstrapPCA(c.components, cal, { ...c.options, extraComponents: c.extraComponents });
  within("  t-scaled score reference limits (sd with n - 1, t with n - 1 degrees of freedom)", [...r.scoreAsymptoticLimits.lower, ...r.scoreAsymptoticLimits.upper], [...c.scoreAsymptoticLimits.lower, ...c.scoreAsymptoticLimits.upper], 1e-10);
  const elapsed = ms(t0);
  timings[c.name] = elapsed;
  within(`${c.name} (${elapsed} ms): loadings, limits and sup-t bands (every 9th variable)`, blockKeys.flatMap((k) => keptRows(r.loadings[k], kept)), blockKeys.flatMap((k) => c.loadings[k].flat()), 1e-9);
  within("  scores: original and percentile limits over in-bag appearances", [...r.scores.original.values, ...r.scores.lower.values, ...r.scores.upper.values], [c.scores.original, c.scores.lower, c.scores.upper].flatMap((m) => m.flat()), 1e-9);
  same("  in-bag appearances per sample", Array.from(r.scores.validCounts.values), c.scores.validCounts.flat());
  within("  pooled score limits", [...r.scoreGlobalLimits.lower, ...r.scoreGlobalLimits.upper], [...c.scoreGlobalLimits.lower, ...c.scoreGlobalLimits.upper], 1e-9);
}

console.log("\nbootstrap: properties PATworks' tests check (NativeBootstrapTest), on beer and small data");
{
  // pcaPercentilesMatchIndependentInterpolation, basicIntervals..., bcaMatchesIndependentTextbookFormula
  const q7 = (values, p) => {
    const v = values.filter(Number.isFinite).sort((a, b) => a - b);
    const h = (v.length - 1) * p;
    const lo = Math.floor(h);
    return v[lo] + (h - lo) * (v[Math.ceil(h)] - v[lo]);
  };
  const Phi = (x) => {
    // Abramowitz-Stegun 7.1.26 is too coarse; integrate erf by its series.
    const z = Math.abs(x) / Math.SQRT2;
    let sum = 0;
    let term = z;
    for (let n = 0; n < 200; n++) {
      sum += term / (2 * n + 1);
      term *= (-z * z) / (n + 1);
    }
    const erf = (2 / Math.sqrt(Math.PI)) * sum;
    return x >= 0 ? 0.5 + 0.5 * erf : 0.5 - 0.5 * erf;
  };
  const PhiInv = (p) => {
    let lo = -10;
    let hi = 10;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      if (Phi(mid) < p) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };
  const element = (block, i, j) => block.values[i * block.cols + j];
  const column = (pages, i, j) => Array.from({ length: pages.pages }, (_, b) => pages.values[b * pages.rows * pages.cols + i * pages.cols + j]);
  for (const method of ["percentile", "basic", "bca"]) {
    const r = await pw.bootstrapPCA(2, cal, { numBootstraps: 60, method, confidence: 0.9, keepBootstraps: true, seed: 19 });
    const values = column(r.loadings.bootstraps, 1, 0);
    const theta = element(r.loadings.original, 1, 0);
    let expected;
    if (method === "percentile") expected = [q7(values, 0.05), q7(values, 0.95)];
    else if (method === "basic") expected = [2 * theta - q7(values, 0.95), 2 * theta - q7(values, 0.05)];
    else {
      const jack = column(r.loadings.jackknifeEstimates, 1, 0);
      const n = values.length;
      const frac = Math.max(0.5 / n, Math.min(1 - 0.5 / n, (values.filter((v) => v < theta).length + 0.5 * values.filter((v) => v === theta).length) / n));
      const z = PhiInv(frac);
      const mean = jack.reduce((s, v) => s + v, 0) / jack.length;
      const d = jack.map((v) => mean - v);
      const a = d.reduce((s, v) => s + v ** 3, 0) / (6 * d.reduce((s, v) => s + v * v, 0) ** 1.5);
      const zs = [PhiInv(0.05), PhiInv(0.95)];
      expected = zs.map((zn) => q7(values, Phi(z + (z + zn) / (1 - a * (z + zn)))));
      check(`bca: one jackknife fit per row (${r.jackknife.numFits})`, r.jackknife.numFits === cal.rows && r.method === "bca");
    }
    within(`${method}: loading (2, 1) limits from the kept replicates (PATworks' independent formula)`, [element(r.loadings.lower, 1, 0), element(r.loadings.upper, 1, 0)], expected, method === "bca" ? 1e-9 : 1e-12);
    check(`${method}: valid counts are the finite replicates`, element(r.loadings.validCounts, 1, 0) === values.filter(Number.isFinite).length);
  }
  for (const c of upstream.bootstrap.filter((c) => c.X)) {
    const data = dataset(c.X, c.X.map(() => 0), { groups: c.groups ?? null });
    const options = { ...c.options, ...(c.groups ? { groups: true } : {}) };
    const r = await pw.bootstrapPCA(c.components, data, options);
    if (c.expect.degenerateJackknife) {
      check(
        `PATworks ${c.name}: degenerate jackknife flagged, zero acceleration, lower = original, ${r.scoreGlobalLimits.method}`,
        r.loadings.degenerateJackknife.values.every((v) => v === 1) && r.loadings.acceleration.values.every((v) => v === 0) && worst(r.loadings.lower.values, r.loadings.original.values) <= c.absTol && r.scoreGlobalLimits.method === c.expect.scoreGlobalMethod,
      );
    } else {
      check(`PATworks ${c.name}: ${r.numFailed} failed, ${r.numValid} valid, recorded as ${[...new Set(r.diagnostics.errorIdentifiers.filter(Boolean))].join(", ")}`, r.numFailed > 0 && r.numValid > 0 && r.numFailed + r.numValid === c.expect.total);
    }
  }
  // Small data (NumPy normal draws standing in for MATLAB randn).
  const rng = (() => {
    let s = 317;
    return () => {
      s = (s * 16807) % 2147483647;
      return s / 2147483647;
    };
  })();
  const gauss = () => Math.sqrt(-2 * Math.log(rng())) * Math.cos(2 * Math.PI * rng());
  const small = (n) => {
    const t = Array.from({ length: n }, () => [gauss(), gauss(), gauss()]);
    const load = Array.from({ length: 3 }, () => Array.from({ length: 6 }, gauss));
    const X = t.map((row) => load[0].map((_, j) => row.reduce((s, v, a) => s + v * load[a][j], 0) + 0.05 * gauss()));
    const y = t.map((row) => 2 * row[0] - row[1] + 0.4 * row[2] + 0.03 * gauss());
    return dataset(X, y);
  };
  const d18 = small(18);
  {
    const c = upstream.bootstrap.find((c) => c.name.startsWith("groupsRemainWhole"));
    const grouped = new pw.Dataset({ ...d18, groups: c.groups, groupName: "specimen" });
    const r = await pw.bootstrapPCA(c.components, grouped, { ...c.options, groups: true });
    const whole = r.resampleIndices.every((rows) => {
      const counts = new Map();
      rows.forEach((i) => counts.set(c.groups[i], (counts.get(c.groups[i]) ?? 0) + 1));
      return [...counts.values()].every((v) => v % 3 === 0);
    });
    check(`PATworks ${c.name}: whole groups in every draw, ${r.jackknife.numFits} jackknife fits, ${r.numGroups} groups`, whole && r.jackknife.numFits === c.expect.jackknifeNumFits && r.numGroups === c.expect.numGroups);
  }
  {
    const c = upstream.bootstrap.find((c) => c.name.startsWith("jackknifePlusLimits"));
    const d19 = small(19);
    for (const run of c.runs) {
      const d = run.rows === 18 ? d18 : d19;
      const r = await pw.bootstrapPLS(c.components, d, { ...c.options, confidence: run.confidence, queryX: d.take([0, 1, 2]) });
      const q = r.queryPrediction;
      const finite = Array.from(q.lower).every(Number.isFinite) && Array.from(q.upper).every(Number.isFinite);
      const infinite = Array.from(q.lower).every((v) => v === -Infinity) && Array.from(q.upper).every((v) => v === Infinity);
      check(`PATworks ${c.name}: ${run.rows} rows at ${run.confidence}: ${run.finite ? "finite" : "-Inf and +Inf"} limits`, run.finite ? finite && q.lower.every((v, i) => v < q.upper[i]) : infinite);
    }
  }
  {
    const c = upstream.bootstrap.find((c) => c.name === "disabledJackknifeReportsBcFallback");
    const r = await pw.bootstrapPCA(c.components, d18, c.options);
    check(`PATworks ${c.name}: requested ${r.requestedMethod}, used ${r.method}, "${r.methodFallback}"`, r.requestedMethod === c.expect.requestedMethod && r.method === c.expect.method && !r.jackknife.used && r.loadings.acceleration.values.every((v) => v === 0));
  }
  {
    // inBagScoreCountsRetainOriginalRowsAndMultiplicity
    const r = await pw.bootstrapPCA(2, d18, { numBootstraps: 50, method: "percentile", keepBootstraps: true, seed: 8 });
    const counts = new Array(18).fill(0);
    r.resampleIndices.forEach((rows, b) => r.diagnostics.success.values[b] && rows.forEach((i) => counts[i]++));
    same("PATworks inBagScoreCountsRetainOriginalRowsAndMultiplicity: score valid counts are the in-bag appearances", Array.from({ length: 18 }, (_, i) => r.scores.validCounts.values[i * 2]), counts);
  }
  {
    // plsRegressionAndVipAreInvariantToComponentAlignment
    const plain = await pw.bootstrapPLS(2, d18, { numBootstraps: 50, method: "percentile", alignment: "none", keepBootstraps: true, seed: 9 });
    const aligned = await pw.bootstrapPLS(2, d18, { numBootstraps: 50, method: "percentile", alignment: "procrustes", keepBootstraps: true, seed: 9 });
    const fit = await pw.pipeline(pw.pls({ components: 2 })).fit(d18);
    check("PATworks plsRegressionAndVipAreInvariantToComponentAlignment: identical coefficient and VIP replicates", worst(aligned.regressionCoefficients.bootstraps.values, plain.regressionCoefficients.bootstraps.values) === 0 && worst(aligned.vip.bootstraps.values, plain.vip.bootstraps.values) === 0);
    within("  original coefficients are the plain fit's", aligned.regressionCoefficients.original.values, fit.coef, 1e-12);
    fit.dispose();
  }
  {
    // nativePreprocessingIsRefittedForEveryBootstrapDraw: the first draw's
    // coefficients equal a fit on its rows (here: the same rows without
    // repeats, weighted by their multiplicity, through the full pipeline
    // refitted by hand).
    const r = await pw.bootstrapPLS(pw.pipeline(pw.standardScale(), pw.pls({ components: 2 })), d18, { numBootstraps: 50, method: "percentile", keepBootstraps: true, seed: 12 });
    const rows = r.resampleIndices[0];
    const p = d18.cols;
    const copy = new pw.Dataset({ ...d18, X: Float64Array.from(rows.flatMap((i) => Array.from(d18.X.subarray(i * p, (i + 1) * p)))), y: Float64Array.from(rows, (i) => d18.y[i]), ids: rows.map((_, k) => `D${k}`), roles: rows.map(() => "calibration"), sourceRows: rows, groups: null });
    const fit = await pw.pipeline(pw.standardScale(), pw.pls({ components: 2 })).fit(copy);
    within("PATworks nativePreprocessingIsRefittedForEveryBootstrapDraw: replicate 1 = a fit of StandardScaler + PLS on its rows", r.regressionCoefficients.bootstraps.values.subarray(0, p), fit.coef, 1e-12);
    fit.dispose();
  }
  {
    // procrustesDoesNotIncreaseItsAlignmentObjective (NativeBootstrapTest), on beer.
    const r = await pw.bootstrapPCA(2, cal, { numBootstraps: 50, method: "percentile", alignment: "procrustes", procrustesMode: "both", allowReflection: false, seed: 13 });
    const d = r.diagnostics;
    const ok = Array.from(d.success.values).map((v, b) => (v ? b : -1)).filter((b) => b >= 0);
    check(
      `PATworks procrustesDoesNotIncreaseItsAlignmentObjective: ${ok.length} replicates, objective after <= before + 1e-12, determinant > 0`,
      ok.length > 0 && ok.every((b) => d.alignmentObjectiveAfter[b] <= d.alignmentObjectiveBefore[b] + 1e-12 && d.rotationDeterminant[b] > 0),
    );
  }
  {
    // fitBootstrapModel.m's rank cut, max(size(X)) of the raw rows (20 x 1000), not of the
    // 3 variables selectRange keeps: a third variable of noise 3e-7 is below it.
    let state = 12345;
    const rnd = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
    const n = 20;
    const p = 1000;
    const X = new Float64Array(n * p);
    for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) X[i * p + j] = j === 2 ? 3e-7 * rnd() : rnd();
    const noisy = new pw.Dataset({ ...dataset([[0]], [0]), axis: Float64Array.from({ length: p }, (_, j) => j + 1), X, y: new Float64Array(n), ids: Array.from({ length: n }, (_, i) => `N${i}`), roles: new Array(n).fill("calibration"), sourceRows: [...Array(n).keys()] });
    await fails("3 PCA components of 3 selected variables, one of them noise below the raw replicate's rank cut", () => pw.bootstrapPCA({ components: 3, steps: [pw.selectRange({ start: 1, end: 3 })] }, noisy, { numBootstraps: 50, method: "percentile", extraComponents: 0 }), { id: "patworks:modelSelection:RankDeficient" });
  }
  {
    // bootstrapPCA.m's defaults.
    const r = await pw.bootstrapPCA(2, d18);
    same("bootstrapPCA defaults (500 draws, BCa, ExtraComponents 1, Seed 0, loadings and scores)", [r.numBootstraps, r.method, r.extraComponents, r.seed, r.quantities, r.alignment], [500, "bca", 1, 0, ["loadings", "scores"], "correlation"]);
  }
  for (const [n, expected] of reference.defaultBlockLength) {
    const rows = Array.from({ length: n }, (_, i) => [Math.sin(i), Math.cos(1.3 * i), (i % 5) / 5]);
    const r = await pw.bootstrapPCA(1, dataset(rows, rows.map(() => 0)), { numBootstraps: 50, method: "percentile", resample: "moving-block" });
    check(`default block length at ${n} rows: ${r.blockLength} (expected ${expected})`, r.blockLength === expected);
  }
  {
    // Rows of one group resampled one by one: warned (PATworks: Resample="groups" only when asked).
    const lots = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `lot${Math.floor(i / 4)}`), groupName: "lot" });
    const groupWarning = (r) => r.warnings.filter((w) => /groups \(lot\)/.test(w));
    const rows = await pw.bootstrapPLS(2, lots, { numBootstraps: 50, method: "percentile" });
    const whole = await pw.bootstrapPLS(2, lots, { numBootstraps: 50, method: "percentile", resample: "groups", groups: true });
    const wild = await pw.bootstrapPLS(2, lots, { numBootstraps: 50, method: "percentile", resample: "wild-rademacher" });
    const wildWhole = await pw.bootstrapPLS(2, lots, { numBootstraps: 50, method: "percentile", resample: "wild-rademacher", groups: true });
    check(
      "a grouped dataset resampled by rows (and wild by rows) is warned; whole groups are not",
      groupWarning(rows).length === 1 && /resample: "groups", groups: true/.test(groupWarning(rows)[0]) && groupWarning(wild).length === 1 && groupWarning(whole).length === 0 && groupWarning(wildWhole).length === 0,
      [...rows.warnings, ...wild.warnings].join(" | "),
    );
    const pca = await pw.bootstrapPCA(2, lots, { numBootstraps: 50, method: "percentile" });
    check("bootstrapPCA warns the same", groupWarning(pca).length === 1);
    const singletons = new pw.Dataset({ ...cal, groups: cal.ids.slice(), groupName: "lot" });
    const single = await pw.bootstrapPLS(2, singletons, { numBootstraps: 50, method: "percentile" });
    check("groups of one row each: no warning (rows are the units)", groupWarning(single).length === 0, single.warnings.join(" | "));
    // 200,000 distinct groups: the largest group without Math.max(...) (RangeError above about 125,000).
    const big = 200000;
    const values = new Float64Array(big * 3).map((_, i) => Math.sin(i * 0.7) + (i % 3));
    const many = new pw.Dataset({ ...dataset([[0, 0, 0]], [0]), X: values, y: new Float64Array(big), ids: Array.from({ length: big }, (_, i) => `G${i}`), roles: new Array(big).fill("calibration"), sourceRows: Array.from({ length: big }, (_, i) => i), groups: Array.from({ length: big }, (_, i) => `g${i}`) });
    const t2 = performance.now();
    let wide = null;
    let wideError = null;
    try {
      wide = await pw.bootstrapPCA(1, many, { numBootstraps: 50, method: "percentile", quantities: ["loadings"] });
    } catch (error) {
      wideError = error;
    }
    check(`200,000 one-row groups (${ms(t2)} ms): no RangeError, no group warning`, wide !== null && !wide.warnings.some((w) => /groups \(/.test(w)), String(wideError));
  }
  {
    const shifted = new pw.Dataset({ ...test, axis: Float64Array.from(test.axis, (v, j) => (j === 5 ? v + 1 : v)) });
    const error = await thrown(() => pw.bootstrapPLS(2, cal, { numBootstraps: 50, queryX: shifted }));
    check(`queryX on another axis of the same width names the variable: ${error?.message}`, error?.code === "AXIS_MISMATCH" && /variable 6/.test(error.message) && !/width \(926\) must/.test(error.message));
    const narrow = await thrown(() => pw.bootstrapPLS(2, cal, { numBootstraps: 50, queryX: test.window(1000, 1200) }));
    check(`queryX of another width names the widths: ${narrow?.message}`, narrow?.code === "AXIS_MISMATCH" && /width \(\d+\) must match training X width \(926\)/.test(narrow.message));
    const memory = await thrown(() => pw.bootstrapPLS(2, cal, { numBootstraps: 50, maxMemoryMB: 0.5 }));
    check(`MEMORY_LIMIT says the estimate and what to reduce: ${memory?.message}`, memory?.code === "MEMORY_LIMIT" && /MB estimated, MaxMemoryMB 0\.5/.test(memory.message) && /numBootstraps or quantities/.test(memory.message));
    const many = await pw.bootstrapPLS(2, d18, { numBootstraps: 20000, method: "percentile", quantities: ["reg"] });
    check(`no draw cap but memory: 20,000 draws run (${many.numValid} valid)`, many.numValid === 20000);
    const offAlready = await thrown(() => pw.bootstrapPLS(2, cal, { numBootstraps: 500, maxMemoryMB: 1, quantities: ["reg"], method: "percentile", jackknife: "off" }));
    check(`MEMORY_LIMIT without the BCa jackknife does not suggest turning it off: ${offAlready?.message}`, offAlready?.code === "MEMORY_LIMIT" && !/jackknife: "off"/.test(offAlready.message));
    const bca = await thrown(() => pw.bootstrapPLS(2, cal, { numBootstraps: 500, maxMemoryMB: 1 }));
    check("  with BCa and the jackknife it does", bca?.code === "MEMORY_LIMIT" && /jackknife: "off"/.test(bca.message));
    // wasm32 addresses 4 GiB: maxMemoryMB is clamped to pw.MAX_BOOTSTRAP_MEMORY_MB, and runs whose
    // allocations would pass that are refused at once (before any draw), whatever PATworks' estimate says.
    const small = dataset(Array.from({ length: 10 }, (_, i) => [i, Math.sin(i), Math.cos(i)]), Array.from({ length: 10 }, (_, i) => i));
    const exact = await pw.bootstrapPLS(1, small, { numBootstraps: 50, method: "percentile", maxMemoryMB: pw.MAX_BOOTSTRAP_MEMORY_MB });
    check(`maxMemoryMB exactly ${pw.MAX_BOOTSTRAP_MEMORY_MB}: accepted, no warning`, exact.numValid === 50 && exact.warnings.length === 0);
    const clamped = await pw.bootstrapPLS(1, small, { numBootstraps: 50, method: "percentile", maxMemoryMB: 1e6 });
    check(`maxMemoryMB 1e6: clamped with a warning (${clamped.warnings[0]})`, clamped.numValid === 50 && /lowered to 3072 MB/.test(clamped.warnings[0] ?? ""));
    const shaped = (n) => {
      const rows = Array.from({ length: n }, (_, i) => [Math.sin(i * 0.37) + ((i * 7) % 11) / 11, Math.sin(i * 0.37 + 1), Math.cos(i * 0.21)]);
      return dataset(rows, rows.map((r, i) => r[0] + 0.1 * Math.cos(i)));
    };
    const wide = new pw.Dataset({ ...dataset([[0]], [0]), axis: Float64Array.from({ length: 20000 }, (_, j) => j + 1), X: Float64Array.from({ length: 10 * 20000 }, (_, i) => Math.sin(i * 0.013) + (i % 7) / 7), y: Float64Array.from({ length: 10 }, (_, i) => i), ids: Array.from({ length: 10 }, (_, i) => `W${i}`), roles: new Array(10).fill("calibration"), sourceRows: [...Array(10).keys()] });
    const thousand = shaped(1000);
    const queryRows = shaped(200000);
    for (const [what, run, address] of [
      ["1e8 draws at the largest maxMemoryMB (PATworks' draw check)", () => pw.bootstrapPLS(1, small, { numBootstraps: 1e8, maxMemoryMB: 3072, method: "percentile", quantities: ["reg"] }), false],
      ["1e7 draws whose records pass 3 GB", () => pw.bootstrapPLS(1, small, { numBootstraps: 1e7, maxMemoryMB: 3072, method: "percentile", quantities: ["reg"] }), true],
      ["bootstrapPLS 1000 x 3, scores, 42,000 draws", () => pw.bootstrapPLS(1, thousand, { numBootstraps: 42000, maxMemoryMB: 3072, method: "percentile", quantities: ["scores"] }), true],
      ["bootstrapPCA 1000 x 3, loadings and scores, 44,000 draws", () => pw.bootstrapPCA(1, thousand, { numBootstraps: 44000, maxMemoryMB: 3072, method: "percentile" }), true],
      // PATworks' estimate is under 1 MB: only the query term counts.
      ["40 rows, a 200,000-row queryX, 3000 draws, default maxMemoryMB", () => pw.bootstrapPLS(1, queryRows.take([...Array(40).keys()]), { numBootstraps: 3000, method: "percentile", quantities: ["reg"], queryX: queryRows }), true],
      // PATworks' estimate passes (about 2.4 GB); the kept copies do not.
      ["10 x 20000 loadings, 8000 draws, keepBootstraps", () => pw.bootstrapPLS(1, wide, { numBootstraps: 8000, maxMemoryMB: 3072, method: "percentile", quantities: ["loadings"], keepBootstraps: true }), true],
    ]) {
      const t3 = performance.now();
      const error = await thrown(run);
      const advice = address ? /more than this engine can address/.test(error?.message) && /raising maxMemoryMB does not raise this bound/.test(error.message) && !/or raise maxMemoryMB/.test(error.message) : /exceed MaxMemoryMB/.test(error?.message);
      check(`${what}: MEMORY_LIMIT in ${ms(t3)} ms (${error?.message})`, error?.code === "MEMORY_LIMIT" && advice && performance.now() - t3 < 5000);
    }
    const kept = await pw.bootstrapPLS(1, wide, { numBootstraps: 2000, maxMemoryMB: 3072, method: "percentile", quantities: ["loadings"], keepBootstraps: true });
    check("  10 x 20000 loadings, 2000 draws, keepBootstraps: accepted", kept.numValid === 2000);
    const both = await thrown(() => pw.bootstrapPLS(2, cal, { numBootstraps: 200000, method: "percentile", quantities: ["loadings", "weights"] }));
    check(`over both limits at the default maxMemoryMB: PATworks' message first (${both?.message})`, both?.code === "MEMORY_LIMIT" && /^Estimated bootstrap\/jackknife arrays exceed MaxMemoryMB/.test(both.message) && /or raise maxMemoryMB/.test(both.message));
    const many2500 = shaped(2500);
    const auto = await thrown(() => pw.bootstrapPLS(1, many2500, { numBootstraps: 500, maxMemoryMB: 5 }));
    check(`BCa with "auto" and 2500 units (no jackknife runs): no jackknife advice (${auto?.message})`, auto?.code === "MEMORY_LIMIT" && !/jackknife/.test(auto.message.replace(/bootstrap\/jackknife/, "")));
    const on = await thrown(() => pw.bootstrapPLS(1, many2500, { numBootstraps: 500, maxMemoryMB: 5, jackknife: "on" }));
    check("  with jackknife \"on\": the advice", on?.code === "MEMORY_LIMIT" && /jackknife: "off"/.test(on.message));
    const after = await pw.bootstrapPLS(1, small, { numBootstraps: 50, method: "percentile" });
    check("  and the engine still runs afterwards", after.numValid === 50);
    await fails("numBootstraps 2^32", () => pw.bootstrapPLS(1, small, { numBootstraps: 2 ** 32 }), { code: "INVALID_OPTION" });
    const tiny = await thrown(() => pw.bootstrapPLS(1, small, { numBootstraps: 1000, maxMemoryMB: 0.01, method: "percentile", quantities: ["reg"] }));
    check(`a small estimate is not printed as 0 MB: ${tiny?.message}`, tiny?.code === "MEMORY_LIMIT" && !/\(0 MB/.test(tiny.message));
  }
  // Refusals.
  for (const c of upstream.bootstrap.filter((c) => c.errors)) {
    for (const x of c.errors) {
      const run = x.kind === "pls" ? () => pw.bootstrapPLS(2, d18, x.options) : () => pw.bootstrapPCA(2, d18, x.options);
      await fails(`PATworks ${c.name}: ${x.kind} ${JSON.stringify(x.options)}`, run, { code: x.code, id: x.code ? undefined : x.error });
    }
  }
  await fails("PATworks fittedTemplatesAreRejected", async () => pw.bootstrapPLS(await pw.pipeline(pw.pls({ components: 2 })).fit(d18), d18), { id: "patworks:modelSelection:FittedTemplate" });
  await fails("PATworks classificationSubclassIsNotAContinuousPLSBootstrap", () => pw.bootstrapPLS(pw.pipeline(pw.plsda({ components: 2 })), d18), { id: "patworks:modelSelection:Template" });
  await fails("a pcr() template", () => pw.bootstrapPLS(pw.pipeline(pw.pcr({ components: 2 })), d18), { id: "patworks:modelSelection:Template" });
  await fails("fewer than 50 draws", () => pw.bootstrapPLS(2, d18, { numBootstraps: 49 }), { code: "INVALID_OPTION" });
  await fails("too few rows for 9 components", () => pw.bootstrapPLS(9, d18), { id: "patworks:modelSelection:TooFewSamples" });
  await fails("a selector step", () => pw.bootstrapPLS(pw.pipeline(pw.foldPLSSelector(), pw.pls({ components: 2 })), d18, { numBootstraps: 50 }), { id: "patworks:modelSelection:FeatureIdentity" });
  await fails("groups with resample samples", () => pw.bootstrapPLS(2, d18, { numBootstraps: 50, groups: d18.ids }), { id: "patworks:modelSelection:Groups" });
  await fails("blockLength without moving-block", () => pw.bootstrapPLS(2, d18, { numBootstraps: 50, blockLength: 3 }), { id: "patworks:modelSelection:BlockLength" });
  await fails("queryX on another axis", () => pw.bootstrapPLS(2, cal, { numBootstraps: 50, queryX: d18 }), { id: "patworks:modelSelection:QueryX" });
  await fails("maxMemoryMB 0.001", () => pw.bootstrapPLS(2, cal, { numBootstraps: 50, maxMemoryMB: 0.001 }), { id: "patworks:modelSelection:MemoryLimit" });
}

// ============================================================ timings
console.log("\ntimings");
for (const [name, value] of Object.entries(timings)) console.log(`    ${value} ms  ${name}`);
const glucosePath = root + "local-data/glucose.json";
if (existsSync(glucosePath)) {
  const meta = JSON.parse(readFileSync(glucosePath, "utf8"));
  const raw = readFileSync(root + "local-data/glucose.X.f64");
  const X = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8).slice();
  const g = new pw.Dataset({
    name: "glucose",
    axis: Float64Array.from({ length: meta.cols }, (_, j) => j + 1),
    axisName: "variable",
    axisUnit: "",
    responseName: "glucose",
    responseUnit: "",
    X,
    y: Float64Array.from(meta.y),
    ids: meta.y.map((_, i) => `G${i + 1}`),
    roles: meta.y.map(() => "calibration"),
    sourceRows: meta.y.map((_, i) => i),
    source: {},
    groups: meta.batch.map(String),
  });
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 12 }));
  let t0 = performance.now();
  const conf = await pw.splitConformal(template).fit(g);
  console.log(`    ${ms(t0)} ms  glucose ${g.rows} x ${g.cols}: split conformal, SNV + PLS 12, rows held out (${conf.calibrationCount} scores, width at 0.95 ${conf.interval().width.toFixed(3)})`);
  t0 = performance.now();
  const runs = await pw.splitConformal(template, { groups: true }).fit(g);
  console.log(`    ${ms(t0)} ms  glucose: the same with whole sets held out (${runs.calibrationCount} set score of 5 sets: ${runs.interval().unbounded ? "unbounded at 0.95, as PATworks" : runs.interval().width.toFixed(3)})`);
  runs.dispose();
  const fitted = await template.fit(g);
  t0 = performance.now();
  const lod = await pw.limitOfDetection(fitted, g);
  console.log(`    ${ms(t0)} ms  glucose: limitOfDetection (LOD ${lod.lodMin.toFixed(3)} to ${lod.lodMax.toFixed(3)})`);
  fitted.dispose();
  t0 = performance.now();
  const boot = await pw.bootstrapPLS(template, g, { numBootstraps: 50, method: "percentile", quantities: ["reg", "vip"] });
  console.log(`    ${ms(t0)} ms  glucose: bootstrapPLS, 50 draws, percentile, coefficients and VIP (OOB RMSE ${boot.oobPrediction.rmse.toFixed(3)})`);
  check("glucose: both finish with every replicate valid", boot.numValid === 50 && Number.isFinite(lod.lodMax));
  conf.dispose();
} else {
  console.log("    glucose: local-data/glucose.json missing, skipped");
}

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall uncertainty checks passed");
process.exit(failures ? 1 : 0);
