#!/usr/bin/env node
// Mixture analysis (CLS, PACLS, MCR) through the public API (web/patworks.js)
// on the built WebAssembly modules:
//
// 1. every PATworks case of crates/patworks-core/tests/fixtures/mixture_patworks.json
//    (tools/extract_mixture_fixtures.py: the closed forms, exhaustive oracles,
//    properties and error ids of PATworks' CLS, PACLS and MCR tests), with the
//    tests' own tolerances;
// 2. the independent NumPy/SciPy reference mixture_reference.json
//    (tools/make_mixture_reference.py: scipy nnls / bvls, support
//    enumeration for closure, pinv, F-test stepwise, MCR-ALS from the same
//    starting point, MATLAB's random stream included). Tolerances:
//      CLS/PACLS 1e-11 absolute (unit-scale data; observed about 8e-14, the
//      largest on a nearly dependent IOT library: the two sides solve the
//      same problems by different methods), also for predictionMetrics; MCR
//      1e-9 relative on spectra, concentrations, C S, every objective of both
//      histories and every start's objectives (ALS repeats the solves up to
//      200 times, so the round-off of one step feeds the next; observed about
//      1e-12), and identical iteration counts, termination reasons,
//      convergence flags and selected starts; MCR.m's rule for a rising
//      objective, on runs that end on one, with the tolerance set to twice
//      and half the measured rise;
// 3. the API's contract: pipelines (fixed library, one-analyte calibration,
//    PACLS with residual shapes), crossValidate equal to refitting per fold by
//    hand, recipes, option checks, datasets and axes, disposal; timings on
//    beer and, when local-data/ is present, at glucose size.
//
//   node tools/check_mixture.mjs
//
// Exits non-zero on any failure.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const patworks = JSON.parse(readFileSync(fixtures + "mixture_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(fixtures + "mixture_reference.json", "utf8"));
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
const hasId = (error, id) => error?.details?.id === id || error?.message?.includes(`(${id})`);

/** Resolve {"$m": key} references of a fixture file. */
const resolver = (table) => {
  const resolve = (v) => (v && typeof v === "object" && !Array.isArray(v) ? ("$m" in v ? table[v.$m] : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)]))) : Array.isArray(v) ? v.map(resolve) : v);
  return resolve;
};
const num = (v) => (v === null ? NaN : v);
const flat = (m) => (m === null || m === undefined ? [] : Array.isArray(m) ? m.flat(Infinity).map(num) : ArrayBuffer.isView(m) ? Array.from(m) : m.X ? Array.from(m.X) : [num(m)]);
const rowsOf = (m) => m.map((row) => row.map(num));
/** Largest |a - e|; Infinity on a shape or NaN mismatch. */
const maxDiff = (a, e) => {
  if (a.length !== e.length) return Infinity;
  let worst = 0;
  for (let k = 0; k < e.length; k++) {
    if (Number.isNaN(e[k]) || Number.isNaN(a[k])) {
      if (Number.isNaN(e[k]) !== Number.isNaN(a[k])) return Infinity;
      continue;
    }
    worst = Math.max(worst, Math.abs(a[k] - e[k]));
  }
  return worst;
};
const maxRelDiff = (a, e) => {
  const scale = Math.max(...e.map(Math.abs), 1e-300);
  return maxDiff(a, e) / scale;
};
const matmul = (A, B) => A.map((row) => B[0].map((_, j) => row.reduce((t, v, l) => t + v * B[l][j], 0)));
const transpose = (A) => A[0].map((_, j) => A.map((row) => row[j]));
const toRows = (m) => Array.from({ length: m.rows }, (_, i) => Array.from(m.X.subarray(i * m.cols, (i + 1) * m.cols)));
const exp = (v) => v.toExponential(1);

const fitModel = (model, options, X, C) => {
  if (model === "CLS") return pw.fitCLS(X, C, options);
  if (model === "PACLS") return pw.fitPACLS(X, C, options);
  return pw.mcr(X, options);
};
const fieldOf = (out, field) => (field === "selected" ? out.selected.flat().map((b) => (b ? 1 : 0)) : flat(out[field]));

// ------------------------------------------------------------ 1. PATworks
{
  const resolve = resolver(patworks.matrices);
  const cases = patworks.cases.map(resolve);
  const count = (m) => cases.filter((c) => c.model === m).length;
  console.log(`1. PATworks ${patworks.patworksCommit.slice(0, 7)}: ${cases.length} cases (CLS ${count("CLS")}, PACLS ${count("PACLS")}, MCR ${count("MCR")})\n`);
  const fixtureOptions = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) && Array.isArray(v[0]) ? rowsOf(v) : v]));
  for (const c of cases) {
    const options = fixtureOptions(c.options);
    const X = c.fit.X && rowsOf(c.fit.X);
    const C = c.fit.C && rowsOf(c.fit.C);
    const run = await outcome(() => fitModel(c.model, options, X, C));
    if (c.error) {
      check(`${c.model} ${c.name}: ${c.error}`, hasId(run.error, c.error), run.error ? `${run.error.code}: ${run.error.message}` : "no error");
      continue;
    }
    if (run.error) {
      check(`${c.model} ${c.name}`, false, `${run.error.code}: ${run.error.message}`);
      continue;
    }
    const model = run.value;
    const problems = [];
    if (c.warning && !model.warnings.some((w) => w.includes(c.warning))) problems.push(`warning ${c.warning} missing: ${JSON.stringify(model.warnings)}`);
    for (const k of c.checks) {
      const Xk = k.X && rowsOf(k.X);
      const predictOptions = k.augmentation ? { augmentation: rowsOf(k.augmentation) } : {};
      const out = Xk ? await outcome(() => model.predict(Xk, predictOptions)) : null;
      if (out?.error && k.kind !== "predictError") {
        problems.push(`${k.kind}: ${out.error.code} ${out.error.message}`);
        continue;
      }
      const o = out?.value;
      switch (k.kind) {
        case "predict": {
          const d = maxDiff(fieldOf(o, k.field), flat(k.expected));
          if (!(d <= k.absTol)) problems.push(`${k.field} differs by ${d} (AbsTol ${k.absTol})`);
          break;
        }
        case "fitted": {
          const d = maxDiff(flat(model[k.field]), flat(k.expected));
          if (!(d <= k.absTol)) problems.push(`fitted ${k.field} differs by ${d} (AbsTol ${k.absTol})`);
          break;
        }
        case "fittedRows":
          if (model[k.field].rows !== k.rows) problems.push(`${k.field} has ${model[k.field].rows} rows, not ${k.rows}`);
          break;
        case "fittedColumns": {
          const m = toRows(model[k.field]).map((row) => k.columns.map((j) => row[j]));
          const d = maxDiff(m.flat(), flat(k.expected));
          if (!(d <= k.absTol)) problems.push(`${k.field} columns ${k.columns} differ by ${d}`);
          break;
        }
        case "minFitted": {
          const min = Math.min(...flat(model[k.field]));
          if (!(min >= k.atLeast)) problems.push(`min ${k.field} ${min} < ${k.atLeast}`);
          break;
        }
        case "minPredict": {
          const m = o[k.field];
          const values = k.columns ? toRows(m).flatMap((row) => k.columns.map((j) => row[j])) : flat(m);
          const min = Math.min(...values);
          if (!(min >= k.atLeast)) problems.push(`min ${k.field} ${min} < ${k.atLeast}`);
          break;
        }
        case "maxPredict": {
          const max = Math.max(...fieldOf(o, k.field));
          if (!(max < k.below)) problems.push(`max ${k.field} ${max} >= ${k.below}`);
          break;
        }
        case "rowSums": {
          const sums = toRows(o.concentrations).map((r) => r.reduce((t, v) => t + v, 0));
          const d = maxDiff(sums, sums.map(() => k.expected));
          if (!(d <= k.absTol)) problems.push(`row sums differ from ${k.expected} by ${d}`);
          break;
        }
        case "kkt": {
          const Cm = toRows(o.concentrations);
          const S = rowsOf(k.S);
          const R = matmul(Cm, S).map((row, i) => row.map((v, j) => v - Xk[i][j]));
          const G = matmul(R, transpose(S));
          const minC = Math.min(...Cm.flat());
          const minG = Math.min(...G.flat());
          const comp = Math.max(...Cm.flat().map((v, i) => Math.abs(v * G.flat()[i])));
          if (!(minC >= -k.minTol && minG >= -k.tol && comp < k.tol)) problems.push(`KKT: min C ${minC}, min gradient ${minG}, max |C gradient| ${comp}`);
          break;
        }
        case "objective": {
          const S = rowsOf(k.S);
          const fit = matmul(toRows(o.concentrations), S);
          const sse = fit.map((row, i) => row.reduce((t, v, j) => t + (v - Xk[i][j]) ** 2, 0));
          const d = maxDiff(sse, flat(k.expected));
          if (!(d <= k.absTol)) problems.push(`objective differs from the oracle's by ${d}`);
          break;
        }
        case "rms": {
          const a = flat(o.concentrations);
          const t = flat(k.truth);
          const rms = Math.sqrt(a.reduce((s, v, i) => s + (v - t[i]) ** 2, 0) / a.length);
          const maxAbs = Math.max(...a.map((v, i) => Math.abs(v - t[i])));
          if (k.below !== undefined && !(rms < k.below)) problems.push(`rms ${rms} not below ${k.below}`);
          if (k.above !== undefined && !(rms > k.above)) problems.push(`rms ${rms} not above ${k.above}`);
          if (k.maxAbove !== undefined && !(maxAbs > k.maxAbove)) problems.push(`max |error| ${maxAbs} not above ${k.maxAbove}`);
          break;
        }
        case "predictShape": {
          const m = o[k.field];
          if (m.rows !== k.shape[0] || m.cols !== k.shape[1]) problems.push(`${k.field} is ${m.rows} x ${m.cols}`);
          break;
        }
        case "identity": {
          const x = Xk.flat();
          const d = maxDiff(flat(o.reconstruction).map((v, i) => v + o.residuals.X[i]), x);
          const q = toRows(o.residuals).map((r) => r.reduce((t, v) => t + v * v, 0));
          const dq = maxDiff(flat(o.qResiduals), q);
          if (!(d <= k.absTol && dq <= k.absTol)) problems.push(`reconstruction + residuals off by ${d}, Q by ${dq}`);
          break;
        }
        case "conditionRatio":
          if (k.atMost !== undefined && !(model.conditionRatio < k.atMost)) problems.push(`condition ratio ${model.conditionRatio} not below ${k.atMost}`);
          if (k.atLeast !== undefined && !(model.conditionRatio > k.atLeast)) problems.push(`condition ratio ${model.conditionRatio} not above ${k.atLeast}`);
          break;
        case "historyNonincreasing": {
          const h = model.objectiveHistory;
          const rise = Math.max(...Array.from(h.slice(1), (v, i) => v - h[i]), -Infinity);
          if (!(rise <= k.tol)) problems.push(`objective rose by ${rise}`);
          break;
        }
        case "deterministic": {
          const again = await fitModel(c.model, options, X, C);
          if (maxDiff(flat(again.spectra), flat(model.spectra)) !== 0) problems.push("a second fit differs");
          again.dispose();
          break;
        }
        case "unitInvariance": {
          const f = k.factor;
          const scaled = Object.fromEntries(Object.entries(options).map(([key, v]) => [key, Array.isArray(v) && Array.isArray(v[0]) ? v.map((row) => row.map((x) => (Number.isNaN(x) || x === null ? x : x * f))) : v]));
          const small = await fitModel(c.model, scaled, X.map((row) => row.map((v) => v * f)));
          const d = maxDiff(flat(small.spectra).map((v) => v / f), flat(model.spectra));
          const p1 = flat((await small.predict(Xk.map((row) => row.map((v) => v * f)))).concentrations);
          const p0 = flat((await model.predict(Xk)).concentrations);
          if (!(small.numIterations >= k.minIterations)) problems.push(`scaled fit took ${small.numIterations} iterations`);
          if (!(d <= k.absTol)) problems.push(`scaled spectra differ by ${d}`);
          if (!(maxDiff(p1, p0) <= k.absTol)) problems.push(`scaled predictions differ by ${maxDiff(p1, p0)}`);
          small.dispose();
          break;
        }
        case "folds":
          for (const fold of k.folds) {
            const fm = await fitModel(c.model, options, fold.train.map((i) => X[i]), fold.train.map((i) => C[i]));
            const d = maxDiff(flat(fm.spectra), flat(fold.spectra));
            if (!(d <= fold.absTol)) problems.push(`fold spectra differ by ${d}`);
            if (fold.test) {
              const p = flat((await fm.predict(fold.test.map((i) => X[i]))).concentrations);
              const dp = maxDiff(p, flat(fold.predictions));
              if (!(dp <= fold.absTol)) problems.push(`fold predictions differ by ${dp}`);
            }
            fm.dispose();
          }
          break;
        case "pipeline": {
          const truth = rowsOf(k.expected);
          for (let j = 0; j < truth[0].length; j++) {
            const ds = datasetOf(Xk, "M", truth.map((row) => row[j]));
            const step = c.model === "CLS" ? pw.cls({ ...options, component: j }) : pw.pacls({ ...options, component: j });
            const fittedPipe = await pw.pipeline(step).fit(ds);
            const d = maxDiff(Array.from((await fittedPipe.predict(ds)).values), truth.map((row) => row[j]));
            if (!(d <= k.absTol)) problems.push(`pipeline component ${j} differs by ${d}`);
            fittedPipe.dispose();
          }
          break;
        }
        case "predictError":
          if (!hasId(out.error, k.error)) problems.push(`predict did not fail with ${k.error}: ${out.error?.message ?? "no error"}`);
          break;
        case "shapeCosine": {
          const shape = flat(k.shape);
          const r = Array.from(model.residualShapes.X.subarray(0, model.columns));
          const cos = Math.abs(r.reduce((t, v, i) => t + v * shape[i], 0)) / Math.hypot(...shape) / Math.hypot(...r);
          if (!(cos > k.atLeast)) problems.push(`residual shape cosine ${cos}`);
          break;
        }
        case "orthogonal": {
          const Q = toRows(model.residualShapes);
          const prod = matmul(Q, transpose(rowsOf(k.S)));
          const norm = Math.hypot(...prod.flat());
          if (!(norm < k.atMost)) problems.push(`residual shapes x S' has norm ${norm}`);
          break;
        }
        default:
          problems.push(`unknown check ${k.kind}`);
      }
    }
    check(`${c.model} ${c.name}${c.checks.length ? ` (${c.checks.map((k) => k.kind).join(", ")})` : ""}`, !problems.length, problems.join("; "));
    model.dispose();
  }
}

/** A dataset of rows (arrays), axis 1..cols, responses y (zeros by default). */
function datasetOf(rows, prefix, y, axis) {
  const n = rows.length;
  const cols = rows[0].length;
  return new pw.Dataset({
    name: prefix,
    axis: Float64Array.from(axis ?? Array.from({ length: cols }, (_, j) => j + 1)),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(rows.flat()),
    y: y ? Float64Array.from(y) : new Float64Array(n),
    ids: Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`),
    roles: Array(n).fill("calibration"),
    sourceRows: Array.from({ length: n }, (_, i) => i),
  });
}

// ------------------------------------------------------------ 2. NumPy
{
  const resolve = resolver(reference.matrices);
  const data = Object.fromEntries(Object.entries(resolve(reference.data)).map(([k, v]) => [k, Array.isArray(v[0]) ? rowsOf(v) : v.map(num)]));
  data.S = data.S ?? rowsOf(resolve(reference.data).S);
  const opts = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) && Array.isArray(v[0]) ? rowsOf(v) : v]));
  console.log(`\n2. NumPy ${reference.versions.numpy}, SciPy ${reference.versions.scipy}: ${reference.cls.length} CLS, ${reference.pacls.length} PACLS, ${reference.mcr.length} MCR cases\n`);
  const TOL = 1e-11;
  let worst = 0;
  for (const c of reference.cls.map(resolve)) {
    const X = c.fitXMatrix ? rowsOf(c.fitXMatrix) : data[c.fitX];
    const C = c.fitCMatrix ? rowsOf(c.fitCMatrix) : c.fitC ? data[c.fitC] : null;
    const model = await pw.fitCLS(X, C, opts(c.options));
    const predictX = c.predictXMatrix ? rowsOf(c.predictXMatrix) : data[c.predictX];
    const out = await model.predict(predictX);
    const diffs = [maxDiff(flat(out.concentrations), flat(c.concentrations))];
    if (c.spectra) diffs.push(maxDiff(flat(model.spectra), flat(c.spectra)));
    if (c.scale) diffs.push(maxDiff(flat(out.scale), flat(c.scale)));
    if (c.reconstruction) diffs.push(maxDiff(flat(out.reconstruction), flat(c.reconstruction)));
    if (c.metrics) {
      // predictionMetrics against the known concentrations (values of order one).
      const m = (await model.diagnostics(predictX, data[c.metricsTruth])).metrics;
      for (const key of ["RMSE", "MAE", "Bias", "SEP", "Syx", "R2", "Slope", "Intercept"]) diffs.push(maxDiff(flat(m[key]), flat(c.metrics[key])));
      if (m.NumSamples !== c.metrics.NumSamples) diffs.push(Infinity);
    }
    const d = Math.max(...diffs);
    worst = Math.max(worst, d);
    check(`CLS ${c.name}: concentrations${c.spectra ? ", spectra" : ""}${c.scale ? ", scale" : ""}${c.metrics ? ", RMSE MAE Bias SEP Syx R2 Slope Intercept" : ""} (max |diff| ${exp(d)})`, d <= TOL);
    model.dispose();
  }
  const projector = (Q) => {
    // Q rows orthonormalised (Gram-Schmidt), then Q'Q.
    const basis = [];
    for (const row of Q) {
      let v = row.slice();
      for (const b of basis) {
        const dot = v.reduce((t, x, i) => t + x * b[i], 0);
        v = v.map((x, i) => x - dot * b[i]);
      }
      const n = Math.hypot(...v);
      basis.push(v.map((x) => x / n));
    }
    return matmul(transpose(basis), basis);
  };
  for (const c of reference.pacls.map(resolve)) {
    const X = c.fitX ? data[c.fitX] : null;
    const C = c.fitC ? data[c.fitC] : null;
    const model = await pw.fitPACLS(X, C, opts(c.options));
    const out = await model.predict(data[c.predictX], c.predictAugmentation ? { augmentation: rowsOf(c.predictAugmentation) } : {});
    const diffs = [maxDiff(flat(out.concentrations), flat(c.concentrations)), maxDiff(flat(out.reconstruction), flat(c.reconstruction))];
    if (c.spectra) diffs.push(maxDiff(flat(model.spectra), flat(c.spectra)));
    if (c.residualShapes) diffs.push(maxDiff(projector(toRows(model.residualShapes)).flat(), projector(rowsOf(c.residualShapes)).flat()));
    const d = Math.max(...diffs);
    worst = Math.max(worst, d);
    check(`PACLS ${c.name}: concentrations, reconstruction${c.residualShapes ? ", span of the residual shapes" : ""} (max |diff| ${exp(d)})`, d <= TOL);
    model.dispose();
  }
  console.log(`    worst CLS/PACLS difference ${exp(worst)} (tolerance ${TOL})`);
  const MCR_TOL = 1e-9;
  let worstMcr = 0;
  for (const c of reference.mcr.map(resolve)) {
    const X = c.XMatrix ? rowsOf(c.XMatrix) : data[c.X];
    const r = await pw.mcr(X, opts(c.options));
    const d = Math.max(
      maxRelDiff(flat(r.spectra), flat(c.spectra)),
      maxRelDiff(flat(r.concentrations), flat(c.concentrations)),
      ...Array.from(r.objectiveHistory, (v, i) => Math.abs(v - c.objectiveHistory[i]) / Math.abs(c.objectiveHistory[i])),
      ...Array.from(r.normalizedObjectiveHistory, (v, i) => Math.abs(v - c.normalizedObjectiveHistory[i]) / Math.abs(c.normalizedObjectiveHistory[i])),
    );
    const same =
      r.numIterations === c.numIterations &&
      r.terminationReason === c.terminationReason &&
      r.converged === c.converged &&
      r.selectedStart === c.selectedStart &&
      r.objectiveHistory.length === c.objectiveHistory.length &&
      r.normalizedObjectiveHistory.length === c.normalizedObjectiveHistory.length;
    const starts = Math.max(
      maxDiff(Array.from(r.startObjectives), c.startObjectives.map(num)) / Math.max(...c.startObjectives),
      maxDiff(Array.from(r.normalizedStartObjectives), c.normalizedStartObjectives.map(num)) / Math.max(...c.normalizedStartObjectives),
    );
    // Invariants: the fit C S and the lack of fit.
    const fit = matmul(toRows(r.concentrations), toRows(r.spectra));
    const fitRef = matmul(rowsOf(c.concentrations), rowsOf(c.spectra));
    const dFit = maxRelDiff(fit.flat(), fitRef.flat());
    worstMcr = Math.max(worstMcr, d, starts, dFit);
    check(
      `MCR ${c.name}: ${r.numIterations} iterations (${r.terminationReason}, converged ${r.converged}), start ${r.selectedStart}; spectra, concentrations, objective histories (absolute and normalised), start objectives, C S (max rel diff ${exp(Math.max(d, starts, dFit))})`,
      same && d <= MCR_TOL && starts <= MCR_TOL && dFit <= MCR_TOL,
      same ? "" : `reference: ${c.numIterations} iterations (${c.terminationReason}), start ${c.selectedStart}`,
    );
    r.dispose();
  }
  console.log(`    worst MCR relative difference ${exp(worstMcr)} (tolerance ${MCR_TOL})`);
  // Runs that end on MCR.m's rejection rule at the round-off floor (see
  // make_mixture_reference.py): the rise rho that ended the run is within a
  // Tolerance of 2 rho (numerical-stationarity, converged) and beyond rho / 2
  // (nondecreasing-step-rejected), at the same iteration. Whether a seed ends
  // on a rise at all depends on round-off, so a seed that no longer does (or
  // whose earlier steps stop at the new tolerance) is reported and skipped;
  // only a wrong outcome at the same iteration fails. The Rust unit tests of
  // rejected_step are the real pin of the rule.
  let usable = 0;
  const reseed = "pick another seed in rounding_floor_cases of tools/make_mixture_reference.py";
  for (const c of reference.roundingFloor.map(resolve)) {
    const X = rowsOf(c.XMatrix);
    const o = opts(c.options);
    const first = await pw.mcr(X, o);
    const current = first.normalizedObjectiveHistory[first.normalizedObjectiveHistory.length - 1];
    const rho = first.rejectedObjective === null ? NaN : (first.rejectedObjective - current) / Math.max(current, 2 ** -52);
    if (!(rho > 0)) {
      console.log(`    note MCR rejection rule, ${c.name}: no longer ends on a rise (${first.terminationReason} after ${first.numIterations} iterations; round-off changed): ${reseed}`);
      first.dispose();
      continue;
    }
    const [hi, lo] = [await pw.mcr(X, { ...o, tolerance: 2 * rho }), await pw.mcr(X, { ...o, tolerance: rho / 2 })];
    const detail = `${first.terminationReason} (${first.numIterations}); 2 rho: ${hi.terminationReason} (${hi.numIterations}); rho / 2: ${lo.terminationReason} (${lo.numIterations})`;
    if (hi.numIterations !== first.numIterations || lo.numIterations !== first.numIterations) {
      console.log(`    note MCR rejection rule, ${c.name}: at the new tolerance an earlier step already stops (${detail}): ${reseed}`);
    } else {
      usable++;
      check(
        `MCR rejection rule, ${c.name}: a rise of ${rho.toExponential(1)} after ${first.numIterations} iterations is stationary at Tolerance 2 rho, rejected at rho / 2`,
        hi.terminationReason === "numerical-stationarity" && hi.converged && lo.terminationReason === "nondecreasing-step-rejected" && !lo.converged,
        detail,
      );
    }
    for (const r of [first, hi, lo]) r.dispose();
  }
  check(`MCR rejection rule: ${usable} of ${reference.roundingFloor.length} round-off-floor seeds usable`, usable > 0, `none ends on a rise any more: ${reseed}`);
}

// ------------------------------------------------------------ 3. API contract
console.log("\n3. API contract\n");
{
  const truth = (what, ok, detail) => check(what, ok, detail);
  const failsWith = async (what, run, code, id) => {
    const r = await outcome(run);
    truth(`${what}: ${code}${id ? ` (${id})` : ""}`, r.error?.code === code && (!id || hasId(r.error, id)), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
  };
  // A three-component system of Gaussian bands, as a dataset whose reference values are component 1.
  const p = 60;
  const axis = Array.from({ length: p }, (_, j) => 1000 + 5 * j);
  const band = (mu, w) => axis.map((x) => Math.exp(-0.5 * ((x - mu) / w) ** 2));
  const S = [band(1050, 20), band(1150, 25), band(1250, 30)];
  const C = Array.from({ length: 15 }, (_, i) => [0.2 + 0.05 * i, 1 - 0.04 * i, 0.3 + 0.3 * Math.sin(i)]);
  const X = C.map((c, i) => axis.map((_, j) => c[0] * S[0][j] + c[1] * S[1][j] + c[2] * S[2][j] + 1e-4 * Math.cos(7 * j + 3 * i)));
  const ds = datasetOf(X, "R", C.map((c) => c[1]), axis);

  // Fixed library pipeline: component 1, refitted per fold.
  const fixed = pw.pipeline(pw.cls({ pureSpectra: S, component: 1 }));
  const fitted = await fixed.fit(ds);
  const direct = await pw.fitCLS(ds, null, { pureSpectra: S });
  const viaPipe = await fitted.predict(ds);
  const viaModel = await direct.predict(ds);
  truth("cls() pipeline predicts the component's concentration (= fitCLS column 1)", maxDiff(Array.from(viaPipe.values), toRows(viaModel.concentrations).map((r) => r[1])) === 0);
  truth("fitted.concentrations() gives every component", (await fitted.concentrations(ds)).concentrations.cols === 3);
  const cv = await pw.crossValidate(fixed, ds, { folds: 3 });
  truth("crossValidate of a fixed library: RMSE equals the training RMSE (nothing learned from rows)", Math.abs(cv.rmse - cv.rmsec[0]) < 1e-12 && cv.components === null && cv.bestComponents === null);
  // One-analyte PACLS with residual shapes: crossValidate = refit per fold by hand.
  const one = pw.pipeline(pw.snv(), pw.pacls({ numResidualComponents: 2 }));
  const cvOne = await pw.crossValidate(one, ds, { method: "venetian", folds: 4 });
  const manual = new Float64Array(ds.rows);
  for (let k = 0; k < 4; k++) {
    const train = [];
    const test = [];
    cvOne.foldIds.forEach((f, i) => (f === k ? test : train).push(i));
    const f = await one.fit(ds.take(train));
    (await f.predict(ds.take(test))).values.forEach((v, r) => (manual[test[r]] = v));
    f.dispose();
  }
  truth(`crossValidate(snv + pacls) equals refitting each fold by hand (RMSECV ${cvOne.rmse.toPrecision(4)})`, maxDiff(Array.from(cvOne.predictions.values), Array.from(manual)) === 0);
  const plainCls = await pw.crossValidate(pw.pipeline(pw.snv(), pw.cls({ algorithm: "ls" })), ds, { method: "venetian", folds: 4 });
  truth("the residual shapes help: one-analyte PACLS beats one-component CLS here", cvOne.rmse < plainCls.rmse, `${cvOne.rmse} vs ${plainCls.rmse}`);
  // Recipe round trip of a mixture pipeline.
  const study = new pw.Dataset({ ...ds, name: "mix", source: { sha256: "x" } });
  const recipe = pw.recipe({ study, window: [axis[0], axis[p - 1]], template: fixed, validation: { folds: 3 } });
  const rebuilt = pw.pipeline(...recipe.steps.map((s) => ({ ...s })));
  const again = await rebuilt.fit(ds);
  truth("a recipe's steps rebuild the cls() pipeline (same predictions)", maxDiff(Array.from((await again.predict(ds)).values), Array.from(viaPipe.values)) === 0);
  again.dispose();
  fitted.dispose();
  await failsWith("a disposed pipeline", () => fitted.predict(ds), "STALE_HANDLE");
  await failsWith("diagnostics() of a cls() pipeline", () => again.diagnostics(ds), "UNSUPPORTED_MODEL");
  // Options as PATworks checks them.
  await failsWith("estimateScale without iot", async () => pw.cls({ algorithm: "ls", estimateScale: true }), "INVALID_OPTION", "patworks:regression:ScaleNeedsClosure");
  await failsWith("an unknown algorithm", async () => pw.cls({ algorithm: "pls" }), "INVALID_OPTION", "MATLAB:validators:mustBeMember");
  await failsWith("a misspelt option", async () => pw.cls({ algoritm: "ls" }), "INVALID_OPTION");
  await failsWith("component beyond the library", async () => pw.cls({ pureSpectra: S, component: 3 }), "INVALID_OPTION");
  await failsWith("component without a library", async () => pw.pacls({ component: 1 }), "INVALID_OPTION");
  truth("MATLAB's capitalisation of option names is accepted (Algorithm, PureSpectra)", pw.cls({ Algorithm: "ls", PureSpectra: S }).algorithm === "ls");
  await failsWith("algorithm values are case-sensitive, as mustBeMember", async () => pw.cls({ algorithm: "CNNLS" }), "INVALID_OPTION", "MATLAB:validators:mustBeMember");
  truth("an empty nonnegativeComponents is no mask (CLS's default false(0,1))", pw.cls({ nonnegativeComponents: [] }).nonnegativeComponents === undefined);
  await failsWith("a library of the wrong width", () => pw.fitCLS(ds, null, { pureSpectra: S.map((r) => r.slice(1)) }), "AXIS_MISMATCH", "patworks:estimator:FeatureMismatch");
  await failsWith("predict on another axis", () => direct.predict(datasetOf(X, "Z", null, axis.map((a) => a + 1))), "AXIS_MISMATCH");
  await failsWith("mcr with too many components", () => pw.mcr(X.slice(0, 3), { numComponents: 3 }), "COMPONENTS_UNAVAILABLE", "patworks:decomposition:TooManyComponents");
  await failsWith("mcr with a mask of the wrong size", () => pw.mcr(X, { numComponents: 3, spectrumNonnegative: [true, false] }), "INVALID_OPTION", "patworks:decomposition:ConstraintSize");
  await failsWith("mcr with negative known spectra", () => pw.mcr(X, { numComponents: 3, knownSpectra: [S[0].map((v) => -v)] }), "INFEASIBLE", "patworks:decomposition:NegativeFixedSpectra");
  await failsWith("mcr with a wrong-size start", () => pw.mcr(X, { numComponents: 3, initialSpectra: S.slice(0, 2) }), "SHAPE_MISMATCH", "patworks:decomposition:InitialSpectraSize");
  // Datasets and matrices give the same model; MCR ignores reference values.
  const m1 = await pw.mcr(ds, { numComponents: 3, initialSpectra: S, closure: false });
  const m2 = await pw.mcr({ X: Float64Array.from(X.flat()), rows: X.length, cols: p }, { numComponents: 3, initialSpectra: S });
  truth("mcr(dataset) = mcr(matrix); ids and axis kept", maxDiff(flat(m1.spectra), flat(m2.spectra)) === 0 && m1.ids.length === 15 && m1.axis.length === p);
  truth(`mcr resolves the three bands (lack of fit ${m1.lackOfFit.toPrecision(3)} %, ${m1.numIterations} iterations, ${m1.terminationReason})`, m1.lackOfFit < 0.1 && m1.varianceExplained > 99.99);
  const pm = await m1.predict(ds);
  truth("mcr predict() of the fitted rows reproduces their concentrations", maxDiff(flat(pm.concentrations), flat(m1.concentrations)) < 1e-8);
  const desc = m1.describe();
  truth(
    "mcr describe() records resolved options with PATworks' defaults (maxIterations 200, tolerance 1e-8, closureTotal 1, one start, seed 0)",
    desc.op === "MCR" && desc.numStarts === 1 && desc.seed === 0 && desc.maxIterations === 200 && desc.tolerance === 1e-8 && desc.closureTotal === 1 && desc.concentrationNonnegative === true && desc.spectrumNonnegative === true && desc.closure === false,
  );
  m1.dispose();
  m2.dispose();
  await failsWith("a disposed MCR result", () => m1.predict(ds), "STALE_HANDLE");
  // fitCLS diagnostics: metrics per component.
  const ind = await pw.fitCLS(X, C, { algorithm: "ls" });
  const diag = await ind.diagnostics(X, C);
  truth("fitCLS diagnostics: concentration residuals and PATworks' metrics per component", diag.metrics.RMSE.length === 3 && diag.metrics.R2.every((r) => r > 0.999) && diag.concentrationResiduals.rows === 15);
  truth("describe() of a fitted CLS", ind.describe().op === "CLS" && ind.describe().algorithm === "ls");
  const r2 = diag.metrics.R2.reduce((t, v) => t + v, 0) / 3;
  truth("score() is the mean R² over components (patworks.metrics.r2)", Math.abs((await ind.score(X, C)) - r2) < 1e-14);
  await failsWith("score() without references", () => ind.score(X), "MISSING_RESPONSES", "patworks:estimator:MissingResponses");
  ind.dispose();
  direct.dispose();

  // Inputs are checked strictly: null and NaN are free entries of knownSpectra, nothing else is a number.
  const two = C.map((c) => c.slice(0, 2));
  const X2 = two.map((c) => axis.map((_, j) => c[0] * S[0][j] + c[1] * S[1][j]));
  const partly = S[0].map((v, j) => (j % 3 ? null : v));
  const withNull = await pw.mcr(X2, { numComponents: 2, knownSpectra: [partly] });
  const withNaN = await pw.mcr(X2, { numComponents: 2, knownSpectra: [partly.map((v) => v ?? NaN)] });
  truth(
    `knownSpectra: null is a free entry, as NaN (lack of fit ${withNull.lackOfFit.toExponential(1)} %)`,
    maxDiff(flat(withNull.spectra), flat(withNaN.spectra)) === 0 && withNull.describe().knownSpectra[0][1] === null && withNull.spectra.X[1] !== 0,
  );
  withNull.dispose();
  withNaN.dispose();
  await failsWith("knownSpectra with true", () => pw.mcr(X2, { numComponents: 2, knownSpectra: [partly.map((v, j) => (j === 1 ? true : v))] }), "INVALID_OPTION");
  await failsWith("knownSpectra with Inf", () => pw.mcr(X2, { numComponents: 2, knownSpectra: [partly.map((v, j) => (j === 1 ? Infinity : v))] }), "SHAPE_MISMATCH", "patworks:decomposition:KnownSpectraSize");
  await failsWith("concentrations with null", () => pw.fitCLS(X2, two.map((c, i) => (i ? c : [null, c[1]])), { algorithm: "ls" }), "INVALID_OPTION");
  await failsWith("concentrations with a numeric string", () => pw.fitCLS(X2, two.map((c, i) => (i ? c : ["0.3", c[1]])), { algorithm: "ls" }), "INVALID_OPTION");
  await failsWith("concentrations with true", () => pw.fitCLS(X2, two.map((c, i) => (i ? c : [true, c[1]])), { algorithm: "ls" }), "INVALID_OPTION");
  await failsWith("spectra with null", () => pw.fitCLS(X2.map((r, i) => (i ? r : [null, ...r.slice(1)])), two, { algorithm: "ls" }), "INVALID_OPTION");
  await failsWith("{ X, rows, cols } with a string", () => pw.fitCLS({ X: ["1", ...X2.flat().slice(1)], rows: X2.length, cols: p }, two, { algorithm: "ls" }), "INVALID_OPTION");

  // A step from JSON or written by hand is kept as the factory resolves it.
  const lib = await pw.pipeline({ op: "cls", version: 1, algorithm: "ls", PureSpectra: S, component: 2 }).fit(ds);
  const viaFactory = await pw.pipeline(pw.cls({ algorithm: "ls", pureSpectra: S, component: 2 })).fit(ds);
  truth("a hand-written step with PureSpectra uses the library (= the factory's step)", maxDiff(Array.from((await lib.predict(ds)).values), Array.from((await viaFactory.predict(ds)).values)) === 0);
  lib.dispose();
  viaFactory.dispose();
  const bare = pw.pipeline({ op: "pacls", version: 1, numResidualComponents: 2 });
  const bareCv = await pw.crossValidate(bare, ds, { folds: 3 });
  truth("a step without component predicts component 0, and crossValidate gives a finite RMSECV", Number.isFinite(bareCv.rmse) && bare.steps[0].component === 0);
  truth("describe() of a bare { op: \"pacls\" } step lists every resolved option", JSON.stringify(pw.pipeline({ op: "pacls" }).describe()) === JSON.stringify([pw.pacls()]));
  await failsWith("a JSON step the factory refuses", async () => pw.pipeline({ op: "cls", version: 1, algorithm: "pls" }), "INVALID_OPTION");
  await failsWith("cls() before plsda()", async () => pw.pipeline(pw.cls(), pw.plsda({ components: 2 })), "UNSUPPORTED_PIPELINE");
  const selected = await pw.pipeline(pw.foldPLSSelector({ topK: 20 }), pw.cls()).fit(ds);
  truth("a fitted mixture pipeline lists its selectors", selected.selectors.length === 1 && selected.selectors[0].columns.length === 20);
  selected.dispose();

  // PATworks' responseMatrix: a vector of one value per row is a column.
  const oneComponent = await pw.fitCLS(X, C.map((c) => c[0]), { algorithm: "ls" });
  const flatDiag = await oneComponent.diagnostics(X, C.map((c) => c[0]));
  const colDiag = await oneComponent.diagnostics(X, C.map((c) => [c[0]]));
  truth("diagnostics() takes a flat list of one concentration per row (a column)", maxDiff(flat(flatDiag.metrics.RMSE), flat(colDiag.metrics.RMSE)) === 0);
  oneComponent.dispose();
  const single = await pw.fitPACLS([X[0]], [0.2, 0.9, 0.3].slice(0, 3), { pureSpectra: S });
  truth("fitPACLS with a library and one spectrum takes a flat row of its concentrations", single.numComponents === 3);
  single.dispose();
  await failsWith("score() names itself for an unknown option", async () => {
    const m = await pw.fitCLS(X, C, { algorithm: "ls" });
    try {
      return await m.score(X, C, { foo: 1 });
    } catch (error) {
      if (!/score\(\) of a CLS model/.test(error.message)) throw new Error(`message: ${error.message}`);
      throw error;
    } finally {
      m.dispose();
    }
  }, "INVALID_OPTION");
  const holes = new pw.Dataset({ ...ds, y: Float64Array.from(ds.y, (v, i) => (i === 3 ? NaN : v)) });
  await failsWith("fitCLS of a dataset with a missing reference value names the row", async () => {
    try {
      return await pw.fitCLS(holes, undefined, { algorithm: "ls" });
    } catch (error) {
      if (!error.message.includes(ds.ids[3])) throw new Error(`message: ${error.message}`);
      throw error;
    }
  }, "NON_FINITE");
  // PACLS: a prediction-time shape as a column vector is one shape (PACLS.m shapes()).
  const pa = await pw.fitPACLS(null, null, { pureSpectra: S });
  const shape = band(1200, 40);
  const asRow = await pa.predict(X, { augmentation: [shape] });
  const asColumn = await pa.predict(X, { augmentation: shape.map((v) => [v]) });
  truth("predict() takes a column-vector augmentation as one shape", maxDiff(flat(asRow.concentrations), flat(asColumn.concentrations)) === 0);
  pa.dispose();
  await failsWith("numAugmentationComponents 0", () => pw.fitPACLS(null, null, { pureSpectra: S, augmentation: [shape], numAugmentationComponents: 0 }), "INVALID_OPTION", "MATLAB:validators:mustBePositive");
  await failsWith("numAugmentationComponents 1.5", () => pw.fitPACLS(null, null, { pureSpectra: S, augmentation: [shape], numAugmentationComponents: 1.5 }), "INVALID_OPTION", "MATLAB:validators:mustBeInteger");
  await failsWith("numAugmentationComponents [1, 2]", () => pw.fitPACLS(null, null, { pureSpectra: S, augmentation: [shape], numAugmentationComponents: [1, 2] }), "INVALID_OPTION", "patworks:regression:ConstraintSize");
  const emptyCount = await pw.fitPACLS(null, null, { pureSpectra: S, augmentation: [shape], numAugmentationComponents: [] });
  const noCount = await pw.fitPACLS(null, null, { pureSpectra: S, augmentation: [shape] });
  truth("numAugmentationComponents [] is the default (every shape as given), as PACLS.m's ~isempty",
    maxDiff(flat((await emptyCount.predict(X)).concentrations), flat((await noCount.predict(X)).concentrations)) === 0 && emptyCount.describe().numAugmentationComponents === undefined);
  emptyCount.dispose();
  noCount.dispose();
  const scored = await pw.fitCLS(X, C.map((c) => c[0]), { algorithm: "ls" });
  truth("score() takes a flat list of one concentration per row, as diagnostics()", (await scored.score(X, C.map((c) => c[0]))) === (await scored.score(X, C.map((c) => [c[0]]))));
  scored.dispose();
  const small = await pw.fitPACLS(X, C, { numResidualComponents: 1 });
  truth("small residuals: every singular value (residualSingularValuesComplete)", small.residualSingularValuesComplete === true && small.residualSingularValues.length === Math.min(X.length, p));
  small.dispose();
  // MCR score(dataset) uses the dataset's reference values, as PATworks' unwrapData.
  const m3 = await pw.mcr(ds, { numComponents: 1, maxIterations: 5 });
  const mcrR2 = await m3.score(ds);
  truth("mcr score(dataset) uses the dataset's reference values", Number.isFinite(mcrR2) && mcrR2 === (await m3.score(ds, Array.from(ds.y, (v) => [v]))));
  m3.dispose();
  // cls() and pacls() pipelines in gridSearch, permutationTest and
  // correctBias: refitted on every training fold, as their crossValidate is.
  const split = { method: "venetian", folds: 5 };
  const template = (k) => pw.pipeline(pw.snv(), pw.pacls({ numResidualComponents: k }));
  const grid = await outcome(() => pw.gridSearch((s) => template(s.k), { k: [1, 2] }, ds, split));
  const cv2 = await pw.crossValidate(template(2), ds, split);
  const row = grid.value?.results.find((r) => r.parameters.k === 2);
  truth("gridSearch of pacls() candidates: passed, the k = 2 score equals crossValidate's RMSE (1e-12)", !!row && grid.value.results.every((r) => r.status === "passed") && Math.abs(row.score - cv2.rmse) <= 1e-12 * cv2.rmse, grid.error?.message ?? JSON.stringify(grid.value.results.map((r) => [r.status, r.score, r.errorMessage])));
  grid.value?.bestEstimator?.dispose();
  const perm = await outcome(() => pw.permutationTest(template(2), ds, { numPermutations: 3, cv: split }));
  truth("permutationTest of a pacls() pipeline: its observed RMSE is crossValidate's (1e-12)", !!perm.value && Math.abs(perm.value.observedStatistic - cv2.rmse) <= 1e-12 * cv2.rmse, perm.error?.message);
  const clsFit = await pw.pipeline(pw.cls({ pureSpectra: S, component: 1 })).fit(ds);
  const bias = await outcome(() => pw.correctBias(clsFit, new pw.Dataset({ ...ds, y: Float64Array.from(ds.y, (v) => 1.1 * v + 0.2) })));
  truth("correctBias of a fitted cls() pipeline (fixed library): slope 1/1.1 and intercept -0.2/1.1 for references scaled by 1.1 plus 0.2 (1e-3)", !!bias.value && Math.abs(bias.value.statistics.slope - 1 / 1.1) < 1e-3 && Math.abs(bias.value.statistics.intercept + 0.2 / 1.1) < 1e-3, bias.error?.message ?? String(bias.value?.statistics.slope));
  clsFit.dispose();

  // Wave 10: VIPSelector and SRSelector hold a PLS model that saw the held-out rows. crossValidate of these
  // pipelines gave a score for them (its splits, gridSearch and the other models refused).
  const seen = await pw.pipeline(pw.pls({ components: 2 })).fit(ds);
  const partition = await pw.makeSplits(ds.rows, { method: "kfold", numFolds: 3, seed: 1 });
  for (const [selector, make] of [["VIPSelector", () => pw.vipSelector(seen, { threshold: 0.5 })], ["SRSelector", () => pw.srSelector(seen, { threshold: 1e-4 })]]) {
    for (const [model, step] of [["cls", () => pw.cls({ algorithm: "ls" })], ["pacls", () => pw.pacls()], ["cls with a fixed library", () => pw.cls({ pureSpectra: S, component: 1 })]]) {
      const frozen = pw.pipeline(make(), step());
      for (const [how, options] of [["folds", { folds: 3 }], ["splits", { splits: partition }]]) {
        await failsWith(`${selector} before ${model}, crossValidate({ ${how} })`, () => pw.crossValidate(frozen, ds, options), "CV_FAILED", "patworks:modelSelection:FittedTemplate");
      }
      if (model === "cls with a fixed library") continue;
      const fits = await outcome(async () => (await frozen.fit(ds)).dispose());
      truth(`${selector} before ${model} still fits: only its cross-validation is refused`, !fits.error, fits.error?.message);
    }
  }
  seen.dispose();
}

// ------------------------------------------------------------ timings
console.log("\nTimings (wall times on a shared VM)\n");
{
  const cal = beer.role("calibration");
  const time = async (label, run) => {
    const t = performance.now();
    const r = await run();
    console.log(`    ${label}: ${(performance.now() - t).toFixed(0)} ms${r ? ` (${r})` : ""}`);
  };
  console.log(`  beer calibration (${cal.rows} x ${cal.cols})`);
  await time("crossValidate snv + pacls({ numResidualComponents: 6 }), 5 venetian folds", async () => `RMSECV ${(await pw.crossValidate(pw.pipeline(pw.snv(), pw.pacls({ numResidualComponents: 6 })), cal, { folds: 5 })).rmse.toFixed(3)}`);
  await time("crossValidate snv + cls() (one component, cnnls), 5 folds", async () => `RMSECV ${(await pw.crossValidate(pw.pipeline(pw.snv(), pw.cls()), cal, { folds: 5 })).rmse.toFixed(3)}`);
  await time("mcr 3 components, nonnegative, default maxIterations", async () => {
    const r = await pw.mcr(cal, { numComponents: 3 });
    r.dispose();
    return `lack of fit ${r.lackOfFit.toFixed(3)} %, ${r.numIterations} iterations, ${r.terminationReason}`;
  });
  await time("mcr 3 components with closure, 3 random starts", async () => {
    const r = await pw.mcr(cal, { numComponents: 3, closure: true, numStarts: 3 });
    r.dispose();
    return `lack of fit ${r.lackOfFit.toFixed(3)} %, ${r.numIterations} iterations, start ${r.selectedStart}`;
  });
  if (existsSync(root + "local-data/glucose.json")) {
    const meta = JSON.parse(readFileSync(root + "local-data/glucose.json", "utf8"));
    const raw = readFileSync(root + "local-data/glucose.X.f64");
    const Xg = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8).slice();
    const glucose = { X: Xg, rows: meta.rows, cols: meta.cols };
    console.log(`  glucose study shape (${meta.rows} x ${meta.cols})`);
    await time("mcr 3 components, nonnegative, at most 50 iterations", async () => {
      const r = await pw.mcr(glucose, { numComponents: 3, maxIterations: 50 });
      r.dispose();
      return `lack of fit ${r.lackOfFit.toFixed(3)} %, ${r.numIterations} iterations, ${r.terminationReason}`;
    });
    await time("fitCLS cnnls with the MCR spectra as library, predict every row", async () => {
      const r = await pw.mcr(glucose, { numComponents: 3, maxIterations: 5 });
      const m = await pw.fitCLS(glucose, null, { pureSpectra: r.spectra });
      const out = await m.predict(glucose);
      m.dispose();
      r.dispose();
      return `${out.concentrations.rows} rows`;
    });
    for (const r of [2, 5]) {
      // Raw glucose spectra with 4 or more shapes are refused (ILL_CONDITIONED: the
      // augmented library is nearly dependent); after SNV they fit.
      await time(`pipeline(snv(), pacls({ numResidualComponents: ${r} })) fit, one analyte`, async () => {
        const ds = new pw.Dataset({
          name: "glucose", axis: Float64Array.from({ length: meta.cols }, (_, j) => j), axisName: "variable", axisUnit: "index", responseName: "glucose", responseUnit: "g/L",
          X: Xg, y: Float64Array.from(meta.y), ids: Array.from({ length: meta.rows }, (_, i) => `G${i + 1}`), roles: Array(meta.rows).fill("calibration"),
          sourceRows: Array.from({ length: meta.rows }, (_, i) => i), source: {},
        });
        try {
          const f = await pw.pipeline(pw.snv(), pw.pacls({ numResidualComponents: r })).fit(ds);
          const n = f.model.residualSingularValues.length;
          const complete = f.model.residualSingularValuesComplete;
          f.dispose();
          return `${n} residual singular values${complete ? ", all of them" : ", the leading ones only"}`;
        } catch (error) {
          return `REFUSED (${error.code}), so this time is of a refusal, not a fit`;
        }
      });
    }
  } else {
    console.log("  glucose: local-data/ not found, timing skipped");
  }
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nCLS, PACLS and MCR agree with PATworks' test cases and the NumPy reference on every check.");
