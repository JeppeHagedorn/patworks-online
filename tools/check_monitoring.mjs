#!/usr/bin/env node
// Process monitoring through the public API (web/patworks.js) and the built
// WebAssembly module: batchMonitor, residualControlChart, kalmanFilter,
// kalmanModel, kalmanStream and alignMeasurements against
//   - the independent NumPy/SciPy reference of tools/make_monitoring_reference.py
//     (crates/patworks-core/tests/fixtures/monitoring_reference.json), and
//   - PATworks' own test cases and Kalman fixtures as transcribed by
//     tools/extract_monitoring_fixtures.py (monitoring_patworks.json);
// the streaming forms against the batch forms (bit for bit); Date clocks and
// minutes against numeric seconds; and the typed errors.
//
//   node tools/check_monitoring.mjs
//
// Exits non-zero when a check fails.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/" + name, "utf8"));
const ref = fixture("monitoring_reference.json");
const pat = fixture("monitoring_patworks.json");

let failures = 0;
const ok = (what, condition, detail = "") => {
  if (!condition) failures++;
  console.log(`    ${condition ? "ok  " : "FAIL"} ${what}${detail ? `  ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v === "Infinity" ? Infinity : v);
const flat = (v) => (Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v).flatMap(flat) : [num(v)]);
// Largest difference relative to max(|expected|, floor) (floor "abs": the
// absolute difference); NaN patterns must agree.
function worst(actual, expected, floor = 1) {
  const a = flat(actual);
  const e = flat(expected);
  if (a.length !== e.length) return Infinity;
  let w = 0;
  for (let i = 0; i < a.length; i++) {
    if (Number.isNaN(e[i]) || Number.isNaN(a[i])) {
      if (Number.isNaN(e[i]) !== Number.isNaN(a[i])) return Infinity;
      continue;
    }
    w = Math.max(w, Math.abs(a[i] - e[i]) / (floor === "abs" ? 1 : Math.max(Math.abs(e[i]), floor)));
  }
  return w;
}
const close = (what, actual, expected, limit, floor = 1) => {
  const w = worst(actual, expected, floor);
  ok(what, w <= limit, `worst ${w.toExponential(2)} (limit ${limit.toExponential(0)})`);
  return w;
};
const same = (what, a, b) => ok(what, JSON.stringify(a, (k, v) => (typeof v === "number" && !Number.isFinite(v) ? String(v) : v)) === JSON.stringify(b, (k, v) => (typeof v === "number" && !Number.isFinite(v) ? String(v) : v)));
async function throws(what, run, code, id) {
  try {
    await run();
    ok(what, false, "no error");
  } catch (error) {
    ok(what, error instanceof pw.PatworksError && (!code || error.code === code) && (!id || error.details?.id === id), `${error.code} ${error.details?.id ?? ""}${error instanceof pw.PatworksError ? "" : ` (${error.message})`}`);
  }
}
const matrix = (rows) => ({ X: Float64Array.from(rows.flat()), rows: rows.length, cols: rows[0].length });
const timer = () => {
  const t = performance.now();
  return () => `${(performance.now() - t).toFixed(0)} ms`;
};

// ------------------------------------------------------------ BatchMonitor
console.log("batchMonitor against NumPy (batch trajectories, Nomikos-MacGregor unfolding)");
{
  const traj = ref.batchTrajectories;
  const cal = matrix(traj.calibration);
  for (const [k, c] of traj.cases.entries()) {
    const o = c.options;
    const t = timer();
    const monitor = await pw.batchMonitor({ numComponents: o.numComponents, confidence: o.confidence, limitMethod: o.limitMethod, numBins: o.numBins, pseudoCount: o.pseudoCount }).fit(cal);
    const label = `case ${k} (${c.thresholdMethod}, A=${c.components})`;
    close(`${label}: held-out Q and T2`, [monitor.limitQ, monitor.limitT2], [c.limitQ, c.limitT2], 1e-10);
    close(`${label}: limits`, [monitor.qLimit, monitor.t2Limit], [c.qLimit, c.t2Limit], 1e-10);
    ok(`${label}: threshold method`, monitor.thresholdMethod === c.thresholdMethod, `${monitor.thresholdMethod}, ${t()}`);
    for (const [name, b] of Object.entries(c.batches)) {
      const r = await monitor.compare(matrix(traj.batches[name]));
      close(`${label} ${name}: Q, T2, PSI, shift`, [r.q, r.t2, r.psi, r.standardizedMeanShift], [b.q, b.t2, b.psi, b.standardizedMeanShift], 1e-9);
      same(`${label} ${name}: flags and bin counts`, [r.qExceeded, r.t2Exceeded, r.psiFlag, r.meanShiftFlag, r.batchBinCounts], [b.qExceeded, b.t2Exceeded, b.psiFlag, b.meanShiftFlag, b.batchBinCounts]);
    }
    monitor.dispose();
  }
}

console.log("\nbatchMonitor on a spectral run with MSC, spectrum by spectrum");
{
  const run = ref.spectralRun;
  const c = run.case;
  const axis = Float64Array.from(run.axis);
  const cal = { ...matrix(run.calibration), axis };
  const monitor = await pw.batchMonitor({ numComponents: c.options.numComponents, confidence: c.options.confidence, preprocessing: [pw.msc()] }).fit(cal);
  close("held-out Q and T2 with MSC refitted per fold", [monitor.limitQ, monitor.limitT2], [c.limitQ, c.limitT2], 1e-10);
  close("bin edges", monitor.binEdges.map((e) => e.slice(1, -1)), c.binEdges, 1e-14);
  for (const [name, b] of Object.entries(c.batches)) {
    const X = run.runs[name];
    const batch = await monitor.compare({ ...matrix(X), axis });
    close(`${name}: compare against NumPy`, [batch.q, batch.t2, batch.psi], [b.q, b.t2, b.psi], 1e-9);
    const stream = monitor.stream();
    const pushed = X.map((spectrum, i) => stream.push(spectrum, `${name}-${i}`));
    same(`${name}: stream equals compare, row by row (bit for bit)`, pushed.map((p) => [p.q, p.t2, p.qExceeded, p.t2Exceeded]), Array.from(batch.q, (q, i) => [q, batch.t2[i], batch.qExceeded[i], batch.t2Exceeded[i]]));
    const report = stream.summary();
    same(`${name}: stream summary equals compare`, [report.psi, report.standardizedMeanShift, report.batchBinCounts, report.psiFlag, report.meanShiftFlag, report.qExceededCount, report.t2ExceededCount], [batch.psi, batch.standardizedMeanShift, batch.batchBinCounts, batch.psiFlag, batch.meanShiftFlag, batch.qExceeded.filter(Boolean).length, batch.t2Exceeded.filter(Boolean).length]);
    stream.dispose();
    const prefix = monitor.stream();
    let done = 0;
    let w = 0;
    for (const p of b.prefixes) {
      while (done < p.rows) prefix.push(X[done++]);
      const r = prefix.summary();
      w = Math.max(w, worst([r.psi, r.standardizedMeanShift], [p.psi, p.standardizedMeanShift]));
    }
    ok(`${name}: PSI and shift of the first 1, 10, 30, 45, 60 spectra (NumPy)`, w <= 1e-10, `worst ${w.toExponential(2)}`);
    const first = pushed.findIndex((p) => p.alarm);
    console.log(`         first alarm at spectrum ${first} of ${X.length}`);
  }
  const empty = monitor.stream().summary();
  ok("an empty stream has NaN PSI", empty.samples === 0 && Number.isNaN(empty.psi[0]));
  await throws("other wavelengths are refused", () => monitor.compare({ ...matrix(run.runs.normal), axis: axis.map((v) => v + 1) }), "AXIS_MISMATCH");
  await throws("a spectrum of the wrong width", () => monitor.stream().push([1, 2, 3]), "INVALID_SHAPE", "patworks:estimator:FeatureMismatch");
}

console.log("\nbatchMonitor: PATworks' BatchMonitorTest");
{
  const c = pat.batchMonitor;
  const X = matrix(c.data.X);
  const m2 = await pw.batchMonitor({ numComponents: 2 }).fit(X);
  const id = await m2.compare(X);
  close("identical batch: zero shift and PSI, calibration Q and T2", [id.standardizedMeanShift, id.psi, id.q, id.t2], [[0, 0, 0, 0], [0, 0, 0, 0], m2.calibrationQ, m2.calibrationT2], 1e-12);
  const shifted = await m2.compare({ ...X, X: X.X.map((v) => v + 20) });
  ok("a shifted batch raises the mean-shift flag", shifted.meanShiftFlag);
  const loo = c.leaveOneOut;
  const m = await pw.batchMonitor({ numComponents: loo.numComponents, confidence: loo.confidence }).fit(X);
  close("cross-validated limits equal the hand leave-one-out", [m.limitQ, m.limitT2, m.qLimit, m.t2Limit], [loo.limitQ, loo.limitT2, loo.qLimit, loo.t2Limit], loo.absTol, "abs");
  const msc = c.mscPerFold;
  const mm = await pw.batchMonitor({ numComponents: msc.numComponents, confidence: msc.confidence, preprocessing: [pw.msc()] }).fit(matrix(c.scatterData.X));
  close("MSC refitted in every held-out fit", [mm.limitQ, mm.limitT2], [msc.limitQ, msc.limitT2], msc.relTol);
  const two = c.psiTwoBins;
  const mp = await pw.batchMonitor({ numComponents: 1, numBins: 2, pseudoCount: 0.5 }).fit(two.X);
  const rp = await mp.compare(two.new);
  close("smoothed two-bin PSI", rp.psi, [two.psi], two.tol);
  const deg = c.degenerate;
  const md = await pw.batchMonitor({ numComponents: 2, confidence: 0.99 }).fit(deg.X);
  ok("a degenerate held-out fit warns and ranks the other rows", md.warnings.length === 1 && Number.isNaN(md.limitT2[0]) && md.thresholdMethod.includes(deg.contains), md.thresholdMethod);
  const fb = await pw.batchMonitor({ numComponents: 2 }).fit(c.fallback.X);
  ok("too few rows fall back to resubstitution", fb.thresholdMethod === c.fallback.thresholdMethod && /LimitFallback/.test(fb.warnings[0]));
  const pre = c.prefix;
  const mpre = await pw.batchMonitor({ numComponents: 1, preprocessing: [pw.selectFeatures({ features: [0, 2] }), pw.standardScale({ withStd: false })] }).fit({ ...X, axis: Float64Array.from(pre.axis) });
  same("a selector keeps its axis", Array.from(mpre.axis), pre.expectedAxis);
  await throws("unknown option", () => pw.batchMonitor({ components: 2 }), "INVALID_OPTION");
  await throws("NumBins below 2", () => pw.batchMonitor({ numBins: 1 }), "INVALID_OPTION", "MATLAB:validators:mustBeInteger");
  await throws("Confidence 1", () => pw.batchMonitor({ confidence: 1 }), "INVALID_OPTION", "MATLAB:validators:mustBeGreaterThan");
  await throws("a model as preprocessing", () => pw.batchMonitor({ preprocessing: [pw.pls({ components: 2 })] }), "INVALID_OPTION");
  await throws("one calibration row", () => pw.batchMonitor().fit([[1, 2, 3]]), "TOO_FEW_ROWS", "patworks:monitoring:Samples");
  await throws("non-finite calibration", () => pw.batchMonitor().fit([[1, NaN], [2, 3], [4, 5]]), "NON_FINITE", "MATLAB:validators:mustBeFinite");
}

// ------------------------------------------------------ ResidualControlChart
console.log("\nresidualControlChart against NumPy (drift, step and noise; missing checks)");
{
  const cc = ref.controlChart;
  for (const [k, c] of cc.cases.entries()) {
    const o = c.options;
    const template = pw.residualControlChart({ lambda: o.lambda, limitMultiplier: o.limitMultiplier, allowance: o.allowance, decisionInterval: o.decisionInterval });
    const chart = template.fit(cc.reference, o.target === null ? {} : { target: o.target });
    const r = chart.update(cc.residuals);
    close(`case ${k}: EWMA, limits and CUSUM`, [r.ewma, r.lowerLimit, r.upperLimit, r.cusumPositive, r.cusumNegative], [c.ewma, c.lower, c.upper, c.cusumPositive, c.cusumNegative], 1e-12);
    same(`case ${k}: alarms and counts`, [r.ewmaAlarm, r.cusumAlarm, r.validCount], [c.ewmaAlarm, c.cusumAlarm, c.validCount]);
    ok(`case ${k}: update leaves the chart, returns the next`, chart.rowsSeen === 0 && r.chart.rowsSeen === cc.residuals.length);
    const stream = chart.stream();
    const rows = cc.residuals.map((row) => stream.push(row));
    same(`case ${k}: stream equals update (bit for bit)`, rows.map((x) => [x.ewma, x.upperLimit, x.cusumPositive, x.cusumNegative, x.ewmaAlarm, x.cusumAlarm, x.validCount]), r.ewma.map((_, i) => [r.ewma[i], r.upperLimit[i], r.cusumPositive[i], r.cusumNegative[i], r.ewmaAlarm[i], r.cusumAlarm[i], r.validCount[i]]));
    const first = rows.findIndex((x) => x.alarm);
    console.log(`         first alarm at check ${first}`);
    stream.dispose();
  }
  const p = pat.controlChart;
  const rc = p.recurrences;
  const chart = pw.residualControlChart(rc.options).fit(rc.reference);
  const r = chart.update(rc.residuals);
  same("PATworks hand calculation (exact)", [r.ewma.flat(), r.upperLimit.flat(), r.cusumPositive.flat(), r.cusumNegative.flat(), r.cusumAlarm.flat(), r.ewmaAlarm.flat(), r.chart.rowsSeen], [rc.ewma, rc.upperLimit, rc.cusumPositive, rc.cusumNegative, rc.cusumAlarm, rc.ewmaAlarm, rc.rowsSeen]);
  const ch = p.chunks;
  const c2 = pw.residualControlChart().fit(ch.reference);
  const whole = c2.update(ch.residuals);
  const head = c2.update(ch.residuals.slice(0, 2));
  const tail = head.chart.update(ch.residuals.slice(2));
  same("chunks continue the chart (PATworks)", [tail.row, tail.ewma, tail.chart.validCount, tail.validCount[0]], [ch.tailRows0Based, whole.ewma.slice(2), ch.validCount, ch.tailFirstValidCount]);
  const tg = p.target;
  const base = pw.residualControlChart(tg.options);
  ok("a target of 0 exposes a bias (PATworks)", base.fit(tg.reference, { target: 0 }).update(tg.residual).ewmaAlarm[0][0] === true && base.fit(tg.reference).update(tg.residual).ewmaAlarm[0][0] === false);
  for (const e of p.errors.fit) await throws(`fit refused: ${JSON.stringify(e.reference.slice(0, 3))}…`, () => pw.residualControlChart().fit(e.reference), "INVALID_REFERENCE", e.id);
  await throws("update before fit", () => pw.residualControlChart().update(1), "NOT_FITTED", p.errors.unfitted);
  const fitted = pw.residualControlChart().fit(p.errors.chartReference);
  await throws("two columns for one response", () => fitted.update([[1, 2]]), "INVALID_SHAPE", "patworks:monitoring:ChartWidth");
  await throws("an infinite residual", () => fitted.update(Infinity), "NON_FINITE", "patworks:monitoring:Residuals");
  await throws("lambda above 1", () => pw.residualControlChart({ lambda: 1.5 }), "INVALID_OPTION", "MATLAB:validators:mustBeLessThanOrEqual");
  await throws("a target per response of the wrong length", () => pw.residualControlChart().fit([[0, 1], [1, 2], [2, 0]], { target: [0, 0, 0] }), "INVALID_OPTION", "patworks:monitoring:ChartTarget");
}

// ------------------------------------------------------------------ Kalman
console.log("\nkalmanFilter against NumPy and Van Loan's discretisation");
const kalmanFields = ["priorState", "priorCovariance", "state", "covariance", "innovation", "innovationCovariance", "gain"];
{
  const k = ref.kalman;
  const fx = k.fixed;
  const r = await pw.kalmanFilter(fx.Z, { F: fx.F, H: fx.H, Q: fx.Q, R: fx.R, x0: fx.x0, P0: fx.P0 });
  close("fixed steps, 3 states, 2 channels with gaps", kalmanFields.map((f) => r[f]), kalmanFields.map((f) => fx[f]), 1e-11);
  same("updated rows", r.updated, fx.updated);
  for (const name of ["randomWalk", "constantVelocity"]) {
    const e = k[name];
    const opts = { model: pw.kalmanModel(e.model, e.q), H: e.H, R: e.R, x0: e.x0, P0: e.P0, times: e.times, initialTime: e.initialTime };
    const t = await pw.kalmanFilter(e.Z, opts);
    close(`${name} on irregular times with gaps`, kalmanFields.map((f) => t[f]), kalmanFields.map((f) => e[f]), 1e-11);
    ok(`${name}: final time`, t.finalState.time === e.times.at(-1));
    // Streaming, one observation at a time, equals the batch (bit for bit).
    const s = pw.kalmanStream({ model: opts.model, H: e.H, R: e.R, x0: e.x0, P0: e.P0, initialTime: e.initialTime });
    const steps = e.Z.map((z, i) => s.push(z, e.times[i]));
    same(`${name}: stream equals batch`, kalmanFields.map((f) => steps.map((x) => x[f])), kalmanFields.map((f) => t[f]));
    same(`${name}: stream final state`, s.finalState, t.finalState);
    s.dispose();
  }
  const cv = pw.kalmanModel("constantVelocity", k.constantVelocity.q);
  close("kalmanModel against Van Loan", k.constantVelocity.vanLoan.map((v) => [cv.F(v.dt), cv.Q(v.dt)]), k.constantVelocity.vanLoan.map((v) => [v.F, v.Q]), 1e-12, 1e-12);
}

console.log("\nkalmanFilter: PATworks' KalmanFilterTest and its NumPy fixtures");
{
  const k = pat.kalman;
  const fixedRef = k.reference;
  const Z = fixedRef.Z.map((row, i) => row.map((v, j) => (fixedRef.Missing[i][j] ? NaN : v)));
  const base = { F: fixedRef.F, H: fixedRef.H, Q: fixedRef.Q, R: fixedRef.R, x0: fixedRef.x0, P0: fixedRef.P0 };
  const r = await pw.kalmanFilter(Z, base);
  // The fixture stores matrices column-major and 0 for missing channels.
  const T = Z.length;
  const cm = (m) => m[0].map((_, j) => m.map((row) => row[j])).flat();
  const st = k.fixedReference.stateTol;
  close("constant velocity, missing channels: states (PATworks fixture)", [r.priorState, r.state], [fixedRef.PriorState, fixedRef.State], st[1], st[0] / st[1]);
  const ct = k.fixedReference.covarianceTol;
  close("covariances and gains (PATworks fixture)", [r.priorCovariance.map(cm), r.covariance.map(cm), r.gain.map(cm)], [fixedRef.PriorCovariance, fixedRef.Covariance, fixedRef.Gain], ct[1], ct[0] / ct[1]);
  same("rows 5, 18 and 19 only predict", r.updated.map((u, i) => (u ? -1 : i)).filter((i) => i >= 0), k.fixedReference.notUpdated0Based);
  close("pinned final state", r.finalState.state, k.fixedReference.pinnedFinal, k.fixedReference.pinnedTol, "abs");
  const parts = [];
  let state = { x0: base.x0, P0: base.P0 };
  for (const [a, b] of [[0, 5], [5, 11], [11, T]]) {
    const part = await pw.kalmanFilter(Z.slice(a, b), { ...base, ...state });
    parts.push(part);
    state = { x0: part.finalState.state, P0: part.finalState.covariance };
  }
  same("a run continued from finalState equals one run", [kalmanFields.map((f) => parts.flatMap((p) => p[f])), parts.at(-1).finalState], [kalmanFields.map((f) => r[f]), r.finalState]);
  for (const name of ["RandomWalk", "ConstantVelocity"]) {
    const e = k.irregular[name];
    const key = name === "RandomWalk" ? "randomWalk" : "constantVelocity";
    const Zi = e.Z.map((row, i) => row.map((v, j) => (e.Missing[i][j] ? NaN : v)));
    const t = await pw.kalmanFilter(Zi, { model: pw.kalmanModel(key, e.q), H: e.H, R: e.R, x0: e.x0, P0: e.P0, times: e.Times, initialTime: e.InitialTime });
    const c = k[key];
    close(`${name} (PATworks irregular fixture): states`, [t.priorState, t.state], [e.PriorState, e.State], c.relTol, c.absTol / c.relTol);
    close(`${name}: covariances`, [t.priorCovariance.map(cm), t.covariance.map(cm)], [e.PriorCovariance, e.Covariance], c.relTol, c.absTol / c.relTol);
    close(`${name}: pinned final state`, [t.finalState.state, cm(t.finalState.covariance)], [c.finalState, c.finalCovariance], c.relTol);
    ok(`${name}: final time`, t.finalState.time === c.finalTime);
    // Dates as the clock (the fixture's times are whole milliseconds, as
    // durationAndDatetimeTimesEqualNumericSeconds needs).
    const start = Date.UTC(2026, 2, 1, 8);
    const d = await pw.kalmanFilter(Zi, { model: pw.kalmanModel(key, e.q), H: e.H, R: e.R, x0: e.x0, P0: e.P0, times: e.Times.map((x) => new Date(start + x * 1000)), initialTime: new Date(start + e.InitialTime * 1000) });
    close(`${name}: Dates give the numeric run`, kalmanFields.map((f) => d[f]), kalmanFields.map((f) => t[f]), 1e-12, 1e-14);
    ok(`${name}: final time as a Date`, d.finalState.time instanceof Date && d.finalState.time.getTime() === start + c.finalTime * 1000);
  }
  const sc = k.scalar;
  const s = await pw.kalmanFilter([4, null], { F: 1, H: 1, Q: 1, R: 2, x0: 0, P0: 1 });
  same("scalar hand calculation (PATworks)", [s.priorState.flat(), s.gain.flat(2), s.state.flat(), s.covariance.flat(2), s.updated], [sc.priorState, sc.gain, sc.state, sc.covariance, sc.updated]);
  const em = k.empty;
  const none = await pw.kalmanFilter([], { F: em.F, H: em.H, Q: em.Q, R: em.R, x0: em.x0, P0: em.P0 });
  same("no observations return the initial state (PATworks)", [none.state.length, none.finalState.state, none.finalState.covariance], [0, em.x0, em.P0]);
  const dims = k.dimensions;
  for (const [i, e] of dims.cases.entries()) {
    const H = e.H.rows === 0 ? [] : e.H;
    await throws(`dimension error ${i + 1}`, () => pw.kalmanFilter(e.Z, { F: e.F, H, Q: e.Q, R: e.R, x0: e.x0, P0: e.P0 }), "INVALID_SHAPE", dims.id);
  }
  for (const [i, e] of k.covariances.cases.entries()) {
    await throws(`covariance error ${i + 1}`, () => pw.kalmanFilter([1, 2], { F: [[1, 0], [0, 1]], H: [[1, 0]], Q: e.Q, R: e.R, x0: [0, 0], P0: e.P0 }), "INVALID_COVARIANCE", k.covariances.id);
  }
  await throws("an infinite observation", () => pw.kalmanFilter([1, Infinity], { F: 1, H: 1, Q: 1, R: 1, x0: 0, P0: 1 }), "NON_FINITE", "patworks:monitoring:KalmanObservations");
  await throws("a singular innovation", () => pw.kalmanFilter([1], { F: 1, H: 1, Q: 0, R: 0, x0: 0, P0: 0 }), "SINGULAR", "patworks:monitoring:KalmanSingularInnovation");
  await throws("overflow", () => pw.kalmanFilter([null, null, null], { F: 1e200, H: 1, Q: 1, R: 1, x0: 1, P0: 1 }), "NON_FINITE", "patworks:monitoring:KalmanNonFinite");
  const walk = pw.kalmanModel("randomWalk", 0.1);
  const at = (times, more = {}) => pw.kalmanFilter([1, 2, 3], { model: walk, H: 1, R: 1, x0: 0, P0: 1, times, ...more });
  for (const e of k.timeErrors.cases.filter((c) => !c.model)) {
    await throws(`times ${JSON.stringify(e.times)} from ${e.initialTime}`, () => at(e.times.map(num), e.initialTime === undefined ? {} : { initialTime: num(e.initialTime) }), "INVALID_TIME", e.id);
  }
  await throws("a function F without times", () => pw.kalmanFilter([1, 2, 3], { model: walk, H: 1, R: 1, x0: 0, P0: 1 }), "INVALID_TIME", "patworks:monitoring:KalmanTimes");
  await throws("constant F and Q with times", () => at([1, 2, 3], { model: undefined, F: 1, Q: 0.1, initialTime: 0 }), "INVALID_TIME", "patworks:monitoring:KalmanTimes");
  await throws("Dates against a numeric initial time", () => at([1, 2, 3].map((s) => new Date(s * 1000)), { initialTime: 0 }), "INVALID_TIME", "patworks:monitoring:KalmanTimes");
  const me = k.modelErrors;
  const timed = (F, Q) => pw.kalmanFilter([1, 2, 3], { F, Q, H: 1, R: 1, x0: 0, P0: 1, times: me.times, initialTime: 0 });
  await throws("F(dt) of the wrong size", () => timed((dt) => [[1, dt]], 0.1), "INVALID_MODEL", me.model);
  await throws("Q(dt) returning text", () => timed(1, () => "1"), "INVALID_MODEL", me.model);
  await throws("Q(dt) negative from the third step", () => timed(1, (dt) => 2 - dt), "INVALID_COVARIANCE", me.covariance);
  const two = await pw.kalmanFilter([1, 2], { F: 1, Q: (dt) => 2 - dt, H: 1, R: 1, x0: 0, P0: 1, times: me.times.slice(0, 2), initialTime: 0 });
  close("Q(dt) evaluated per step (PATworks)", two.priorCovariance.flat(2), me.priorCovariance, me.relTol);
  await throws("kalmanModel name", () => pw.kalmanModel("constantAcceleration", 1), "INVALID_OPTION", "MATLAB:validators:mustBeMember");
  await throws("kalmanModel q", () => pw.kalmanModel("randomWalk", -1), "INVALID_OPTION", "MATLAB:validators:mustBeNonnegative");
  const stream = pw.kalmanStream({ model: walk, H: 1, R: 1, x0: 0, P0: 1, initialTime: 0 });
  stream.push(1, 1);
  await throws("a stream refuses a time not after the last", () => stream.push(2, 1), "INVALID_TIME", "patworks:monitoring:KalmanTimeOrder");
}

// ------------------------------------------------------- alignMeasurements
console.log("\nalignMeasurements against an independent implementation");
const columns = (t) => ({ RunID: t.run, ScanID: t.id, ScanTime: t.time.map(num), ...(t.start ? { ExposureStart: t.start, ExposureEnd: t.end } : {}), ...(t.excluded ? { Excluded: t.excluded } : {}), ...(t.sequence ? { Sequence: t.sequence } : {}) });
const sampleColumns = (t) => ({ RunID: t.run, SampleID: t.id, SampleTime: t.time.map(num), ...(t.available ? { AvailableTime: t.available.map(num) } : {}), ...(t.role ? { Role: t.role } : {}), ...(t.value ? { Value: t.value } : {}) });
function checkAlignment(label, r, e) {
  const m = r.matched;
  close(`${label}: windows`, [m.map((x) => x.correctedTime), m.map((x) => x.windowStart), m.map((x) => x.windowEnd)], [e.correctedTime, e.windowStart, e.windowEnd], 1e-14);
  same(`${label}: counts, status and reasons`, [m.map((x) => x.numScans), m.map((x) => x.adequate), m.map((x) => x.status), m.map((x) => x.reason)], [e.numScans, e.adequate, e.status, e.reason]);
  close(`${label}: coverage`, m.map((x) => x.coverage), e.coverage, 1e-14);
  const byRow = e.weights.map((_, i) => r.weights.entries.filter((w) => w[0] === i).map((w) => [w[1], w[2]]));
  close(`${label}: weights`, byRow, e.weights, 1e-14);
  close(`${label}: averaged`, rowsOfAveraged(r.averaged), e.averaged, 1e-13);
  if (e.usableFrom) {
    close(`${label}: usable from`, m.map((x) => x.usableFrom), e.usableFrom, 0);
    same(`${label}: availability`, r.availability.map((a) => [a.runId, a.scanId, a.time, a.availableSampleIds, a.pendingSampleIds, a.latestSampleId, Number.isNaN(a.latestValue) ? null : a.latestValue]), e.availability.map((a) => [a.run, a.scanId, a.time, a.available, a.pending, a.latest, a.latestValue]));
  }
}
const rowsOfAveraged = (a) => Array.from({ length: a.rows }, (_, i) => Array.from(a.X.slice(i * a.cols, (i + 1) * a.cols)));
{
  const p = ref.alignment.points;
  const when = p.predictionTimes.map(([RunID, Time]) => ({ RunID, Time }));
  const t = timer();
  const r = await pw.alignMeasurements(columns(p.scans), sampleColumns(p.samples), p.window, { lag: p.lag, minScans: p.minScans, causal: true, predictionTimes: when, values: p.values });
  checkAlignment(`points with prediction times (${t()})`, r, p.withTimes);
  const every = await pw.alignMeasurements(columns(p.scans), sampleColumns(p.samples), p.window, { lag: p.lag, minScans: p.minScans, causal: true, values: p.values });
  checkAlignment("points at every scan", every, p.everyScan);
  const x = ref.alignment.exposures;
  const o = await pw.alignMeasurements(columns(x.scans), sampleColumns(x.samples), x.window, { lag: x.lag, minScans: x.minScans, minCoverage: x.minCoverage, aggregation: "overlap", causal: true, values: x.values });
  checkAlignment("exposures, overlap weights", o, x.overlap);
  const mean = await pw.alignMeasurements(columns(x.scans), sampleColumns(x.samples), x.window, { lag: x.lag, minScans: x.minScans, values: x.values });
  checkAlignment("exposures, equal weights", mean, x.mean);
  // As rows of objects, in minutes, and with Dates: the same alignment.
  const rows = p.scans.run.map((_, i) => ({ runId: p.scans.run[i], scanId: p.scans.id[i], scanTime: p.scans.time[i] / 60, excluded: p.scans.excluded[i] }));
  const samples = p.samples.run.map((_, i) => ({ runId: p.samples.run[i], sampleId: p.samples.id[i], sampleTime: num(p.samples.time[i]) / 60, availableTime: num(p.samples.available[i]) / 60, role: p.samples.role[i], value: p.samples.value[i] }));
  const minutes = await pw.alignMeasurements(rows, samples, p.window / 60, { lag: p.lag / 60, minScans: p.minScans, timeUnit: "minutes", causal: true, values: p.values });
  same("rows of objects in minutes: the same contributors", minutes.audit.map((a) => [a.sampleId, a.scanId, a.included]), every.audit.map((a) => [a.sampleId, a.scanId, a.included]));
  close("rows of objects in minutes: the same averages", rowsOfAveraged(minutes.averaged), rowsOfAveraged(every.averaged), 1e-12);
  const start = Date.UTC(2026, 2, 1, 8);
  const date = (s) => (Number.isNaN(num(s)) ? null : new Date(start + num(s) * 1000));
  const dated = await pw.alignMeasurements({ ...columns(p.scans), ScanTime: p.scans.time.map(date) }, { ...sampleColumns(p.samples), SampleTime: p.samples.time.map(date), AvailableTime: p.samples.available.map(date) }, p.window, { lag: p.lag, minScans: p.minScans, causal: true, values: p.values });
  same("Dates: the same contributors and availability", [dated.audit.map((a) => [a.sampleId, a.scanId, a.weight]), dated.availability.map((a) => a.availableSampleIds)], [every.audit.map((a) => [a.sampleId, a.scanId, a.weight]), every.availability.map((a) => a.availableSampleIds)]);
  ok("Dates: times come back as Dates", dated.matched[0].windowStart instanceof Date && dated.settings.clock === "datetime" && dated.matched[0].windowStart.getTime() === start + p.withTimes.windowStart[0] * 1000);
}

console.log("\nalignMeasurements: PATworks' MeasurementAlignmentTest");
{
  const c = pat.alignment;
  const imp = c.impulse;
  const r = await pw.alignMeasurements(columns(imp.scans), sampleColumns(imp.samples), imp.window, { lag: imp.lag, values: imp.values });
  same("impulse: windows [55,65), [60,70), [65,75)", [r.matched.map((m) => m.windowStart), r.matched.map((m) => m.windowEnd), r.matched.map((m) => m.numScans)], [imp.windowStart, imp.windowEnd, imp.numScans]);
  close("impulse: weight 1/10 at the boundary tie", r.averaged.X, imp.averaged, imp.averagedTol, "abs");
  same("impulse: contributors of at100", r.audit.filter((a) => a.sampleId === "at100").map((a) => a.scanId), imp.at100);
  const ex = c.exposures;
  const o = await pw.alignMeasurements(columns(ex.scans), sampleColumns(ex.samples), ex.window, { lag: ex.lag, aggregation: "overlap", values: ex.values });
  close("exposures: overlap weights, coverage, average (PATworks)", [o.audit.map((a) => a.weight), o.matched[0].coverage, o.averaged.X], [ex.overlapWeight, ex.coverage, [ex.overlapAveraged]], 1e-12);
  const g = c.gaps;
  const gr = await pw.alignMeasurements(columns(g.scans), sampleColumns(g.samples), g.window, { minScans: g.minScans });
  same("gaps, exclusions and unmatched samples have reasons", [gr.matched.map((m) => m.status), gr.matched.map((m) => m.reason), gr.matched.map((m) => m.numScans)], [g.status, g.reason, g.numScans]);
  const gap = gr.audit.filter((a) => a.sampleId === "gap");
  ok("a sample without candidates has one audit row", gap.length === 1 && gap[0].scanId === null && Number.isNaN(gap[0].weight) && gap[0].note === "no scans in window (gap)");
  const ca = c.causal;
  const when = ca.when.map((Time) => ({ RunID: "r", Time }));
  const cr = await pw.alignMeasurements(columns(ca.scans), sampleColumns(ca.samples), ca.window, { causal: true, predictionTimes: when });
  same("causal availability (PATworks)", [cr.matched.map((m) => m.updateStatus), cr.availability.map((a) => a.availableSampleIds), cr.availability.map((a) => a.pendingSampleIds), cr.availability.map((a) => a.latestSampleId)], [ca.updateStatus, ca.available, ca.pending, ca.latest]);
  close("causal: usable from and latest value", [cr.matched.map((m) => m.usableFrom), cr.availability.map((a) => a.latestValue)], [ca.usableFrom, ca.latestValue], 0);
  const st = c.settings;
  for (const e of st.cases) {
    const samples = { ...sampleColumns(st.samples), ...(e.available ? { AvailableTime: e.available } : {}), ...(e.role ? { Role: e.role } : {}) };
    const options = { ...(e.aggregation ? { aggregation: e.aggregation } : {}), ...(e.minCoverage ? { minCoverage: e.minCoverage } : {}), ...(e.causal ? { causal: true } : {}), ...(e.predictionTimes ? { predictionTimes: [{ RunID: e.predictionTimes[0][0], Time: e.predictionTimes[0][1] }] } : {}), ...(e.values ? { values: e.values } : {}), ...(e.lag !== undefined ? { lag: num(e.lag) } : {}) };
    await throws(`refused: ${e.id.split(":").at(-1)} (${Object.keys(options).concat(e.available ? ["available"] : [], e.role ? ["role"] : []).join(", ") || `window ${e.window}`})`, () => pw.alignMeasurements(columns(st.scans), samples, e.window ?? st.window, options), undefined, e.id);
  }
  const ce = c.clockErrors;
  await throws("duplicate scan times", () => pw.alignMeasurements(columns(ce.duplicate), sampleColumns(ce.sample), ce.window), "INVALID_TIME", "patworks:monitoring:AlignDuplicateTime");
  await throws("a reversed clock", () => pw.alignMeasurements(columns(ce.reversed), sampleColumns(ce.sample), ce.window), "INVALID_TIME", "patworks:monitoring:AlignReversedClock");
  await throws("a Date sample time on a numeric clock", () => pw.alignMeasurements(columns(ce.twoRuns), { RunID: ["r"], SampleID: ["a"], SampleTime: [new Date(3000)] }, ce.window), "INVALID_TIME", "patworks:monitoring:AlignClock");
  await throws("a missing column", () => pw.alignMeasurements({ RunID: ["r"], ScanTime: [1] }, sampleColumns(ce.sample), 2), "INVALID_OPTION", "patworks:monitoring:AlignColumns");
  const kept = await pw.alignMeasurements(columns(c.kept.scans), [{ RunID: "r", SampleID: "a", SampleTime: 5, Value: 3.5, Operator: "JD" }], c.kept.window);
  ok("other sample columns are kept", kept.matched[0].Operator === "JD" && kept.matched[0].Value === 3.5 && kept.averaged === null && kept.availability === null);
  const numeric = await pw.alignMeasurements({ RunID: [1, 1], ScanID: [0.1, 2], ScanTime: [0, 1] }, { RunID: [1], SampleID: [7], SampleTime: [0.5] }, 2);
  ok("numeric identifiers are kept as given", numeric.audit.map((a) => a.scanId).join() === "0.1,2");
}

// ------------------------------------------------- edge cases (review of c4e1b32)
console.log("\nedge cases: sizes, streams, disposal, tables");
{
  // A fixed pseudo-random calibration (no Math.random: reproducible).
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const cal = Array.from({ length: 30 }, () => Array.from({ length: 6 }, rand));
  const wide = Array.from({ length: 30 }, () => Array.from({ length: 50 }, rand));
  // 1. Counts too large for memory are refused before anything is allocated,
  // and every numeric option either works or is a typed refusal.
  for (const numBins of [2 ** 32 + 5, 1e9, 1e7, 2 ** 20 + 1]) {
    await throws(`numBins ${numBins} refused`, () => pw.batchMonitor({ numBins }).fit(cal), "INVALID_OPTION", "patworks:monitoring:TooManyBins");
  }
  await throws("numBins x variables beyond 2^20 refused", () => pw.batchMonitor({ numBins: 30000, limitMethod: "resubstitution" }).fit(wide), "INVALID_OPTION", "patworks:monitoring:TooManyBins");
  const t = timer();
  const big = await pw.batchMonitor({ numBins: 20000, limitMethod: "resubstitution" }).fit(wide);
  ok("20000 bins x 50 variables still fit", big.binEdges.length === 50, t());
  const extremes = [0, -1, 0.5, NaN, Infinity, -Infinity, 1e300, 2 ** 53, 2 ** 32 + 5, "3", null];
  let untyped = [];
  const sweep = async (label, run) => {
    for (const v of extremes) {
      try {
        await run(v);
      } catch (error) {
        if (!(error instanceof pw.PatworksError) || error.code === "ENGINE_FAILED") untyped.push(`${label}=${String(v)}: ${error.code ?? error.message}`);
      }
    }
  };
  for (const key of ["numComponents", "numBins", "confidence", "pseudoCount", "psiThreshold", "meanShiftThreshold"]) await sweep(`batchMonitor ${key}`, (v) => pw.batchMonitor({ [key]: v }).fit(cal));
  for (const key of ["lambda", "limitMultiplier", "allowance", "decisionInterval"]) await sweep(`chart ${key}`, (v) => pw.residualControlChart({ [key]: v }).fit([1, 2, 4]).update([3]));
  for (const key of ["F", "Q", "R", "P0", "x0", "H", "tolerance"]) await sweep(`kalman ${key}`, (v) => pw.kalmanFilter([1, 2], { F: 1, H: 1, Q: 0.1, R: 1, x0: 0, P0: 1, [key]: v }));
  await sweep("kalmanModel q", (v) => pw.kalmanModel("randomWalk", v));
  const scans = { RunID: Array(10).fill("R"), ScanID: Array.from({ length: 10 }, (_, i) => i), ScanTime: Array.from({ length: 10 }, (_, i) => 5 * i) };
  const sample = { RunID: ["R"], SampleID: [1], SampleTime: [20], AvailableTime: [21] };
  for (const key of ["lag", "minScans", "minCoverage"]) await sweep(`align ${key}`, (v) => pw.alignMeasurements(scans, sample, 10, { [key]: v }));
  await sweep("align window", (v) => pw.alignMeasurements(scans, sample, v));
  ok("every extreme option value works or is a typed refusal (no engine trap)", untyped.length === 0, untyped.slice(0, 3).join("; "));

  // 2. A stream checks each spectrum exactly as compare() does.
  const monitor = await pw.batchMonitor({ numComponents: 2 }).fit(cal);
  const withNull = cal[3].slice();
  withNull[2] = null;
  await throws("compare refuses a missing value", () => monitor.compare([withNull]), "NON_FINITE");
  await throws("stream.push refuses a missing value (not read as 0)", () => monitor.stream().push(withNull), "NON_FINITE");
  await throws("stream.push refuses numeric strings", () => monitor.stream().push(cal[3].map(String)), "INVALID_INPUT");
  await throws("compare refuses numeric strings", () => monitor.compare([cal[3].map(String)]), "INVALID_INPUT");
  await throws("stream.push refuses undefined", () => monitor.stream().push(undefined), "INVALID_INPUT");
  // 11. The stream keeps no rows: its summary costs the same after many spectra.
  const live = monitor.stream();
  for (let i = 0; i < 20000; i++) live.push(cal[i % 30]);
  const tSum = performance.now();
  for (let i = 0; i < 200; i++) live.summary();
  const perSummary = (performance.now() - tSum) / 200;
  const summary = live.summary();
  ok("a summary after 20000 spectra is cheap and complete", summary.samples === 20000 && !("q" in summary) && perSummary < 5, `${perSummary.toFixed(3)} ms per summary`);
  // 7. Disposed handles.
  live.dispose();
  live.dispose();
  await throws("a disposed monitor stream", () => live.push(cal[0]), "STALE_HANDLE");
  await throws("a disposed monitor stream's summary", () => live.summary(), "STALE_HANDLE");
  const chart = pw.residualControlChart().fit([1, 2, 3, 5]);
  const cs = chart.stream();
  await throws("chart stream push(undefined)", () => cs.push(undefined), "INVALID_INPUT");
  cs.dispose();
  cs.dispose();
  await throws("a disposed chart stream", () => cs.push(1), "STALE_HANDLE");
  chart.dispose();
  chart.dispose();
  await throws("a disposed chart: update", () => chart.update([1]), "STALE_HANDLE");
  await throws("a disposed chart: stream", () => chart.stream(), "STALE_HANDLE");
  await throws("a disposed chart: responses", () => chart.responses, "STALE_HANDLE");
  const ks = pw.kalmanStream({ F: 1, H: 1, Q: 0.01, R: 0.04, x0: 2, P0: 1 });
  // 5. A refused push does not advance the step count.
  const first = ks.push(2.1);
  await throws("an infinite observation in a stream", () => ks.push(Infinity), "NON_FINITE");
  const second = ks.push(2.2);
  const batch = await pw.kalmanFilter([2.1, 2.2], { F: 1, H: 1, Q: 0.01, R: 0.04, x0: 2, P0: 1 });
  ok("the step count skips refused rows", first.step === 0 && second.step === 1 && second.state[0] === batch.state[1][0]);
  // 6. The stream accepts what kalmanFilter accepts.
  await throws("kalmanStream refuses a numeric string", () => ks.push("7"), "INVALID_INPUT");
  await throws("kalmanFilter refuses a numeric string", () => pw.kalmanFilter(["7"], { F: 1, H: 1, Q: 0.01, R: 0.04, x0: 2, P0: 1 }), "INVALID_INPUT");
  const timedStream = pw.kalmanStream({ F: () => 1, H: 1, Q: 0.01, R: 0.04, x0: 2, P0: 1, initialTime: 0 });
  await throws("kalmanStream refuses a time given as text", () => timedStream.push(7, "1"), "INVALID_TIME", "patworks:monitoring:KalmanTimes");
  await throws("kalmanStream refuses a time given as a list", () => timedStream.push(7, [5]), "INVALID_TIME", "patworks:monitoring:KalmanTimes");
  ok("after refused rows the timed stream starts at step 0", timedStream.push(7, 1).step === 0);
  ks.dispose();
  ks.dispose();
  await throws("a disposed Kalman stream", () => ks.push(1), "STALE_HANDLE");
  await throws("a disposed Kalman stream's final state", () => ks.finalState, "STALE_HANDLE");
  // 3. An empty target is no target.
  const noTarget = pw.residualControlChart().fit([0.1, -0.2, 0.3, 0.05], { target: [] });
  const meanTarget = pw.residualControlChart().fit([0.1, -0.2, 0.3, 0.05]);
  same("target [] means the reference mean (PATworks isempty(Target))", noTarget.target, meanTarget.target);
  // 4. A predictionTimes table without columns means every scan.
  const every = await pw.alignMeasurements(scans, sample, 10, { causal: true });
  for (const empty of [[], {}]) {
    const r = await pw.alignMeasurements(scans, sample, 10, { causal: true, predictionTimes: empty });
    same(`predictionTimes ${JSON.stringify(empty)} means every scan`, r.availability, every.availability);
  }
  const plain = await pw.alignMeasurements(scans, sample, 10, { predictionTimes: [] });
  ok("predictionTimes [] needs no causal", plain.availability === null);
  // 9. Names that differ only in case are refused.
  await throws("a samples row with RunID and runid", () => pw.alignMeasurements(scans, [{ RunID: "R", runid: "X", SampleID: 1, SampleTime: 20 }], 10), "INVALID_OPTION", "patworks:monitoring:AlignColumns");
  await throws("options numBins and NumBins", () => pw.batchMonitor({ numBins: 3, NumBins: 5 }), "INVALID_OPTION");
  // 10. Columns must be arrays; an empty list of rows is no samples.
  await throws("a string as a column", () => pw.alignMeasurements({ RunID: "RR", ScanID: [1, 2], ScanTime: [0, 5] }, sample, 10), "INVALID_OPTION", "patworks:monitoring:AlignColumns");
  const none = await pw.alignMeasurements(scans, [], 10);
  const noneColumns = await pw.alignMeasurements(scans, { RunID: [], SampleID: [], SampleTime: [] }, 10);
  ok("an empty list of samples is no samples", none.matched.length === 0 && noneColumns.matched.length === 0);
  // 8. Bad data is NON_FINITE, bad options INVALID_OPTION.
  await throws("compare of a spectrum with Infinity", () => monitor.compare([cal[0].map((v, j) => (j ? v : Infinity))]), "NON_FINITE");
  await throws("an infinite option is an option error", () => pw.residualControlChart({ limitMultiplier: Infinity }), "INVALID_OPTION");
}

{
  // Without row 0, centring leaves row 5 flat (it is the mean of the others) and
  // SNV stops in that held-out fit: the error names row 5 of the calibration data.
  const X = Array.from({ length: 9 }, (_, i) => Array.from({ length: 6 }, (_, j) => ((3 * i + 5 * j + i * j) % 7) + 0.5 * ((i * i * (j + 1)) % 4)));
  X[5] = X[5].map((_, j) => X.reduce((t, row, i) => (i === 0 || i === 5 ? t : t + row[j]), 0) / 7 + 1);
  let error;
  await pw.batchMonitor({ numComponents: 1, preprocessing: [pw.meanCenter(), pw.snv()] }).fit(matrix(X)).catch((e) => (error = e));
  ok("a held-out fit that fails names the calibration row", /\brow 5 \(0-based\)/.test(error?.message), `${error?.code}: ${error?.message} ${JSON.stringify(error?.details)}`);
  // A flat spectrum is refused by the sample's id wherever the monitor meets it.
  const ids = X.map((_, i) => `S${i}`);
  const named = (rows, names = ids) => ({ ...matrix(rows), ids: names });
  const says = async (what, run, sample, words = `SNV is undefined for flat spectra: ${sample}.`) => {
    let e = {};
    await Promise.resolve().then(run).catch((x) => (e = x));
    ok(`${what}: ${words}`, e.code === "FLAT_SPECTRUM" && e.message === words && String(e.details?.ids) === sample && e.details?.id === "patworks:preprocessing:FlatSpectrum", `${e.code}: ${e.message} ${JSON.stringify(e.details)}`);
  };
  await says("a flat spectrum in a held-out fit", () => pw.batchMonitor({ numComponents: 1, preprocessing: [pw.meanCenter(), pw.snv()] }).fit(named(X)), "S5");
  const still = X[0].map(() => 1234.567);
  const plain = pw.batchMonitor({ numComponents: 1, preprocessing: [pw.snv()] });
  const extra = pw.batchMonitor({ numComponents: 1, preprocessing: [pw.step("SNIPBaseline", { maxHalfWidth: 1 }), pw.snv()] });
  const waves = X.map((r) => r.map((v, j) => v + 2 * Math.sin(2 * j)));
  await says("a flat calibration spectrum", () => plain.fit(named(waves.map((r, i) => (i === 3 ? still : r)))), "S3");
  for (const [what, monitor] of [["plain steps", await plain.fit(named(waves))], ["steps of the extras module", await extra.fit(named(waves))]]) {
    await says(`compare(), ${what}`, () => monitor.compare(named([waves[1], still], ["new 1", "new 2"])), "new 2");
    const stream = monitor.stream();
    await says(`push(), ${what}`, () => stream.push(still, "scan 7"), "scan 7");
    let e = {};
    try {
      stream.push(still);
    } catch (x) {
      e = x;
    }
    ok(`push() without a name, ${what}: the engine's words`, e.code === "FLAT_SPECTRUM" && /^SNV is undefined for a flat spectrum: row 0 \(0-based\)\./.test(e.message), `${e.code}: ${e.message}`);
  }
}

console.log("\nbatchMonitor after steps that are fitted in the extras module");
{
  // tools/check_contract.mjs has the numbers of every step, tools/check_combinations.mjs those of NumPy.
  const p = 24;
  const X = Array.from({ length: 16 }, (_, i) => Array.from({ length: p }, (_, j) => 3 + Math.sin(0.4 * j + 0.3 * i) + (i % 4) * 0.4 + 0.05 * Math.cos(i * j) + 0.01 * i));
  const groups = X.map((_, i) => `lot ${i % 4}`);
  const axis = Float64Array.from({ length: p }, (_, j) => 1000 + 10 * j);
  const data = (rows, extra) => ({ ...matrix(rows), axis, ...extra });
  const named = data(X, { groups, ids: X.map((_, i) => `S${i}`) });
  const centred = await pw.batchMonitor({ numComponents: 2, preprocessing: [pw.groupCenterStep()] }).fit(named);
  // The groups of new rows by name, in any order, also one spectrum at a time.
  const few = [3, 1, 6];
  const r = await centred.compare(data(few.map((i) => X[i]), { groups: few.map((i) => groups[i]) }));
  same("groups are matched by name at compare(): a calibration row has its calibration distances", [Array.from(r.q), Array.from(r.t2)], [few.map((i) => centred.calibrationQ[i]), few.map((i) => centred.calibrationT2[i])]);
  const stream = centred.stream();
  same("and in a stream, the third argument of push()", few.map((i) => stream.push(X[i], undefined, groups[i]).q), Array.from(r.q));
  await throws("a spectrum without its group", () => stream.push(X[0]), "INVALID_STEP");
  await throws("a group the calibration did not have", () => centred.compare(data([X[0]], { groups: ["lot 9"] })), "INVALID_STEP", "patworks:preprocessing:UnseenGroup");
  await throws("calibration spectra without groups", () => pw.batchMonitor({ preprocessing: [pw.groupCenterStep()] }).fit(data(X)), "INVALID_STEP");
  await throws("one group name too few", () => pw.batchMonitor({ preprocessing: [pw.groupCenterStep()] }).fit(data(X, { groups: groups.slice(1) })), "INVALID_INPUT");
  await throws("a group with one row, held out", () => pw.batchMonitor({ preprocessing: [pw.groupCenterStep()] }).fit(data(X, { groups: groups.map((g, i) => (i ? g : "alone")) })), "INVALID_STEP", "patworks:preprocessing:UnseenGroup");
  const imputed = await pw.batchMonitor({ preprocessing: [pw.fittedImputerStep()] }).fit(X);
  same("rows without an axis, behind fittedImputerStep(): the monitor of complete spectra", Array.from(imputed.limitQ), Array.from((await pw.batchMonitor().fit(X)).limitQ));
  await throws("spectra with gaps, as in PATworks", () => imputed.compare([X[0].map((v, j) => (j ? v : NaN))]), "NON_FINITE", "MATLAB:validators:mustBeFinite");
  const scores = await pw.batchMonitor({ numComponents: 3, preprocessing: [pw.pca({ numComponents: 3 })] }).fit(named);
  same("the variables behind pca() are numbered from 1", Array.from(scores.axis), [1, 2, 3]);
  const cropped = await pw.batchMonitor({ preprocessing: [pw.step("SIMCADerivative", { window: 5 })] }).fit(named);
  ok("behind SIMCADerivative the monitor's axis is the cropped one", cropped.axis.length < p && cropped.axis.every((v) => axis.includes(v)), `${cropped.axis.length} of ${p}`);
  await throws("a wrong option of such a step, at once", () => pw.batchMonitor({ preprocessing: [pw.step("SNIPBaseline", { windowSize: -1 })] }), "INVALID_STEP");
  await throws("nuisance spectra on another axis", () => pw.batchMonitor({ preprocessing: [pw.epo({ xExternal: new pw.Dataset({ ids: ["a", "b", "c"], X: Float64Array.from(X.slice(0, 3).flat()), y: [0, 0, 0], axis: axis.map((v) => v + 1), axisUnit: "nm", roles: ["calibration", "calibration", "calibration"] }), numComponents: 1 })] }).fit(named), "AXIS_MISMATCH");
  // SingletonGroups, word for word as a pipeline's fit gives it (PATworks warns in the fit of the step).
  const alone = X.slice(0, 3).map((r, i) => r.map((v, j) => v + 0.1 * Math.sin(j * (i + 1))));
  const lots = X.map((_, i) => `alone ${i}`);
  const study = new pw.Dataset({ ids: named.ids, X: named.X, y: X.map((_, i) => i), axis, groups: lots });
  for (const [what, steps] of [
    ["epo()", [pw.epo({ xExternal: alone, externalSampleIDs: ["a", "b", "c"] })]],
    ["glsw()", [pw.snv(), pw.glsw({ mode: "grouped" })]],
    ["glsw() in a branch", [pw.featureUnion([["a", pw.glsw({ mode: "grouped" })], ["b", "passthrough"]])]],
  ]) {
    const monitor = await pw.batchMonitor({ numComponents: 2, preprocessing: steps }).fit({ ...named, groups: lots });
    const fitted = await pw.pipeline(...steps, pw.pls({ components: 1 })).fit(study);
    ok(`${what} with one row in every group: the warning of its fit`, monitor.warnings.length === 1 && monitor.warnings[0] === fitted.warnings[0] && monitor.warnings[0].includes("patworks:preprocessing:SingletonGroups"), JSON.stringify([monitor.warnings, fitted.warnings]));
  }
  const quiet = await pw.batchMonitor({ numComponents: 2, preprocessing: [pw.glsw({ mode: "grouped" })] }).fit(named);
  same("and none where the groups repeat", quiet.warnings, []);
  await throws("OSC learns from reference values", () => pw.batchMonitor({ preprocessing: [pw.osc()] }), "UNSUPPORTED_PIPELINE");
}

console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll monitoring checks passed.");
process.exit(failures ? 1 : 0);
