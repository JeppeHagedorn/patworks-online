#!/usr/bin/env node
// Run the built WebAssembly module on the beer study, through the same
// analysis.js the page uses, and compare with the independent Python
// reference (crates/patworks-core/tests/fixtures/beer_reference.json).
//
//   node tools/check_wasm.mjs
//
// Exits non-zero when a difference exceeds its limit.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as wasm from "../web/pkg/patworks_wasm.js";
import { analyze, prepareStudy, nearestIndex } from "../web/analysis.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const bytes = readFileSync(root + "web/pkg/patworks_wasm_bg.wasm");
wasm.initSync({ module: bytes });

const study = prepareStudy(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const reference = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/beer_reference.json", "utf8"));

let failures = 0;
const maxAbs = (actual, expected) => {
  if (actual.length !== expected.length) throw new Error(`length ${actual.length} vs ${expected.length}`);
  let worst = 0;
  for (let i = 0; i < actual.length; i++) worst = Math.max(worst, Math.abs(actual[i] - expected[i]));
  return worst;
};
const check = (what, observed, limit) => {
  const ok = observed <= limit;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what.padEnd(38)} max |difference| ${observed.toExponential(2)}  (limit ${limit.toExponential(0)})`);
};
const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];

console.log(`patworks-wasm ${wasm.version()}, ${bytes.length} bytes of WebAssembly, Node ${process.version}`);
console.log(`reference: ${Object.entries(reference.versions).map(([k, v]) => `${k} ${v}`).join(", ")}\n`);

for (const entry of reference.cases) {
  for (const design of entry.cv) {
    const settings = {
      first: nearestIndex(study.axis, entry.window[0]),
      last: nearestIndex(study.axis, entry.window[1]) + 1,
      preprocess: entry.preprocess,
      cv: { method: design.method, folds: design.numFolds, blockSize: 1, seed: 0 },
      maxComponents: entry.maxComponents,
      numComponents: "auto",
      pcaComponents: entry.pca.numComponents,
    };
    const result = analyze(wasm, study, settings);
    console.log(`${entry.name}; ${design.method} CV, ${result.cv.numFolds} folds, ${result.p} variables`);

    check("fold ids", maxAbs(result.cv.foldIds, design.foldIds), 0);
    check("out-of-fold predictions (% Plato)", maxAbs(result.cv.outOfFold.flatMap((r) => [...r]), design.outOfFoldPredictions.flat()), 1e-10);
    check("RMSECV, 1-10 LV", maxAbs(result.cv.rmsecv, design.rmsecv), 1e-11);
    check("selected LVs", Math.abs(result.cv.best - design.bestNumComponents), 0);
    check("RMSEC, 1-10 LV", maxAbs(result.cv.rmsec, entry.pls.rmsec), 1e-11);
    check("test predictions, 1-10 LV (% Plato)", maxAbs(result.pls.predicted.flatMap((r) => [...r]), entry.pls.testPredictions.flat()), 1e-10);
    check("RMSEP, 1-10 LV", maxAbs(result.pls.rmsep, entry.pls.rmsep), 1e-11);
    const scale = Math.max(...entry.pca.scores.flat().map(Math.abs));
    check("PCA scores / max |score|", maxAbs(result.pca.scores, entry.pca.scores.flat()) / scale, 1e-12);
    check("PCA test scores / max |score|", maxAbs(result.pca.testScores, entry.pca.testScores.flat()) / scale, 1e-12);
    check("PCA explained variance ratio", maxAbs(result.pca.explainedVarianceRatio, entry.pca.explainedVarianceRatio), 1e-13);
    const t2 = [...result.pca.testT2].map((v, i) => v / entry.pca.testHotellingT2[i] - 1);
    check("PCA test Hotelling T2, relative", Math.max(...t2.map(Math.abs)), 1e-10);
    const q = [...result.pca.testQ].map((v, i) => v / entry.pca.testQResiduals[i] - 1);
    check("PCA test Q residuals, relative", Math.max(...q.map(Math.abs)), 1e-10);

    // Timing: median of 25 runs after warm-up.
    for (let i = 0; i < 5; i++) analyze(wasm, study, settings);
    const runs = Array.from({ length: 25 }, () => analyze(wasm, study, settings).timings);
    const t = (key) => median(runs.map((r) => r[key])).toFixed(2);
    const best = result.cv.best;
    console.log(
      `    ${best} LV: RMSECV ${result.cv.rmsecv[best - 1].toFixed(4)}, RMSEP ${result.pls.rmsep[best - 1].toFixed(4)} % Plato` +
        ` | median ms: SNV ${t("snv")}, CV ${t("crossValidation")}, PLS ${t("pls")}, PCA ${t("pca")}, total ${t("total")}\n`,
    );
  }
}

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("WebAssembly module agrees with the Python reference on every check.");
