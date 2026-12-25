#!/usr/bin/env node
// The smoothers group through the public API (web/patworks.js) on the built
// WebAssembly modules: SplineBaseline, IModPolyBaseline, SNIPBaseline,
// TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother,
// ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC, OPLEC and
// SpectralBandFeatures.
//
// 1. every PATworks case of crates/patworks-core/tests/fixtures/smoothers_patworks.json
//    (tools/extract_smoothers_fixtures.py): the SplineBaseline and
//    ModifiedSincFilter cases of upstream_reference.json (ReferenceTest.m's
//    AbsTol per case, RelTol 1e-8) and the hand cases of the MATLAB tests,
//    with their own tolerances and error ids;
// 2. the independent NumPy/SciPy reference smoothers_reference.json
//    (tools/make_smoothers_reference.py), with tolerances set from the data
//    scale (see that script), and three venetian 5-fold PLS pipelines on beer
//    whose RMSECV must match to 1e-8 relative (EISC refitted on every
//    training fold with that fold's reference values);
// 3. PATworks' inequalities that need fresh noise (wavelet and LOWESS noise
//    and spike handling, GCV lambda ordering) on the reference's own noise,
//    and the API's contract: row independence, fit + transform equals the
//    fold refits, describe() round trips, recipes, disposal, refusals;
// 4. timings on beer and, when local-data/ holds it, at glucose size.
//
//   node tools/check_smoothers.mjs
//
// Exits non-zero on any failure.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const patworks = JSON.parse(readFileSync(fixtures + "smoothers_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(fixtures + "smoothers_reference.json", "utf8"));
const beerJSON = JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"));
const beer = pw.datasets.fromJSON(beerJSON);

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v);
const flat = (value) => (Array.isArray(value) ? value.flat(Infinity).map(num) : [num(value)]);
const shape = (m) => [m.length, Array.isArray(m[0]) ? m[0].length : 1];
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
const hasId = (error, id) => error?.details?.id === id || error?.message?.includes(`(${id})`);

/** A dataset of a matrix: rows "<prefix>1".., the index axis 0..p-1 unless `axis`, responses `y` or NaN. */
const datasetOf = (matrix, prefix, axis, y) => {
  const [rows, cols] = shape(matrix);
  return new pw.Dataset({
    name: prefix,
    axis: Float64Array.from(axis ?? Array.from({ length: cols }, (_, j) => j)),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(flat(matrix)),
    y: y ? Float64Array.from(y) : new Float64Array(rows).fill(NaN),
    ids: Array.from({ length: rows }, (_, i) => `${prefix}${i + 1}`),
    roles: Array(rows).fill("calibration"),
    sourceRows: Array.from({ length: rows }, (_, i) => i),
  });
};
/** A fixture matrix: nested rows, "fit" (the fit rows) or { beer, rows }. */
const resolve = (value, fit) => {
  if (value === "fit") return fit;
  if (value && value.beer) return value.rows.map((i) => beerJSON[value.beer].X[i]);
  return value;
};
const FACTORY = {
  SplineBaseline: pw.splineBaseline,
  IModPolyBaseline: pw.imodpolyBaseline,
  SNIPBaseline: pw.snipBaseline,
  TopHatBaseline: pw.topHatBaseline,
  GaussianSmoother: pw.gaussianSmoother,
  LOWESSSmoother: pw.lowessSmoother,
  PSplineSmoother: pw.psplineSmoother,
  ModifiedSincFilter: pw.modifiedSincFilter,
  WaveletDenoiser: pw.waveletDenoiser,
  SIMCADerivative: pw.simcaDerivative,
  EISC: pw.eisc,
  OPLEC: pw.oplec,
  SpectralBandFeatures: pw.spectralBandFeatures,
};
/** The named helper with the fixture's (PATworks-capitalised) options. */
const stepOf = ({ step, ...options }) => FACTORY[step](options);

/** Compare one applied item; returns the largest |difference| (Infinity on failure). */
function compare(actualRows, item) {
  const expected = item.expected.map((row) => row.map(num));
  const cols = actualRows[0].length;
  const pick = (row) => {
    if (item.columns) return Array.from(row).slice(item.columns[0], item.columns[1]);
    if (item.indices) return item.indices.map((j) => row[j]);
    return Array.from(row);
  };
  const a = actualRows.flatMap(pick);
  const e = expected[0].length === cols ? expected.flatMap(pick) : expected.flat();
  if (a.length !== e.length) return Infinity;
  const relation = item.relation ?? "equal";
  if (relation === "atMost") return a.every((u, k) => u <= e[k]) ? 0 : Infinity;
  if (relation === "above") return a.every((u, k) => u > e[k]) ? 0 : Infinity;
  if (relation === "proportional") {
    const ratios = a.map((u, k) => u / e[k]);
    const mean = ratios.reduce((t, r) => t + r, 0) / ratios.length;
    return ratios.every((r) => Math.abs(r - mean) <= item.relTol * Math.abs(mean)) ? 0 : Infinity;
  }
  // The largest |difference| as a fraction of what the tolerances allow there.
  let worst = 0;
  for (let k = 0; k < e.length; k++) {
    if (Number.isNaN(e[k])) {
      if (!Number.isNaN(a[k])) return Infinity;
      continue;
    }
    const d = Math.abs(a[k] - e[k]);
    const allowed = Math.max(item.absTol, item.relTol * Math.abs(e[k]));
    if (!(d <= allowed)) return Infinity;
    worst = Math.max(worst, allowed > 0 ? d / allowed : 0);
  }
  return worst;
}

const rowsOf = (dataset) => Array.from({ length: dataset.rows }, (_, i) => dataset.X.subarray(i * dataset.cols, (i + 1) * dataset.cols));
const detailRows = (value) => (value instanceof Float64Array ? Array.from(value, (v) => [v]) : value.map((r) => (r instanceof Float64Array ? r : Array.from(r, (b) => (b === true ? 1 : b === false ? 0 : b)))));

async function runCases(cases, label) {
  const worst = {};
  for (const c of cases) {
    const fitX = resolve(c.fit.X);
    const fitData = datasetOf(fitX, "F", c.fit.axis, c.fit.y);
    const run = await outcome(() => pw.fitStep(stepOf(c.step), fitData));
    if (c.errorAt === "step" || c.errorAt === "fit") {
      check(`${c.name}: ${c.error}`, hasId(run.error, c.error), run.error ? `${run.error.code}: ${run.error.message}` : "no error");
      continue;
    }
    if (run.error) {
      check(c.name, false, `${run.error.code}: ${run.error.message}`);
      continue;
    }
    const fitted = run.value;
    let ok = true;
    let detail = "";
    let caseWorst = 0;
    if (c.errorAt === "transform") {
      const bad = await outcome(() => fitted.transform(datasetOf(c.errorX, "E", c.fit.axis)));
      ok &&= hasId(bad.error, c.error);
      if (!hasId(bad.error, c.error)) detail += ` transform did not raise ${c.error};`;
    }
    for (const [key, value] of Object.entries(c.properties ?? {})) {
      const actual = fitted.properties[key];
      const want = Array.isArray(value) ? value : [value];
      const got = Array.isArray(actual) ? actual : [actual];
      const tol = c.propertiesRelTol ?? 0;
      const same = got.length === want.length && got.every((v, k) => (typeof v === "string" ? v === want[k] : Math.abs(v - want[k]) <= tol * Math.abs(want[k])));
      ok &&= same;
      if (!same) detail += ` ${key} ${JSON.stringify(actual)?.slice(0, 80)};`;
    }
    if (c.kernel) {
      const k = fitted.properties.Kernel;
      const symmetric = k.every((v, j) => Math.abs(v - k[k.length - 1 - j]) <= c.kernel.symmetricAbsTol);
      const sum = Math.abs(k.reduce((t, v) => t + v, 0) - 1) <= c.kernel.sumAbsTol;
      ok &&= k.length === c.kernel.length && symmetric && sum;
    }
    if (c.kernelVersus) {
      const other = await pw.fitStep(stepOf(c.kernelVersus.step), fitData);
      const a = fitted.properties.Kernel;
      const b = other.properties.Kernel;
      other.dispose();
      const norm = Math.sqrt(a.reduce((t, v, j) => t + (v - b[j]) ** 2, 0));
      const max = Math.max(...a.map((v, j) => Math.abs(v - b[j])));
      if (c.kernelVersus.minDifference !== undefined) ok &&= norm > c.kernelVersus.minDifference;
      if (c.kernelVersus.maxDifference !== undefined) ok &&= max <= c.kernelVersus.maxDifference;
    }
    if (c.sameAs) {
      const other = await pw.fitStep(stepOf(c.sameAs), datasetOf(fitX, "F"));
      const a = await fitted.transform(fitData);
      const b = await other.transform(datasetOf(fitX, "F"));
      other.dispose();
      const same = a.X.every((v, k) => v === b.X[k]);
      ok &&= same;
      if (!same) detail += " differs from the step in points;";
    }
    for (const item of c.apply) {
      const data = datasetOf(resolve(item.X, fitX), "A", item.axis ?? c.fit.axis);
      let actual;
      if (item.what === "transform") actual = rowsOf(await fitted.transform(data));
      else {
        const details = await fitted.details(data);
        const key = item.what === "baseline" ? "baseline" : item.what.replace(/^details\./, "").replace(/^./, (ch) => ch.toLowerCase());
        actual = detailRows(details[key]);
      }
      const d = compare(actual, item);
      if (d === Infinity) {
        ok = false;
        detail += ` ${item.what} beyond AbsTol ${item.absTol} / RelTol ${item.relTol} (${item.relation ?? "equal"});`;
      } else caseWorst = Math.max(caseWorst, d);
    }
    if (c.pipelinePLS) {
      const pipe = await pw.pipeline(stepOf(c.step), pw.pls({ components: c.pipelinePLS.components })).fit(fitData);
      const predicted = await pipe.predict(fitData);
      const good = predicted.values.every((v, i) => Math.abs(v - c.pipelinePLS.expected[i]) <= c.pipelinePLS.absTol);
      ok &&= good;
      if (!good) detail += " OPLEC + PLS predictions;";
      pipe.dispose();
    }
    if (c.noiseReduction) {
      const clean = c.noiseReduction.clean;
      const out = rowsOf(await fitted.transform(fitData));
      const rms = (row) => Math.sqrt(row.reduce((t, v, j) => t + (v - clean[j]) ** 2, 0) / clean.length);
      const reduced = c.noiseReduction.rows.every((i) => rms(out[i]) < c.noiseReduction.atMost * rms(fitX[i]));
      ok &&= reduced;
      if (!reduced) detail += " noise not reduced below 0.8 of the input's;";
    }
    const name = c.step.step;
    worst[name] = Math.max(worst[name] ?? 0, caseWorst);
    check(c.name, ok, detail);
    fitted.dispose();
  }
  console.log(`\n  ${label}: largest |difference| / allowed per step: ${Object.entries(worst).map(([k, v]) => `${k} ${v.toExponential(1)}`).join(", ")}\n`);
}

// ------------------------------------------------------------ 1. PATworks
console.log(`PATworks ${patworks.patworksCommit.slice(0, 7)}: ${patworks.cases.length} cases (${patworks.cases.filter((c) => c.source.case).length} from upstream_reference.json); ${patworks.skipped.length} not transcribed\n`);
await runCases(patworks.cases, "PATworks");

// ------------------------------------------------------------ 2. independent reference
console.log(`Independent reference (NumPy ${reference.numpy}, SciPy ${reference.scipy}): ${reference.cases.length} cases, ${reference.pipelines.length} pipelines\n`);
await runCases(reference.cases, "NumPy/SciPy");
const cal = beer.role("calibration");
const testSet = beer.role("test");
for (const p of reference.pipelines) {
  const template = pw.pipeline(...p.steps.map(stepOf), pw.pls({ components: p.components }));
  const t0 = performance.now();
  const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: p.folds });
  const ms = performance.now() - t0;
  const good = Array.from(cv.rmsecv).every((v, a) => Math.abs(v - p.rmsecv[a]) <= p.relTol * p.rmsecv[a]);
  check(`${p.name}: RMSECV 1..${p.components} LVs within ${p.relTol} relative (${ms.toFixed(0)} ms)`, good, `${Array.from(cv.rmsecv)} vs ${p.rmsecv}`);
}

// ------------------------------------------------------------ 3. claims on fresh noise, API contract
console.log("\nPATworks' inequalities on fresh noise; the API's contract\n");
{
  // SmoothingExtensionsTest psplineGcvAndUnevenAxis: the noisier row gets the larger lambda, and the smooth is closer to the truth.
  const p = 250;
  let s = 8;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648), s / 2147483648);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const x = Array.from({ length: p }, () => rnd()).sort((a, b) => a - b);
  const clean = x.map((t) => Math.sin(2 * Math.PI * t));
  const X = [clean.map((v) => v + 0.01 * gauss()), clean.map((v) => v + 0.1 * gauss())];
  const data = datasetOf(X, "G", x);
  const fitted = await pw.fitStep(pw.psplineSmoother({ numKnots: 40, lambda: "gcv" }), data);
  const { lambdas } = await fitted.details(data);
  check(`P-spline GCV: the noisier spectrum gets the larger lambda (${lambdas[0]} < ${lambdas[1]})`, lambdas[1] > lambdas[0]);
  const out = rowsOf(await fitted.transform(data));
  const rms = (row) => Math.sqrt(row.reduce((t, v, j) => t + (v - clean[j]) ** 2, 0) / p);
  check("P-spline GCV: the smooth of the noisy row is closer to the truth", rms(out[1]) < rms(X[1]));
  check("P-spline on an uneven axis: FittedAxis is the data's axis", fitted.properties.FittedAxis.every((v, j) => v === x[j]));
  check("P-spline per-spectrum lambda: FittedLambda is NaN (null in JSON)", fitted.properties.FittedLambda === null);
  fitted.dispose();

  // lowessReproducesLinesAndResistsSpikes: a spike pulls the plain smooth, not the robust one.
  const xs = Array.from({ length: 120 }, () => rnd() * 10).sort((a, b) => a - b);
  const straight = xs.map((t) => 3 - 0.4 * t);
  const spiky = straight.map((v) => v + 0.01 * gauss());
  spiky[59] += 5;
  const d = datasetOf([spiky], "L", xs);
  const plain = rowsOf(await (await pw.fitStep(pw.lowessSmoother({ span: 0.1 }), d)).transform(d))[0];
  const robust = rowsOf(await (await pw.fitStep(pw.lowessSmoother({ span: 0.1, robustIterations: 3 }), d)).transform(d))[0];
  check(`LOWESS: the spike pulls the plain smooth (${Math.abs(plain[59] - straight[59]).toFixed(3)} > 0.1)`, Math.abs(plain[59] - straight[59]) > 0.1);
  check(`LOWESS: three robustness iterations resist it (${Math.abs(robust[59] - straight[59]).toFixed(4)} < 0.05)`, Math.abs(robust[59] - straight[59]) < 0.05);
}
{
  // Row independence of every row-wise step, and transform(fit rows) equals the fit's view.
  const rows = cal.select(cal.ids.slice(0, 6));
  const swapped = cal.select([cal.ids[4], cal.ids[1]]);
  for (const [label, make] of [
    ["SplineBaseline", () => pw.splineBaseline({ indices: [0, 300, 925] })],
    ["IModPolyBaseline", () => pw.imodpolyBaseline({ order: 3 })],
    ["SNIPBaseline", () => pw.snipBaseline()],
    ["TopHatBaseline", () => pw.topHatBaseline({ smoothBaseline: true })],
    ["GaussianSmoother", () => pw.gaussianSmoother()],
    ["LOWESSSmoother", () => pw.lowessSmoother({ robustIterations: 2 })],
    ["PSplineSmoother", () => pw.psplineSmoother({ lambda: "cv", numKnots: 60 })],
    ["ModifiedSincFilter", () => pw.modifiedSincFilter()],
    ["WaveletDenoiser", () => pw.waveletDenoiser()],
    ["SIMCADerivative", () => pw.simcaDerivative()],
    ["BackgroundFit", () => pw.backgroundFit({ background: cal.select([cal.ids[9]]) })],
    ["BackgroundFit whittaker", () => pw.backgroundFit({ background: cal.select([cal.ids[9]]), baseline: "whittaker" })],
    ["BEADS", () => pw.beads()],
    ["BEADS pcg", () => pw.beads({ solver: "pcg", maxIterations: 5 })],
    ["VSN", () => pw.vsn()],
  ]) {
    const fitted = await pw.fitStep(make(), rows);
    const all = await fitted.transform(rows);
    const two = await fitted.transform(swapped);
    const cols = all.cols;
    const same = [4, 1].every((r, i) => Math.max(...Array.from({ length: cols }, (_, j) => Math.abs(two.X[i * cols + j] - all.X[r * cols + j]))) <= 1e-10 * Math.max(1, Math.abs(all.X[r * cols])));
    check(`${label}: each row is transformed on its own (rows 5, 2 alone = in the batch)`, same);
    fitted.dispose();
  }
}
{
  // NativeCatalogPreprocessingTest derivativeFitsAsFinitePipelineStep and the cropped axis.
  const X = Array.from({ length: 10 }, (_, i) => Array.from({ length: 12 }, (_, j) => (j + 1) ** 2 + (i + 1)));
  const d = datasetOf(X, "S", Array.from({ length: 12 }, (_, j) => 100 + j), Array.from({ length: 10 }, (_, i) => i + 1));
  const fitted = await pw.pipeline(pw.simcaDerivative({ window: 5 }), pw.mlr()).fit(d);
  const predicted = await fitted.predict(d);
  check("SIMCADerivative + MLR: finite predictions (derivativeFitsAsFinitePipelineStep)", predicted.values.every(Number.isFinite));
  check("SIMCADerivative crop: the model's axis is 102..109 (croppedDerivativePropagatesAxesAndFeatureLabels)", Array.from(fitted.outputAxis).join() === "102,103,104,105,106,107,108,109");
  fitted.dispose();
}
{
  // BackgroundRemovalTest eiscLearnsConstituentFromResponses on beer.
  const fitted = await pw.fitStep(pw.eisc({ order: 1 }), cal);
  check("EISC on beer: one constituent spectrum of 926 values", fitted.properties.FittedConstituents.length === 1 && fitted.properties.FittedConstituents[0].length === 926);
  const out = await fitted.transform(testSet);
  check("EISC on beer: the corrected test spectra are finite", out.X.every(Number.isFinite));
  const noY = new pw.Dataset({ ...cal, y: new Float64Array(cal.rows).fill(NaN) });
  const missing = await outcome(() => pw.fitStep(pw.eisc({ order: 1 }), noY));
  check("EISC without reference values: MISSING_RESPONSE (patworks:preprocessing:MissingResponse)", missing.error?.code === "MISSING_RESPONSE" && hasId(missing.error, "patworks:preprocessing:MissingResponse"));
  const { multiplicative, polynomial, constituent } = await fitted.details(testSet);
  check("EISC details: b, polynomial (2 terms) and constituent (1) per row", multiplicative.length === 20 && polynomial[0].length === 2 && constituent[0].length === 1);
  fitted.dispose();
}
{
  // Leak-free folds: crossValidate refits EISC per fold; a fold's predictions equal a fit on its training rows.
  const template = pw.pipeline(pw.eisc({ order: 1 }), pw.pls({ components: 3 }));
  const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
  const held = cal.ids.filter((_, i) => i % 5 === 2);
  const train = cal.select(cal.ids.filter((_, i) => i % 5 !== 2));
  const fold = await template.fit(train);
  const predicted = await fold.predict(cal.select(held));
  const out = held.map((id) => cv.predictions.values[cal.ids.indexOf(id)]);
  check("crossValidate refits EISC per training fold (fold 3 = fit on its training rows, to 1e-10)", out.every((v, i) => Math.abs(v - predicted.values[i]) <= 1e-10));
  fold.dispose();
}
{
  // describe() and recipes; refusals; disposal.
  const template = pw.pipeline(pw.snipBaseline({ MaxHalfWidth: 40 }), pw.waveletDenoiser({ wavelet: "DB4" }), pw.pls({ components: 4 }));
  const described = template.describe();
  check("describe() resolves every option (SNIP Decreasing false, wavelet db4, PositionUnits auto)", described[0].Decreasing === false && described[1].Wavelet === "db4" && described[0].PositionUnits === "auto");
  const again = pw.pipeline(...described.slice(0, -1).map((s) => pw.step(s.op, Object.fromEntries(Object.entries(s).filter(([k]) => !["op", "version"].includes(k))))), pw.pls({ components: 4 }));
  const [a, b] = [await template.fit(cal), await again.fit(cal)];
  const [pa, pb] = [await a.predict(testSet), await b.predict(testSet)];
  check("a described pipeline refits to the same predictions bit for bit", pa.values.every((v, i) => v === pb.values[i]));
  a.dispose();
  b.dispose();
  const bandStep = () => pw.spectralBandFeatures({ bands: [[1150, 1250], [1650, 1750]], measures: ["area", "height"] });
  const bands = await pw.pipeline(bandStep(), pw.mlr()).fit(cal);
  const alone = await pw.fitStep(bandStep(), cal);
  const onBands = await pw.pipeline(pw.mlr()).fit(await alone.transform(cal));
  const [together, byHand] = [(await bands.predict(testSet)).values, (await onBands.predict(await alone.transform(testSet))).values];
  check("SpectralBandFeatures as a pipeline step: the predictions of MLR on pw.fitStep's features, bit for bit", together.length === 20 && together.every((v, i) => v === byHand[i]));
  check("... and the model's features are named as fitStep names them", bands.features.map((f) => f.name).join() === alone.featureNames.join() && bands.keptColumns === null);
  for (const f of [bands, alone, onBands]) f.dispose();
  const pre = await outcome(() => pw.preprocess(cal, [pw.snipBaseline()]));
  check("preprocess() refuses the extras steps with INVALID_OPTION", pre.error?.code === "INVALID_OPTION");
  const typo = await outcome(() => pw.snipBaseline({ maxHalfwidht: 3 }));
  check("a misspelt option is an error", typo.error?.code === "INVALID_OPTION");
  const bad = await outcome(() => pw.fitStep(pw.modifiedSincFilter({ n: 5 }), cal));
  check("ModifiedSincFilter N=5: INVALID_OPTION with patworks:preprocessing:InvalidSincOrder", bad.error?.code === "INVALID_OPTION" && hasId(bad.error, "patworks:preprocessing:InvalidSincOrder"));
  const positions = await pw.fitStep(pw.spectralBandFeatures({ bands: [[1150, 1250], [1650, 1750]], measures: ["area", "position"] }), cal);
  const extracted = await positions.details(testSet);
  check(
    `band features: names ${positions.featureNames.join(", ")}, units ${JSON.stringify(positions.featureUnits)}; extract marks undefined peaks (${extracted.peakDefined.flat().filter((v) => !v).length} of 40)`,
    positions.featureNames[1] === "Band1_position" && positions.featureUnits[1] === "nm" && extracted.features.length === 20,
  );
  const strict = await outcome(() => positions.transform(testSet));
  check("band features: transform refuses an undefined peak position (patworks:preprocessing:BandPeak)", extracted.peakDefined.flat().every(Boolean) || hasId(strict.error, "patworks:preprocessing:BandPeak"));
  positions.dispose();
  const fitted = await pw.fitStep(pw.spectralBandFeatures({ bands: [[1150, 1250], [1650, 1750]], measures: ["area", "height"] }), cal);
  const features = await fitted.transform(testSet);
  check(`band features: a dataset of ${features.cols} features`, features.cols === 4 && features.rows === 20);
  const mlr = await pw.pipeline(pw.mlr()).fit(await fitted.transform(cal));
  check("band features feed a model (MLR on areas and heights)", (await mlr.predict(features)).values.every(Number.isFinite));
  mlr.dispose();
  fitted.dispose();
  const stale = await outcome(() => fitted.transform(testSet));
  check("a disposed fitted step is STALE_HANDLE", stale.error?.code === "STALE_HANDLE");
  // Raw beer has offsets, which the path-length model has no term for: some
  // factors come out non-positive, PATworks warns and returns those rows as NaN.
  const oplecFit = await pw.fitStep(pw.oplec({ numComponents: 3 }), cal);
  const corrected = await oplecFit.transform(testSet);
  const nanRows = Array.from({ length: corrected.rows }, (_, i) => Number.isNaN(corrected.X[i * corrected.cols])).filter(Boolean).length;
  check(
    `OPLEC on raw beer: ${nanRows} non-positive path lengths come back as NaN rows with PATworks' warning`,
    (nanRows === 0 && oplecFit.warnings.length === 0) || oplecFit.warnings.some((w) => w.includes("patworks:preprocessing:NonPositivePathLength")),
    JSON.stringify(oplecFit.warnings),
  );
  // Review round 1: the fit's warnings stay after a transform (fit's first, then the transform's).
  const fitWarnings = JSON.parse(JSON.stringify((await pw.fitStep(pw.oplec({ numComponents: 3 }), cal)).warnings));
  check(
    `OPLEC: fitted.warnings keeps the fit's ${fitWarnings.length} warning(s) after a transform, then the transform's`,
    fitWarnings.length > 0 && fitWarnings.every((w, k) => oplecFit.warnings[k] === w) && oplecFit.warnings.length > fitWarnings.length,
    JSON.stringify(oplecFit.warnings),
  );
  oplecFit.dispose();
  // In a pipeline the NaN rows stop the fit; the error says why (PATworks' warning text).
  const chain = await outcome(() => pw.pipeline(pw.oplec(), pw.pls({ components: 2 })).fit(cal));
  check(
    "OPLEC + PLS on raw beer: NON_FINITE_OUTPUT naming a calibration row and the non-positive path lengths",
    chain.error?.code === "NON_FINITE_OUTPUT" && /OPLEC gave NaN/.test(chain.error.message) && /row \w+/.test(chain.error.message) && chain.error.message.includes("patworks:preprocessing:NonPositivePathLength"),
    chain.error?.message,
  );
  const chainCv = await outcome(() => pw.crossValidate(pw.pipeline(pw.oplec(), pw.pls({ components: 2 })), cal, { method: "venetian", folds: 5 }));
  check(
    "OPLEC + PLS crossValidate on raw beer: the fold error names the non-positive path lengths",
    !!chainCv.error && chainCv.error.message.includes("patworks:preprocessing:NonPositivePathLength"),
    `${chainCv.error?.code}: ${chainCv.error?.message}`,
  );
}
{
  // New rows that a step cannot correct: named by id, as a query row in a bootstrap.
  const [n, p] = [14, 8];
  const y = Float64Array.from({ length: n }, (_, i) => 1 + 0.4 * Math.sin(i * 1.7));
  const spectra = (prefix, rows, change) => {
    const X = Float64Array.from({ length: rows * p }, (_, k) => {
      const [i, j] = [Math.floor(k / p), k % p];
      return (1 + 0.2 * Math.cos(i * 0.8)) * (y[i] * (1 + Math.sin(j * 0.9)) + 2 - 0.2 * j) + 0.02 * Math.sin(i * 7 + j * 3);
    });
    if (change) for (let k = change.row * p; k < (change.row + 1) * p; k++) X[k] = change.of(X[k]);
    return new pw.Dataset({ X, y: y.slice(0, rows), axis: Float64Array.from({ length: p }, (_, j) => j), ids: Array.from({ length: rows }, (_, i) => prefix + i), roles: Array(rows).fill("calibration"), sourceRows: Array.from({ length: rows }, (_, i) => i) });
  };
  const paths = spectra("cal-", n);
  const flipped = spectra("new-", 5, { row: 3, of: (v) => -v });
  const level = spectra("new-", 5, { row: 1, of: () => 2 });
  const template = pw.pipeline(pw.oplec({ numComponents: 2 }), pw.pls({ components: 1 }));
  const named = (r, code, id, text) => r.error?.code === code && r.error.details?.ids?.join() === id && text.test(r.error.message) && !/undefined:|undefined\.|0-based|counted from 0/.test(r.error.message);
  const shown = (r) => `${r.error?.code}: ${r.error?.message} ${JSON.stringify(r.error?.details)}`;
  const pathModel = await template.fit(paths);
  const predicted = await outcome(() => pathModel.predict(flipped));
  check("OPLEC + PLS predict: NON_FINITE_OUTPUT names the new row it cannot correct", named(predicted, "NON_FINITE_OUTPUT", "new-3", /\brow new-3\b/), shown(predicted));
  pathModel.dispose();
  const draws = { numBootstraps: 50, method: "percentile" };
  const lost = await outcome(() => pw.bootstrapPLS(template, paths, { ...draws, queryX: flipped }));
  check("bootstrapPLS, OPLEC: the error names the row of queryX, not a calibration row", named(lost, "NON_FINITE_OUTPUT", "new-3", /query row new-3\b/), shown(lost));
  for (const [name, step] of [["SNV", pw.snv()], ["MSC", pw.msc()]]) {
    const flat = await outcome(() => pw.bootstrapPLS(pw.pipeline(step, pw.pls({ components: 1 })), paths, { ...draws, queryX: level }));
    check(`bootstrapPLS, ${name}: FLAT_SPECTRUM names the flat row of queryX`, named(flat, "FLAT_SPECTRUM", "new-1", new RegExp(`^${name} is undefined for flat query spectra: new-1\\.$`)), shown(flat));
  }
  // Two blocks, the second without new-0 and in another order: the engine's row
  // number counts the samples both have, not the rows of either block.
  for (const [name, step, block, code, id, text] of [
    ["OPLEC", pw.oplec({ numComponents: 2 }), flipped, "NON_FINITE_OUTPUT", "new-3", /\brow new-3\b/],
    ["SNV", pw.snv(), level, "FLAT_SPECTRUM", "new-1", /^SNV is undefined for flat spectra: new-1\.$/],
  ]) {
    const blocks = await pw.multiBlockRegressor({ estimator: pw.pls({ components: 1 }), preprocessing: { a: [step] }, join: "inner" }).fit({ a: paths, b: paths });
    const other = block.take([4, 3, 2, 1]);
    const joined = await outcome(() => blocks.transform({ a: block, b: other }));
    check(`multiBlockRegressor transform, ${name} in one block: ${code} names the sample`, named(joined, code, id, text), shown(joined));
    const asked = await outcome(() => blocks.predict({ a: block, b: other }));
    check(`multiBlockRegressor predict, ${name}: the same`, asked.error?.message === joined.error?.message && asked.error?.code === code, shown(asked));
    blocks.dispose();
  }
  // A held-out row the fitted steps cannot correct is no fault of the training rows.
  const held = spectra("cal-", n, { row: 3, of: (v) => -v });
  const flatRow = spectra("cal-", n, { row: 1, of: () => 2 });
  const classed = new pw.Dataset({ ...flatRow, classes: flatRow.ids.map((_, i) => (i % 2 ? "a" : "b")), className: "class" });
  for (const [name, model, step, data, id, code] of [
    ["knnRegression", pw.knnRegression({ neighbors: 3 }), pw.oplec({ numComponents: 2 }), held, "cal-3", "NON_FINITE_OUTPUT"],
    ["cls", pw.cls({ algorithm: "ls" }), pw.oplec({ numComponents: 2 }), held, "cal-3", "NON_FINITE_OUTPUT"],
    ["knn", pw.knn({ neighbors: 3 }), pw.savgol({ window: 3, polyOrder: 1 }), classed, "cal-1", "FLAT_SPECTRUM"],
  ]) {
    // Fold 1 holds the row out, so its training rows are sound.
    const foldIds = data.ids.map((v, i) => (v === id ? 1 : 2 + (i % 2)));
    const steps = name === "knn" ? [step, pw.snv()] : [step];
    const cv = await outcome(() => pw.crossValidate(pw.pipeline(...steps, model), data, { foldIds }));
    check(`crossValidate of ${name}(): a held-out row that fails is a failing prediction`, named(cv, code, id, new RegExp(`^Predicting ${id} from the other rows: `)), shown(cv));
  }
  // plsda(): SNIPBaseline has it refitted here, Savitzky-Golay leaves it to the
  // engine. Row 0 of the held-out fold is cal-1, and row 0 of the data is sound.
  const foldIds = classed.ids.map((_, i) => (i === 1 || i === 5 ? 1 : 2 + (i % 2)));
  const flatRefusal = /^SNV is undefined for flat spectra: cal-1\.$/;
  for (const [how, step] of [["refitted per fold", pw.snipBaseline({ maxHalfWidth: 2 })], ["in the engine", pw.savgol({ window: 3, polyOrder: 1 })]]) {
    const cv = await outcome(() => pw.crossValidate(pw.pipeline(step, pw.snv(), pw.plsda({ components: 1 })), classed, { foldIds }));
    check(`crossValidate of plsda(), ${how}: FLAT_SPECTRUM names the held-out row`, named(cv, "FLAT_SPECTRUM", "cal-1", flatRefusal), shown(cv));
    const search = await outcome(() => pw.plsdaPathSearch([[step, pw.snv()]], [1, 2], classed, { foldIds, errorAction: "error" }));
    check(`plsdaPathSearch, ${how}: the same`, named(search, "FLAT_SPECTRUM", "cal-1", flatRefusal), shown(search));
    const kept = await outcome(() => pw.plsdaPathSearch([[], [step, pw.snv()]], [1, 2], classed, { foldIds, refit: false }));
    const failed = kept.value?.results.filter((r) => r.status === "failed") ?? [];
    check(`plsdaPathSearch, ${how}: the failed rows record patworks:preprocessing:FlatSpectrum`, failed.length === 2 && failed.every((r) => r.errorId === "patworks:preprocessing:FlatSpectrum" && !/row 0\b/.test(r.errorMessage)), kept.error ? shown(kept) : JSON.stringify(failed));
  }
  // The row that fails is cal-6, in training and held out: neither its place among
  // the training rows (4) nor among the held-out rows (0) is its place in the data.
  const at = 6;
  const smooth = pw.savgol({ window: 3, polyOrder: 1 });
  const views = pw.pipeline(pw.sport({ views: [[smooth, pw.msc()], [smooth]], components: [1, 1] }));
  const gone = spectra("cal-", n, { row: at, of: () => NaN });
  const even = spectra("cal-", n, { row: at, of: () => 2 });
  const interpolate = { strategy: "interpolate" };
  const plain = pw.pipeline(pw.pls({ components: 1 }));
  const filled = pw.pipeline(pw.fittedImputerStep(interpolate), pw.pls({ components: 1 }));
  for (const [how, ids, stage] of [
    ["in training", gone.ids.map((_, i) => (i === at ? 1 : i % 3)), "Fitting without fold 1 of 3 \\(.*\\)"],
    ["held out", gone.ids.map((_, i) => (i === at || i === 9 ? 0 : 1 + (i % 2))), "Predicting fold 1 of 3 \\(cal-6, cal-9\\) from the other rows"],
  ]) {
    const empty = /^No observed values to interpolate from in row cal-6; .*\(patworks:preprocessing:AllMissingRow\)$/;
    for (const [what, run] of [
      ["crossValidate", () => pw.crossValidate(filled, gone, { foldIds: ids })],
      ["imputedCrossValidate", () => pw.imputedCrossValidate(plain, gone, { foldIds: ids, imputer: pw.fittedImputer(interpolate) })],
    ]) {
      const cv = await outcome(run);
      check(`${what}, a row without values to interpolate from ${how}: INVALID_STEP names it`, named(cv, "INVALID_STEP", "cal-6", empty), shown(cv));
    }
    const cv = await outcome(() => pw.crossValidate(views, even, { foldIds: ids }));
    check(`crossValidate of sport(), a view cannot transform a row ${how}: FLAT_SPECTRUM names it`, named(cv, "FLAT_SPECTRUM", "cal-6", new RegExp(`^${stage}: MSC is undefined for flat spectra: cal-6\\.$`)) && cv.error.details.fold === 0, shown(cv));
  }
  const viewed = await views.fit(paths);
  for (const what of ["predict", "contributions"]) {
    const lostRow = await outcome(() => viewed[what](even));
    check(`sport() ${what}: FLAT_SPECTRUM names the row a view cannot transform`, named(lostRow, "FLAT_SPECTRUM", "cal-6", /^MSC is undefined for flat spectra: cal-6\.$/), shown(lostRow));
  }
  viewed.dispose();
  // An id is text: "$&", "$1", "$$" and "$`" mean something to String.replace.
  const odd = ["$& a", "$1 b", "$$ c", "$` d", "$' e"];
  const priced = await template.fit(paths);
  for (let k = 0; k < odd.length; k++) {
    const row = new pw.Dataset({ ...spectra("new-", 5, { row: k, of: (v) => -v }), ids: odd });
    const lostRow = await outcome(() => priced.predict(row));
    check(`a row with the id ${odd[k]} is named as written`, lostRow.error?.details?.ids?.join() === odd[k] && lostRow.error.message.includes(` row ${odd[k]}: `), shown(lostRow));
  }
  priced.dispose();
}
{
  // Review round 1: refusals outside the supported paths, and FittedAxis without an axis.
  const classed = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => (i < 20 ? "low" : "high")) });
  const template = pw.pipeline(pw.snipBaseline({ maxHalfWidth: 40 }), pw.plsda({ components: 2 }));
  const fittedDa = await outcome(() => template.fit(classed));
  check("a plsda() pipeline with SNIPBaseline fits", !!fittedDa.value, fittedDa.error?.message);
  fittedDa.value?.dispose();
  // crossValidate of a plsda() pipeline with a smoother refits every training
  // fold: its out-of-fold labels at each count are those of manual per-fold
  // fits (exactly). The same manual fits reproduce the engine's path search
  // for plain steps, which fits the largest count once per fold: the first a
  // PLS components do not depend on how many follow.
  const threeClass = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => ["a", "b", "c"][i % 3]) });
  const manualDa = async (pre, data, foldIds, count) => {
    const labels = new Array(data.rows);
    for (let k = 0; k <= Math.max(...foldIds); k++) {
      const train = [];
      const held = [];
      foldIds.forEach((f, i) => (f === k ? held : train).push(i));
      const f = await pw.pipeline(...pre(), pw.plsda({ components: count })).fit(data.take(train));
      (await f.predict(data.take(held))).labels.forEach((l, j) => (labels[held[j]] = l));
      f.dispose();
    }
    return labels;
  };
  for (const [label, pre, data] of [
    ["SNIPBaseline", () => [pw.snipBaseline({ maxHalfWidth: 40 })], classed],
    ["LOWESSSmoother + SNV (three classes)", () => [pw.lowessSmoother({ span: 0.03 }), pw.snv()], threeClass],
    ["plain SNV (the engine's path search)", () => [pw.snv()], threeClass],
  ]) {
    const cvDa = await outcome(() => pw.crossValidate(pw.pipeline(...pre(), pw.plsda({ components: 3 })), data, { method: "venetian", folds: 5 }));
    let agree = !!cvDa.value;
    for (let a = 1; agree && a <= 3; a++) agree = JSON.stringify(await manualDa(pre, data, cvDa.value.foldIds, a)) === JSON.stringify(cvDa.value.outOfFold[a - 1]);
    const fittedCv = cvDa.value && (await outcome(async () => pw.crossValidate(await pw.pipeline(...pre(), pw.plsda({ components: 3 })).fit(data), data, { method: "venetian", folds: 5 })));
    check(
      `crossValidate of a plsda() pipeline with ${label}: out-of-fold labels at 1-3 LV = manual per-fold fits, the curve scored from them, the fitted pipeline the same`,
      agree &&
        cvDa.value.score === cvDa.value.curve.balancedAccuracy[2] &&
        cvDa.value.bestComponents === 1 + Array.from(cvDa.value.scores).indexOf(Math.max(...cvDa.value.scores)) &&
        JSON.stringify(fittedCv?.value?.outOfFold) === JSON.stringify(cvDa.value.outOfFold),
      cvDa.error?.message ?? fittedCv?.error?.message,
    );
  }
  // Wave 8 (model-selection completions): plsdaPathSearch refits smoother candidates on every fold.
  const pathDa = await outcome(() => pw.plsdaPathSearch([[pw.snv()], [pw.snipBaseline({ maxHalfWidth: 40 })]], [1, 2], classed, { folds: 5 }));
  const snvOnly = await outcome(() => pw.plsdaPathSearch([[pw.snv()]], [1, 2], classed, { folds: 5 }));
  const snipCv = await outcome(() => pw.crossValidate(pw.pipeline(pw.snipBaseline({ maxHalfWidth: 40 }), pw.plsda({ components: 2 })), classed, { folds: 5 }));
  check(
    "plsdaPathSearch with SNIPBaseline: refitted per fold, its rows = crossValidate of the plsda() pipeline, the SNV rows = the engine's path search",
    Boolean(pathDa.value && snvOnly.value && snipCv.value) &&
      [0, 1].every((a) => Math.abs(pathDa.value.results[2 + a].selectionScore - snipCv.value.curve.balancedAccuracy[a]) <= 1e-12 && Math.abs(pathDa.value.results[a].selectionScore - snvOnly.value.results[a].selectionScore) <= 1e-12),
    pathDa.error?.message ?? snipCv.error?.message,
  );
  // Review round 2: EISC (without constituentSpectra) and OPLEC learn from a numeric response; a plsda() pipeline has class labels.
  for (const [name, make] of [["EISC", () => pw.eisc()], ["OPLEC", () => pw.oplec()]]) {
    for (const [what, d] of [["with reference values", classed], ["without", new pw.Dataset({ ...cal, y: new Float64Array(cal.rows).fill(NaN), classes: classed.classes })]]) {
      const daFit = await outcome(() => pw.pipeline(make(), pw.plsda({ components: 2 })).fit(d));
      daFit.value?.dispose();
      check(
        `a plsda() pipeline with ${name} (${what}): INVALID_STEP saying it learns from a numeric response`,
        daFit.error?.code === "INVALID_STEP" && daFit.error.message.startsWith(`${name} learns from a numeric response`),
        daFit.error ? `${daFit.error.code}: ${daFit.error.message}` : "fitted",
      );
    }
  }
  // Wave 10: refused where the pipeline is written, before every classifier, and by plsdaPathSearch for every
  // candidate. crossValidate and plsdaPathSearch used to fit them on the numeric references and return a score.
  const classifiers = { plsda: () => pw.plsda({ components: 2 }), simca: () => pw.simca({ components: 2 }), knn: () => pw.knn({ neighbors: 3 }), discriminantAnalysis: () => pw.discriminantAnalysis({ regularization: 0.5 }) };
  const learners = { EISC: pw.eisc(), OPLEC: pw.oplec(), "eisc by hand": { op: "patworks.preprocessing.eisc" }, "EISC without a spectrum": { op: "EISC", ConstituentSpectra: [] }, "EISC with the option twice, the empty one first": { op: "EISC", constituentSpectra: [], ConstituentSpectra: [Array.from({ length: 926 }, (_, j) => Math.exp(-(((j - 400) / 60) ** 2)))] } };
  const labelled = (r) => r.error?.code === "INVALID_STEP" && /^(EISC|OPLEC) learns from a numeric response, and a \w+\(\) pipeline is fitted on class labels/.test(r.error.message);
  const saw = (r) => (r.error ? `${r.error.code}: ${r.error.message}` : "ran");
  for (const [name, learner] of Object.entries(learners)) {
    for (const [op, model] of Object.entries(classifiers)) {
      const built = await outcome(async () => pw.pipeline(pw.snv(), learner, model()));
      check(`${name} before ${op}(): pipeline() refuses it (INVALID_STEP)`, labelled(built), saw(built));
    }
    const cv = await outcome(() => pw.crossValidate({ steps: [learner, pw.plsda({ components: 2 })] }, classed, { folds: 5 }));
    check(`${name} before plsda() as plain steps: crossValidate refuses it`, labelled(cv), saw(cv));
    for (const [how, candidates, options] of [
      ["the only candidate, refit: false", [[learner]], { folds: 5, refit: false }],
      ["the second candidate", [[pw.snv()], [learner]], { folds: 5 }],
      ["splits", [[], [pw.snv(), learner]], { splits: await pw.makeSplits(cal.rows, { method: "kfold", numFolds: 5, seed: 1 }), refit: false }],
    ]) {
      const search = await outcome(() => pw.plsdaPathSearch(candidates, [1, 2], classed, options));
      check(`${name} in plsdaPathSearch (${how}): refused, never scored`, labelled(search), saw(search));
    }
  }
  const constituents = Array.from({ length: 926 }, (_, j) => Math.exp(-(((j - 400) / 60) ** 2)));
  // What a classifier may take never sees the numeric references: other references, or none, give the same labels and scores.
  const given = () => pw.eisc({ constituentSpectra: [constituents] });
  const other = new pw.Dataset({ ...classed, y: Float64Array.from(classed.y, (_, i) => classed.y[(7 * i + 3) % cal.rows]) });
  const noReference = new pw.Dataset({ ...classed, y: new Float64Array(cal.rows).fill(NaN) });
  const seen = [];
  for (const d of [classed, other, noReference]) {
    const cv = await outcome(() => pw.crossValidate(pw.pipeline(given(), pw.plsda({ components: 2 })), d, { folds: 5 }));
    const search = await outcome(() => pw.plsdaPathSearch([[pw.snipBaseline()], [given()]], [1, 2], d, { folds: 5, refit: false }));
    seen.push(cv.error?.message ?? search.error?.message ?? JSON.stringify([cv.value.outOfFold, search.value.results.map((r) => r.pooledScore)]));
  }
  check("EISC given constituentSpectra before plsda(): crossValidate and plsdaPathSearch give the same with shuffled references and with none", seen[0].startsWith("[[[") && seen.every((s) => s === seen[0]), seen.map((s) => s.slice(0, 120)).join(" | "));
  const daGiven = await outcome(() => pw.pipeline(pw.eisc({ constituentSpectra: [constituents] }), pw.plsda({ components: 2 })).fit(classed));
  check("a plsda() pipeline with EISC given constituentSpectra (no response needed) fits", !!daGiven.value, daGiven.error?.message);
  daGiven.value?.dispose();
  // The README section's band-features example, with the options as written there.
  const readmeLine = /const bands = await pw\.fitStep\(pw\.spectralBandFeatures\((\{.*\})\), cal\);/.exec(readFileSync(root + "README.md", "utf8"));
  const readmeBands = await outcome(async () => {
    const bandsStep = await pw.fitStep(pw.spectralBandFeatures(new Function(`return (${readmeLine[1]});`)()), cal);
    try {
      return await bandsStep.transform(testSet);
    } finally {
      bandsStep.dispose();
    }
  });
  check(
    "the README's band-features example (fitStep on calibration, transform of the test rows) runs",
    !!readmeLine && readmeBands.value?.rows === testSet.rows,
    readmeBands.error?.message ?? "README line not found",
  );
  const interval = await outcome(() => pw.intervalPLSSearch(cal, { width: 100, components: 2, steps: [pw.snipBaseline()], folds: 5 }));
  const window = interval.value && (await pw.crossValidate(pw.pipeline(pw.snipBaseline(), pw.selectFeatures({ features: interval.value.selected.columns }), pw.pls({ components: 2 })), cal, { method: "venetian", folds: 5 }));
  const off = window ? Math.abs(interval.value.bestScore - window.rmsecv[1]) : Infinity;
  check(`intervalPLSSearch with SNIPBaseline: the best score is crossValidate's of that pipeline (${off})`, off <= 1e-12, interval.error?.message);
  const cropped = await outcome(() => pw.intervalPLSSearch(cal, { width: 100, components: 2, steps: [pw.simcaDerivative()], errorAction: "error" }));
  check("... and SIMCADerivative, which crops, is refused as PATworks does", cropped.error?.code === "INVALID_OPTION" && cropped.error.details?.id === "patworks:modelSelection:IntervalPreprocessingWidth", cropped.error?.message);
  // Band features in a cross-validation: every fold by hand.
  {
    const bandStep = () => pw.spectralBandFeatures({ bands: [[1150, 1250], [1650, 1750]] });
    const template = pw.pipeline(pw.snv(), bandStep(), pw.pls({ components: 2 }));
    const described = template.describe();
    check("SpectralBandFeatures in a pipeline: describe() resolves its options", described[1].op === "SpectralBandFeatures" && described[1].BaselineCorrection === true && described[1].BandNames.join() === "Band1,Band2", JSON.stringify(described[1]));
    const cv = await pw.crossValidate(template, cal, { folds: 5 });
    let worst = 0;
    for (let k = 0; k < 5; k++) {
      const rows = (test) => cal.take(cal.ids.flatMap((_, i) => ((i % 5 === k) === test ? [i] : [])));
      const snv = await pw.fitSteps([pw.snv()], rows(false));
      const step = await pw.fitStep(bandStep(), snv.transformed);
      const model = await pw.pipeline(pw.pls({ components: 2 })).fit(await step.transform(snv.transformed));
      const values = (await model.predict(await step.transform(await snv.transform(rows(true))))).values;
      values.forEach((v, j) => (worst = Math.max(worst, Math.abs(v - cv.predictions.values[k + 5 * j]))));
      for (const f of [snv, step, model]) f.dispose();
    }
    check("SpectralBandFeatures in crossValidate: every fold as SNV, the bands and PLS fitted by hand on its training rows (difference 0)", worst === 0, String(worst));
  }
  for (const make of [() => pw.gaussianSmoother({ positionUnits: "index" }), () => pw.lowessSmoother({ positionUnits: "index" }), () => pw.psplineSmoother({ numKnots: 30, positionUnits: "index" })]) {
    const fitted = await pw.fitStep(make(), cal);
    const axis = fitted.properties.FittedAxis;
    check(`${fitted.op} with positionUnits "index": FittedAxis is 0..p-1 (0-based)`, axis.length === 926 && axis.every((v, j) => v === j), JSON.stringify(axis.slice(0, 3)));
    fitted.dispose();
  }
}

{
  // With the main line's selectors, orthogonal filters and workflows (merge of w7-smoothers).
  const P = (...s) => pw.pipeline(...s);
  const snip = () => pw.snipBaseline({ maxHalfWidth: 40 });
  const folds = Array.from({ length: cal.rows }, (_, i) => i % 5);
  const byFold = async (template, data) => {
    const out = new Float64Array(data.rows);
    for (let k = 0; k < 5; k++) {
      const train = data.take(folds.flatMap((f, i) => (f === k ? [] : [i])));
      const held = data.take(folds.flatMap((f, i) => (f === k ? [i] : [])));
      const fitted = await template.fit(train);
      const p = await fitted.predict(held);
      folds.forEach((f, i) => f === k && (out[i] = p.values[held.ids.indexOf(data.ids[i])]));
      fitted.dispose();
    }
    return out;
  };
  const external = Array.from({ length: 6 }, (_, i) => Array.from(testSet.X.subarray(i * testSet.cols, (i + 1) * testSet.cols)));
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${i % 8}`) });
  for (const [label, template, data] of [
    ["SPASelector, SNIPBaseline, PLS", P(pw.spaSelector({ numVariables: 10 }), snip(), pw.pls({ components: 2 })), cal],
    ["SNIPBaseline, CARSSelector (grouped), PLS", P(snip(), pw.carsSelector({ numIterations: 10, groupField: "group" }), pw.pls({ components: 2 })), grouped],
    ["EISC, OSC, PLS", P(pw.eisc(), pw.osc({ numComponents: 1 }), pw.pls({ components: 3 })), cal],
    ["OSC, EISC, MCUVESelector, PLS", P(pw.osc({ numComponents: 1 }), pw.eisc(), pw.mcuveSelector({ topK: 40, numResamples: 20 }), pw.pls({ components: 2 })), cal],
    ["GLSW (grouped), GaussianSmoother, PLS", P(pw.glsw({ mode: "grouped", alpha: 0.1 }), pw.gaussianSmoother({ sigma: 3 }), pw.pls({ components: 3 })), grouped],
    ["SIMCADerivative (crop), EPO, PLS", P(pw.simcaDerivative({ window: 17 }), pw.epo({ xExternal: external }), pw.pls({ components: 3 })), cal],
    ["SNIPBaseline, knnRegression", P(snip(), pw.knnRegression({ neighbors: 3 })), cal],
    ["EISC, CLS", P(pw.eisc(), pw.cls()), cal],
  ]) {
    const cv = await outcome(() => pw.crossValidate(template, data, { method: "venetian", folds: 5 }));
    const by = cv.value ? await byFold(template, data) : null;
    const d = by ? Math.max(...Array.from(by, (v, i) => Math.abs(v - cv.value.predictions.values[i]))) : Infinity;
    check(`${label}: crossValidate = fit per fold + predict (${d.toExponential(1)})`, d <= 1e-10, cv.error?.message);
  }
  // SIMCADerivative "crop" cuts a later filter's nuisance spectra to the kept variables, as a selection does.
  const cut = external.map((r) => r.slice(8, r.length - 8));
  const [a, b] = [await P(pw.simcaDerivative({ window: 17 }), pw.epo({ xExternal: external }), pw.pls({ components: 3 })).fit(cal), await P(pw.simcaDerivative({ window: 17 }), pw.epo({ xExternal: cut }), pw.pls({ components: 3 })).fit(cal)];
  check("SIMCADerivative (crop) before EPO: xExternal cut to the kept variables", a.coef.every((v, j) => v === b.coef[j]));
  const tpl = P(snip(), pw.carsSelector({ numIterations: 10 }), pw.pls({ components: 2 }));
  const viaTemplate = await pw.crossValidate(tpl, cal, { folds: 5 });
  const viaFitted = await pw.crossValidate(await tpl.fit(cal), cal, { folds: 5 });
  check("crossValidate of a fitted pipeline with SNIPBaseline = of its template", viaFitted.predictions.values.every((v, i) => v === viaTemplate.predictions.values[i]));
  const grid = await outcome(() => pw.gridSearch((s) => P(pw.snipBaseline({ maxHalfWidth: s.w }), pw.pls({ components: 3 })), { w: [20, 40] }, cal, { folds: 5 }));
  const best = grid.value && (await pw.crossValidate(P(pw.snipBaseline({ maxHalfWidth: grid.value.bestParameters.w }), pw.pls({ components: 3 })), cal, { folds: 5 }));
  const rmse = best && Math.sqrt(best.predictions.values.reduce((s, v, i) => s + (v - cal.y[i]) ** 2, 0) / cal.rows);
  check("gridSearch over SNIPBaseline widths: the best score is crossValidate's RMSECV (refitted per fold)", !!grid.value && Math.abs(rmse - Math.abs(grid.value.bestScore)) < 1e-10, grid.error?.message);
  const perm = await outcome(() => pw.permutationTest(P(pw.eisc(), pw.pls({ components: 3 })), cal, { numPermutations: 5 }));
  check("permutationTest with EISC runs (EISC refitted on each shuffle's folds)", Number.isFinite(perm.value?.pValue), perm.error?.message);
  const conformal = await outcome(async () => (await pw.splitConformal(P(pw.eisc(), pw.pls({ components: 3 }))).fit(cal)).predict(testSet));
  check("splitConformal with EISC fits and predicts", !!conformal.value, conformal.error?.message);
  const refusedIn = async (label, run, code, where, op = "SNIPBaseline") => {
    const r = await outcome(run);
    check(`${label}: ${code} naming ${op} and ${where}`, r.error?.code === code && r.error.message.includes(op) && r.error.message.includes(where), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
  };
  // Wave 8: the bootstraps refit smoothers in every replicate, as PATworks refits the whole pipeline (tools/check_uncert2.mjs checks the numbers).
  const bootPls = await outcome(() => pw.bootstrapPLS(P(snip(), pw.pls({ components: 3 })), cal, { numBootstraps: 50, method: "percentile" }));
  check("bootstrapPLS with SNIPBaseline: refitted per replicate, every replicate valid", bootPls.value?.numValid === 50, bootPls.error?.message);
  const bootPca = await outcome(() => pw.bootstrapPCA({ components: 2, steps: [snip()] }, cal, { numBootstraps: 50, method: "percentile" }));
  check("bootstrapPCA with SNIPBaseline: refitted per replicate, every replicate valid", bootPca.value?.numValid === 50, bootPca.error?.message);
  // Row by row, so that the monitor with SNIPBaseline is the monitor of the corrected spectra (tools/check_contract.mjs has the steps that learn).
  const monitor = await outcome(() => pw.batchMonitor({ preprocessing: [pw.snv(), snip()] }).fit(cal));
  const corrected = await pw.batchMonitor().fit((await pw.fitSteps([pw.snv(), snip()], cal)).transformed);
  check("batchMonitor with SNIPBaseline: the limits of a monitor of the corrected spectra", [...(monitor.value?.limitQ ?? [NaN]), monitor.value?.t2Limit].every((v, i) => Math.abs(v / [...corrected.limitQ, corrected.t2Limit][i] - 1) < 1e-9), monitor.error?.message);
  await refusedIn("batchMonitor with EISC", async () => pw.batchMonitor({ preprocessing: [pw.snv(), pw.eisc()] }), "UNSUPPORTED_PIPELINE", "batchMonitor()", "EISC");
  const fittedSnip = await P(snip(), pw.pls({ components: 3 })).fit(cal);
  // Without row 0: the steps and the model fitted on the others, all rows predicted.
  const deleted = await outcome(() => fittedSnip.regressionInfluence(cal, { method: "refit", refitRows: [cal.ids[0]] }));
  const without = await P(snip(), pw.pls({ components: 3 })).fit(cal.take(cal.ids.flatMap((_, i) => (i ? [i] : []))));
  const [all, others] = [(await fittedSnip.predict(cal)).values, (await without.predict(cal)).values];
  const squares = (a, b) => a.reduce((t, v, i) => t + (v - b[i]) ** 2, 0);
  const cook = squares(all, others) / ((4 * squares(all, cal.y)) / (cal.rows - 4));
  check("the deletion refit with SNIPBaseline: Cook's distance is that of the refit by hand", Math.abs((deleted.value?.paths.at(-1).rows[0].cooksDistance ?? NaN) / cook - 1) < 1e-9, deleted.error?.message);
  for (const [op, step] of [["EISC", pw.eisc()], ["OPLEC", pw.oplec()]]) {
    await refusedIn(`selectSamples with ${op}`, () => pw.selectSamples(cal, { count: 20, steps: [step] }), "INVALID_OPTION", "learns from the reference values", op);
  }
  const kept = await outcome(() => pw.selectSamples(cal, { count: 20, steps: [snip()] }));
  check("selectSamples with SNIPBaseline (learns no references) runs", !!kept.value, kept.error?.message);
  for (const model of [() => pw.simca({ components: 2 }), () => pw.knn({ neighbors: 3 })]) {
    const classed = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => (i < 20 ? "low" : "high")) });
    const m = model();
    const cv = await outcome(() => pw.crossValidate(P(snip(), m), classed, { folds: 5 }));
    check(`a ${m.op}() pipeline with SNIPBaseline cross-validates`, !!cv.value, cv.error?.message);
    await refusedIn(`a ${m.op}() pipeline with OPLEC`, () => P(pw.oplec(), model()).fit(classed), "INVALID_STEP", `${m.op}() pipeline`, "OPLEC");
  }
}

// ------------------------------------------------------------ 4. timings
console.log("\nTimings (fit + transform, this machine, WebAssembly in Node)\n");
const time = async (label, step, data) => {
  const t0 = performance.now();
  const fitted = await pw.fitStep(step, data);
  await fitted.transform(data);
  const ms = performance.now() - t0;
  fitted.dispose();
  return `${label} ${ms.toFixed(0)} ms`;
};
const timed = [
  ["SplineBaseline", () => pw.splineBaseline({ indices: [0, 150, 450, 700, 925] })],
  ["IModPolyBaseline", () => pw.imodpolyBaseline()],
  ["SNIPBaseline", () => pw.snipBaseline()],
  ["TopHatBaseline", () => pw.topHatBaseline()],
  ["GaussianSmoother", () => pw.gaussianSmoother()],
  ["LOWESSSmoother", () => pw.lowessSmoother()],
  ["PSplineSmoother gcv", () => pw.psplineSmoother({ lambda: "gcv" })],
  ["ModifiedSincFilter", () => pw.modifiedSincFilter()],
  ["WaveletDenoiser", () => pw.waveletDenoiser()],
  ["SIMCADerivative", () => pw.simcaDerivative()],
  ["BackgroundFit", (data) => pw.backgroundFit({ background: data.select([data.ids[9]]) })],
  // (Glucose has up to 2.8 million counts: there the original solver refuses, and is right once they are divided by their height.)
  ["BEADS, heights of 1", () => pw.beads(), (data) => {
    const X = Float64Array.from(data.X);
    for (let i = 0; i < data.rows; i++) {
      const row = X.subarray(i * data.cols, (i + 1) * data.cols);
      const height = row.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
      row.forEach((v, j) => (row[j] = v / height));
    }
    return new pw.Dataset({ ...data, X });
  }],
  ["VSN", () => pw.vsn()],
  ["EISC", () => pw.eisc()],
  ["OPLEC", () => pw.oplec()],
];
const beerTimes = [];
for (const [label, make, scaled = (data) => data] of timed) beerTimes.push(await time(label, make(cal), scaled(cal)));
console.log(`  beer calibration (40 x 926): ${beerTimes.join(", ")}`);
if (existsSync(root + "local-data/glucose.json")) {
  const meta = JSON.parse(readFileSync(root + "local-data/glucose.json", "utf8"));
  const raw = readFileSync(root + "local-data/glucose.X.f64");
  const X = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8).slice();
  const glucose = new pw.Dataset({
    name: "glucose",
    axis: Float64Array.from(meta.axis ?? Array.from({ length: meta.cols }, (_, j) => j)),
    axisName: "variable",
    axisUnit: "",
    responseName: "glucose",
    responseUnit: "",
    X,
    y: Float64Array.from(meta.y),
    ids: Array.from({ length: meta.rows }, (_, i) => `G${i + 1}`),
    roles: Array(meta.rows).fill("calibration"),
    sourceRows: Array.from({ length: meta.rows }, (_, i) => i),
  });
  const times = [];
  for (const [label, make, scaled = (data) => data] of timed) times.push(await time(label, make(glucose), scaled(glucose)));
  console.log(`  glucose (${meta.rows} x ${meta.cols}): ${times.join(", ")}`);
} else console.log("  glucose: local-data/ not present, skipped");

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall smoothers checks passed");
process.exit(failures ? 1 : 0);
