#!/usr/bin/env node
// Time the WebAssembly kernels on synthetic spectra of growing size, to see
// where the browser stops feeling instant.
//
//   node tools/bench_wasm.mjs
//
// Each row: n samples x p variables, 10 latent variables, 5-fold venetian
// cross-validation, 6 principal components. Median of 5 runs after warm-up.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as wasm from "../web/pkg/patworks_wasm.js";

const root = fileURLToPath(new URL("..", import.meta.url));
wasm.initSync({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });

// Smooth synthetic spectra: a few Gaussian bands with random amplitudes plus noise.
function synthetic(n, p, seed) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const bands = Array.from({ length: 8 }, () => ({ centre: random() * p, width: p * (0.02 + 0.08 * random()) }));
  const X = new Float64Array(n * p);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const amplitudes = bands.map(() => random());
    y[i] = 3 * amplitudes[0] - 2 * amplitudes[3] + 0.05 * random();
    for (let j = 0; j < p; j++) {
      let value = 0.01 * random();
      bands.forEach((band, k) => {
        const d = (j - band.centre) / band.width;
        value += amplitudes[k] * Math.exp(-0.5 * d * d);
      });
      X[i * p + j] = value;
    }
  }
  return { X, y };
}

const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
function time(fn, runs = 5) {
  fn();
  return median(Array.from({ length: runs }, () => {
    const start = performance.now();
    fn();
    return performance.now() - start;
  }));
}

console.log("     n      p |   SNV ms | PLS fit ms | 5-fold CV ms |   PCA ms");
for (const [n, p] of [[40, 926], [100, 1000], [200, 2000], [500, 2000], [1000, 2000]]) {
  const { X, y } = synthetic(n, p, 12345);
  const folds = wasm.makeFoldIds(n, "venetian", 5, 1, 0);
  const snv = time(() => wasm.snv(X, n, p));
  const pls = time(() => wasm.PlsModel.fit(X, y, n, p, 10, false).free());
  const cv = time(() => wasm.crossValidatePls(X, y, n, p, folds, 10, false).free());
  const pca = time(() => wasm.PcaModel.fit(X, n, p, 6).free(), n >= 500 ? 1 : 5);
  const cell = (v, w) => v.toFixed(v < 10 ? 2 : 0).padStart(w);
  console.log(`${String(n).padStart(6)} ${String(p).padStart(6)} | ${cell(snv, 8)} | ${cell(pls, 10)} | ${cell(cv, 12)} | ${cell(pca, 8)}`);
}
