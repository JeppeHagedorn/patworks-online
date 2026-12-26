#!/usr/bin/env node
// PATworks' grid of independent references (tests/fixtures/
// independent_grid.json at 004e1f4), run against this port through the
// public API on the built WebAssembly modules. The references are computed
// from first principles with the Python standard library (none comes from
// MATLAB or PATworks) on seeded data in six regimes: ordinary, nearly
// collinear, wide, weighted metrics, 1e-9 and 1e9 scale. Fixture:
// crates/patworks-core/tests/fixtures/grid_patworks.json
// (tools/extract_grid_fixtures.py, pinned to PATworks 004e1f4).
//
// - IndependentGridTest: its 51 checks per regime, at its tolerances,
//   relative to the infinity norm of each reference (a zero reference
//   exactly): Savitzky-Golay (5 padding modes x 5 derivatives),
//   Norris-Williams, SNV, MSC, linear detrending, autoscaling and the
//   weighted metrics 1e-12; PCA reconstruction (robust PCA at Alpha=1 too),
//   PCR, PLS (four algorithms, and robust PLS at Alpha=1), the T² and Q
//   limits 1e-10. The MCD set is in the tests in Rust
//   (crates/patworks-core/tests/robust.rs).
// - LatentGeometryTest: three components on two responses, IKPLS 1 and 2
//   (raw Pls2Model) against NIPALS PLS2, 1e-10 of the largest entry. Its
//   SIMPLS and DSPLS cases need several responses, which the port has only
//   for IKPLS.
//
//   node tools/check_grid.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const extra = await import("../web/pkg/patworks_extra.js");
await extra.default({ module_or_path: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
const grid = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/grid_patworks.json", "utf8"));
const { direct, latent } = grid.tolerances;

const maxAbs = (v) => v.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
const list = (v) => (typeof v === "number" ? [v] : Array.from(v).flatMap((x) => (typeof x === "number" ? [x] : Array.from(x))));
let failures = 0;
let total = 0;
let count = 0;
let groups = new Map();
/** One row of comparisonGrid: `group` collects the printed line. */
async function check(group, name, calculate, expected, tolerance) {
  count++;
  total++;
  let relative = Infinity;
  let problem = "";
  try {
    const a = list(await calculate());
    const e = list(expected);
    if (a.length !== e.length) throw new Error(`${a.length} values, expected ${e.length}`);
    const difference = a.reduce((m, v, k) => (Number.isFinite(v) ? Math.max(m, Math.abs(v - e[k])) : Infinity), 0);
    relative = difference === 0 ? 0 : difference / maxAbs(e);
  } catch (error) {
    problem = ` ${error.code ?? ""} ${error.message}`;
  }
  const g = groups.get(group) ?? { n: 0, worst: 0, tolerance, bad: [] };
  g.n++;
  g.worst = Math.max(g.worst, relative);
  if (!(relative <= tolerance)) {
    failures++;
    g.bad.push(`${name}: relative ${relative.toExponential(2)}${problem}`);
  }
  groups.set(group, g);
}

function dataset(X, y) {
  return new pw.Dataset({
    name: "grid",
    axis: Float64Array.from(X[0], (_, j) => j + 1),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(X.flat()),
    y: Float64Array.from(y ?? X.map(() => NaN)),
    ids: X.map((_, i) => `R${i + 1}`),
    roles: X.map(() => "calibration"),
    sourceRows: X.map((_, i) => i),
    source: {},
  });
}

for (const c of grid.cases) {
  groups = new Map();
  count = 0;
  const x = dataset(c.x, c.y);
  const z = dataset(c.z);
  const z1 = z.take([0]);
  const transformed = async (step, rows) => {
    const fitted = await pw.fitSteps([step], x);
    const out = await fitted.transform(rows);
    fitted.dispose();
    return Array.from(out.X);
  };
  for (const [key, expected] of Object.entries(c.filters)) {
    const step = pw.savgol({ window: 7, polyOrder: 3, paddingMode: key.slice(0, -1), derivative: Number(key.slice(-1)) });
    await check("Savitzky-Golay, 5 padding modes x derivatives 0-4", `SG-${key}`, () => transformed(step, z1), expected, direct);
  }
  for (const d of [1, 2]) {
    const step = pw.norrisWilliams({ window: 3, gapSize: 3, derivative: d });
    await check("Norris-Williams", `Norris-${d}`, async () => (await transformed(step, z1)).slice(2, -2), [c.first, c.second][d - 1], direct);
  }
  await check("SNV", "SNV", () => transformed(pw.snv(), z), c.snv, direct);
  await check("MSC", "MSC", () => transformed(pw.msc(), z), c.msc, direct);
  await check("linear detrending", "detrend", () => transformed(pw.detrend({ order: 1 }), z), c.detrend, direct);
  await check("autoscaling", "autoscale", () => transformed(pw.standardScale(), z), c.autoscale, direct);
  await check("PCA reconstruction, 2 components", "PCA", async () => {
    const model = await pw.pca({ numComponents: 2 }).fit(x);
    const back = await model.inverseTransform((await model.transform(z)).scores);
    model.dispose();
    return back.X;
  }, c.pca, latent);
  await check("robust PCA with nothing trimmed, the same reconstruction", "RobustPCA-alpha1", async () => {
    const model = await pw.robustPca({ numComponents: 2, alpha: 1 }).fit(x);
    const back = await model.reconstruct(z);
    model.dispose();
    return back.X;
  }, c.pca, latent);
  const predicted = async (model) => {
    const fitted = await pw.pipeline(model).fit(x);
    const p = await fitted.predict(z);
    fitted.dispose();
    return p.values;
  };
  await check("PCR, 2 components", "PCR", () => predicted(pw.pcr({ components: 2 })), c.pcr, latent);
  for (const algorithm of ["ikpls1", "ikpls2", "simpls", "dspls"]) {
    await check("PLS, 2 components, four algorithms", `PLS-${algorithm}`, () => predicted(pw.pls({ components: 2, algorithm })), c.pls, latent);
  }
  await check("robust PLS with nothing trimmed, the same predictions", "RobustPLS-alpha1", () => predicted(pw.robustPls({ numComponents: 2, alpha: 1 })), c.pls, latent);
  const fitted = await pw.pipeline(pw.pls({ components: 2 })).fit(x);
  const { limits } = await fitted.sampleDiagnostics(x);
  fitted.dispose();
  for (const [i, key] of ["t2Calibration", "t2Prediction", "q"].entries()) {
    await check("T² (calibration, prediction) and Q limits", key, () => limits[key], c.limits[i], latent);
  }
  const scored = await pw.evaluate(x, { ids: x.ids, values: Float64Array.from(c.yhat) }, { sampleWeights: c.w });
  for (const [i, key] of ["rmse", "mae", "r2", "slope", "sep", "syx"].entries()) {
    await check("weighted RMSE, MAE, R², slope, SEP, Syx", key, () => scored[key], c.reg[i], direct);
  }
  for (const [i, metric] of ["accuracy", "balancedAccuracy", "mcc"].entries()) {
    await check("weighted accuracy, balanced accuracy, MCC", metric, () => pw.classificationScore(c.truth, c.labels, { metric, weights: c.w }).value, c.classification[i], direct);
  }
  if (count !== grid.checksPerCase) {
    failures++;
    console.log(`    FAIL ${c.name}: ${count} checks run, expected ${grid.checksPerCase}`);
  }
  for (const algorithm of [1, 2]) {
    await check("PLS2 of two responses, 3 components, IKPLS 1 and 2", `PLS2-ikpls${algorithm}`, () => {
      const model = extra.Pls2Model.fit(x.X, Float64Array.from(c.y2.flat()), x.rows, x.cols, 2, 3, false, algorithm);
      const p = model.predict(z.X, z.rows, 3);
      model.free();
      return p;
    }, c.pls2ThreeComponents, latent);
  }
  console.log(`\nIndependent grid, ${c.name} (${x.rows} x ${x.cols}, scale ${c.scale})`);
  for (const [group, g] of groups) {
    console.log(`    ${g.bad.length ? "FAIL" : "ok  "} ${group}: worst relative ${g.worst.toExponential(1)} <= ${g.tolerance} (${g.n})`);
    for (const line of g.bad) console.log(`         ${line}`);
  }
}

console.log(failures ? `\n${failures} of ${total} comparisons FAILED` : `\nAll ${total} comparisons with PATworks' independent grid passed.`);
process.exit(failures ? 1 : 0);
