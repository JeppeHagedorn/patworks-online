#!/usr/bin/env node
// Three-way data (pw.parafac(), pw.tucker(); parafac.rs, tucker.rs and
// tensor.rs in the engine's third module, web/multiway.js) through the public
// API.
//
//   node tools/check_multiway.mjs
//
// The numbers against what PATworks' own tests state (multiway_patworks.json,
// tools/extract_multiway_fixtures.py; their tolerances) and against an
// independent calculation in NumPy and SciPy (multiway_reference.json,
// tools/make_multiway_reference.py; the limits are those of
// crates/patworks-core/tests/multiway_models.rs, which compares more of it in
// Rust). Then the form of the data (sizes, labels, gaps, nested lists), what a
// fitted model gives, and what is refused.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";

const root = new URL("..", import.meta.url);
const json = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const pw = await loadEngine();
const { check, within, refusal, finish, called } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}multiway_patworks.json`);
const reference = json(`${fixtures}multiway_reference.json`);
const arrayOf = ({ data, shape }, unit = 1) => ({ data: data.map((v) => (v === null ? NaN : v * unit)), shape });
const apart = (a, b) => (a.length === b.length ? a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const farthest = (a, b) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i]) / Math.abs(b[i])), a.length === b.length ? 0 : Infinity);
const square = (v) => v.reduce((sum, x) => sum + x * x, 0);
const column = ({ X, rows, cols }, r) => Array.from({ length: rows }, (_, i) => X[i * cols + r]);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);

console.log(`\nPATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
for (const { model, name, array, options, expect: e } of upstream.cases) {
  const what = `${model}: ${name}`;
  const of = (key) => arrayOf(upstream.arrays[key]);
  const x = of(array);
  const fit = (more) => pw[model]({ ...options, ...more }).fit(x);
  if (e.error) {
    // (A gap without missingX "em" is refused before the engine sees it, with the same identifier.)
    const said = await refusal(() => fit());
    check(`${what}: ${e.error}`, said.includes(` ${e.error}: `), said);
    continue;
  }
  const fitted = await fit();
  const rebuilt = (await fitted.reconstruct()).data;
  const history = fitted.objectiveHistory;
  if (e.reconstructs) within(`${what}: the array`, apart(rebuilt, of(e.reconstructs).data), e.reconstructTol);
  if (e.objectiveBelow) within(`${what}: the objective`, history.at(-1), e.objectiveBelow);
  if (e.objectiveIsReconstruction) within(`${what}: objective`, Math.abs(history.at(-1) - square(x.data.map((v, i) => v - rebuilt[i]))), e.objectiveIsReconstruction);
  for (const [mode, truth] of Object.entries(e.matches ?? {})) {
    const own = fitted.factors[mode - 1];
    const best = Array.from({ length: own.cols }, (_, r) => Math.max(...truth[0].map((_, c) => Math.abs(dot(column(own, r), truth.map((row) => row[c]))))));
    within(`${what}: profiles of mode ${mode}`, apart(best, best.map(() => 1)), e.matchesTol);
  }
  if (e.unit) within(`${what}: profiles of length 1`, Math.max(...fitted.factors.filter((_, m) => m !== fitted.sampleMode - 1).flatMap((f) => Array.from({ length: f.cols }, (_, r) => Math.abs(Math.sqrt(square(column(f, r))) - 1)))), e.unit);
  if (e.orthonormal) within(`${what}: orthonormal bases`, Math.max(...fitted.factors.flatMap((f) => Array.from({ length: f.cols * f.cols }, (_, k) => Math.abs(dot(column(f, k % f.cols), column(f, Math.floor(k / f.cols))) - (k % (f.cols + 1) === 0))))), e.orthonormal);
  if (e.history) check(`${what}: the objective never rises`, history.every((v, i) => i === 0 || v - history[i - 1] <= e.history));
  if (e.mean) within(`${what}: the mean`, apart(fitted.mean.data, e.mean), e.meanTol);
  if (e.residualsOf) {
    const y = of(e.residualsOf);
    const d = await fitted.diagnostics(y);
    const n = y.shape.at(-1);
    const q = Array(n).fill(0);
    y.data.forEach((v, k) => (q[k % n] += (v - d.reconstruction.data[k]) ** 2));
    within(`${what}: residuals per sample`, apart(d.qResiduals, q), e.residualsTol);
  }
  if (e.ownScores) within(`${what}: scores`, apart((await fitted.transform(x)).X, fitted.trainingScores.X), e.ownScores);
  if (e.patterns) {
    const [[I, J], [P, Q, S], { data }] = [x.shape, fitted.core.shape, fitted.featureBasis];
    let worst = 0;
    for (let i = 0; i < I; i++) for (let j = 0; j < J; j++) for (let s = 0; s < S; s++) {
      let sum = 0;
      for (let p = 0; p < P; p++) for (let q = 0; q < Q; q++) sum += fitted.factors[0].X[i * P + p] * fitted.factors[1].X[j * Q + q] * fitted.core.data[(p * Q + q) * S + s];
      worst = Math.max(worst, Math.abs(sum - data[(i * J + j) * S + s]));
    }
    within(`${what}: patterns`, worst, e.patterns);
  }
  for (const query of e.queries ?? []) {
    const y = of(query.array);
    const scores = await fitted.transform(y);
    const back = await fitted.inverseTransform(scores);
    within(`${what}: ${query.array}, ${query.samples} samples`, scores.rows === query.samples ? apart(back.data, of(query.gives ?? query.array).data) : Infinity, query.tol);
  }
  if (e.refusedQuery) {
    const { shape, error } = e.refusedQuery;
    const said = await refusal(() => fitted.transform({ data: Array(shape.reduce((a, b) => a * b)).fill(1), shape }));
    check(`${what}: ${error}`, said.startsWith(`SHAPE_MISMATCH ${error}: `), said);
    const { rows, cols } = e.refusedScores;
    const scores = await refusal(() => fitted.inverseTransform({ X: Array(rows * cols).fill(1), rows, cols }));
    check(`${what}: ${e.refusedScores.error}`, scores.startsWith(`SHAPE_MISMATCH ${e.refusedScores.error}: `), scores);
  }
  if (e.relativeError) {
    const { units, value, relTol } = e.relativeError;
    const found = [];
    for (const unit of units) found.push((await fitted.diagnostics(arrayOf(upstream.arrays[e.relativeError.array], unit))).relativeReconstructionError);
    within(what, farthest(found, found.map(() => value)), relTol);
  }
  if (e.scores) check(`${what}: scores ${e.scores.join(" x ")}`, fitted.trainingScores.rows === e.scores[0] && fitted.trainingScores.cols === e.scores[1]);
  if (e.reason) check(`${what}: ${e.reason}`, fitted.converged === e.converged && fitted.terminationReason === e.reason && fitted.warnings.length === (e.reason === "maximum-iterations" ? 1 : 0), JSON.stringify([fitted.converged, fitted.terminationReason, fitted.warnings]));
  if (e.iterations !== undefined) check(`${what}: ${e.iterations} iterations`, fitted.numIterations === e.iterations && history.length === e.iterations + 1, `${fitted.numIterations}`);
  if (e.sameWithEm) {
    const other = await fit({ missingX: "em" });
    check(what, JSON.stringify([other.factors, other.objectiveHistory, other.core]) === JSON.stringify([fitted.factors, history, fitted.core]));
  }
  if (e.missing) {
    check(`${what}: the places of the gaps`, String(fitted.missingIndices) === String(e.missing) && fitted.numMissing === e.missing.length && fitted.missingFraction === e.missing.length / x.data.length);
    const off = fitted.imputedValues.map((v, i) => v - e.imputed[i]);
    if (e.imputedTol) within(`${what}: what is in them`, apart(fitted.imputedValues, e.imputed), e.imputedTol);
    if (e.imputedNorm) within(`${what}: what is in them (length)`, Math.sqrt(square(off)), e.imputedNorm);
  }
  fitted.dispose();
}

console.log("\nThe independent calculation in NumPy and SciPy\n");
const measured = arrayOf(reference.array);
const [N, J, K] = measured.shape;
/** The array with the samples in the second mode. */
const turned = { shape: [J, N, K], data: Array.from({ length: N * J * K }, (_, at) => measured.data[(Math.floor(at / K) % N) * J * K + Math.floor(at / (N * K)) * K + (at % K)]) };
const end = { tolerance: 1e-15, maxIterations: 20000 };
const said = (options) => JSON.stringify(options).replace(/["{}]/g, "").replace(/([:,])/g, "$1 ");
for (const c of reference.parafac.optima) {
  const fitted = await pw.parafac({ ...c.options, ...end }).fit(c.turned ? turned : measured);
  within(`parafac ${said(c.options)}: the least sum of squares`, farthest([fitted.objectiveHistory.at(-1)], [c.objective]), 1e-10);
  within(`parafac ${said(c.options)}: the profiles and amounts`, Math.max(...fitted.factors.map((f, m) => apart(f.X, c.factors[m].flat()))), 1e-5);
  within(`parafac ${said(c.options)}: core consistency ${c.coreConsistency.toFixed(1)} %`, farthest([fitted.coreConsistency], [c.coreConsistency]), 1e-4);
}
for (const c of reference.parafac.paths) {
  const fitted = await pw.parafac(c.options).fit(c.turned ? turned : measured);
  // (The sum of squares of a start from singular vectors depends on their signs, which nothing fixes; that of the sweeps does not.)
  const from = c.options.initialization === "random" ? 0 : 1;
  within(`parafac ${said(c.options)}: ${c.history.length - 1} sweeps, one by one`, fitted.objectiveHistory.length === c.history.length ? farthest(fitted.objectiveHistory.slice(from), c.history.slice(from)) : Infinity, 1e-9);
}
for (const c of reference.tucker.complete) {
  for (const algorithm of ["hosvd", "hooi"]) {
    const fitted = await pw.tucker({ ...c.options, algorithm, ...end }).fit(c.turned ? turned : measured);
    within(`tucker ${said(c.options)}, ${algorithm}: the sum of squares`, farthest([fitted.objectiveHistory.at(-1)], [c[algorithm].objective]), 1e-10);
    const off = fitted.factors.map(({ X, rows, cols }, m) => {
      const own = Array.from({ length: rows * rows }, (_, k) => dot(X.slice(Math.floor(k / rows) * cols, (Math.floor(k / rows) + 1) * cols), X.slice((k % rows) * cols, ((k % rows) + 1) * cols)));
      return apart(own, c[algorithm].projectors[m].flat());
    });
    within(`tucker ${said(c.options)}, ${algorithm}: the three subspaces`, Math.max(...off), 1e-6);
  }
}
const holed = { shape: measured.shape, data: measured.data.slice() };
for (const k of reference.gaps) holed.data[k] = NaN;
for (const c of reference.parafac.gaps) {
  const fitted = await pw.parafac({ ...c.options, ...end, missingX: "em" }).fit(holed);
  within(`parafac ${said(c.options)}, ${reference.gaps.length} gaps: the least sum of squares`, farthest([fitted.objectiveHistory.at(-1)], [c.objective]), 1e-9);
  within(`parafac ${said(c.options)}, ${reference.gaps.length} gaps: what is in them`, apart(fitted.imputedValues, c.imputed), 1e-4);
}
for (const c of reference.tucker.gaps) {
  const fitted = await pw.tucker({ ...c.options, missingX: "em" }).fit(holed);
  within(`tucker ${said(c.options)}, gaps: ${c.history.length - 1} rounds`, farthest(fitted.objectiveHistory, c.history), 1e-10);
}

console.log("\nThe form of the data, and what a model gives\n");
const labels = [Array.from({ length: N }, (_, i) => `sample ${i + 1}`), Array.from({ length: J }, (_, j) => 300 + 12 * j), null];
const named = { ...measured, labels };
{
  const fitted = await pw.parafac({ numComponents: 3 }).fit(named);
  check("every mode has its matrix, with its labels", fitted.factors.length === 3 && fitted.factors.every((f, m) => f.rows === measured.shape[m] && f.cols === 3 && JSON.stringify(f.labels) === JSON.stringify(labels[m])));
  check("the amounts are the scores, and the factor of the samples", JSON.stringify(fitted.trainingScores) === JSON.stringify(fitted.factors[0]));
  check("the array it describes, and that of new samples, have shape and labels", await fitted.reconstruct().then(({ shape, labels: own }) => String(shape) === String(measured.shape) && JSON.stringify(own) === JSON.stringify(labels)));
  const two = { data: measured.data.slice(J * K, 3 * J * K), shape: [2, J, K], labels: [["sample 2", "sample 3"], null, null] };
  const scores = await fitted.transform(two);
  within("new samples score as they did in the fit", apart(scores.X, fitted.trainingScores.X.slice(3, 9)), 1e-10);
  check("... under their own labels", String(scores.labels) === "sample 2,sample 3" && String((await fitted.inverseTransform(scores)).labels[0]) === "sample 2,sample 3");
  const d = await fitted.diagnostics(two);
  within("diagnostics(): residuals and relative error of one another", Math.abs(Math.sqrt(square(two.data) && d.qResiduals.reduce((a, b) => a + b, 0) / square(two.data)) - d.relativeReconstructionError), 1e-12);
  const rows = await fitted.inverseTransform([[1, 0, 0]]);
  const { data, shape } = fitted.featureBasis;
  within("the pattern of a component is the array of one unit of it", String(shape) === String([3, J, K]) ? apart(rows.data, data.slice(0, J * K)) : Infinity, 1e-15);
  within("... and the outer product of its profiles", apart(rows.data, Float64Array.from({ length: J * K }, (_, k) => fitted.factors[1].X[Math.floor(k / K) * 3] * fitted.factors[2].X[(k % K) * 3])), 1e-12);
  const other = await refusal(() => fitted.transform({ ...two, labels: [null, labels[1].map((v) => v + 1), null] }));
  check("new samples at other wavelengths are refused", /^AXIS_MISMATCH: .*entry 1 of mode 2 is 301, but 300 /.test(other), other);
  const holes = await refusal(() => fitted.transform({ data: two.data.map((v, i) => (i === 17 ? NaN : v)), shape: two.shape }));
  check("new samples with a gap are refused, by place", /^NON_FINITE patworks:multiway:TensorShape: .*first at place 1, 2, 7 .*New samples must be complete/.test(holes), holes);
  check("describe()", JSON.stringify(fitted.describe()) === JSON.stringify({ op: "PARAFAC", version: 1, numComponents: 3, sampleMode: 1, center: false, modeSizes: measured.shape }), JSON.stringify(fitted.describe()));
  fitted.dispose();
  const gone = await refusal(() => fitted.transform(two));
  check("after dispose() the numbers stay, and the methods say so", gone.startsWith("STALE_HANDLE: ") && fitted.factors[0].X.length === 3 * N, gone);

  const nested = Array.from({ length: N }, (_, i) => Array.from({ length: J }, (_, j) => measured.data.slice((i * J + j) * K, (i * J + j + 1) * K)));
  const own = await pw.tucker({ ranks: [2, 2, 2] }).fit(nested);
  const flat = await pw.tucker({ ranks: [2, 2, 2] }).fit(named);
  check("nested lists are the same array", JSON.stringify([own.core, own.trainingScores.X]) === JSON.stringify([flat.core, flat.trainingScores.X]));
  check("the same object goes into multiwayPCA()", (await pw.multiwayPCA({ numComponents: 2 }).fit(named).then((m) => m.transform(named))) !== undefined);
}
{
  const fit = (options) => pw.parafac({ numComponents: 2, initialization: "random", ...options }).fit(measured).then((m) => JSON.stringify(m.objectiveHistory));
  const [a, b, c] = [await fit({ seed: 1 }), await fit({ seed: 1 }), await fit({ seed: 2 })];
  check("a random start repeats with its seed, and another seed is another start", a === b && a !== c);
}

console.log("\nWhat is refused\n");
const refused = async (what, run, pattern) => {
  const text = await refusal(run);
  check(what, pattern.test(text), text);
};
const at = (options, data = measured) => () => pw.parafac({ numComponents: 2, ...options }).fit(data);
await refused("a misspelt option", () => pw.parafac({ components: 2 }), /^INVALID_OPTION: "components" is not an option of parafac\(\)/);
await refused("half a component", () => pw.parafac({ numComponents: 1.5 }), /^INVALID_OPTION: numComponents of parafac\(\)/);
await refused("a start it does not have", () => pw.parafac({ initialization: "nndsvd" }), /^INVALID_OPTION: initialization of parafac\(\)/);
await refused("a seed below 0", () => pw.parafac({ seed: -1 }), /^INVALID_OPTION: seed of parafac\(\)/);
await refused("ranks that are one number", () => pw.tucker({ ranks: 2 }), /^INVALID_OPTION: ranks of tucker\(\)/);
await refused("a mode that is not there", at({ sampleMode: 4 }), /^\w+ patworks:multiway:\w+: /);
await refused("more components than the array has", at({ numComponents: 1000 }), /^\w+ patworks:multiway:\w+: /);
await refused("too few numbers for the shape", at({}, { data: [1, 2, 3], shape: [2, 2, 2] }), /^SHAPE_MISMATCH patworks:arguments:Size: .*needs 8 values; it has 3/);
await refused("null for a number", at({}, { data: [1, 2, 3, null, 5, 6, 7, 8], shape: [2, 2, 2] }), /patworks:multiway:InvalidTensor: .*NaN, not null/);
await refused("... by multiwayPCA() too", () => pw.multiwayPCA({ numComponents: 1 }).fit({ data: [1, 2, 3, null, 5, 6, 7, 8], shape: [2, 2, 2] }), /patworks:multiway:InvalidTensor: /);
await refused("a table", at({}, { data: [1, 2, 3, 4], shape: [2, 2] }), /^SHAPE_MISMATCH patworks:multiway:TensorShape: /);
await refused("a gap, with what to do", at({}, holed), /^NON_FINITE patworks:multiway:TensorShape: .*Set missingX: "em"/);
await refused("Infinity, also with missingX em", at({ missingX: "em" }, { ...measured, data: measured.data.map((v, i) => (i === 0 ? Infinity : v)) }), /^NON_FINITE patworks:multiway:TensorShape: 1 of the|^NON_FINITE patworks:multiway:TensorShape: parafac\(\)\.fit\(\): 1 of the \d+ values are not finite, the first at place 1, 1, 1/);
await refused("labels for two of three modes", at({}, { ...measured, labels: [null, null] }), /^SHAPE_MISMATCH: .*one entry per dimension/);
await refused("too few labels", at({}, { ...measured, labels: [["a"], null, null] }), /^SHAPE_MISMATCH: .*mode 1 has 12 entries, but 1 labels/);
await refused("labels of mixed kinds", at({}, { ...measured, labels: [null, null, Array.from({ length: K }, (_, k) => (k ? k : "a"))] }), /^INVALID_OPTION: .*labels of mode 3/);

const small = new pw.Dataset({ name: "small", axis: Float64Array.from({ length: 24 }, (_, j) => j), axisName: "variable", axisUnit: "index", X: Float64Array.from({ length: 10 * 24 }, (_, i) => Math.sin(i * 1.7) + (i % 7)), y: Float64Array.from({ length: 10 }, (_, i) => i), ids: Array.from({ length: 10 }, (_, i) => `r${i}`), roles: Array(10).fill("calibration"), sourceRows: Array.from({ length: 10 }, (_, i) => i) });
const folded = (d) => ({ data: d.X, shape: [d.rows, 6, 4] });
await called("parafac()", (d) => pw.parafac({ numComponents: 2 }).fit(folded(d)), { data: small, keeps: true });
await called("tucker()", (d) => pw.tucker({ ranks: [2, 2, 2], algorithm: "hooi" }).fit(folded(d)), { data: small, keeps: true });

finish();
