#!/usr/bin/env node
// Missing values (NaN) in the spectra of pls() and plsda() through the public
// API (web/patworks.js) on the built WebAssembly modules: missingX: "em" in
// fits, TSR and PMP for new rows, and gaps on every route that refits.
//
// 1. The independent NumPy reference (missing_reference.json, from
//    tools/make_missing_reference.py: NIPALS with deflation and the normal
//    equations of TSR, no route shared with the engine): iterations, imputed
//    values, coefficients, predictions and scores, to the tolerance it records.
// 2. PATworks 004e1f4 (missing_patworks.json, tools/extract_missing_fixtures.py):
//    the printed results of the two missing-data lessons and the assertions of
//    MissingDataTest, MissingDataFitTest and MissingDataExpansionTest that need
//    no random numbers of MATLAB.
// 3. No leak. A gap added to a held-out row, in variables that have gaps in
//    training rows too, changes that row's prediction and not one bit of the
//    others or of the fold's coefficients. The same for a held-out spectrum
//    before groupCenterStep(). crossValidate, gridSearch and the refit by hand
//    agree in predictions and scores, bit for bit, with candidates that differ.
//    (tools/check_contract.mjs compares every step, model and route.)
// 4. An imputation that stops at its limit: warned in a fit, the end of a
//    candidate in a search, refused by the export.
// 5. The methods of fitted pipelines read the model and the data when they are
//    called: edited or disposed right after the call, they change nothing.
//
//   node tools/check_missing.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
// Without prefetch: the first section below runs before the extras module has loaded.
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm"), prefetch: false });
const fixture = (name) => JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const reference = fixture("missing_reference.json");
const patworks = fixture("missing_patworks.json");
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));

let failures = 0;
let count = 0;
const check = (what, ok, detail = "") => {
  count++;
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
const shown = (e) => (e ? `${e.code} [${e.details?.id}]: ${e.message}` : "no error");
/** Checks that `run` is refused with this code, id and (optionally) ids and words. */
const refuses = async (what, run, { code, id, ids, words = [] }) => {
  const { error: e } = await outcome(run);
  const ok = e instanceof pw.PatworksError && e.code === code && (id === undefined || e.details?.id === id) && (!ids || JSON.stringify(e.details?.ids) === JSON.stringify(ids)) && words.every((w) => e.message.includes(w));
  check(`${what}: ${code}${id ? ` (${id})` : ""}`, ok, shown(e));
};

const num = (v) => (v === null ? NaN : v);
const flat = (v) => (Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v).flatMap(flat) : [num(v)]);
const sci = (x) => x.toExponential(1);
/** The same numbers bit for bit (NaN equals NaN). */
const same = (a, b) => {
  const [x, y] = [flat(a), flat(b)];
  return x.length === y.length && x.every((v, k) => Object.is(v, y[k]));
};
const worst = (a, b) => {
  const [x, y] = [flat(a), flat(b)];
  return x.length === y.length ? Math.max(0, ...x.map((v, k) => (Object.is(v, y[k]) ? 0 : Math.abs(v - y[k])))) : Infinity;
};
/** The largest difference over the largest expected value. */
const relative = (a, b) => worst(a, b) / Math.max(...flat(b).map(Math.abs));
const rmse = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) * (v - b[i]), 0) / a.length);
const rows = (n) => Array.from({ length: n }, (_, i) => i);

const dataset = (X, y, { axis, groups, classes, role = "calibration" } = {}) =>
  new pw.Dataset({
    name: "missing", X: Float64Array.from(flat(X)), y: Float64Array.from(y ?? X.map(() => NaN)), axis: Float64Array.from(axis ?? X[0].map((_, j) => 100 + 2 * j)), axisName: "x", axisUnit: "nm",
    responseName: "y", responseUnit: "", ids: X.map((_, i) => `s${i}`), roles: X.map(() => role), sourceRows: X.map((_, i) => i),
    groups: groups ?? null, groupName: groups ? "batch" : null, classes: classes ?? null, className: classes ? "class" : null,
  });
/** `d` with the responses `Y` (lists of rows) in the place of its own. */
const responding = ({ y: _, responseName: __, responseUnit: ___, ...rest }, Y) => new pw.Dataset({ ...rest, Y: Float64Array.from(flat(Y)), responseNames: Y[0].map((_, j) => `y${j + 1}`) });
const withGaps = (d, gap) => new pw.Dataset({ ...d, X: d.X.map((v, k) => (gap(Math.floor(k / d.cols), k % d.cols) ? NaN : v)) });
const at = (pairs) => (i, j) => pairs.some(([a, b]) => a === i && b === j);

// ------------------------------------------------------------ the reference's data

const calibration = beer.role("calibration");
const test = beer.role("test");
/** The lessons' gaps, mod(7i + j, 19) == 0 counted from 1. */
const lesson = (i, j) => (7 * (i + 1) + j + 1) % 19 === 0;
const [low, high] = [...calibration.y].sort((a, b) => a - b).slice(19, 21);
const strong = (y) => (y > (low + high) / 2 ? "b" : "a");
function caseData(key) {
  const [source, name] = key.split(":");
  if (source === "synthetic") {
    const s = reference.synthetic[name];
    // Class indicators as responses: the classes they stand for.
    const classes = name === "indicators" ? s.Y.map((row) => (row[0] === 1 ? "a" : "b")) : null;
    const fit = dataset(s.X, s.Y.map((row) => row[0]), { classes });
    return { fit: classes || s.Y[0].length === 1 ? fit : responding(fit, s.Y), query: dataset(s.Xnew) };
  }
  if (name === "band") return { fit: withGaps(calibration, (i, j) => i >= 1 && i < 6 && j >= 199 && j < 230), query: withGaps(test, (i, j) => i < 3 && j >= 99 && j < 140) };
  const gapped = withGaps(calibration, lesson);
  if (name.startsWith("fold")) {
    const k = Number(name.slice(4));
    return { fit: gapped.take(rows(40).filter((i) => i % 5 !== k)), query: gapped.take(rows(40).filter((i) => i % 5 === k)) };
  }
  const fit = name === "classes" ? new pw.Dataset({ ...gapped, classes: Array.from(calibration.y, strong), className: "class" }) : gapped;
  return { fit, query: withGaps(test, (i, j) => i % 2 === 0 && j % 17 === 0) };
}

console.log("\nThe model and the data are read when a method is called\n");
{
  const holes = at([[1, 40], [3, 2], [4, 300]]);
  const METHODS = {
    predict: (m, d, o) => m.predict(d, o), transform: (m, d, o) => m.transform(d, o), diagnostics: (m, d, o) => m.diagnostics(d, o), predictionDiagnostics: (m, d, o) => m.predictionDiagnostics(d, o), score: (m, d) => m.score(d),
  };
  /** Every method called in one go on one dataset, which is then edited, with the model disposed; each against the same call left alone. */
  const compare = async (make, { gaps = false, options = {}, methods = Object.keys(METHODS), several = false } = {}) => {
    const measured = (d) => (several ? responding(d, Array.from(d.y, (v, i) => [v, Math.sin(i), 100 * v ** 2])) : d);
    const labelled = measured(new pw.Dataset({ ...calibration, classes: Array.from(calibration.y, strong), className: "class" }));
    const query = () => {
      const d = measured(new pw.Dataset({ ...test, X: test.X.slice(), y: test.y.slice(), ids: test.ids.slice() }));
      return gaps ? withGaps(d, holes) : d;
    };
    const edited = await pw.pipeline(...make()).fit(labelled);
    const d = query();
    const calls = methods.map((name) => outcome(() => METHODS[name](edited, d, options)));
    d.X.fill(3);
    d[several ? "Y" : "y"].fill(0);
    d.ids.fill("edited");
    edited.dispose();
    const got = await Promise.all(calls);
    const left = await pw.pipeline(...make()).fit(labelled);
    const wrong = [];
    for (const [k, name] of methods.entries()) {
      const { value } = await outcome(() => METHODS[name](left, query(), options));
      const text = (v) => JSON.stringify(v, (_, x) => (ArrayBuffer.isView(x) ? Array.from(x, String) : typeof x === "number" ? String(x) : x));
      if (value === undefined || got[k].error || text(got[k].value) !== text(value)) wrong.push(`${name}: ${got[k].error ? shown(got[k].error) : "another result"}`);
    }
    left.dispose();
    return wrong;
  };
  const pls = () => [pw.pls({ components: 3 })];
  const scoreless = ["predict", "predictionDiagnostics", "score"];
  const pmp = { gaps: true, options: { missingX: "pmp" }, methods: ["predict", "transform", "diagnostics", "predictionDiagnostics"] };
  // The first calls load the module: these two cases call every method in the same turn, before it is there.
  const { error: absent } = await outcome(() => pw.screeningPlan({ first: [pw.snv(), null] }, { mode: "random", numPipelines: 1 }));
  const loading = (await Promise.all([compare(pls), compare(pls, pmp)])).flat();
  check("a pls() while the extras module loads, without and with gaps: every method", absent?.code === "EXTRAS_NOT_LOADED" && !loading.length, `${absent?.code}; ${loading.join("; ")}`);
  for (const [name, make, o] of [
    ["pls(), spectra without gaps", pls, {}], ["SNV and pls()", () => [pw.snv(), ...pls()], {}], ["pcr()", () => [pw.pcr({ components: 3 })], {}], ["mlr() of three wavelengths", () => [pw.selectFeatures({ features: [100, 200, 300] }), pw.mlr()], { methods: scoreless }],
    ["plsda()", () => [pw.plsda({ components: 2 })], { methods: ["predict"] }], ['pls(), gaps and "pmp"', pls, pmp], ['plsda(), gaps and "pmp"', () => [pw.plsda({ components: 2 })], { ...pmp, methods: ["predict"] }],
    ["pls() of three responses", pls, { several: true }], ['pls() of three responses, gaps and "pmp"', pls, { ...pmp, several: true }], ['pls() of three responses with missingX "em", gaps', () => [pw.pls({ components: 3, missingX: "em" })], { gaps: true, several: true }],
    ['pls() with missingX "em", gaps', () => [pw.pls({ components: 3, missingX: "em" })], { gaps: true }], ['plsda() with missingX "em", gaps', () => [pw.plsda({ components: 2, missingX: "em" })], { gaps: true, methods: ["predict"] }],
  ]) {
    const wrong = await compare(make, o);
    check(`${name}: ${(o.methods ?? Object.keys(METHODS)).join(", ")}`, !wrong.length, wrong.join("; "));
  }
}

console.log("\nThe independent NumPy reference (missing_reference.json)\n");
{
  const largest = { imputed: 0, coefficients: 0, tsr: 0, pmp: 0, scores: 0 };
  const wrong = [];
  let fits = 0;
  for (const c of reference.cases) {
    const labelled = c.name === "indicators" || c.name === "beer_classes";
    const together = c.coef.length > 1; // class indicators, or two responses
    const { fit, query } = caseData(c.data);
    const near = (what, slot, actual, expected) => {
      const r = relative(actual, expected);
      largest[slot] = Math.max(largest[slot], r);
      if (!(r <= c.tol)) wrong.push(`${c.name}, ${what}: ${sci(r)} > ${c.tol}`);
    };
    const options = { components: c.components, scale: c.scale, missingX: "em", maxIterations: c.maxIterations, tolerance: c.tolerance };
    for (const algorithm of labelled ? [1, 2] : ["ikpls1", "ikpls2", ...(together ? [] : ["simpls", "dspls"])]) {
      fits++;
      const what = `${labelled ? "plsda" : "pls"} ${algorithm}`;
      const m = await pw.pipeline((labelled ? pw.plsda : pw.pls)({ ...options, algorithm })).fit(fit);
      const r = m.imputation;
      if (r.numIterations !== c.iterations || r.converged !== c.converged || r.numMissing !== c.numMissing) wrong.push(`${c.name}, ${what}: ${r.numIterations} iterations, converged ${r.converged}, ${r.numMissing} gaps`);
      if ((m.warnings.some((w) => w.includes("did not converge")) || false) === c.converged) wrong.push(`${c.name}, ${what}: the warning does not fit converged ${c.converged}`);
      const thinned = (v) => v.filter((_, k) => k % c.every === 0);
      if (JSON.stringify(thinned(r.missingEntries).map((e) => [e.row, e.column])) !== JSON.stringify(c.entries)) wrong.push(`${c.name}, ${what}: other entries`);
      if (!r.missingEntries.every((e) => e.id === fit.ids[e.row] && e.axis === fit.axis[e.column])) wrong.push(`${c.name}, ${what}: an entry's id or axis value is not its row's or column's`);
      near(`${what}, imputed values`, "imputed", thinned(r.imputedValues), c.imputed);
      near(`${what}, largest imputed`, "imputed", [r.maxAbsImputed], [c.maxAbsImputed]);
      near(`${what}, largest observed`, "imputed", [r.maxAbsObserved], [c.maxAbsObserved]);
      if (c.converged && !(Math.abs(r.lastRelativeChange - c.lastRelativeChange) <= 1e-14 + 1e-4 * c.lastRelativeChange)) wrong.push(`${c.name}, ${what}: last change ${r.lastRelativeChange}`);
      if (labelled) {
        // The reference has the predicted indicators, not PLS-DA's centroids:
        // the classifier must impute alike; its predictions are checked below.
        m.dispose();
        continue;
      }
      near(`${what}, coefficients`, "coefficients", thinned(Array.from(m.coef)), c.coef);
      for (const missingX of ["tsr", "pmp"]) {
        near(`${what}, ${missingX}`, missingX, (await m.predict(query, { missingX })).values, c[missingX].predictions);
        if (algorithm === "ikpls1" && !together) near(`${what}, ${missingX} scores`, "scores", (await m.transform(query, { missingX })).scores, c[missingX].scores);
      }
      if (!same((await m.predict(query)).values, (await m.predict(query, { missingX: "tsr" })).values)) wrong.push(`${c.name}, ${what}: the default of an em model is not "tsr"`);
      m.dispose();
    }
  }
  check(`${fits} fits of ${reference.cases.length} cases: iterations and entries equal; largest relative differences ${Object.entries(largest).map(([k, v]) => `${k} ${sci(v)}`).join(", ")} (limit 1e-12)`, !wrong.length, `${wrong.length}: ${wrong.slice(0, 12).join("\n         ")}`);
}

console.log("\nPATworks' own numbers and assertions (missing_patworks.json)\n");
const lessons = patworks.lessons;
const props = patworks.properties;
const kept = rows(calibration.cols).filter((j) => calibration.axis[j] >= 600 && calibration.axis[j] <= 1320 && calibration.axis[j] % 10 === 0);
const grid = new pw.Dataset({ ...calibration, axis: Float64Array.from(kept, (j) => calibration.axis[j]), X: Float64Array.from({ length: 40 * kept.length }, (_, k) => calibration.X[Math.floor(k / kept.length) * calibration.cols + kept[k % kept.length]]) });
const gappedGrid = withGaps(grid, lesson);
{
  const train = grid.take(rows(40).filter((i) => i % 4 !== 3));
  const known = grid.take(rows(40).filter((i) => i % 4 === 3));
  const m = await pw.pipeline(pw.pls({ components: lessons.components, storeCovariance: true })).fit(train);
  const got = { complete: rmse((await m.predict(known)).values, known.y) };
  for (const missingX of ["tsr", "pmp"]) {
    got[missingX] = [];
    for (const hidden of lessons.hidden) got[missingX].push(rmse((await m.predict(withGaps(known, (_, j) => hidden.includes(j)), { missingX })).values, known.y));
  }
  check(`LearnMissingDataTest, hidden bands: complete ${got.complete.toFixed(5)}, TSR ${got.tsr.map((v) => v.toFixed(5))}, PMP ${got.pmp.map((v) => v.toFixed(5))} (AbsTol ${lessons.absTol})`, Math.max(worst(got.complete, lessons.complete), worst(got.tsr, lessons.tsr), worst(got.pmp, lessons.pmp)) <= lessons.absTol, JSON.stringify(got));
  m.dispose();
}
{
  const foldIds = rows(40).map((i) => 1 + (i % 5));
  const template = () => pw.pipeline(pw.pls({ components: 3, missingX: "em" }));
  const cv = await pw.crossValidate(template(), gappedGrid, { foldIds });
  const plain = await pw.crossValidate(pw.pipeline(pw.pls({ components: 3 })), grid, { foldIds });
  check(`LearnMissingDataTest, imputation: RMSECV of complete spectra ${plain.rmse.toFixed(5)} as printed; of PLS with missingX "em" ${cv.rmse.toFixed(5)}, NumPy's 0.93292`, Math.abs(plain.rmse - lessons.rmsecv.complete) <= lessons.absTol && Math.abs(cv.rmse - 0.93292) <= lessons.absTol);
  // README's comparison, to the digits it gives.
  const before = await pw.crossValidate(pw.pipeline(pw.fittedImputerStep(), pw.pls({ components: 3 })), gappedGrid, { foldIds });
  check(`README: fittedImputerStep() before pls() gives ${before.rmse.toFixed(3)} on the same folds, "em" ${cv.rmse.toFixed(3)}, complete spectra ${plain.rmse.toFixed(3)}`, [before.rmse, cv.rmse, plain.rmse].map((v) => v.toFixed(3)).join() === "0.857,0.933,0.935");
  check("its folds converge and are reported: five rows of emConvergence, folds from 0", same(cv.emConverged.map(Number), [1, 1, 1, 1, 1]) && cv.emConvergence.length === 5 && cv.emConvergence.every((r, k) => r.fold === k && r.converged && r.numIterations > 1 && r.model === "patworks.regression.PLS"), JSON.stringify(cv.emConvergence));
  check("no curve over component counts, and curveNote says why", cv.curve == null && cv.bestComponents === null && cv.rmsecv === null && /gridSearch/.test(cv.curveNote));
  check("a cross-validation without imputation: emConverged all true, no rows", plain.emConverged.length === 5 && plain.emConverged.every(Boolean) && plain.emConvergence.length === 0);
}
{
  const g = patworks.gappedData;
  const full = dataset(g.X, g.y);
  const gapped = withGaps(full, at(g.gaps));
  const stopped = await pw.pipeline(pw.pls({ components: g.components, missingX: "em", maxIterations: g.stopsAt })).fit(gapped);
  check(`MissingDataFitTest: at MaxIterations=${g.stopsAt} it stops ("maximum-iterations"), is kept and warned about`, !stopped.imputation.converged && stopped.imputation.numIterations === g.stopsAt && stopped.imputation.terminationReason === "maximum-iterations" && stopped.warnings.some((w) => w.includes("patworks:missing:NotConverged")), stopped.warnings.join());
  const m = await pw.pipeline(pw.pls({ components: g.components, missingX: "em", maxIterations: g.convergesWithin })).fit(gapped);
  const again = await pw.pipeline(pw.pls({ components: g.components })).fit(new pw.Dataset({ ...gapped, X: m.calibration.X }));
  check("it converges, calibration.X is the completed matrix, and the model is the plain model of it, bit for bit", m.imputation.terminationReason === "relative-change" && gapped.X.every((v, k) => Number.isNaN(v) || Object.is(v, m.calibration.X[k])) && m.calibration.X.every(Number.isFinite) && same(again.coef, m.coef) && !m.warnings.length);
}
{
  const t = patworks.trainingFill;
  const d = withGaps(dataset(t.X, t.y), at(t.gaps));
  const foldIds = t.folds.map((k) => k + 1);
  const make = () => pw.pipeline(pw.fittedImputerStep({ strategy: "mean" }), pw.pls({ components: t.components }));
  const expected = new Array(d.rows);
  for (const k of [1, 2, 3]) {
    const [train, held] = [rows(d.rows).filter((i) => foldIds[i] !== k), rows(d.rows).filter((i) => foldIds[i] === k)];
    const mean = [0, 1].map((j) => {
      const seen = train.map((i) => d.X[2 * i + j]).filter((v) => !Number.isNaN(v));
      return seen.reduce((s, v) => s + v, 0) / seen.length;
    });
    const filled = new pw.Dataset({ ...d, X: d.X.map((v, q) => (Number.isNaN(v) ? mean[q % 2] : v)) });
    const m = await pw.pipeline(pw.pls({ components: t.components })).fit(filled.take(train));
    (await m.predict(filled.take(held))).values.forEach((v, q) => (expected[held[q]] = v));
  }
  const cv = await pw.crossValidate(make(), d, { foldIds });
  const icv = await pw.imputedCrossValidate(pw.pipeline(pw.pls({ components: t.components })), d, { foldIds, imputer: pw.fittedImputer({ strategy: "mean" }) });
  check(`MissingDataExpansionTest: crossValidate and imputedCrossValidate fill from the training rows of each fold (${sci(worst(cv.predictions.values, expected))} <= ${t.tol})`, worst(cv.predictions.values, expected) <= t.tol && same(cv.predictions.values, icv.predictions.values));
}
{
  const s = reference.synthetic.exact;
  const y = s.Y.map((r) => r[0]);
  const complete = dataset(s.complete, y);
  const query = complete.take([0, 7, 9, 16, 21, 28]);
  const gappedQuery = withGaps(query, at(props.newGaps));
  const truth = await pw.pipeline(pw.pls({ components: 3 })).fit(complete);
  const expected = (await truth.predict(query)).values;
  const stored = await pw.pipeline(pw.pls({ components: 3, storeCovariance: true })).fit(complete);
  let scores = 0;
  for (const missingX of ["tsr", "pmp"]) scores = Math.max(scores, worst((await stored.transform(gappedQuery, { missingX })).scores, (await truth.transform(query)).scores), worst((await stored.predict(gappedQuery, { missingX })).values, expected));
  check(`MissingDataTest: TSR and PMP recover the scores of exact rank-3 spectra (${sci(scores)} <= ${props.scoresTol})`, scores <= props.scoresTol);
  const m = await pw.pipeline(pw.pls({ components: 3, missingX: "em", tolerance: 1e-13, maxIterations: 20000 })).fit(dataset(s.X, y));
  const hidden = m.imputation.missingEntries.map((e) => s.complete[e.row][e.column]);
  check(`MissingDataFitTest: "em" recovers the hidden values (${sci(worst(m.imputation.imputedValues, hidden))} <= ${props.imputedTol}) and the predictions (${sci(worst((await m.predict(query)).values, expected))} <= ${props.predictionsTol})`, worst(m.imputation.imputedValues, hidden) <= props.imputedTol && worst((await m.predict(query)).values, expected) <= props.predictionsTol);

  // The complete rows beside rows with gaps.
  const clean = rows(6).filter((i) => !props.newGaps.some(([r]) => r === i));
  const pick = (v, w = 1) => clean.flatMap((i) => Array.from(v.slice(i * w, (i + 1) * w)));
  const mixed = await stored.predict(gappedQuery, { missingX: "tsr" });
  check(`rows without gaps keep their bits beside rows with gaps (${clean.length} rows, predictions and scores)`, clean.length > 0 && same(pick(mixed.values), pick(expected)) && same(pick((await stored.transform(gappedQuery, { missingX: "pmp" })).scores, 3), pick((await truth.transform(query)).scores, 3)));
  check("the option on complete rows changes nothing, also \"tsr\" of a model without covariance", same((await truth.predict(query, { missingX: "tsr" })).values, expected) && same((await truth.predict(query, { missingX: "error" })).values, expected));

  // Complete calibration spectra: the plain model.
  const em = await pw.pipeline(pw.pls({ components: 3, missingX: "em" })).fit(complete);
  const r = em.imputation;
  check('without gaps missingX "em" and storeCovariance give the bits of the plain model; the report says "complete-data" and zeros', same(em.coef, truth.coef) && same(stored.coef, truth.coef) && r.converged && r.terminationReason === "complete-data" && same([r.numIterations, r.numMissing, r.maxAbsImputed, r.maxAbsObserved], [0, 0, 0, 0]) && truth.imputation === null && stored.imputation === null, JSON.stringify(r));

  const scaled = await pw.pipeline(pw.pls({ components: 2, scale: true, storeCovariance: true })).fit(complete);
  const F = scaled.covarianceFactor;
  const p = complete.cols;
  const width = F.length / p;
  const column = (j) => rows(30).map((i) => s.complete[i][j]);
  const correlation = (a, b) => {
    const [ma, mb] = [a, b].map((v) => v.reduce((t, x) => t + x, 0) / 30);
    const dot = (u, mu, v, mv) => u.reduce((t, x, i) => t + (x - mu) * (v[i] - mv), 0);
    return dot(a, ma, b, mb) / Math.sqrt(dot(a, ma, a, ma) * dot(b, mb, b, mb));
  };
  const off = Math.max(...rows(p).flatMap((i) => rows(p).map((j) => Math.abs(rows(width).reduce((t, k) => t + F[i * width + k] * F[j * width + k], 0) - correlation(column(i), column(j))))));
  check(`MissingDataTest: covarianceFactor times its transpose is the correlation matrix (${sci(off)} <= ${props.covarianceTol}); null without storeCovariance`, off <= props.covarianceTol && truth.covarianceFactor === null);
}

console.log("\nThe calls\n");
{
  const s = reference.synthetic.noisy;
  const y = s.Y.map((r) => r[0]);
  const d = dataset(s.X, y);
  const classes = y.map((v) => (v > 0 ? "high" : "low"));
  const labelled = new pw.Dataset({ ...d, classes, className: "class" });
  const p = d.cols;
  const em = (o = {}) => pw.pipeline(pw.pls({ components: 3, missingX: "em", ...o }));
  const FINITE = "MATLAB:validators:mustBeFinite";

  check("defaults are left out of the step, so that recipes and hashes of other models stay", JSON.stringify(pw.pls({ components: 2, missingX: "error", maxIterations: 500, tolerance: 1e-8, storeCovariance: false })) === JSON.stringify(pw.pls({ components: 2 })) && JSON.stringify(pw.plsda({ components: 2, missingX: "error" })) === JSON.stringify(pw.plsda({ components: 2 })) && pw.pls({ components: 2, missingX: "em" }).missingX === "em");
  await refuses("missingX of another value", () => pw.pls({ components: 2, missingX: "mean" }), { code: "INVALID_OPTION", id: "MATLAB:validators:mustBeMember" });
  await refuses("maxIterations 0", () => pw.pls({ components: 2, maxIterations: 0 }), { code: "INVALID_OPTION", id: "MATLAB:validators:mustBePositive" });
  await refuses("tolerance 0", () => pw.plsda({ components: 2, tolerance: 0 }), { code: "INVALID_OPTION", id: "MATLAB:validators:mustBePositive" });
  await refuses("storeCovariance of plsda(), which PATworks' PLSDA does not have", () => pw.plsda({ components: 2, storeCovariance: true }), { code: "INVALID_OPTION" });

  const gappy = d.ids.filter((_, i) => d.X.subarray(i * p, (i + 1) * p).some(Number.isNaN));
  await refuses("fit without a way to fill gaps names the rows and both remedies", () => pw.pipeline(pw.pls({ components: 2 })).fit(d), { code: "NON_FINITE", id: FINITE, ids: gappy, words: ["fittedImputerStep()", 'missingX: "em"'] });
  await refuses('"em" after a step: the gaps would have to pass the step first', () => pw.pipeline(pw.snv(), pw.pls({ components: 2, missingX: "em" })).fit(d), { code: "NON_FINITE", id: FINITE, ids: gappy });
  await refuses("as many components as variables", () => em({ components: p }).fit(d), { code: "COMPONENTS_UNAVAILABLE", id: "patworks:missing:TooManyComponents" });
  await refuses("a sample with every variable missing, by its id", () => em().fit(withGaps(d, (i) => i === props.emptyRow)), { code: "ALL_MISSING", id: "patworks:missing:AllVariablesMissing", ids: [`s${props.emptyRow}`], words: [`s${props.emptyRow}`] });
  await refuses("a variable missing in every sample, by its axis value", () => em().fit(withGaps(d, (_, j) => j === props.emptyColumn)), { code: "ALL_MISSING", id: "patworks:missing:AllSamplesMissing", words: [`${d.axis[props.emptyColumn]}`] });
  const infinite = new pw.Dataset({ ...d, X: d.X.map((v, k) => (k === 6 * p + 2 ? Infinity : v)) });
  await refuses("an infinite value, with em", () => em().fit(infinite), { code: "NON_FINITE", id: FINITE, ids: ["s6"] });
  await refuses("an infinite value, behind an imputer", () => pw.pipeline(pw.fittedImputerStep(), pw.pls({ components: 2 })).fit(infinite), { code: "NON_FINITE", id: "patworks:preprocessing:InvalidMissingData", ids: ["s6"] });
  await refuses("a missing reference value, with em", () => em().fit(new pw.Dataset({ ...d, y: d.y.map((v, i) => (i === 3 ? NaN : v)) })), { code: "NON_FINITE", ids: ["s3"] });

  const m = await em().fit(d);
  const completed = new pw.Dataset({ ...d, X: m.calibration.X });
  const plain = await pw.pipeline(pw.pls({ components: 3 })).fit(completed);
  const query = withGaps(completed.take([0, 1, 2, 3, 4]), at([[1, 4], [3, 2]]));
  await refuses("predict of a plain model on rows with gaps", () => plain.predict(query), { code: "NON_FINITE", id: FINITE, ids: ["s1", "s3"], words: ["without a way to fill gaps", 'missingX: "pmp"'] });
  await refuses('"tsr" of a model without covariance', () => plain.predict(query, { missingX: "tsr" }), { code: "INVALID_OPTION", id: "patworks:missing:CovarianceNotStored", words: ["storeCovariance"] });
  await refuses('"error" of an em model', () => m.predict(query, { missingX: "error" }), { code: "NON_FINITE", id: FINITE, ids: ["s1", "s3"] });
  await refuses("a new row with every variable missing", () => m.predict(withGaps(query, (i) => i === 3)), { code: "ALL_MISSING", id: "patworks:missing:AllVariablesMissing", ids: ["s3"] });
  await refuses("missingX of another model", async () => (await pw.pipeline(pw.pcr({ components: 2 })).fit(completed)).predict(query, { missingX: "pmp" }), { code: "INVALID_OPTION" });
  await refuses("missingX when a step comes before the model", async () => (await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(completed)).predict(query, { missingX: "pmp" }), { code: "INVALID_OPTION" });
  const pmp = await plain.predict(query, { missingX: "pmp" });
  check('"pmp" of a plain model equals it of the em model of the same spectra', same(pmp.values, (await m.predict(query, { missingX: "pmp" })).values));
  await refuses("sampleDiagnostics, as in PATworks", () => m.sampleDiagnostics(query), { code: "NON_FINITE", ids: ["s1", "s3"] });

  const gappedTest = new pw.Dataset({ ...query, y: d.y.slice(0, 5) });
  const tsr = (await m.predict(gappedTest)).values;
  const score = await m.score(gappedTest);
  const report = await m.predictionDiagnostics(gappedTest);
  const mean = gappedTest.y.reduce((t, v) => t + v, 0) / 5;
  const r2 = 1 - gappedTest.y.reduce((t, v, i) => t + (v - tsr[i]) ** 2, 0) / gappedTest.y.reduce((t, v) => t + (v - mean) ** 2, 0);
  check(`score() and predictionDiagnostics() of an em model take the TSR predictions (R2 ${r2.toFixed(4)})`, same(report.predictions, tsr) && Math.abs((typeof score === "number" ? score : score.score ?? score.r2) - r2) <= 1e-12, JSON.stringify(score));

  // Diagnostics of rows with gaps: T2 of the estimated scores, Q over what was observed.
  const own = await m.diagnostics(query);
  const whole = await plain.diagnostics(completed.take([0, 1, 2, 3, 4]));
  const list = (r) => r.samples ?? r.rows ?? r;
  const get = (r, key) => (Array.isArray(list(r)) ? list(r).map((s) => s[key]) : Array.from(r[key]));
  const t = (await m.transform(query)).scores;
  const scoresOf = (await m.transform(new pw.Dataset({ ...completed }))).scores;
  const variance = [0, 1, 2].map((a) => rows(30).reduce((acc, i) => acc + scoresOf[3 * i + a] ** 2, 0) / 29);
  const t2 = rows(5).map((i) => [0, 1, 2].reduce((acc, a) => acc + t[3 * i + a] ** 2 / variance[a], 0));
  const { xLoadings } = await plain.latentVariables();
  const centre = rows(p).map((j) => rows(30).reduce((acc, i) => acc + completed.X[i * p + j], 0) / 30);
  const q0 = rows(5).map((i) => rows(p).reduce((acc, j) => (Number.isNaN(query.X[i * p + j]) ? acc : acc + (query.X[i * p + j] - centre[j] - [0, 1, 2].reduce((s, a) => s + t[3 * i + a] * xLoadings[3 * j + a], 0)) ** 2), 0));
  check(`diagnostics() of rows with gaps: T2 from the estimated scores (${sci(relative(get(own, "t2"), t2))}), Q over the observed variables (${sci(relative(get(own, "q"), q0))}), numMissing; the other rows' bits`, relative(get(own, "t2"), t2) <= 1e-10 && relative(get(own, "q"), q0) <= 1e-10 && get(own, "numMissing").map((v) => v ?? 0).join() === [0, 1, 0, 1, 0].join() && [0, 2, 4].every((i) => Object.is(get(own, "q")[i], get(whole, "q")[i]) && Object.is(get(own, "t2")[i], get(whole, "t2")[i])), JSON.stringify({ t2, own: get(own, "t2"), q: get(own, "q"), wq: get(whole, "q") }));

  // Too little observed for two scores.
  const few = await m.predict(withGaps(completed.take([0, 1]), (i, j) => i === 1 && j > 0), { missingX: "pmp" });
  check("a row with one observed value and three components: predicted, with the warning IllConditioned that names it", few.values.every(Number.isFinite) && few.warnings?.some((w) => w.includes("patworks:missing:IllConditioned") && w.includes("s1") && !w.includes("s0")), JSON.stringify(few.warnings));

  const sparse = withGaps(completed, (i, j) => (i === 7 && j > 0) || (i === 8 && j === 3));
  const sparseCV = await pw.crossValidate(em(), sparse, { foldIds: rows(30).map((i) => 1 + (i % 3)) });
  check("crossValidate warns of such a held-out row, with its fold", sparseCV.warnings.some((w) => w.startsWith("Cross-validation fold 2 of 3: ") && w.includes("IllConditioned") && w.includes("s7")), sparseCV.warnings.join());

  // plsda().
  const q = await pw.pipeline(pw.plsda({ components: 3, missingX: "em" })).fit(labelled);
  const cq = new pw.Dataset({ ...labelled, X: fill(labelled, q.imputation) });
  const c = await pw.pipeline(pw.plsda({ components: 3 })).fit(cq);
  const [a, b] = [await q.predict(cq), await c.predict(cq)];
  check("plsda() with em is the plain plsda() of the completed spectra, bit for bit (labels, probabilities, decision, scores)", a.labels.join() === b.labels.join() && same(a.probabilities, b.probabilities) && same(a.decision, b.decision) && same(a.scores, b.scores));
  const holed = withGaps(cq.take([0, 1, 2, 3, 4]), at([[1, 4], [3, 2]]));
  const viaTsr = await q.predict(holed);
  check("its rows with gaps are predicted by TSR; those without keep their bits", same(viaTsr.probabilities, (await q.predict(holed, { missingX: "tsr" })).probabilities) && viaTsr.probabilities.every(Number.isFinite) && [0, 2, 4].every((i) => same(viaTsr.scores.slice(3 * i, 3 * i + 3), a.scores.slice(3 * i, 3 * i + 3))) && [1, 3].every((i) => !same(viaTsr.scores.slice(3 * i, 3 * i + 3), a.scores.slice(3 * i, 3 * i + 3))));
  await refuses("plsda() without em on rows with gaps", () => c.predict(holed), { code: "NON_FINITE", id: FINITE, ids: ["s1", "s3"] });
  await refuses('and its "tsr", which names missingX: "em"', () => c.predict(holed, { missingX: "tsr" }), { code: "INVALID_OPTION", id: "patworks:missing:CovarianceNotStored", words: ['plsda() with missingX: "em"'] });
  check('and its "pmp" runs, as the em model\'s', same((await c.predict(holed, { missingX: "pmp" })).probabilities, (await q.predict(holed, { missingX: "pmp" })).probabilities));

  const fewClasses = await c.predict(withGaps(cq.take([0, 1]), (i, j) => i === 1 && j > 0), { missingX: "pmp" });
  check("a row of plsda() with one observed value: classified, with the warning IllConditioned that names it; without such a row no warnings", fewClasses.probabilities.every(Number.isFinite) && fewClasses.warnings?.length === 1 && fewClasses.warnings[0].includes("patworks:missing:IllConditioned") && fewClasses.warnings[0].endsWith("Rows: s1.") && viaTsr.warnings === undefined, JSON.stringify([fewClasses.warnings, viaTsr.warnings]));
  const sparseClasses = new pw.Dataset({ ...sparse, classes: labelled.classes, className: labelled.className });
  const sparseClassCV = await pw.crossValidate(pw.pipeline(pw.plsda({ components: 3, missingX: "em" })), sparseClasses, { foldIds: rows(30).map((i) => 1 + (i % 3)) });
  check("and crossValidate of plsda() warns of a held-out one, with its fold", sparseClassCV.warnings.some((w) => w.startsWith("Cross-validation fold 2 of 3: ") && w.includes("IllConditioned") && w.includes("s7")), sparseClassCV.warnings.join());

  // A spectrum is long: predict() reads complete ones once, in the plain loop of the finite check, not a second time through a callback per value.
  const watched = new pw.Dataset({ ...completed, X: completed.X.slice() });
  const scans = [];
  for (const method of ["some", "every", "find", "findIndex", "filter", "map", "forEach", "reduce"]) watched.X[method] = (...args) => (scans.push(method), Float64Array.prototype[method].apply(watched.X, args));
  check("predict() of complete spectra makes no second pass over them to look for gaps", same((await plain.predict(watched)).values, (await plain.predict(completed)).values) && !scans.length, scans.join());

  // A recipe keeps the options.
  const text = JSON.parse(JSON.stringify(em({ maxIterations: 77 }).steps));
  const back = await pw.pipeline(...text).fit(d);
  check("the options survive a recipe as JSON", back.imputation.numIterations === m.imputation.numIterations && same(back.coef, m.coef) && back.steps.at(-1).maxIterations === 77);

  // imputedCrossValidate takes what crossValidate takes, and refuses the rest in its words.
  const icv = (template) => pw.imputedCrossValidate(template, d);
  const conformal = pw.splitConformal(pw.pipeline(pw.pls({ components: 2 })));
  for (const [name, given, words] of [["a model step", pw.pls({ components: 2 }), ["got Object"]], ["a number", 3, ["got number"]], ["null", null, ["got null"]], ["undefined", undefined, ["got undefined"]], ["a list of steps", [pw.snv(), pw.pls({ components: 2 })], ["got Array"]], ["a splitConformal template", conformal, ["splitConformal", "template.template"]]]) {
    await refuses(`imputedCrossValidate of ${name}`, () => icv(given), { code: "INVALID_OPTION", words: ["imputedCrossValidate needs a pipeline template", ...words] });
    const [a, b] = [(await outcome(() => icv(given))).error, (await outcome(() => pw.crossValidate(given, d))).error];
    check("    as crossValidate", b instanceof pw.PatworksError && a?.message.replace("imputedCrossValidate", "crossValidate") === b.message && a.code === b.code, shown(b));
  }
  check("and a fitted pipeline is cross-validated by its template", same((await icv(plain)).predictions.values, (await icv(pw.pipeline(pw.pls({ components: 3 })))).predictions.values));

  m.dispose();
  q.dispose();
  await refuses("a disposed model", () => m.predict(query), { code: "STALE_HANDLE" });
}
function fill(d, { missingEntries, imputedValues }) {
  const X = d.X.slice();
  missingEntries.forEach((e, k) => (X[e.row * d.cols + e.column] = imputedValues[k]));
  return X;
}

console.log("\nNo leak: held-out rows and the fits of their fold\n");
{
  // 36 beers of 73 variables, every variable with gaps in some rows; three batches in every fold.
  const n = 36;
  const base = gappedGrid.take(rows(n));
  const groups = rows(n).map((i) => `batch ${Math.floor(i / 12)}`);
  const classes = Array.from(base.y, strong);
  const d = new pw.Dataset({ ...base, groups, groupName: "batch", classes, className: "class" });
  const whole = new pw.Dataset({ ...grid.take(rows(n)), groups, groupName: "batch", classes, className: "class" });
  const p = d.cols;
  const foldIds = rows(n).map((i) => 1 + (i % 3));
  const imputer = () => pw.fittedImputerStep({ strategy: "mean" });
  const view = () => [[pw.snv()], []];
  /** Every model behind an imputer, and the two that impute. */
  const MODELS = {
    "pls(em)": () => [pw.pls({ components: 3, missingX: "em" })],
    "plsda(em)": () => [pw.plsda({ components: 3, missingX: "em" })],
    ...Object.fromEntries(
      Object.entries({
        pls: () => pw.pls({ components: 3 }), pcr: () => pw.pcr({ components: 3 }), plsda: () => pw.plsda({ components: 3 }), simca: () => pw.simca({ components: 2 }), knn: () => pw.knn({ neighbors: 3 }), discriminantAnalysis: () => pw.discriminantAnalysis({ regularization: 0.5 }),
        knnRegression: () => pw.knnRegression({ neighbors: 3 }), kernelPls: () => pw.kernelPls({ components: 3 }), huberPls: () => pw.huberPls({ components: 2 }), lwpls: () => pw.locallyWeightedPls({ components: 2, numNeighbors: 15 }), lssvm: () => pw.lssvm(), cls: () => pw.cls({ algorithm: "ls" }), sport: () => pw.sport({ views: view(), components: [1, 1] }),
      }).map(([name, make]) => [`imputer, ${name}`, () => [imputer(), make()]]),
    ),
  };
  const answers = (r) => Array.from(r.predictions.values ?? r.predictions.labels);
  /** A prediction as finely as the route tells it: for a classifier its fitted fold's own numbers, by hand. */
  const byHand = async (make, data, detail) => {
    const out = new Array(data.rows);
    for (const k of [1, 2, 3]) {
      const held = rows(n).filter((i) => foldIds[i] === k);
      const m = await pw.pipeline(...make()).fit(data.take(rows(n).filter((i) => foldIds[i] !== k)));
      const r = await m.predict(data.take(held));
      held.forEach((i, q) => (out[i] = detail ? [r.labels?.[q], ...(r.probabilities ? r.probabilities.slice((q * r.probabilities.length) / held.length, ((q + 1) * r.probabilities.length) / held.length) : [r.values?.[q]])] : (r.values ?? r.labels)[q]));
      m.dispose();
    }
    return out;
  };
  const equal = (a, b) => a.length === b.length && a.every((v, i) => (typeof v === "string" ? v === b[i] : Object.is(v, b[i])));

  // Row 7 (fold 2) loses values of variables in which training rows of its fold have gaps too.
  const row = 7;
  const added = rows(p).filter((j) => !lesson(row, j) && rows(n).some((i) => foldIds[i] !== foldIds[row] && lesson(i, j))).filter((_, k) => k % 3 === 0);
  const more = withGaps(d, (i, j) => i === row && added.includes(j));
  const wrong = [];
  const still = [];
  for (const [name, make] of Object.entries(MODELS)) {
    const before = answers(await pw.crossValidate(pw.pipeline(...make()), d, { foldIds }));
    const after = answers(await pw.crossValidate(pw.pipeline(...make()), more, { foldIds }));
    if (!equal(before, await byHand(make, d))) wrong.push(`${name}: crossValidate is not the refit by hand`);
    const others = before.map((v, i) => [v, after[i]]).filter(([a, b], i) => i !== row && foldIds[i] === foldIds[row] && !Object.is(a, b));
    if (others.length) wrong.push(`${name}: ${others.length} other rows of the held-out fold are predicted otherwise`);
    if (typeof before[row] === "number" && Object.is(before[row], after[row])) still.push(name);
  }
  check(`${added.length} gaps added to one held-out row, in variables with gaps in training rows: no other prediction of its fold changes a bit, and crossValidate is the refit by hand (${Object.keys(MODELS).length} models)`, added.length > 5 && !wrong.length && !still.length, [...wrong, ...still.map((s) => `${s}: the row's own prediction did not change`)].join("\n         "));

  // The fold's coefficients themselves, as the engine object holds them when the fold predicts.
  const engine = await import("../web/pkg/patworks_extra.js");
  const start = await import("../web/pkg/patworks_wasm.js");
  const captured = async (run) => {
    const seen = [];
    const { fromState } = start.PlsModel;
    const own = engine.GappedPlsda.prototype.plain;
    start.PlsModel.fromState = (state) => {
      const m = fromState.call(start.PlsModel, state);
      seen.push(Array.from(m.coef(3)));
      return m;
    };
    engine.GappedPlsda.prototype.plain = function () {
      const m = own.call(this);
      seen.push(Array.from(this.completed));
      return m;
    };
    try {
      await run();
    } finally {
      start.PlsModel.fromState = fromState;
      engine.GappedPlsda.prototype.plain = own;
    }
    return seen;
  };
  for (const name of ["pls(em)", "plsda(em)"]) {
    const run = (data) => captured(() => pw.crossValidate(pw.pipeline(...MODELS[name]()), data, { foldIds }));
    const [a, b] = [await run(d), await run(more)];
    const differ = a.map((v, k) => !same(v, b[k]));
    check(`${name}: the ${name === "pls(em)" ? "coefficients" : "completed training spectra"} of the fold that holds the row out keep their bits, those of the other two folds change`, a.length === 3 && a.every((v) => v.length >= p) && !differ[1] && differ[0] && differ[2], JSON.stringify(differ));
  }

  // groupCenterStep: mode "within" needs the held-out row's group; its spectrum may not move the fold.
  const moved = new pw.Dataset({ ...whole, X: whole.X.map((v, k) => (Math.floor(k / p) === row ? v * 1.1 + 0.05 * (k % 7) : v)) });
  const wrongGroups = [];
  let cells = 0;
  for (const mode of ["within", "centroid"]) {
    for (const [name, chain] of Object.entries(MODELS)) {
      if (name.includes("(em)")) continue;
      for (const [kind, data, other, make] of [
        ["alone", whole, moved, () => [pw.groupCenterStep({ mode }), chain()[1]]],
        ["behind an imputer", d, more, () => [imputer(), pw.groupCenterStep({ mode }), chain()[1]]],
      ]) {
        cells++;
        const before = answers(await pw.crossValidate(pw.pipeline(...make()), data, { foldIds }));
        const after = answers(await pw.crossValidate(pw.pipeline(...make()), other, { foldIds }));
        if (!equal(before, await byHand(make, data))) wrongGroups.push(`${mode}, ${name}, ${kind}: crossValidate is not the refit by hand`);
        if (before.some((v, i) => i !== row && foldIds[i] === foldIds[row] && !Object.is(v, after[i]))) wrongGroups.push(`${mode}, ${name}, ${kind}: another held-out prediction changes`);
      }
    }
  }
  check(`groupCenterStep() before ${Object.keys(MODELS).length - 2} models, alone and behind an imputer, folds across batches: the refit by hand bit for bit, and a held-out spectrum moves no other (${cells} cells)`, !wrongGroups.length, wrongGroups.slice(0, 12).join("\n         "));
  // plsdaPathSearch refits its smoother candidates itself: the labels of every count, with the groups of the held-out rows.
  for (const [name, data, steps] of [["groupCenterStep(), snipBaseline()", whole, () => [pw.groupCenterStep(), pw.snipBaseline()]], ["groupCenterStep()", whole, () => [pw.groupCenterStep()]], ["fittedImputerStep()", d, () => [imputer()]], ["fittedImputerStep(), groupCenterStep()", d, () => [imputer(), pw.groupCenterStep()]]]) {
    const r = await pw.plsdaPathSearch([steps()], [1, 2, 3], data, { foldIds, refit: false });
    const wrongCounts = [];
    for (const [k, components] of [1, 2, 3].entries()) {
      const labels = await byHand(() => [...steps(), pw.plsda({ components })], data);
      const recall = ["a", "b"].map((c) => labels.filter((l, i) => l === c && classes[i] === c).length / classes.filter((l) => l === c).length);
      const score = (recall[0] + recall[1]) / 2;
      if (!(Math.abs((r.results[k].pooledScore ?? r.results[k].score) - score) <= 1e-12)) wrongCounts.push(`${components} components: ${r.results[k].pooledScore}, by hand ${score}`);
    }
    check(`plsdaPathSearch, ${name}: every count scores as the pipeline refitted by hand`, !wrongCounts.length, wrongCounts.join("; "));
  }
  await refuses("groupCenterStep() with whole batches held out names both ways out", () => pw.crossValidate(pw.pipeline(pw.groupCenterStep(), pw.knnRegression({ neighbors: 3 })), whole, { method: "groups" }), { code: "INVALID_STEP", id: "patworks:preprocessing:UnseenGroup", words: ['unseenGroup: "centroid"', 'mode: "centroid"'] });

  // Predictions and scores, several candidates, both aggregations.
  const CANDIDATES = {
    "pls(em)": (c) => [pw.pls({ components: c, missingX: "em" })], "imputer, pls": (c) => [imputer(), pw.pls({ components: c })], "imputer, pcr": (c) => [imputer(), pw.pcr({ components: c })], "imputer, kernelPls": (c) => [imputer(), pw.kernelPls({ components: c })],
    "imputer, knnRegression": (c) => [imputer(), pw.knnRegression({ neighbors: c + 1 })], "imputer, huberPls": (c) => [imputer(), pw.huberPls({ components: c })], "imputer, lwpls": (c) => [imputer(), pw.locallyWeightedPls({ components: c, numNeighbors: 15 })], "imputer, SNV, pls": (c) => [imputer(), pw.snv(), pw.pls({ components: c })],
    "imputer, groupCenter, kernelPls": (c) => [imputer(), pw.groupCenterStep(), pw.kernelPls({ components: c })],
  };
  const counts = [1, 2, 3, 4];
  const wrongScores = [];
  for (const [name, make] of Object.entries(CANDIDATES)) {
    const hands = [];
    for (const c of counts) hands.push(await byHand(() => make(c), d));
    const foldRmse = (v, k) => rmse(v.filter((_, i) => foldIds[i] === k), Array.from(d.y).filter((_, i) => foldIds[i] === k));
    for (const aggregation of ["pooled", "mean-fold"]) {
      const r = await pw.gridSearch(({ c }) => pw.pipeline(...make(c)), { c: counts }, d, { foldIds, aggregation, refit: false, errorAction: "error" });
      const expected = hands.map((v) => (aggregation === "pooled" ? rmse(v, d.y) : [1, 2, 3].map((k) => foldRmse(v, k)).reduce((s, x) => s + x, 0) / 3));
      if (new Set(expected).size !== counts.length) wrongScores.push(`${name}: the candidates do not differ`);
      if (!same(r.results.map((x) => x.score), expected)) wrongScores.push(`${name}, ${aggregation}: ${r.results.map((x) => x.score)} by gridSearch, ${expected} by hand`);
      if (r.bestIndex !== expected.indexOf(Math.min(...expected)) || !same(r.bestCV.predictions.values, hands[r.bestIndex])) wrongScores.push(`${name}, ${aggregation}: another best candidate or its predictions`);
    }
    for (const [k, c] of counts.entries()) {
      const cv = await pw.crossValidate(pw.pipeline(...make(c)), d, { foldIds });
      if (!same(cv.predictions.values, hands[k]) || !Object.is(cv.rmse, rmse(hands[k], d.y))) wrongScores.push(`${name}, ${c}: crossValidate`);
      if (name === "imputer, pls" || name === "imputer, kernelPls") {
        const icv = await pw.imputedCrossValidate(pw.pipeline(...make(c).slice(1)), d, { foldIds, imputer: pw.fittedImputer({ strategy: "mean" }) });
        if (!same(icv.predictions.values, hands[k]) || !Object.is(icv.rmse, cv.rmse)) wrongScores.push(`${name}, ${c}: imputedCrossValidate`);
      }
    }
  }
  check(`${Object.keys(CANDIDATES).length} recipes x ${counts.length} candidates on spectra with gaps: predictions and scores of gridSearch ("pooled" and "mean-fold"), crossValidate and imputedCrossValidate are those of the refit by hand, bit for bit`, !wrongScores.length, wrongScores.slice(0, 12).join("\n         "));

  // The other routes: they run behind an imputer, and refuse em.
  const template = () => pw.pipeline(imputer(), pw.pls({ components: 2 }));
  const permuted = await pw.permutationTest(template(), d, { cv: { foldIds }, numPermutations: 4 });
  const cv2 = await pw.crossValidate(template(), d, { foldIds });
  check("permutationTest behind an imputer: its observed statistic is crossValidate's RMSE", Object.is(permuted.observedStatistic, cv2.rmse), `${permuted.observedStatistic} and ${cv2.rmse}`);
  const conformal = await pw.splitConformal(template(), { coverage: 0.8 }).fit(d);
  check("splitConformal behind an imputer predicts rows with gaps", (await conformal.predict(d)).values.every(Number.isFinite));
  await refuses("splitConformal with em, as PATworks' SplitConformalRegressor", () => pw.splitConformal(pw.pipeline(pw.pls({ components: 2, missingX: "em" })), { coverage: 0.8 }).fit(d), { code: "NON_FINITE", id: "MATLAB:validators:mustBeFinite", words: ["fittedImputerStep()"] });
  // An em template fits complete spectra there as the plain model; the fitted model would estimate gaps by "tsr", but its interval is not calibrated for them.
  const emConformal = await pw.splitConformal(pw.pipeline(pw.pls({ components: 2, missingX: "em" })), { coverage: 0.8 }).fit(whole);
  check("splitConformal with em on complete spectra predicts complete rows", (await emConformal.predict(whole)).values.every(Number.isFinite) && Number.isFinite(await emConformal.score(whole)));
  for (const method of ["predict", "score"]) await refuses(`and its ${method}() refuses rows with gaps`, () => emConformal[method](d), { code: "NON_FINITE", id: "MATLAB:validators:mustBeFinite", words: ["fittedImputerStep()"] });
  await refuses("permutationTest of an em template", () => pw.permutationTest(pw.pipeline(pw.pls({ components: 2, missingX: "em" })), d, { cv: { foldIds }, numPermutations: 4 }), { code: "NON_FINITE", id: "MATLAB:validators:mustBeFinite", words: ["fittedImputerStep()"] });
  const emWorkflow = await pw.permutationTest((data) => pw.crossValidate(pw.pipeline(pw.pls({ components: 2, missingX: "em" })), data, { foldIds }).then((r) => r.rmse), d, { numPermutations: 4, direction: "minimize" });
  check("which it takes in a workflow function, as PATworks (README)", Object.is(emWorkflow.observedStatistic, (await pw.crossValidate(pw.pipeline(pw.pls({ components: 2, missingX: "em" })), d, { foldIds })).rmse) && emWorkflow.nullStatistics.every(Number.isFinite));
  await refuses("bootstrapPLS with em, which its engine loop does not impute", () => pw.bootstrapPLS(pw.pipeline(pw.pls({ components: 2, missingX: "em" })), d, { numBootstraps: 50 }), { code: "NON_FINITE" });
  const numbersOf = (v) => (typeof v === "number" ? [v] : v && typeof v === "object" ? Array.from(ArrayBuffer.isView(v) ? v : Object.values(v)).flatMap(numbersOf) : []);
  // On complete spectra an em template is the plain model in the engine's own loops too.
  const plainOrEm = async (run) => same(await run(pw.pipeline(pw.pls({ components: 2 }))), await run(pw.pipeline(pw.pls({ components: 2, missingX: "em" }))));
  const loops = {
    bootstrapPLS: async (f) => {
      const r = await pw.bootstrapPLS(f, whole, { numBootstraps: 50 });
      return numbersOf([r.loadings, r.weights, r.regressionCoefficients, r.vip]);
    },
    mccvOutlierMap: async (f) => numbersOf((await pw.mccvOutlierMap(f, whole, { numResamples: 20 })).errors),
    permutationTest: async (f) => (await pw.permutationTest(f, whole, { cv: { foldIds }, numPermutations: 4 })).nullStatistics,
    crossValidate: async (f) => (await pw.crossValidate(f, whole, { foldIds })).predictions.values,
  };
  const others = [];
  for (const [name, run] of Object.entries(loops)) if (!(await plainOrEm(run)) || (await run(pw.pipeline(pw.pls({ components: 2 })))).length < 4) others.push(name);
  check(`on complete spectra ${Object.keys(loops).join(", ")} give the bits of the plain model for missingX "em"`, !others.length, others.join());
  const ensemble = await pw.predictionEnsemble([template(), pw.pipeline(imputer(), pw.pcr({ components: 2 }))]).fit(d);
  check("predictionEnsemble with an imputer in every member predicts rows with gaps", (await ensemble.predict(d)).values.every(Number.isFinite));
  // imputedCrossValidate puts the imputer into every member, and keeps the ensemble's options.
  for (const [name, o] of [["the mean", {}], ["the median", { method: "median" }], ["cross-validated weights", { cvWeighting: true, numWeightFolds: 3, seed: 5 }], ["given weights", { weights: [0.2, 0.3, 0.5] }]]) {
    const members = (first) => [[pw.pls({ components: 2 })], [pw.snv(), pw.pcr({ components: 3 })], [pw.knnRegression({ neighbors: 3 })]].map((steps) => pw.pipeline(...first, ...steps));
    const [a, b] = [await pw.imputedCrossValidate(pw.predictionEnsemble(members([]), o), d, { foldIds }), await pw.crossValidate(pw.predictionEnsemble(members([pw.fittedImputerStep()]), o), d, { foldIds })];
    check(`imputedCrossValidate of a predictionEnsemble, ${name}: crossValidate with the imputer first in every member, bit for bit`, same(a.predictions.values, b.predictions.values) && Object.is(a.rmse, b.rmse) && a.predictions.values.every(Number.isFinite) && a.imputer.strategy === "mean");
  }
  await refuses("and with one member that fills none", () => pw.predictionEnsemble([template(), pw.pipeline(pw.pcr({ components: 2 }))]).fit(d), { code: "NON_FINITE", words: ["every member"] });
  const screened = await pw.screenPLS({ first: [imputer(), null], second: [pw.snv(), null] }, [1, 2], d, { folds: 3, method: "venetian" });
  const failed = screened.results.filter((r) => r.status === "failed");
  check(`screenPLS: pipelines with an imputer first are scored, the others fail alone (${failed.length} of ${screened.results.length})`, failed.length === 4 && failed.every((r) => r.errorId === "MATLAB:validators:mustBeFinite") && screened.results.every((r) => (r.status === "failed") === !/imputer/i.test(r.recipe)), screened.results.map((r) => `${r.recipe}: ${r.status} ${r.errorId}`).join("; "));
  const path = await pw.plsPathSearch([[imputer()], []], [1, 2], d, { foldIds, refit: false });
  check("plsPathSearch: the recipe without an imputer fails alone", path.results.map((r) => r.status).join() === "passed,passed,failed,failed", path.results.map((r) => r.status).join());
  // It builds its own pls(), and gridSearch() takes classifiers: the advice names only what the caller can do.
  const advice = async (run) => (await run()).results.find((r) => r.status === "failed").errorMessage;
  const [byPath, byGrid] = [await advice(async () => path), await advice(() => pw.gridSearch(({ first }) => pw.pipeline(...first, pw.pls({ components: 2 })), [{ first: [imputer()] }, { first: [] }], d, { foldIds, refit: false }))];
  check("its refusal advises the imputers alone; gridSearch's also pls() and plsda() with em", byPath.includes("filled by pcaImputerStep() or fittedImputerStep() as the first step. Rows") && byGrid.includes('first step, or by pls() or plsda() with missingX: "em" and no step before it') && !/plsda/.test(byPath), `${byPath}\n         ${byGrid}`);
  // bestCV is a cross-validation of its own when scoreTolerance prefers another count than the best.
  for (const scoreTolerance of [undefined, 1e6]) {
    const r = await pw.plsPathSearch([[imputer()]], [1, 2, 3], d, { foldIds, refit: false, scoreTolerance });
    const cv = await pw.crossValidate(pw.pipeline(imputer(), pw.pls({ components: r.bestNumComponents })), d, { foldIds });
    check(`its bestCV${scoreTolerance ? " under scoreTolerance, of another count than the best," : ""} has the predictions, emConverged and emConvergence of crossValidate`, (r.bestIndex !== r.optimalIndex) === Boolean(scoreTolerance) && same(r.bestCV.predictions.values, cv.predictions.values) && r.bestCV.emConverged?.join() === "true,true,true" && Array.isArray(r.bestCV.emConvergence) && r.bestCV.emConvergence.length === 0, JSON.stringify([r.bestIndex, r.optimalIndex, r.bestCV.emConverged, r.bestCV.emConvergence]));
  }
}

console.log("\nAn imputation that stops at its limit\n");
{
  const s = reference.synthetic.stopped;
  const at1 = reference.cases.find((c) => c.name === "stopped");
  // The stored set is the training part of a fold that does not converge; its rows with one row more per fold.
  const d = dataset([...s.X, ...s.Xnew], [...s.Y.map((r) => r[0]), ...s.Xnew.map((_, i) => s.Y[i][0])]);
  const foldIds = rows(d.rows).map((i) => (i >= s.X.length ? 2 : 1));
  const factory = ({ c }) => pw.pipeline(pw.pls({ components: c, missingX: "em" }));
  const splits = { foldIds };
  const r = await pw.gridSearch(factory, { c: [1, 2] }, d, { ...splits, refit: false }).catch((error) => ({ error }));
  const say = r.error ? r.error.message : r.results.map((x) => `${x.status} ${x.errorId ?? x.errorCode} ${x.errorMessage}`).join("\n         ");
  const rejected = r.results?.[1];
  check("gridSearch: the candidate whose fold does not converge is failed, with id, fold and numbers, and not ranked", rejected?.status === "failed" && /patworks:modelSelection:EMNotConverged/.test(rejected.errorId ?? "") && rejected.errorMessage.includes("fold 2") && rejected.errorMessage.includes(`${at1.iterations} iterations`) && rejected.errorMessage.includes("allowNonconvergedEM: true") && r.bestIndex === 0, say);
  const allowed = await pw.gridSearch(factory, { c: [1, 2] }, d, { ...splits, allowNonconvergedEM: true });
  const cv = await pw.crossValidate(factory({ c: 2 }), d, splits);
  check("with allowNonconvergedEM it is ranked by crossValidate's own score, and the warning names candidate and fold", allowed.results[1].status === "passed" && Object.is(allowed.results[1].score, cv.rmse) && allowed.warnings.some((w) => /^Candidate 1: .*cross-validation fold 2 of 2.*NotConverged/.test(w)), allowed.warnings.join("\n         "));
  check("crossValidate keeps such a fold, with emConverged false and a warning", cv.emConverged[1] === false && cv.emConvergence.some((x) => x.fold === 1 && !x.converged && x.numIterations === at1.iterations) && cv.warnings.some((w) => w.includes("cross-validation fold 2 of 2")), JSON.stringify(cv.emConvergence));
  await refuses('and errorAction "error" stops the search', () => pw.gridSearch(factory, { c: [2] }, d, { ...splits, errorAction: "error" }), { code: "EM_NOT_CONVERGED", id: "patworks:modelSelection:EMNotConverged" });

  const fitted = await factory({ c: 2 }).fit(d.take(rows(s.X.length)));
  check("a plain fit keeps the model, with a warning", fitted.imputation.converged === false && fitted.warnings.some((w) => w.includes("patworks:missing:NotConverged")));
  await refuses("exportModel refuses it", () => pw.exportModel(fitted), { code: "NONCONVERGED_EM", id: "patworks:io:NonconvergedEM", words: ["MaxIterations=500", "allowNonconvergedEM"] });
  const { source, report } = await pw.exportModel(fitted, { allowNonconvergedEM: true });
  check("with allowNonconvergedEM it exports, and report.em records the stopped imputation", source.length > 0 && report.em.length === 1 && report.em[0].converged === false && report.em[0].numIterations === at1.iterations && report.em[0].numMissing === at1.numMissing && report.em[0].model === "patworks.regression.PLS", JSON.stringify(report.em));

  // A converged model, with its calibration rows.
  const n = reference.synthetic.noisy;
  const good = dataset(n.X, n.Y.map((row) => row[0]));
  const m = await pw.pipeline(pw.pls({ components: 3, missingX: "em" })).fit(good);
  const calibrated = await pw.exportModel(m, { calibration: good, allowTrainingData: true });
  check("the calibration rows keep their gaps where the fit imputed", calibrated.report.em[0].converged && calibrated.source.length > 0);
  await refuses("but no other gaps", () => pw.exportModel(m, { calibration: withGaps(good, (i, j) => i === 0 && j === 1), allowTrainingData: true }), { code: "NOT_CALIBRATION" });
  const bundle = await pw.exportBundle(m, [Array(good.cols).fill(1)]);
  check("exportBundle's manifest has the imputation, and says that the program takes no NaN", bundle.manifest.EM.length === 1 && bundle.manifest.EM[0].Converged === true && bundle.manifest.EM[0].NumIterations === m.imputation.numIterations && bundle.manifest.MissingInputs === false, JSON.stringify(bundle.manifest.EM));

  // The model an inner search chose is kept in the outer fit and warned about; the refit of a search on all rows too.
  const short = ({ c }) => pw.pipeline(pw.pls({ components: c, missingX: "em", maxIterations: 3 }));
  const design = { method: "kfold", folds: 3, seed: 1, allowNonconvergedEM: true };
  const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(short, { c: [1, 2] }, train, { ...inner, allowNonconvergedEM: true }), d, { method: "kfold", folds: 3, seed: 1 });
  check("nestedValidate names the outer folds whose fit did not converge", Number.isFinite(nested.score) && [1, 2, 3].every((k) => nested.warnings.some((w) => w.includes(`outer fold ${k} of 3`))), nested.warnings.join("\n         "));
  const best = await pw.gridSearch(short, { c: [1] }, d, design);
  check("gridSearch warns of its refit on all rows; bestCV has the folds", best.warnings.some((w) => w.includes("in the refit on all rows")) && best.bestCV.emConverged.join() === "false,false,false" && best.bestCV.emConvergence.length === 3 && best.bestEstimator.imputation.converged === false);
  const short2 = await pw.crossValidate(short({ c: 1 }), d, { splits: await pw.makeSplits(d.rows, { method: "shuffle", numRepeats: 2, testFraction: 0.3, seed: 1 }).catch(() => pw.makeSplits(d.rows, { method: "kfold", numFolds: 3, numRepeats: 2, seed: 1 })) });
  check("crossValidate over splits reports every split", short2.emConverged.length === short2.numSplits && short2.emConverged.every((v) => v === false) && short2.warnings.filter((w) => w.includes("NotConverged")).length === short2.numSplits, JSON.stringify([short2.emConverged, short2.numSplits]));
}

console.log(failures ? `\n${failures} of ${count} check(s) FAILED` : `\nAll ${count} checks of missing values passed.`);
process.exit(failures ? 1 : 0);
