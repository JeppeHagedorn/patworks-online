#!/usr/bin/env node
// The wave-8 model completions through the public API (web/patworks.js) on
// the built WebAssembly modules: pls({ algorithm }) ("ikpls2", "simpls",
// "dspls"), pw.pca() (fraction counts, whitening, "covariance_eigh", the
// covariance factor, EM imputation, TSR and PMP), transform /
// latentVariables / predictionDiagnostics / score of pls(), pcr() and mlr()
// pipelines, sampleDiagnostics of plsda() and kernelPls() pipelines, and
// modelContributions of PCA and of one SIMCA class:
//
// 1. PATworks: crates/patworks-core/tests/fixtures/models_patworks.json
//    (tools/extract_models_fixtures.py, pinned to PATworks 004e1f4): the
//    NumPy NIPALS XWeights and VIP of every algorithm (AbsTol 1e-10, as
//    PLSVIPAlgorithmTest), scikit-learn's PCA cases (EcosystemCompanionTest's
//    tolerances), the NumPy PLS-DA sampleDiagnostics (SampleDiagnosticsTest's
//    tolerances), the KernelPLS closed forms, the SIMCA class contributions
//    of AppDiagnosticsTest (iris), the assertions of PATworks'
//    missing-data tests (on deterministic data), the rank-deficient TSR
//    case of TrimmedScoreRankTest, the printed results of its two
//    missing-data lessons (LearnMissingDataTest) and gapped spectra through
//    FeatureSchema, FittedImputer and latentDiagnostics
//    (ExportMissingDataTest);
// 2. the independent NumPy/SciPy reference models_reference.json
//    (tools/make_models_reference.py) on SNV beer spectra, with the
//    tolerances (and why) it records;
// 3. the API's contract: options, refusals, recipes, disposal.
//
//   node tools/check_models.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const patworks = JSON.parse(readFileSync(fixtures + "models_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(fixtures + "models_reference.json", "utf8"));
const beerJson = JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"));
const beer = pw.datasets.fromJSON(beerJson);

let failures = 0;
let count = 0;
const check = (what, ok, detail = "") => {
  count++;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v);
const flat = (value) => (Array.isArray(value) || ArrayBuffer.isView(value) ? Array.from(value).flatMap((v) => flat(v)) : [num(value)]);
/** Largest |a - e| / scale, or Infinity on a length mismatch or NaN disagreement. */
const worst = (actual, expected, scale = 1) => {
  const a = flat(actual);
  const e = flat(expected);
  if (a.length !== e.length) return Infinity;
  let w = 0;
  for (let k = 0; k < e.length; k++) {
    if (Number.isNaN(e[k]) || Number.isNaN(a[k])) {
      if (!(Number.isNaN(e[k]) && Number.isNaN(a[k]))) return Infinity;
      continue;
    }
    w = Math.max(w, Math.abs(a[k] - e[k]) / scale);
  }
  return w;
};
/** PATworks' verifyEqual with RelTol and AbsTol: every |a - e| <= max(abs, rel |e|). */
const within = (actual, expected, { abs = 0, rel = 0 }) => {
  const a = flat(actual);
  const e = flat(expected);
  if (a.length !== e.length) return false;
  return e.every((x, k) => (Number.isNaN(x) ? Number.isNaN(a[k]) : Math.abs(a[k] - x) <= Math.max(abs, rel * Math.abs(x))));
};
const maxAbs = (v) => flat(v).reduce((m, x) => Math.max(m, Math.abs(x)), 0);
const relWorst = (actual, expected) => worst(actual, expected, Math.max(maxAbs(expected), Number.MIN_VALUE));
const same64 = (a, b) => a.length === b.length && a.every((v, k) => Object.is(v, b[k]));
const sci = (x) => (Number.isFinite(x) ? x.toExponential(1) : String(x));
async function outcome(run) {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
}
const shown = (e) => (e ? `${e.code}: ${e.message}` : "no error");

function dataset(name, X, { y, roles, classes, axis } = {}) {
  const n = X.length;
  return new pw.Dataset({
    name,
    axis: Float64Array.from(axis ?? X[0].map((_, j) => j + 1)),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(X.flat()),
    y: Float64Array.from(y ?? new Array(n).fill(NaN)),
    ids: X.map((_, i) => `R${i + 1}`),
    roles: roles ?? X.map(() => "calibration"),
    sourceRows: X.map((_, i) => i),
    source: {},
    classes: classes ?? null,
  });
}
/** p x A (row-major) from an array of p rows of A. */
const pxa = (rows) => Float64Array.from(rows.flat());

// ============================================================ 1. PATworks
console.log("PATworks' own test values (models_patworks.json)");

// ---- PLSVIPAlgorithmTest: XWeights and VIP for every algorithm.
{
  const c = patworks.pls;
  const d = dataset("vip", c.X, { y: c.y });
  const base = await pw.pipeline(pw.pls({ components: c.numComponents })).fit(d);
  for (const algorithm of c.algorithms) {
    const fitted = await pw.pipeline(pw.pls({ components: c.numComponents, algorithm })).fit(d);
    const lv = await fitted.latentVariables();
    const w = worst(lv.xWeights, pxa(c.xWeights));
    check(`PLS ${algorithm}: XWeights = NumPy NIPALS (${sci(w)} <= ${c.absTol})`, w <= c.absTol);
    const vip = await fitted.vip();
    const v = worst(vip.scores, c.vip);
    const meanSquare = Array.from(vip.scores).reduce((s, x) => s + x * x, 0) / vip.scores.length;
    check(`PLS ${algorithm}: VIP = NumPy NIPALS (${sci(v)}), mean VIP² = 1 (${sci(Math.abs(meanSquare - 1))})`, v <= c.absTol && Math.abs(meanSquare - 1) <= c.vipMeanSquareTol);
    check(`PLS ${algorithm}: fitted.algorithm`, fitted.algorithm === algorithm, fitted.algorithm);
    if (algorithm === "simpls" || algorithm === "dspls") {
      const { orthonormalScoresTol, coefRelTol, coefAbsTol, varianceRatioTol } = c.properties;
      const a = c.numComponents;
      const n = c.X.length;
      let gram = 0;
      for (let i = 0; i < a; i++) for (let j = 0; j < a; j++) {
        let s = 0;
        for (let r = 0; r < n; r++) s += lv.xScores[r * a + i] * lv.xScores[r * a + j];
        gram = Math.max(gram, Math.abs(s - (i === j ? 1 : 0)));
      }
      check(`PLS ${algorithm}: T'T = I (${sci(gram)} <= ${orthonormalScoresTol})`, gram <= orthonormalScoresTol);
      check(`PLS ${algorithm}: coefficients = IKPLS's (RelTol ${coefRelTol}, AbsTol ${coefAbsTol})`, within(fitted.coef, base.coef, { abs: coefAbsTol, rel: coefRelTol }), sci(relWorst(fitted.coef, base.coef)));
      const baseLv = await base.latentVariables();
      const ex = Math.max(worst(lv.explainedXVarianceRatio, baseLv.explainedXVarianceRatio), worst(lv.explainedYVarianceRatio, baseLv.explainedYVarianceRatio));
      check(`PLS ${algorithm}: explained X and Y variance ratios = IKPLS's (${sci(ex)} <= ${varianceRatioTol})`, ex <= varianceRatioTol);
    }
    fitted.dispose();
  }
  // DirectScoresAndTriageTest: direct-scores inner relations have unit-norm X scores.
  const inner = await base.plsInnerRelations(d, { yScoreMode: "direct-scores" });
  const norms = Array.from({ length: c.numComponents }, (_, k) => Math.hypot(...inner.xScores.map((row) => row[k])));
  check(`plsInnerRelations direct-scores: |t_a| = 1 (${sci(worst(norms, norms.map(() => 1)))})`, worst(norms, norms.map(() => 1)) <= c.properties.directScoresNormTol);
  base.dispose();
}

// ---- EcosystemCompanionTest: PCA against scikit-learn.
{
  const c = patworks.pca;
  const d = dataset("eco", c.X);
  const dt = dataset("ecoTest", c.XTest);
  const tol = c.tolerances;
  for (const k of c.cases) {
    const m = await pw.pca({ numComponents: k.numComponents, solver: k.solver, whiten: k.whiten }).fit(d);
    const t = await m.transform(dt);
    const back = await m.inverseTransform(t.scores);
    const errs = {
      components: worst(m.components, k.components.flat()),
      variance: worst(m.explainedVariance, k.variance),
      ratio: worst(m.explainedVarianceRatio, k.ratio),
      noise: Math.abs(m.noiseVariance - k.noise),
      transformed: worst(t.scores, k.transformed.flat()),
      reconstructed: worst(back.X, k.reconstructed.flat()),
    };
    const ok = Object.entries(errs).every(([key, e]) => e <= tol[key]);
    check(`PCA ${k.solver}${k.whiten ? " whitened" : ""} = scikit-learn (${Object.entries(errs).map(([key, e]) => `${key} ${sci(e)}`).join(", ")})`, ok);
    m.dispose();
  }
  const f = await pw.pca({ numComponents: c.fraction.numComponents }).fit(d);
  const total = Array.from(f.explainedVarianceRatio).reduce((s, v) => s + v, 0);
  check(`PCA NumComponents=.95 keeps ${c.fraction.count} components, explaining ${total.toFixed(4)} > .95`, f.numComponentsFitted === c.fraction.count && total > 0.95, `${f.numComponentsFitted}`);
  const plain = await pw.pca({ numComponents: 3 }).fit(d);
  const white = await pw.pca({ numComponents: 3, whiten: true }).fit(d);
  const w = c.whitening;
  const ws = (await white.transform(d)).scores;
  const variances = [0, 1, 2].map((k) => {
    const col = Array.from({ length: d.rows }, (_, i) => ws[i * 3 + k]);
    const mean = col.reduce((s, v) => s + v, 0) / col.length;
    return col.reduce((s, v) => s + (v - mean) ** 2, 0) / (col.length - 1);
  });
  check(`whitened calibration scores have unit variance (${sci(worst(variances, [1, 1, 1]))} <= ${w.unitVarianceTol})`, worst(variances, [1, 1, 1]) <= w.unitVarianceTol);
  const latent = worst((await white.transformLatent(dt)).scores, (await plain.transform(dt)).scores);
  check(`transformLatent of the whitened model = plain scores (${sci(latent)} <= ${w.latentTol})`, latent <= w.latentTol);
  const rec = worst((await white.inverseTransform((await white.transform(dt)).scores)).X, (await plain.inverseTransform((await plain.transform(dt)).scores)).X);
  check(`whitened reconstruction = plain reconstruction (${sci(rec)} <= ${w.reconstructionTol})`, rec <= w.reconstructionTol);
  // What inverseTransform() does not take is refused by name, and is not read as no scores at all.
  const given = await plain.transform(dt);
  const promised = plain.transform(dt);
  const rows = Array.from({ length: dt.rows }, (_, i) => Array.from(given.scores.slice(3 * i, 3 * i + 3)));
  check("inverseTransform() takes a list of rows as well as the numbers, and no rows", worst((await plain.inverseTransform(rows)).X, (await plain.inverseTransform(given.scores)).X) === 0 && (await plain.inverseTransform([])).rows === 0);
  for (const [what, wrong, code, words] of [
    ["the whole result of transform()", given, "INVALID_OPTION", /give \.scores of what transform\(\) gave/], ["a promise of it", promised, "INVALID_OPTION", /write await/], ["nothing", undefined, "INVALID_OPTION", /got undefined/], ["a number", 5, "INVALID_OPTION", /got 5/], ["a dataset", dt, "INVALID_OPTION", /needs scores/],
    ["rows of unequal length", [[1, 2], [3, 4, 5, 6]], "SHAPE_MISMATCH", /one column per retained component/],
  ]) {
    const { value, error } = await outcome(() => plain.inverseTransform(wrong));
    check(`inverseTransform() of ${what}: refused by name`, error?.code === code && words.test(error.message), value ? `${value.rows} rows` : shown(error));
  }
  const t2 = worst((await white.diagnostics(dt)).hotellingT2, (await plain.diagnostics(dt)).hotellingT2);
  check(`Hotelling T² does not depend on whitening (${sci(t2)} <= ${w.t2Tol})`, t2 <= w.t2Tol);
  const flatData = dataset("constant", c.constant.X);
  const cw = await pw.pca({ whiten: true }).fit(flatData);
  const cs = await cw.transform(flatData);
  const back = await cw.inverseTransform(cs.scores);
  check("constant data: whitened scores are zero, inverseTransform gives X exactly", cs.scores.every((v) => v === 0) && back.X.every((v, k) => v === c.constant.X.flat()[k]));
  const zero = await outcome(() => pw.pca({ numComponents: 0.9 }).fit(flatData));
  check(`constant data with a fraction: ZERO_VARIANCE (${c.constant.fractionError})`, zero.error?.code === "ZERO_VARIANCE" && zero.error.details?.id === c.constant.fractionError, shown(zero.error));
  for (const m of [f, plain, white, cw]) m.dispose();
}

// ---- SampleDiagnosticsTest: PLS-DA against NumPy, KernelPLS closed forms.
{
  const c = patworks.sampleDiagnostics;
  const roles = c.X.map((_, i) => (c.testPositions.includes(i) ? "test" : "calibration"));
  const pd = c.plsda;
  const d = dataset("sd", c.X, { y: c.y, roles, classes: pd.labels, axis: c.axis });
  const cal = d.role("calibration");
  const model = await pw.pipeline(pw.plsda({ components: pd.numComponents })).fit(cal);
  const sd = await model.sampleDiagnostics(d, { response: pd.response });
  const col = (name) => sd.rows.map((r) => r[name]);
  for (const name of ["reference", "predicted", "leverage", "t2", "q"]) {
    check(`PLS-DA sampleDiagnostics ${name} = NumPy (RelTol ${pd.relTol}, AbsTol ${pd.absTol}; ${sci(relWorst(col(name), pd[name]))} rel.)`, within(col(name), pd[name], { abs: pd.absTol, rel: pd.relTol }));
  }
  check("PLS-DA residual = reference - predicted", sd.rows.every((r) => Math.abs(r.residual - (r.reference - r.predicted)) <= 1e-14));
  check("PLS-DA class and predictedClass columns", sd.rows.every((r, i) => r.class === pd.labels[i] && r.predictedClass === pd.predictedClass[i]));
  check("PLS-DA: studentized residual, Cook's distance and its ratio are NaN", sd.rows.every((r) => Number.isNaN(r.studentizedResidual) && Number.isNaN(r.cooksDistance) && Number.isNaN(r.normalizedCooksD)));
  check(`PLS-DA limits: T² calibration and prediction (RelTol ${pd.limitRelTol}), Q (RelTol ${pd.qRelTol})`,
    within([sd.limits.t2Calibration, sd.limits.t2Prediction], [pd.t2CalibrationLimit, pd.t2PredictionLimit], { rel: pd.limitRelTol }) && within([sd.limits.q], [pd.qCritical], { rel: pd.qRelTol }) && Number.isNaN(sd.limits.cooksDistance),
    JSON.stringify(sd.limits));
  check(`PLS-DA: modelKind "plsda", class "${pd.classes[pd.response - 1]}", reduced T² against each cohort's limit`,
    sd.modelKind === "plsda" && sd.class === pd.classes[pd.response - 1] && sd.rows.every((r) => Math.abs(r.reducedT2 - r.t2 / (r.training ? sd.limits.t2Calibration : sd.limits.t2Prediction)) <= 1e-14 * Math.abs(r.reducedT2)));
  const wrong = await outcome(() => model.sampleDiagnostics(d, { response: 4 }));
  check("PLS-DA response beyond the classes: INVALID_OPTION (InvalidTarget)", wrong.error?.code === "INVALID_OPTION" && wrong.error.details?.id === "patworks:diagnostics:InvalidTarget", shown(wrong.error));
  const relabelled = dataset("sd", c.X, { y: c.y, roles, classes: pd.labels.map((l, i) => (i === 0 ? (l === "a" ? "b" : "a") : l)), axis: c.axis });
  const moved = await outcome(() => model.sampleDiagnostics(relabelled));
  check("PLS-DA training labels that are not the model's: NOT_CALIBRATION", moved.error?.code === "NOT_CALIBRATION", shown(moved.error));
  model.dispose();

  // KernelPLS: the fit is the projection on [1 T] (Rosipal & Trejo 2001).
  const kc = c.kernel;
  const kd = dataset("sd", c.X, { y: c.y, roles, axis: c.axis });
  const kcal = kd.role("calibration");
  const ktest = kd.role("test");
  const kernel = await pw.pipeline(pw.kernelPls({ components: kc.numComponents, kernel: "rbf" })).fit(kcal);
  const ks = await kernel.sampleDiagnostics(kd);
  const T = kernel.details.xScores;
  const n = T.length;
  const a = T[0].length;
  const yc = kcal.y;
  const ym = yc.reduce((s, v) => s + v, 0) / n;
  const gram = Array.from({ length: a }, (_, i) => Array.from({ length: a }, (_, j) => T.reduce((s, row) => s + row[i] * row[j], 0)));
  const inv2 = (g) => {
    const det = g[0][0] * g[1][1] - g[0][1] * g[1][0];
    return [[g[1][1] / det, -g[0][1] / det], [-g[1][0] / det, g[0][0] / det]];
  };
  const G = inv2(gram);
  const ty = [0, 1].map((k) => T.reduce((s, row, i) => s + row[k] * (yc[i] - ym), 0));
  const coefT = [0, 1].map((k) => G[k][0] * ty[0] + G[k][1] * ty[1]);
  const fittedCal = T.map((row) => ym + row[0] * coefT[0] + row[1] * coefT[1]);
  const quad = (t) => t[0] * (G[0][0] * t[0] + G[0][1] * t[1]) + t[1] * (G[1][0] * t[0] + G[1][1] * t[1]);
  const hat = T.map((row) => 1 / n + quad(row));
  const training = ks.rows.filter((r) => r.training);
  const others = ks.rows.filter((r) => !r.training);
  check(`KernelPLS training predictions = projection on [1 T] (AbsTol ${kc.predictedAbsTol})`, within(training.map((r) => r.predicted), fittedCal, { abs: kc.predictedAbsTol }));
  check(`KernelPLS training leverage = hat values of [1 T] (AbsTol ${kc.leverageAbsTol})`, within(training.map((r) => r.leverage), hat, { abs: kc.leverageAbsTol }));
  const tt = await kernel.transform(ktest);
  const hNew = Array.from({ length: ktest.rows }, (_, i) => 1 / n + quad([tt.scores[i * a], tt.scores[i * a + 1]]));
  check(`KernelPLS new-row leverage = 1/N + t (T'T)^-1 t' (RelTol ${kc.newLeverageRelTol})`, within(others.map((r) => r.leverage), hNew, { rel: kc.newLeverageRelTol }));
  const e = yc.map((v, i) => v - fittedCal[i]);
  const s2 = e.reduce((s, v) => s + v * v, 0) / (n - a - 1);
  check(`KernelPLS studentized residual e/sqrt(s²(1-h)) (RelTol ${kc.studentizedRelTol})`, within(training.map((r) => r.studentizedResidual), e.map((v, i) => v / Math.sqrt(s2 * (1 - hat[i]))), { rel: kc.studentizedRelTol }));
  check('KernelPLS: no T², Q or Cook\'s distance; every archetype "not-assessed"', ks.rows.every((r) => Number.isNaN(r.t2) && Number.isNaN(r.q) && Number.isNaN(r.cooksDistance) && r.archetype === "not-assessed") && ks.modelKind === "kernelpls");
  const linear = await pw.pipeline(pw.kernelPls({ components: 2, kernel: "linear" })).fit(kcal);
  const pls = await pw.pipeline(pw.pls({ components: 2 })).fit(kcal);
  const L = await linear.sampleDiagnostics(kd);
  const P = await pls.sampleDiagnostics(kd);
  check(`a linear kernel gives PLS's leverage (RelTol ${kc.linearLeverageRelTol}) and studentized residuals (RelTol ${kc.studentizedRelTol})`,
    within(L.rows.filter((r) => r.training).map((r) => r.leverage), P.rows.filter((r) => r.training).map((r) => r.leverage), { rel: kc.linearLeverageRelTol }) &&
      within(L.rows.map((r) => r.studentizedResidual), P.rows.map((r) => r.studentizedResidual), { rel: kc.studentizedRelTol }));
  const huber = await pw.pipeline(pw.huberPls({ components: 2 })).fit(kcal);
  const refused = await outcome(() => huber.sampleDiagnostics(kd));
  check("sampleDiagnostics of huberPls(): UNSUPPORTED_MODEL", refused.error?.code === "UNSUPPORTED_MODEL", shown(refused.error));
  for (const m of [kernel, linear, pls, huber]) m.dispose();
}

// ---- AppDiagnosticsTest: modelContributions(SIMCA, X, Class=) against each class's PCA (iris).
{
  const c = patworks.simca;
  const d = dataset("iris", c.X, { classes: c.labels });
  for (const scale of [false, true]) {
    const simca = await pw.pipeline(pw.simca({ components: c.numComponents, scale })).fit(d);
    const info = await simca.predict(d);
    const classes = info.classes;
    for (const k of c.cases.filter((x) => x.scale === scale)) {
      const C = await simca.modelContributions(d, { class: k.class });
      const j = classes.indexOf(k.class);
      const qInfo = Array.from({ length: d.rows }, (_, i) => info.q[i * classes.length + j]);
      const tInfo = Array.from({ length: d.rows }, (_, i) => info.t2[i * classes.length + j]);
      const amp = Math.max(worst(C.qAmplitude, k.qAmplitude), worst(C.t2Amplitude, k.t2Amplitude));
      check(`SIMCA${scale ? " (scale)" : ""} class ${k.class}: Q and T² amplitudes = its PCA (${sci(amp)} <= ${c.absTol}), sums = SIMCA's Q and T²`,
        amp <= c.absTol && within(C.qResiduals, qInfo, { rel: c.sumRelTol, abs: c.sumAbsTol }) && within(C.hotellingT2, tInfo, { rel: c.sumRelTol, abs: c.sumAbsTol }) && C.class === k.class);
    }
    if (!scale) {
      const none = await outcome(() => simca.modelContributions(d));
      check("SIMCA without a class: INVALID_OPTION (ClassRequired)", none.error?.details?.id === "patworks:diagnostics:ClassRequired", shown(none.error));
      const rose = await outcome(() => simca.modelContributions(d, { class: "rose" }));
      check("SIMCA with an unknown class: INVALID_OPTION (UnknownClass)", rose.error?.details?.id === "patworks:diagnostics:UnknownClass", shown(rose.error));
    }
    simca.dispose();
  }
  const pls = await pw.pipeline(pw.pls({ components: 2 })).fit(dataset("iris", c.X, { y: c.labels.map((l) => (l === "setosa" ? 1 : 0)) }));
  const option = await outcome(() => pls.modelContributions(pls.calibration ? dataset("iris", c.X) : null, { class: "setosa" }));
  check("a class for a pls() pipeline: INVALID_OPTION (ClassOption, modelContributions.m:176-178)", option.error?.code === "INVALID_OPTION" && option.error.details?.id === "patworks:diagnostics:ClassOption", shown(option.error));
  pls.dispose();
  const irisPca = await pw.pca({ numComponents: 2 }).fit(dataset("iris", c.X));
  const pcaOption = await outcome(() => irisPca.modelContributions(dataset("iris", c.X), { class: "setosa" }));
  check("a class for a pw.pca() model: INVALID_OPTION (ClassOption)", pcaOption.error?.code === "INVALID_OPTION" && pcaOption.error.details?.id === "patworks:diagnostics:ClassOption", shown(pcaOption.error));
  irisPca.dispose();
}

// ---- HotellingT2, QResiduals and DModX of a pca(), and of steps that end in it.
{
  console.log("\nT², Q and DModX of pca()");
  // OutliersReferenceTest: chemotools' values with PATworks' documented departures (tests/OutliersReferenceTest.m), AbsTol 2e-9 or RelTol 5e-9.
  const outliers = JSON.parse(readFileSync(fixtures + "outliers_reference.json", "utf8"));
  const tolerance = { abs: 2e-9, rel: 5e-9 };
  const NAMES = { "jackson-mudholkar": "q", "chi-square": "qChiSquare", percentile: "qPercentile" };
  for (const c of outliers.cases.filter((c) => c.modelKind === "pca" && c.detectorKind !== "Leverage")) {
    const [train, reference, fresh] = [c.Xtrain, c.Xcal, c.Xtest].map((X, k) => dataset(["train", "reference", "new"][k], X));
    const steps = c.prefix.map(({ kind, features }) => (kind === "StandardScaler" ? pw.standardScale() : pw.step("IndexSelector", { Features: features.map((j) => j - 1) })));
    const last = pw.pca({ numComponents: c.modelOptions.NumComponents });
    const model = steps.length ? await pw.fitSteps([...steps, last], train) : await last.fit(train);
    const confidence = c.detectorOptions.Confidence ?? 0.95;
    const [ofCal, ofNew] = [await model.diagnostics(reference, { confidence, calibration: reference }), await model.diagnostics(fresh, { confidence, calibration: reference })];
    const values = (d, key) => d.rows.map((row) => row[key]);
    let ok;
    if (c.detectorKind === "HotellingT2") {
      ok = within([ofNew.limits.t2], [(num(c.criticalValue[0]) * (c.numSamples + 1)) / c.numSamples], tolerance) && within(values(ofCal, "t2"), c.calStats, tolerance) && within(values(ofNew, "t2"), c.testStats, tolerance);
    } else if (c.detectorKind === "QResiduals") {
      ok = within([ofNew.limits[NAMES[c.detectorOptions.Method ?? "jackson-mudholkar"]]], c.criticalValue, tolerance) && within(values(ofCal, "q"), c.calStats, tolerance) && within(values(ofNew, "q"), c.testStats, tolerance);
    } else {
      const own = reference.rows - c.numComponents - 1;
      const factor = Math.sqrt(own / (c.numSamples - c.numComponents - 1));
      const scaled = (list) => flat(list).map((v) => factor * v);
      ok = within(values(ofCal, "dmodx"), scaled(c.calStats), tolerance) && within(values(ofNew, "dmodx"), scaled(c.testStats), tolerance) && within(ofNew.dmodx, scaled(c.testStats), tolerance);
      if (c.numModelFeatures === c.numComponents) ok &&= Number.isNaN(ofNew.limits.dmodx) && ofNew.warnings.some((text) => text.includes("DModX limit is undefined: 7 components describe all 7 variables"));
    }
    check(`${c.name}: PATworks' ${c.detectorKind} of new and of reference rows, and its limit`, ok, JSON.stringify([ofNew.limits, c.criticalValue]));
    model.dispose();
  }
  // tools/make_outlier_reference.py: scikit-learn, SciPy.
  const independent = JSON.parse(readFileSync(fixtures + "outliers_independent.json", "utf8"));
  const [cal, test] = [beer.role("calibration"), beer.role("test")];
  let far = 0;
  for (const c of independent.cases.filter((c) => c.model === "pca")) {
    const last = pw.pca({ numComponents: c.components });
    const model = c.preprocess === "snv" ? await pw.fitSteps([pw.snv(), last], cal) : await last.fit(cal);
    const [own, fresh] = [await model.diagnostics(undefined, { confidence: c.confidence }), await model.diagnostics(test, { confidence: c.confidence })];
    const { limits } = fresh;
    const of = (d, key) => d.rows.map((row) => row[key]);
    for (const [a, e] of [[of(own, "t2"), c.t2Cal], [of(fresh, "t2"), c.t2Test], [of(own, "q"), c.qCal], [of(fresh, "q"), c.qTest], [of(own, "dmodx"), c.dmodxCal], [of(fresh, "dmodx"), c.dmodxTest], [[limits.t2], [c.t2PredictionLimit]], [[limits.t2Calibration], [c.t2CalibrationLimit]], [[limits.q], [c.qJacksonMudholkar]], [[limits.qChiSquare], [c.qChiSquare]], [[limits.qPercentile], [c.qPercentile]], [[limits.dmodx], [c.dmodxLimit]]]) far = Math.max(far, relWorst(a, e));
    model.dispose();
  }
  check(`beer, raw and after snv(), 4 and 8 components, two confidences: scikit-learn's and SciPy's values and limits (${sci(far)} <= 1e-8)`, far <= 1e-8);
  // AuditNumericsFixesTest: one residual direction, in units from 1e-100 to 1e100; the calibration rows of a Hadamard matrix.
  const [box, jackson] = [(2 / 3) * 1.3859038243496777 ** 2 * 2, (2 / 3) * (1 - 2 / 9 + 1.6448536269514722 * Math.sqrt(2 / 9)) ** 3];
  for (const scale of [1, 1e-100, 1e-50, 1e50, 1e100]) {
    const model = await pw.pca({ numComponents: 1 }).fit(dataset("one direction", [[3, 0], [-3, 0], [0, 1], [0, -1]].map((row) => row.map((v) => v * scale))));
    const { limits, rows } = await model.diagnostics(dataset("new", [[0, scale], [0, 5 * scale]]));
    check(`Q limits in units of ${scale}: their closed forms, and one of two new rows beyond`, within([limits.q / scale ** 2, limits.qChiSquare / scale ** 2], [jackson, box], { rel: 1e-12 }) && !rows[0].beyond && rows[1].beyond, JSON.stringify(limits));
    model.dispose();
  }
  const hadamard = (n) => (n === 1 ? [[1]] : [1, -1].flatMap((sign) => hadamard(n / 2).map((row) => row.concat(row.map((v) => sign * v)))));
  const spread = [20, 2, ...Array(39).fill(0.4)];
  const flagged = await pw.pca({ numComponents: 1 }).fit(dataset("hadamard", hadamard(64).map((row) => row.slice(1, 42).map((v, j) => v * spread[j]))));
  const own = await flagged.diagnostics();
  check("a limit above the Q of its own calibration rows (10.24): 24.440671063997865", within([own.limits.q], [24.440671063997865], { rel: 1e-6 }) && own.rows.every((row) => Math.abs(row.q - 10.24) <= 1e-6 && row.qRatio < 1));
  flagged.dispose();

  // The same numbers by the other route there is: a pcr() has the PCA of its spectra.
  const template = pw.pca({ numComponents: 4 });
  const model = await template.fit(cal);
  const twin = await pw.pipeline(pw.pcr({ components: 4 })).fit(cal);
  const alike = (a, b) => ["t2", "q", "dmodx", "t2Ratio", "qRatio", "dmodxRatio"].reduce((most, key) => Math.max(most, relWorst(a.rows.map((row) => row[key]), b.rows.map((row) => row[key]))), relWorst(Object.values(a.limits), Object.values(b.limits)));
  const [found, theirs] = [await model.diagnostics(test, { confidence: 0.9 }), await twin.diagnostics(test, { confidence: 0.9 })];
  const [ownRows, theirOwn] = [await model.diagnostics(cal, { cohort: "calibration" }), await twin.diagnostics()];
  check(`new and calibration rows as a pcr() of the same spectra judges them (${sci(Math.max(alike(found, theirs), alike(ownRows, theirOwn)))} <= 1e-10)`, alike(found, theirs) <= 1e-10 && alike(ownRows, theirOwn) <= 1e-10 && found.confidence === 0.9 && found.components === 4 && found.cohort === "new" && ownRows.cohort === "calibration");
  check("rows says what hotellingT2, qResiduals and dmodx say", same64(found.rows.map((r) => r.t2), found.hotellingT2) && same64(found.rows.map((r) => r.q), found.qResiduals) && same64(found.rows.map((r) => r.dmodx), found.dmodx));
  const uncentred = await model.diagnostics(test, { meanCentered: false });
  const [n, a, p] = [cal.rows, 4, cal.cols];
  check("meanCentered: false gives the calibration rows one more degree of freedom", within(uncentred.dmodx, (await model.diagnostics(test)).dmodx.map((v) => v * Math.sqrt((n - a) / (n - a - 1))), { rel: 1e-12 }) && uncentred.limits.dmodx > 1 && uncentred.limits.t2 !== found.limits.t2);

  // latentDiagnostics.m: a PCA's path is that of the pcr(), and its end is diagnostics().
  const [path, theirPath] = [await model.latentDiagnostics(undefined, { test, validation: cal }), await twin.latentDiagnostics(undefined, { test, validation: cal })];
  const pathApart = Math.max(...["qLimit", "t2Limit"].map((key) => relWorst(path[key], theirPath[key])), ...["calibration", "test", "validation"].flatMap((set) => ["q", "t2", "t2Increment"].map((key) => relWorst(path[set][key], theirPath[set][key]))));
  check(`latentDiagnostics(): Q, T² and their limits with 1 to 4 components as of the pcr() (${sci(pathApart)} <= 1e-10)`, pathApart <= 1e-10 && path.kind === "pca" && path.componentLabel === "PC" && path.stableComponents === 4);
  const atEnd = await model.diagnostics(test);
  check("... at the last one those of diagnostics(), the limit of Q its percentile", within(path.test.q.map((row) => row[3]), atEnd.qResiduals, { rel: 1e-9 }) && within(path.test.t2.map((row) => row[3]), atEnd.hotellingT2, { rel: 1e-9 }) && within([path.qLimit[3]], [atEnd.limits.qPercentile], { rel: 1e-9 }));
  const chosen = await model.latentDiagnostics(test, { components: [3, 1], confidence: 0.8 });
  check("... of chosen counts, with other rows for the limits", same64(chosen.components, [3, 1]) && chosen.calibration.q.length === test.rows && same64(chosen.calibration.q.map((row) => row[0]), path.test.q.map((row) => row[2])));

  // Whitened scores and an EM fit have the same plane; gaps in new rows.
  const white = await pw.pca({ numComponents: 4, whiten: true }).fit(cal);
  check("a whitened PCA has the same statistics and limits", alike(await white.diagnostics(test), atEnd) <= 1e-10);
  const holed = new pw.Dataset({ ...cal, X: Float64Array.from(cal.X, (v, k) => (k % 1931 === 7 ? NaN : v)) });
  const em = await pw.pca({ numComponents: 4, missingX: "em" }).fit(holed);
  const filled = holed.X.slice();
  em.missingEntries.forEach(({ row, column }, k) => (filled[row * cal.cols + column] = em.imputedValues[k]));
  const completed = new pw.Dataset({ ...cal, X: filled });
  const ofGaps = await em.diagnostics(new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v, k) => (k === 5 || k === 9 ? NaN : v)) }), { missingX: "tsr" });
  check("fitted with gaps: the limits are those of the imputed calibration rows", alike(await em.diagnostics(), await em.diagnostics(completed, { cohort: "calibration" })) === 0 && alike(await em.diagnostics(test), await em.diagnostics(test, { calibration: completed })) === 0);
  check("a new row with gaps has no DModX and says how many", ofGaps.rows[0].numMissing === 2 && Number.isNaN(ofGaps.rows[0].dmodx) && ofGaps.rows[0].q === ofGaps.qResiduals[0] && !("numMissing" in ofGaps.rows[1]) && Number.isFinite(ofGaps.rows[1].dmodx));
  // As many components as the rows allow, and rows that are all the same.
  const every = await pw.pca().fit(cal.take([0, 1, 2, 3, 4]));
  const exact = await every.diagnostics(test);
  check("all components of 5 rows: 4 count for T², Q and the calibration limit have none, and warnings say so", exact.warnings.length === 2 && Number.isFinite(exact.limits.t2) && Number.isNaN(exact.limits.t2Calibration) && Number.isNaN(exact.limits.q) && exact.rows.every((row) => row.qRatio !== row.qRatio), JSON.stringify([exact.limits, exact.warnings]));

  // Steps that end in a PCA: the PCA of what the others give.
  const range = pw.selectRange({ start: 600, end: 1200 });
  const steps = await pw.fitSteps([range, pw.snv(), template], cal);
  const before = await pw.fitSteps([range, pw.snv()], cal);
  const alone = await template.fit(before.transformed);
  const rowsBefore = await before.transform(test);
  const [chained, single] = [await steps.diagnostics(test), await alone.diagnostics(rowsBefore)];
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  check("fitSteps([..., pca()]).diagnostics(): the PCA of the preprocessed spectra, bit for bit", same(chained, single) && same(await steps.diagnostics(), await alone.diagnostics()) && same64(chained.scores, (await steps.transform(test)).X));
  check("... and its latentDiagnostics()", same(await steps.latentDiagnostics(undefined, { test }), await alone.latentDiagnostics(undefined, { test: rowsBefore })) && same(await steps.latentDiagnostics(test, { validation: cal, components: [2] }), await alone.latentDiagnostics(rowsBefore, { validation: before.transformed, components: [2] })));
  const [split, plain] = [await steps.modelContributions(test), await alone.modelContributions(rowsBefore)];
  check("... and its modelContributions(), at the wavelengths and columns of the data", same(split.qAmplitude, plain.qAmplitude) && same(split.t2Contributions, plain.t2Contributions) && same64(split.axis, before.axis === null ? [] : rowsBefore.axis) && split.columns.every((j, k) => cal.axis[j] === split.axis[k]) && split.columns[0] > 0);
  const twinSteps = await pw.pipeline(range, pw.snv(), pw.pcr({ components: 4 })).fit(cal);
  check("... which are those of a pipeline that ends in pcr()", alike(chained, await twinSteps.diagnostics(test)) <= 1e-9 && relWorst(split.qContributions, (await twinSteps.modelContributions(test)).qContributions) <= 1e-9);
  const twice = await pw.fitSteps([pw.pca({ numComponents: 6 }), pw.pca({ numComponents: 2 })], cal);
  const ofComputed = await twice.modelContributions(test);
  check("behind computed features the contributions have their names", ofComputed.axis === null && ofComputed.columns === null && ofComputed.names.join() === "pca0,pca1,pca2,pca3,pca4,pca5" && ofComputed.qAmplitude[0].length === 6);
  const imputing = await pw.fitSteps([pw.fittedImputerStep(), template], holed);
  check("behind an imputer spectra with gaps are filled by it, the calibration spectra too", (await imputing.diagnostics(holed)).rows.every((row) => Number.isFinite(row.dmodx)) && (await imputing.diagnostics()).rows.length === 40);
  const robust = await pw.fitSteps([pw.snv(), pw.robustPca({ numComponents: 2 })], cal);
  const snvCal = (await pw.fitSteps([pw.snv()], cal)).transformed;
  const robustAlone = await pw.robustPca({ numComponents: 2 }).fit(snvCal);
  check("steps that end in robustPca(): its own diagnostics() and latentDiagnostics()", same(await robust.diagnostics(cal), await robustAlone.diagnostics(snvCal)) && same(await robust.latentDiagnostics(), await robustAlone.latentDiagnostics()));
  const later = await pw.fitSteps([pw.snv(), pw.robustPca({ numComponents: 5 }), pw.standardScale(), pw.pca({ numComponents: 2 })], cal);
  const scores = (await pw.fitSteps([pw.snv(), pw.robustPca({ numComponents: 5 }), pw.standardScale()], cal)).transformed;
  check("a pca() behind a step of a later family", same((await later.diagnostics()).rows, (await (await pw.pca({ numComponents: 2 }).fit(scores)).diagnostics()).rows) && (await later.modelContributions(test)).names.length === 5);

  // A step that centres each batch by its own mean needs the batches in these questions too, in the engine's chain and in one with a later step.
  const batched = (d, names) => new pw.Dataset({ ...d, groups: d.ids.map((_, i) => names[i % names.length]), groupName: "batch" });
  const [calBatches, testBatches] = [batched(cal, ["b", "a", "c"]), batched(test, ["c", "b"])]; // (in another order, so that the codes of new rows count)
  const byBatch = pw.groupCenterStep({ mode: "within" });
  const grid = pw.interpolateAxisStep({ commonXAxis: Array.from({ length: 40 }, (_, j) => 1100 + 20 * j) });
  for (const [what, list, ending] of [
    ["alone", [byBatch], template], ["behind snv()", [pw.snv(), byBatch], template], ["before snv()", [byBatch, pw.snv()], template],
    ["behind a later step", [grid, byBatch], template], ["behind it and before snv()", [grid, byBatch, pw.snv()], template], ["before rotatedPca()", [byBatch], pw.rotatedPca({ numComponents: 3 })],
  ]) {
    const chain = await pw.fitSteps([...list, ending], calBatches);
    const only = await pw.fitSteps(list, calBatches);
    const [centred, fresh] = [only.transformed, await only.transform(testBatches)];
    const after = await ending.fit(centred);
    const [d, e] = [await chain.modelContributions(testBatches), await after.modelContributions(fresh)];
    const path = ending !== template || same(await chain.latentDiagnostics(undefined, { test: testBatches }), await after.latentDiagnostics(undefined, { test: fresh }));
    check(`groupCenterStep() in mode "within" ${what}: diagnostics(), latentDiagnostics() and modelContributions() of the centred spectra, bit for bit`, same(await chain.diagnostics(testBatches), await after.diagnostics(fresh)) && same(await chain.diagnostics(), await after.diagnostics()) && path && same(d.qAmplitude, e.qAmplitude) && same(d.t2Contributions, e.t2Contributions));
    const without = await outcome(() => chain.diagnostics(test));
    check("... and new rows without batches are refused", /MissingGroupLabels/.test(without.error?.message), shown(without.error));
    for (const one of [chain, only, after]) one.dispose();
  }
  const level = await pw.pca({ numComponents: 2 }).fit(new pw.Dataset({ ...cal, X: new Float64Array(cal.X.length).fill(1) }));
  const [none] = (await level.diagnostics()).warnings;
  check("spectra that do not differ: no T² limit because no component could be extracted, not for want of rows", /^The T² limit is undefined: no component could be extracted, so/.test(none), none);

  const refused = [
    ["other rows as the calibration rows", () => model.diagnostics(test, { cohort: "calibration" }), "NOT_CALIBRATION"],
    ["other rows for the limits of the own ones", () => model.diagnostics(undefined, { calibration: test }), "INVALID_OPTION"],
    ["missingX for the own rows", () => model.diagnostics(undefined, { missingX: "tsr" }), "INVALID_OPTION"],
    ["confidence 1", () => model.diagnostics(test, { confidence: 1 }), "INVALID_OPTION"],
    ["a cohort there is not", () => model.diagnostics(test, { cohort: "old" }), "INVALID_OPTION"],
    ["meanCentered as a number", () => model.diagnostics(test, { meanCentered: 1 }), "INVALID_OPTION"],
    ["an option there is not", () => model.diagnostics(test, { limits: true }), "INVALID_OPTION"],
    ["one row for the limits", () => model.diagnostics(test, { calibration: cal.take([0]) }), "TOO_FEW_ROWS"],
    ["gaps in the rows for the limits", () => model.diagnostics(test, { calibration: holed }), "NON_FINITE"],
    ["gaps for latentDiagnostics()", () => em.latentDiagnostics(holed), "NON_FINITE"],
    ["a fifth of 4 components", () => model.latentDiagnostics(undefined, { components: [5] }), "INVALID_OPTION"],
    ["steps that end in none", () => before.diagnostics(test), "UNSUPPORTED_MODEL"],
    ["another axis", () => steps.diagnostics(rowsBefore), "AXIS_MISMATCH"],
  ];
  for (const [what, run, code] of refused) {
    const { error } = await outcome(run);
    check(`refused, ${what}: ${code}`, error?.code === code, shown(error));
  }
  check("a fitted pca() keeps its calibration spectra", model.calibration.X.length === cal.X.length);
  for (const one of [model, steps, later, robust]) one.dispose();
  check("... until dispose()", model.calibration === null);
  const gone = await Promise.all([model, steps, later, robust].flatMap((one) => [outcome(() => one.diagnostics(test)), outcome(() => one.latentDiagnostics())]));
  check("after dispose(): STALE_HANDLE", gone.every(({ error }) => error?.code === "STALE_HANDLE"), gone.map(({ error }) => shown(error)).join("; "));
}

// ---- PLS.transform's second output and PLS.inverseTransform, of one response and of several.
{
  console.log("\nScores of the responses, and both blocks from their scores: pls()");
  const cases = JSON.parse(readFileSync(fixtures + "pls2_patworks_reference.json", "utf8")).cases.filter((c) => c.options.DType !== "single");
  const pickSpectra = ({ y, responseName, responseUnit, ...rest }) => rest;
  const several = (name, X, Y) => new pw.Dataset({ ...pickSpectra(dataset(name, X)), Y: Float64Array.from(Y.flat()), responseNames: Y[0].map((_, j) => `y${j + 1}`), responseUnits: Y[0].map(() => "") });
  const tolerance = { abs: 1e-9, rel: 2e-9 };
  for (const c of cases.filter((c) => c.maxStableComponents > 0)) {
    const [k, q] = [c.numComponents, c.Ytrain[0].length];
    const of = (name, X, Y) => (q > 1 ? several(name, X, Y) : dataset(name, X, { y: Y.flat() }));
    const [train, fresh] = [of("train", c.Xtrain, c.Ytrain), of("new", c.Xtest, c.Ytest)];
    const model = await pw.pipeline(pw.pls({ components: k, scale: c.scale, algorithm: c.algorithm })).fit(train);
    const { xWeights } = await model.latentVariables();
    const sign = Array.from({ length: k }, (_, a) => (c.xWeights.reduce((sum, row, j) => sum + row[a] * xWeights[j * k + a], 0) < 0 ? -1 : 1));
    const { scores, yScores, columns } = await model.transform(fresh, { yScores: true });
    const signed = (values) => Array.from(values, (v, at) => v * sign[at % k]);
    const back = await model.inverseTransform(scores, { yScores });
    const ok = within(signed(scores), c.testXScores, tolerance) && within(signed(yScores), c.testYScores, tolerance) && within(back.X, c.reconstructedX, tolerance) && within(back.Y, c.reconstructedY, tolerance);
    check(`${c.name}: PATworks' scores of both blocks and what is rebuilt from them`, ok && columns === k && back.rows === c.Xtest.length && back.cols === c.Xtest[0].length && same64(back.axis, fresh.axis), sci(Math.max(worst(signed(yScores), c.testYScores), worst(back.X, c.reconstructedX), worst(back.Y, c.reconstructedY))));
    model.dispose();
  }
  const [cal, test] = [beer.role("calibration"), beer.role("test")];
  const range = pw.selectRange({ start: 600, end: 1200 });
  for (const algorithm of ["ikpls1", "ikpls2", "simpls", "dspls"]) {
    const model = await pw.pipeline(range, pw.snv(), pw.pls({ components: 4, algorithm, scale: true })).fit(cal);
    const { scores, yScores } = await model.transform(test, { yScores: true });
    // One response: u = (y - mean) / SD / (q q') q, from the definition of a pseudo-inverse.
    const { yLoadings, xScores } = await model.latentVariables();
    const mean = cal.y.reduce((a, b) => a + b) / cal.rows;
    const sd = Math.sqrt(cal.y.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (cal.rows - 1));
    const length = yLoadings.reduce((sum, v) => sum + v * v, 0);
    const u = Array.from(test.y).flatMap((v) => Array.from(yLoadings, (l) => (((v - mean) / sd) * l) / length));
    // What is left of the spectra is what diagnostics() calls Q.
    const back = await model.inverseTransform(scores, { yScores });
    const seen = (await pw.fitSteps([range, pw.snv()], cal)).transform(test);
    const { X, axis } = await seen;
    const q = Array.from({ length: test.rows }, (_, i) => back.X.subarray(i * back.cols, (i + 1) * back.cols).reduce((sum, v, j) => sum + (X[i * back.cols + j] - v) ** 2, 0));
    const { rows } = await model.diagnostics(test);
    check(`${algorithm}: the scores of the references by their formula, which give these again; Q is what the rebuilt spectra lack`, relWorst(yScores, u) <= 1e-12 && relWorst(back.Y, test.y) <= 1e-12 && relWorst(q, rows.map((row) => row.q)) <= 1e-9 && same64(back.axis, axis) && back.columns.every((j, at) => cal.axis[j] === axis[at]));
    const some = await model.inverseTransform(Array.from({ length: test.rows }, (_, i) => scores.slice(i * 4, i * 4 + 2)));
    const flatly = await model.inverseTransform(scores.filter((_, at) => at % 4 < 2), { columns: 2 });
    const fewer = await pw.pipeline(range, pw.snv(), pw.pls({ components: 2, algorithm, scale: true })).fit(cal);
    check("... from the first two components: as the model of two", same64(some.X, flatly.X) && relWorst(some.X, (await fewer.inverseTransform((await fewer.transform(test)).scores)).X) <= 1e-12 && !("Y" in some));
    check("... { yScores: false } is transform() without the option", JSON.stringify(await model.transform(test, { yScores: false })) === JSON.stringify(await model.transform(test)) && xScores.length === 160);
    for (const one of [model, fewer]) one.dispose();
  }
  // MissingY: a row without its reference has scores of the spectra alone (PLS.scoreResponses), or is refused.
  const lacking = new pw.Dataset({ ...test, y: test.y.map((v, i) => (i === 1 ? NaN : v)) });
  const [strict, lenient] = [await pw.pipeline(pw.pls({ components: 3 })).fit(cal), await pw.pipeline(pw.pls({ components: 3, missingY: "omit" })).fit(cal)];
  const holes = await lenient.transform(lacking, { yScores: true });
  check('missingY: "omit": NaN for the row without a reference, the others as ever', holes.yScores.every((v, at) => Number.isNaN(v) === (Math.floor(at / 3) === 1)) && holes.scores.every(Number.isFinite));
  const pcr = await pw.pipeline(pw.pcr({ components: 2 })).fit(cal);
  for (const [what, run, code] of [
    ["a missing reference", () => strict.transform(lacking, { yScores: true }), "NON_FINITE"],
    ["an infinite one", () => lenient.transform(new pw.Dataset({ ...test, y: test.y.map((v, i) => (i ? v : Infinity)) }), { yScores: true }), "NON_FINITE"],
    ["yScores as a word", () => strict.transform(test, { yScores: "yes" }), "INVALID_OPTION"],
    ["yScores of a pcr()", () => pcr.transform(test, { yScores: true }), "UNSUPPORTED_MODEL"],
    ["inverseTransform() of a pcr()", () => pcr.inverseTransform([[1, 2]]), "UNSUPPORTED_MODEL"],
    ["more scores than components", () => strict.inverseTransform([[1, 2, 3, 4]]), "SHAPE_MISMATCH"],
    ["rows of two lengths", () => strict.inverseTransform([[1, 2], [1]]), "SHAPE_MISMATCH"],
    ["no scores", () => strict.inverseTransform([]), "SHAPE_MISMATCH"],
    ["numbers that fill no rows", () => strict.inverseTransform([1, 2, 3, 4]), "SHAPE_MISMATCH"],
    ["a score that is no number", () => strict.inverseTransform([[1, NaN]]), "NON_FINITE"],
    ["scores and yScores of other numbers of samples", () => strict.inverseTransform([[1, 2, 3], [1, 2, 3]], { yScores: [[1, 2, 3]] }), "SHAPE_MISMATCH"],
    ["what transform() gave, whole", async () => strict.inverseTransform(await strict.transform(test)), "INVALID_OPTION"],
    ["an option there is not", () => strict.inverseTransform([[1]], { rows: 1 }), "INVALID_OPTION"],
  ]) {
    const { error } = await outcome(run);
    check(`refused, ${what}: ${code}`, error?.code === code, shown(error));
  }
  const linear = await pw.pipeline(pw.pca({ numComponents: 3 }), pw.mlr()).fit(cal);
  const [plainly, withY] = [await outcome(() => linear.transform(test)), await outcome(() => linear.transform(test, { yScores: true }))];
  check("yScores of an mlr(): refused as its transform() is, as a model without scores", withY.error?.code === "UNSUPPORTED_MODEL" && withY.error.message === plainly.error.message && /mlr\(\) regresses on the variables themselves/.test(withY.error.message), shown(withY.error));
  for (const [name, model] of Object.entries({ huberPls: pw.huberPls({ components: 2 }), kernelPls: pw.kernelPls({ components: 2 }), robustPls: pw.robustPls({ numComponents: 2 }), npls: pw.npls({ numComponents: 2, featureShape: [cal.cols, 1] }), predictorEnvelope: pw.predictorEnvelope({ dimension: 2 }) })) {
    const one = await pw.pipeline(pw.snv(), model).fit(cal);
    const { error } = await outcome(() => one.transform(test, { yScores: true }));
    check(`yScores of ${name}(), which has none: refused, and its scores come without`, error?.code === "INVALID_OPTION" && /"yScores" is not an option of transform\(\)/.test(error.message) && (await one.transform(test)).ids.length === test.rows, shown(error));
    one.dispose();
  }
  linear.dispose();
  strict.dispose();
  check("after dispose(): STALE_HANDLE", (await outcome(() => strict.inverseTransform([[1]]))).error?.code === "STALE_HANDLE" && (await outcome(() => strict.transform(test, { yScores: true }))).error?.code === "STALE_HANDLE");
}

// ---- MissingDataTest / MissingDataFitTest assertions on deterministic rank-3 data.
{
  const m = patworks.missing;
  const tol = m.tolerances;
  // A deterministic stand-in for randn (the tests' mt19937ar randn draws are not reproduced).
  const draw = (seed) => {
    let k = seed;
    return () => {
      k++;
      return Math.sin(k * 12.9898 + seed * 78.233) * 1.7 + Math.cos(k * 4.1414) * 0.9;
    };
  };
  const lowRank = (noise) => {
    const r = draw(42);
    const p = 12;
    const L = Array.from({ length: p }, () => [r(), r(), r()]);
    const offset = Array.from({ length: p }, () => 10 + r());
    const scales = [5, 3, 2];
    const make = (rows) => Array.from({ length: rows }, () => {
      const t = scales.map((s) => s * r());
      return Array.from({ length: p }, (_, j) => t[0] * L[j][0] + t[1] * L[j][1] + t[2] * L[j][2] + offset[j] + noise * r());
    });
    return { X: make(30), Xnew: make(6) };
  };
  const withGaps = (X) => {
    const g = X.map((row) => row.slice());
    for (const [i, cols] of m.gaps) for (const j of cols) g[i][j] = NaN;
    return g;
  };
  const same = (a, b) => a.length === b.length && a.every((v, k) => Object.is(v, b[k]));
  {
    const { X, Xnew } = lowRank(0.05);
    const model = await pw.pca({ numComponents: 3, storeCovariance: true }).fit(dataset("X", X));
    const dn = dataset("new", Xnew);
    const ref = (await model.transform(dn)).scores;
    const tsr = (await model.transform(dn, { missingX: "tsr" })).scores;
    const pmp = (await model.transform(dn, { missingX: "pmp" })).scores;
    const lat = same((await model.transformLatent(dn, { missingX: "tsr" })).scores, (await model.transformLatent(dn)).scores);
    check("complete rows: transform with tsr and pmp = the default, bit for bit", same(tsr, ref) && same(pmp, ref) && lat);
    const mixed = Xnew.map((row) => row.slice());
    mixed[1][2] = NaN;
    mixed[1][6] = NaN;
    const ms = (await model.transform(dataset("mixed", mixed), { missingX: "tsr" })).scores;
    check("complete rows of a mixed input keep the default scores exactly", [0, 2, 3, 4, 5].every((i) => same(ms.slice(i * 3, i * 3 + 3), ref.slice(i * 3, i * 3 + 3))));
    const def = await outcome(() => model.transform(dataset("mixed", mixed)));
    check("NaN with the default missingX (model not fitted with em): NON_FINITE", def.error?.code === "NON_FINITE", shown(def.error));
    const noCov = await pw.pca({ numComponents: 3 }).fit(dataset("X", X));
    const need = await outcome(() => noCov.transform(dataset("mixed", mixed), { missingX: "tsr" }));
    check("tsr without the stored covariance: INVALID_OPTION (CovarianceNotStored)", need.error?.details?.id === "patworks:missing:CovarianceNotStored", shown(need.error));
    const allMissing = Xnew.map((row, i) => (i === 0 ? row.map(() => NaN) : row));
    const empty = await outcome(() => model.transform(dataset("empty", allMissing), { missingX: "pmp" }));
    check("a row with every variable missing: ALL_MISSING (AllVariablesMissing)", empty.error?.details?.id === "patworks:missing:AllVariablesMissing", shown(empty.error));
    const few = Xnew.map((row, i) => (i === 0 ? row.map((v, j) => (j < 2 ? v : NaN)) : row));
    const ill = await model.transform(dataset("few", few), { missingX: "pmp" });
    check("fewer observed variables than components: minimum-norm estimate and the IllConditioned warning", ill.warnings.length === 1 && /IllConditioned/.test(ill.warnings[0]));
    // pcaDiagnosticsUseObservedVariablesOnly (noisy part)
    const row = [Xnew[0].map((v, j) => (j >= 3 && j <= 5 ? NaN : v))];
    const dg = await model.diagnostics(dataset("row", row), { missingX: "pmp" });
    let qObserved = 0;
    row[0].forEach((v, j) => {
      if (!Number.isNaN(v)) qObserved += (v - dg.reconstruction[j]) ** 2;
    });
    check(`Q of a gapped noisy row sums the observed residuals only (RelTol ${tol.qObservedRelTol})`, within([dg.qResiduals[0]], [qObserved], { rel: tol.qObservedRelTol }));
    model.dispose();
    noCov.dispose();
  }
  {
    const { X, Xnew } = lowRank(0);
    const model = await pw.pca({ numComponents: 3, storeCovariance: true }).fit(dataset("X", X));
    const dn = dataset("new", Xnew);
    const gapped = dataset("gapped", withGaps(Xnew));
    const ref = (await model.transform(dn)).scores;
    const et = worst((await model.transform(gapped, { missingX: "tsr" })).scores, ref);
    const ep = worst((await model.transform(gapped, { missingX: "pmp" })).scores, ref);
    check(`exact rank-3 rows with gaps: tsr (${sci(et)}) and pmp (${sci(ep)}) recover the scores (AbsTol ${tol.scores})`, et <= tol.scores && ep <= tol.scores);
    const dg = await model.diagnostics(gapped, { missingX: "tsr" });
    const full = await model.diagnostics(dn);
    const nanAtGaps = withGaps(Xnew).flat().every((v, k) => !Number.isNaN(v) || Number.isNaN(dg.residuals[k]));
    check(`diagnostics with gaps: reconstruction = the complete rows (AbsTol ${tol.reconstruction}), Q = 0 (${tol.q}), residuals NaN at the gaps, T² = the complete rows' (RelTol ${tol.t2RelTol})`,
      worst(dg.reconstruction, Xnew.flat()) <= tol.reconstruction && worst(dg.qResiduals, new Array(6).fill(0)) <= tol.q && nanAtGaps && within(dg.hotellingT2, full.hotellingT2, { rel: tol.t2RelTol }));
    // emPcaRecoversExactLowRankData (a deterministic 10% mask)
    const mask = X.map((row, i) => row.map((_, j) => (i * 7 + j * 3) % 10 === 0 && j !== 11));
    const gx = X.map((row, i) => row.map((v, j) => (mask[i][j] ? NaN : v)));
    const em = await pw.pca({ numComponents: 3, missingX: "em", tolerance: 1e-13, maxIterations: 20000 }).fit(dataset("gx", gx));
    const truth = [];
    for (let j = 0; j < 12; j++) for (let i = 0; i < 30; i++) if (mask[i][j]) truth.push(X[i][j]);
    const plain = await pw.pca({ numComponents: 3 }).fit(dataset("X", X));
    const entriesOk = em.missingEntries.length === truth.length && em.numMissing === truth.length && Math.abs(em.missingFraction - truth.length / 360) <= 1e-15;
    check(`EM-PCA: ${truth.length} gaps imputed to the exact values (${sci(worst(em.imputedValues, truth))} <= ${tol.imputed}), explained variance (RelTol ${tol.varianceRelTol}), covariance factor stored (${em.terminationReason} after ${em.numIterations} iterations)`,
      entriesOk && worst(em.imputedValues, truth) <= tol.imputed && within(em.explainedVariance, plain.explainedVariance, { rel: tol.varianceRelTol }) && em.covarianceFactorColumns > 0);
    const emDefault = await pw.pca({ numComponents: 3, missingX: "em" }).fit(dataset("X", X));
    check("EM on complete data is the default model bit for bit (components, scores, transform)",
      same(emDefault.components, plain.components) && same(emDefault.scores, plain.scores) && same((await emDefault.transform(dn)).scores, (await plain.transform(dn)).scores) && emDefault.terminationReason === "complete-data");
    const all = await outcome(() => pw.pca({ missingX: "em" }).fit(dataset("gx", gx)));
    check("EM with every component: COMPONENTS_UNAVAILABLE (missing:TooManyComponents)", all.error?.details?.id === "patworks:missing:TooManyComponents", shown(all.error));
    const nan = await outcome(() => pw.pca({ numComponents: 2 }).fit(dataset("gx", gx)));
    check("NaN in the calibration without missingX em: NON_FINITE", nan.error?.code === "NON_FINITE", shown(nan.error));
    // The convergence diagnostics and the NotConverged text (MissingDataFitTest).
    let observed = 0;
    for (let j = 0; j < 12; j++) if (gx.some((row) => Number.isNaN(row[j]))) for (const row of gx) if (!Number.isNaN(row[j])) observed = Math.max(observed, Math.abs(row[j]));
    check("EM diagnostics: converged, lastRelativeChange <= tolerance, maxAbsImputed and maxAbsObserved the exact maxima",
      em.converged === true && em.lastRelativeChange > 0 && em.lastRelativeChange <= 1e-13 && em.maxAbsImputed === maxAbs(em.imputedValues) && em.maxAbsObserved === observed && em.warnings.length === 0);
    check("EM diagnostics of complete data: converged, 0, 0, 0", emDefault.converged === true && emDefault.lastRelativeChange === 0 && emDefault.maxAbsImputed === 0 && emDefault.maxAbsObserved === 0 && plain.converged === true);
    const limited = await pw.pca({ numComponents: 3, missingX: "em", maxIterations: 2 }).fit(dataset("gx", gx));
    const text = limited.warnings[0] ?? "";
    const four = (v) => String(Number(v.toPrecision(4))); // sprintf's %.4g for 1e-4 <= v < 1e4
    check("stopped at maxIterations: not converged, the warning gives the last update and both magnitudes, no advice to iterate more",
      limited.converged === false && limited.numIterations === 2 && limited.terminationReason === "maximum-iterations" && limited.lastRelativeChange > 1e-8 && limited.warnings.length === 1 &&
        ['MissingX="em" imputation of patworks.decomposition.PCA (3 components)', "MaxIterations=2", `Largest imputed |value| ${four(limited.maxAbsImputed)}`, `largest observed |value| of the variables with gaps ${four(observed)}`, "(patworks:missing:NotConverged)"].every((part) => text.includes(part)) &&
        Math.abs(Number(/last relative update of (\S+)/.exec(text)?.[1]) / limited.lastRelativeChange - 1) <= 5e-3 && !/raise MaxIterations/.test(text), text);
    for (const x of [model, em, plain, emDefault, limited]) x.dispose();
  }
}

// ---- TrimmedScoreRankTest: a weak observed band still gives the second contrast.
{
  const m = patworks.missingRank;
  const h = m.hadamard;
  const X = h.map((row) => [3 * row[1], 2 * row[2], row[3], 2e-4 * row[2]]);
  for (const solver of ["full", "covariance_eigh"]) {
    const model = await pw.pca({ numComponents: m.numComponents, storeCovariance: true, solver }).fit(dataset("hadamard", X));
    const t = await model.transform(dataset("query", [m.query.map(num)]), { missingX: "tsr" });
    const back = await model.inverseTransform(t.scores);
    const e = worst(back.X, m.expected);
    check(`TSR of a rank-deficient row (${solver}): reconstruction [3 2 0 2e-4] (${sci(e)} <= ${m.absTol}; [3 0 0 0] with the Gram matrix's pseudo-inverse), IllConditioned warned`, e <= m.absTol && /IllConditioned/.test(t.warnings[0] ?? ""), Array.from(back.X).join());
    model.dispose();
  }
}

// ---- ExportMissingDataTest: NaN through FeatureSchema, a leading FittedImputer and latentDiagnostics.
{
  const m = patworks.missingChain;
  const { tol } = m;
  const G = m.X.map((row) => row.slice());
  for (const [i, j] of m.gaps) G[i][j] = NaN;
  const complete = dataset("complete", m.X, { y: m.y });
  const gapped = dataset("gapped", G, { y: m.y });
  const first = gapped.take([0, 1, 2]);
  const schema = await pw.featureSchema().fit(gapped);
  const checked = await schema.transform(gapped);
  check(`FeatureSchema passes ${m.gaps.length} NaN unchanged at fit and transform`, same64(checked.X, gapped.X));
  const bare = await pw.pipeline(pw.fittedImputerStep(), pw.pls({ components: m.numComponents })).fit(gapped);
  const chained = await pw.pipeline(pw.fittedImputerStep(), pw.pls({ components: m.numComponents })).fit(checked);
  const both = [(await chained.predict(checked)).values, (await bare.predict(gapped)).values];
  check(`schema, then imputer and PLS: the predictions without the schema (RelTol and AbsTol ${tol})`, within(both[0], both[1], { abs: tol, rel: tol }));
  const withSchema = await chained.latentDiagnostics(checked, { test: await schema.transform(first) });
  const alone = await bare.latentDiagnostics(gapped, { test: first });
  check(`latentDiagnostics of gapped cohorts behind the imputer, with and without the schema: Q and T² (${tol})`,
    within(withSchema.calibration.q, alone.calibration.q, { abs: tol, rel: tol }) && within(withSchema.test.t2, alone.test.t2, { abs: tol, rel: tol }) && flat(alone.test.q).every(Number.isFinite));
  const plain = await pw.pipeline(pw.pls({ components: m.numComponents })).fit(complete);
  const refused = await outcome(() => plain.latentDiagnostics(gapped));
  check("latentDiagnostics of gapped rows without the imputer: NON_FINITE", refused.error?.code === "NON_FINITE", shown(refused.error));
  for (const x of [bare, chained, plain]) x.dispose();
}

// ---- LearnMissingDataTest: the lessons beerMissingBands and beerImputationCheck.
{
  const m = patworks.missingLessons;
  const r = reference.lessons;
  const t = r.tolerances;
  const cal = beer.role("calibration");
  const p = r.columns.length;
  const grid = new pw.Dataset({ ...cal, axis: Float64Array.from(r.columns, (j) => cal.axis[j]), X: Float64Array.from({ length: cal.rows * p }, (_, k) => cal.X[Math.floor(k / p) * cal.cols + r.columns[k % p]]) });
  const rowsOf = (keep) => grid.take(Array.from({ length: grid.rows }, (_, i) => i).filter(keep));
  const rms = (values) => Math.sqrt(values.reduce((s, v) => s + v * v, 0) / values.length);
  const relative = (a, e) => Math.abs(a - e) / Math.abs(e);
  const train = rowsOf((i) => i % 4 !== 3);
  const known = rowsOf((i) => i % 4 === 3);
  const template = pw.pipeline(pw.pls({ components: r.components }));
  const pls = await template.fit(train);
  const errors = async (d) => rms(Array.from((await pls.predict(d)).values, (v, i) => v - d.y[i]));
  const mean = train.y.reduce((s, v) => s + v, 0) / train.rows;
  const got = [await errors(known), await errors(train), (await pw.crossValidate(template, grid, { method: "venetian", folds: 4 })).rmse, rms(Array.from(known.y, (v) => v - mean)), (await pw.crossValidate(template, grid, { method: "venetian", folds: 5 })).rmse];
  check(`lessons: complete, training, rotated, training-mean and control errors as PATworks prints them (AbsTol ${m.absTol})`, within(got, [m.completeRmse, m.trainingRmse, m.rotatedRmse, m.meanRmse, m.controlRmsecv], { abs: m.absTol }), got.join());
  const pc = await pw.pca({ numComponents: r.components, storeCovariance: true }).fit(train);
  let band = 0;
  for (const b of r.bands) {
    const query = new pw.Dataset({ ...known, X: known.X.map((v, k) => (b.hidden.includes(k % p) ? NaN : v)) });
    for (const missingX of ["tsr", "pmp"]) {
      const back = await pc.inverseTransform((await pc.transform(query, { missingX })).scores);
      const off = Array.from(back.X, (v, k) => v - known.X[k]).filter((_, k) => b.hidden.includes(k % p));
      band = Math.max(band, relative(rms(off), b[missingX]));
    }
  }
  check(`beerMissingBands: absorbance RMSE of eight hidden readings, TSR and PMP, scattered and block = NumPy's (${sci(band)} <= ${t.values})`, band <= t.values);
  const sse = [0, 0];
  let gaps = 0;
  let values = 0;
  let change = 0;
  let exact = true;
  for (const [k, f] of r.folds.entries()) {
    const full = rowsOf((i) => i % 5 !== k);
    const rows = Array.from({ length: grid.rows }, (_, i) => i).filter((i) => i % 5 !== k);
    const a = new pw.Dataset({ ...full, X: full.X.map((v, c) => ((7 * (rows[Math.floor(c / p)] + 1) + (c % p) + 1) % 19 === 0 ? NaN : v)) });
    const byMean = await (await pw.fittedImputer({ strategy: "mean" }).fit(a)).transform(a);
    const em = await pw.pca({ numComponents: r.components, missingX: "em" }).fit(a);
    a.X.forEach((v, c) => { if (Number.isNaN(v)) sse[0] += (byMean.X[c] - full.X[c]) ** 2; });
    const own = em.missingEntries.reduce((s, e, c) => s + (em.imputedValues[c] - full.X[e.row * p + e.column]) ** 2, 0);
    sse[1] += own;
    gaps += em.numMissing;
    exact &&= em.converged && em.numIterations === f.iterations && em.numMissing === f.gaps && em.maxAbsObserved === f.maxAbsObserved && em.numIterations >= m.iterations[0] && em.numIterations <= m.iterations[1] && em.maxAbsImputed < 2 * em.maxAbsObserved;
    values = Math.max(values, relative(em.maxAbsImputed, f.maxAbsImputed), relative(own, f.sse));
    change = Math.max(change, relative(em.lastRelativeChange, f.lastRelativeChange));
    em.dispose();
  }
  check(`beerImputationCheck: every fold converges in NumPy's iterations (${r.folds.map((f) => f.iterations).join(", ")}), largest observed value exact, imputed values (${sci(values)} <= ${t.values}) and last relative change (${sci(change)} <= ${t.change})`, exact && values <= t.values && change <= t.change);
  const absorbance = sse.map((s) => Math.sqrt(s / gaps));
  check(`beerImputationCheck: hidden-cell RMSE ${absorbance.map((v) => v.toFixed(6)).join(" and ")} as PATworks prints them (RelTol ${m.absorbanceRelTol})`, within(absorbance, m.absorbanceRmse, { rel: m.absorbanceRelTol }));
  pls.dispose();
  pc.dispose();
}

// ============================================================ 2. independent reference
console.log("\nIndependent NumPy/SciPy reference (models_reference.json)");
const snv = async (d) => pw.preprocess(d, [pw.snv()]);
const cal = beer.role("calibration");
const test = beer.role("test");
const scal = await snv(cal);
const stest = await snv(test);
{
  const r = reference.pls;
  const t = r.tolerances;
  for (const algorithm of ["ikpls1", "ikpls2", "simpls", "dspls"]) {
    const started = performance.now();
    const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: r.components, algorithm })).fit(cal);
    const ms = performance.now() - started;
    const lv = await fitted.latentVariables();
    const pred = (await fitted.predict(test)).values;
    const unit = algorithm === "simpls" || algorithm === "dspls";
    const errs = {
      coef: relWorst(fitted.coef, r.coef),
      weights: worst(lv.xWeights, pxa(r.xWeights)),
      scores: relWorst(lv.xScores, pxa(unit ? r.unitScores : r.scores)),
      predictions: relWorst(pred, r.testPredictions),
      explained: Math.max(worst(lv.explainedXVarianceRatio, r.explainedX), worst(lv.explainedYVarianceRatio, r.explainedY)),
    };
    const ok = errs.coef <= t.coefRel && errs.weights <= t.weights && errs.scores <= t.scores && errs.predictions <= t.predictions && errs.explained <= t.explained;
    check(`PLS ${algorithm} on SNV beer = NIPALS (${Object.entries(errs).map(([k, e]) => `${k} ${sci(e)}`).join(", ")}; fit ${ms.toFixed(0)} ms)`, ok);
    if (algorithm === "simpls") {
      const s = Math.max(relWorst(lv.xScores, pxa(r.simplsScores)), relWorst(fitted.coef, r.simplsCoef));
      check(`PLS simpls = textbook SIMPLS (de Jong 1993) scores and coefficients (${sci(s)} <= ${t.scores})`, s <= t.scores);
    }
    fitted.dispose();
  }
}
{
  const r = reference.pca;
  const t = r.tolerances;
  const started = performance.now();
  const f = await pw.pca({ numComponents: r.fraction }).fit(scal);
  const fitMs = performance.now() - started;
  check(`PCA fraction ${r.fraction} on SNV beer keeps ${r.fractionCount} components with NumPy's ratios (${sci(worst(f.explainedVarianceRatio, r.fractionRatio))}; fit ${fitMs.toFixed(0)} ms)`, f.numComponentsFitted === r.fractionCount && worst(f.explainedVarianceRatio, r.fractionRatio) <= t.variance);
  const m = await pw.pca({ numComponents: r.components }).fit(scal);
  const scale = Math.max(...flat(r.scores).map(Math.abs));
  const errs = {
    loadings: worst(m.loadings, pxa(r.loadings)),
    variance: relWorst(m.explainedVariance, r.variance),
    ratio: worst(m.explainedVarianceRatio, r.ratio),
    noise: Math.abs(m.noiseVariance - r.noise) / r.noise,
    scores: worst((await m.transform(stest)).scores, pxa(r.scores), scale),
  };
  const dg = await m.diagnostics(stest);
  errs.q = relWorst(dg.qResiduals, r.q);
  errs.t2 = relWorst(dg.hotellingT2, r.t2);
  check(`PCA full on SNV beer = NumPy SVD (${Object.entries(errs).map(([k, e]) => `${k} ${sci(e)}`).join(", ")})`, errs.loadings <= t.loadings && errs.variance <= t.variance && errs.ratio <= t.variance && errs.noise <= t.variance * 10 && errs.scores <= t.scores && errs.q <= t.q && errs.t2 <= t.q);
  const w = await pw.pca({ numComponents: r.components, whiten: true }).fit(scal);
  const ew = relWorst((await w.transform(stest)).scores, pxa(r.whitened));
  check(`whitened test scores = NumPy's (${sci(ew)} <= ${t.scores})`, ew <= t.scores);
  const e = await pw.pca({ numComponents: r.components, solver: "covariance_eigh" }).fit(scal);
  const ee = worst(e.loadings, pxa(r.eighLoadings));
  check(`covariance_eigh loadings = numpy.linalg.eigh's (${sci(ee)} <= ${t.eigh})`, ee <= t.eigh);
  const few = stest.take([0, 1, 2, 3, 4]);
  const C = await m.modelContributions(few);
  const ec = Math.max(worst(C.qAmplitude, r.qAmplitude), worst(C.t2Amplitude, r.t2Amplitude));
  check(`PCA modelContributions amplitudes = NumPy's (${sci(ec)} <= ${t.loadings})`, ec <= t.loadings);
  for (const x of [f, m, w, e]) x.dispose();
}
{
  const r = reference.missing;
  const t = r.tolerances;
  const X = Float64Array.from(scal.X);
  for (const [i, j] of r.gaps) X[i * scal.cols + j] = NaN;
  const gapped = new pw.Dataset({ ...scal, X });
  const started = performance.now();
  const em = await pw.pca({ numComponents: r.components, missingX: "em", tolerance: 1e-12, maxIterations: 20000 }).fit(gapped);
  const ms = performance.now() - started;
  const orderOk = em.missingEntries.every((e, k) => e.row === r.imputedOrder[k][0] && e.column === r.imputedOrder[k][1]);
  const ei = worst(em.imputedValues, r.imputed);
  check(`EM-PCA of ${r.gaps.length} gaps in SNV beer = NumPy's (${sci(ei)} <= ${t.imputed}; ${em.numIterations} iterations, NumPy ${r.iterationsNumPy}; ${ms.toFixed(0)} ms)`, orderOk && ei <= t.imputed);
  const m = await pw.pca({ numComponents: r.components, storeCovariance: true }).fit(scal);
  const Xt = Float64Array.from(stest.X);
  for (const [row, cols] of Object.entries(r.testGaps)) for (const j of cols) Xt[Number(row) * stest.cols + j] = NaN;
  const gt = new pw.Dataset({ ...stest, X: Xt });
  const scale = Math.max(...flat(r.tsr).map(Math.abs));
  const es = worst((await m.transform(gt, { missingX: "tsr" })).scores, pxa(r.tsr), scale);
  const ep = worst((await m.transform(gt, { missingX: "pmp" })).scores, pxa(r.pmp), scale);
  check(`TSR (${sci(es)}) and PMP (${sci(ep)}) scores of gapped test rows = the dense formulas (<= ${t.scores})`, es <= t.scores && ep <= t.scores);
  const few = new pw.Dataset({ ...stest.take(r.fewObserved.map((_, i) => i)), X: Float64Array.from({ length: r.fewObserved.length * stest.cols }, (_, k) => (r.fewObserved[Math.floor(k / stest.cols)].includes(k % stest.cols) ? stest.X[k] : NaN)) });
  const ft = await m.transform(few, { missingX: "tsr" });
  const ef = worst(ft.scores, pxa(r.fewTsr), scale);
  check(`TSR scores with 3, 2 and 1 observed variables for ${r.components} components = the regression on the observed variables (${sci(ef)} <= ${t.scores}), warned once`, ef <= t.scores && ft.warnings.length === 1);
  em.dispose();
  m.dispose();
}
const classify = (row) => (row.reference < 9 ? "low" : row.reference < 13 ? "medium" : "high");
const classed = pw.datasets.withClasses(beer, classify, { name: "extract class" });
{
  const r = reference.plsda;
  const t = r.tolerances;
  const model = await pw.pipeline(pw.snv(), pw.plsda({ components: r.components })).fit(classed.role("calibration"));
  const started = performance.now();
  // PATworks sorts the classes ("high", "low", "medium"); the reference names its class.
  const response = model.classes.indexOf(r.classes[r.response - 1]) + 1;
  const sd = await model.sampleDiagnostics(classed, { response });
  const ms = performance.now() - started;
  const order = [...sd.rows.filter((x) => x.training), ...sd.rows.filter((x) => !x.training)];
  const errs = Object.fromEntries(["t2", "q", "leverage", "reference", "predicted"].map((k) => [k, relWorst(order.map((x) => x[k]), r[k])]));
  check(`PLS-DA sampleDiagnostics on SNV beer = NumPy PLS2 (${Object.entries(errs).map(([k, e]) => `${k} ${sci(e)}`).join(", ")}; ${ms.toFixed(0)} ms)`, Object.values(errs).every((e) => e <= t.values));
  const el = Math.max(Math.abs(sd.limits.t2Calibration / r.t2CalibrationLimit - 1), Math.abs(sd.limits.t2Prediction / r.t2PredictionLimit - 1));
  const eq = Math.abs(sd.limits.q / r.qCritical - 1);
  check(`PLS-DA limits = SciPy's T² limits (${sci(el)} <= ${t.limits}) and Jackson-Mudholkar Q (${sci(eq)} <= ${t.q})`, el <= t.limits && eq <= t.q);
  check("PLS-DA predicted classes of the test rows = NumPy's nearest centroids", order.filter((x) => !x.training).every((x, i) => x.predictedClass === r.classes[r.testPredictedClass[i]]));
  model.dispose();
}
{
  const r = reference.kernel;
  const model = await pw.pipeline(pw.snv(), pw.kernelPls({ components: r.components, kernel: "rbf", kernelScale: r.kernelScale })).fit(cal);
  const sd = await model.sampleDiagnostics(beer);
  const order = [...sd.rows.filter((x) => x.training), ...sd.rows.filter((x) => !x.training)];
  const errs = Object.fromEntries([["predicted", "predicted"], ["leverage", "leverage"], ["studentized", "studentizedResidual"]].map(([k, c]) => [k, relWorst(order.map((x) => x[c]), r[k])]));
  check(`KernelPLS (rbf, width ${r.kernelScale}) sampleDiagnostics = Rosipal's kernel NIPALS in NumPy (${Object.entries(errs).map(([k, e]) => `${k} ${sci(e)}`).join(", ")})`, Object.values(errs).every((e) => e <= r.tolerances.values));
  model.dispose();
}
{
  const r = reference.simca;
  const model = await pw.pipeline(pw.snv(), pw.simca({ components: r.components })).fit(classed.role("calibration"));
  const C = await model.modelContributions(classed.role("test"), { class: r.class });
  const errs = [relWorst(C.qResiduals, r.q), relWorst(C.hotellingT2, r.t2), worst(C.qAmplitude.slice(0, 5), r.qAmplitude), worst(C.t2Amplitude.slice(0, 5), r.t2Amplitude)];
  check(`SIMCA class "${r.class}" contributions on SNV beer = NumPy's class PCA (${errs.map(sci).join(", ")} <= ${r.tolerances.values})`, errs.every((e) => e <= r.tolerances.values));
  model.dispose();
}
{
  const r = reference.metrics;
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
  const d = await fitted.predictionDiagnostics(test);
  const names = ["rmse", "mae", "bias", "sep", "syx", "r2", "slope", "intercept"];
  const e = Math.max(...names.map((k) => Math.abs(d.metrics[k] - r[k]) / Math.max(1, Math.abs(r[k]))));
  check(`predictionDiagnostics metrics = NumPy's (${sci(e)} <= ${r.tolerances.values}), residuals = y - prediction`, e <= r.tolerances.values && d.metrics.numSamples === 20 && d.residuals.every((v, i) => v === test.y[i] - d.predictions[i]));
  const s = await fitted.score(test, { sampleWeights: r.weights });
  check(`weighted R² score = NumPy's (${sci(Math.abs(s - r.weightedR2))})`, Math.abs(s - r.weightedR2) <= r.tolerances.values);
  check("unweighted score = the metrics' R²", (await fitted.score(test)) === d.metrics.r2 || Math.abs((await fitted.score(test)) - d.metrics.r2) <= 1e-15);
  fitted.dispose();
}

// ============================================================ 3. contract
console.log("\nThe API's contract");
{
  const bad = await outcome(() => pw.pls({ components: 2, algorithm: "nipals" }));
  check("pls({ algorithm: \"nipals\" }): INVALID_OPTION (InvalidAlgorithm)", bad.error?.code === "INVALID_OPTION" && bad.error.details?.id === "patworks:regression:InvalidAlgorithm", shown(bad.error));
  check("pls() records no algorithm by default (recipes unchanged); 1 and \"IKPLS1\" are the default", !("algorithm" in pw.pls({ components: 2 })) && !("algorithm" in pw.pls({ components: 2, algorithm: 1 })) && !("algorithm" in pw.pls({ components: 2, algorithm: "IKPLS1" })));
  const step = pw.pls({ components: 3, algorithm: "SIMPLS" });
  check("pls({ algorithm: \"SIMPLS\" }) records \"simpls\" and round-trips through pls()", step.algorithm === "simpls" && pw.pls(Object.fromEntries(Object.entries(step).filter(([k]) => k !== "op" && k !== "version"))).algorithm === "simpls");
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 5, algorithm: "simpls" }));
  check("describe() of a simpls pipeline keeps the algorithm", template.describe().at(-1).algorithm === "simpls");
  const a = await pw.crossValidate(template, cal, { folds: 5 });
  const b = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 5 })), cal, { folds: 5 });
  check("crossValidate refits algorithm 1 in the folds (documented): the same RMSECV as ikpls1", a.rmse === b.rmse && a.rmsecv.every((v, k) => v === b.rmsecv[k]));
  const fitted = await template.fit(cal);
  const dg = await fitted.diagnostics(test);
  const base = await pw.pipeline(pw.snv(), pw.pls({ components: 5 })).fit(cal);
  const bg = await base.diagnostics(test);
  check(`diagnostics() (T², Q) of a simpls model = ikpls1's (${sci(relWorst(dg.rows.map((r) => r.t2), bg.rows.map((r) => r.t2)))})`, relWorst(dg.rows.map((r) => r.t2), bg.rows.map((r) => r.t2)) <= 1e-9 && relWorst(dg.rows.map((r) => r.q), bg.rows.map((r) => r.q)) <= 1e-9);
  const tr = await base.transform(test);
  check("transform() of a pls() pipeline: rows x components scores", tr.scores.length === 100 && tr.columns === 5);
  fitted.dispose();
  base.dispose();
  const mlr = await pw.pipeline(pw.selectFeatures({ features: [11, 201, 401, 601] }), pw.mlr()).fit(cal);
  const md = await mlr.predictionDiagnostics(test);
  check("predictionDiagnostics() of mlr() (PATworks MLR.diagnostics): predictions, residuals, metrics", md.predictions.length === 20 && Number.isFinite(md.metrics.r2) && md.squaredResiduals.every((v, i) => v === md.residuals[i] ** 2));
  const ms = await mlr.score(test);
  check("score() of mlr() = metrics.r2 of its predictions", Math.abs(ms - md.metrics.r2) <= 1e-12, `${ms} ${md.metrics.r2}`);
  const t = await outcome(() => mlr.transform(test));
  check("transform() of mlr(): UNSUPPORTED_MODEL", t.error?.code === "UNSUPPORTED_MODEL", shown(t.error));
  const sw = await outcome(() => mlr.score(test, { sampleWeights: [1, -1] }));
  check("score() of mlr() with bad sample weights: INVALID_OPTION (metrics:InvalidWeights, as metrics.r2)", sw.error?.code === "INVALID_OPTION" && sw.error.details?.id === "patworks:metrics:InvalidWeights", shown(sw.error));
  const plsScore = await pw.pipeline(pw.pls({ components: 2 })).fit(cal);
  // No samples, no metrics (regressionInputs.m): said so, not that the values are not finite.
  const none = test.take([]);
  const bare = [];
  for (const [what, run] of [["predictionDiagnostics()", () => plsScore.predictionDiagnostics(none)], ["predictionDiagnostics()", () => mlr.predictionDiagnostics(none)], ["score()", () => mlr.score(none)]]) {
    const said = await run().catch((error) => `${error.code}: ${error.message} ${error.details?.id}`);
    if (said !== `EMPTY: ${what} compares predictions with reference values, and these data have no samples. patworks:metrics:InvalidResponses`) bare.push(said);
  }
  check("a dataset without samples is refused by predictionDiagnostics() and score() of mlr(), and score() of pls() is NaN", !bare.length && Number.isNaN(await plsScore.score(none)), bare.join("; "));
  const pw2 = await outcome(() => plsScore.score(test, { sampleWeights: new Array(20).fill(-1) }));
  check("score() of pls() with bad sample weights: INVALID_OPTION (regression:InvalidSampleWeight, as PLS.score)", pw2.error?.code === "INVALID_OPTION" && pw2.error.details?.id === "patworks:regression:InvalidSampleWeight", shown(pw2.error));
  const single = await plsScore.score(test.take([0]));
  check("score() of pls() on one row: NaN (PLS.score's undefined R²)", Number.isNaN(single), String(single));
  plsScore.dispose();
  mlr.dispose();
  const pcr = await pw.pipeline(pw.snv(), pw.pcr({ components: 4 })).fit(cal);
  const pl = await pcr.latentVariables();
  let recon = 0;
  for (let j = 0; j < pcr.coef.length; j++) {
    let b = 0;
    for (let a = 0; a < 4; a++) b += pl.xLoadings[j * 4 + a] * pl.scoreCoefficients[a];
    recon = Math.max(recon, Math.abs(b - pcr.coef[j]));
  }
  check(`pcr(): Coef = XLoadings ScoreCoefficients (${sci(recon / maxAbs(pcr.coef))} rel.)`, pl.scoreCoefficients.length === 4 && recon <= 1e-12 * maxAbs(pcr.coef));
  const ptr = await pcr.transform(cal);
  check("pcr(): transform() of the calibration rows = its XScores", worst(ptr.scores, pl.xScores, maxAbs(pl.xScores)) <= 1e-12);
  pcr.dispose();
  for (const [options, id] of [
    [{ numComponents: 1.5 }, "patworks:decomposition:InvalidComponentCount"],
    [{ numComponents: 0 }, "patworks:decomposition:InvalidComponentCount"],
    [{ solver: "randomized" }, "MATLAB:validators:mustBeMember"],
    [{ missingX: "tsr" }, "MATLAB:validators:mustBeMember"],
    [{ whiten: 1 }, "MATLAB:validators:mustBeA"],
  ]) {
    const r = await outcome(() => pw.pca(options));
    check(`pca(${JSON.stringify(options)}): INVALID_OPTION (${id})`, r.error?.code === "INVALID_OPTION" && r.error.details?.id === id, shown(r.error));
  }
  const typo = await outcome(() => pw.pca({ numComponent: 2 }));
  check("pca() with a misspelt option: INVALID_OPTION", typo.error?.code === "INVALID_OPTION", shown(typo.error));
  const capital = pw.pca({ NumComponents: 2, Whiten: true });
  check("pca() takes MATLAB's capitalisation; describe() fills every default", capital.describe().numComponents === 2 && capital.describe().whiten === true && capital.describe().solver === "full" && capital.describe().tolerance === 1e-8);
  const many = await outcome(() => pw.pca({ numComponents: 41 }).fit(cal));
  check("pca() with more components than rows: COMPONENTS_UNAVAILABLE", many.error?.code === "COMPONENTS_UNAVAILABLE", shown(many.error));
  const m = await pw.pca({ numComponents: 2 }).fit(cal);
  const axis = await outcome(() => m.transform(dataset("other", [[1, 2, 3]])));
  check("transform() on another axis: AXIS_MISMATCH", axis.error?.code === "AXIS_MISMATCH", shown(axis.error));
  m.dispose();
  const gone = await outcome(() => m.transform(cal));
  check("a disposed PCA: STALE_HANDLE", gone.error?.code === "STALE_HANDLE", shown(gone.error));
}
// Timing at glucose size (786 spectra x 2729 variables, the handoff's glucose study;
// a synthetic block of that shape here, so the check needs no local data).
{
  const rows = 786;
  const cols = 2729;
  const X = Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => Math.sin(0.01 * i * (1 + (j % 7))) + Math.cos(0.003 * j * (1 + (i % 5))) + 1e-3 * Math.sin(i * 7.1 + j * 3.3)));
  const big = dataset("big", X, { y: X.map((row) => row[100] + row[2000]) });
  for (const solver of ["auto", "full"]) {
    const started = performance.now();
    const m = await pw.pca({ numComponents: 12, solver }).fit(big);
    console.log(`    time PCA ${solver}, 12 components of ${rows} x ${cols}: ${(performance.now() - started).toFixed(0)} ms`);
    m.dispose();
  }
  {
    // MissingX="em" does one exact PCA of the whole block per iteration, as
    // PCA.m does; time three iterations so the per-iteration cost (and the
    // worst case of MaxIterations=500 of them) is on record.
    const gappy = X.map((row) => row.slice());
    for (let k = 0; k < 30; k += 1) gappy[(k * 97) % rows][(k * 211 + 13) % cols] = NaN;
    const holes = dataset("gappy", gappy);
    const iterations = 3;
    const started = performance.now();
    const m = await pw.pca({ numComponents: 12, missingX: "em", maxIterations: iterations }).fit(holes);
    const ms = performance.now() - started;
    console.log(`    time PCA missingX "em", 12 components of ${rows} x ${cols} with 30 gaps: ${(ms / iterations).toFixed(0)} ms per iteration (${iterations} iterations, ${ms.toFixed(0)} ms; MaxIterations=500 would be about ${((500 * ms) / iterations / 60000).toFixed(0)} min)`);
    m.dispose();
  }
  for (const algorithm of ["ikpls1", "simpls", "dspls", "ikpls2"]) {
    const started = performance.now();
    const m = await pw.pipeline(pw.pls({ components: 12, algorithm })).fit(big);
    console.log(`    time PLS ${algorithm}, 12 components of ${rows} x ${cols}: ${(performance.now() - started).toFixed(0)} ms`);
    m.dispose();
  }
}

console.log(failures ? `\n${failures} of ${count} model check(s) FAILED` : `\nAll ${count} model checks passed.`);
process.exit(failures ? 1 : 0);
