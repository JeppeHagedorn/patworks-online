#!/usr/bin/env node
// The glucose study through the WebAssembly module, twice.
//
// 1. Handoff Appendix A3: the 786 rows x 2729 variables of the file in five
//    sets, each set held out once, PLS1 with 12 components, mean-centred and
//    unscaled, raw against SNV. Compares every out-of-set prediction with the
//    independent oracle in crates/patworks-core/tests/fixtures/
//    handoff_reference.json, and the three summaries (pooled, equal-batch and
//    mean-batch RMSE) with the handoff. This compares two calculations; it
//    does not show how the model does on a new run, because sets 1 and 2 hold
//    the same 22 batches.
// 2. The study as PATworks 1.2.0 reads it: 728 different spectra, each with
//    the mean of its references, 37 real batches left out in turn, against
//    tools/make_glucose_reference.py; and what set 2 looks like when its
//    batches are in the training rows and when they are not.
//
//   python3 tools/convert_glucose.py /path/to/patworks   # once, writes local-data/
//   node tools/check_glucose.mjs
//
// The point of the summaries of 1: the same fixed predictions rank raw above
// SNV by pooled RMSE and SNV above raw by both set-weighted RMSEs.

import { readFileSync } from "node:fs";
import * as wasm from "../web/pkg/patworks_wasm.js";

const root = new URL("..", import.meta.url);
wasm.initSync({ module: readFileSync(new URL("web/pkg/patworks_wasm_bg.wasm", root)) });
const meta = JSON.parse(readFileSync(new URL("local-data/glucose.json", root), "utf8"));
const raw = readFileSync(new URL("local-data/glucose.X.f64", root));
const X = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8).slice();
const { rows: n, cols: p } = meta;
const y = Float64Array.from(meta.y);
if (!meta.spectra) {
  console.error("local-data/glucose.json was written by an older tools/convert_glucose.py, without the batches of the spectra. Run it again: python3 tools/convert_glucose.py /path/to/patworks");
  process.exit(1);
}
const sets = [...new Set(meta.batch)].sort((a, b) => a - b); // (`batch` is the file's name for the set)
const foldIds = Uint32Array.from(meta.batch, (b) => sets.indexOf(b));
const oracle = JSON.parse(readFileSync(new URL("crates/patworks-core/tests/fixtures/handoff_reference.json", root), "utf8")).glucose;

const expected = { raw: [2.965514, 3.509707, 3.380214], snv: [2.995413, 3.29459, 3.17307] };
let failures = 0;
const check = (what, ok, detail) => {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
};

console.log(`glucose: ${n} x ${p}, sets ${sets.join(", ")} (${sets.map((r) => meta.batch.filter((b) => b === r).length).join(", ")} rows)`);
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
  const mse = sets.map((r) => {
    let total = 0;
    let count = 0;
    for (let i = 0; i < n; i++) if (meta.batch[i] === r) (total += (pred[i] - y[i]) ** 2), count++;
    return total / count;
  });
  const pooled = Math.sqrt(Array.from(pred, (v, i) => (v - y[i]) ** 2).reduce((a, b) => a + b) / n);
  const equal = Math.sqrt(mse.reduce((a, b) => a + b) / mse.length);
  const meanSet = mse.map(Math.sqrt).reduce((a, b) => a + b) / mse.length;
  summaries[label] = [pooled, equal, meanSet];
  console.log(`${label}: SNV ${(t1 - t0).toFixed(0)} ms, five 12-LV fits and predictions ${(t2 - t1).toFixed(0)} ms`);
  console.log(`  per-set RMSE ${mse.map((m) => Math.sqrt(m).toFixed(3)).join(", ")} g/L`);
  check("786 out-of-set predictions vs the independent oracle", worst < 1e-8, `max |difference| ${worst.toExponential(2)} g/L`);
  const off = Math.max(...summaries[label].map((v, k) => Math.abs(v - expected[label][k])));
  check(
    "pooled, equal-batch, mean-batch RMSE vs the handoff",
    off < 1e-6,
    `${summaries[label].map((v) => v.toFixed(6)).join(", ")} (max |difference| ${off.toExponential(1)})`,
  );
}
// The same through the public API: a dataset with the sets as groups,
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
  groups: meta.batch.map((b) => `set ${b}`),
  groupName: "set",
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
    `${label} through the API: leave-one-set-out, scored by set`,
    off < 1e-12 && worstApi < 1e-8 && cv.numFolds === 5 && scored.byGroup.map((g) => g.n).join() === "333,171,122,129,31",
    `${api.map((v) => v.toFixed(6)).join(", ")}; ${cv.numFolds} folds; predictions within ${worstApi.toExponential(1)} g/L of the oracle`,
  );
}
check("pooled RMSE prefers raw", summaries.raw[0] < summaries.snv[0]);
check("equal-batch and mean-batch RMSE prefer SNV", summaries.snv[1] < summaries.raw[1] && summaries.snv[2] < summaries.raw[2]);

// The 728 different spectra and their real batches.
const study = JSON.parse(readFileSync(new URL("crates/patworks-core/tests/fixtures/glucose_reference.json", root), "utf8"));
const { row, y: means, set, batch } = meta.spectra;
const m = row.length;
const batches = [...new Set(batch)];
const fold = batch.map((b) => batches.indexOf(b));
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const perSet = sets.map((s) => new Set(batch.filter((_, i) => set[i] === s)).size);
console.log(`${m} different spectra, ${batches.length} batches`);
check("the counts of PATworks' PublicStudiesTest", m === 728 && batches.length === 37 && n - m === 58 && perSet.join() === "22,21,4,9,2", `batches per set ${perSet.join(", ")}`);
check("the spectra, sets and batches are those of the reference, which finds the repeats by comparing spectra", same(row, study.row) && same(set, study.set) && same(fold, study.fold));
check("the means of the references have PATworks' sum, smallest and largest", Math.abs(means.reduce((a, b) => a + b) - 13644.2) < 1e-9 && Math.min(...means) === 0.1 && Math.max(...means) === 47.8);
const X728 = new Float64Array(m * p);
row.forEach((r, i) => X728.set(X.subarray(r * p, (r + 1) * p), i * p));
const spectra = new pw.Dataset({ ...glucose, X: X728, y: Float64Array.from(means), ids: row.map((r) => `S${r + 1}`), roles: row.map(() => "calibration"), groups: batch, groupName: "batch", sourceRows: row });
const agree = (what, predictions, reference, truth) => {
  const worst = Math.max(...reference.predictions.map((v, i) => Math.abs(v - predictions[i])));
  const rmse = Math.sqrt(Array.from(predictions, (v, i) => (v - truth[i]) ** 2).reduce((a, b) => a + b) / truth.length);
  check(what, predictions.length === reference.predictions.length && worst < 1e-8 && Math.abs(rmse - reference.rmse) < 1e-8, `RMSE ${rmse.toFixed(4)} g/L, predictions within ${worst.toExponential(1)} g/L of the reference`);
};
const model = (components) => pw.pipeline(pw.snv(), pw.pls({ components }));
for (const components of [4, 12]) {
  const cv = await pw.crossValidate(model(components), spectra, { method: "groups" });
  check(`${components} LV: one fold per batch`, cv.numFolds === 37);
  agree(`${components} LV, each of 37 batches left out`, cv.predictions.values, study.byBatch[components], means);
}
agree("12 LV, each of five sets left out", (await pw.crossValidate(model(12), spectra, { foldIds: set.map((s) => s - 1) })).predictions.values, study.bySet, means);

// Set 2 with and without its own batches in the training rows.
const all = row.map((_, i) => i);
const two = all.filter((i) => set[i] === 2);
const inTwo = [...new Set(two.map((i) => batch[i]))];
const predict = async (train, test) => {
  const fitted = await model(12).fit(spectra.take(train));
  const { values } = await fitted.predict(spectra.take(test));
  fitted.dispose();
  return [...values];
};
const others = all.filter((i) => set[i] !== 2);
const foreign = all.filter((i) => !inTwo.includes(batch[i]));
const without = new Map();
for (const b of inTwo) {
  const test = two.filter((i) => batch[i] === b);
  (await predict(others.filter((i) => batch[i] !== b), test)).forEach((v, k) => without.set(test[k], v));
}
const truth = two.map((i) => means[i]);
agree(`set 2 from the ${others.length} rows of the other sets, its batches among them`, await predict(others, two), study.set2.sameBatches, truth);
agree("set 2, each batch from the other sets without that batch", two.map((i) => without.get(i)), study.set2.withoutTheBatch, truth);
agree(`set 2 from the ${foreign.length} rows of the ${new Set(foreign.map((i) => batch[i])).size} batches that are not in it`, await predict(foreign, two), study.set2.otherBatches, truth);

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("Glucose checks passed.");
