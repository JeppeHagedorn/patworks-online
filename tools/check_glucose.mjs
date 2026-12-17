#!/usr/bin/env node
// Handoff Appendix A3 through the WebAssembly module: the glucose study (786
// bioreactor spectra x 2729 variables, five runs), each run held out once,
// PLS1 with 12 components, mean-centred and unscaled, raw against SNV.
// Compares every out-of-run prediction with the independent oracle in
// crates/patworks-core/tests/fixtures/handoff_reference.json, and the three
// summaries (pooled, equal-batch and mean-batch RMSE) with the handoff.
//
//   python3 tools/convert_glucose.py /path/to/patworks   # once, writes local-data/
//   node tools/check_glucose.mjs
//
// The point of the summaries: the same fixed predictions rank raw above SNV
// by pooled RMSE and SNV above raw by both run-weighted RMSEs.

import { readFileSync } from "node:fs";
import * as wasm from "../web/pkg/patworks_wasm.js";

const root = new URL("..", import.meta.url);
wasm.initSync({ module: readFileSync(new URL("web/pkg/patworks_wasm_bg.wasm", root)) });
const meta = JSON.parse(readFileSync(new URL("local-data/glucose.json", root), "utf8"));
const raw = readFileSync(new URL("local-data/glucose.X.f64", root));
const X = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8).slice();
const { rows: n, cols: p } = meta;
const y = Float64Array.from(meta.y);
const runs = [...new Set(meta.batch)].sort((a, b) => a - b);
const foldIds = Uint32Array.from(meta.batch, (b) => runs.indexOf(b));
const oracle = JSON.parse(readFileSync(new URL("crates/patworks-core/tests/fixtures/handoff_reference.json", root), "utf8")).glucose;

const expected = { raw: [2.965514, 3.509707, 3.380214], snv: [2.995413, 3.29459, 3.17307] };
let failures = 0;
const check = (what, ok, detail) => {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
};

console.log(`glucose: ${n} x ${p}, runs ${runs.join(", ")} (${runs.map((r) => meta.batch.filter((b) => b === r).length).join(", ")} scans)`);
const summaries = {};
for (const label of ["raw", "snv"]) {
  const t0 = performance.now();
  const input = label === "snv" ? wasm.snv(X, n, p) : X;
  const t1 = performance.now();
  const out = wasm.crossValidatePls(input, y, n, p, foldIds, 12, false);
  const t2 = performance.now();
  const all = out.outOfFoldPredictions;
  const pred = all.subarray(11 * n, 12 * n);
  out.free();
  const reference = oracle[label].predictions;
  let worst = 0;
  for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(pred[i] - reference[i]));
  const mse = runs.map((r) => {
    let total = 0;
    let count = 0;
    for (let i = 0; i < n; i++) if (meta.batch[i] === r) (total += (pred[i] - y[i]) ** 2), count++;
    return total / count;
  });
  const pooled = Math.sqrt(Array.from(pred, (v, i) => (v - y[i]) ** 2).reduce((a, b) => a + b) / n);
  const equal = Math.sqrt(mse.reduce((a, b) => a + b) / mse.length);
  const meanRun = mse.map(Math.sqrt).reduce((a, b) => a + b) / mse.length;
  summaries[label] = [pooled, equal, meanRun];
  console.log(`${label}: SNV ${(t1 - t0).toFixed(0)} ms, five 12-LV fits and predictions ${(t2 - t1).toFixed(0)} ms`);
  console.log(`  per-run RMSE ${mse.map((m) => Math.sqrt(m).toFixed(3)).join(", ")} g/L`);
  check("786 out-of-run predictions vs the independent oracle", worst < 1e-8, `max |difference| ${worst.toExponential(2)} g/L`);
  const off = Math.max(...summaries[label].map((v, k) => Math.abs(v - expected[label][k])));
  check(
    "pooled, equal-batch, mean-batch RMSE vs the handoff",
    off < 1e-6,
    `${summaries[label].map((v) => v.toFixed(6)).join(", ")} (max |difference| ${off.toExponential(1)})`,
  );
}
// The same through the public API: a dataset with runs as groups,
// leave-one-group-out cross-validation, scoring by group.
const pw = await import("../web/patworks.js");
await pw.load({ module: readFileSync(new URL("web/pkg/patworks_wasm_bg.wasm", root)) });
const glucose = new pw.Dataset({
  name: "glucose",
  axis: Float64Array.from(meta.axis),
  axisName: "Wavenumber",
  axisUnit: "",
  responseName: "glucose",
  responseUnit: "g/L",
  X,
  y,
  ids: meta.batch.map((_, i) => `S${i + 1}`),
  roles: meta.batch.map(() => "calibration"),
  groups: meta.batch.map((b) => `run ${b}`),
  groupName: "run",
  sourceRows: meta.batch.map((_, i) => i),
});
for (const label of ["raw", "snv"]) {
  const template = label === "snv" ? pw.pipeline(pw.snv(), pw.pls({ components: 12 })) : pw.pipeline(pw.pls({ components: 12 }));
  const cv = await pw.crossValidate(template, glucose, { method: "groups" });
  const scored = await pw.evaluate(glucose, cv.predictions, { by: "group" });
  const api = [scored.rmseByGroup.pooled, scored.rmseByGroup.equalGroup, scored.rmseByGroup.meanGroup];
  const off = Math.max(...api.map((v, k) => Math.abs(v - summaries[label][k])));
  let worstApi = 0;
  for (let i = 0; i < n; i++) worstApi = Math.max(worstApi, Math.abs(cv.predictions.values[i] - oracle[label].predictions[i]));
  check(
    `${label} through the API: leave-one-run-out, scored by run`,
    off < 1e-12 && worstApi < 1e-8 && cv.numFolds === 5 && scored.byGroup.map((g) => g.n).join() === "333,171,122,129,31",
    `${api.map((v) => v.toFixed(6)).join(", ")}; ${cv.numFolds} folds; predictions within ${worstApi.toExponential(1)} g/L of the oracle`,
  );
}
check("pooled RMSE prefers raw", summaries.raw[0] < summaries.snv[0]);
check("equal-batch and mean-batch RMSE prefer SNV", summaries.snv[1] < summaries.raw[1] && summaries.snv[2] < summaries.raw[2]);
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("Glucose checks passed.");
