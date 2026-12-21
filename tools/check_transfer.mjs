#!/usr/bin/env node
// Calibration transfer through the public API (web/patworks.js) on the built
// WebAssembly module:
//
// 1. every PATworks case of crates/patworks-core/tests/fixtures/transfer_patworks.json
//    (tools/extract_transfer_fixtures.py: upstream_reference.json and the hand
//    cases of the MATLAB tests): DS, PDS, SST, XAxisInterpolator and the
//    reference helpers, with PATworks' tolerances, error ids and warnings;
// 2. the independent NumPy/SciPy reference transfer_reference.json
//    (tools/make_transfer_reference.py): synthetic paired instruments, and beer
//    with a simulated second instrument, re-simulated here with
//    pw.interpolateAxis: a primary SNV + 4-LV PLS model predicts the secondary
//    test beers before and after each transfer;
// 3. the API's own contract: pairing, axes, recipes (describe / refitTransfer),
//    map(), withModel(), disposal.
//
//   node tools/check_transfer.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const bytes = readFileSync(root + "web/pkg/patworks_wasm_bg.wasm");
await pw.load({ module: bytes });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const patworks = JSON.parse(readFileSync(fixtures + "transfer_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(fixtures + "transfer_reference.json", "utf8"));
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v);
const flat = (value) => (Array.isArray(value) ? value.flat(Infinity).map(num) : [num(value)]);
const shape = (m) => [m.length, Array.isArray(m[0]) ? m[0].length : 1];
/** MATLAB verifyEqual: each element within absTol or relTol; returns the largest |difference|, or Infinity. */
const worstDifference = (actual, expected, absTol, relTol = 0) => {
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
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
/** A dataset of a fixture matrix, rows "<prefix>1".., axis 1..cols (or `axis`). */
const datasetOf = (matrix, prefix, axis) => {
  const [rows, cols] = shape(matrix);
  return new pw.Dataset({
    name: prefix,
    axis: Float64Array.from(axis ?? Array.from({ length: cols }, (_, j) => j + 1)),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(flat(matrix)),
    y: new Float64Array(rows),
    ids: Array.from({ length: rows }, (_, i) => `${prefix}${i + 1}`),
    roles: Array(rows).fill("calibration"),
    sourceRows: Array.from({ length: rows }, (_, i) => i),
  });
};
const factory = {
  DirectStandardization: pw.directStandardization,
  PiecewiseDirectStandardization: pw.piecewiseDirectStandardization,
  SpectralSpaceTransform: pw.spectralSpaceTransform,
};
const hasId = (error, id) => error?.details?.id === id || error?.message?.includes(`(${id})`);

// ------------------------------------------------------------ 1. PATworks
console.log(`PATworks ${patworks.patworksCommit.slice(0, 7)}: ${patworks.transfer.length} transfer, ${patworks.interpolation.length} interpolation, ${patworks.helpers.length} helper cases\n`);
let worst = { upstream: 0, hand: 0 };
for (const c of patworks.transfer) {
  // Secondary and primary standards: the same samples, the same ids.
  const run = await outcome(async () => factory[c.method](c.options).fit({ primary: datasetOf(c.primary, "S"), secondary: datasetOf(c.secondary, "S") }));
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(run.error, c.error), run.error ? `${run.error.code}: ${run.error.message}` : "no error");
    continue;
  }
  if (run.error) {
    check(c.name, false, `${run.error.code}: ${run.error.message}`);
    continue;
  }
  const fitted = run.value;
  if (c.warning) check(`${c.name}: warning "${c.warning}"`, fitted.warnings.some((w) => w.includes(c.warning)), JSON.stringify(fitted.warnings));
  if (c.biasZero) check(`${c.name}: bias is zero`, fitted.map().bias.every((b) => b === 0));
  let caseWorst = 0;
  for (const apply of c.apply) {
    const mapped = await fitted.transform(datasetOf(apply.X, "S"));
    caseWorst = Math.max(caseWorst, worstDifference(mapped.X, flat(apply.expected), c.absTol, c.relTol));
  }
  if (c.apply.length) check(`${c.name}`, caseWorst !== Infinity, `beyond AbsTol ${c.absTol}`);
  const upstream = c.source.file === "tests/fixtures/upstream_reference.json";
  if (caseWorst !== Infinity) worst[upstream ? "upstream" : "hand"] = Math.max(worst[upstream ? "upstream" : "hand"], caseWorst);
  fitted.dispose();
}
const fill = (v) => (v === "end" ? null : v === "nan" ? NaN : v);
const interpolate = (c) => {
  const [rows, cols] = shape(c.X);
  return pw.interpolateAxis(
    { X: Float64Array.from(flat(c.X)), rows, cols, axis: flat(c.axis) },
    { commonXAxis: flat(c.common), method: c.method, left: fill(c.left), right: fill(c.right) },
  );
};
let worstInterpolation = 0;
for (const c of patworks.interpolation) {
  const run = await outcome(() => interpolate(c));
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(run.error, c.error), run.error ? `${run.error.code}: ${run.error.message}` : "no error");
    continue;
  }
  const d = run.error ? Infinity : worstDifference(run.value.X, flat(c.expected), c.absTol, c.relTol ?? 0);
  check(c.name, d !== Infinity, run.error?.message ?? "beyond tolerance");
  if (d !== Infinity) worstInterpolation = Math.max(worstInterpolation, d);
}
const helpers = { subtractReference: pw.subtractReference, divideByReference: pw.divideByReference, scaleByFactor: pw.scaleByFactor, addOffset: pw.addOffset };
for (const c of patworks.helpers) {
  let d = 0;
  for (const apply of c.apply) {
    const [rows, cols] = shape(apply.X);
    const run = await outcome(() => helpers[c.func]({ X: Float64Array.from(flat(apply.X)), rows, cols }, apply.value));
    if (c.error) {
      check(`${c.name}: ${c.error}`, hasId(run.error, c.error), run.error?.message ?? "no error");
      d = null;
      continue;
    }
    d = Math.max(d, run.error ? Infinity : worstDifference(run.value.X, flat(apply.expected), c.absTol, c.relTol ?? 0));
  }
  if (d !== null) check(c.name, d !== Infinity);
}
console.log(`\n    worst |difference|: transfer upstream ${worst.upstream.toExponential(2)}, hand cases ${worst.hand.toExponential(2)}; interpolation ${worstInterpolation.toExponential(2)}`);
console.log(`    skipped: ${patworks.skipped.map((s) => s.name).join(", ")} (PATworks returns the spectra without XSource; fit() requires the primary standards)\n`);

// ------------------------------------------------------------ 2. independent reference
console.log(`independent reference (${reference.generator}; NumPy ${reference.versions.numpy}, SciPy ${reference.versions.scipy})`);
const synthetic = reference.synthetic;
const axis = flat(synthetic.axis);
const primary = datasetOf(synthetic.transferPrimary, "S", axis);
const secondary = datasetOf(synthetic.transferSecondary, "S", axis);
const test2 = datasetOf(synthetic.testSecondary, "T", axis);
let worstSynthetic = 0;
for (const c of reference.transfer) {
  const fitted = await factory[c.method](c.options).fit({ primary, secondary });
  const mapped = await fitted.transform(test2);
  // As in tests/transfer_reference.rs: 2e-13 seen, limit 1e-11.
  const d = worstDifference(mapped.X, flat(c.expected), 1e-11);
  check(`${c.name}`, d !== Infinity && fitted.warnings.length === 0, fitted.warnings.join("; "));
  worstSynthetic = Math.max(worstSynthetic, d);
  fitted.dispose();
}
for (const c of reference.interpolation) {
  const expected = flat(c.expected);
  const scale = Math.max(1, ...expected.filter(Number.isFinite).map(Math.abs));
  const run = await outcome(() => interpolate(c));
  check(`interpolation ${c.name}`, !run.error && worstDifference(run.value.X, expected, 1e-12 * scale) !== Infinity, run.error?.message);
}
console.log(`    worst |difference| synthetic transfer ${worstSynthetic.toExponential(2)}\n`);

// Beer: the second instrument, simulated as the generator describes it.
const sim = reference.beer.simulation;
const secondInstrument = (dataset) => {
  const shifted = pw.interpolateAxis({ X: dataset.X, rows: dataset.rows, cols: dataset.cols, axis: dataset.axis }, {
    commonXAxis: Array.from(dataset.axis, (a) => a - sim.shiftNm),
    method: "linear",
    left: null,
    right: null,
  });
  const half = sim.kernelHalfWidth;
  const kernel = Array.from({ length: 2 * half + 1 }, (_, k) => Math.exp(-((k - half) ** 2) / (2 * sim.broadeningSdChannels ** 2)));
  const total = kernel.reduce((a, b) => a + b, 0);
  const p = dataset.cols;
  const a = dataset.axis;
  const X = new Float64Array(dataset.X.length);
  for (let i = 0; i < dataset.rows; i++) {
    for (let j = 0; j < p; j++) {
      let value = 0;
      for (let k = 0; k <= 2 * half; k++) value += (kernel[k] / total) * shifted.X[i * p + Math.min(p - 1, Math.max(0, j + k - half))];
      const gain = sim.gain[0] + ((sim.gain[1] - sim.gain[0]) * (a[j] - a[0])) / (a[p - 1] - a[0]);
      X[i * p + j] = value * gain + sim.offset;
    }
  }
  return new pw.Dataset({ ...dataset, name: "beer, second instrument", X });
};
const cal = beer.role("calibration");
const test = beer.role("test");
const cal2 = secondInstrument(cal);
const testSecondary = secondInstrument(test);
check("beer second instrument re-simulated (C1, T1)",
  worstDifference(cal2.X.subarray(0, cal2.cols), flat(reference.beer.secondaryC1), 1e-14) !== Infinity &&
  worstDifference(testSecondary.X.subarray(0, cal2.cols), flat(reference.beer.secondaryT1), 1e-14) !== Infinity);
const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
const rmsep = async (data, predictor = model) => (await pw.evaluate(test, await predictor.predict(data))).rmse;
const ids = reference.beer.standardIds;
const std1 = cal.select(ids);
const std2 = cal2.select(ids);
console.log(`beer, ${ids.length} transfer standards (${ids.join(", ")}); primary SNV + 4-LV PLS1`);
const primaryRmsep = await rmsep(test);
check(`RMSEP on the primary instrument ${primaryRmsep.toFixed(10)} (handoff A2: 0.7921665930)`, Math.abs(primaryRmsep - 0.792166593) < 5e-11);
const results = {};
for (const [key, r] of Object.entries(reference.beer.results)) {
  const transfer = r.method ? await factory[r.method](r.options).fit({ primary: std1, secondary: std2 }) : null;
  const mapped = transfer ? await transfer.transform(testSecondary) : testSecondary;
  const predictions = await model.predict(mapped);
  const dMapped = worstDifference(mapped.X.subarray(0, 2 * mapped.cols), flat(r.mapped), 1e-12);
  // IKPLS here, NIPALS in the reference (7e-13 seen).
  const dPredicted = worstDifference(predictions.values, flat(r.predictions), 1e-10);
  const value = await rmsep(mapped);
  results[key] = { transfer, value };
  check(`${(r.method ?? "no transfer").padEnd(31)} RMSEP ${value.toFixed(4)} % Plato (reference ${r.rmsep.toFixed(4)})`,
    dMapped !== Infinity && dPredicted !== Infinity && Math.abs(value - r.rmsep) < 1e-10,
    `mapped ${dMapped}, predictions ${dPredicted}`);
}
check("every transfer recovers most of the error of the untransferred secondary spectra",
  ["ds", "pds", "sst"].every((k) => results[k].value < 0.25 * results.none.value));

// ------------------------------------------------------------ 3. the API's contract
console.log("\nAPI");
const pds = results.pds.transfer;
const withModel = pds.withModel(model);
const viaModel = await withModel.predict(testSecondary);
const direct = await model.predict(await pds.transform(testSecondary));
check("withModel(model).predict equals model.predict(transfer.transform(...))", viaModel.values.every((v, i) => Object.is(v, direct.values[i])));
const diagnostics = await withModel.diagnostics(testSecondary);
check("withModel(model).diagnostics scores the mapped rows", diagnostics.rows.length === test.rows && diagnostics.rows[0].id === "T1");
{
  // Models without outlier diagnostics (an ensemble, a conformal model):
  // withModel still predicts, and its diagnostics is refused, typed.
  const ensemble = await pw.predictionEnsemble([pw.pipeline(pw.snv(), pw.pls({ components: 3 })), pw.pipeline(pw.snv(), pw.pcr({ components: 3 }))]).fit(cal);
  const conformal = await pw.splitConformal(pw.pipeline(pw.snv(), pw.pls({ components: 3 }))).fit(cal);
  for (const [name, m] of [["a fitted predictionEnsemble()", ensemble], ["a fitted splitConformal()", conformal]]) {
    const w = pds.withModel(m);
    const p = await outcome(() => w.predict(testSecondary));
    const d = await outcome(() => w.diagnostics(testSecondary));
    check(
      `withModel(${name}): predict works, diagnostics is UNSUPPORTED_MODEL naming the model`,
      !p.error && d.error?.code === "UNSUPPORTED_MODEL" && /^diagnostics\(\) needs a model with outlier diagnostics/.test(d.error.message),
      p.error?.message ?? (d.error ? `${d.error.code ?? d.error.constructor.name}: ${d.error.message}` : "no error"),
    );
  }
  ensemble.dispose();
  conformal.dispose();
}
const description = JSON.parse(JSON.stringify(pds.describe()));
check("describe() records the method, resolved options and standard ids",
  description.op === "PiecewiseDirectStandardization" && description.windowLength === 7 && description.poolingWindow === 1 &&
  description.storage === "dense" && description.standards.primary.ids.join() === ids.join() && description.standards.primary.sha256 === beer.source.sha256);
const refitted = await pw.refitTransfer(description, { primary: cal, secondary: cal2 });
const again = await refitted.transform(testSecondary);
const once = await pds.transform(testSecondary);
check("refitTransfer(describe()) reproduces the map bit for bit", again.X.every((v, i) => Object.is(v, once.X[i])));
check("transferTemplate(describe()) round-trips the options", JSON.stringify(pw.transferTemplate(description).describe()) === JSON.stringify({ op: description.op, version: 1, ...pds.options }));
const { T, bias, size } = pds.map();
let dMap = 0;
for (const i of [0, 7, 19]) {
  for (let j = 0; j < size; j++) {
    let value = bias[j];
    for (let l = Math.max(0, j - 7); l <= Math.min(size - 1, j + 7); l++) value += testSecondary.X[i * size + l] * T[l * size + j];
    dMap = Math.max(dMap, Math.abs(value - once.X[i * size + j]));
  }
}
check(`map(): X T + bias equals transform() (${dMap.toExponential(1)}), and T is banded`, dMap < 1e-12 && T[0 * size + 8] === 0 && T[8 * size + 0] === 0);
check("the mapped dataset keeps ids, roles and references", once.ids.join() === test.ids.join() && once.y.every((v, i) => v === test.y[i]) && once.roles.every((r) => r === "test"));
const expectCode = async (what, run, code) => {
  const { error } = await outcome(run);
  check(`${what}: ${code}`, error?.code === code, error ? `${error.code}: ${error.message}` : "no error");
};
await expectCode("unknown option", () => pw.piecewiseDirectStandardization({ windowlength: 3, components: 2 }), "INVALID_OPTION");
await expectCode("even poolingWindow", () => pw.piecewiseDirectStandardization({ poolingWindow: 4 }), "INVALID_OPTION");
await expectCode("non-boolean scale", () => pw.piecewiseDirectStandardization({ scale: 1 }), "INVALID_OPTION");
await expectCode("fractional numComponents", () => pw.spectralSpaceTransform({ numComponents: 1.5 }), "INVALID_OPTION");
await expectCode("positional standards", () => pw.directStandardization().fit(std1, std2), "INVALID_OPTION");
await expectCode("standards in another order", () => pw.directStandardization().fit({ primary: std1, secondary: cal2.select([...ids].reverse()) }), "PAIRING_MISMATCH");
await expectCode("unequal row counts", () => pw.directStandardization().fit({ primary: std1, secondary: cal2.select(ids.slice(1)) }), "SHAPE_MISMATCH");
await expectCode("standards on different axes", () => pw.directStandardization().fit({ primary: std1, secondary: std2.window(500, 2000) }), "AXIS_MISMATCH");
await expectCode("transform on another axis", () => pds.transform(testSecondary.window(500, 2000)), "AXIS_MISMATCH");
await expectCode("more components than standards", () => pw.piecewiseDirectStandardization({ numComponents: 11 }).fit({ primary: std1, secondary: std2 }), "COMPONENTS_UNAVAILABLE");
const nan = new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v, k) => (k === 5 ? NaN : v)) });
await expectCode("NaN in the spectra to map", () => pds.transform(nan), "NON_FINITE");
await expectCode("interpolateAxis on a non-monotonic axis", () => pw.interpolateAxis({ X: new Float64Array([1, 2, 3]), rows: 1, cols: 3, axis: [1, 3, 2] }, { commonXAxis: [1, 2] }), "INVALID_AXIS");
await expectCode("interpolateAxis without commonXAxis", () => pw.interpolateAxis(test, {}), "INVALID_OPTION");
await expectCode("reference of the wrong length", () => pw.subtractReference(test, [1, 2, 3]), "SHAPE_MISMATCH");
const resampled = pw.interpolateAxis(test, { commonXAxis: Array.from({ length: 50 }, (_, k) => 1100 + 4 * k), method: "pchip" });
check("interpolateAxis returns a dataset on the common axis", resampled instanceof pw.Dataset && resampled.cols === 50 && resampled.axis[0] === 1100 && resampled.ids.join() === test.ids.join());
const blank = pw.subtractReference(test, Array.from(test.axis, () => 0.1));
check("subtractReference with a reference spectrum returns a dataset", blank instanceof pw.Dataset && Math.abs(blank.X[3] - (test.X[3] - 0.1)) === 0);
// Review findings on b3c7077 (each failed there).
const det = (rows, cols, seed, ids) =>
  new pw.Dataset({
    name: `d${seed}`, axis: Float64Array.from({ length: cols }, (_, j) => j + 1), axisName: "x", axisUnit: "", responseName: "y", responseUnit: "",
    X: Float64Array.from({ length: rows * cols }, (_, k) => 2 + Math.sin(0.37 * k * seed + seed)), y: new Float64Array(rows),
    ids: ids ?? Array.from({ length: rows }, (_, i) => `S${i + 1}`), roles: Array(rows).fill("calibration"), sourceRows: Array.from({ length: rows }, (_, i) => i),
  });
{
  const three = cal.take([0, 1, 2]);
  const secondary3 = new pw.Dataset({ ...three, X: Float64Array.from(three.X, (v, k) => 1.02 * v + 0.01 + 1e-3 * Math.sin(k)) });
  const mapOf = async (k) => (await pw.spectralSpaceTransform({ numComponents: k }).fit({ primary: three, secondary: secondary3 })).map();
  const [m2, m3] = [await mapOf(2), await mapOf(3)];
  let d = 0;
  m2.T.forEach((v, i) => (d = Math.max(d, Math.abs(v - m3.T[i]))));
  m2.bias.forEach((v, i) => (d = Math.max(d, Math.abs(v - m3.bias[i]))));
  check(`SST with numComponents = standards (rank + 1) equals the rank's map (${d.toExponential(1)})`, d < 1e-12);
}
{
  const masked = await outcome(() => pw.scaleByFactor({ X: Float64Array.from([1, 2, 3, 4, 5, 6]), rows: 2, cols: 3 }, [true, false, true]).X.join());
  const scalar = await outcome(() => pw.scaleByFactor({ X: Float64Array.from([1, 2]), rows: 1, cols: 2 }, true).X.join());
  check("reference helpers take booleans as 1 and 0 (metadataArray)", masked.value === "1,0,3,4,0,6" && scalar.value === "1,2", masked.error?.message);
}
const wideTransfer = await pw.directStandardization().fit({ primary: det(3, 6000, 1), secondary: det(3, 6000, 2) });
await expectCode("map() of a 6000-variable transfer (3.6e7 values)", () => wideTransfer.map(), "TOO_LARGE");
check("the engine still works after the refusal", (await outcome(() => wideTransfer.transform(det(2, 6000, 3)))).value?.rows === 2);
wideTransfer.dispose();
await expectCode("PDS with windowLength 1e9 on 6000 variables", () => pw.piecewiseDirectStandardization({ windowLength: 1e9, numComponents: 1 }).fit({ primary: det(3, 6000, 1), secondary: det(3, 6000, 2) }), "TOO_LARGE");
{
  const [a, b] = [det(5, 20, 1), det(5, 20, 2)];
  const mapped = async (poolingWindow) => (await (await pw.piecewiseDirectStandardization({ windowLength: 3, poolingWindow }).fit({ primary: a, secondary: b })).transform(b)).X;
  const all = await mapped(41);
  let same = true;
  for (const huge of [4294967295, 2 ** 32 + 5, Number.MAX_SAFE_INTEGER]) {
    const run = await outcome(() => mapped(huge));
    same &&= !run.error && run.value.every((v, i) => Object.is(v, all[i]));
  }
  check("poolingWindow of 2^32 - 1 and more pools every neighbour, as 41 does", same);
}
await expectCode("standards with partly shared ids in other rows", () => pw.directStandardization().fit({ primary: det(5, 20, 1), secondary: det(5, 20, 2, ["S2", "S1", "S3", "S4", "X"]) }), "PAIRING_MISMATCH");
check("disjoint id schemes are paired by row", (await pw.directStandardization().fit({ primary: det(5, 20, 1), secondary: det(5, 20, 2, ["A", "B", "C", "D", "E"]) })).standards.count === 5);
{
  const [a, b] = [det(6, 30, 1), det(6, 30, 2)];
  const d = (await pw.piecewiseDirectStandardization({ windowLength: 3 }).fit({ primary: a, secondary: b })).describe();
  const moved = (x) => new pw.Dataset({ ...x, axis: Float64Array.from(x.axis, (v, j) => (j === 5 ? 6.5 : v)) });
  await expectCode("refitTransfer on an axis with the same ends", () => pw.refitTransfer(d, { primary: moved(a), secondary: moved(b) }), "AXIS_MISMATCH");
  await expectCode("refitTransfer with ids that are not a list", () => pw.refitTransfer({ ...d, standards: { ...d.standards, primary: { ids: "S1" } } }, { primary: a, secondary: b }), "INVALID_OPTION");
}
await expectCode("reference helper with X shorter than rows x cols", () => pw.subtractReference({ X: Float64Array.from([1, 2, 3, 4]), rows: 2, cols: 3 }, 2), "SHAPE_MISMATCH");
await expectCode("reference helper with X longer than rows x cols", () => pw.addOffset({ X: new Float64Array(7), rows: 2, cols: 3 }, 2), "SHAPE_MISMATCH");
await expectCode("transform() of a plain object", () => results.ds.transfer.transform({ ...testSecondary, axis: Array.from(testSecondary.axis), X: testSecondary.X, ids: testSecondary.ids, rows: testSecondary.rows }), "INVALID_OPTION");
await expectCode("fit() with a plain object as primary", () => pw.directStandardization().fit({ primary: { X: std1.X, ids: std1.ids, axis: std1.axis }, secondary: std2 }), "INVALID_OPTION");
{
  const { error } = await outcome(() => pw.piecewiseDirectStandardization({ numComponents: 1e300 }).fit({ primary: det(5, 20, 1), secondary: det(5, 20, 2) }));
  check("numComponents 1e300 is reported as given", error?.code === "COMPONENTS_UNAVAILABLE" && /1e\+?300/.test(error.message), error?.message);
  const rows = 2 ** 32 + 2;
  const run = await outcome(() => pw.interpolateAxis({ X: new Float64Array(8), rows, cols: 4, axis: [1, 2, 3, 4] }, { commonXAxis: [1.5, 2.5] }));
  check("interpolateAxis with 2^32 + 2 rows is refused with the count given", run.error?.code === "SHAPE_MISMATCH" && run.error.message.includes(String(rows)), run.error?.message);
}
pds.dispose();
await expectCode("disposed transfer", () => pds.transform(testSecondary), "STALE_HANDLE");
for (const r of Object.values(results)) r.transfer?.dispose();
refitted.dispose();
model.dispose();

console.log(failures ? `\n${failures} check(s) failed` : "\nall transfer checks passed");
process.exit(failures ? 1 : 0);
