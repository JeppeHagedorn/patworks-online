// Benchmarks shared by tools/bench_wasm.mjs (Node) and bench.html (any
// browser, the iPad included). The same workloads and the same synthetic data
// are produced by crates/patworks-core/examples/bench.rs (native Rust) and
// tools/bench_python.py (NumPy/scikit-learn reference), so the runners time
// identical problems.
//
// Synthetic spectra (deterministic): a 32-bit linear congruential generator
//   state = (1664525 * state + 1013904223) mod 2^32,  u = state / 2^32
// draws, in this order: 8 bands (centre u*p, width p*(0.02 + 0.08u)); then per
// row: 8 amplitudes u, the response 3 a0 - 2 a3 + 0.05 u, and per variable j a
// noise 0.01 u to which every band adds a_k exp(-0.5 ((j - c_k) / w_k)^2).

export const WORKLOADS = [
  { name: "beer", n: 40, p: 926, source: "beer calibration spectra (real)" },
  { name: "600x251", n: 600, p: 251, source: "synthetic" },
  { name: "600x1001", n: 600, p: 1001, source: "synthetic" },
  { name: "786x2729", n: 786, p: 2729, source: "synthetic, the glucose study's shape" },
  { name: "2000x2000", n: 2000, p: 2000, source: "synthetic", large: true },
];

/** Operations timed on every workload; `skip` keeps very slow ones off big problems. */
export const OPERATIONS = [
  { name: "snv", label: "SNV" },
  { name: "pls10_fit", label: "PLS1 fit, 10 LV" },
  { name: "pls10_predict", label: "PLS1 predict n rows, 10 LV" },
  { name: "cv5_pls10", label: "5-fold venetian CV, PLS1 1-10 LV, and the refit on all rows" },
  { name: "pca6", label: "PCA, 6 components", skip: (w) => w.n * w.n * w.p > 3e9 },
  { name: "sg15_d1", label: "Savitzky-Golay 1st derivative, window 15, order 2" },
  { name: "msc", label: "MSC, fit and transform" },
  { name: "cv5_msc_pls10", label: "5-fold CV with MSC refitted per fold, PLS1 1-10 LV, and the refit" },
  { name: "outliers_pls8", label: "Outlier statistics of PLS1, 8 LV: T², Q with three limits, DModX" },
  // Reference only: scikit-learn's default solver for few components.
  { name: "pca6_sklearn_default", label: "PCA, 6 components, scikit-learn default solver", referenceOnly: true, skip: (w) => w.n * w.n * w.p > 3e9 },
];

export const SEED = 12345;

export function synthetic(n, p, seed = SEED) {
  let state = seed >>> 0;
  const u = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const bands = [];
  for (let k = 0; k < 8; k++) {
    const centre = u() * p;
    const width = p * (0.02 + 0.08 * u());
    bands.push({ centre, width });
  }
  const X = new Float64Array(n * p);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = [];
    for (let k = 0; k < 8; k++) a.push(u());
    y[i] = 3 * a[0] - 2 * a[3] + 0.05 * u();
    for (let j = 0; j < p; j++) {
      let value = 0.01 * u();
      for (let k = 0; k < 8; k++) {
        const d = (j - bands[k].centre) / bands[k].width;
        value += a[k] * Math.exp(-0.5 * d * d);
      }
      X[i * p + j] = value;
    }
  }
  return { X, y };
}

/**
 * Time `fn`. One warm-up call; a call over `oneShotMs` is timed once more and
 * reported alone. A faster one is repeated in batches of a doubling size until
 * a batch takes at least `batchMs` (Safari's timer has about 1 ms
 * resolution), then batches are timed until at least `minRuns` of them and
 * `minMs`, at most `maxRuns`. Median, min and max are per call (ms).
 */
export function time(fn, { minMs = 1000, minRuns = 5, maxRuns = 50, oneShotMs = 5000, batchMs = 10, now = () => performance.now() } = {}) {
  const t0 = now();
  fn();
  const first = now() - t0;
  if (first > oneShotMs) {
    const t1 = now();
    fn();
    const once = now() - t1;
    return { median: once, min: once, max: once, runs: 1, batch: 1 };
  }
  let batch = 1;
  if (first < batchMs) {
    for (;;) {
      const start = now();
      for (let k = 0; k < batch; k++) fn();
      if (now() - start >= batchMs || batch >= 1 << 20) break;
      batch *= 2;
    }
  }
  const samples = [];
  let total = 0;
  while ((samples.length < minRuns || total < minMs) && samples.length < maxRuns) {
    const start = now();
    for (let k = 0; k < batch; k++) fn();
    const elapsed = now() - start;
    samples.push(elapsed / batch);
    total += elapsed;
  }
  samples.sort((a, b) => a - b);
  return { median: samples[Math.floor(samples.length / 2)], min: samples[0], max: samples[samples.length - 1], runs: samples.length, batch };
}

/**
 * Every runner reports [n, p, sum X, sum y, sum_i (i+1) rowsum_i,
 * sum_j (j+1) colsum_j], so the report can check that all timed the same
 * data (the weighted sums tell a permuted or transposed matrix apart).
 */
export function checksum({ X, y }, n = y.length) {
  const p = X.length / n;
  let sx = 0;
  let byRow = 0;
  let byColumn = 0;
  for (let i = 0; i < n; i++) {
    let row = 0;
    for (let j = 0; j < p; j++) {
      const v = X[i * p + j];
      row += v;
      byColumn += (j + 1) * v;
    }
    sx += row;
    byRow += (i + 1) * row;
  }
  let sy = 0;
  for (const v of y) sy += v;
  return [n, p, sx, sy, byRow, byColumn];
}

export const SG_STEPS = JSON.stringify([{ step: "SavGol", Window: 15, PolyOrder: 2, Derivative: 1, PaddingMode: "nearest" }]);
export const MSC_STEPS = JSON.stringify([{ step: "MSC" }]);

/** Run every operation on one workload with the WebAssembly module `wasm`. */
export function runWorkload(wasm, workload, data, options = {}) {
  const { n, p } = workload;
  const { X, y } = data;
  const folds = wasm.makeFoldIds(n, "venetian", 5, 1, 0);
  const model = wasm.PlsModel.fit(X, y, n, p, 10, false);
  const model8 = wasm.PlsModel.fit(X, y, n, p, 8, false);
  const ops = {
    snv: () => wasm.snv(X, n, p),
    pls10_fit: () => wasm.PlsModel.fit(X, y, n, p, 10, false).free(),
    pls10_predict: () => model.predict(X, n, 10),
    cv5_pls10: () => wasm.crossValidatePls(X, y, n, p, folds, 10, false).free(),
    pca6: () => wasm.PcaModel.fit(X, n, p, 6).free(),
    sg15_d1: () => wasm.Preprocessor.fit(SG_STEPS, X, n, p, new Float64Array(0)).free(),
    msc: () => wasm.Preprocessor.fit(MSC_STEPS, X, n, p, new Float64Array(0)).free(),
    cv5_msc_pls10: () => wasm.crossValidatePipeline(MSC_STEPS, X, y, n, p, new Float64Array(0), folds, 10, false).free(),
    outliers_pls8: () => model8.outliers(X, n, new Float64Array(0), 0, 0.95).free(),
  };
  const results = {};
  for (const op of OPERATIONS) {
    if (op.referenceOnly) continue;
    if (op.skip?.(workload)) {
      results[op.name] = null;
      continue;
    }
    results[op.name] = time(ops[op.name], options);
    options.onProgress?.(workload.name, op.name, results[op.name]);
  }
  model.free();
  model8.free();
  return results;
}
