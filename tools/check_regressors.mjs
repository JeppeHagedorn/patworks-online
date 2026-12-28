#!/usr/bin/env node
// The wave-7 regressors through the built WebAssembly modules and the
// public API (web/patworks.js): huberPls, kernelPls, locallyWeightedPls,
// lssvm and sport as pipeline models (fit, predict, crossValidate refitting
// every fold), and sbc, domainInvariantPls, multiBlockRegressor and
// predictionEnsemble.
//
//   node tools/check_regressors.mjs
//
// References: crates/patworks-core/tests/fixtures/regressors_patworks.json
// (the cases of PATworks' MATLAB tests, tools/extract_regressors_fixtures.py,
// with PATworks' own tolerances) and regressors_reference.json (an
// independent NumPy/SciPy recomputation on beer,
// tools/make_regressors_reference.py). Limits against NumPy, relative to
// max(1, |value|): 1e-9 for PLS-based and kernel models (other algorithms
// that agree to rounding; observed values are printed), 1e-8 for HuberPLS
// (weights settle at 1e-6, both stop at the same pass) and SBC, 1e-7 for
// di-PLS (full 926-dimensional eigenproblem in NumPy, the 60-dimensional
// row span here). With local-data/glucose (tools/convert_glucose.py) it
// also times fits at the glucose study's shape. Exits non-zero when a check
// fails.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pw = await import(new URL("../web/patworks.js", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
const upstream = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/regressors_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/regressors_reference.json", "utf8"));
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");
const test = beer.role("test");

let failures = 0;
const absWorst = (a, b) => {
  if (a.length !== b.length) return Infinity;
  let w = 0;
  for (let i = 0; i < a.length; i++) w = Math.max(w, Math.abs(a[i] - b[i]));
  return w;
};
const relWorst = (a, b) => {
  if (a.length !== b.length) return Infinity;
  let w = 0;
  for (let i = 0; i < a.length; i++) w = Math.max(w, Math.abs(a[i] - b[i]) / Math.max(1, Math.abs(b[i])));
  return w;
};
const check = (what, observed, limit) => {
  const ok = observed <= limit;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what.padEnd(70)} ${observed.toExponential(2)}  (limit ${limit.toExponential(0)})`);
};
const truth = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${detail}`}`);
};
const expectError = async (id, run) => {
  try {
    await run();
    return `no error (expected ${id})`;
  } catch (error) {
    return error.details?.id === id ? 0 : `${error.code} ${error.details?.id}: ${error.message}`;
  }
};
const typed = (what, outcome) => truth(what, outcome === 0, outcome);
const datasetOf = (X, y, name = "fixture", prefix = "R") => {
  const n = X.length;
  const p = X[0].length;
  return new pw.Dataset({
    name, axis: Float64Array.from({ length: p }, (_, j) => j), axisName: "variable", axisUnit: "index",
    responseName: "y", responseUnit: "", X: Float64Array.from(X.flat()), y: y ? Float64Array.from(y) : new Float64Array(n).fill(NaN),
    ids: Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`), roles: Array(n).fill("calibration"),
    sourceRows: Array.from({ length: n }, (_, i) => i), source: {},
  });
};
const fitPredict = async (template, train, data) => {
  const fitted = await template.fit(train);
  const values = (await fitted.predict(data)).values;
  fitted.dispose();
  return { values };
};
const r2 = (y, f) => {
  const m = y.reduce((t, v) => t + v, 0) / y.length;
  let res = 0;
  let tot = 0;
  y.forEach((v, i) => {
    res += (v - f[i]) ** 2;
    tot += (v - m) ** 2;
  });
  return 1 - res / tot;
};
const plsPredict = async (X, y, Xnew, { components, scale = false }) => {
  const { values } = await fitPredict(pw.pipeline(pw.pls({ components, scale })), datasetOf(X, y), datasetOf(Xnew, null, "new", "N"));
  return values;
};

// ------------------------------------------------------------------ PATworks' test cases
console.log(`PATworks' test cases (PATworks ${upstream.patworksCommit.slice(0, 7)}; substitute data where the test draws MATLAB randn)`);

console.log("  HuberPLS");
for (const c of upstream.huberPls) {
  const d = datasetOf(c.X, c.y);
  const template = pw.pipeline(pw.huberPls(c.options));
  if (c.kind === "error") {
    typed(c.name, await expectError(c.error, () => template.fit(d)));
    continue;
  }
  if (c.kind === "crossValidation") {
    const tpl = pw.pipeline(...c.steps.map((s) => pw.step(s.step)), pw.huberPls(c.options));
    const cv = await pw.crossValidate(tpl, d, c.split);
    const held = cv.foldIds.map((f, i) => (f === c.expect.fold ? i : -1)).filter((i) => i >= 0);
    const train = cv.foldIds.map((f, i) => (f !== c.expect.fold ? i : -1)).filter((i) => i >= 0);
    const manual = await tpl.fit(d.take(train));
    const want = (await manual.predict(d.take(held))).values;
    check(`${c.name}: fold 1 = manual fit on its training rows`, absWorst(held.map((i) => cv.predictions.values[i]), want), c.expect.absTol);
    truth(`${c.name}: weights from the ${train.length} training rows only`, manual.details.trainingWeights.length === train.length);
    continue;
  }
  const f = await template.fit(d);
  const e = c.expect;
  const det = f.details;
  if (e.converged !== undefined) truth(`${c.name}: converged ${e.converged}`, det.converged === e.converged);
  if (e.weightsOnes) truth(`${c.name}: all weights 1`, det.trainingWeights.every((w) => w === 1));
  if (c.kind === "equalsPls") {
    truth(`${c.name}: one pass`, det.numIterations === 1);
    check(`${c.name}: predictions vs pls()`, absWorst((await f.predict(d)).values, await plsPredict(c.X, c.y, c.X, c.options)), e.predictTol);
  } else if (c.kind === "weightedLeastSquares") {
    // [intercept; coef] solves the weighted least squares at the returned weights (normal equations, 4 x 4).
    const w = det.trainingWeights;
    const rowsX = c.X.map((r) => [1, ...r]);
    const k = rowsX[0].length;
    const A = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => rowsX.reduce((t, r, i) => t + w[i] * r[a] * r[b], 0)));
    const rhs = Array.from({ length: k }, (_, a) => rowsX.reduce((t, r, i) => t + w[i] * r[a] * c.y[i], 0));
    for (let col = 0; col < k; col++) {
      for (let row = col + 1; row < k; row++) {
        const m = A[row][col] / A[col][col];
        for (let j = col; j < k; j++) A[row][j] -= m * A[col][j];
        rhs[row] -= m * rhs[col];
      }
    }
    const sol = Array(k).fill(0);
    for (let row = k - 1; row >= 0; row--) sol[row] = (rhs[row] - A[row].slice(row + 1).reduce((t, v, j) => t + v * sol[row + 1 + j], 0)) / A[row][row];
    check(`${c.name}`, absWorst([det.intercept, ...det.coef], sol), e.absTol);
    truth(`${c.name}: weight of sample ${e.weightBelow[0] + 1} below ${e.weightBelow[1]}`, w[e.weightBelow[0]] < e.weightBelow[1], String(w[e.weightBelow[0]]));
    truth(`${c.name}: ${e.scoreColumns} score columns`, (await f.transform(d)).columns === e.scoreColumns);
  } else if (c.kind === "outlier") {
    const xNew = datasetOf(c.xNew, null, "new", "N");
    const robust = (await f.predict(xNew)).values;
    const ordinary = await plsPredict(c.X, c.y, c.xNew, { components: 1 });
    const dist = (v) => Math.sqrt(v.reduce((t, x, i) => t + (x - c.clean[i]) ** 2, 0));
    truth(`${c.name}: weight below ${e.weightBelow[1]}`, det.trainingWeights[e.weightBelow[0]] < e.weightBelow[1]);
    truth(`${c.name}: error under ${e.ratio} of ordinary PLS's`, dist(robust) < e.ratio * dist(ordinary), `${dist(robust)} vs ${dist(ordinary)}`);
    check(`${c.name}: one row alone = in a batch`, Math.abs((await f.predict(xNew.take([1]))).values[0] - robust[1]), e.singleRowTol);
  } else if (c.kind === "constant") {
    truth(`${c.name}: no component, zero coefficients`, det.numComponentsFitted === 0 && det.coef.every((v) => v === 0));
    truth(`${c.name}: predicts ${e.prediction}`, (await f.predict(datasetOf(c.query, null, "q", "Q"))).values[0] === e.prediction);
  } else if (c.kind === "iterationLimit") {
    truth(`${c.name}`, det.terminationReason === e.reason && det.weightChange > e.weightChangeAbove && f.warnings.length === 1);
  }
  f.dispose();
}

console.log("  KernelPLS");
for (const c of upstream.kernelPls) {
  const d = datasetOf(c.X, c.y);
  if (c.kind === "error") {
    typed(c.name, await expectError(c.error, () => pw.pipeline(pw.kernelPls(c.options)).fit(d)));
  } else if (c.kind === "equalsPls") {
    const f = await pw.pipeline(pw.kernelPls(c.options)).fit(d);
    const xn = datasetOf(c.Xnew, null, "new", "N");
    check(`${c.name}: new rows`, absWorst((await f.predict(xn)).values, await plsPredict(c.X, c.y, c.Xnew, c.pls)), c.expect.absTol);
    check(`${c.name}: calibration rows`, absWorst((await f.predict(d)).values, await plsPredict(c.X, c.y, c.X, c.pls)), c.expect.absTol);
    f.dispose();
  } else if (c.kind === "orthonormal") {
    const f = await pw.pipeline(pw.kernelPls(c.options)).fit(d);
    const T = f.details.xScores;
    let gram = 0;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) gram = Math.max(gram, Math.abs(T.reduce((t, r) => t + r[a] * r[b], 0) - (a === b ? 1 : 0)));
    check(`${c.name}: T'T = I`, gram, c.expect.gramTol);
    check(`${c.name}: transform(X) = T`, absWorst((await f.transform(d)).scores, T.flat()), c.expect.transformTol);
    truth(`${c.name}: width > 0`, f.details.fittedKernelScale > 0);
    f.dispose();
  } else if (c.kind === "nonlinear") {
    const score = async (o) => r2(c.y, (await fitPredict(pw.pipeline(pw.kernelPls(o)), d, d)).values);
    const [lin, rbf, poly] = [await score(c.models.linear), await score(c.models.rbf), await score(c.models.poly)];
    truth(`${c.name}: R² rbf ${rbf.toFixed(3)} > linear ${lin.toFixed(3)} + ${c.expect.rbfOverLinear}`, rbf > lin + c.expect.rbfOverLinear);
    truth(`${c.name}: R² polynomial ${poly.toFixed(4)} > ${c.expect.polyAbove}`, poly > c.expect.polyAbove);
  }
}

console.log("  LocallyWeightedPLS");
for (const c of upstream.lwPls) {
  const d = datasetOf(c.X, c.y);
  if (c.kind === "error") {
    typed(c.name, await expectError(c.error, async () => pw.pipeline(pw.locallyWeightedPls(c.options)).fit(d)));
    continue;
  }
  const f = await pw.pipeline(pw.locallyWeightedPls(c.options)).fit(d);
  if (c.kind === "equalsPls") {
    check(c.name, absWorst((await f.predict(datasetOf(c.Xnew, null, "new", "N"))).values, await plsPredict(c.X, c.y, c.Xnew, c.pls)), c.expect.absTol);
  } else if (c.kind === "neighbors") {
    const local = await f.localDetails(datasetOf(c.Xnew, null, "new", "N"));
    const e = c.expect;
    truth(`${c.name}: ${e.k} neighbours, largest weight 1, effective <= ${e.k}, ${e.componentsUsed} LVs`,
      local.neighbors.every((r) => r.length === e.k) && local.weights.every((w) => Math.max(...w) === 1) &&
      local.effectiveNumNeighbors.every((v) => v <= e.effectiveMax) && local.numComponentsUsed.every((v) => v === e.componentsUsed));
  } else if (c.kind === "curved") {
    const err = (v) => v.reduce((t, x, i) => t + (x - c.y[i]) ** 2, 0);
    const local = (await f.predict(d)).values;
    truth(`${c.name}`, err(local) < err(await plsPredict(c.X, c.y, c.X, c.pls)));
  }
  f.dispose();
}

console.log("  LSSVM");
for (const c of upstream.lssvm) {
  const d = datasetOf(c.X, c.y);
  const template = () => pw.pipeline(pw.lssvm(c.options));
  if (c.kind === "error") {
    typed(c.name, await expectError(c.error, async () => template().fit(d)));
    continue;
  }
  const f = await template().fit(d);
  const det = f.details;
  if (c.kind === "featureMismatch") {
    const narrow = datasetOf(c.X.map((r) => r.slice(0, 3)), null, "narrow", "N");
    typed(c.name, await expectError(c.error, () => f.predict(narrow)));
  } else if (c.kind === "kernelRidge") {
    const e = c.expect;
    truth(`${c.name}: solver ${det.solver}`, e.solver ? det.solver === e.solver : e.solverIn.includes(det.solver));
    check(`${c.name}: bias and alpha`, absWorst([det.bias, ...det.alpha], [e.bias, ...e.alpha]), e.absTol);
    if (e.queryPredictions) {
      check(`${c.name}: predictions`, absWorst((await f.predict(datasetOf(c.query, null, "q", "Q"))).values, e.queryPredictions), e.absTol);
      check(`${c.name}: sum(alpha) = 0`, Math.abs(det.alpha.reduce((t, v) => t + v, 0)), e.absTol);
    }
  } else if (c.kind === "looRefits") {
    const explicit = [];
    for (let i = 0; i < d.rows; i++) {
      const keep = [...Array(d.rows).keys()].filter((r) => r !== i);
      const g = await template().fit(d.take(keep));
      explicit.push(c.y[i] - (await g.predict(d.take([i]))).values[0]);
      g.dispose();
    }
    check(`${c.name}`, absWorst(det.looResiduals, explicit), c.expect.absTol);
    const cv = await pw.crossValidate(template(), d, { method: "loo" });
    check(`${c.name}: = crossValidate loo`, absWorst(det.looPredictions, cv.predictions.values), c.expect.absTol);
  } else if (c.kind === "linearCoef") {
    const manual = c.X.map((r) => r.reduce((t, v, j) => t + v * det.coef[j], det.intercept));
    check(`${c.name}`, absWorst((await f.predict(d)).values, manual), c.expect.absTol);
  }
  f.dispose();
}

console.log("  SBC");
for (const c of upstream.sbc) {
  const noise = datasetOf(c.X, null);
  if (c.kind === "error") {
    typed(c.name, await expectError(c.error, () => pw.sbc(c.options).fit(noise)));
    continue;
  }
  const f = await pw.sbc(c.options).fit(noise);
  const e = c.expect;
  check(`${c.name}: coefficients`, absWorst(f.details.coef, e.coef), e.absTol);
  if (e.unitResponse !== undefined) check(`${c.name}: unit response`, Math.abs(f.details.unitResponse - e.unitResponse), e.unitTol);
  if (e.predictions) check(`${c.name}: predictions`, absWorst((await f.predict(datasetOf(c.query, null, "q", "Q"))).values, e.predictions), e.absTol);
  f.dispose();
}

console.log("  DomainInvariantPLS");
for (const c of upstream.diPls) {
  const src = datasetOf(c.X, c.y);
  const tgt = datasetOf(c.target, null, "target", "T");
  const spec = (o = c.options ?? {}) => pw.domainInvariantPls(o);
  if (c.kind === "error") {
    typed(c.name, await expectError(c.error, () => spec().fit(src, tgt)));
  } else if (c.kind === "closedForm") {
    const f = await spec().fit(src, tgt);
    const e = c.expect;
    check(`${c.name}: coefficients`, absWorst(f.details.coef, e.coef), e.absTol);
    check(`${c.name}: score variances`, absWorst([...f.details.sourceScoreVariance, ...f.details.targetScoreVariance], [...e.sourceScoreVariance, ...e.targetScoreVariance]), e.absTol);
  } else if (c.kind === "zeroPenalty") {
    const f = await spec().fit(src, tgt);
    check(`${c.name}: source predictions vs pls()`, absWorst((await f.predict(src, { domain: "source" })).values, await plsPredict(c.X, c.y, c.X, c.pls)), c.expect.absTol);
    const zm = c.target[0].map((_, j) => c.target.reduce((t, r) => t + r[j], 0) / c.target.length);
    const xm = c.X[0].map((_, j) => c.X.reduce((t, r) => t + r[j], 0) / c.X.length);
    const moved = c.target.map((r) => r.map((v, j) => v - zm[j] + xm[j]));
    check(`${c.name}: target predictions`, absWorst((await f.predict(tgt)).values, await plsPredict(c.X, c.y, moved, c.pls)), c.expect.absTol);
  } else if (c.kind === "wide") {
    const q = c.q;
    const wide = (M) => M.map((r) => q.map((qr) => qr.reduce((t, v, k) => t + v * r[k], 0)));
    const narrow = await spec().fit(src, tgt);
    const w = await spec().fit(datasetOf(wide(c.X), c.y), datasetOf(wide(c.target), null, "t", "T"));
    check(`${c.name}: predictions`, absWorst((await w.predict(datasetOf(wide(c.target), null, "t", "T"))).values, (await narrow.predict(tgt)).values), c.expect.absTol);
  } else if (c.kind === "heldOut") {
    const f = await spec().fit(src, tgt);
    const p = (await f.predict(datasetOf(c.rows, null, "r", "Q"))).values;
    check(`${c.name}: repeated rows`, Math.abs(p[0] - p[2]), c.expect.absTol);
    check(`${c.name}: target mean`, absWorst(f.details.targetMean, c.expect.targetMean), c.expect.meanTol);
    check(`${c.name}: the target mean predicts mean(y)`, Math.abs((await f.predict(datasetOf([f.details.targetMean], null, "m", "M"))).values[0] - c.expect.yMean), c.expect.absTol);
  } else if (c.kind === "prefix") {
    const steps = c.steps.map((s) => pw.step(s.step));
    const auto = await spec({ ...c.options, preprocessing: steps }).fit(src, tgt);
    // Manual: the scaler fitted on the source alone, applied to both.
    const scaledSource = await applySteps(src, src, steps);
    const scaledTarget = await applySteps(src, tgt, steps);
    const manual = await spec(c.options).fit(scaledSource, scaledTarget);
    check(`${c.name}`, absWorst((await auto.predict(tgt)).values, (await manual.predict(scaledTarget)).values), c.expect.absTol);
  } else if (c.kind === "shift") {
    const plain = await spec({ components: 1, regularization: 0 }).fit(src, tgt);
    const adapted = await spec({ components: 1, regularization: 100 }).fit(src, tgt);
    const gap = (f) => Math.abs(f.details.targetScoreVariance[0] - f.details.sourceScoreVariance[0]);
    truth(`${c.name}: the penalty narrows the variance gap`, gap(adapted) < gap(plain));
    const flat = datasetOf(c.flat, null, "flat", "F");
    const est = await spec({ components: 2 }).fit(src, flat);
    truth(`${c.name}: flat target score variances [0, 0]`, est.details.targetScoreVariance.every((v) => v === 0));
    check(`${c.name}: flat target predicts mean(y)`, absWorst((await est.predict(flat)).values, Array(flat.rows).fill(c.expect.yMean)), c.expect.absTol);
  } else if (c.kind === "constant") {
    const f = await spec().fit(datasetOf(c.X, c.y.map(() => c.constant)), tgt);
    truth(`${c.name}`, f.details.numComponentsFitted === 0 && (await f.predict(tgt)).values.every((v) => v === c.constant));
  }
}
async function applySteps(train, data, steps) {
  const f = await pw.pipeline(...steps, pw.pls({ components: 1 })).fit(train);
  const X = f.preprocessor.transform(data.X, data.rows);
  f.dispose();
  return new pw.Dataset({ ...data, X: Float64Array.from(X) });
}

console.log("  SPORT");
const viewSteps = (views) => views.map((v) => (v === null ? [] : v.map((s) => pw.step(s.step, s.Features ? { features: s.Features } : {}))));
for (const c of upstream.sport) {
  const d = datasetOf(c.X, c.y);
  const make = () => pw.pipeline(pw.sport({ views: viewSteps(c.views), components: c.components }));
  if (c.kind === "error") {
    typed(c.name, await expectError(c.error, async () => make().fit(d)));
    continue;
  }
  if (c.kind === "crossValidation") {
    const cv = await pw.crossValidate(make(), d, c.split);
    let worst = 0;
    for (let k = 0; k < cv.numFolds; k++) {
      const held = cv.foldIds.map((f, i) => (f === k ? i : -1)).filter((i) => i >= 0);
      const train = cv.foldIds.map((f, i) => (f !== k ? i : -1)).filter((i) => i >= 0);
      const m = await make().fit(d.take(train));
      worst = Math.max(worst, absWorst(held.map((i) => cv.predictions.values[i]), (await m.predict(d.take(held))).values));
      m.dispose();
    }
    check(`${c.name}`, worst, c.expect.absTol);
    continue;
  }
  const xn = datasetOf(c.Xnew, null, "new", "N");
  if (c.kind === "constant") {
    const f = await make().fit(datasetOf(c.X, c.y.map(() => c.constant)));
    truth(`${c.name}`, f.details.numComponentsFitted.every((k) => k === 0) && (await f.predict(xn)).values.every((v) => v === c.constant));
    continue;
  }
  const f = await make().fit(d);
  const pred = (await f.predict(xn)).values;
  const parts = await f.contributions(xn);
  const e = c.expect;
  if (e.fitted) truth(`${c.name}: components fitted ${JSON.stringify(f.details.numComponentsFitted)}`, JSON.stringify(f.details.numComponentsFitted) === JSON.stringify(e.fitted));
  if (e.zeroPart !== undefined) truth(`${c.name}: view ${e.zeroPart + 1} contributes exactly 0`, Array.from({ length: xn.rows }, (_, i) => parts.values[i * parts.views + e.zeroPart]).every((v) => v === 0));
  if (c.kind === "equalsPls") {
    check(`${c.name}: vs pls()`, absWorst(pred, await plsPredict(c.X, c.y, c.Xnew, c.pls)), e.absTol);
    if (e.partTol) {
      const sums = Array.from({ length: xn.rows }, (_, i) => parts.intercept + Array.from({ length: parts.views }, (_, k) => parts.values[i * parts.views + k]).reduce((t, v) => t + v, 0));
      check(`${c.name}: mean(y) + contributions`, absWorst(pred, sums), e.partTol);
    }
  } else if (c.kind === "parts") {
    check(`${c.name}: predictions`, absWorst(pred, e.predictions), e.absTol);
    if (e.parts) {
      check(`${c.name}: contributions`, absWorst(parts.values, e.parts.flat()), e.absTol);
      check(`${c.name}: one row alone`, Math.abs((await f.predict(xn.take([e.singleRow]))).values[0] - pred[e.singleRow]), e.singleTol);
      const [t1, t2] = f.details.xScores;
      check(`${c.name}: |T1'T2|`, Math.abs(t1.reduce((t, r, i) => t + r[0] * t2[i][0], 0)), e.scoreProduct);
    }
  } else if (c.kind === "interceptOnly") {
    check(`${c.name}`, absWorst(pred, Array(xn.rows).fill(e.yMean)), e.absTol);
  }
  f.dispose();
}

console.log("  SPORT: a view is any unfitted preprocessing (SPORT.m: Views{k}.fitTransform(X, y, Metadata=...))");
{
  const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(new URL("../web/data/beer.json", import.meta.url), "utf8"))).window(1100, 1400);
  const batched = (d) => new pw.Dataset({ ...d, groups: d.ids.map((_, i) => `batch ${(i * 7) % 3}`), groupName: "batch" });
  const [cal, test] = [batched(beer.role("calibration")), batched(beer.role("test"))];
  /** What `steps` give of the rows of `data`, fitted on `train` as the first part of a pipeline. */
  const output = async (steps, train, data) => {
    if (!steps.length) return { train: train.X, data: data.X };
    const f = await pw.pipeline(...steps, pw.pls({ components: 1 })).fit(train);
    const read = (d) => Float64Array.from(f.preprocessor.transformGrouped?.(d.X, d.rows, Uint32Array.from(d.groups, (g) => f.preprocessor.prepGroupNames?.indexOf(g) ?? 0), d) ?? f.preprocessor.transform(d.X, d.rows, d));
    const out = { train: read(train), data: read(data) };
    f.dispose();
    return out;
  };
  const matrix = (X, rows) => Array.from({ length: rows }, (_, i) => Array.from(X.subarray((i * X.length) / rows, ((i + 1) * X.length) / rows)));
  const dot = (a, b) => a.reduce((t, v, i) => t + v * b[i], 0);
  /** SPORT by its definition: pls() of every centred block without what the earlier scores (at right angles) say of it, on what they left of the response. */
  async function byHand(views, counts, train, data) {
    let left = Array.from(train.y);
    const mean = left.reduce((t, v) => t + v, 0) / left.length;
    left = left.map((v) => v - mean);
    const scores = [];
    const newScores = [];
    const parts = [];
    for (const [k, steps] of views.entries()) {
      const out = await output(steps, train, data);
      const [A, B] = [matrix(out.train, train.rows), matrix(out.data, data.rows)];
      const centre = A[0].map((_, j) => A.reduce((t, row) => t + row[j], 0) / A.length);
      for (const M of [A, B]) for (const row of M) row.forEach((v, j) => (row[j] = v - centre[j]));
      const priors = scores.map((t) => A[0].map((_, j) => A.reduce((sum, row, i) => sum + t[i] * row[j], 0) / dot(t, t)));
      for (const [M, T] of [[A, scores], [B, newScores]]) M.forEach((row, i) => T.forEach((t, a) => row.forEach((v, j) => (row[j] = v - t[i] * priors[a][j]))));
      const f = await pw.pipeline(pw.pls({ components: counts[k] })).fit(datasetOf(A, left));
      const [own, next] = [datasetOf(A, left), datasetOf(B, null, "new", "N")];
      const fitted = (await f.predict(own)).values;
      left = left.map((v, i) => v - fitted[i]);
      parts.push(Array.from((await f.predict(next)).values));
      for (const [d, T] of [[own, scores], [next, newScores]]) {
        const { scores: t } = await f.transform(d);
        for (let a = 0; a < counts[k]; a++) T.push(Array.from({ length: d.rows }, (_, i) => t[i * counts[k] + a]));
      }
      f.dispose();
    }
    return { parts, values: parts[0].map((_, i) => mean + parts.reduce((t, part) => t + part[i], 0)) };
  }
  const every = {
    "SNIPBaseline": pw.snipBaseline({ maxHalfWidth: 20 }), "WaveletDenoiser": pw.waveletDenoiser(), "GaussianSmoother": pw.gaussianSmoother(), "SplineBaseline": pw.splineBaseline(), "VSN": pw.vsn(),
    "PCA": pw.pca({ numComponents: 5 }), "OSC, which learns the references": pw.osc(), "CovSelSelector, which learns them": pw.covSelSelector({ topK: 20 }), "GroupCenter(within), which reads the batches": pw.groupCenterStep(),
    "FeatureUnion": pw.featureUnion([["a", pw.snv()], ["b", pw.pca({ numComponents: 2 })]]), "RobustPCA, of a later family": pw.robustPca({ numComponents: 4 }),
  };
  for (const [name, step] of Object.entries(every)) {
    const views = [[], [pw.snv(), step]];
    const template = pw.pipeline(pw.sport({ views, components: [2, 2] }));
    const f = await template.fit(cal);
    const [p, parts, hand] = [(await f.predict(test)).values, await f.contributions(test), await byHand(views, [2, 2], cal, test)];
    check(`${name}: predictions and contributions by the definition`, Math.max(relWorst(p, hand.values), relWorst(parts.values, hand.parts[0].flatMap((v, i) => [v, hand.parts[1][i]]))), 1e-7);
    const cv = await pw.crossValidate(template, cal, { folds: 4 });
    const folds = [0, 1, 2, 3].map((k) => [cal.take([...cal.ids.keys()].filter((i) => cv.foldIds[i] !== k)), cal.take([...cal.ids.keys()].filter((i) => cv.foldIds[i] === k))]);
    const refits = await Promise.all(folds.map(async ([train, held]) => { const { values } = await fitPredict(template, train, held); return held.ids.map((id, i) => [id, values[i]]); }));
    const byId = new Map(refits.flat());
    const reopened = pw.openRecipe(JSON.stringify(pw.recipe({ study: beer, window: [1100, 1400], template }))).template;
    const again = (await fitPredict(reopened, cal, test)).values;
    truth(`${name}: every fold fits the view anew, and a recipe holds it, bit for bit`, cal.ids.every((id, i) => Object.is(byId.get(id), cv.predictions.values[i])) && again.every((v, i) => Object.is(v, p[i])));
    f.dispose();
  }
  const within = pw.pipeline(pw.sport({ views: [[], [pw.groupCenterStep()]], components: [2, 2] }));
  const without = async (run) => {
    try {
      await run();
      return "no error";
    } catch (error) {
      return error.code === "INVALID_STEP" && /\(patworks:preprocessing:MissingGroupLabels\)$/.test(error.message) ? 0 : `${error.code}: ${error.message}`;
    }
  };
  const f = await within.fit(cal);
  typed("a view that centres each batch says so of spectra without batches, in fit()", await without(() => within.fit(new pw.Dataset({ ...cal, groups: null }))));
  typed("... and in predict()", await without(() => f.predict(new pw.Dataset({ ...test, groups: null }))));
  f.dispose();
  const unused = await pw.pipeline(pw.sport({ views: [[pw.groupCenterStep()], []], components: [0, 2] })).fit(new pw.Dataset({ ...cal, groups: null }));
  truth("a view of 0 components is not fitted (zeroViewsAreNeverFittedOrTransformed)", unused.details.numComponentsFitted.join() === "0,2" && (await unused.predict(new pw.Dataset({ ...test, groups: null }))).values.length === test.rows);
  unused.dispose();
}

console.log("  MultiBlockRegressor");
for (const c of upstream.multiBlock) {
  const model = pw.multiBlockRegressor({ estimator: pw.pls(c.estimator), ...(c.options ?? {}) });
  if (c.kind === "error") {
    typed(c.name, await expectError(c.error, () => model.fit(c.blocks, { y: c.y, sampleIds: c.sampleIds })));
    continue;
  }
  const f = await model.fit(c.blocks, { y: c.y, sampleIds: c.sampleIds });
  if (c.kind === "predictError") {
    typed(c.name, await expectError(c.error, () => f.predict(c.testBlocks)));
  } else if (c.kind === "predict") {
    const p = await f.predict(c.testBlocks);
    const e = c.expect;
    check(`${c.name}`, absWorst(p.values, e.predictions), e.absTol);
    if (e.ids) truth(`${c.name}: in the first block's order`, JSON.stringify(p.ids) === JSON.stringify(e.ids));
    if (e.blockScalePositive) truth(`${c.name}: block scales > 0`, Array.from(f.blockScale).every((s) => s > 0));
    // diagnostics() and score() against the numbers of the test, given in another order.
    const back = [...p.ids.keys()].reverse();
    const given = { y: back.map((i) => e.predictions[i] + i), sampleIds: back.map((i) => p.ids[i]) };
    const d = await f.diagnostics(c.testBlocks, given);
    check(`${c.name}: diagnostics() with the references in another order, residual = reference - prediction`, absWorst(d.residuals, p.ids.map((_, i) => i)), e.absTol);
    const by = await pw.evaluate({ ids: p.ids, y: Float64Array.from(p.ids, (_, i) => e.predictions[i] + i) }, p);
    check(`${c.name}: its metrics and score() = evaluate()`, absWorst([d.metrics.rmse, d.metrics.bias, d.metrics.sep, d.metrics.r2, await f.score(c.testBlocks, given)], [by.rmse, by.bias, by.sep, by.r2, by.r2]), 1e-12);
    if (e.trainingCount) truth(`${c.name}: ${e.trainingCount} samples kept, not ${e.notTrained}`, f.trainingSampleIds.length === e.trainingCount && !f.trainingSampleIds.includes(e.notTrained));
  } else if (c.kind === "transform") {
    const m = f.transform(c.testBlocks);
    check(`${c.name}`, absWorst(m.X, c.expect.matrix.flat()), c.expect.absTol);
    truth(`${c.name}: ids`, JSON.stringify(m.ids) === JSON.stringify(c.expect.ids));
  }
  f.dispose();
}

console.log("  PredictionEnsemble");
for (const c of upstream.ensemble) {
  const d = datasetOf(c.X, c.y);
  const xn = datasetOf(c.Xnew, null, "new", "N");
  const members = c.members.map((m) => pw.pls({ components: m.components }));
  if (c.kind === "error") {
    typed(c.name, await expectError(c.error, async () => pw.predictionEnsemble(members, c.options)));
    continue;
  }
  const f = await pw.predictionEnsemble(members, c.options).fit(d);
  const parts = await f.predictMembers(xn);
  const pred = (await f.predict(xn)).values;
  const e = c.expect;
  if (c.kind === "mean") check(c.name, absWorst(pred, parts[0].map((v, i) => parts.reduce((t, p) => t + p[i], 0) / parts.length)), e.absTol);
  if (c.kind === "weights") {
    check(`${c.name}: weights`, absWorst(f.memberWeights, e.memberWeights), e.weightTol);
    check(`${c.name}: predictions`, absWorst(pred, parts[0].map((v, i) => 0.75 * v + 0.25 * parts[1][i])), e.absTol);
  }
  if (c.kind === "median") check(c.name, absWorst(pred, parts[0].map((_, i) => parts.map((p) => p[i]).sort((a, b) => a - b)[1])), e.absTol);
  if (c.kind === "cvWeights") {
    const errors = [];
    for (const m of members) {
      const oof = new Float64Array(d.rows);
      const folds = f.weightFoldIds;
      for (let k = 0; k <= Math.max(...folds); k++) {
        const held = folds.map((g, i) => (g === k ? i : -1)).filter((i) => i >= 0);
        const train = folds.map((g, i) => (g !== k ? i : -1)).filter((i) => i >= 0);
        const g = await pw.pipeline(m).fit(d.take(train));
        (await g.predict(d.take(held))).values.forEach((v, j) => (oof[held[j]] = v));
      }
      errors.push(oof.reduce((t, v, i) => t + (v - c.y[i]) ** 2, 0) / d.rows);
    }
    check(`${c.name}: out-of-fold MSE`, absWorst(f.cvErrors, errors), e.absTol);
    truth(`${c.name}: the better member weighs more (${Array.from(f.memberWeights, (w) => w.toFixed(3))})`, f.memberWeights[1] > f.memberWeights[0]);
  }
  f.dispose();
}

// ------------------------------------------------------------------ workflows
// These models in crossValidate, gridSearch, nestedValidate,
// permutationTest and correctBias (PATworks' LSSVMTest runs gridSearch over
// LSSVM Gamma and KernelScale). References: crossValidate's own folds and
// pls() results, and closed forms computed here.
console.log("\nWorkflows (beer calibration rows)");
{
  const huber3 = () => pw.pipeline(pw.huberPls({ components: 3 }));
  // Grouped data split row-wise: the same warnings as for pls().
  const batches = Array.from({ length: cal.rows }, (_, i) => ["B1", "B2", "B3", "b01"][i % 4]);
  const grouped = new pw.Dataset({ ...cal, groups: batches, groupName: "batch" });
  const cvH = await pw.crossValidate(huber3(), grouped, { folds: 5 });
  const cvP = await pw.crossValidate(pw.pipeline(pw.pls({ components: 3 })), grouped, { folds: 5 });
  truth(`crossValidate warns as for pls() (${cvH.warnings.length} warnings)`, cvH.warnings.length === 2 && JSON.stringify(cvH.warnings) === JSON.stringify(cvP.warnings), JSON.stringify(cvH.warnings));
  truth("crossValidate: rmsecv, rmsec and bestComponents are null (no curve)", cvH.rmsecv === null && cvH.rmsec === null && cvH.bestComponents === null && cvH.components === 3);
  const byGroup = await pw.crossValidate(huber3(), grouped, { method: "groups" });
  truth("crossValidate by groups: no spread warning", !byGroup.warnings.some((w) => /more than one fold/.test(w)) && byGroup.foldNames.length === 4);
  // A fold that cannot be fitted is named.
  const failure = await (async () => {
    try {
      await pw.crossValidate(pw.pipeline(pw.huberPls({ components: 35 })), cal, { folds: 5 });
      return null;
    } catch (error) {
      return error;
    }
  })();
  truth(
    "crossValidate: a failing fold is named, its PATworks id kept",
    failure?.code === "COMPONENTS_UNAVAILABLE" && failure.details?.id === "patworks:regression:TooManyComponents" && /^Fitting without fold 1 of 5 \(/.test(failure.message) && failure.details.fold === 0,
    `${failure?.code} ${failure?.details?.id}: ${failure?.message}`,
  );

  // gridSearch over a mixed grid: pls() through the engine, the others refitted.
  const split = { method: "venetian", folds: 4 };
  const make = (s) =>
    s.model === "pls"
      ? pw.pipeline(pw.pls({ components: s.c }))
      : s.model === "kpls"
        ? pw.pipeline(pw.kernelPls({ components: s.c }))
        : pw.pipeline(pw.lssvm({ gamma: [1, 10, 100][s.c - 2] }));
  const grid = pw.parameterGrid({ model: ["pls", "kpls", "lssvm"], c: [2, 3, 4] });
  const progress = [];
  const search = await pw.gridSearch(make, grid, cal, { ...split, onProgress: (p) => progress.push(p.done) });
  let worst = 0;
  for (const row of search.results) {
    const cv = await pw.crossValidate(make(row.parameters), cal, split);
    worst = Math.max(worst, Math.abs(row.score - cv.rmse) / cv.rmse);
  }
  truth(`gridSearch: all ${search.results.length} candidates passed`, search.results.every((r) => r.status === "passed"), JSON.stringify(search.results.map((r) => r.errorMessage)));
  check("gridSearch: each score = crossValidate's RMSE on the same folds (relative)", worst, 1e-12);
  truth(`gridSearch: progress reaches ${grid.length} in order`, progress.at(-1) === grid.length && progress.every((d, i) => i === 0 || d >= progress[i - 1]), JSON.stringify(progress));
  const best = make(search.bestParameters);
  check("gridSearch: bestEstimator = the best candidate refitted on all rows", absWorst((await search.bestEstimator.predict(test)).values, (await fitPredict(best, cal, test)).values), 0);
  search.bestEstimator.dispose();
  const kgrid = pw.parameterGrid({ gamma: [1, 10, 100], kernelScale: [10, 30] });
  const lsearch = await pw.gridSearch((s) => pw.pipeline(pw.lssvm(s)), kgrid, cal, { ...split, scoring: "rmse", errorAction: "error", refit: false });
  truth("gridSearch over LSSVM gamma x kernelScale (LSSVMTest): 6 finite scores", lsearch.results.length === 6 && lsearch.results.every((r) => Number.isFinite(r.score)));
  const bad = await pw.gridSearch(() => pw.pipeline(pw.plsda({ components: 2 })), [{}], cal, split).catch((error) => error);
  truth("gridSearch: a classifier candidate on data without classes says so", bad.code === "NO_SUCCESSFUL_CANDIDATES" && /NO_CLASSES.*A classifier needs a dataset with class labels/.test(bad.message), bad.message);

  // nestedValidate around a gridSearch of kernelPls.
  const nested = await pw.nestedValidate(
    (train, inner) => pw.gridSearch((s) => pw.pipeline(pw.kernelPls({ components: s.c })), { c: [2, 4] }, train, inner),
    cal, { method: "venetian", folds: 3 });
  let nestedWorst = 0;
  for (const fold of nested.outerFolds) {
    const choice = await fitPredict(pw.pipeline(pw.kernelPls({ components: fold.bestParameters.c })), cal.take(fold.trainIds.map((id) => cal.ids.indexOf(id))), cal.take(fold.testIds.map((id) => cal.ids.indexOf(id))));
    nestedWorst = Math.max(nestedWorst, absWorst(fold.testIds.map((id) => nested.predictions.values[cal.ids.indexOf(id)]), choice.values));
  }
  check("nestedValidate(gridSearch of kernelPls): outer predictions = the chosen model refitted", nestedWorst, 0);

  // permutationTest: the identity order scores the observed statistic.
  const identity = Array.from({ length: cal.rows }, (_, i) => i);
  const perm = await pw.permutationTest(pw.pipeline(pw.lssvm()), grouped, { permutations: [identity, identity.slice().reverse()], cv: { folds: 5 } });
  const cvL = await pw.crossValidate(pw.pipeline(pw.lssvm()), grouped, { folds: 5 });
  check("permutationTest(lssvm): observed = crossValidate's RMSE", Math.abs(perm.observedStatistic - cvL.rmse), 1e-12);
  check("permutationTest(lssvm): identity shuffle = observed", Math.abs(perm.nullStatistics[0] - perm.observedStatistic), 0);
  truth("permutationTest(lssvm): minimize, shuffled worse, the grouped-split warning", perm.direction === "minimize" && perm.nullStatistics[1] > perm.observedStatistic && perm.warnings.length === 1);
  const ens = pw.predictionEnsemble([pw.pls({ components: 3 }), pw.pipeline(pw.huberPls({ components: 3 }))]);
  const permE = await pw.permutationTest(ens, cal, { permutations: [identity], cv: { folds: 4 } });
  check("permutationTest(ensemble): identity shuffle = crossValidate's RMSE", Math.abs(permE.nullStatistics[0] - (await pw.crossValidate(ens, cal, { folds: 4 })).rmse), 1e-12);

  // correctBias: least squares of prediction on reference.
  const fitted = await huber3().fit(cal);
  const raw = (await fitted.predict(test)).values;
  const n = test.rows;
  const my = test.y.reduce((t, v) => t + v, 0) / n;
  const mp = raw.reduce((t, v) => t + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (test.y[i] - my) * (raw[i] - mp);
    sxx += (test.y[i] - my) ** 2;
  }
  const slope = sxy / sxx;
  const intercept = mp - slope * my;
  const corrected = await pw.correctBias(fitted, test);
  check("correctBias(huberPls): slope and intercept = least squares", Math.max(Math.abs(corrected.statistics.slope - slope), Math.abs(corrected.statistics.intercept - intercept)), 1e-12);
  check("correctBias(huberPls): (prediction - intercept) / slope", absWorst((await corrected.model.predict(test)).values, Array.from(raw, (v) => (v - intercept) / slope)), 1e-12);
  const fe = await ens.fit(cal);
  const ce = await pw.correctBias(fe, test, { useSlope: false });
  check("correctBias(ensemble, bias only): mean offset", Math.abs(ce.statistics.intercept - ((await fe.predict(test)).values.reduce((t, v) => t + v, 0) / n - my)), 1e-12);
  const codeOf = async (run) => {
    try {
      await run();
      return "no error";
    } catch (error) {
      return error.code;
    }
  };
  const disposedCases = { mean: {}, "fixed weights": { weights: [0.25, 0.75] }, "CV weights": { cvWeighting: true }, median: { method: "median" } };
  for (const [method, options] of Object.entries(disposedCases)) {
    const fm = await pw.predictionEnsemble([pw.pls({ components: 3 }), pw.pipeline(pw.lssvm())], options).fit(cal);
    const cm = await pw.correctBias(fm, test);
    fm.dispose();
    const direct = await codeOf(() => fm.predict(test));
    const viaBias = await codeOf(() => cm.model.predict(test));
    const again = await codeOf(() => pw.correctBias(fm, test));
    typed(`predictionEnsemble(${method}) after dispose: predict and its correctBias model give STALE_HANDLE, a new correctBias BIAS_MODEL`,
      direct === "STALE_HANDLE" && viaBias === "STALE_HANDLE" && again === "BIAS_MODEL" ? 0 : `${direct} / ${viaBias} / ${again}`);
    cm.model.dispose();
  }
  fitted.dispose();
  fe.dispose();
  typed("correctBias of a disposed model: BIAS_MODEL", await (async () => {
    try {
      await pw.correctBias(fitted, test);
      return "no error";
    } catch (error) {
      return error.code === "BIAS_MODEL" ? 0 : `${error.code}: ${error.message}`;
    }
  })());
}

// ------------------------------------------------------------------ with the main line's steps and workflows
console.log("\nWith selectors, orthogonal filters, smoothers and the main line's workflows (merge of w7-regressors)");
{
  const P = (...s) => pw.pipeline(...s);
  const outcome = async (run) => {
    try {
      return { value: await run() };
    } catch (error) {
      return { error };
    }
  };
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
  const external = Array.from({ length: 6 }, (_, i) => Array.from(test.X.subarray(i * test.cols, (i + 1) * test.cols)));
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${i % 8}`) });
  for (const [label, template, data] of [
    ["CARSSelector (grouped), huberPls", P(pw.carsSelector({ numIterations: 10, groupField: "group" }), pw.huberPls({ components: 2 })), grouped],
    ["SPASelector, lssvm", P(pw.spaSelector({ numVariables: 10 }), pw.lssvm()), cal],
    ["OSC, huberPls", P(pw.osc({ numComponents: 1 }), pw.huberPls({ components: 3 })), cal],
    ["EPO, kernelPls", P(pw.epo({ xExternal: external }), pw.kernelPls({ components: 3, kernel: "linear" })), cal],
    ["GLSW (grouped), locallyWeightedPls", P(pw.glsw({ mode: "grouped", alpha: 0.1 }), pw.locallyWeightedPls({ components: 3 })), grouped],
    ["SNIPBaseline, OPLSFilter, sport", P(pw.snipBaseline({ maxHalfWidth: 40 }), pw.oplsFilter(), pw.sport({ views: [[], [pw.snv()]], components: [2, 2] })), cal],
    ["predictionEnsemble of SPA + huberPls, SNV + knnRegression and cls()", pw.predictionEnsemble([P(pw.spaSelector({ numVariables: 10 }), pw.huberPls({ components: 3 })), P(pw.snv(), pw.knnRegression({ neighbors: 3 })), pw.cls()]), cal],
  ]) {
    const cv = await outcome(() => pw.crossValidate(template, data, { method: "venetian", folds: 5 }));
    const by = cv.value ? await byFold(template, data) : null;
    truth(`${label}: crossValidate = fit per fold + predict`, !!by && absWorst(Array.from(cv.value.predictions.values), Array.from(by)) <= 1e-10, cv.error?.message ?? "differs");
  }
  const tpl = P(pw.carsSelector({ numIterations: 10 }), pw.huberPls({ components: 2 }));
  const viaTemplate = await pw.crossValidate(tpl, cal, { folds: 5 });
  const fitted = await tpl.fit(cal);
  const viaFitted = await pw.crossValidate(fitted, cal, { folds: 5 });
  const viaSteps = await pw.crossValidate({ steps: tpl.steps }, cal, { folds: 5 });
  truth("crossValidate of a fitted huberPls pipeline and of { steps } = of the template", absWorst(viaFitted.predictions.values, viaTemplate.predictions.values) === 0 && absWorst(viaSteps.predictions.values, viaTemplate.predictions.values) === 0);
  const ens = pw.predictionEnsemble([pw.pls({ components: 3 }), pw.huberPls({ components: 3 })]);
  const fe = await ens.fit(cal);
  truth("crossValidate of a fitted predictionEnsemble = of its template", absWorst((await pw.crossValidate(fe, cal, { folds: 5 })).predictions.values, (await pw.crossValidate(ens, cal, { folds: 5 })).predictions.values) === 0);
  const grid = await pw.gridSearch((s) => (s.m === "huber" ? P(pw.osc({ numComponents: 1 }), pw.huberPls({ components: 3 })) : P(pw.carsSelector({ numIterations: 10 }), pw.pls({ components: 2 }))), { m: ["huber", "cars"] }, cal, { folds: 5 });
  const huberCv = await pw.crossValidate(P(pw.osc({ numComponents: 1 }), pw.huberPls({ components: 3 })), cal, { folds: 5 });
  truth("gridSearch: OSC + huberPls (refitted per fold) beside a CARS pipeline (chain route); the score is crossValidate's RMSECV", Math.abs(Math.abs(grid.results[0].score) - huberCv.rmse) < 1e-10 && Number.isFinite(grid.results[1].score), JSON.stringify(grid.results.map((r) => [r.score, r.error?.message])));
  const conformal = await outcome(async () => (await pw.splitConformal(P(pw.snv(), pw.kernelPls({ components: 3 }))).fit(cal)).predict(test));
  truth("splitConformal of a kernelPls pipeline fits and predicts", !!conformal.value, conformal.error?.message);
  const supporting = await P(pw.pls({ components: 2 })).fit(cal);
  for (const [what, run, id] of [
    ["a SPORT view with a selector that learns classes", async () => pw.sport({ views: [[pw.foldPLSSelector({ supportModel: pw.plsda({ components: 2 }) })]] }), null],
    ["a SPORT view with VIPSelector, which holds a fitted model", async () => pw.sport({ views: [[pw.vipSelector(supporting)]] }), "patworks:regression:SpectralView"],
    ["a SPORT view with a model", async () => pw.sport({ views: [[pw.pls({ components: 2 })]] }), "patworks:regression:SpectralView"],
    ["a SPORT view with SavGol along the samples", async () => pw.sport({ views: [[], [pw.snv(), pw.savgol({ window: 5, polyOrder: 2, dimension: 1 })]] }), "patworks:regression:SpectralView"],
    ["a SPORT view with SavGol along the samples, as a recipe spells it", async () => pw.sport({ views: [[{ op: "SG", Window: 5, PolyOrder: 2, Dimension: 1 }]] }), "patworks:regression:SpectralView"],
    ...Object.entries({
      "SavGol along the samples": pw.savgol({ window: 5, polyOrder: 2, dimension: 1 }),
      "ModifiedSincFilter along the samples": pw.modifiedSincFilter({ window: 11, dimension: 1 }),
      VIPSelector: pw.vipSelector(supporting),
      SRSelector: pw.srSelector(supporting),
    }).flatMap(([what, step]) => [
      [`domainInvariantPls with ${what}`, async () => pw.domainInvariantPls({ preprocessing: [pw.snv(), step] }), "patworks:regression:SpectralView"],
      [`domainInvariantPls with ${what} in a branch`, async () => pw.domainInvariantPls({ preprocessing: [pw.featureUnion([["a", pw.snv()], ["b", step]])] }), "patworks:regression:SpectralView"],
    ]),
    ["huberPls before cls()", async () => P(pw.huberPls(), pw.cls()), null],
    ["knnRegression() before huberPls", async () => P(pw.knnRegression(), pw.huberPls()), null],
    ["bootstrapPLS of a fitted huberPls pipeline", async () => pw.bootstrapPLS(fitted, cal, { numBootstraps: 50 }), "patworks:modelSelection:FittedTemplate"],
    ["limitOfDetection of a fitted huberPls pipeline", async () => pw.limitOfDetection(fitted, cal), "patworks:metrics:LODModel"],
    ["recipe() of a predictionEnsemble", async () => pw.recipe({ study: beer, window: [1100, 2250], template: ens }), null],
  ]) {
    const r = await outcome(run);
    truth(`${what}: refused with a typed error`, r.error instanceof pw.PatworksError && (!id || r.error.details?.id === id), r.error ? `${r.error.code} ${r.error.details?.id}: ${r.error.message}` : "no error");
  }
  fitted.dispose();
  fe.dispose();
}

// ------------------------------------------------------------------ independent NumPy reference on beer
console.log("\nIndependent NumPy/SciPy reference on beer (40 calibration, 20 test rows, 926 variables)");
const timed = async (label, run) => {
  const t = performance.now();
  const out = await run();
  return { out, ms: performance.now() - t, label };
};
{
  const h = reference.huber;
  const yh = new pw.Dataset({ ...cal, y: Float64Array.from(h.y) });
  const { out: f, ms } = await timed("huber", () => pw.pipeline(pw.huberPls(h.options)).fit(yh));
  truth(`HuberPLS(4): ${f.details.numIterations} passes as NumPy (${h.iterations}); fit ${ms.toFixed(0)} ms`, f.details.numIterations === h.iterations && f.details.converged);
  check("HuberPLS(4): weights", relWorst(f.details.trainingWeights, h.weights), 1e-8);
  check("HuberPLS(4): test predictions", relWorst((await f.predict(test)).values, h.predictions), 1e-8);
}
for (const k of reference.kernelPls) {
  const { out: f, ms } = await timed("kpls", () => pw.pipeline(pw.kernelPls(k.options)).fit(cal));
  const label = `KernelPLS(${k.options.components}, ${k.options.kernel})`;
  check(`${label}: width`, Math.abs(f.details.fittedKernelScale - k.kernelScale) / k.kernelScale, 1e-12);
  check(`${label}: test predictions (fit ${ms.toFixed(0)} ms)`, relWorst((await f.predict(test)).values, k.predictions), 1e-9);
  check(`${label}: calibration predictions`, relWorst((await f.predict(cal)).values, k.fitted), 1e-9);
}
for (const k of reference.lssvm) {
  const { out: f, ms } = await timed("lssvm", () => pw.pipeline(pw.lssvm(k.options)).fit(cal));
  const label = `LSSVM(${k.options.kernel}, gamma ${k.options.gamma})`;
  check(`${label}: test predictions (fit ${ms.toFixed(0)} ms)`, relWorst((await f.predict(test)).values, k.predictions), 1e-9);
  check(`${label}: closed-form LOO vs 40 refits`, relWorst(f.details.looResiduals, k.looResiduals), 1e-9);
}
{
  const r = reference.lwPls;
  const f = await pw.pipeline(pw.locallyWeightedPls(r.options)).fit(cal);
  const { out: local, ms } = await timed("lw", () => f.localDetails(test));
  check(`LW-PLS(3, 20 neighbours, phi 0.5): test predictions (${ms.toFixed(0)} ms)`, relWorst(local.predictions, r.predictions), 1e-9);
  truth("LW-PLS: neighbour sets identical", JSON.stringify(local.neighbors) === JSON.stringify(r.neighbors.map((row) => row.map((i) => cal.ids[i]))));
}
for (const s of reference.sbc) {
  const f = await pw.sbc(s.options).fit(cal);
  const top = Math.max(...s.coef.map(Math.abs));
  const label = `SBC(${JSON.stringify({ ...s.options, analyteSpectrum: undefined })})`;
  check(`${label}: coefficients / max|b|`, absWorst(f.details.coef, s.coef) / top, 1e-8);
  check(`${label}: test predictions`, relWorst((await f.predict(test)).values, s.predictions), 1e-8);
  // NoiseLoadings: unit directions at right angles that the covariance of the (scaled) noise only stretches, by the eigenvalues; and the coefficients are made of them.
  const V = f.noiseLoadings;
  const { noiseEigenvalues, noiseMean, numNoiseComponentsFitted: k } = f.details;
  const [n, p] = [cal.rows, cal.cols];
  const direction = (a) => Float64Array.from({ length: p }, (_, j) => V[j * k + a]);
  const dot = (a, b) => a.reduce((sum, v, j) => sum + v * b[j], 0);
  const spread = Float64Array.from({ length: p }, (_, j) => (s.options.scale ? Math.sqrt(cal.ids.reduce((sum, _, i) => sum + (cal.X[i * p + j] - noiseMean[j]) ** 2, 0) / (n - 1)) : 1));
  const centred = cal.ids.map((_, i) => Float64Array.from({ length: p }, (_, j) => (cal.X[i * p + j] - noiseMean[j]) / spread[j]));
  const all = Array.from({ length: k }, (_, a) => direction(a));
  let [orthogonal, stretched] = [0, 0];
  all.forEach((v, a) => {
    for (let b = 0; b <= a; b++) orthogonal = Math.max(orthogonal, Math.abs(dot(v, all[b]) - Number(a === b)));
    const t = centred.map((row) => dot(row, v));
    const image = Float64Array.from({ length: p }, (_, j) => centred.reduce((sum, row, i) => sum + (row[j] * t[i]) / (n - 1), 0));
    stretched = Math.max(stretched, absWorst(image, v.map((x) => x * noiseEigenvalues[a])) / noiseEigenvalues[0]);
  });
  check(`${label}: ${k} noise loadings of length 1 at right angles`, V.length === p * k ? orthogonal : Infinity, 1e-12);
  check(`${label}: the covariance of the noise stretches each by its eigenvalue`, stretched, 1e-12);
  if (s.options.numNoiseComponents) {
    const g = Float64Array.from(s.options.analyteSpectrum, (v, j) => v / spread[j]);
    const raw = Float64Array.from({ length: p }, (_, j) => all.reduce((sum, v, a) => sum + (v[j] * dot(v, g)) / noiseEigenvalues[a], 0));
    check(`${label}: the coefficients from the loadings (Marbach 2005)`, relWorst(raw.map((v, j) => v / dot(g, raw) / spread[j]), f.details.coef), 1e-9);
  }
  f.dispose();
  truth(`${label}: the loadings go with dispose()`, (() => { try { return Boolean(f.noiseLoadings) && false; } catch (error) { return error.code === "STALE_HANDLE"; } })());
}
{
  const target = new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v) => v * 1.03 + 0.02) });
  for (const r of reference.diPls) {
    const { out: f, ms } = await timed("di", () => pw.domainInvariantPls(r.options).fit(cal, target));
    const label = `di-PLS(3, gamma ${r.options.regularization})`;
    check(`${label}: target predictions (fit ${ms.toFixed(0)} ms)`, relWorst((await f.predict(target)).values, r.predictionsTarget), 1e-7);
    check(`${label}: source-centred predictions`, relWorst((await f.predict(test, { domain: "source" })).values, r.predictionsSource), 1e-7);
    check(`${label}: score variances`, relWorst([...f.details.sourceScoreVariance, ...f.details.targetScoreVariance], [...r.sourceScoreVariance, ...r.targetScoreVariance]), 1e-7);
  }
}
{
  const r = reference.sport;
  const f = await pw.pipeline(pw.sport({ views: [[], [pw.snv()]], components: [2, 2] })).fit(cal);
  check("SPORT(raw 2, SNV 2): test predictions", relWorst((await f.predict(test)).values, r.predictions), 1e-9);
  check("SPORT: contributions", relWorst((await f.contributions(test)).values, r.contributions.flat()), 1e-9);
}
{
  const r = reference.multiBlock;
  const block = (d, [a, z]) => ({ X: Array.from({ length: d.rows }, (_, i) => Array.from(d.X.subarray(i * d.cols + a, i * d.cols + z))), ids: d.ids });
  const f = await pw.multiBlockRegressor({ estimator: pw.pls({ components: 4 }), blockScaling: "unit-variance" }).fit(
    { a: block(cal, r.blocks[0]), b: block(cal, r.blocks[1]) }, { y: cal.y });
  check("MultiBlock(2 blocks, unit variance, PLS 4): test predictions", relWorst((await f.predict({ a: block(test, r.blocks[0]), b: block(test, r.blocks[1]) })).values, r.predictions), 1e-9);
}
{
  // Blocks that are datasets: the steps of each read its own groups, matched by sample id.
  const r = reference.multiBlockGroups;
  const part = (d, [a, z], groups) => new pw.Dataset({ ...d, axis: d.axis.slice(a, z), X: d.X.filter((_, k) => k % d.cols >= a && k % d.cols < z), groups });
  const backwards = (d) => d.take([...Array(d.rows).keys()].reverse());
  const [a, b] = [part(cal, r.blocks[0], r.groups), backwards(part(cal, r.blocks[1], null))];
  const [ta, tb] = [part(test, r.blocks[0], r.testGroups), backwards(part(test, r.blocks[1], null))];
  const model = (step, more = {}) => pw.multiBlockRegressor({ estimator: pw.pls({ components: 3 }), blockScaling: "unit-variance", preprocessing: { a: [step] }, ...more });
  const f = await model(pw.groupCenterStep()).fit({ a, b });
  const p = await f.predict({ a: ta, b: tb });
  check("MultiBlock, the first block centred within batches: test predictions", relWorst(p.values, r.predictions), 1e-9);
  const turned = await f.predict({ b: tb, a: ta });
  truth("... the blocks in another order: the same rows, in the order of the block given first", turned.ids.join() === tb.ids.join() && turned.values.every((v, i) => v === p.values[p.ids.indexOf(turned.ids[i])]));

  // What it is judged by: the references of the first block, unless others are given.
  const d = await f.diagnostics({ a: ta, b: tb });
  const by = await pw.evaluate(test, p);
  truth("diagnostics() takes the references of the first block: residuals and metrics as evaluate()", d.ids.join() === test.ids.join() && d.residuals.every((v, i) => v === test.y[i] - p.values[i]) && ["rmse", "mae", "bias", "sep", "syx", "slope", "r2", "rpd"].every((k) => d.metrics[k] === by[k]) && (await f.score({ a: ta, b: tb })) === by.r2);
  const asked = async (run) => {
    try {
      return { value: await run() };
    } catch (error) {
      return { error };
    }
  };
  const bare = (x) => new pw.Dataset({ ...x, y: new Float64Array(x.rows).fill(NaN) });
  const none = await f.diagnostics({ a: bare(ta), b: tb });
  truth("... without references: the predictions, residuals and metrics null", none.residuals === null && none.metrics === null && none.values.every((v, i) => v === p.values[i]));
  const gap = new pw.Dataset({ ...ta, y: ta.y.map((v, i) => (i === 4 ? NaN : v)) });
  const three = new pw.Dataset({ ...pw.datasets.withClasses(ta, ta.ids), groups: null });
  const strange = { y: [...test.y], sampleIds: test.ids.map((id, i) => (i === 7 ? "someone" : id)) };
  for (const [what, run, code, word, id] of [
    ["score() without references", () => f.score({ a: bare(ta), b: tb }), "MISSING_RESPONSES", "needs the responses y", "patworks:estimator:MissingResponses"],
    ["diagnostics(): one reference is missing", () => f.diagnostics({ a: gap, b: tb }), "NON_FINITE", ta.ids[4], "MATLAB:validators:mustBeFinite"],
    ["diagnostics(): a sample is not among the ids of y", () => f.diagnostics({ a: ta, b: tb }, strange), null, test.ids[7], "patworks:regression:SampleIDsMismatch"],
    ["score(): the same", () => f.score({ a: ta, b: tb }, strange), null, test.ids[7], "patworks:regression:SampleIDsMismatch"],
    ["diagnostics(): y of another length", () => f.diagnostics({ a: ta, b: tb }, { y: [1, 2] }), null, "one row per", "patworks:regression:ResponseSize"],
    ["diagnostics(): sampleIds without y", () => f.diagnostics({ a: ta, b: tb }, { sampleIds: test.ids }), "INVALID_OPTION", "give y too"],
    ["predict() of a block without its batches", () => f.predict({ a: three, b: tb }), "INVALID_STEP", 'Block "a": Provide one known group ID per row'],
    ["fit() of a block without its batches", () => model(pw.groupCenterStep()).fit({ a: part(cal, r.blocks[0], null), b }), null, 'Block "a"'],
    ["predict() of a batch that the calibration does not have", () => f.predict({ a: part(test, r.blocks[0], r.testGroups.map((g, i) => (i === 3 ? "new" : g))), b: tb }), "INVALID_STEP", test.ids[3], "patworks:preprocessing:UnseenGroup"],
    ["a step before the estimator that reads groups: the joined blocks have none", () => pw.multiBlockRegressor({ estimator: pw.pipeline(pw.groupCenterStep(), pw.pls({ components: 2 })) }).fit({ a, b }), null, "group"],
  ]) {
    const { error } = await asked(run);
    truth(`${what}: refused`, error instanceof pw.PatworksError && (!code || error.code === code) && error.message.includes(word) && (!id || error.details?.id === id), error ? `${error.code} ${error.details?.id}: ${error.message}` : "no error");
  }
  // Blocks that are no datasets hold no references: said, or null.
  const plain = ({ X, rows, cols, ids }) => ({ X, rows, cols, ids });
  const [pa, pb] = [plain(a), plain(b)];
  const raw = await pw.multiBlockRegressor({ estimator: pw.pls({ components: 3 }) }).fit({ a: pa, b: pb }, { y: a.y });
  const silent = await asked(() => raw.diagnostics({ a: pa, b: pb }));
  truth("blocks { X, ids } without y: diagnostics() with residuals and metrics null", silent.value?.residuals === null && silent.value.metrics === null && silent.value.values.length === a.rows, String(silent.error));
  for (const [what, run, code] of [["fit()", () => pw.multiBlockRegressor().fit({ a: pa, b: pb }), "INVALID_OPTION"], ["score()", () => raw.score({ a: pa, b: pb }), "MISSING_RESPONSES"]]) {
    const { error } = await asked(run);
    truth(`... ${what}: refused, and says that y is needed`, error?.code === code && error.message.includes("needs the responses y"), String(error));
  }
  raw.dispose();
  f.dispose();
  f.dispose();
  truth("after dispose(): STALE_HANDLE, and a second dispose() does nothing", (await asked(() => f.diagnostics({ a: ta, b: tb }))).error?.code === "STALE_HANDLE");

  // MultiBlockExpansionTest, rowMetadataFollowsEachBlocksReordering: a column of the second block, which stands in another order.
  const c = upstream.multiBlock.find((one) => one.kind === "predict" && !one.options);
  const offsets = { fit: c.blocks.raman.ids.map((_, i) => i + 1), test: [4, 7, 2, 11] };
  const shifted = ({ nir, raman }, by) => ({
    nir,
    raman: new pw.Dataset({ ...datasetOf(raman.X.map((row, i) => row.map((v) => v + by[i]))), ids: raman.ids }).withSamples([{ name: "offset", values: by }]),
  });
  const less = pw.metadataFunctionStep({ func: (spectra, { offset }) => ({ X: spectra.X.map((v, k) => v - offset[Math.floor(k / spectra.cols)]), rows: spectra.rows, cols: spectra.cols }), metadataFields: "offset" });
  const g = await pw.multiBlockRegressor({ estimator: pw.pls(c.estimator), preprocessing: { raman: [less] } }).fit(shifted(c.blocks, offsets.fit), { y: c.y, sampleIds: c.sampleIds });
  check("a column about the samples follows the rows of its block (a step of a later family)", absWorst((await g.predict(shifted(c.testBlocks, offsets.test))).values, c.expect.predictions), c.expect.absTol);
  g.dispose();

  // What the model and the steps inside have to say, the model outside says too.
  const doubtful = await pw.multiBlockRegressor({ estimator: pw.svr({ maxIterations: 2 }) }).fit({ a, b });
  const alone = await pw.pipeline(pw.svr({ maxIterations: 2 })).fit(a);
  truth("the doubts and warnings of an svr() inside that stopped too early are those of the model", doubtful.doubts.length === 1 && doubtful.doubts[0] === alone.doubts[0] && doubtful.warnings.length === 1 && /stopped/.test(doubtful.warnings[0]), JSON.stringify([doubtful.doubts, doubtful.warnings]));
  const few = await model(pw.pcaImputerStep({ numComponents: 2, maxIterations: 1 }), { blockScaling: "none" }).fit({ a: new pw.Dataset({ ...a, X: a.X.map((v, k) => (k % 997 === 5 ? NaN : v)) }), b });
  truth("a step of a block that did not settle is named with its block", few.warnings.some((text) => text.startsWith('Block "a": ')), JSON.stringify(few.warnings));
  for (const one of [doubtful, alone, few]) one.dispose();
}
{
  const r = reference.ensemble;
  const m = (k) => pw.pls({ components: k });
  const run = async (members, options) => (await (await pw.predictionEnsemble(members, options).fit(cal)).predict(test)).values;
  check("ensemble mean of PLS 3 and 5", relWorst(await run([m(3), m(5)], {}), r.mean), 1e-9);
  check("ensemble weights 3:1", relWorst(await run([m(3), m(5)], { weights: [3, 1] }), r.weighted), 1e-9);
  check("ensemble median of PLS 2, 3, 5", relWorst(await run([m(2), m(3), m(5)], { method: "median" }), r.median), 1e-9);
}

{
  // Options the cases above leave at their defaults (same limits as their models).
  const br = reference.branches;
  const h = br.huberScale;
  const fh = await pw.pipeline(pw.huberPls(h.options)).fit(new pw.Dataset({ ...cal, y: Float64Array.from(h.y) }));
  truth(`HuberPLS(4, scale, two moved references): ${fh.details.numIterations} passes as NumPy (${h.iterations})`, fh.details.numIterations === h.iterations && fh.details.converged);
  check("HuberPLS(4, scale): weights", relWorst(fh.details.trainingWeights, h.weights), 1e-8);
  check("HuberPLS(4, scale): test predictions", relWorst((await fh.predict(test)).values, h.predictions), 1e-8);
  fh.dispose();
  const k = br.kernelPlsScale;
  const fk = await pw.pipeline(pw.kernelPls(k.options)).fit(cal);
  check("KernelPLS(5, rbf, scale): width", Math.abs(fk.details.fittedKernelScale - k.kernelScale) / k.kernelScale, 1e-12);
  check("KernelPLS(5, rbf, scale): test predictions", relWorst((await fk.predict(test)).values, k.predictions), 1e-9);
  check("KernelPLS(5, rbf, scale): calibration predictions", relWorst((await fk.predict(cal)).values, k.fitted), 1e-9);
  fk.dispose();
  const l = br.lssvmNoScale;
  const fl = await pw.pipeline(pw.lssvm(l.options)).fit(cal);
  check("LSSVM(rbf, gamma 20, no scaling): test predictions", relWorst((await fl.predict(test)).values, l.predictions), 1e-9);
  check("LSSVM(rbf, gamma 20, no scaling): closed-form LOO vs 40 refits", relWorst(fl.details.looResiduals, l.looResiduals), 1e-9);
  fl.dispose();
  for (const r of br.lwPls) {
    const f = await pw.pipeline(pw.locallyWeightedPls(r.options)).fit(cal);
    const local = await f.localDetails(test);
    const label = `LW-PLS(${r.options.distanceSpace === "x" ? "X space, scale" : "Mahalanobis in score space"})`;
    check(`${label}: test predictions`, relWorst(local.predictions, r.predictions), 1e-9);
    truth(`${label}: neighbour sets identical`, JSON.stringify(local.neighbors) === JSON.stringify(r.neighbors.map((row) => row.map((i) => cal.ids[i]))));
    f.dispose();
  }
  const s = br.sbcScale;
  const fs = await pw.sbc(s.options).fit(cal);
  const top = Math.max(...s.coef.map(Math.abs));
  check("SBC(scale, ridge 0.1): coefficients / max|b|", absWorst(fs.details.coef, s.coef) / top, 1e-8);
  check("SBC(scale, ridge 0.1): test predictions", relWorst((await fs.predict(test)).values, s.predictions), 1e-8);
  fs.dispose();
}

// ------------------------------------------------------------------ pipeline refusals and fitted properties
console.log("\nPipelines: the model list, objects that are not steps, selectors and filters of every fitted kind");
{
  const refusal = (run) => {
    try {
      run();
      return null;
    } catch (error) {
      return error;
    }
  };
  // The model list names the wave-7 regressors, whatever the pipeline ends with.
  const ensemble = pw.predictionEnsemble([pw.pipeline(pw.snv(), pw.pls({ components: 3 })), pw.pipeline(pw.msc(), pw.pls({ components: 3 }))]);
  for (const [what, run, named] of [
    ["pw.pipeline(pw.snv())", () => pw.pipeline(pw.snv()), "Its last step is snv."],
    ["pw.pipeline(pw.snv(), predictionEnsemble)", () => pw.pipeline(pw.snv(), ensemble), "Its last step, PredictionEnsemble (EnsembleTemplate), is not a model a pipeline can end with: it is a model of its own"],
  ]) {
    const e = refusal(run);
    truth(
      `${what}: UNSUPPORTED_PIPELINE listing every model, the wave-7 regressors too, and naming the last step`,
      e?.code === "UNSUPPORTED_PIPELINE" && e.message.startsWith("A pipeline must end with a model: pls(), pcr(), mlr(), knnRegression(), huberPls(), kernelPls(), locallyWeightedPls(), lssvm(), sport(), plsda(),") && e.message.includes(named),
      e ? `${e.code}: ${e.message}` : "built",
    );
  }
  // What is not a preprocessing step is named when it comes before the model, whatever the model.
  const transfer = pw.directStandardization();
  for (const [name, make, pattern] of [
    ["groupCenter()", () => pw.groupCenter(), /^Step 0 of the pipeline, GroupCenter \(GroupCenterTemplate\), is not a preprocessing step, so it cannot come before the model: it is fitted and applied on its own/],
    ["fittedImputer()", () => pw.fittedImputer(), /^Step 0 of the pipeline, FittedImputer \(ImputerTemplate\), is not a preprocessing step/],
    ["featureSchema()", () => pw.featureSchema(), /^Step 0 of the pipeline, FeatureSchema \(FeatureSchemaTemplate\), is not a preprocessing step/],
    ["directStandardization()", () => transfer, /^Step 0 of the pipeline, DirectStandardization \(TransferTemplate\), is not a preprocessing step, so it cannot come before the model: a transfer is fitted on its own/],
    ["predictionEnsemble()", () => ensemble, /^Step 0 of the pipeline, PredictionEnsemble \(EnsembleTemplate\), is not a preprocessing step, so it cannot come before the model: it is a model of its own/],
  ]) {
    for (const model of [() => pw.pls({ components: 3 }), () => pw.huberPls({ components: 3 }), () => pw.knnRegression({ neighbors: 3 }), () => pw.cls(), () => pw.simca({ components: 2 }), () => pw.plsda({ components: 2 })]) {
      const e = refusal(() => pw.pipeline(make(), model()));
      truth(`${name} before ${model().op}(): UNSUPPORTED_PIPELINE naming it`, e?.code === "UNSUPPORTED_PIPELINE" && pattern.test(e.message), e ? `${e.code}: ${e.message}` : "built");
    }
  }
  const twoModels = refusal(() => pw.pipeline(pw.snv(), pw.huberPls({ components: 2 }), pw.pls({ components: 2 })));
  truth("a model before the last step: UNSUPPORTED_PIPELINE naming it and its position", twoModels?.code === "UNSUPPORTED_PIPELINE" && /; step 1 is a model \(HuberPLS\)\.$/.test(twoModels.message), twoModels?.message);
  // Every fitted kind lists its selectors and orthogonal filters as a fitted pls() pipeline does.
  const classed = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => (cal.y[i] > 12 ? "hi" : "lo")) });
  const reference = await pw.pipeline(pw.snv(), pw.carsSelector({ stopIteration: 15 }), pw.osc({ numComponents: 1 }), pw.pls({ components: 3 })).fit(cal);
  for (const [name, make, hasFilter] of [
    ["huberPls()", () => pw.pipeline(pw.snv(), pw.carsSelector({ stopIteration: 15 }), pw.osc({ numComponents: 1 }), pw.huberPls({ components: 3 })).fit(cal), true],
    ["kernelPls()", () => pw.pipeline(pw.snv(), pw.carsSelector({ stopIteration: 15 }), pw.osc({ numComponents: 1 }), pw.kernelPls({ components: 3 })).fit(cal), true],
    ["knnRegression()", () => pw.pipeline(pw.snv(), pw.carsSelector({ stopIteration: 15 }), pw.knnRegression({ neighbors: 3 })).fit(cal), false],
    ["cls()", () => pw.pipeline(pw.snv(), pw.carsSelector({ stopIteration: 15 }), pw.cls()).fit(cal), false],
    ["simca() (spaSelector)", () => pw.pipeline(pw.snv(), pw.spaSelector({ numVariables: 6 }), pw.simca({ components: 2 })).fit(classed), false],
  ]) {
    const fitted = await make();
    const sel = fitted.selectors;
    const filters = fitted.filters;
    const expected = name.startsWith("simca") ? null : reference.selectors[0].columns;
    truth(
      `a fitted ${name} pipeline: .selectors and .filters as a fitted pls() pipeline's`,
      Array.isArray(sel) && sel.length === 1 && (expected ? JSON.stringify(sel[0].columns) === JSON.stringify(expected) : sel[0].kind === "SPASelector" && sel[0].columns.length === 6) &&
        Array.isArray(filters) && filters.length === (hasFilter ? 1 : 0) && (!hasFilter || (filters[0].kind === "OSC" && filters[0].numRemoved === reference.filters[0].numRemoved)),
      JSON.stringify([sel?.map((s) => [s.kind, s.columns.length]), filters?.map((f) => f.kind)]),
    );
    fitted.dispose();
    let stale = null;
    try {
      void fitted.selectors;
    } catch (error) {
      stale = error;
    }
    truth(`… disposed: STALE_HANDLE`, stale?.code === "STALE_HANDLE", stale?.message);
  }
  reference.dispose();

  // The rows a model learnt from, which a report asks for, are kept beside it until dispose().
  const holds = (map, key) => Array.isArray(map.get(key)) && map.get(key).every((data) => data instanceof pw.Dataset);
  const maps = new Set();
  const { set } = WeakMap.prototype;
  WeakMap.prototype.set = function (key, value) {
    maps.add(this);
    return set.call(this, key, value);
  };
  const P = (...steps) => pw.pipeline(...steps).fit(classed);
  const two = new pw.Dataset({ ...Object.fromEntries(Object.entries(cal).filter(([key]) => !["y", "responseName", "responseUnit"].includes(key))), Y: Float64Array.from({ length: 2 * cal.rows }, (_, k) => cal.y[k >> 1] + Math.sin(k)), responseNames: ["a", "b"] });
  const inner = await P(pw.pls({ components: 2 }));
  const kept = [];
  for (const [name, fit] of Object.entries({
    "pls()": () => P(pw.pls({ components: 2 })), "pls() of two responses": () => pw.pipeline(pw.pls({ components: 2 })).fit(two), "huberPls()": () => P(pw.huberPls({ components: 2 })), "svr()": () => P(pw.svr()),
    "knnRegression()": () => P(pw.knnRegression({ neighbors: 3 })), "cls()": () => P(pw.cls()), "plsda()": () => P(pw.plsda({ components: 2 })), "simca()": () => P(pw.simca({ components: 2 })), "svmda()": () => P(pw.svmda()),
    "fitSteps()": () => pw.fitSteps([pw.snv()], cal), "correctBias()": async () => (await pw.correctBias(inner, test)).model, "splitConformal()": () => pw.splitConformal(pw.pipeline(pw.pls({ components: 2 }))).fit(cal),
  })) {
    const fitted = await fit();
    const before = [...maps].some((map) => holds(map, fitted));
    fitted.dispose();
    if (!before || [...maps].some((map) => holds(map, fitted))) kept.push(`${name}: ${before ? "still after dispose()" : "never"}`);
  }
  WeakMap.prototype.set = set;
  truth("dispose() of every kind of fitted model lets go of the rows it learnt from", !kept.length, kept.join("; "));
  inner.dispose();
}

// ------------------------------------------------------------------ a method that takes rows, without rows
{
  const near = cal.window(1100, 1200);
  const classes = pw.datasets.withClasses(near, near.ids.map((_, i) => (i % 2 ? "a" : "b")));
  const { y, responseName: _, responseUnit: __, ...rest } = near;
  const two = new pw.Dataset({ ...rest, Y: Float64Array.from({ length: 2 * y.length }, (_, k) => (1 + (k % 2)) * y[k >> 1]), responseNames: ["first", "second"] });
  const { pls, pcr, mlr, knnRegression, huberPls, kernelPls, locallyWeightedPls, lssvm, sport, cls, plsda, simca } = pw;
  const raw = [];
  let calls = 0;
  for (const [model, data] of [
    ...[pls({ components: 2 }), pcr({ components: 2 }), mlr(), knnRegression({ neighbors: 3 }), huberPls({ components: 2 }), kernelPls({ components: 2 }), locallyWeightedPls({ components: 2 }), lssvm(), sport({ views: [[], [pw.snv()]] }), cls()].map((m) => [m, near]),
    ...[plsda({ components: 2 }), simca({ components: 1 })].map((m) => [m, classes]),
    [pls({ components: 2 }), two],
  ]) {
    const fitted = await pw.pipeline(model).fit(data);
    const methods = ["predict", "predictPath", "transform", "concentrations", "localDetails", "contributions", "neighbors", "sampleDiagnostics"].filter((name) => typeof fitted[name] === "function");
    for (const run of [...methods.map((name) => () => fitted[name]()), ...[null, {}, [[1, 2, 3]]].map((given) => () => fitted.predict(given)), () => fitted.predict(undefined, { onError: "row" })]) {
      calls++;
      const error = await run().then(() => null, (e) => e);
      if (!(error instanceof pw.PatworksError)) raw.push(`${model.op} ${run}: ${error?.name} ${error?.message}`);
    }
    fitted.dispose();
  }
  const fitted = await pw.pipeline(pls({ components: 2 })).fit(near);
  const message = await fitted.predict().catch((e) => e.message);
  truth(`${calls} calls of fitted models without a dataset are refused by name`, !raw.length, raw.slice(0, 4).join("; "));
  truth("... with what was given", message.endsWith("; got nothing.") && (await fitted.diagnostics([1]).catch((e) => e.message)).endsWith("; got Array."), message);
  fitted.dispose();
}

// ------------------------------------------------------------------ glucose cost
if (existsSync(root + "local-data/glucose.json")) {
  const meta = JSON.parse(readFileSync(root + "local-data/glucose.json", "utf8"));
  const raw = readFileSync(root + "local-data/glucose.X.f64");
  const X = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8).slice();
  const { rows: n, cols: p } = meta;
  const glucose = new pw.Dataset({
    name: "glucose", axis: Float64Array.from({ length: p }, (_, j) => j), axisName: "variable", axisUnit: "index", responseName: "glucose", responseUnit: "g/L",
    X, y: Float64Array.from(meta.y), ids: Array.from({ length: n }, (_, i) => `G${i + 1}`), roles: Array(n).fill("calibration"),
    sourceRows: Array.from({ length: n }, (_, i) => i), source: {},
  });
  const train = glucose.take([...Array(n).keys()].filter((i) => i % 5));
  const held = glucose.take([...Array(n).keys()].filter((i) => i % 5 === 0));
  console.log(`\nglucose study shape (${n} x ${p}): fit on ${train.rows} rows, predict ${held.rows} (wall times on a shared VM)`);
  for (const [label, template] of [
    ["huberPls(10)", pw.pipeline(pw.snv(), pw.huberPls({ components: 10 }))],
    ["kernelPls(10, rbf)", pw.pipeline(pw.snv(), pw.kernelPls({ components: 10 }))],
    ["lssvm(rbf, gamma 100)", pw.pipeline(pw.snv(), pw.lssvm({ gamma: 100 }))],
    ["locallyWeightedPls(5, 100 neighbours)", pw.pipeline(pw.snv(), pw.locallyWeightedPls({ components: 5, numNeighbors: 100 }))],
    ["sport(raw 5, SNV 5)", pw.pipeline(pw.sport({ views: [[], [pw.snv()]], components: [5, 5] }))],
  ]) {
    const t0 = performance.now();
    const f = await template.fit(train);
    const t1 = performance.now();
    const pr = await f.predict(held);
    const t2 = performance.now();
    const rmse = Math.sqrt(pr.values.reduce((t, v, i) => t + (v - held.y[i]) ** 2, 0) / held.rows);
    console.log(`    ${label.padEnd(40)} fit ${((t1 - t0) / 1000).toFixed(2)} s, predict ${((t2 - t1) / 1000).toFixed(2)} s, RMSEP ${rmse.toFixed(3)} g/L`);
    f.dispose();
  }
  const t0 = performance.now();
  const dp = await pw.domainInvariantPls({ components: 10 }).fit(train, held);
  console.log(`    ${"domainInvariantPls(10) (target: held rows)".padEnd(40)} fit ${((performance.now() - t0) / 1000).toFixed(2)} s`);
  dp.dispose();
  console.log("");
} else {
  console.log("\nglucose: local-data/ not found (python3 tools/convert_glucose.py /path/to/patworks), timing skipped\n");
}

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("The wave-7 regressors agree with PATworks' test cases and the NumPy reference on every check.");
