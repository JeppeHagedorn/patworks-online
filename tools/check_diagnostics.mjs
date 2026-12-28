#!/usr/bin/env node
// The influence and sample diagnostics through the public API and the built
// WebAssembly module: fitted.regressionInfluence, cooksDistance,
// studentizedResiduals, sampleDiagnostics, latentDiagnostics and
// pw.scoreEllipse against
//   - crates/patworks-core/tests/fixtures/diagnostics_independent.json
//     (tools/make_diagnostics_reference.py: NumPy, SciPy, scikit-learn,
//     ikpls on beer), relative to the largest value of each array, and
//   - crates/patworks-core/tests/fixtures/diagnostics_patworks.json
//     (tools/extract_diagnostics_fixtures.py: PATworks' own test cases),
//     with the tolerances of PATworks' tests;
// the error codes; and that the raw PcaModel and PlsModel bindings take
// counts as JS numbers and refuse fractions and counts beyond 2^32 instead
// of wrapping them.
//
//   node tools/check_diagnostics.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import * as engine from "../web/pkg/patworks_wasm.js";
import { extra } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const fixture = (name) => JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/" + name, "utf8"));
const independent = fixture("diagnostics_independent.json");
const patworks = fixture("diagnostics_patworks.json");

let failures = 0;
let checks = 0;
let worst = 0;
const check = (what, ok, detail = "") => {
  checks++;
  if (!ok) failures++;
  if (!ok || process.env.VERBOSE) console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const nan = (v) => (v === null ? NaN : v);
const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : [nan(v)]);
// Largest difference relative to the largest finite |expected|; NaN must match NaN.
const relative = (actual, expected) => {
  const a = Array.from(actual, nan);
  const e = flat(expected);
  if (a.length !== e.length) return Infinity;
  const scale = e.reduce((m, v) => (Number.isFinite(v) ? Math.max(m, Math.abs(v)) : m), 0) || 1;
  let out = 0;
  for (let i = 0; i < e.length; i++) {
    if (Number.isNaN(e[i]) !== Number.isNaN(a[i])) return Infinity;
    if (!Number.isNaN(e[i])) out = Math.max(out, Math.abs(a[i] - e[i]) / scale);
  }
  return out;
};
const close = (what, actual, expected, limit = 1e-10) => {
  const r = relative(actual, expected);
  worst = Math.max(worst, Number.isFinite(r) ? r : 0);
  check(`${what}: ${r.toExponential(1)}`, r <= limit, `relative difference ${r} above ${limit}`);
};
// MATLAB verifyEqual(actual, expected, AbsTol, RelTol): each element within either.
const matlab = (what, actual, expected, absTol, relTol = 0) => {
  const a = Array.from(actual, nan);
  const e = flat(expected);
  const bad = e.findIndex((v, i) => (Number.isNaN(v) ? !Number.isNaN(a[i]) : !(Math.abs(a[i] - v) <= absTol || Math.abs(a[i] - v) <= relTol * Math.abs(v))));
  check(what, a.length === e.length && bad < 0, bad >= 0 ? `element ${bad}: ${a[bad]} vs ${e[bad]}` : `length ${a.length} vs ${e.length}`);
};
const code = async (what, run, expected) => {
  try {
    await run();
    check(`${what}: ${expected}`, false, "no error");
  } catch (error) {
    check(`${what}: ${expected}`, error.code === expected, `${error.code}: ${error.message}`);
  }
};

const cal = beer.role("calibration");
const test = beer.role("test");
const MLR_COLUMNS = independent.cases.find((c) => c.model === "mlr").columns;
const prefixSteps = { none: [], snv: [pw.snv()], standardScaler: [pw.standardScale()] };

/** Rows of beer with the two responses of a case of the reference. */
const together = ({ y: _y, responseName: _name, responseUnit: _unit, ...rest }, { Y, YTest }) => {
  const valueOf = new Map([...cal.ids.map((id, i) => [id, Y[i]]), ...test.ids.map((id, i) => [id, YTest[i]])]);
  return new pw.Dataset({ ...rest, Y: Float64Array.from(rest.ids.flatMap((id) => valueOf.get(id))), responseNames: ["extract", "its root"] });
};

console.log(`patworks-wasm ${engine.version()}; ${independent.generator}: ${Object.entries(independent.versions).map(([k, v]) => `${k} ${v}`).join(", ")}`);
console.log("\nAgainst the independent recomputation on beer (relative to the largest value):");
for (const entry of independent.cases) {
  if (entry.model === "pca") continue;
  const steps = [...prefixSteps[entry.prefix]];
  // Two responses of one model: every number for both, the table for the one of the case.
  const pls2 = entry.model === "pls2";
  const [study, own, others] = pls2 ? [beer, cal, test].map((d) => together(d, entry)) : [beer, cal, test];
  const each = (result) => result.perResponse ?? [result];
  const all = (result, rowsOf) => rowsOf(each(result)[0]).flatMap((_, i) => each(result).map((one) => rowsOf(one)[i]));
  const model = entry.model.startsWith("pls") ? pw.pls({ components: entry.components }) : entry.model === "pcr" ? pw.pcr({ components: entry.components }) : pw.mlr();
  if (entry.model === "mlr") steps.push(pw.selectFeatures({ features: MLR_COLUMNS }));
  const fitted = await pw.pipeline(...steps, model).fit(own);
  const name = entry.name;
  const inf = await fitted.regressionInfluence(own);
  entry.cookConditional.forEach((expected, p) => {
    close(`${name} Cook, ${p + 1} of ${entry.cookConditional.length} paths`, all(inf, (r) => r.paths[p].rows).map((r) => r.cooksDistance), expected);
    close(`${name} leverage, path ${p + 1}`, each(inf).at(-1).paths[p].rows.map((r) => r.leverage), entry.leverage[p]);
    check(`${name} design rank, path ${p + 1}`, each(inf)[0].paths[p].designRank === entry.designRank[p]);
  });
  const refit = await fitted.cooksDistance(own, { method: "refit" });
  close(`${name} Cook by deletion refits`, all(refit, (r) => r.rows).map((r) => r.cooksDistance), entry.cookRefit, 1e-9);
  check(`${name} refits all ok, labels against 4/N`, all(refit, (r) => r.rows).every((r) => r.refitStatus === "ok" && r.label === (r.cooksDistance > 4 / 40 ? -1 : 1)) && refit.criticalValue === 0.1);
  if (entry.model === "mlr") {
    fitted.dispose();
    continue;
  }
  if (entry.model.startsWith("pls")) {
    const s = await fitted.studentizedResiduals(own, { dataset: others });
    close(`${name} studentized (calibration rows)`, all(s, (r) => r.calibration).map((r) => r.value), entry.studentizedWorkset);
    close(`${name} studentized (test rows)`, all(s, (r) => r.rows).map((r) => r.value), entry.studentizedNew);
    close(`${name} studentized limit`, [s.criticalValue], [entry.studentizedLimit]);
  }
  const table = await fitted.sampleDiagnostics(study, pls2 ? { response: entry.response } : {});
  const keys = ["reference", "predicted", "leverage", "studentizedResidual", "t2", "q", "cooksDistance", "reducedT2", "reducedQ", "normalizedCooksD"];
  keys.forEach((key, k) => close(`${name} sampleDiagnostics ${key}`, table.rows.map((r) => r[key]), entry.table.map((r) => r[k])));
  check(`${name} sampleDiagnostics archetypes`, table.rows.every((r, i) => r.archetype === entry.table[i][10]));
  const l = table.limits;
  close(`${name} sampleDiagnostics limits`, [l.t2Calibration, l.t2Prediction, l.q, l.cooksDistance], [entry.limits.t2Calibration, entry.limits.t2Prediction, entry.limits.q, entry.limits.cook]);
  if (pls2) {
    // (latentDiagnostics() takes a model of one response so far)
    fitted.dispose();
    continue;
  }
  const latent = await fitted.latentDiagnostics(undefined, { test });
  const column = (rows, c) => rows.map((r) => r[c]);
  for (let c = 0; c < entry.components; c++) {
    close(`${name} latentDiagnostics ${c + 1} comp.: Q, T² (cal., test), limits`, [
      ...column(latent.calibration.q, c), ...column(latent.calibration.t2, c), ...column(latent.test.q, c), ...column(latent.test.t2, c), latent.qLimit[c], latent.t2Limit[c],
    ], [...entry.latent.q[c], ...entry.latent.t2[c], ...entry.latent.qTest[c], ...entry.latent.t2Test[c], entry.latent.qLimit[c], entry.latent.t2Limit[c]]);
  }
  fitted.dispose();
}

// PCA (raw binding) and the score ellipse.
for (const entry of independent.cases.filter((c) => c.model === "pca")) {
  const X = engine.snv(cal.X, cal.rows, cal.cols);
  const Xt = engine.snv(test.X, test.rows, test.cols);
  // The diagnostics are in the extras module (with its own model classes).
  const pca = extra.PcaModel.fit(X, cal.rows, cal.cols, entry.components);
  const out = pca.latentDiagnostics(X, cal.rows, Xt, test.rows, new Float64Array(0), 0, new Float64Array(0), 0.95);
  const v = out.numbers;
  out.free();
  const k = v[0];
  check(`${entry.name} latentDiagnostics: ${k} valid counts`, k === entry.components);
  const limits = Array.from(v.subarray(2 + k, 2 + 3 * k));
  close(`${entry.name} latentDiagnostics limits`, limits, [...entry.latent.qLimit, ...entry.latent.t2Limit]);
  const rows = (start, m, which) => Array.from({ length: k }, (_, c) => Array.from({ length: m }, (_, i) => v[start + 1 + which * m * k + i * k + c]));
  const calStart = 2 + 3 * k;
  const testStart = calStart + 1 + 4 * cal.rows * k;
  close(`${entry.name} latentDiagnostics Q and T² (cal. and test)`, [...rows(calStart, cal.rows, 0).flat(), ...rows(calStart, cal.rows, 1).flat(), ...rows(testStart, test.rows, 0).flat(), ...rows(testStart, test.rows, 1).flat()],
    [...entry.latent.q.flat(), ...entry.latent.t2.flat(), ...entry.latent.qTest.flat(), ...entry.latent.t2Test.flat()]);
  const scores = { X: pca.scores, rows: cal.rows, cols: entry.components };
  const points = { X: pca.transform(Xt, test.rows), rows: test.rows, cols: entry.components };
  pca.free();
  for (const e of entry.ellipses) {
    const got = await pw.scoreEllipse(scores, { components: e.components, points });
    const label = `${entry.name} scoreEllipse [${e.components}]`;
    close(`${label} limit, radii, covariance, curve`, [got.limit, ...got.radii, ...got.covariance.flat(), ...got.curve.flat()], [e.limit, ...e.radii, ...e.covariance.flat(), ...e.curve.flat()]);
    check(`${label} points outside`, JSON.stringify(got.outside) === JSON.stringify(e.outside));
  }
}

console.log(`    largest relative difference ${worst.toExponential(2)}`);

// ------------------------------------------------------------------ PATworks' own cases
console.log("\nAgainst PATworks' test cases (their tolerances):");
const datasetOf = (X, y, roles, name = "fixture") => {
  const cols = X[0].length;
  return new pw.Dataset({
    name, axis: Float64Array.from({ length: cols }, (_, j) => j + 1), axisName: "index", axisUnit: "", responseName: "y", responseUnit: "",
    X: Float64Array.from(X.flat()), y: Float64Array.from(y), ids: X.map((_, i) => `R${i + 1}`), roles, sourceRows: X.map((_, i) => i), source: {},
  });
};
for (const entry of patworks.sampleDiagnostics.filter((c) => ["matchesIndependentReference", "pcrMatchesIndependentReference", "plsT2AgreesAcrossTools"].includes(c.name))) {
  const roles = entry.X.map((_, i) => (i < entry.numCalibration ? "calibration" : "test"));
  const data = datasetOf(entry.X, entry.y, roles);
  const model = entry.model.kind === "pls" ? pw.pls({ components: entry.model.components }) : pw.pcr({ components: entry.model.components });
  const fitted = await pw.pipeline(model).fit(data.role("calibration"));
  const T = await fitted.sampleDiagnostics(data, { confidence: entry.confidence });
  const tol = entry.tolerance;
  for (const [key, column] of [["Predicted", "predicted"], ["Leverage", "leverage"], ["StudentizedResidual", "studentizedResidual"], ["T2", "t2"], ["Q", "q"], ["CooksDistance", "cooksDistance"]]) {
    if (entry.expect[key]) matlab(`${entry.name} ${key} (RelTol ${tol.rel})`, T.rows.map((r) => r[column]), entry.expect[key], tol.abs, tol.rel);
  }
  matlab(`${entry.name} T² limits (RelTol ${tol.t2LimitRel})`, [T.limits.t2Calibration, T.limits.t2Prediction], [entry.expect.T2CalibrationLimit, entry.expect.T2PredictionLimit], 0, tol.t2LimitRel);
  if (entry.expect.QCritical) matlab(`${entry.name} Q limit (RelTol ${tol.qCriticalRel})`, [T.limits.q], [entry.expect.QCritical], 0, tol.qCriticalRel);
  if (entry.expect.outside) check(`${entry.name} rows above their T² limit`, T.rows.every((r, i) => (r.reducedT2 > 1) === entry.expect.outside[i]));
  fitted.dispose();
}
// Cook's distance of MLR, one response at a time (PATworks fits both together).
for (const entry of patworks.regressionInfluence.filter((c) => c.model.kind === "mlr" && !c.detector && c.expect.cooksDistance)) {
  for (let r = 0; r < entry.Y[0].length; r++) {
    const data = datasetOf(entry.X, entry.Y.map((row) => row[r]), entry.X.map(() => "calibration"));
    const fitted = await pw.pipeline(pw.mlr({ fitIntercept: entry.model.fitIntercept, scale: entry.model.scale })).fit(data);
    const out = await fitted.regressionInfluence(data, { method: entry.options?.method ?? "conditional" });
    matlab(`${entry.name}, response ${r + 1} (AbsTol ${entry.expect.cookAbsTol})`, out.paths[0].rows.map((x) => x.cooksDistance), entry.expect.cooksDistance[0].map((row) => row[r]), entry.expect.cookAbsTol);
    fitted.dispose();
  }
}
for (const entry of patworks.scoreEllipse) {
  const e = await pw.scoreEllipse(entry.scores, { components: entry.components, confidence: entry.confidence, numVertices: entry.numVertices, ...(entry.points ? { points: entry.points } : {}) });
  if (entry.expect.limit) matlab(`${entry.name}: limit`, [e.limit], [entry.expect.limit], 0, entry.expect.limitRelTol);
  if (entry.expect.radii) matlab(`${entry.name}: radii`, e.radii, entry.expect.radii, 0, entry.expect.radiiRelTol);
  if (entry.expect.curve) matlab(`${entry.name}: interval`, e.curve, entry.expect.curve, 0, entry.expect.curveRelTol);
  if (entry.expect.curveRows) check(`${entry.name}: ${entry.expect.curveRows} curve points`, e.curve.length === entry.expect.curveRows);
  check(`${entry.name}: points outside`, JSON.stringify(e.outside) === JSON.stringify(entry.expect.outside));
}
for (const entry of patworks.scoreEllipseErrors.cases) {
  await code(`scoreEllipse error ${entry.id}`, () => pw.scoreEllipse(entry.scores, { components: entry.components, ...(entry.points ? { points: entry.points } : {}) }), entry.id === "patworks:outliers:TooFewSamples" ? "TOO_FEW_ROWS" : entry.id === "patworks:outliers:PointsSize" ? "SHAPE_MISMATCH" : "INVALID_OPTION");
}

// ------------------------------------------------------------------ errors and contracts
console.log("\nErrors and contracts:");
{
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal);
  await code("regressionInfluence of rows that are not the calibration rows", () => fitted.regressionInfluence(test), "NOT_CALIBRATION");
  await code("sampleDiagnostics with the test rows as training rows", () => fitted.sampleDiagnostics(beer, { trainingRows: test.ids }), "NOT_CALIBRATION");
  await code("components beyond the model", () => fitted.regressionInfluence(cal, { components: [4] }), "INVALID_OPTION");
  await code("unknown method", () => fitted.cooksDistance(cal, { method: "deletion" }), "INVALID_OPTION");
  await code("refitRows without refit", () => fitted.regressionInfluence(cal, { refitRows: ["C1"] }), "INVALID_OPTION");
  await code("unknown option", () => fitted.sampleDiagnostics(beer, { confidance: 0.9 }), "INVALID_OPTION");
  await code("latentDiagnostics components [1, 1]", () => fitted.latentDiagnostics(undefined, { components: [1, 1] }), "INVALID_OPTION");
  const some = await fitted.regressionInfluence(cal, { method: "refit", refitRows: ["C3", "C7"] });
  const last = some.paths[2].rows;
  check("refitRows: only those rows refitted", last.every((r) => (r.id === "C3" || r.id === "C7" ? r.refitStatus === "ok" && Number.isFinite(r.cooksDistance) : r.refitStatus === "not-requested" && Number.isNaN(r.cooksDistance))));
  const all = await fitted.regressionInfluence(cal, { method: "refit" });
  check("refitRows: a row's value equals the one of a run over every row", last.filter((r) => r.refitStatus === "ok").every((r) => r.cooksDistance === all.paths[2].rows.find((x) => x.id === r.id).cooksDistance));
  {
    // Without D0, centring leaves D5 flat (it is the mean of the others) and SNV
    // stops: the failure names row 5 of the data, not its place among the rest.
    const X = Array.from({ length: 9 }, (_, i) => Array.from({ length: 6 }, (_, j) => ((3 * i + 5 * j + i * j) % 7) + 0.5 * ((i * i * (j + 1)) % 4)));
    X[5] = X[5].map((_, j) => X.reduce((t, row, i) => (i === 0 || i === 5 ? t : t + row[j]), 0) / 7 + 1);
    const data = new pw.Dataset({ X: Float64Array.from(X.flat()), y: Float64Array.from(X, (_, i) => Math.sin(i)), axis: Float64Array.from({ length: 6 }, (_, j) => j), ids: X.map((_, i) => `D${i}`), roles: Array(9).fill("calibration"), sourceRows: X.map((_, i) => i) });
    const centred = await pw.pipeline(pw.meanCenter(), pw.snv(), pw.pls({ components: 1 })).fit(data);
    const { refitFailures } = await centred.regressionInfluence(data, { method: "refit" });
    check("a refit that fails names the row of the calibration data", refitFailures.length === 1 && refitFailures[0].id === "D0" && /\brow 5 \(0-based\)/.test(refitFailures[0].message), JSON.stringify(refitFailures));
    centred.dispose();
  }
  const full = await fitted.sampleDiagnostics(beer);
  const own = await fitted.sampleDiagnostics(cal);
  check("sampleDiagnostics: other rows never change the training rows", own.rows.every((r, i) => JSON.stringify(r) === JSON.stringify({ ...full.rows[i] })));
  fitted.dispose();
  await code("a disposed pipeline", () => fitted.sampleDiagnostics(beer), "STALE_HANDLE");
  const mlr = await pw.pipeline(pw.selectFeatures({ features: [100, 400, 700] }), pw.mlr()).fit(cal);
  await code("sampleDiagnostics of mlr()", () => mlr.sampleDiagnostics(beer), "UNSUPPORTED_MODEL");
  await code("latentDiagnostics of mlr()", () => mlr.latentDiagnostics(), "UNSUPPORTED_MODEL");
  const mlrInf = await mlr.regressionInfluence(cal);
  check("regressionInfluence of mlr(): one full-design path, rank 4", mlrInf.paths.length === 1 && mlrInf.paths[0].designRank === 4 && mlrInf.definition === "ordinary-least-squares-fixed-design");
  mlr.dispose();
  const pcr = await pw.pipeline(pw.snv(), pw.pcr({ components: 3 })).fit(cal);
  await code("studentizedResiduals of pcr()", () => pcr.studentizedResiduals(cal), "UNSUPPORTED_MODEL");
  pcr.dispose();
  const origin = await pw.pipeline(pw.snv(), pw.pcr({ components: 3, fitIntercept: false })).fit(cal);
  await code("sampleDiagnostics of pcr() without intercept", () => origin.sampleDiagnostics(beer), "UNSUPPORTED_MODEL");
  const pathOrigin = await origin.latentDiagnostics();
  check("latentDiagnostics of pcr() without intercept (PATworks allows it)", pathOrigin.validComponents.every(Boolean) && pathOrigin.components.length === 3);
  origin.dispose();
}

// The raw PcaModel and PlsModel bindings take counts as JS numbers.
{
  const X = engine.snv(cal.X, cal.rows, cal.cols);
  const threw = (run) => {
    try {
      const out = run();
      out?.free?.();
      return false;
    } catch {
      return true;
    }
  };
  check("PlsModel.fit refuses 2^32 + 2 components (it used to wrap to 2)", threw(() => engine.PlsModel.fit(X, cal.y, cal.rows, cal.cols, 2 ** 32 + 2, false)));
  check("PlsModel.fit refuses 2.5 components", threw(() => engine.PlsModel.fit(X, cal.y, cal.rows, cal.cols, 2.5, false)));
  check("PlsModel.fit refuses 2^32 + 40 rows", threw(() => engine.PlsModel.fit(X, cal.y, 2 ** 32 + 40, cal.cols, 2, false)));
  check("PcaModel.fit refuses 2^32 + 3 components", threw(() => engine.PcaModel.fit(X, cal.rows, cal.cols, 2 ** 32 + 3)));
  check("PcaModel.fit refuses NaN components", threw(() => engine.PcaModel.fit(X, cal.rows, cal.cols, NaN)));
  const model = engine.PlsModel.fit(X, cal.y, cal.rows, cal.cols, 4, false);
  check("PlsModel.predict refuses 1.5 components", threw(() => model.predict(X, cal.rows, 1.5)));
  check("PlsModel.coef refuses 2^32 + 1 components", threw(() => model.coef(2 ** 32 + 1)));
  check("PlsModel.transform refuses -1 rows", threw(() => model.transform(X, -1)));
  check("PlsModel: whole counts work as before", model.predict(X, cal.rows, 4).length === cal.rows && model.coef(4).length === cal.cols);
  model.free();
  const pca = engine.PcaModel.fit(X, cal.rows, cal.cols, 3);
  check("PcaModel: whole counts work as before", pca.transform(X, cal.rows).length === 3 * cal.rows && threw(() => pca.diagnostics(X, 0.5)));
  pca.free();
}

// Options at the binding boundary: typed lists, out-of-range counts and
// sizes give typed errors, never a trap (which would kill the engine).
console.log("\nOption bounds:");
{
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal);
  const attempt = async (run) => {
    try {
      return await run();
    } catch (error) {
      return { error };
    }
  };
  const typed = await attempt(() => fitted.regressionInfluence(cal, { components: Float64Array.of(1, 3) }));
  check("components as a typed array", typed.paths?.map((p) => p.components).join() === "1,3", typed.error?.message);
  const latentTyped = await attempt(() => fitted.latentDiagnostics(undefined, { components: Int32Array.of(2) }));
  check("latentDiagnostics components as a typed array", latentTyped.components?.join() === "2", latentTyped.error?.message);
  const S = Array.from({ length: 10 }, (_, i) => [Math.sin(i), Math.cos(3 * i), i / 10]);
  const ellipseTyped = await attempt(() => pw.scoreEllipse(S, { components: Int32Array.of(1, 3) }));
  check("scoreEllipse components as a typed array", ellipseTyped.components?.join() === "1,3", ellipseTyped.error?.message);
  for (const numVertices of [100001, 2.5, 2 ** 32 + 5]) {
    await code(`scoreEllipse numVertices ${numVertices}`, () => pw.scoreEllipse(S, { numVertices }), "INVALID_OPTION");
  }
  check("scoreEllipse numVertices 100000 is drawn", (await attempt(() => pw.scoreEllipse(S, { numVertices: 100000 }))).curve?.length === 100000);
  const X = Float64Array.from(S.flat());
  const none = new Float64Array(0);
  const raw = (what, run) => {
    let ok = false;
    try {
      run()?.free?.();
    } catch (error) {
      ok = !(error instanceof WebAssembly.RuntimeError);
    }
    check(`raw ${what}: a typed error, not a trap`, ok);
  };
  raw("scoreEllipse numVertices 2^32 + 5", () => extra.scoreEllipse(X, 10, 3, Float64Array.of(1, 2), 0.95, none, 0, 0, 2 ** 32 + 5));
  raw("scoreEllipse numVertices 2^31", () => extra.scoreEllipse(X, 10, 3, Float64Array.of(1, 2), 0.95, none, 0, 0, 2 ** 31));
  raw("scoreEllipse component 2^32 + 1", () => extra.scoreEllipse(X, 10, 3, Float64Array.of(1, 2 ** 32 + 1), 0.95, none, 0, 0, 241));
  raw("scoreEllipse 2^32 + 3 point rows", () => extra.scoreEllipse(X, 10, 3, Float64Array.of(1, 2), 0.95, X, 2 ** 32 + 3, 3, 241));
  const Z = engine.snv(cal.X, cal.rows, cal.cols);
  const model = extra.PlsModel.fit(Z, cal.y, cal.rows, cal.cols, 3, false);
  const reads = [new Uint32Array(0), none, new Uint32Array(0)];
  raw("regressionInfluence components 2^32 + 1", () => model.regressionInfluence(Z, cal.rows, cal.y, Float64Array.of(2 ** 32 + 1), false, NaN, false, "[]", none, 0, none, none, ...reads));
  raw("regressionInfluence 1e300 rows", () => model.regressionInfluence(Z, 1e300, cal.y, none, false, NaN, false, "[]", none, 0, none, none, ...reads));
  raw("sampleDiagnostics response 2^32 + 1", () => model.sampleDiagnostics(Z, cal.rows, cal.y, none, 0, none, 0.95, 2 ** 32 + 1, false, "[]", none, 0, none, ...reads));
  raw("latentDiagnostics components 2^32 + 2", () => model.latentDiagnostics(Z, cal.rows, none, 0, none, 0, Float64Array.of(2 ** 32 + 2), 0.95));
  let message = "";
  try {
    model.regressionInfluence(Z, cal.rows, cal.y, none, false, NaN, true, "[]", Z, cal.cols, none, Float64Array.of(40), ...reads).free();
  } catch (error) {
    message = error.message;
  }
  check("raw refit row 40 of 40 refused with the 0-based range", /0 to 39 \(0-based\)/.test(message), message);
  raw("refit row 2^32 + 1", () => model.regressionInfluence(Z, cal.rows, cal.y, none, false, NaN, true, "[]", Z, cal.cols, none, Float64Array.of(2 ** 32 + 1)));
  check("the engine still works after the refusals", (await attempt(() => model.predict(Z, cal.rows, 3))).length === cal.rows);
  model.free();
  fitted.dispose();
}

// Glucose (786 x 2729, when tools/convert_glucose.py has written local-data):
// a PCR large enough for the leading-triplet SVD route passes PATworks'
// calibration check (its scores are those of transform).
const glucoseFile = root + "local-data/glucose.json";
let glucoseMeta = null;
try {
  glucoseMeta = JSON.parse(readFileSync(glucoseFile, "utf8"));
} catch {
  console.log("\nGlucose: local-data/glucose.json not found, skipped (see tools/convert_glucose.py).");
}
if (glucoseMeta) {
  console.log("\nGlucose, set 5 held out:");
  const buffer = readFileSync(root + "local-data/glucose.X.f64");
  const X = new Float64Array(buffer.buffer, buffer.byteOffset, buffer.length / 8);
  const data = new pw.Dataset({
    name: "glucose", axis: Float64Array.from(glucoseMeta.axis), axisName: "nm", axisUnit: "", responseName: "g/L", responseUnit: "",
    X: Float64Array.from(X), y: Float64Array.from(glucoseMeta.y), ids: glucoseMeta.y.map((_, i) => `G${i + 1}`),
    roles: glucoseMeta.batch.map((b) => (b === 5 ? "test" : "calibration")), sourceRows: glucoseMeta.y.map((_, i) => i), source: {},
  });
  const glucoseCal = data.role("calibration");
  for (const components of [8, 12]) {
    const fitted = await pw.pipeline(pw.pcr({ components })).fit(glucoseCal);
    const cook = await fitted.cooksDistance(glucoseCal);
    const table = await fitted.sampleDiagnostics(data);
    check(`raw pcr(${components}): cooksDistance and sampleDiagnostics accept the calibration rows`, cook.rows.every((r) => Number.isFinite(r.cooksDistance)) && table.rows.length === data.rows);
    fitted.dispose();
  }
}

console.log(failures ? `\n${failures} of ${checks} checks FAILED` : `\nAll ${checks} diagnostics checks passed.`);
process.exit(failures ? 1 : 0);
