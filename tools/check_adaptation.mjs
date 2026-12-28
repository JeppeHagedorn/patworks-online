#!/usr/bin/env node
// The wave-7 adaptation group through the public API (web/patworks.js) on the
// built WebAssembly modules: TOP, DOP and CCA transfer, loading space
// standardization, spectral and piecewise registration, metadata functions,
// the variogram, the kernel two-sample test, the net analyte signal and the
// reference-run replay.
//
// 1. every PATworks case of crates/patworks-core/tests/fixtures/adaptation_patworks.json
//    (tools/extract_adaptation_fixtures.py: the hand cases of PATworks' MATLAB
//    tests and metadata_validation_reference.json), with PATworks' tolerances
//    and error ids; the assertions of tests whose data come from MATLAB's
//    randn are checked on the same construction drawn by NumPy;
// 2. the independent NumPy/SciPy reference adaptation_reference.json
//    (tools/make_adaptation_reference.py), with its stated tolerances;
// 3. the API's own contract (recipes, refit, disposal) and timings on beer.
//
//   node tools/check_adaptation.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { atStart, saidBy, without } from "./later_parts.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const patworks = JSON.parse(readFileSync(fixtures + "adaptation_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(fixtures + "adaptation_reference.json", "utf8"));
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));

let failures = 0;
let checks = 0;
const check = (what, ok, detail = "") => {
  checks++;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v);
const flat = (value) => (Array.isArray(value) ? value.flat(Infinity).map(num) : ArrayBuffer.isView(value) ? Array.from(value) : [num(value)]);
const shared = (x) => (x && !Array.isArray(x) && typeof x === "object" && "ref" in x ? patworks.shared[x.ref] : x);
const shape = (m) => [m.length, Array.isArray(m[0]) ? m[0].length : 1];
/** MATLAB verifyEqual: each element within absTol or relTol of the expected value; the largest |difference|, or Infinity. */
const worstDifference = (actual, expected, absTol, relTol = 0) => {
  actual = flat(actual);
  expected = flat(expected);
  if (actual.length !== expected.length) return Infinity;
  let worst = 0;
  for (let k = 0; k < expected.length; k++) {
    const [a, e] = [actual[k], expected[k]];
    if (Number.isNaN(e)) {
      if (!Number.isNaN(a)) return Infinity;
      continue;
    }
    const d = Math.abs(a - e);
    if (!(d <= absTol || d <= relTol * Math.abs(e))) return Infinity;
    worst = Math.max(worst, d);
  }
  return worst;
};
const maxAbsDiff = (a, b) => {
  a = flat(a);
  b = flat(b);
  return a.length === b.length ? a.reduce((m, v, k) => Math.max(m, Math.abs(v - b[k])), 0) : Infinity;
};
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
const hasId = (error, id) => error?.details?.id === id || error?.message?.includes(`(${id})`);
const errorText = (run) => (run.error ? `${run.error.code}: ${run.error.message}` : "no error");
const fmt = (v) => (v === 0 ? "0" : v.toExponential(1));
/** A dataset of a fixture matrix: rows "<prefix>1"..., axis 1..cols unless given. */
const datasetOf = (matrix, prefix, { axis, unit = "nm", y } = {}) => {
  const m = shared(matrix);
  const [rows, cols] = shape(m);
  return new pw.Dataset({
    name: prefix,
    axis: Float64Array.from(axis ?? Array.from({ length: cols }, (_, j) => j + 1)),
    axisName: "variable",
    axisUnit: unit,
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(flat(m)),
    y: y ? Float64Array.from(flat(y)) : new Float64Array(rows).fill(NaN),
    ids: Array.from({ length: rows }, (_, i) => `${prefix}${i + 1}`),
    roles: Array(rows).fill("calibration"),
    sourceRows: Array.from({ length: rows }, (_, i) => i),
  });
};
const rows2 = (ds) => Array.from({ length: ds.rows }, (_, i) => Array.from(ds.X.subarray(i * ds.cols, (i + 1) * ds.cols)));
const transferFactory = {
  TransferOrthogonalProjection: pw.transferOrthogonalProjection,
  DynamicOrthogonalProjection: pw.dynamicOrthogonalProjection,
  CanonicalCorrelationTransfer: pw.canonicalCorrelationTransfer,
};
const worst = {};
const track = (group, d) => {
  if (d !== Infinity) worst[group] = Math.max(worst[group] ?? 0, d);
};

// =============================================================== 1. PATworks
console.log(`PATworks ${patworks.source.commit}: ${patworks.transfer.length} transfer, ${patworks.lss.length} LSS, ${patworks.registration.length} + ${patworks.piecewise.length} registration, ${patworks.kernel.length} kernel, ${patworks.variogram.length} variogram, ${patworks.nas.length} NAS cases\n`);

// --------------------------------------------------------------- transfer
console.log("  TOP, DOP, CCA");
for (const c of patworks.transfer) {
  const fitOnce = (options) => outcome(() => transferFactory[c.method](options).fit({ primary: datasetOf(c.primary, "S"), secondary: datasetOf(c.secondary, "S") }));
  const run = await fitOnce(c.options);
  if (run.error) {
    check(c.name, false, errorText(run));
    continue;
  }
  const fitted = run.value;
  if (c.warning) check(`${c.name}: warning ${c.warning}`, fitted.warnings.some((w) => w.includes(c.warning)), JSON.stringify(fitted.warnings));
  for (const apply of c.apply) {
    const mapped = await fitted.transform(datasetOf(apply.X, "S"));
    const d = worstDifference(mapped.X, apply.expected, apply.absTol);
    check(`${c.name}: transform within AbsTol ${apply.absTol} (${fmt(d)})`, d !== Infinity);
    track("transfer", d);
  }
  if (c.canonicalCorrelations) {
    const d = worstDifference(fitted.details.canonicalCorrelations, c.canonicalCorrelations.expected, c.canonicalCorrelations.absTol);
    check(`${c.name}: canonical correlations ${JSON.stringify(fitted.details.canonicalCorrelations)}`, d !== Infinity);
  }
  if (c.correlationsAtMost !== undefined) check(`${c.name}: correlations <= 1 + 1e-12`, fitted.details.canonicalCorrelations.every((r) => r <= c.correlationsAtMost));
  for (const [field, size] of Object.entries(c.shapes ?? {})) {
    const m = fitted.details[field];
    check(`${c.name}: ${field} is ${size.join(" x ")}`, m.length === size[0] && m.every((row) => row.length === size[1]), `${m.length} x ${m[0]?.length}`);
  }
  if (c.direction) {
    const P = fitted.details.xLoadings.map((row) => row[0]);
    const cosine = Math.abs(P.reduce((s, v, j) => s + v * flat(c.direction.expected)[j], 0));
    check(`${c.name}: |P' direction| = 1 (${fmt(Math.abs(cosine - 1))})`, Math.abs(cosine - 1) <= c.direction.absTol);
  }
  if (c.meanGap) {
    const a = await fitted.transform(datasetOf([c.meanGap.primaryMean], "M"));
    const b = await fitted.transform(datasetOf([c.meanGap.secondaryMean], "M"));
    const gap = Math.hypot(...Array.from(a.X, (v, j) => v - b.X[j]));
    check(`${c.name}: projected mean gap ${fmt(gap)} < 1e-12`, gap < c.meanGap.below);
  }
  for (const also of c.also ?? []) {
    const r = await fitOnce(also.options);
    if (also.error) check(`${c.name} ${JSON.stringify(also.options)}: ${also.error}`, hasId(r.error, also.error), errorText(r));
    for (const [field, size] of Object.entries(also.shapes ?? {})) {
      const m = r.value?.details?.[field];
      check(`${c.name} ${JSON.stringify(also.options)}: ${field} is ${size.join(" x ")}`, m?.length === size[0] && m.every((row) => row.length === size[1]), errorText(r));
      r.value?.dispose();
    }
  }
  fitted.dispose();
}
// Errors that depend on shapes and options only, on substitute data.
const substitute = (rows, cols, phase) => Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => 1 + 0.5 * Math.sin(0.37 * (i + 1) * (j + 1) + phase) + 0.01 * j));
for (const e of patworks.transferErrors.errors) {
  const what = `${e.method} ${JSON.stringify(e.options)}${e.rows ? ` on ${e.rows[0]} / ${e.rows[1]} rows` : ""}: ${e.error}`;
  const run = await outcome(async () => {
    const template = transferFactory[e.method](e.options);
    if (e.construct) return template;
    const [pr, sr] = e.rows;
    const yOf = (n, none) => (none ? Array(n).fill(null) : Array.from({ length: n }, (_, i) => 0.1 + (0.8 * i) / n));
    const primary = datasetOf(substitute(pr, e.primaryCols ?? 120, 0), e.method === "DynamicOrthogonalProjection" ? "C" : "S", { y: yOf(pr, e.noPrimaryY) });
    const secondary = datasetOf(substitute(sr, 120, 1), e.method === "DynamicOrthogonalProjection" ? "N" : "S", { y: yOf(sr, e.noSecondaryY) });
    return template.fit({ primary, secondary });
  });
  check(what, hasId(run.error, e.error), errorText(run));
}

// ------------------------------------------------------------------- LSS
console.log("\n  LoadingSpaceStandardization");
const lssDesign = (d) => ({ design: datasetOf(d.X, "D"), sampleIds: d.sampleIds, temperature: d.temperature === undefined ? undefined : Array.isArray(d.temperature) ? d.temperature.map(num) : d.temperature });
const fitLss = (options, d) => {
  const { design, sampleIds, temperature } = lssDesign(d);
  return pw.loadingSpaceStandardization(options).fit(design, { sampleIds, temperature });
};
const temperatureOf = (t) => (Array.isArray(t) ? t.map(num) : t);
for (const c of patworks.lss) {
  const run = await outcome(() => fitLss(c.options, c.design));
  if (run.error) {
    check(c.name, false, errorText(run));
    continue;
  }
  const fitted = run.value;
  for (const apply of c.apply) {
    const X = datasetOf(apply.X, "X");
    const out = await fitted.transform(X, { temperature: temperatureOf(apply.temperature) });
    if (apply.expected) {
      const d = apply.absTol === 0 ? (Array.from(out.X).every((v, k) => Object.is(v, X.X[k])) ? 0 : Infinity) : worstDifference(out.X, apply.expected, apply.absTol);
      check(`${c.name}: transform ${apply.absTol === 0 ? "returns the spectra exactly" : `within AbsTol ${apply.absTol} (${fmt(d)})`}`, d !== Infinity);
      track("lss", d);
    }
    if (apply.changedBy !== undefined) check(`${c.name}: the correction is real (max change > ${apply.changedBy})`, maxAbsDiff(X.X, flat(apply.expected)) > apply.changedBy);
    if (apply.sameAsVariants) {
      for (const [k, v] of c.variants.entries()) {
        const other = await fitLss(c.options, v);
        const o = await other.transform(X, { temperature: temperatureOf(apply.temperature) });
        const d = worstDifference(o.X, out.X, apply.absTol);
        check(`${c.name}: variant ${k + 1} (${k === 0 ? "rows permuted" : "string labels"}) gives the same spectra (${fmt(d)})`, d !== Infinity);
        other.dispose();
      }
    }
  }
  const p = c.properties;
  if (p) {
    for (const key of ["temperatureLevels", "temperatureRange", "effectiveReferenceTemperature", "temperatureCenter", "temperatureScale", "numDesignSamples"]) {
      if (p[key] !== undefined) check(`${c.name}: ${key} = ${JSON.stringify(p[key])}`, JSON.stringify(fitted[key]) === JSON.stringify(p[key]), JSON.stringify(fitted[key]));
    }
    if (p.coefficientsSize) {
      const C = fitted.coefficients;
      check(`${c.name}: coefficients ${p.coefficientsSize.join(" x ")}`, C.length === p.coefficientsSize[2] && C[0].length === p.coefficientsSize[0] && C[0][0].length === p.coefficientsSize[1]);
    }
    if (p.singularValuesCount) check(`${c.name}: ${p.singularValuesCount} singular values, the fourth below 1e-10 of the first`, fitted.singularValues.length === p.singularValuesCount && fitted.singularValues[3] < p.fourthSingularValueBelow * fitted.singularValues[0]);
    if (p.referenceLoadingsHorner) {
      const { z, absTol } = p.referenceLoadingsHorner;
      const C = fitted.coefficients;
      const expected = C[0].map((row, j) => row.map((v, a) => v + C[1][j][a] * z + C[2][j][a] * z * z));
      check(`${c.name}: reference loadings = C0 + C1 z + C2 z^2`, worstDifference(fitted.referenceLoadings, expected, absTol) !== Infinity);
    }
  }
  if (c.doubled) {
    const doubled = await fitLss(c.options, c.doubled);
    const d = worstDifference(doubled.coefficients, fitted.coefficients, c.doubled.absTol);
    check(`${c.name}: replicate rows are averaged (coefficients ${fmt(d)}, ${doubled.numDesignSamples} samples)`, d !== Infinity && doubled.numDesignSamples === c.doubled.numDesignSamples);
    doubled.dispose();
    const j = c.jittered;
    const strict = await outcome(() => fitLss(c.options, j));
    check(`${c.name}: jittered temperatures are an ${j.error}`, hasId(strict.error, j.error), errorText(strict));
    const merged = await fitLss({ ...c.options, levelTolerance: j.levelTolerance }, j);
    check(`${c.name}: LevelTolerance 0.2 merges four levels near ${j.levels}`, merged.temperatureLevels.length === 4 && worstDifference(merged.temperatureLevels, j.levels, j.levelsAbsTol) !== Infinity);
    check(`${c.name}: range is the extreme measured temperatures`, worstDifference(merged.temperatureRange, j.range, 0) !== Infinity);
    const X = datasetOf(j.apply.X, "X");
    const out = await merged.transform(X, { temperature: j.apply.temperature.map(num) });
    const after = maxAbsDiff(out.X, j.apply.expected);
    check(`${c.name}: corrected within 2e-3 of the 40-degree spectra (${fmt(after)}; before ${fmt(maxAbsDiff(X.X, j.apply.expected))} > 0.1)`, after < j.apply.below && maxAbsDiff(X.X, j.apply.expected) > j.apply.changedBy);
    merged.dispose();
  }
  if (c.pls) {
    const q = c.pls;
    const calibration = datasetOf(q.calibration, "C", { y: q.y });
    const model = await pw.pipeline(pw.pls({ components: q.components })).fit(calibration);
    const test = datasetOf(q.test, "T", { y: q.truth });
    const rmsep = async (data) => {
      const values = (await model.predict(data)).values;
      return Math.sqrt(values.reduce((s, v, i) => s + (v - flat(q.truth)[i]) ** 2, 0) / values.length);
    };
    const before = await rmsep(test);
    const after = await rmsep(await fitted.transform(test, { temperature: q.temperature.map(num) }));
    check(`${c.name}: RMSEP ${fmt(before)} before (> 0.005), ${fmt(after)} after (< 1e-6)`, before > q.beforeAbove && after < q.afterBelow);
  }
  if (c.extrapolation) {
    const e = c.extrapolation;
    const X = datasetOf(e.X, "X");
    const t = e.temperature.map(num);
    const build = (mode) => fitLss({ ...c.options, extrapolation: mode }, c.design);
    const strict = await build("error");
    const r = await outcome(() => strict.transform(X, { temperature: t }));
    check(`${c.name}: "error" raises ${e.error}`, hasId(r.error, e.error), errorText(r));
    const lenient = await (await build("warn")).standardize(X, { temperature: t });
    check(`${c.name}: "warn" warns`, lenient.warnings.length === 1 && lenient.warnings[0].includes(e.error));
    const silent = await (await build("allow")).standardize(X, { temperature: t });
    const d = worstDifference(silent.data.X, e.allowExpected, e.absTol);
    check(`${c.name}: "allow" extrapolates exactly here (${fmt(d)}), no warning`, d !== Infinity && silent.warnings.length === 0);
    const inside = await strict.standardize(datasetOf(e.inside.X, "I"), { temperature: e.inside.temperature });
    check(`${c.name}: inside the range the spectrum at the reference is unchanged`, inside.warnings.length === 0 && Array.from(inside.data.X).every((v, k) => Object.is(v, flat(e.inside.X)[k])));
  }
  fitted.dispose();
}
for (const e of patworks.lssErrors.fit) {
  const run = await outcome(() => fitLss(e.options ?? { numComponents: 3 }, e.design));
  if (e.error) check(`fit, ${e.what}: ${e.error}`, hasId(run.error, e.error), errorText(run));
  else check(`fit, ${e.what}: coefficients ${e.coefficientsSize.join(" x ")}`, run.value?.coefficients.length === e.coefficientsSize[2] && run.value.coefficients[0].length === e.coefficientsSize[0], errorText(run));
}
{
  const d6 = patworks.lss.find((c) => c.name === "fittedPropertiesDescribeTheDesign");
  const fitted = await fitLss({ numComponents: 3 }, d6.design);
  for (const e of patworks.lssErrors.transform) {
    const options = e.temperature === undefined ? {} : { temperature: Array.isArray(e.temperature) ? e.temperature.map((v) => (v === null ? NaN : v)) : e.temperature };
    const run = await outcome(() => fitted.transform(datasetOf(e.X, "X"), options));
    check(`transform, ${e.what}: ${e.error}`, hasId(run.error, e.error), errorText(run));
  }
  fitted.dispose();
}
for (const e of patworks.lssErrors.constructor) {
  const options = Object.fromEntries(Object.entries(e.options).map(([k, v]) => [k, v === "Infinity" ? Infinity : v]));
  const run = await outcome(() => pw.loadingSpaceStandardization(options));
  const ok = e.error ? hasId(run.error, e.error) : run.error?.details?.id?.startsWith(e.errorPrefix);
  check(`constructor ${JSON.stringify(e.options)}: ${e.error ?? e.errorPrefix + "*"}`, ok, errorText(run));
}

// ---------------------------------------------------------- registration
console.log("\n  SpectralRegistration");
const peak = (a) => Math.exp(-(((a - 906) / 0.6) ** 2)) + 0.7 * Math.exp(-(((a - 913) / 0.9) ** 2));
for (const c of patworks.registration) {
  const axis = flat(c.axis);
  const options = { ...c.options, ...(c.options.reference ? { reference: flat(c.options.reference) } : {}) };
  const run = await outcome(() => pw.spectralRegistration(options).fit(datasetOf(c.fit, "R", { axis, unit: c.unit })));
  if (c.fitError) {
    check(`${c.name}: ${c.fitError}`, hasId(run.error, c.fitError), errorText(run));
    continue;
  }
  if (run.error) {
    check(c.name, false, errorText(run));
    continue;
  }
  const fitted = run.value;
  if (c.referenceSpectrum) {
    const before = Array.from(fitted.referenceSpectrum);
    if (c.transformFirst) await fitted.transform(datasetOf(c.transformFirst, "H", { axis, unit: c.unit }));
    const d = worstDifference(fitted.referenceSpectrum, c.referenceSpectrum, c.referenceAbsTol);
    check(`${c.name}: reference is the mean calibration spectrum (${fmt(d)}), unchanged by transform`, d !== Infinity && before.every((v, k) => v === fitted.referenceSpectrum[k]));
  }
  if (c.register) {
    const r = await fitted.register(datasetOf(c.register, "O", { axis, unit: c.unit }));
    const d = worstDifference(r.shifts, c.shifts, c.shiftsAbsTol);
    check(`${c.name}: shifts ${r.shifts.map((s) => s.toFixed(4)).join(", ")} within ${c.shiftsAbsTol}`, d !== Infinity);
    if (c.truth === "peak") {
      const truth = r.outputAxis.length ? Array.from({ length: r.data.rows }, () => Array.from(r.outputAxis, peak)).flat() : [];
      const e = maxAbsDiff(r.data.X, truth);
      check(`${c.name}: aligned within ${c.truthBelow} of the reference band (${fmt(e)}), finite`, e < c.truthBelow && Array.from(r.data.X).every(Number.isFinite));
    }
    if (c.atBoundary) check(`${c.name}: no shift at the boundary`, JSON.stringify(r.atBoundary) === JSON.stringify(c.atBoundary));
    if (c.outputAxis) check(`${c.name}: output axis is axis(3:58) exactly`, worstDifference(r.outputAxis, c.outputAxis, 0) !== Infinity);
    if (c.alignedExpected) check(`${c.name}: aligned within ${c.alignedAbsTol} of band(kept) (${fmt(maxAbsDiff(r.data.X, c.alignedExpected))})`, worstDifference(r.data.X, c.alignedExpected, c.alignedAbsTol) !== Infinity);
    if (c.outputDecreasing) check(`${c.name}: the output axis keeps its descending order`, Array.from(fitted.outputAxis).every((v, k, a) => k === 0 || v < a[k - 1]));
  }
  if (c.outputWithin) check(`${c.name}: output axis inside [min + MaxShift, max - MaxShift]`, Math.min(...fitted.outputAxis) >= c.outputWithin[0] && Math.max(...fitted.outputAxis) <= c.outputWithin[1]);
  for (const e of c.errors ?? []) {
    const r = await outcome(() => fitted.transform(datasetOf(e.X, "E", { axis: flat(e.axis), unit: e.unit })));
    check(`${c.name}: ${e.error}`, hasId(r.error, e.error), errorText(r));
  }
  fitted.dispose();
}
console.log("\n  PiecewiseSpectralRegistration");
const profile = (x, p) => Math.exp(-(((x - p[0]) / 0.75) ** 2)) + 0.8 * Math.exp(-(((x - p[1]) / 0.8) ** 2)) + 0.5 * Math.exp(-(((x - p[2]) / 0.64) ** 2));
const piecewiseOptions = (o) => {
  const out = { anchorWindows: o.windows };
  for (const k of ["maxShift", "minProminence", "anchorNames", "polarity"]) if (o[k] !== undefined) out[k] = o[k];
  if (o.reference) out.reference = flat(o.reference);
  return out;
};
for (const c of patworks.piecewise) {
  const axis = flat(c.axis);
  const data = (m, prefix, a = axis) => datasetOf(m, prefix, { axis: a, unit: "nm" });
  if (c.constructError) {
    const r = await outcome(() => pw.piecewiseSpectralRegistration(piecewiseOptions(c.constructError.options)));
    check(`${c.name}: overlapping windows ${c.constructError.error}`, hasId(r.error, c.constructError.error), errorText(r));
  }
  const run = await outcome(() => pw.piecewiseSpectralRegistration(piecewiseOptions(c.options)).fit(data(c.fit, "R")));
  if (c.fitErrorOnly) {
    check(`${c.name}: a window off the axis ${c.fitErrorOnly}`, hasId(run.error, c.fitErrorOnly), errorText(run));
    continue;
  }
  if (run.error) {
    check(c.name, false, errorText(run));
    continue;
  }
  const fitted = run.value;
  const r = await fitted.register(data(c.register, "O"));
  if (c.displacements) {
    const d = worstDifference(r.displacements, c.displacements, c.displacementsAbsTol);
    check(`${c.name}: displacements within ${c.displacementsAbsTol} (${fmt(maxAbsDiff(r.displacements, c.displacements))})`, d !== Infinity);
  }
  if (c.allMatched) check(`${c.name}: every anchor matched`, r.validRows.every(Boolean) && r.anchorStatus.flat().every((s) => s === "matched"));
  if (c.beatsGlobal) {
    const peaks = flat(c.truthPeaks);
    const truth = Array.from({ length: r.data.rows }, () => Array.from(r.outputAxis, (x) => profile(x, peaks))).flat();
    const global = await pw.spectralRegistration({ maxShift: c.beatsGlobal.maxShift }).fit(data([flat(c.referenceSpectrum)], "G"));
    const globalOut = await global.transform(data(c.register, "O"));
    const norm = (a) => Math.hypot(...Array.from(a, (v, k) => v - truth[k]));
    check(`${c.name}: |aligned - truth| ${norm(r.data.X).toFixed(4)} < 0.25 |global - truth| ${norm(globalOut.X).toFixed(4)}`, norm(r.data.X) < c.beatsGlobal.factor * norm(globalOut.X));
    global.dispose();
  }
  if (c.rowAlone) {
    const row = flat(shared(c.register)[c.rowAlone.row]);
    const alone = await fitted.transform(data([row], "A"));
    check(`${c.name}: one row alone gives the same spectrum`, worstDifference(alone.X, r.data.X.subarray(c.rowAlone.row * r.data.cols, (c.rowAlone.row + 1) * r.data.cols), c.rowAlone.absTol) !== Infinity);
  }
  if (c.referenceSpectrum) check(`${c.name}: reference spectrum (AbsTol ${c.referenceAbsTol})`, worstDifference(fitted.referenceSpectrum, c.referenceSpectrum, c.referenceAbsTol) !== Infinity);
  if (c.reversed) {
    const rev = axis.slice().reverse();
    const refRow = flat(c.fit[0]).reverse();
    const reg = await pw.piecewiseSpectralRegistration(piecewiseOptions(c.options)).fit(data([refRow], "R", rev));
    const rr = await reg.register(data([flat(c.register[0]).reverse()], "O", rev));
    const back = Array.from(rr.data.X).reverse();
    check(`${c.name}: reversed axis gives the reversed spectrum (${fmt(maxAbsDiff(back, r.data.X))})`, worstDifference(back, r.data.X, c.reversed.absTol) !== Infinity);
    check(`${c.name}: the same displacements`, worstDifference(rr.displacements, r.displacements, c.reversed.absTol) !== Infinity);
    check(`${c.name}: reversed output axis, finite, within the support`,
      worstDifference(Array.from(reg.outputAxis).reverse(), fitted.outputAxis, 0) !== Infinity && back.every(Number.isFinite) &&
      Math.min(...reg.outputAxis) >= Math.min(...rev) + 0.9 && Math.max(...reg.outputAxis) <= Math.max(...rev) - 0.9);
    reg.dispose();
  }
  if (c.validRows) {
    check(`${c.name}: valid rows ${JSON.stringify(c.validRows)}`, JSON.stringify(r.validRows) === JSON.stringify(c.validRows), JSON.stringify(r.validRows));
    check(`${c.name}: first anchor ${c.firstAnchorStatus.join(", ")}`, JSON.stringify(r.anchorStatus.map((row) => row[0])) === JSON.stringify(c.firstAnchorStatus), JSON.stringify(r.anchorStatus));
    check(`${c.name}: unresolved rows are NaN, never imputed`, rows2(r.data).slice(c.nanRowsFrom).every((row) => row.every(Number.isNaN)));
    const cc = c.candidateCount;
    check(`${c.name}: two candidates for the ambiguous anchor`, r.candidatePositions[cc.row][cc.anchor].length === cc.count);
    const t = await outcome(() => fitted.transform(data(c.transformError.X, "M")));
    check(`${c.name}: transform raises ${c.transformError.error}`, hasId(t.error, c.transformError.error), errorText(t));
    const f = await outcome(() => pw.piecewiseSpectralRegistration(piecewiseOptions(c.options)).fit(data(c.fitError.X, "M")));
    check(`${c.name}: fit on it raises ${c.fitError.error}`, hasId(f.error, c.fitError.error), errorText(f));
  }
  if (c.status) check(`${c.name}: statuses ${JSON.stringify(c.status)}`, JSON.stringify(r.anchorStatus) === JSON.stringify(c.status), JSON.stringify(r.anchorStatus));
  if (c.observed) check(`${c.name}: trough observed at ${c.observed.value}`, r.observedPositions[0][c.observed.anchor] === c.observed.value, JSON.stringify(r.observedPositions));
  fitted.dispose();
}

// ------------------------------------------------------- kernel two-sample
console.log("\n  kernelTwoSampleTest");
const input = (v) => (Array.isArray(v) && Array.isArray(v[0]) ? v : v);
for (const c of patworks.kernel) {
  const r = await pw.kernelTwoSampleTest(input(c.reference), input(c.incoming), c.options);
  if (c.mmd2 !== undefined) {
    const d = Math.abs(r.mmd2 - c.mmd2);
    check(`${c.name}: MMD2 ${r.mmd2.toPrecision(12)} within ${c.absTol} (${fmt(d)})`, d <= c.absTol);
    track("kernel", d);
  }
  if (c.swapped) {
    const s = await pw.kernelTwoSampleTest(c.incoming, c.reference, c.options);
    check(`${c.name}: swapping the sets gives the same MMD2`, Math.abs(s.mmd2 - r.mmd2) <= c.absTol);
  }
  if (c.units) check(`${c.name}: units ${c.units}`, r.referenceUnits === c.units[0] && r.newUnits === c.units[1]);
  if (c.bandwidthMethod) check(`${c.name}: bandwidth method "${c.bandwidthMethod}"`, r.bandwidthMethod === c.bandwidthMethod, r.bandwidthMethod);
  if (c.pValueNull) check(`${c.name}: no p-value without permutations`, r.pValue === null && r.nullStatistics.length === 0);
  if (c.mmd2Above !== undefined) check(`${c.name}: MMD2 ${r.mmd2.toFixed(3)} > ${c.mmd2Above}, p ${r.pValue} <= ${c.pValueAtMost}`, r.mmd2 > c.mmd2Above && r.pValue <= c.pValueAtMost);
  if (c.pValueFromExtreme) check(`${c.name}: p = (extreme + 1) / ${c.pValueFromExtreme}`, r.pValue === (r.extremeCount + 1) / c.pValueFromExtreme);
  if (c.bandwidth !== undefined) check(`${c.name}: bandwidth ${r.bandwidth} = ${c.bandwidth}`, r.bandwidth === c.bandwidth);
  if (c.alternate) {
    const a = await pw.kernelTwoSampleTest(c.alternate.reference, c.alternate.incoming, c.options);
    check(`${c.name}: relabelled units, same bandwidth`, a.bandwidth === r.bandwidth);
  }
  if (c.repeatable) {
    const again = await pw.kernelTwoSampleTest(c.reference, c.incoming, c.options);
    check(`${c.name}: the same seed gives the same null statistics and p-value`, JSON.stringify(again.nullStatistics) === JSON.stringify(r.nullStatistics) && again.pValue === r.pValue);
  }
  if (c.finiteNull) check(`${c.name}: null statistics finite`, r.nullStatistics.every(Number.isFinite));
  if (c.sameAs) {
    const b = await pw.kernelTwoSampleTest(c.sameAs.reference, c.sameAs.incoming, c.sameAs.options);
    check(`${c.name}: specimen means equal the averaged spectra (MMD2, null within ${c.sameAs.absTol}, p)`,
      Math.abs(b.mmd2 - r.mmd2) <= c.sameAs.absTol && worstDifference(r.nullStatistics, b.nullStatistics, c.sameAs.absTol) !== Infinity && b.pValue === r.pValue);
    check(`${c.name}: scan counts ${JSON.stringify(c.scanCounts)}, unit "${c.unit}"`, JSON.stringify([r.referenceScanCounts, r.newScanCounts]) === JSON.stringify(c.scanCounts) && r.unit === c.unit);
  }
  if (c.pValue !== undefined) check(`${c.name}: p-value ${c.pValue}`, r.pValue === c.pValue, String(r.pValue));
  if (c.nullZeros) check(`${c.name}: ${c.nullZeros} zero null statistics`, r.nullStatistics.length === c.nullZeros && r.nullStatistics.every((v) => v === 0));
  if (c.second) {
    const s = await pw.kernelTwoSampleTest(c.second.reference, c.second.incoming, c.second.options);
    check(`${c.name}: duplicate-dominated bandwidth ${s.bandwidth} ("${s.bandwidthMethod}"), p ${s.pValue}`, s.bandwidth === c.second.bandwidth && s.bandwidthMethod === c.second.bandwidthMethod && s.pValue === c.second.pValue);
  }
}
for (const e of patworks.kernelErrors.cases) {
  const run = await outcome(() => pw.kernelTwoSampleTest(e.reference, e.incoming, e.options));
  check(`${JSON.stringify(e.options)}: ${e.error}`, hasId(run.error, e.error), errorText(run));
}

// ---------------------------------------------------------------- variogram
console.log("\n  variogram");
/** Gauss-Legendre (5 points) on each unit step: exact for the broken line and its integral. */
const gl = [[-0.906179845938664, 0.236926885056189], [-0.538469310105683, 0.478628670499366], [0, 0.568888888888889], [0.538469310105683, 0.478628670499366], [0.906179845938664, 0.236926885056189]];
const integrate = (f, a, b) => {
  let total = 0;
  for (let lo = a; lo < b - 1e-15; lo = Math.min(b, Math.floor(lo) + 1)) {
    const hi = Math.min(b, Math.floor(lo) + 1);
    const [m, h] = [(lo + hi) / 2, (hi - lo) / 2];
    total += gl.reduce((s, [x, w]) => s + w * h * f(m + h * x), 0);
  }
  return total;
};
const expectNumber = (what, actual, [value, absTol, relTol = 0]) => {
  const d = Math.abs(actual - value);
  check(`${what} ${actual} (${value})`, Number.isFinite(value) ? d <= absTol || d <= relTol * Math.abs(value) : Number.isNaN(actual));
};
for (const c of patworks.variogram) {
  if (c.matrix) {
    const both = await pw.variogram(c.matrix, c.options);
    const first = await pw.variogram(c.matrix.map((r) => r[0]), c.options);
    const second = await pw.variogram([c.matrix.map((r) => r[1])], c.options);
    const sameCols = (m, k, v) => worstDifference(m.map((row) => row[k]), v, c.columnsAbsTol) !== Infinity;
    check(`${c.name}: each column is one series; a row is a series`,
      ["V", "systematic", "stratified"].every((f) => sameCols(both[f], 0, first[f]) && sameCols(both[f], 1, second[f])) &&
      Math.abs(both.nugget[0] - first.nugget) <= c.columnsAbsTol && Math.abs(both.sill[1] - second.sill) <= c.columnsAbsTol && second.heterogeneity.length === 24);
    continue;
  }
  const r = await pw.variogram(c.series, c.options);
  const x = c.expect ?? {};
  for (const [field, spec] of Object.entries(x)) {
    if (["V", "stratified", "systematic", "heterogeneity"].includes(field)) {
      const d = worstDifference(r[field], spec[0], spec[1], spec[2] ?? 0);
      check(`${c.name}: ${field} (${fmt(d)})`, d !== Infinity);
      track("variogram", d);
    } else if (["sill", "nugget", "lotMean", "random"].includes(field)) expectNumber(`${c.name}: ${field}`, r[field], spec);
    else if (field === "range") expectNumber(`${c.name}: range`, r.range, spec);
    else if (field === "V1" || field === "V3") expectNumber(`${c.name}: ${field}`, r.V[field === "V1" ? 0 : 2], spec);
    else if (field === "rangeNaN") check(`${c.name}: range NaN`, Number.isNaN(r.range));
    else if (field === "randomIsSill") check(`${c.name}: Random = Sill`, r.random === r.sill);
    else if (field === "VLength") check(`${c.name}: ${spec} lags`, r.V.length === spec);
    else if (["lag", "numPairs", "distance"].includes(field)) check(`${c.name}: ${field}`, worstDifference(r[field], spec, 0) !== Infinity);
    else check(`${c.name}: ${field} = ${JSON.stringify(spec)}`, JSON.stringify(r[field]) === JSON.stringify(spec), JSON.stringify(r[field]));
  }
  for (const also of c.also ?? []) {
    const a = await pw.variogram(c.series, also.options);
    expectNumber(`${c.name} ${JSON.stringify(also.options)}: nugget`, a.nugget, also.expect.nugget);
    check(`${c.name}: NuggetLags ${also.expect.nuggetLags}`, a.nuggetLags === also.expect.nuggetLags);
  }
  if (c.scaled) {
    const scaled = await pw.variogram(c.series.map((v) => v * c.scaled.factor), c.options);
    const absolute = await pw.variogram(c.series, { relative: false });
    const absoluteScaled = await pw.variogram(c.series.map((v) => v * c.scaled.factor), { relative: false });
    check(`${c.name}: relative V scale invariant, absolute V scales by 9`,
      worstDifference(scaled.V, r.V, 0, c.scaled.relativeTol) !== Infinity && worstDifference(absoluteScaled.V, absolute.V.map((v) => 9 * v), 0, c.scaled.relativeTol) !== Infinity);
  }
  if (c.equalMass) {
    const equal = await pw.variogram(c.series, { mass: c.series.map(() => c.equalMass) });
    const plain = await pw.variogram(c.series);
    check(`${c.name}: equal masses change nothing; contributions sum to 0`, worstDifference(equal.V, plain.V, 1e-12) !== Infinity && Math.abs(r.heterogeneity.reduce((s, v) => s + v, 0)) <= 1e-12);
  }
  if (c.quadrature) {
    const nodes = [r.nugget, ...r.V];
    const V = (u) => {
      const k = Math.min(Math.floor(u), nodes.length - 2);
      return nodes[k] + (u - k) * (nodes[k + 1] - nodes[k]);
    };
    const S = (u) => integrate(V, 0, u);
    for (const j of c.quadrature.lags) {
      const wPrime = (2 / j ** 2) * integrate(S, 0, j);
      const systematic = (2 * S(j / 2)) / (j / 2) - wPrime;
      const ds = Math.abs(r.stratified[j - 1] - wPrime) / Math.abs(wPrime);
      const dy = Math.abs(r.systematic[j - 1] - systematic) / Math.abs(systematic);
      check(`${c.name}: lag ${j} matches numerical integration (relative ${fmt(ds)}, ${fmt(dy)}; RelTol 1e-5)`, ds <= c.quadrature.relTol && dy <= c.quadrature.relTol);
    }
  }
  if (c.full) {
    const full = await pw.variogram(c.series, { maxLag: c.full.maxLag });
    check(`${c.name}: MaxLag 11 keeps the first four lags, one pair at the last`, full.numPairs.at(-1) === c.full.lastPairs && worstDifference(full.V.slice(0, 4), r.V, c.full.absTol) !== Infinity);
    for (const e of c.errors) {
      const run = await outcome(() => pw.variogram(c.series, e));
      check(`${c.name}: MaxLag ${e.maxLag} raises ${c.error}`, hasId(run.error, c.error), errorText(run));
    }
  }
}
for (const e of patworks.variogramErrors.cases) {
  const run = await outcome(() => pw.variogram(e.series.map((v) => (v === null ? NaN : v)), e.options ?? {}));
  check(`${JSON.stringify(e.series)}${e.options ? " " + JSON.stringify(e.options) : ""}: ${e.error}`, hasId(run.error, e.error), errorText(run));
}

// --------------------------------------------------------------------- NAS
console.log("\n  fitNetAnalyteSignal / applyNetAnalyteSignal");
for (const c of patworks.nas) {
  const asData = (m, prefix) => (c.axis ? datasetOf(m, prefix, { axis: c.axis, unit: c.unit }) : m);
  const run = await outcome(() => pw.fitNetAnalyteSignal(asData(c.reference, "R"), asData(c.background, "B"), c.options));
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(run.error, c.error), errorText(run));
    continue;
  }
  if (run.error) {
    check(c.name, false, errorText(run));
    continue;
  }
  const m = run.value;
  for (const [field, [value, tol]] of Object.entries(c.model ?? {})) {
    const d = worstDifference(m[field], value, tol);
    check(`${c.name}: ${field} (${fmt(d)})`, d !== Infinity, JSON.stringify(m[field]));
    track("nas", d);
  }
  const a = c.apply;
  if (a) {
    const r = await pw.applyNetAnalyteSignal(m, asData(a.X, "X"), { returnNetSpectra: Boolean(a.returnNetSpectra) });
    const d = worstDifference(r.signal, a.signal[0], a.signal[1]);
    check(`${c.name}: signal ${JSON.stringify(r.signal)}`, d !== Infinity);
    track("nas", d);
    if (a.signalToErrorOverBlankRMS) check(`${c.name}: signal to error = signal / BlankRMS`, worstDifference(r.signalToError, r.signal.map((s) => s / m.blankRMS), a.signalToErrorOverBlankRMS) !== Infinity);
    if (a.netSpectra) check(`${c.name}: net spectra`, worstDifference(r.netSpectra, a.netSpectra[0], a.netSpectra[1]) !== Infinity, JSON.stringify(r.netSpectra));
    if (a.signalToErrorNaN) check(`${c.name}: SignalToError NaN, status "${r.signalToErrorStatus}" not available`, r.signalToError.every(Number.isNaN) && r.signalToErrorStatus !== a.statusNot);
  }
  if (c.wrongAxis) {
    const r = await outcome(() => pw.applyNetAnalyteSignal(m, datasetOf(c.wrongAxis.X, "X", { axis: c.wrongAxis.axis, unit: c.unit })));
    check(`${c.name}: another axis raises ${c.wrongAxis.error}`, hasId(r.error, c.wrongAxis.error), errorText(r));
  }
}

// ------------------------------------------------------- metadata functions
console.log("\n  MetadataFunctionTransformer / checkMetadataFunction");
const md = patworks.metadata;
const matrix = (m) => ({ X: Float64Array.from(flat(m)), rows: m.length, cols: m[0].length });
for (const h of md.helpers.cases) {
  const out = pw.metadataFunction({ func: h.func, metadataFields: h.key }).fitTransform(matrix([[1, 2, 3], [4, 5, 6]]), { metadata: { [h.key]: h.value } });
  check(`predefined ${h.func} with field "${h.key}"`, worstDifference(out.X, h.expected, 1e-12) !== Infinity, JSON.stringify(Array.from(out.X)));
}
{
  const out = pw.metadataFunction({ func: pw.addOffset, metadataFields: "offset" }).fitTransform(matrix([[1, 2]]), { metadata: { offset: 3 } });
  check("the pw.addOffset function itself is the builtin helper", worstDifference(out.X, [4, 5], 1e-12) !== Infinity);
  const custom = pw.metadataFunction({ func: (x, m) => pw.addOffset(x, m.offset + 100 * ("ignored" in m)), metadataFields: "offset" }).fitTransform(matrix([[1, 2]]), { metadata: { offset: 2, ignored: 7 } });
  check("a custom function receives only the declared fields", worstDifference(custom.X, [3, 4], 1e-12) !== Infinity);
  let called = 0;
  const fitted = pw.metadataFunction({ func: () => { called++; throw new Error("test:FunctionExecuted"); } }).fit(matrix([[1, 2]]));
  const r = await outcome(() => fitted.transform(matrix([[1, 2]])));
  check("fit does not call the function; transform does", called === 1 && r.error?.message === "test:FunctionExecuted");
  const missing = pw.metadataFunction({ func: "addOffset", metadataFields: "offset" }).fit(matrix([[1, 2]]));
  const m1 = await outcome(() => missing.transform(matrix([[1, 2]]), { metadata: { Offset: 3 } }));
  check("a missing requested field: patworks:adaptation:MissingMetadata", hasId(m1.error, "patworks:adaptation:MissingMetadata"), errorText(m1));
  for (const [what, options, id] of [
    ["subtractReference declared with the wrong field", { func: "subtractReference", metadataFields: "offset" }, "patworks:adaptation:FunctionSignature"],
    ["duplicate metadata names", { func: "addOffset", metadataFields: ["offset", "offset"] }, "patworks:adaptation:MetadataNames"],
    ["the reserved name X", { func: (x, m) => x, metadataFields: "X" }, "patworks:adaptation:MetadataNames"],
    ["a function of three inputs", { func: (x, m, z) => x }, "patworks:adaptation:FunctionSignature"],
    ["a string that is not a helper (never evaluated)", { func: "x => x" }, "patworks:adaptation:InvalidFunction"],
  ]) {
    const e = await outcome(() => pw.metadataFunction(options).fit(matrix([[1, 2]])));
    check(`${what}: ${id}`, hasId(e.error, id), errorText(e));
  }
  const raw = { arbitrary: ["a", "b"] };
  const rawFitted = pw.metadataFunction({ func: (x) => x, validate: false }).fit(raw);
  check("validate false passes raw input through, width unchecked", rawFitted.transform(raw) === raw && rawFitted.numFeaturesIn === 0 && worstDifference(rawFitted.transform(matrix([[1, NaN, 3]])).X, [1, NaN, 3], 0) !== Infinity);
  const firstColumn = (x) => ({ X: Float64Array.from({ length: x.rows }, (_, i) => x.X[i * x.cols]), rows: x.rows, cols: 1 });
  const ordinary = pw.metadataFunction({ func: firstColumn }).fitTransform(matrix([[1, 2], [3, 4]]));
  check("the transformer does not check the function's output", ordinary.cols === 1 && worstDifference(ordinary.X, [1, 3], 1e-12) !== Infinity);
  let count = 0;
  const once = pw.checkMetadataFunction((x) => { count++; return x; }, matrix([[1, 2]]));
  check("checkMetadataFunction runs the function once", count === 1 && worstDifference(once.X, [1, 2], 1e-12) !== Infinity);
  const narrow = await outcome(() => pw.checkMetadataFunction(firstColumn, matrix([[1, 2], [3, 4]])));
  check("checkMetadataFunction enforces the feature count: OutputContract", hasId(narrow.error, "patworks:adaptation:OutputContract"), errorText(narrow));
  const allowed = pw.checkMetadataFunction(firstColumn, matrix([[1, 2], [3, 4]]), { preserveFeatures: false });
  check("preserveFeatures false allows a changed width", worstDifference(allowed.X, [1, 3], 1e-12) !== Infinity);
  const nan = await outcome(() => pw.checkMetadataFunction((x) => ({ ...x, X: x.X.map(() => NaN) }), matrix([[1, 2]])));
  check("non-finite output: OutputContract", hasId(nan.error, "patworks:adaptation:OutputContract"), errorText(nan));
}
// The chemotools reference cases, with JavaScript counterparts of the MATLAB callables.
const callables = {
  identity: (x) => x,
  reserved_X: (x) => x,
  reserved_y: (x) => x,
  array_metadata: (x, s) => pw.scaleByFactor(pw.subtractReference(x, s.reference), s.factor),
  execute_once: (x) => pw.addOffset(x, 1),
  feature_change_allowed: (x) => Array.from({ length: x.rows }, (_, i) => [x.X[i * x.cols]]),
  feature_change_rejected: (x) => Array.from({ length: x.rows }, (_, i) => [x.X[i * x.cols]]),
  row_change_rejected: (x) => [Array.from(x.X.subarray(0, x.cols))],
  nan_output: (x) => ({ ...x, X: x.X.map(() => NaN) }),
  inf_output: (x) => ({ ...x, X: x.X.map(() => Infinity) }),
  complex_output: (x) => x.X.length && [[{ re: 1, im: 1 }]],
  non_numeric_output: (x) => Array.from({ length: x.rows }, () => Array(x.cols).fill("text")),
  callable_error: () => {
    throw Object.assign(new Error("metadata callable sentinel"), { id: "patworks:test:MetadataCallable" });
  },
};
for (const c of md.validation.cases) {
  let calls = 0;
  const base = callables[c.name];
  // Arity as the MATLAB callable is used: (X, metadata) when the case has metadata.
  const func = Object.keys(c.metadata).length ? (x, s) => (calls++, base(x, s)) : (x) => (calls++, base(x));
  const run = await outcome(() => pw.checkMetadataFunction(func, matrix(c.X), { metadata: c.metadata, preserveFeatures: c.preserveFeatures }));
  const statusOk = c.status === "success" ? !run.error && worstDifference(run.value.X, c.output, md.validation.absTol) !== Infinity : Boolean(run.error);
  const idOk = c.status === "success" || (c.name === "callable_error" ? run.error?.message === "metadata callable sentinel" : hasId(run.error, c.error));
  check(`chemotools ${c.name}: ${c.status}${c.error ? ` (${c.error})` : ""}, ${c.calls} call(s)`, statusOk && idOk && calls === c.calls, `${errorText(run)}; ${calls} calls`);
}

// ------------------------------------------------------- replayReferenceRun
console.log("\n  replayReferenceRun");
{
  const dated = (c, rows, fields) => {
    if (!c.expect.clock) return rows;
    const base = Date.parse(c.expect.clock.dates);
    const unit = c.expect.clock.unitSeconds * 1000;
    return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, fields.includes(k) && typeof v === "number" ? new Date(base + v * unit) : v])));
  };
  const runOf = (c, over = {}) => {
    const scans = dated(c, over.scans ?? c.scans, ["ScanTime"]);
    const assays = dated(c, over.assays ?? c.assays, ["SampleTime", "AvailableTime"]);
    return outcome(() => pw.replayReferenceRun(over.X ?? c.X, scans, c.library, c.initial, assays, over.options ?? c.options));
  };
  const near = (what, actual, [expected, tol]) => {
    const d = worstDifference(actual, expected, tol);
    check(`${what} (${fmt(d)}, AbsTol ${tol})`, d !== Infinity, JSON.stringify(actual));
    track("replayReferenceRun", d);
  };
  const same = (what, actual, expected) => check(`${what}: ${JSON.stringify(actual)}`, JSON.stringify(actual) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}`);
  for (const c of patworks.referenceRun) {
    const e = c.expect;
    const run = await runOf(c);
    if (run.error) {
      check(c.name, false, errorText(run));
      continue;
    }
    const r = run.value;
    const of = (analyte) => r.predictions.filter((p) => p.analyte === analyte);
    const g = of("G");
    const calibrationOf = (analyte, row) => {
      const p = of(analyte)[row];
      return r.calibrations.find((k) => k.analyte === analyte && k.version === p.version);
    };
    const n = c.name;
    if (e.gScore) near(`${n}: G ComponentScore = 0.1 ScanTime`, g.map((p) => p.componentScore), e.gScore);
    if (e.gVersion) same(`${n}: G Version`, g.map((p) => p.version), e.gVersion);
    if (e.gPrediction) near(`${n}: G Prediction`, g.map((p) => p.prediction), e.gPrediction);
    if (e.traceReference) same(`${n}: reference of row ${e.traceRow}`, [g[e.traceRow].referenceScanId, g[e.traceRow].referenceTime], e.traceReference);
    if (e.traceSlope) {
      const k = calibrationOf("G", e.traceRow);
      near(`${n}: slope of the version at row ${e.traceRow}`, k.slope, e.traceSlope);
      near(`${n}: intercept of the version at row ${e.traceRow}`, k.intercept, e.traceIntercept);
    }
    if (e.traceMatchedTimes) {
      const ids = calibrationOf("G", e.traceRow).assayIds;
      same(`${n}: the version's assays`, ids, e.traceAssays);
      same(`${n}: their matched scan times`, ids.map((id) => r.assays.find((a) => a.AssayID === id).matchedScanTime), e.traceMatchedTimes);
    }
    if (e.lAssays) same(`${n}: L at row ${e.traceRow} has no assays`, calibrationOf("L", e.traceRow).assayIds, e.lAssays);
    if (e.firstEligible) {
      same(`${n}: FirstEligibleRow of assay ${e.firstEligible[0]} (0-based)`, r.assays[e.firstEligible[0]].firstEligibleRow, e.firstEligible[1]);
      same(`${n}: FirstScanTime of version 1`, r.calibrations.find((k) => k.analyte === "G" && k.version === 1)?.firstScanTime, e.version1Time);
    }
    if (e.sameRows) {
      const short = await runOf(c, { X: e.shortX, scans: e.shortScans, assays: e.shortAssays });
      const key = (rows) => JSON.stringify(rows.filter((p) => p.scanRow < e.sameRows));
      check(`${n}: the first ${e.sameRows} predictions do not depend on later scans or values`, !short.error && key(r.predictions) === key(short.value.predictions), errorText(short));
    }
    if (e.traceVersions) {
      const p = g[e.traceRow];
      const versions = [...new Set(g.slice(p.windowStartRow, e.traceRow + 1).map((q) => q.version))];
      same(`${n}: versions in the window of row ${e.traceRow}`, versions, e.traceVersions);
      same(`${n}: assays of the version at row ${e.traceRow}`, calibrationOf("G", e.traceRow).assayIds, e.traceAssays);
    }
    if (e.contributors) {
      const p = g[e.traceRow];
      const rows = g.slice(p.windowStartRow, e.traceRow + 1);
      same(`${n}: contributors of row ${e.traceRow}`, rows.map((q) => q.scanId), e.contributors);
      if (e.contributorVersions) same(`${n}: their versions`, rows.map((q) => q.version), e.contributorVersions);
      if (e.weights) {
        near(`${n}: endpoint weights`, r.endpointWeights, e.weights);
        near(`${n}: prediction = weights' raw`, p.prediction, [rows.reduce((s, q, k) => s + r.endpointWeights[k] * q.rawPrediction, 0), e.weightedPrediction]);
      }
      if (e.predictionIsRaw) check(`${n}: the restarted prediction is the raw one`, p.prediction === p.rawPrediction);
    }
    if (e.unscoredRow !== undefined) check(`${n}: row ${e.unscoredRow} is not scored ("${g[e.unscoredRow].status}") and has no prediction`, g[e.unscoredRow].status !== "scored" && Number.isNaN(g[e.unscoredRow].prediction));
    if (e.assayStatus) same(`${n}: assay statuses`, r.assays.map((a) => a.status), e.assayStatus);
    if (e.calibrationVersions) same(`${n}: calibration versions`, r.calibrations.map((k) => k.version), e.calibrationVersions);
    if (e.updates !== undefined) same(`${n}: updates`, r.updates.length, e.updates);
    if (e.traceMatchedIds) {
      const ids = calibrationOf("G", e.traceRow).assayIds;
      const rows = ids.map((id) => r.assays.find((a) => a.AssayID === id));
      same(`${n}: matched scans`, rows.map((a) => a.matchedScanId), e.traceMatchedIds);
      const hours = (d) => (d.getTime() - Date.parse(e.clock.dates)) / 3600000;
      same(`${n}: sample times kept (Dates, hours)`, rows.map((a) => hours(a.SampleTime)), e.traceSampleHours);
      same(`${n}: matched scan times (Dates, hours)`, rows.map((a) => hours(a.matchedScanTime)), e.traceMatchedHours);
      same(`${n}: the third assay`, r.assays[2].status, e.assayStatus3);
    }
    if (e.gStatus3) {
      same(`${n}: G statuses of rows 0-2`, g.slice(0, 3).map((p) => p.status), e.gStatus3);
      check(`${n}: no reference before it`, g.slice(0, 2).every((p) => p.referenceScanId === null && p.referenceTime === null));
      near(`${n}: RawPrediction of row 2`, g[2].rawPrediction, e.gRaw2);
      check(`${n}: Prediction of row 5 NaN`, Number.isNaN(g[5].prediction));
      same(`${n}: InvalidChannels of scan 5 (0-based)`, r.scans[5].invalidChannels, e.invalidChannels5);
      same(`${n}: first assay`, r.assays[0].status, e.assayStatus1);
    }
    if (e.gValues) {
      const values = (analyte) => calibrationOf(analyte, e.traceRow).assayIds.map((id) => r.assays.find((a) => a.AssayID === id && a.Analyte === analyte).Value);
      same(`${n}: G assays' values`, values("G"), e.gValues);
      same(`${n}: L assays' values`, values("L"), e.lValues);
      same(`${n}: L calibration component (0-based)`, calibrationOf("L", e.traceRow).component, e.lComponent);
    }
    if (e.referenceTime0Missing) {
      check(`${n}: scan 0 has no reference time`, r.scans[0].referenceTime === null);
      same(`${n}: reference time of scan 1`, r.scans[1].referenceTime, e.referenceTime1);
      check(`${n}: scans 1-7 scored`, r.scans.slice(1).every((s) => s.status === e.scanStatusFrom1));
      same(`${n}: matched scan times`, r.assays.map((a) => a.matchedScanTime), e.matchedTimes);
    }
    if (e.lastUpdate) same(`${n}: last update`, [r.updates.at(-1).status, r.updates.at(-1).activeVersion], e.lastUpdate);
    if (e.basis) same(`${n}: grid basis`, r.grid.basis, e.basis);
    if (e.scores) near(`${n}: component scores`, r.componentScores, e.scores);
    if (e.scanStatus3) {
      same(`${n}: scan 3`, r.scans[3].status, e.scanStatus3);
      near(`${n}: scores of scan 3`, r.componentScores[3], e.score3);
    }
    for (const bad of [e.error, ...(e.errors ?? [])].filter(Boolean)) {
      const r2 = await runOf(c, { assays: bad.assays, scans: bad.scans, options: bad.options });
      check(`${n}: raises ${bad.id}`, hasId(r2.error, bad.id), errorText(r2));
    }
  }
  // The skipped LOESS windows are refused, not approximated.
  const c = patworks.referenceRun.find((k) => k.name.startsWith("scoresAreExactWhenBandsSlopeBeyondTheCrop"));
  const loess = await outcome(() => pw.replayReferenceRun(c.X, c.scans, c.library, c.initial, [], { ...c.options, spectralWindow: 3 }));
  check("SpectralWindow 3 (smoothdata LOESS) is refused: UNSUPPORTED_OPTION", loess.error?.code === "UNSUPPORTED_OPTION", errorText(loess));
  const even = await outcome(() => pw.replayReferenceRun(c.X, c.scans, c.library, c.initial, [], { predictionWindow: 2 }));
  check("an even PredictionWindow: patworks:monitoring:RunWindow", hasId(even.error, "patworks:monitoring:RunWindow"), errorText(even));
  const direct = await outcome(() => pw.replayReferenceRun(c.X, c.scans, c.library, c.initial, [], { ...c.options, spectralMethod: "direct", spectralWindow: 3 }));
  check("direct with SpectralWindow 3: patworks:monitoring:RunPreprocessing", hasId(direct.error, "patworks:monitoring:RunPreprocessing"), errorText(direct));
  const rank = await outcome(() => pw.replayReferenceRun(c.X, c.scans, [c.library[0], c.library[0]], c.initial, [], { ...c.options, spectralMethod: "direct" }));
  check("a dependent library: patworks:regression:RankDeficientSpectra", hasId(rank.error, "patworks:regression:RankDeficientSpectra"), errorText(rank));
  const rows = await outcome(() => pw.replayReferenceRun(c.X.slice(1), c.scans, c.library, c.initial, [], c.options));
  check("one intensity row per scan: patworks:monitoring:RunScans", hasId(rows.error, "patworks:monitoring:RunScans"), errorText(rows));
  const cols = await outcome(() => pw.replayReferenceRun(c.X, c.scans.map(({ ScanID }) => ({ ScanID })), c.library, c.initial, [], c.options));
  check("scans without ScanTime: patworks:monitoring:RunColumns", hasId(cols.error, "patworks:monitoring:RunColumns"), errorText(cols));
}

console.log(`\n    worst |difference| vs PATworks: ${Object.entries(worst).map(([k, v]) => `${k} ${fmt(v)}`).join(", ")}`);
console.log(`    skipped: ${patworks.skipped.map((s) => s.case).join("; ")}\n`);

// =============================================================== 2. independent reference
console.log(`independent reference (${reference.script}; NumPy ${reference.numpy})`);
const T = reference.transfer;
const tAxis = flat(T.axis);
const pair = (set, prefix, which) => datasetOf(T.data[set][which], prefix, { axis: tAxis, y: T.data[set].y });
const std1 = pair("transfer", "S", "Xp");
const std2 = pair("transfer", "S", "Xs");
const test1 = pair("test", "T", "Xp");
const test2 = pair("test", "T", "Xs");
const cal1 = pair("calibration", "C", "Xp");
const new2 = pair("newCondition", "N", "Xs");
const tol = T.tolerances;
const fitted = {
  top: await pw.transferOrthogonalProjection(T.topDifferences.options).fit({ primary: std1, secondary: std2 }),
  topMeans: await pw.transferOrthogonalProjection(T.topMeans.options).fit({ primary: std1, secondary: std2 }),
  dop: await pw.dynamicOrthogonalProjection(T.dop.options).fit({ primary: cal1, secondary: new2 }),
  dop3: await pw.dynamicOrthogonalProjection(T.dopSilverman.options).fit({ primary: cal1, secondary: new2 }),
  cca: await pw.canonicalCorrelationTransfer(T.cca.options).fit({ primary: std1, secondary: std2 }),
  cca2: await pw.canonicalCorrelationTransfer(T.cca2.options).fit({ primary: datasetOf(T.cca2.primary, "P"), secondary: datasetOf(T.cca2.secondary, "P") }),
};
for (const [name, expected, primaryExpected] of [
  ["top", T.topDifferences.testSecondary, T.topDifferences.testPrimary],
  ["topMeans", T.topMeans.testSecondary],
  ["dop", T.dop.testSecondary, T.dop.testPrimary],
  ["dop3", T.dopSilverman.testSecondary],
  ["cca", T.cca.testSecondary],
  ["cca2", T.cca2.testSecondary],
]) {
  const out = await fitted[name].transform(name === "cca2" ? datasetOf(T.cca2.test, "Q") : test2);
  let d = worstDifference(out.X, expected, tol.transform);
  if (primaryExpected) d = Math.max(d, worstDifference((await fitted[name].transform(test1)).X, primaryExpected, tol.transform));
  check(`${name}: test spectra within ${tol.transform} (${fmt(d)})`, d !== Infinity);
  track("reference transfer", d);
}
check("TOP and DOP singular values", worstDifference(fitted.top.details.singularValues, T.topDifferences.singularValues, tol.singularValues, 1e-12) !== Infinity && worstDifference(fitted.dop.details.singularValues, T.dop.singularValues, tol.singularValues, 1e-12) !== Infinity);
check("DOP virtual standards (Nadaraya-Watson averages)", worstDifference(fitted.dop.details.virtualStandards, T.dop.virtualStandards, tol.virtualStandards) !== Infinity);
check(`DOP Silverman kernel scale ${fitted.dop3.details.effectiveKernelScale}`, Math.abs(fitted.dop3.details.effectiveKernelScale - T.dopSilverman.kernelScale) <= tol.kernelScale * T.dopSilverman.kernelScale);
check("CCA canonical correlations", worstDifference(fitted.cca.details.canonicalCorrelations, T.cca.canonicalCorrelations, 1e-10) !== Infinity && worstDifference(fitted.cca2.details.canonicalCorrelations, T.cca2.canonicalCorrelations, 1e-10) !== Infinity);
// PATworks' assertions on pairedInstruments (AdvancedTransferTest), on the NumPy draw.
{
  const P = fitted.top.details.xLoadings;
  const K = P[0].length;
  const ptp = Array.from({ length: K }, (_, a) => Array.from({ length: K }, (_, b) => P.reduce((s, row) => s + row[a] * row[b], 0)));
  const Y = await fitted.top.transform(test2);
  const YP = rows2(Y).map((row) => Array.from({ length: K }, (_, a) => row.reduce((s, v, j) => s + v * P[j][a], 0)));
  const again = await fitted.top.transform(Y);
  check(`TOP: P is 120 x 5, P'P = I, idempotent, X P = 0 (1e-12)`, P.length === 120 && K === 5 && worstDifference(ptp, ptp.map((r, a) => r.map((_, b) => (a === b ? 1 : 0))), 1e-12) !== Infinity && worstDifference(again.X, Y.X, 1e-12) !== Infinity && Math.max(...YP.flat().map(Math.abs)) < 1e-12);
  const sv = fitted.top.details.singularValues;
  check("TOP: singular values descending", sv.every((v, k) => k === 0 || v <= sv[k - 1]));
  const D = datasetOf(rows2(std1).map((row, i) => row.map((v, j) => v - std2.X[i * std2.cols + j])), "D", { axis: tAxis });
  const residual = Math.hypot(...(await fitted.top.transform(D)).X);
  const all = flat(T.topDifferences.allSingularValues);
  const discarded = Math.hypot(...all.slice(5));
  check(`TOP: |transform(differences)| = |discarded singular values| (Eckart-Young; ${fmt(Math.abs(residual - discarded) / discarded)} relative, RelTol 1e-8)`, Math.abs(residual - discarded) <= 1e-8 * discarded);
  const Pd = fitted.dop.details.xLoadings;
  const kd = Pd[0].length;
  const ptpd = Array.from({ length: kd }, (_, a) => Array.from({ length: kd }, (_, b) => Pd.reduce((s, row) => s + row[a] * row[b], 0)));
  const Yd = await fitted.dop.transform(test2);
  check("DOP: P'P = I, idempotent (1e-12)", worstDifference(ptpd, ptpd.map((r, a) => r.map((_, b) => (a === b ? 1 : 0))), 1e-12) !== Infinity && worstDifference((await fitted.dop.transform(Yd)).X, Yd.X, 1e-12) !== Infinity);
  check(`DOP: kernel scale 0.03 kept exactly`, fitted.dop.details.effectiveKernelScale === 0.03);
  {
    const limited = await pw.canonicalCorrelationTransfer({ numComponents: 5, numCanonical: 2 }).fit({ primary: std1, secondary: std2 });
    check("CCA NumCanonical 2: Weights 120 x 2, Loadings 2 x 120, two correlations", limited.details.weights.length === 120 && limited.details.weights[0].length === 2 && limited.details.loadings.length === 2 && limited.details.canonicalCorrelations.length === 2);
    limited.dispose();
  }
  // correctionReducesSpectralDifferenceAndRMSEP: half the raw difference and RMSEP.
  const rms = (a, b) => Math.sqrt(Array.from(a, (v, k) => (v - b[k]) ** 2).reduce((s, v) => s + v, 0) / a.length);
  const primaryModel = await pw.pipeline(pw.pls({ components: 5 })).fit(cal1);
  const rmsep = async (model, data) => {
    const p = (await model.predict(data)).values;
    return Math.sqrt(p.reduce((s, v, i) => s + (v - test2.y[i]) ** 2, 0) / p.length);
  };
  const rawDifference = rms(test2.X, test1.X);
  const rawRmsep = await rmsep(primaryModel, test2);
  for (const name of ["top", "dop", "cca"]) {
    const f = fitted[name];
    const secondary = await f.transform(test2);
    const projection = name !== "cca";
    const primary = projection ? await f.transform(test1) : test1;
    const model = projection ? await pw.pipeline(pw.pls({ components: 5 })).fit(await f.transform(cal1)) : primaryModel;
    const diff = rms(secondary.X, primary.X);
    const e = await rmsep(model, secondary);
    check(`${name}: spectral difference ${diff.toExponential(2)} < 0.5 x ${rawDifference.toExponential(2)}, RMSEP ${e.toFixed(4)} < 0.5 x ${rawRmsep.toFixed(4)}`, diff < 0.5 * rawDifference && e < 0.5 * rawRmsep);
    if (projection) {
      const via = await f.withModel(model).predict(test2);
      const direct = await model.predict(secondary);
      check(`${name}: withModel(model) maps then predicts`, via.values.every((v, i) => Object.is(v, direct.values[i])));
    }
  }
}
// LSS
{
  const L = reference.lss;
  const lss = await pw.loadingSpaceStandardization(L.options).fit(datasetOf(L.design, "D"), { sampleIds: L.sampleIds, temperature: L.temperature.map(num) });
  const out = await lss.transform(datasetOf(L.X, "X"), { temperature: L.testTemperature.map(num) });
  const d = worstDifference(out.X, L.expected, L.tolerance);
  check(`LSS: designed-set model of drifting bands within ${L.tolerance} (${fmt(d)})`, d !== Infinity);
  track("reference LSS", d);
  check("LSS: levels and singular values of the level-averaged design", worstDifference(lss.temperatureLevels, L.levels, 0) !== Infinity && worstDifference(lss.singularValues, L.singularValues, 1e-12, 1e-10) !== Infinity);
  check("LSS: reference loadings (up to the sign of each factor)", worstDifference(lss.referenceLoadings.map((r) => r.map(Math.abs)), flat(L.referenceLoadings).map(Math.abs), 1e-9) !== Infinity);
  lss.dispose();
}
// Registration
{
  const R = reference.registration.spectral;
  const axis = flat(R.axis);
  const reg = await pw.spectralRegistration(R.options).fit(datasetOf(R.fit, "R", { axis }));
  const r = await reg.register(datasetOf(R.register, "O", { axis }));
  const ds = maxAbsDiff(r.shifts, R.shifts);
  const da = maxAbsDiff(r.data.X, R.aligned);
  check(`spectral registration: shifts within ${R.shiftTolerance} of SciPy's bounded Brent (${fmt(ds)}), aligned within ${R.alignedTolerance} (${fmt(da)})`, ds <= R.shiftTolerance && da <= R.alignedTolerance);
  check(`spectral registration: true shifts ${flat(R.trueShifts).join(", ")} recovered within 0.05`, worstDifference(r.shifts, R.trueShifts, 0.05) !== Infinity, r.shifts.join(", "));
  check("spectral registration: output axis", worstDifference(r.outputAxis, R.outputAxis, 0) !== Infinity);
  track("reference registration", ds);
  reg.dispose();
  const Q = reference.registration.piecewise;
  const qAxis = flat(Q.axis);
  const pr = await pw.piecewiseSpectralRegistration(Q.options).fit(datasetOf(Q.fit, "R", { axis: qAxis }));
  const q = await pr.register(datasetOf(Q.register, "O", { axis: qAxis }));
  const dp = Math.max(maxAbsDiff(pr.referencePositions, Q.referencePositions), maxAbsDiff(q.observedPositions, Q.observedPositions));
  const dq = maxAbsDiff(q.data.X, Q.aligned);
  check(`piecewise registration: anchor positions (find_peaks + polyfit vertex) within ${Q.tolerance} (${fmt(dp)}), aligned (${fmt(dq)})`, dp <= Q.tolerance && dq <= Q.tolerance);
  check("piecewise registration: true displacements within 0.02", worstDifference(q.displacements, Q.trueDisplacements, 0.02) !== Infinity, JSON.stringify(q.displacements));
  track("reference registration", Math.max(dp, dq));
  pr.dispose();
}
// Steps that the engine's own loops do not take, before a model with components: the cross-validation has its curve.
{
  const data = beer.window(1100, 1800).role("calibration");
  const folds = { method: "venetian", folds: 5 };
  const same = (a, b) => a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));
  const lowest = (values) => values.indexOf(Math.min(...values)) + 1;
  const rmse = (values) => Math.sqrt(Array.from(values, (v, i) => (v - data.y[i]) ** 2).reduce((a, b) => a + b) / data.rows);
  for (const [name, step, model = pw.pls] of [
    ["spectralRegistration(), pls()", pw.spectralRegistration({ maxShift: 6 })],
    ["spectralRegistration(), pcr()", pw.spectralRegistration({ maxShift: 6 }), pw.pcr],
    ["interpolateAxisStep(), pls()", pw.interpolateAxisStep({ commonXAxis: [1200, 1300, 1400, 1500, 1600] })],
    ["robustPca(), pls()", pw.robustPca({ numComponents: 4 })],
    ["sparsePca(), pcr()", pw.sparsePca({ numComponents: 4 }), pw.pcr],
  ]) {
    const cv = await pw.crossValidate(pw.pipeline(step, model({ components: 3 })), data, folds);
    // By hand: a fit with each count in every fold, and on all rows.
    const byHand = [];
    const fits = [];
    for (let components = 1; components <= 3; components++) {
      const template = pw.pipeline(step, model({ components }));
      const held = new Float64Array(data.rows);
      for (let k = 0; k < 5; k++) {
        const rows = (own) => data.select(data.ids.filter((_, i) => (cv.foldIds[i] === k) === own));
        const fitted = await template.fit(rows(false));
        const { ids, values } = await fitted.predict(rows(true));
        ids.forEach((id, j) => (held[data.ids.indexOf(id)] = values[j]));
        fitted.dispose();
      }
      byHand.push(held);
      const fitted = await template.fit(data);
      fits.push(rmse((await fitted.predict(data)).values));
      fitted.dispose();
    }
    check(`${name}: crossValidate() has the predictions with every count, bit for bit those of a fit with it`, cv.outOfFold?.length === 3 && cv.outOfFold.every((values, a) => same(values, byHand[a])) && same(cv.predictions.values, byHand[2]));
    check("... rmsecv, rmsec and bestComponents of them, and rmse as before", cv.rmsecv !== null && same(cv.rmsecv, byHand.map(rmse)) && same(cv.rmsec, fits) && cv.bestComponents === lowest(byHand.map(rmse)) && cv.rmse === rmse(byHand[2]));
    check("... and no note that a curve is missing", !("curveNote" in cv), String(cv.curveNote));
  }
  const template = pw.pipeline(pw.spectralRegistration({ maxShift: 6 }), pw.pls({ components: 3 }));
  const scored = await pw.crossValidate(template, data, { ...folds, scoring: "mae" });
  const maes = scored.outOfFold?.map((values) => Array.from(values, (v, i) => Math.abs(v - data.y[i])).reduce((a, b) => a + b) / data.rows);
  check("... another scoring has its value for every count, and chooses by them", worstDifference(scored.scores ?? [], maes ?? [0], 1e-13) !== Infinity && scored.bestComponents === lowest(maes));
}
// Variogram
{
  const V = reference.variogram;
  const r = await pw.variogram(V.series, V.options);
  const dV = worstDifference(r.V, V.V, V.tolerance.V, 1e-12);
  const dI = Math.max(worstDifference(r.systematic, V.systematic, V.tolerance.integrals), worstDifference(r.stratified, V.stratified, V.tolerance.integrals));
  check(`variogram: V of three mass-weighted series (${fmt(dV)}), nugget, sill, range`, dV !== Infinity && worstDifference(r.nugget, V.nugget, 1e-13) !== Infinity && worstDifference(r.sill, V.sill, 1e-14, 1e-12) !== Infinity && JSON.stringify(r.range.map((v) => (Number.isNaN(v) ? null : v))) === JSON.stringify(V.range) && JSON.stringify(r.nuggetTruncated) === JSON.stringify(V.nuggetTruncated));
  check(`variogram: systematic and stratified error variances match nested quadrature within ${V.tolerance.integrals} (${fmt(dI)})`, dI !== Infinity);
  track("reference variogram", Math.max(dV, dI));
}
// Kernel test
{
  const K = reference.kernel;
  for (const c of K.cases) {
    const r = await pw.kernelTwoSampleTest(c.reference, c.incoming, c.options);
    const d = Math.max(Math.abs(r.mmd2 - c.mmd2), Math.abs(r.bandwidth - c.bandwidth) / c.bandwidth, maxAbsDiff(r.nullStatistics, c.nullStatistics));
    check(`kernel test (${c.name}): MMD2 ${r.mmd2.toFixed(6)}, bandwidth, null statistics within ${K.tolerance} (${fmt(d)}); p ${r.pValue} = ${c.pValue}`, d <= K.tolerance && r.pValue === c.pValue);
    track("reference kernel", d);
  }
}
// NAS
{
  const N = reference.nas;
  const m = await pw.fitNetAnalyteSignal(N.reference, N.background, { evaluationBlanks: N.blanks });
  const r = await pw.applyNetAnalyteSignal(m, N.future);
  const d = Math.max(maxAbsDiff(r.signal, N.signal), maxAbsDiff(r.signalToError, N.signalToError));
  check(`NAS: signal and SignalToError vs the pinv projector within ${N.tolerance} (${fmt(d)}), background rank ${m.backgroundRank}`, d <= N.tolerance && m.backgroundRank === N.backgroundRank);
  const alone = await pw.applyNetAnalyteSignal(m, [N.future[2]]);
  check("NAS: one spectrum alone gives its signal (1e-13)", Math.abs(alone.signal[0] - r.signal[2]) <= 1e-13 && r.netSpectra === null);
  track("reference NAS", d);
}
// Reference run
{
  const R = reference.referenceRun;
  const tol = R.tolerances;
  for (const [method, want] of Object.entries(R.runs)) {
    const r = await pw.replayReferenceRun(R.X, R.scans, R.library, R.initial, R.assays, { ...R.options, libraryVariables: R.variables, spectralMethod: method });
    const ds = maxAbsDiff(r.componentScores.flat().map((v, k) => (Number.isNaN(v) && Number.isNaN(num(want.scores.flat()[k])) ? 0 : v)), want.scores.flat().map((v) => (v === null ? 0 : v)));
    const nanSame = r.componentScores.flat().every((v, k) => Number.isNaN(v) === (want.scores.flat()[k] === null));
    check(`replayReferenceRun ${method}: scores vs numpy.linalg.lstsq within ${tol.scores} (${fmt(ds)}), unscored rows NaN`, ds <= tol.scores && nanSame);
    track("reference replayReferenceRun", ds);
    check(`replayReferenceRun ${method}: scan statuses`, JSON.stringify(r.scans.map((s) => s.status)) === JSON.stringify(want.scanStatus));
    check(
      `replayReferenceRun ${method}: assay matches, first eligible scans and statuses`,
      JSON.stringify(r.assays.map((a) => [a.matchedScanRow, a.firstEligibleRow, a.status])) === JSON.stringify(want.assayMatched.map((m, k) => [m, want.assayFirst[k], want.assayStatus[k]])),
    );
    R.initial.forEach((init, j) => {
      const w = want.analytes[j];
      const p = r.predictions.filter((q) => q.analyte === init.Analyte);
      const cal = r.calibrations.filter((k) => k.analyte === init.Analyte);
      const up = r.updates.filter((u) => u.analyte === init.Analyte);
      check(
        `replayReferenceRun ${method} ${init.Analyte}: versions, window starts, updates and the versions' assays`,
        JSON.stringify(p.map((q) => q.version)) === JSON.stringify(w.version) &&
          JSON.stringify(p.map((q) => q.windowStartRow)) === JSON.stringify(w.windowStart) &&
          JSON.stringify(up.map((u) => [u.scanRow, u.eligibleCount, u.status, u.activeVersion])) === JSON.stringify(w.updates.map((u) => [u.row, u.eligible, u.status, u.activeVersion])) &&
          JSON.stringify(cal.map((k) => [k.firstScanRow, k.assayIds])) === JSON.stringify(w.calibrations.map((k) => [k.firstRow, k.assayIds])),
      );
      const dc = Math.max(...cal.map((k, v) => Math.max(Math.abs(k.slope - w.calibrations[v].slope) / Math.max(1, Math.abs(w.calibrations[v].slope)), Math.abs(k.intercept - w.calibrations[v].intercept) / Math.max(1, Math.abs(w.calibrations[v].intercept)))));
      check(`replayReferenceRun ${method} ${init.Analyte}: slopes and intercepts vs numpy.polyfit within ${tol.slope} relative (${fmt(dc)})`, dc <= tol.slope);
      const dp = worstDifference([...p.map((q) => q.rawPrediction), ...p.map((q) => q.prediction)], [...w.raw.map(num), ...w.prediction.map(num)], tol.prediction);
      check(`replayReferenceRun ${method} ${init.Analyte}: raw and trailing predictions within ${tol.prediction} (${fmt(dp)})`, dp !== Infinity);
      track("reference replayReferenceRun", dp);
    });
  }
  // The same run on a Date clock: the same numbers, times given back as Dates.
  const base = Date.parse("2026-03-01T08:00:00Z");
  const asDate = (t) => (t === null ? null : new Date(base + t * 60000));
  const scans = R.scans.map((s) => ({ ...s, ScanTime: asDate(s.ScanTime) }));
  const assays = R.assays.map((a) => ({ ...a, SampleTime: asDate(a.SampleTime), AvailableTime: asDate(a.AvailableTime) }));
  const options = { ...R.options, libraryVariables: R.variables };
  const a = await pw.replayReferenceRun(R.X, R.scans, R.library, R.initial, R.assays, options);
  const b = await pw.replayReferenceRun(R.X, scans, R.library, R.initial, assays, options);
  // Minutes become seconds: clock differences scale by 60, which can move a tie by a rounding; compare decisions and numbers.
  const strip = (rows) => rows.map(({ scanTime, referenceTime, ...rest }) => rest);
  check("replayReferenceRun on Dates (minutes): the same predictions; times given back as Dates", JSON.stringify(strip(a.predictions)) === JSON.stringify(strip(b.predictions)) && b.predictions[0].scanTime instanceof Date);
}
console.log(`\n    worst |difference| vs reference: ${Object.entries(worst).filter(([k]) => k.startsWith("reference")).map(([k, v]) => `${k.slice(10)} ${fmt(v)}`).join(", ")}\n`);

// =============================================================== 3. API contract
console.log("API contract");
{
  for (const [name, f] of Object.entries({ top: fitted.top, dop: fitted.dop, cca: fitted.cca })) {
    const description = f.describe();
    const json = JSON.parse(JSON.stringify(description));
    const primary = name === "dop" ? cal1 : std1;
    const secondary = name === "dop" ? new2 : std2;
    const again = await pw.refitTransfer(json, { primary, secondary });
    const a = await f.transform(test2);
    const b = await again.transform(test2);
    check(`${name}: describe() is JSON, refitTransfer gives the same map bit for bit (${description.op})`, a.X.every((v, k) => Object.is(v, b.X[k])));
    const map = f.map();
    const dense = rows2(test2).map((row) => Array.from({ length: map.size }, (_, j) => row.reduce((s, v, i) => s + v * map.T[i * map.size + j], 0) + map.bias[j]));
    check(`${name}: map() reproduces transform (X T + bias)`, worstDifference(dense, a.X, 1e-10) !== Infinity);
    again.dispose();
  }
  const t = pw.transferTemplate({ op: "CanonicalCorrelationTransfer", numCanonical: null, numComponents: 2 });
  check("transferTemplate reads a CCA description; numCanonical Infinity is recorded as null", t.options.numComponents === 2 && pw.canonicalCorrelationTransfer({ numCanonical: Infinity }).options.numCanonical === null);
  const bad = await outcome(() => pw.transferOrthogonalProjection({ basis: "mean" }));
  check('basis "mean": MATLAB:validators:mustBeMember', hasId(bad.error, "MATLAB:validators:mustBeMember"), errorText(bad));
  const unknown = await outcome(() => pw.dynamicOrthogonalProjection({ kernelWidth: 1 }));
  check("an unknown option is refused", unknown.error?.code === "INVALID_OPTION");
  const crossed = await outcome(() => pw.transferOrthogonalProjection().fit({ primary: std1, secondary: std2.take([1, 0, ...Array.from({ length: 10 }, (_, k) => k + 2)]) }));
  check("TOP refuses standards paired in different rows (PAIRING_MISMATCH)", crossed.error?.code === "PAIRING_MISMATCH", errorText(crossed));
  fitted.top.dispose();
  const stale = await outcome(() => fitted.top.transform(test2));
  check("a disposed transfer is STALE_HANDLE", stale.error?.code === "STALE_HANDLE");
  for (const f of Object.values(fitted)) f.dispose();
  // LSS and registration recipes.
  const L = reference.lss;
  const lss = await pw.loadingSpaceStandardization(L.options).fit(datasetOf(L.design, "D"), { sampleIds: L.sampleIds, temperature: L.temperature.map(num) });
  const ld = JSON.parse(JSON.stringify(lss.describe()));
  check("LSS describe(): options, designed ids, labels and temperatures", ld.op === "LoadingSpaceStandardization" && ld.design.ids.length === 31 && ld.design.sampleIds[30] === "s3" && ld.referenceTemperature === 40);
  const one = await lss.transform(datasetOf(L.X, "X"), { temperature: 44.2 });
  check("LSS: one temperature for all rows", one.rows === 6);
  lss.dispose();
  check("LSS: disposed is STALE_HANDLE", (await outcome(() => lss.transform(datasetOf(L.X, "X"), { temperature: 40 }))).error?.code === "STALE_HANDLE");
  const noUnit = await outcome(() => pw.spectralRegistration().fit(datasetOf([[1, 2, 3, 2, 1, 0, 1]], "R", { unit: "" })));
  check("registration needs axis units: patworks:adaptation:RegistrationUnits", hasId(noUnit.error, "patworks:adaptation:RegistrationUnits"), errorText(noUnit));
  const piecewiseNames = await outcome(() => pw.piecewiseSpectralRegistration({ anchorWindows: [[1, 2], [3, 4]], anchorNames: ["a", "a"] }));
  check("piecewise: duplicate anchor names: patworks:adaptation:AnchorNames", hasId(piecewiseNames.error, "patworks:adaptation:AnchorNames"));
  const settings = await outcome(() => pw.piecewiseSpectralRegistration({ anchorWindows: [[1, 2], [3, 4], [5, 6]], polarity: ["max", "min"] }));
  check("piecewise: two polarities for three windows: patworks:adaptation:AnchorSettings", hasId(settings.error, "patworks:adaptation:AnchorSettings"));
}

// Timings on beer (60 x 576 in its file, here 40 calibration + 20 test).
{
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const time = async (what, run, repeat = 3) => {
    let best = Infinity;
    let value;
    for (let k = 0; k < repeat; k++) {
      const t0 = performance.now();
      value = await run();
      best = Math.min(best, performance.now() - t0);
    }
    console.log(`    time  ${what}: ${best.toFixed(1)} ms`);
    return value;
  };
  console.log(`\ntimings (beer: ${cal.rows} + ${test.rows} spectra, ${cal.cols} variables; best of 3)`);
  const r = await time("kernelTwoSampleTest calibration vs test, 999 permutations", () => pw.kernelTwoSampleTest(cal, test, { numPermutations: 999 }));
  check(`beer calibration and test beers: MMD2 ${r.mmd2.toFixed(4)}, p ${r.pValue.toFixed(3)} (same population: p > 0.01)`, r.pValue > 0.01);
  const reg = await time("spectralRegistration fit + transform of 60 beers", async () => {
    const f = await pw.spectralRegistration({ maxShift: 4 }).fit(cal);
    const out = await f.register(beer);
    f.dispose();
    return out;
  });
  check(`beer registration shifts within ±4 nm (largest |shift| ${Math.max(...reg.shifts.map(Math.abs)).toFixed(3)} nm)`, reg.shifts.every((s) => Math.abs(s) <= 4));
  const shiftedRows = rows2(test).map((row) => row);
  await time("canonicalCorrelationTransfer fit (20 standards, 5 components) + transform", async () => {
    const f = await pw.canonicalCorrelationTransfer({ numComponents: 5 }).fit({ primary: cal.take([...Array(20).keys()]), secondary: test });
    await f.transform(test);
    f.dispose();
  });
  await time("variogram of the 60 reference values (maxLag 30)", () => pw.variogram(Array.from(beer.y), { relative: false, maxLag: 30 }));
  void shiftedRows;
  // The 60 beers as one run of intensities 10^-A, the reference the first
  // beer, a library of three beers' differences from it, ten assays.
  const rowsB = rows2(beer);
  const intensity = rowsB.map((row) => row.map((a) => 10 ** -a));
  const library = [5, 17, 33].map((k) => rowsB[k].map((a, j) => a - rowsB[0][j]));
  const scans = rowsB.map((_, k) => ({ ScanID: `b${k}`, ScanTime: k }));
  const assays = Array.from({ length: 10 }, (_, k) => ({ AssayID: `q${k}`, Analyte: "E", SampleTime: 5 * k + 1, AvailableTime: 5 * k + 3, Value: beer.y[5 * k + 1], Role: "calibration" }));
  const replay = await time("replayReferenceRun of the 60 beers, 3-row library, 10 assays, predictionWindow 5", () =>
    pw.replayReferenceRun(intensity, scans, library, [{ Analyte: "E", Component: 0, Slope: 1, Intercept: 0 }], assays, { minAssays: 3, predictionWindow: 5 }),
  );
  check(`beer replay: ${replay.calibrations.length - 1} refits, every scan scored`, replay.calibrations.length > 1 && replay.scans.every((s) => s.status === "scored"));
}

console.log("\nWith the main line's models (merge of w7-adaptation)");
{
  const P = (...s) => pw.pipeline(...s);
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const std1 = cal.take([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const shift = (d) => new pw.Dataset({ ...d, X: Float64Array.from(d.X, (v, k) => v * 1.02 + 0.01 * Math.sin(k)) });
  const top = await pw.transferOrthogonalProjection({ basis: "differences", numComponents: 2 }).fit({ primary: std1, secondary: shift(std1) });
  const calT = await top.transform(cal);
  for (const [name, make] of [
    ["CARS + PLS", () => P(pw.carsSelector({ numIterations: 10 }), pw.pls({ components: 2 })).fit(calT)],
    ["OSC + PLS", () => P(pw.osc({ numComponents: 1 }), pw.pls({ components: 3 })).fit(calT)],
    ["SNIPBaseline + huberPls", () => P(pw.snipBaseline({ maxHalfWidth: 40 }), pw.huberPls({ components: 3 })).fit(calT)],
    ["covSelSelector + knnRegression", () => P(pw.covSelSelector({ topK: 20 }), pw.knnRegression({ neighbors: 3 })).fit(calT)],
    ["predictionEnsemble", () => pw.predictionEnsemble([pw.pls({ components: 3 }), pw.huberPls({ components: 3 })]).fit(calT)],
  ]) {
    const model = await make();
    const r = await outcome(async () => {
      const via = await top.withModel(model).predict(shift(test));
      const direct = await model.predict(await top.transform(shift(test)));
      return via.values.every((v, i) => v === direct.values[i] && Number.isFinite(v));
    });
    check(`TOP withModel of a fitted ${name}: predicts the transformed secondary spectra`, r.value === true, r.error?.message);
    model.dispose();
  }
  top.dispose();
}

console.log("\nThe file of replayReferenceRun() and alignMeasurements()");
check("web/process-runs.js is not among the files that patworks.js starts with", atStart().has("fit-core.js") && !atStart().has("process-runs.js"), [...atStart()].join(", "));
{
  const said = await without("process-runs.js", (away) => Promise.all([saidBy(away.replayReferenceRun([[1]], [], [1], [], [])), saidBy(away.alignMeasurements([], [], 1)), saidBy(away.variogram([1, 2, 4, 3, 5, 6, 4, 2]))]));
  check("where it does not load that is LOAD_FAILED", said.slice(0, 2).every((words) => words.startsWith("LOAD_FAILED: The functions for runs of a process did not load; is the device offline?")), said.join(" | "));
  check("... and variogram() does not need it", said[2] === "done", said[2]);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) {
  console.log(`${failures} FAILED`);
  process.exit(1);
}
