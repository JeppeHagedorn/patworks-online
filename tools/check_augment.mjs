#!/usr/bin/env node
// Augmentation, MultiwayPCA, design of experiments and FeatureSchema through
// the public API (web/patworks.js) on the built WebAssembly modules:
//
// 1. every PATworks case of crates/patworks-core/tests/fixtures/augment_patworks.json
//    (tools/extract_augment_fixtures.py: the cases of RandomStateTest,
//    AugmentationTest, MultiwayExpansionTest, FeatureSchemaHandoffExpansionTest,
//    the DOE tests and ASCATest), with PATworks' tolerances and error ids;
// 2. the independent NumPy/SciPy reference augment_reference.json
//    (tools/make_augment_reference.py): the stream against NumPy's legacy
//    RandomState, every augmenter and padding mode, MultiwayPCA in three
//    sample modes, model matrices, OLS response surfaces with t intervals,
//    design diagnostics, desirability and ASCA;
// 3. the API's own contract (augment() ids, roles, groups and provenance;
//    option checks; FeatureSchema on beer) and timings (beer, and a
//    786 x 2729 matrix: the glucose study's size).
//
//   node tools/check_augment.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const P = JSON.parse(readFileSync(fixtures + "augment_patworks.json", "utf8"));
const R = JSON.parse(readFileSync(fixtures + "augment_reference.json", "utf8"));
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const A = pw.augmentation;

let failures = 0;
let checks = 0;
const check = (what, ok, detail = "") => {
  checks++;
  if (!ok) failures++;
  if (!ok || process.env.VERBOSE) console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}`);
const num = (v) => (v === null ? NaN : v);
const flat = (value) => (Array.isArray(value) ? value.flat(Infinity).map(num) : ArrayBuffer.isView(value) ? Array.from(value) : [num(value)]);
const shape = (m) => [m.length, Array.isArray(m[0]) ? m[0].length : 1];
const mat = (rows) => {
  const [r, c] = shape(rows);
  return { X: Float64Array.from(flat(rows)), rows: r, cols: c };
};
/** Largest |a - e| (NaN must match NaN), Infinity when the lengths differ. */
const worst = (actual, expected) => {
  const a = flat(actual);
  const e = flat(expected);
  if (a.length !== e.length) return Infinity;
  let w = 0;
  for (let k = 0; k < e.length; k++) {
    if (Number.isNaN(e[k]) || Number.isNaN(a[k])) {
      if (Number.isNaN(e[k]) !== Number.isNaN(a[k])) return Infinity;
      continue;
    }
    w = Math.max(w, Math.abs(a[k] - e[k]));
  }
  return w;
};
/** Largest |a - e| / max(1, |e|). */
const worstRel = (actual, expected) => {
  const a = flat(actual);
  const e = flat(expected);
  if (a.length !== e.length) return Infinity;
  let w = 0;
  for (let k = 0; k < e.length; k++) w = Math.max(w, Math.abs(a[k] - e[k]) / Math.max(1, Math.abs(e[k])));
  return w;
};
const close = (what, actual, expected, tol) => {
  const w = worst(actual, expected);
  check(`${what} (worst ${w.toExponential(1)}, AbsTol ${tol})`, w <= tol, `worst |difference| ${w}`);
  return w;
};
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
const hasId = (error, id) => error?.details?.id === id || error?.message?.includes(`(${id})`);
const fails = async (what, run, id) => {
  const r = await outcome(run);
  check(`${what}: ${id}`, r.error && hasId(r.error, id), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
};
const minOf = (v) => v.reduce((a, b) => Math.min(a, b), Infinity);
const maxOf = (v) => v.reduce((a, b) => Math.max(a, b), -Infinity);
const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
const sd = (v) => {
  const m = mean(v);
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
};
const sameState = (a, b) => a.generator === b.generator && a.spare === b.spare && a.state.length === b.state.length && a.state.every((v, k) => v === b.state[k]);
const factory = { AddNoise: A.addNoise, BaselineShift: A.baselineShift, SpectrumScale: A.spectrumScale, ScatterShift: A.scatterShift, IndexShift: A.indexShift, FractionalShift: A.fractionalShift, GaussianBroadening: A.gaussianBroadening };
const schemaOf = (spec) => {
  const s = typeof spec === "string" ? P.doe.schemas[spec] : spec;
  const options = {};
  for (const key of ["types", "bounds", "levels", "units", "mixtureGroups"]) if (s[key] !== undefined) options[key] = s[key];
  return pw.doe.factorSchema(s.names, options);
};

console.log(`PATworks ${P.patworksCommit}; reference NumPy ${R.numpy}, SciPy ${R.scipy}`);

// ================================================================ 1. PATworks
section("1. PATworks' tests: RandomStateTest");
{
  const c = P.randomState;
  {
    const [s1, s2, s3] = c.reproducible.seeds.map((s) => A.randomState(s));
    const draw = async (s) => [...(await s.uniform(0, 1, c.reproducible.count)), ...(await s.normal(0, 1, c.reproducible.count))];
    const [a, b, d] = [await draw(s1), await draw(s2), await draw(s3)];
    check("same seed reproduces, other seed differs", worst(a, b) === 0 && worst(a, d) > 0);
  }
  {
    const s = A.randomState(c.shapes.seed);
    const counts = [];
    for (const [kind, a, b, n] of c.shapes.draws) counts.push((await (kind === "exponential" ? s.exponential(a, n) : s[kind](a, b, n))).length);
    check("draw counts follow the shapes", counts.every((n, k) => n === c.shapes.draws[k][3]), counts.join(","));
  }
  {
    const u = c.uniform;
    const v = await A.randomState(u.seed).uniform(u.low, u.high, u.count);
    check("uniform stays in [low, high) with mean 1.5", minOf(v) >= u.low && maxOf(v) < u.high && Math.abs(mean(v) - u.mean) <= u.absTol);
  }
  {
    const m = c.moments;
    const s = A.randomState(m.seed);
    const normal = Array.from(await s.normal(m.location, m.scale, m.n));
    const exponential = Array.from(await s.exponential(m.exponentialScale, m.n));
    check("normal mean and SD", Math.abs(mean(normal) - m.location) <= m.meanAbsTol && Math.abs(sd(normal) - m.scale) <= m.stdRelTol * m.scale, `${mean(normal)} ${sd(normal)}`);
    check("exponential positive with mean 1.5", minOf(exponential) > 0 && Math.abs(mean(exponential) - m.exponentialScale) <= m.exponentialAbsTol);
  }
  {
    const m = c.poissonMoments;
    const s = A.randomState(m.seed);
    for (const rate of m.rates) {
      const counts = Array.from(await s.poisson(new Float64Array(m.n).fill(rate)));
      const v = sd(counts) ** 2;
      check(`Poisson rate ${rate}: integers, mean and variance`, counts.every((x) => Number.isInteger(x) && x >= 0) && Math.abs(mean(counts) - rate) <= 5 * Math.sqrt(rate / m.n) && Math.abs(v - rate) <= m.varRelTol * rate, `${mean(counts)} ${v}`);
    }
  }
  {
    const counts = await A.randomState(c.poissonShape.seed).poisson(c.poissonShape.ratesColumnMajor);
    check("Poisson keeps the rates' count, rate 0 gives 0", counts.length === 6 && counts[0] === 0);
  }
  {
    const s = A.randomState(c.integers.seed);
    const v = new Set(await s.randint(c.integers.low, c.integers.high, c.integers.count));
    const picks = new Set(await s.choice(c.integers.choices, c.integers.choiceCount));
    check("integers cover the inclusive range; choice both values", [...v].sort((a, b) => a - b).join() === c.integers.values.join() && picks.size === 2);
  }
  {
    const s = A.randomState(c.singleton.seed);
    const before = s.getState();
    const v = await s.randint(c.singleton.low, c.singleton.high, c.singleton.count);
    check("a singleton integer range draws nothing", v.every((x) => x === 5) && sameState(s.getState(), before));
    const z = await s.poisson(new Float64Array(c.zeroRates.count));
    check("zero Poisson rates draw nothing", z.every((x) => x === 0) && sameState(s.getState(), before));
  }
  {
    const r = c.roundTrip;
    const s = A.randomState(r.seed);
    await s.normal(0, 1, r.warmup);
    const checkpoint = s.getState();
    const expected = [...(await s.uniform(-1, 3, r.count)), ...(await s.normal(0, 1, r.count))];
    s.setState(checkpoint);
    const actual = [...(await s.uniform(-1, 3, r.count)), ...(await s.normal(0, 1, r.count))];
    check('state round trip continues exactly; generator "mt19937ar"', worst(actual, expected) === 0 && checkpoint.generator === "mt19937ar");
  }
  {
    const s = A.randomState(c.independentState.seed);
    const before = s.getState();
    await s.uniform(0, 1, 2);
    check("an exported state is an independent value", !sameState(s.getState(), before));
  }
  {
    const r = c.rejects;
    const s = A.randomState(r.seed);
    const before = s.getState();
    for (const [kind, a, b, id] of r.errors) await fails(`${kind}(${a}, ${b})`, () => s[kind](a, b, 1), id);
    await fails("setState({ generator: twister })", () => s.setState({ generator: "twister" }), r.stateError);
    check("refused calls do not advance the stream", sameState(s.getState(), before));
  }
  {
    const r = c.savedStream;
    const s = A.randomState(r.seed);
    await s.normal(0, 1, r.warmup);
    const saved = s.getState();
    const p1 = await s.poisson(r.ratesColumnMajor);
    const i1 = await s.randint(r.low, r.high, r.count);
    const restored = A.randomState(0);
    restored.setState(saved);
    const p2 = await restored.poisson(r.ratesColumnMajor);
    const i2 = await restored.randint(r.low, r.high, r.count);
    check("a saved stream continues exact mixed draws", worst(p1, p2) === 0 && worst(i1, i2) === 0 && sameState(restored.getState(), s.getState()));
  }
}

section("1. PATworks' tests: AugmentationTest");
{
  const c = P.augmentation;
  {
    const X = mat(c.reproducible.X);
    for (const [op, options] of c.reproducible.augmenters) {
      const first = await factory[op]({ ...options, seed: c.reproducible.seed }).fitTransform(X);
      const second = await factory[op]({ ...options, seed: c.reproducible.seed }).fitTransform(X);
      const other = await factory[op]({ ...options, seed: c.reproducible.otherSeed }).fitTransform(X);
      check(`${op} ${JSON.stringify(options)}: shape, finite, reproducible, seed-dependent`, first.rows === X.rows && first.cols === X.cols && first.X.every(Number.isFinite) && worst(first.X, second.X) === 0 && worst(first.X, other.X) > 0);
    }
  }
  {
    const r = c.ranges;
    const X = { X: Float64Array.from({ length: r.rows * r.cols }, (_, k) => (k % r.cols) + 1), rows: r.rows, cols: r.cols };
    const shifted = await A.baselineShift({ scale: r.baseline, seed: r.seed }).fitTransform(X);
    let spread = 0;
    const offsets = [];
    for (let i = 0; i < r.rows; i++) {
      const row = Array.from({ length: r.cols }, (_, j) => shifted.X[i * r.cols + j] - X.X[i * r.cols + j]);
      spread = Math.max(spread, maxOf(row) - minOf(row));
      offsets.push(row[0]);
    }
    check("BaselineShift: one offset per row, in [0, 0.5)", spread <= r.absTol && minOf(offsets) >= 0 && maxOf(offsets) < r.baseline);
    const scaled = await A.spectrumScale({ scale: r.scale, seed: r.seed }).fitTransform(X);
    const ratios = Array.from({ length: r.rows }, (_, i) => scaled.X[i * r.cols] / X.X[i * r.cols]);
    check("SpectrumScale: ratios in [0.9, 1.1)", minOf(ratios) >= 1 - r.scale && maxOf(ratios) < 1 + r.scale);
  }
  {
    const g = c.gaussianSpread;
    const out = await A.addNoise({ scale: g.scale, seed: g.seed }).fitTransform({ X: new Float64Array(g.rows * g.cols), rows: g.rows, cols: g.cols });
    const v = Array.from(out.X);
    check("Gaussian noise: mean 0 and SD 0.3", Math.abs(mean(v)) <= g.meanAbsTol && Math.abs(sd(v) - g.scale) <= g.stdRelTol * g.scale, `${mean(v)} ${sd(v)}`);
  }
  {
    const g = c.poissonShot;
    const X = { X: new Float64Array(g.rows * g.cols).fill(g.value), rows: g.rows, cols: g.cols };
    const out = await A.addNoise({ distribution: "poisson", scale: g.scale, seed: g.seed }).fitTransform(X);
    const noise = Array.from(out.X, (v) => v - g.value);
    check("Poisson noise: zero mean, SD Scale*sqrt(X), at least -Scale*X", Math.abs(mean(noise)) <= g.meanAbsTol && Math.abs(sd(noise) - g.std) <= g.stdRelTol * g.std && minOf(noise) >= g.min);
  }
  const ones = (r, c) => ({ X: new Float64Array(r * c).fill(1), rows: r, cols: c });
  {
    const f = c.fitDrawsNothing;
    const fitted = await A.addNoise({ scale: f.scale, seed: f.seed }).fit(ones(2, 5));
    check("fitting draws nothing", sameState(fitted.getRandomState(), A.randomState(f.seed).getState()));
  }
  {
    const f = c.refitRestarts;
    const template = A.addNoise({ scale: f.scale, seed: f.seed });
    const fitted = await template.fit(ones(2, 5));
    const first = await fitted.transform(ones(2, 5));
    await fitted.transform(ones(3, 5));
    const repeated = await (await template.fit(ones(2, 5))).transform(ones(2, 5));
    check("refitting an integer seed restarts the stream", worst(repeated.X, first.X) <= f.absTol);
  }
  {
    const f = c.suppliedHandle;
    const shared = A.randomState(f.seed);
    await shared.normal(0, 1, f.warmup);
    const before = shared.getState();
    const fitted = await A.baselineShift({ scale: 1, seed: shared }).fit(ones(2, 5));
    const atFit = fitted.getRandomState();
    await fitted.transform(ones(2, 5));
    check("a supplied stream is used without resetting, and advances", sameState(atFit, before) && sameState(fitted.getRandomState(), shared.getState()) && !sameState(shared.getState(), before));
  }
  {
    const fitted = await A.baselineShift({ scale: 1, seed: c.copiesShare.seed }).fit(ones(2, 5));
    const copied = fitted;
    await copied.transform(ones(2, 5));
    const expected = A.randomState(c.copiesShare.seed);
    await expected.uniform(0, 1, 2);
    check("copies of a fitted augmenter share the stream", sameState(fitted.getRandomState(), expected.getState()));
  }
  {
    A.seedGlobalRandomState(c.globalReseed.seed);
    const fitted = await A.baselineShift({ scale: 1 }).fit(ones(2, 5));
    const first = await fitted.transform(ones(2, 5));
    A.seedGlobalRandomState(c.globalReseed.seed);
    const repeated = await fitted.transform(ones(2, 5));
    check("seedGlobalRandomState resets fitted augmenters in place", worst(repeated.X, first.X) <= c.globalReseed.absTol);
  }
  {
    A.seedGlobalRandomState(c.globalShared.seed);
    const zeros = { X: new Float64Array(3), rows: 1, cols: 3 };
    const first = await A.baselineShift({ scale: 1 }).fit(zeros);
    const second = await A.baselineShift({ scale: 1 }).fit(zeros);
    const r1 = await first.transform(zeros);
    const r2 = await second.transform(zeros);
    const draws = await A.randomState(c.globalShared.seed).uniform(0, 1, 2);
    check("seed-less augmenters share one global sequence", worst(r1.X, [draws[0], draws[0], draws[0]]) <= c.globalShared.absTol && worst(r2.X, [draws[1], draws[1], draws[1]]) <= c.globalShared.absTol && sameState(first.getRandomState(), second.getRandomState()));
  }
  for (const mode of c.zeroFractional.modes) {
    const out = await A.fractionalShift({ paddingMode: mode, padValue: c.zeroFractional.padValue, seed: 1 }).fitTransform(mat([c.zeroFractional.x]));
    close(`FractionalShift shift 0 is identity (${mode})`, out.X, c.zeroFractional.x, c.zeroFractional.absTol);
  }
  {
    const out = await A.indexShift({ paddingMode: "constant", padValue: c.indexZeros.padValue, seed: 1 }).fitTransform(mat([c.indexZeros.x]));
    check("IndexShift constant mode keeps genuine zeros", worst(out.X, c.indexZeros.x) === 0);
    const mirror = await A.indexShift({ paddingMode: "mirror", seed: 42 }).fitTransform(mat(c.indexMirror.X));
    check("IndexShift mirror shift 0 is identity", worst(mirror.X, c.indexMirror.X) === 0);
  }
  {
    const z = c.zeroSigma;
    const fitted = await A.gaussianBroadening({ sigma: 0, seed: z.seed }).fit(ones(2, 5));
    const out = await fitted.transform(mat(z.X));
    const expected = A.randomState(z.seed);
    await expected.uniform(0, 0, z.draws);
    check("GaussianBroadening sigma 0: identity, one draw per row", worst(out.X, z.X) === 0 && sameState(fitted.getRandomState(), expected.getState()));
    const t = await A.gaussianBroadening({ truncate: 0, seed: 42 }).fitTransform(mat(c.zeroTruncate.X));
    close("GaussianBroadening truncate 0 is identity", t.X, c.zeroTruncate.X, c.zeroTruncate.absTol);
  }
  {
    const fitted = await A.addNoise({ distribution: "poisson", seed: 42 }).fit(ones(1, 3));
    const before = fitted.getRandomState();
    await fails("Poisson noise of negative spectra", () => fitted.transform(mat([c.poissonNegative.x])), c.poissonNegative.error);
    check("... refused before drawing", sameState(fitted.getRandomState(), before));
  }
  {
    // The pipeline case: BaselineShift then SpectrumScale, each drawn once (here through augment()).
    const X = mat(c.chain.X);
    const first = A.baselineShift({ scale: 0.2, seed: 1 });
    const second = A.spectrumScale({ scale: 0.1, seed: 2 });
    const middle = await first.fitTransform(X);
    const expected = await second.fitTransform(middle);
    const d = new pw.Dataset({ name: "chain", axis: Float64Array.from([1, 2, 3, 4]), axisName: "v", axisUnit: "", responseName: "y", responseUnit: "", X: X.X, y: new Float64Array(3), ids: ["a", "b", "c"], roles: Array(3).fill("calibration"), sourceRows: [0, 1, 2] });
    const actual = await A.augment(d, [first, second], { keepOriginal: false });
    close("two augmenters in sequence draw once each (augment)", actual.X, expected.X, c.chain.absTol);
  }
  await fails('seed "seed"', () => A.addNoise({ seed: "seed" }), c.badSeed.error);
}

section("1. PATworks' tests: MultiwayExpansionTest");
{
  const c = P.multiway;
  for (const m of c.modes) {
    const fitted = await pw.multiwayPCA({ numComponents: 2, sampleMode: m.sampleMode }).fit({ data: m.data, shape: m.shape });
    const scores = await fitted.transform({ data: m.data, shape: m.shape });
    const L = fitted.loadings;
    const projection = [];
    for (let i = 0; i < scores.rows; i++) for (let j = 0; j < L.rows; j++) projection.push(scores.X[i * 2] * L.X[j * 2] + scores.X[i * 2 + 1] * L.X[j * 2 + 1]);
    close(`sample mode ${m.sampleMode}: scores x loadings' = the unfolded PCA's`, projection, m.projection, c.fitTol.projection);
    close(`sample mode ${m.sampleMode}: explained variance`, fitted.explainedVariance, m.explainedVariance, c.fitTol.explainedVariance);
    const rebuilt = await fitted.inverseTransform(scores);
    check(`sample mode ${m.sampleMode}: reconstruction has the array's shape`, rebuilt.shape.join() === m.shape.join());
    // unfold(reconstruction) against the unfolded PCA's reconstruction: compare in array order.
    const again = await fitted.transform(rebuilt);
    close(`sample mode ${m.sampleMode}: inverse folding restores axis order`, (await fitted.inverseTransform(again)).data, rebuilt.data, c.inverseTol);
    const unfoldedRebuilt = [];
    {
      // The array of the expected reconstruction in C order, through the fitted model's own unfolding check.
      const back = await fitted.diagnostics({ data: m.data, shape: m.shape });
      unfoldedRebuilt.push(...back.reconstruction.data);
    }
    close(`sample mode ${m.sampleMode}: diagnostics reconstruction = inverseTransform`, unfoldedRebuilt, rebuilt.data, 1e-12);
    fitted.dispose();
  }
  {
    const m = c.modes.find((x) => x.sampleMode === 3);
    const fitted = await pw.multiwayPCA({ numComponents: 2, sampleMode: 3 }).fit({ data: m.data, shape: m.shape });
    const scores = await fitted.transform({ data: c.oneBatch.data, shape: c.oneBatch.shape });
    const rebuilt = await fitted.inverseTransform(scores);
    check("one new batch: scores 1 x 2, reconstruction of its shape", scores.rows === 1 && scores.cols === 2 && rebuilt.shape.slice(0, 2).join() === c.oneBatch.shape.join() && rebuilt.data.length === 12);
    close("one new batch: the mean of the unfolded calibration", fitted.mean, m.mean, c.oneBatch.absTol);
    await fails("a changed non-sample dimension", () => fitted.transform({ data: new Float64Array(30).fill(1), shape: c.shapeMismatch.shape }), c.shapeMismatch.error);
  }
  {
    const m = c.modes.find((x) => x.sampleMode === 1);
    const fitted = await pw.multiwayPCA({ numComponents: 2 }).fit({ data: m.data, shape: m.shape });
    check("samples are in mode 1 by default", fitted.sampleMode === 1);
    close("default mode: the unfolded mean", fitted.mean, m.mean, c.defaultMode.absTol);
  }
}

section("1. PATworks' tests: FeatureSchemaHandoffExpansionTest");
for (const c of P.featureSchema.cases) {
  const template = pw.featureSchema({ alignment: c.alignment, axisTolerance: c.axisTolerance ?? 0 });
  const fit = await outcome(() => template.fit(mat(c.fit), { metadata: c.fitMetadata }));
  if (c.fitError) {
    check(`${c.name}: ${c.fitError}`, hasId(fit.error, c.fitError), fit.error?.message ?? "no error");
    continue;
  }
  const run = await outcome(() => fit.value.transform(mat(c.x), { metadata: c.metadata }));
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(run.error, c.error), run.error ? `${run.error.code}: ${run.error.message}` : "no error");
    continue;
  }
  check(c.name, !run.error && worst(run.value.X, c.expected) === 0, run.error?.message);
  if (c.namesOut) check(`${c.name}: feature names out`, fit.value.featureNamesOut().join() === c.namesOut.join());
  if (c.propagated) {
    const m = fit.value.transformMetadata(c.metadata);
    check(`${c.name}: metadata in calibration order`, JSON.stringify(m) === JSON.stringify(c.propagated), JSON.stringify(m));
  }
}

section("1. PATworks' tests: FactorSchema, response surfaces, desirability, ASCA, joinSpectra, run sheets");
for (const c of P.doe.factorSchema) {
  const made = await outcome(() => schemaOf(c.schema));
  if (c.schemaError) {
    check(`${c.name}: ${c.schemaError}`, hasId(made.error, c.schemaError), made.error?.message ?? "no error");
    continue;
  }
  const s = made.value;
  if (c.decode) {
    const r = await outcome(() => s.decode(c.decode));
    check(`${c.name}: ${c.error}`, hasId(r.error, c.error), r.error?.message ?? "no error");
    continue;
  }
  const r = await outcome(() => s.encode(c.physical));
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(r.error, c.error), r.error?.message ?? "no error");
    continue;
  }
  if (r.error) {
    check(c.name, false, r.error.message);
    continue;
  }
  if (c.coded) close(`${c.name}: coded`, r.value.map((row) => s.names.map((n) => row[n])), c.coded, c.absTol);
  if (c.units) check(`${c.name}: units`, s.units.join("|") === c.units.join("|"));
  const back = s.decode(r.value);
  const physical = s.names.map((n) => c.physical[n]);
  const restored = s.names.map((n) => back.map((row) => row[n]));
  const numeric = physical.every((col) => col.every((v) => typeof v === "number"));
  check(`${c.name}: decode(encode(x)) = x`, numeric ? worst(restored, physical) <= (c.roundTripAbsTol ?? 1e-14) : JSON.stringify(restored) === JSON.stringify(physical), JSON.stringify(restored));
}
for (const c of P.doe.surface) {
  const s = schemaOf(c.schema);
  if (c.kind === "modelMatrix") {
    const { matrix, info } = await pw.doe.modelMatrix(s, c.runs, { model: c.model });
    if (c.expected) close(`${c.name}`, matrix.X, c.expected, c.absTol);
    if (c.termNames) check(`${c.name}: term names`, info.termNames.join() === c.termNames.join(), info.termNames.join());
    if (c.basisNames) check(`${c.name}: basis names`, info.basisNames.join() === c.basisNames.join(), info.basisNames.join());
    if (c.dropped) check(`${c.name}: ${c.cols} columns, rank ${c.rank}, ${c.dropped} left out`, matrix.cols === c.cols && (await pw.doe.diagnostics({ schema: s, physicalRuns: c.runs, model: c.model })).rank === c.rank && info.droppedMixtureFactors.join() === c.dropped.join());
  } else if (c.kind === "fit") {
    const model = await pw.doe.fitResponseSurface(s, c.runs, c.y, { model: c.model });
    const p = await model.predict(c.runs);
    close(`${c.name}: coefficients`, model.coefficients.X, c.coefficients, c.absTol);
    close(`${c.name}: predictions`, p.prediction.X, c.y, c.absTol);
    close(`${c.name}: residuals`, model.residuals.X, new Array(c.y.length).fill(0), c.absTol);
    check(`${c.name}: DFE ${c.dfe}, limits bracket, uncertainty defined`, model.dfe === c.dfe && p.details.uncertaintyDefined && p.lower.X.every((v, k) => v <= p.prediction.X[k] + 1e-12) && p.upper.X.every((v, k) => v >= p.prediction.X[k] - 1e-12));
  } else if (c.kind === "interval") {
    const model = await pw.doe.fitResponseSurface(s, c.runs, c.y);
    const mean = await model.predict(c.at, { confidence: 0.95, interval: "mean" });
    const pred = await model.predict(c.at, { confidence: 0.95, interval: "prediction" });
    close(`${c.name}: prediction`, mean.prediction.X, [c.prediction], 1e-12);
    close(`${c.name}: mean interval`, [mean.lower.X[0], mean.upper.X[0]], [c.prediction - c.halfWidth, c.prediction + c.halfWidth], c.absTol);
    check(`${c.name}: the prediction interval is wider`, pred.lower.X[0] < mean.lower.X[0] && pred.upper.X[0] > mean.upper.X[0]);
  } else if (c.kind === "diagnostics") {
    const d = await pw.doe.diagnostics({ schema: s, physicalRuns: c.runs, model: c.model }, { predictionRuns: c.at });
    check(`${c.name}: rank ${c.rank} of ${c.numTerms} terms, no aliases`, d.rank === c.rank && d.numTerms === c.numTerms && d.aliasDirections.cols === 0);
    close(`${c.name}: prediction variance`, d.predictionVariance, [c.predictionVariance], c.absTol);
  } else if (c.kind === "fitError") {
    await fails(c.name, () => pw.doe.fitResponseSurface(s, c.runs, c.y, { model: c.model }), c.error);
  } else if (c.kind === "saturated") {
    const model = await pw.doe.fitResponseSurface(s, c.runs, c.y);
    const p = await model.predict(c.at);
    check(`${c.name}: prediction ${c.prediction}, no limits, uncertainty undefined`, Math.abs(p.prediction.X[0] - c.prediction) <= c.absTol && Number.isNaN(p.lower.X[0]) && Number.isNaN(p.upper.X[0]) && !p.details.uncertaintyDefined);
  }
}
for (const c of P.doe.desirability) {
  const r = await outcome(() => pw.doe.desirability(c.prediction, c.options));
  if (c.error) {
    check(`desirability, ${c.name}: ${c.error}`, hasId(r.error, c.error), r.error?.message ?? "no error");
    continue;
  }
  close(`desirability, ${c.name}: overall`, r.value.overall, c.overall, c.absTol);
  close(`desirability, ${c.name}: individual`, r.value.info.individual.X, c.individual, c.absTol);
}
for (const c of P.doe.optimize) {
  const s = schemaOf(c.schema);
  const model = await pw.doe.fitResponseSurface(s, c.runs, c.y);
  const options = { ...c.options, ...(c.constraintMax !== undefined ? { constraint: (rows) => rows.map((r) => r.Dose <= c.constraintMax) } : {}) };
  const r = await outcome(() => pw.doe.optimizeCandidates(model, c.runs, options));
  if (c.error) {
    check(`optimizeCandidates, ${c.name}: ${c.error}`, hasId(r.error, c.error), r.error?.message ?? "no error");
    continue;
  }
  check(`optimizeCandidates, ${c.name}: selected ${c.selected}`, r.value.selectedIndices.join() === c.selected.join() && r.value.globalOptimumCertified === false, r.value.selectedIndices.join());
  if (c.desirability) close(`optimizeCandidates, ${c.name}: desirability`, r.value.desirability, c.desirability, c.absTol);
}
for (const c of P.doe.asca) {
  const r = await outcome(() => pw.doe.asca(mat(c.X), c.design, c.options));
  if (c.error) {
    check(`asca, ${c.name}: ${c.error}`, hasId(r.error, c.error), r.error?.message ?? "no error");
    continue;
  }
  const a = r.value;
  if (c.sumSquares) {
    close(`asca, ${c.name}: sums of squares`, a.summary.map((e) => e.sumSquares), c.sumSquares, c.absTol);
    check(`asca, ${c.name}: DF and components`, a.summary.map((e) => e.df).join() === c.df.join() && a.summary.map((e) => e.numComponents).join() === c.numComponents.join());
    const e3 = a.effects[2];
    const approx = [];
    for (let i = 0; i < e3.scores.rows; i++) for (let j = 0; j < e3.loadings.rows; j++) approx.push(e3.scores.X[i] * e3.loadings.X[j]);
    close(`asca, ${c.name}: interaction scores x loadings' = its matrix`, approx, e3.matrix.X, c.absTol);
    const X = mat(c.X);
    const sum = Array.from(X.X, (_, k) => a.effects.reduce((s, e) => s + e.matrix.X[k], 0) * a.scale[k % X.cols] + a.grandMean[k % X.cols]);
    close(`asca, ${c.name}: effects rebuild X`, sum, X.X, c.absTol);
    close(`asca, ${c.name}: fractions sum to 1`, [a.summary.reduce((s, e) => s + e.fractionOfTotal, 0)], [1], c.absTol);
  }
  if (c.scale2 !== undefined) {
    const X = mat(c.X);
    const lhs = Array.from(X.X, (_, k) => a.effects[0].matrix.X[k] + a.effects[1].matrix.X[k]);
    const rhs = Array.from(X.X, (v, k) => (v - a.grandMean[k % X.cols]) / a.scale[k % X.cols]);
    check(`asca, ${c.name}: constant channel scale 1, replicates ${c.replicatesPerCell}`, a.scale[1] === c.scale2 && a.replicatesPerCell === c.replicatesPerCell);
    close(`asca, ${c.name}: effects rebuild the scaled data`, lhs, rhs, c.absTol);
  }
  if (c.allFractionsNaN) check(`asca, ${c.name}: NaN fractions, no components, residual DF 0, empty scores`, a.summary.every((e) => Number.isNaN(e.fractionOfTotal)) && a.summary.map((e) => e.numComponents).join() === c.numComponents.join() && a.effects[1].df === c.residualDF && a.effects[0].scores.cols === 0);
  if (c.totalSumSquares !== undefined) check(`asca, ${c.name}: total 0, scale ones`, a.totalSumSquares === c.totalSumSquares && worst(a.scale, c.scale) === 0);
}
for (const c of P.doe.join) {
  const r = await outcome(() => pw.doe.joinSpectra({ runIds: P.doe.plan.runIds }, c.runIds, c.X, c.replicates ? { replicates: c.replicates } : {}));
  if (c.error) {
    check(`joinSpectra, ${c.name}: ${c.error}`, hasId(r.error, c.error), r.error?.message ?? "no error");
    continue;
  }
  close(`joinSpectra, ${c.name}`, r.value.X, c.expected, c.absTol);
  check(`joinSpectra, ${c.name}: replicate counts`, r.value.info.replicateCounts.join() === c.counts.join());
}
for (const c of P.doe.sheets) {
  // Run-sheet fields of plans design() makes without randomisation, the
  // plans written out (design is not ported): exact.
  const sheet = pw.doe.planRunSheet({ schema: schemaOf(c.schema), physicalRuns: c.physicalRuns, ...(c.runOrder ? { runOrder: c.runOrder } : {}) });
  const runs = sheet.runs;
  if (c.expectedRunOrder) {
    check(`planRunSheet, ${c.name}: RunOrder 1..4 in standard order`, runs.map((r) => r.StandardOrder).join() === c.expectedRunOrder.join());
    check(`planRunSheet, ${c.name}: ${c.uniqueRunIds} distinct run ids`, new Set(runs.map((r) => r.RunID)).size === c.uniqueRunIds);
  }
  if (c.replicateGroups) {
    const index = runs.map((r) => r.ReplicateIndex).sort((a, b) => a - b);
    check(`planRunSheet, ${c.name}: ${c.height} runs, ${c.replicateGroups} replicate groups, indices 1 and 2`, runs.length === c.height && new Set(runs.map((r) => r.ReplicateGroup)).size === c.replicateGroups && index.join() === c.sortedReplicateIndex.join());
  }
}
{
  const c = P.doe.export;
  const plan = { schema: schemaOf(c.schema), physicalRuns: c.physicalRuns, runOrder: c.runOrder, runIds: c.runIds };
  const csv = (await pw.doe.exportPlan(plan, "runs.csv")).trim().split("\n");
  const ids = csv.slice(1).map((line) => line.split(",")[0]);
  check(`exportPlan csv: ${c.height} runs, the plan's run ids`, csv.length - 1 === c.height && ids.slice().sort().join() === c.runIds.slice().sort().join(), csv.join(" | "));
  const saved = JSON.parse(await pw.doe.exportPlan(plan, "plan.json"));
  check(`exportPlan json: FormatVersion ${c.formatVersion}, ${c.runs} runs`, saved.FormatVersion === c.formatVersion && saved.Runs.length === c.runs);
  await fails("exportPlan: another format", () => pw.doe.exportPlan(plan, "plan.xlsx"), "patworks:doe:ExportFormat");
  await fails("planRunSheet: a run order that repeats a run", async () => pw.doe.planRunSheet({ ...plan, runOrder: [1, 1, 2, 3] }), "patworks:doe:RunIdentity");
  await fails("planRunSheet: duplicate run ids", async () => pw.doe.planRunSheet({ ...plan, runIds: ["a", "a", "b", "c"] }), "patworks:doe:RunIdentity");
}

// ================================================================ 2. reference
section("2. Independent NumPy/SciPy reference: the stream");
{
  // Uniform draws are MATLAB's rand: bit for bit. Normal and exponential draws
  // take one log (and a square root): libm's and NumPy's may differ in the
  // last bit, so 4 ulp relative (1e-15). Poisson counts and integers: exact.
  let w = 0;
  for (const c of R.streams) {
    let s = A.randomState(c.seed);
    check(`seed ${c.seed}: uniform = NumPy random_sample bit for bit`, worst(await s.uniform(0, 1, 6), c.uniform) === 0);
    s = A.randomState(c.seed);
    const n = worstRel(await s.normal(0, 1, 7), c.normal);
    s = A.randomState(c.seed);
    const m = worstRel([...(await s.normal(0, 1, 3)), ...(await s.uniform(0, 1, 2)), ...(await s.normal(0, 1, 2))], c.mixed);
    s = A.randomState(c.seed);
    const e = worstRel(await s.exponential(c.exponentialScale, 5), c.exponential);
    w = Math.max(w, n, m, e);
    check(`seed ${c.seed}: normal (polar), interleaved, exponential within 1e-15 relative`, Math.max(n, m, e) <= 1e-15, `${n} ${m} ${e}`);
    s = A.randomState(c.seed);
    check(`seed ${c.seed}: Poisson = NumPy poisson exactly`, worst(await s.poisson(c.rates), c.poisson) === 0, `${Array.from(await A.randomState(c.seed).poisson(c.rates))} vs ${c.poisson}`);
    s = A.randomState(c.seed);
    check(`seed ${c.seed}: randint = lo - 1 + ceil(n u)`, worst(await s.randint(c.low, c.high, 12), c.integers) === 0);
  }
  console.log(`    worst relative difference of normal/exponential draws: ${w.toExponential(1)}`);
}

section("2. Independent NumPy/SciPy reference: augmenters");
{
  // Shifts, scales and offsets are a few flops on the same uniforms: 1e-13.
  // Splines (MATLAB's spline solve vs SciPy's CubicSpline), polyfit lines
  // and Gaussian filter sums are equal up to rounding of their solves and
  // sums: also 1e-13 relative to max(1, |value|) (seen: about 1e-15; values up
  // to ~100 in the Poisson case).
  const tolerance = { AddNoise: 1e-13, BaselineShift: 1e-13, SpectrumScale: 1e-13, ScatterShift: 1e-13, IndexShift: 1e-13, FractionalShift: 1e-13, GaussianBroadening: 1e-13 };
  const worstBy = {};
  for (const c of R.augmenters) {
    const out = await factory[c.op]({ ...c.options, seed: c.seed }).fitTransform(mat(c.X));
    const w = worstRel(out.X, c.expected);
    worstBy[c.op] = Math.max(worstBy[c.op] ?? 0, w);
    check(`${c.op} ${JSON.stringify(c.options)} seed ${c.seed} (relative ${w.toExponential(1)})`, w <= tolerance[c.op], `worst ${w}`);
  }
  console.log(`    worst relative differences: ${Object.entries(worstBy).map(([k, v]) => `${k} ${v.toExponential(1)}`).join(", ")}`);
}

section("2. Independent NumPy/SciPy reference: MultiwayPCA");
for (const c of R.multiway) {
  // Projections and variances: SVD to ~1e-13 on data of order 1.
  const fitted = await pw.multiwayPCA({ numComponents: c.numComponents, sampleMode: c.sampleMode }).fit({ data: c.data, shape: c.shape });
  const k = c.numComponents;
  const proj = (scores) => {
    const out = [];
    for (let i = 0; i < scores.rows; i++) for (let j = 0; j < fitted.loadings.rows; j++) {
      let s = 0;
      for (let a = 0; a < k; a++) s += scores.X[i * k + a] * fitted.loadings.X[j * k + a];
      out.push(s);
    }
    return out;
  };
  const centred = (await fitted.transform({ data: c.data, shape: c.shape }));
  close(`sample mode ${c.sampleMode}: calibration projection`, proj(centred), c.projection, 1e-11);
  close(`sample mode ${c.sampleMode}: explained variance (ratio)`, [...fitted.explainedVariance, ...fitted.explainedVarianceRatio], [...c.explainedVariance, ...c.explainedVarianceRatio], 1e-11);
  close(`sample mode ${c.sampleMode}: mean`, fitted.mean, c.mean, 1e-13);
  const d = await fitted.diagnostics({ data: c.newData, shape: c.newShape });
  close(`sample mode ${c.sampleMode}: new samples' projection`, proj(d.scores), c.newProjection, 1e-11);
  close(`sample mode ${c.sampleMode}: Q residuals, T2`, [...d.qResiduals, ...d.hotellingT2], [...c.qResiduals, ...c.hotellingT2], 1e-10);
  close(`sample mode ${c.sampleMode}: reconstruction (array order)`, d.reconstruction.data, c.reconstruction, 1e-11);
  check(`sample mode ${c.sampleMode}: reconstruction shape`, d.reconstruction.shape.join() === c.newShape.join(), d.reconstruction.shape.join());
  fitted.dispose();
}

section("2. Independent NumPy/SciPy reference: response surfaces and diagnostics");
{
  const D = R.doe;
  const s = schemaOf(D.schema);
  const { matrix, info } = await pw.doe.modelMatrix(s, D.runs, { model: D.model });
  close("quadratic model matrix (3 factors, one categorical)", matrix.X, D.matrix, 1e-15);
  check("quadratic term names", info.termNames.join() === D.termNames.join(), info.termNames.join());
  const inter = await pw.doe.modelMatrix(s, D.runs, { model: "interactions" });
  close("interactions model matrix", inter.matrix.X, D.interactions.matrix, 1e-15);
  check("interactions term names", inter.info.termNames.join() === D.interactions.termNames.join(), inter.info.termNames.join());
  // OLS against lstsq: condition ~ D.conditionNumber, so 1e-12 relative.
  const model = await pw.doe.fitResponseSurface(s, D.runs, D.y, { model: D.model });
  close(`coefficients (two responses; cond ${D.conditionNumber.toFixed(1)})`, model.coefficients.X, D.coefficients, 1e-12);
  close("residual variance", model.residualVariance, D.residualVariance, 1e-14);
  close("residuals", model.residuals.X, D.residuals, 1e-12);
  check("DFE", model.dfe === D.dfe);
  close("condition number", [model.conditionNumber], [D.conditionNumber], 1e-10 * D.conditionNumber);
  for (const iv of D.intervals) {
    const p = await model.predict(D.at, { confidence: iv.confidence, interval: iv.interval });
    close(`${iv.confidence} ${iv.interval} interval: t quantile`, [p.details.criticalValue], [iv.critical], 1e-12);
    close(`${iv.confidence} ${iv.interval} interval: limits`, [...p.lower.X, ...p.upper.X], [...iv.lower, ...iv.upper], 1e-11);
    close(`${iv.confidence} ${iv.interval} interval: predictions, leverage`, [...p.prediction.X, ...p.details.leverage], [...D.prediction, ...D.leverage], 1e-12);
  }
  const d = await pw.doe.diagnostics({ schema: s, physicalRuns: D.runs, model: D.model }, { predictionRuns: D.at });
  check("diagnostics: full rank", d.rank === D.diagnostics.rank && d.isFullRank);
  close("diagnostics: singular values", d.singularValues, D.diagnostics.singularValues, 1e-12);
  close("diagnostics: leverage, prediction variance", [...d.leverage, ...d.predictionVariance], [...D.diagnostics.leverage, ...D.diagnostics.predictionVariance], 1e-12);
  close("diagnostics: log det information", [d.logDetInformation], [D.diagnostics.logDetInformation], 1e-10);
  close("diagnostics: normalized term Gram", d.normalizedTermGram.X, D.diagnostics.normalizedTermGram, 1e-14);
  const aliased = await pw.doe.diagnostics({ schema: s, physicalRuns: D.aliased.runs, model: D.model });
  const Z = aliased.aliasDirections;
  const projector = [];
  for (let i = 0; i < Z.rows; i++) for (let j = 0; j < Z.rows; j++) {
    let v = 0;
    for (let a = 0; a < Z.cols; a++) v += Z.X[i * Z.cols + a] * Z.X[j * Z.cols + a];
    projector.push(v);
  }
  check(`aliased design: rank ${D.aliased.rank} of ${D.aliased.numTerms}, not full rank, condition Inf`, aliased.rank === D.aliased.rank && !aliased.isFullRank && aliased.conditionNumber === Infinity && aliased.leverage.every(Number.isNaN));
  close("aliased design: null-space projector = scipy.linalg.null_space's", projector, D.aliased.aliasProjector, 1e-10);
  await fails("aliased design: fitResponseSurface", () => pw.doe.fitResponseSurface(s, D.aliased.runs, new Array(9).fill(1), { model: D.model }), "patworks:doe:RankDeficient");
  const M = D.mixture;
  const mm = await pw.doe.modelMatrix(schemaOf(M.schema), M.runs, { model: M.model });
  close("mixture and process factor, interactions", mm.matrix.X, M.matrix, 1e-15);
  check("mixture: term names and the part left out", mm.info.termNames.join() === M.termNames.join() && mm.info.droppedMixtureFactors.join() === M.dropped.join(), mm.info.termNames.join());
  // Run sheet and CSV export: rows in run order, replicate groups as
  // numpy.unique(coded rows, axis=0), the CSV text of Python's csv module
  // with %.15g numbers (text: exact).
  const W = D.runSheet;
  const wplan = { schema: schemaOf(W.schema), physicalRuns: W.physicalRuns, runOrder: W.runOrder, blocks: W.blocks, runTypes: W.runTypes };
  const sheet = pw.doe.planRunSheet(wplan);
  check("planRunSheet: variable names", sheet.variableNames.join() === W.variableNames.join(), sheet.variableNames.join());
  check("planRunSheet: units of the factors", sheet.variableUnits.join() === ["", "", "", "", "", "", "", "degC", ""].join());
  check("planRunSheet: every row in run order, replicate groups and indices as numpy.unique's", JSON.stringify(sheet.runs.map((r) => W.variableNames.map((n) => r[n]))) === JSON.stringify(W.rows), JSON.stringify(sheet.runs[0]));
  check("exportPlan csv: the text of Python's csv module, %.15g numbers", (await pw.doe.exportPlan(wplan, "csv")) === W.csv, JSON.stringify(await pw.doe.exportPlan(wplan, "csv")));
  const record = JSON.parse(await pw.doe.exportPlan(wplan, "json"));
  close("exportPlan json: CodedRuns", record.CodedRuns.map((r) => [r.Temperature, r.Catalyst]), W.coded, 1e-15);
  check("exportPlan json: Runs are the run sheet", JSON.stringify(record.Runs) === JSON.stringify(sheet.runs));
}

section("2. Independent NumPy/SciPy reference: desirability and ASCA");
{
  const c = R.desirability;
  const r = await pw.doe.desirability(c.prediction, { goals: c.goals, bounds: c.bounds, targets: c.targets, weights: c.weights, importance: c.importance });
  close("desirability: individual (3 goals, weights)", r.info.individual.X, c.individual, 1e-14);
  close("desirability: overall (importance)", r.overall, c.overall, 1e-14);
  for (const a of R.asca) {
    const out = await pw.doe.asca(mat(a.X), a.design, { scale: a.scale });
    const tag = `ASCA 3 x 2 x 3 replicates${a.scale ? ", scaled" : ""}`;
    close(`${tag}: grand mean, scale, total`, [...out.grandMean, ...out.scale, out.totalSumSquares], [...a.grandMean, ...a.scaleVector, a.totalSumSquares], 1e-12);
    check(`${tag}: cell index`, worst(out.cellIndex, a.cellIndex) === 0);
    a.effects.forEach((e, k) => {
      const got = out.effects[k];
      check(`${tag}, ${e.name}: name, DF, components`, got.name === e.name && got.df === e.df && got.numComponents === e.numComponents, `${got.name} ${got.df} ${got.numComponents}`);
      close(`${tag}, ${e.name}: matrix, SS, fraction`, [...got.matrix.X, got.sumSquares, got.fractionOfTotal], [...flat(e.matrix), e.sumSquares, e.fractionOfTotal], 1e-12);
      close(`${tag}, ${e.name}: singular values`, got.singularValues, e.singularValues, 1e-12);
      const approx = [];
      const kc = got.numComponents;
      for (let i = 0; i < got.scores.rows; i++) for (let j = 0; j < got.loadings.rows; j++) {
        let v = 0;
        for (let q = 0; q < kc; q++) v += got.scores.X[i * kc + q] * got.loadings.X[j * kc + q];
        approx.push(v);
      }
      close(`${tag}, ${e.name}: scores x loadings' (rank ${kc})`, approx, e.approximation, 1e-11);
    });
  }
}

// ================================================================ 3. contract, timings
section("3. API contract and timings");
{
  const cal = beer.role("calibration");
  const t0 = performance.now();
  const bigger = await A.augment(cal, [A.addNoise({ scale: 0.002, seed: 1 }), A.scatterShift({ multiplicativeScale: 0.02, additiveScale: 0.005, seed: 2 })], { copies: 3 });
  const tAugment = performance.now() - t0;
  check("augment(): 40 originals + 3 x 40 copies", bigger.rows === 160 && bigger.ids[40] === "C1~aug1" && bigger.ids[159] === "C40~aug3");
  check("augment(): copies keep references and roles; grouped by origin", bigger.y[40] === cal.y[0] && bigger.roles.every((r) => r === "calibration") && bigger.groupName === "origin" && bigger.groups[40] === "C1" && bigger.groups[0] === "C1");
  check("augment(): provenance (steps, copies, origins)", bigger.source.augmentation.copies === 3 && bigger.source.augmentation.steps.length === 2 && bigger.source.augmentation.origins[159] === "C40" && bigger.source.sha256 === cal.source.sha256);
  const again = await A.augment(cal, [A.addNoise({ scale: 0.002, seed: 1 }), A.scatterShift({ multiplicativeScale: 0.02, additiveScale: 0.005, seed: 2 })], { copies: 3 });
  check("augment(): seeded, reproducible bit for bit", worst(again.X, bigger.X) === 0);
  const grouped = await A.augment(cal.take([0, 1, 2]), A.baselineShift({ scale: 0.01, seed: 3 }), { copies: 1, groupByOrigin: false });
  check("augment(): groupByOrigin false leaves rows ungrouped", grouped.groups === null && grouped.rows === 6);
  const clash = await outcome(() => A.augment(new pw.Dataset({ ...cal.take([0, 1]), ids: ["a", "a~aug1"] }), A.baselineShift({ scale: 0.01, seed: 3 })));
  check("augment(): an id clash is DUPLICATE_ID", clash.error?.code === "DUPLICATE_ID", clash.error?.message);
  const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(bigger);
  const test = beer.role("test");
  const ev = await pw.evaluate(test, await model.predict(test));
  const base = await pw.evaluate(test, await (await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal)).predict(test));
  console.log(`    beer: augment 40 -> 160 rows in ${tAugment.toFixed(1)} ms; SNV + PLS4 RMSEP ${ev.rmse.toFixed(4)} (augmented) vs ${base.rmse.toFixed(4)} (calibration only)`);
  check("augment(): a model fits on the augmented rows", Number.isFinite(ev.rmse));
  const shown = await A.addNoise({ scale: 0.01, seed: 4 }).fitTransform(test);
  check("transform(dataset): same ids, roles, axis; source records the augmenter", shown.ids.join() === test.ids.join() && shown.axis.length === test.axis.length && shown.axis.every((v, j) => v === test.axis[j]) && shown.source.augmentation.steps[0].op === "AddNoise");
  // Options are checked at construction, with PATworks' ids.
  await fails("negative scale", () => A.addNoise({ scale: -1 }), "MATLAB:validators:mustBeNonnegative");
  await fails("unknown distribution", () => A.addNoise({ distribution: "uniform" }), "MATLAB:validators:mustBeMember");
  await fails("IndexShift fractional shift", () => A.indexShift({ shift: 1.5 }), "MATLAB:validators:mustBeInteger");
  await fails("FractionalShift wrap", () => A.fractionalShift({ paddingMode: "wrap" }), "MATLAB:validators:mustBeMember");
  await fails("MinShift above Shift", () => A.fractionalShift({ shift: 1, minShift: 2 }), "patworks:augmentation:InvalidMinimumShift");
  await fails("seed above 2^32 - 1", () => A.addNoise({ seed: 2 ** 32 }), "patworks:augmentation:InvalidRandomState");
  const r = await outcome(() => A.addNoise({ scael: 1 }));
  check("a misspelt option is refused", r.error?.code === "INVALID_OPTION" && /scael/.test(r.error.message));
  await fails("width change at transform", async () => (await A.addNoise({ scale: 1, seed: 1 }).fit(mat([[1, 2, 3]]))).transform(mat([[1, 2]])), "patworks:estimator:FeatureMismatch");
  await fails("IndexShift mirror beyond the spectrum", () => A.indexShift({ shift: 9, paddingMode: "mirror", seed: 5 }).fitTransform(mat([[1, 2, 3], [4, 5, 6], [1, 1, 1], [2, 2, 2], [3, 3, 3], [4, 4, 4]])), "patworks:augmentation:InvalidMirrorShift");
  await fails("FractionalShift of one variable", () => A.fractionalShift({ shift: 1, seed: 1 }).fitTransform(mat([[1], [2]])), "patworks:augmentation:TooFewFeatures");
  // The JavaScript seeding is MATLAB's: the first rand of seeds 0 and 1.
  check("rng default: rand = 0.8147236863931789; seed 1: 0.417022004702574", (await A.randomState(0).uniform(0, 1, 1))[0] === 0.8147236863931789 && (await A.randomState(1).uniform(0, 1, 1))[0] === 0.417022004702574);
  // FeatureSchema on beer: reversed columns come back with alignment "reorder".
  const fs = await pw.featureSchema({ alignment: "reorder" }).fit(cal);
  const p = test.cols;
  const reversed = new pw.Dataset({ ...test, axis: Float64Array.from(test.axis).reverse(), X: Float64Array.from({ length: test.X.length }, (_, k) => test.X[Math.floor(k / p) * p + (p - 1 - (k % p))]) });
  const restored = await fs.transform(reversed);
  check("FeatureSchema on beer: reversed columns restored, axis and unit the calibration's", worst(restored.X, test.X) === 0 && worst(restored.axis, test.axis) === 0 && restored.axisUnit === cal.axisUnit);
  {
    const fromZero = new pw.Dataset({ ...test, axis: Float64Array.from(test.axis, (_, j) => j) });
    const names = (await pw.featureSchema().fit(fromZero)).featureNamesOut();
    check("FeatureSchema: a channel at 0 is x_0", names.slice(0, 2).join() === "x_0,x_1");
  }
  await fails("FeatureSchema strict on reversed beer", async () => (await pw.featureSchema().fit(cal)).transform(reversed), "patworks:io:FeatureAxis");
  // FeatureSchema takes nonempty spectra, finite or NaN, at fit and at
  // transform (missingMatrix through acceptsMissingX and
  // validateTransformInput, since 432f9a3): NaN passes unchanged, Inf and
  // empty input are InvalidMissingData.
  const named = { metadata: { featureNames: ["a", "b"] } };
  const missingData = "patworks:preprocessing:InvalidMissingData";
  const onNaN = await pw.featureSchema().fit(mat([[NaN, 2]]), named);
  const passed = await onNaN.transform(mat([[1, NaN], [NaN, 4]]), named);
  check("FeatureSchema fitted on NaN spectra passes NaN unchanged", [1, NaN, NaN, 4].every((v, k) => Object.is(passed.X[k], v)));
  await fails("FeatureSchema fit of Inf spectra", () => pw.featureSchema().fit(mat([[-Infinity, 2]]), named), missingData);
  await fails("FeatureSchema fit of empty spectra", () => pw.featureSchema().fit({ X: new Float64Array(0), rows: 0, cols: 2 }, named), missingData);
  const ab = await pw.featureSchema().fit(mat([[1, 2], [3, 4]]), named);
  await fails("FeatureSchema transform of Inf spectra", () => ab.transform(mat([[Infinity, 2]]), named), missingData);
  const nanBeer = new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v, k) => (k === 3 ? NaN : v)) });
  const nanReversed = new pw.Dataset({ ...reversed, X: Float64Array.from(reversed.X, (v, k) => (k === p - 1 - 3 ? NaN : v)) });
  check("FeatureSchema puts a dataset's NaN back with its column", (await fs.transform(nanReversed)).X.every((v, k) => Object.is(v, nanBeer.X[k])));
  const infBeer = new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v, k) => (k === p + 3 ? Infinity : v)) });
  const infRow = await outcome(() => fs.transform(infBeer));
  check("FeatureSchema transform of a dataset with Inf: NON_FINITE naming the row, InvalidMissingData", infRow.error?.code === "NON_FINITE" && infRow.error.details?.id === missingData && infRow.error.details.ids?.join() === test.ids[1], infRow.error?.message ?? "no error");
  // A transform that fails at a row keeps the draws made before (and for)
  // that row, as PATworks' handle stream: IndexShift mirror on 2 variables
  // fails at the first shift of -2 or lower; FractionalShift on one
  // variable draws row 1's shift, then fails.
  {
    const ten = mat(Array.from({ length: 10 }, (_, i) => [2 * i, 2 * i + 1]));
    const shifts = Array.from(await A.randomState(5).randint(-3, 4, 10));
    const failing = shifts.findIndex((v) => v <= -2);
    const stream = A.randomState(5);
    await fails("IndexShift mirror, 2 variables", async () => (await A.indexShift({ shift: 3, paddingMode: "mirror", seed: stream }).fit(ten)).transform(ten), "patworks:augmentation:InvalidMirrorShift");
    const replay = A.randomState(5);
    await replay.randint(-3, 4, failing + 1);
    check(`IndexShift failing at row ${failing + 1}: the stream holds that row's draw and those before`, failing >= 0 && sameState(stream.getState(), replay.getState()));
    const one = A.randomState(1);
    await fails("FractionalShift of one variable", async () => (await A.fractionalShift({ shift: 1, seed: one }).fit(mat([[1], [2]]))).transform(mat([[1], [2]])), "patworks:augmentation:TooFewFeatures");
    const replayOne = A.randomState(1);
    await replayOne.uniform(-1, 1, 1);
    check("FractionalShift of one variable: row 1's shift was drawn", sameState(one.getState(), replayOne.getState()));
    // This port's work limit for GaussianBroadening is checked before any draw.
    const wide = A.randomState(3);
    const before = wide.getState();
    await fails("GaussianBroadening above 2e9 multiply-adds", async () => (await A.gaussianBroadening({ sigma: 2500, seed: wide }).fit({ X: new Float64Array(100 * 1000), rows: 100, cols: 1000 })).transform({ X: new Float64Array(100 * 1000), rows: 100, cols: 1000 }), "patworks:augmentation:TooLarge");
    check("GaussianBroadening work limit: refused before any draw", sameState(wide.getState(), before));
  }
  // Re-augmenting with the same idSuffix would name the copy of "C1" "C1~aug1"
  // again: refused before any draw, naming idSuffix; another suffix works.
  {
    const stream = A.randomState(9);
    const before = stream.getState();
    const again2 = await outcome(() => A.augment(bigger, A.addNoise({ scale: 0.001, seed: stream })));
    check("augment() of an augmented dataset, same idSuffix: DUPLICATE_ID naming idSuffix, nothing drawn", again2.error?.code === "DUPLICATE_ID" && again2.error.details?.option === "idSuffix" && again2.error.details.ids.includes("C1~aug1") && /idSuffix/.test(again2.error.message) && sameState(stream.getState(), before), again2.error?.message ?? "no error");
    const twice = await A.augment(bigger, A.addNoise({ scale: 0.001, seed: 3 }), { idSuffix: "~b" });
    check("augment() again with idSuffix \"~b\": 320 rows, the earlier record in previous", twice.rows === 320 && twice.ids[319] === "C40~aug3~b1" && twice.source.augmentation.previous.copies === 3);
  }
  // joinSpectra's observedRows are 1-based, as PATworks' find().
  {
    const joined = await pw.doe.joinSpectra({ runIds: ["A", "B"] }, ["B", "A", "B"], [[1, 2], [3, 4], [5, 6]], { replicates: "mean" });
    check("joinSpectra: observedRows 1-based ([2], [1, 3])", JSON.stringify(joined.info.observedRows) === "[[2],[1,3]]", JSON.stringify(joined.info.observedRows));
  }
  // diagnostics skips an empty predictionRuns table, as PATworks.
  {
    const plan = { schema: pw.doe.factorSchema(["x"]), physicalRuns: { x: [-1, 0, 1] } };
    for (const [name, runs] of [["[]", []], ["{}", {}], ["{ x: [] }", { x: [] }]]) {
      const d = await outcome(() => pw.doe.diagnostics(plan, { predictionRuns: runs }));
      check(`diagnostics with predictionRuns ${name}: no prediction variance`, d.value?.predictionVariance.length === 0 && d.value.rank === 2, d.error?.message ?? "");
    }
  }
  // Glucose size (786 x 2729), synthetic: one draw per value.
  const n = 786;
  const q = 2729;
  const big = { X: Float64Array.from({ length: n * q }, (_, k) => 1 + Math.sin(k / 97) * 0.1), rows: n, cols: q };
  for (const [name, aug] of [["AddNoise (Gaussian)", A.addNoise({ scale: 0.001, seed: 1 })], ["ScatterShift", A.scatterShift({ multiplicativeScale: 0.05, additiveScale: 0.01, seed: 1 })], ["FractionalShift", A.fractionalShift({ shift: 1.5, seed: 1 })], ["GaussianBroadening", A.gaussianBroadening({ sigma: 2, seed: 1 })]]) {
    const t1 = performance.now();
    await aug.fitTransform(big);
    console.log(`    786 x 2729: ${name} ${(performance.now() - t1).toFixed(0)} ms`);
  }
  const t2 = performance.now();
  const mw = await pw.multiwayPCA({ numComponents: 3, sampleMode: 1 }).fit({ data: big.X.subarray(0, 60 * 2729), shape: [60, 2729] });
  console.log(`    MultiwayPCA 60 x 2729 (two-way), 3 components: ${(performance.now() - t2).toFixed(0)} ms`);
  mw.dispose();
}

console.log("\nWith the main line's selectors, filters, smoothers and regressors (merge of w7-augment)");
{
  const P = (...s) => pw.pipeline(...s);
  const cal = beer.role("calibration");
  const big = await pw.augmentation.augment(cal, [pw.augmentation.addNoise({ scale: 0.001, seed: 1 })], { copies: 1 });
  check("augment() groups the copies by origin (groupName origin)", big.groupName === "origin" && big.groups[0] === big.groups[cal.rows], `${big.groupName} ${big.groups?.slice(0, 2)}`);
  for (const [name, template] of [
    ["CARS by groupField origin + PLS", P(pw.carsSelector({ numIterations: 10, groupField: "origin" }), pw.pls({ components: 2 }))],
    ["GLSW grouped + PLS", P(pw.glsw({ mode: "grouped", alpha: 0.1 }), pw.pls({ components: 3 }))],
    ["SNIPBaseline + huberPls", P(pw.snipBaseline({ maxHalfWidth: 40 }), pw.huberPls({ components: 3 }))],
    ["covSelSelector + knnRegression", P(pw.covSelSelector({ topK: 20 }), pw.knnRegression({ neighbors: 3 }))],
  ]) {
    const r = await outcome(() => pw.crossValidate(template, big, { method: "groups" }));
    check(`crossValidate of ${name} on augmented data, whole origins held out`, r.value?.numFolds === cal.rows && r.value.predictions.values.every(Number.isFinite), r.error?.message);
  }
  const noise = pw.augmentation.addNoise({ scale: 0.001 });
  for (const [where, run] of [
    ["a pipeline", async () => P(noise, pw.pls({ components: 2 }))],
    ["preprocess()", async () => pw.preprocess(cal, [noise])],
    ["intervalPLSSearch()", () => pw.intervalPLSSearch(cal, { width: 100, steps: [pw.snv(), noise], components: [1, 2], folds: 4 })],
    ["multiIntervalPLSSearch()", () => pw.multiIntervalPLSSearch(cal, { width: 200, preprocessingCandidates: [[pw.snv()], [noise]], components: [1, 2], folds: 4 })],
    ["selectSamples()", () => pw.selectSamples(cal, { count: 10, steps: [pw.snv(), noise] })],
    ["batchMonitor()", async () => pw.batchMonitor({ preprocessing: [pw.snv(), noise] })],
  ]) {
    const r = await outcome(run);
    check(`an augmenter in ${where}: UNSUPPORTED_PIPELINE naming it`, r.error?.code === "UNSUPPORTED_PIPELINE" && r.error.message.startsWith(`AddNoise is an augmenter, not a step of ${where}`), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
  }
}

console.log(`\n${checks - failures} of ${checks} checks passed${failures ? `, ${failures} FAILED` : ""}.`);
process.exit(failures ? 1 : 0);
