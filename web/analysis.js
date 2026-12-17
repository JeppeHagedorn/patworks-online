// The analysis pipeline: window -> SNV -> cross-validated PLS -> PCA.
// Every numerical step runs in the WebAssembly module (Rust, patworks-core);
// this file only slices arrays, calls the module and times it. It has no DOM
// dependency, so tools/check_wasm.mjs runs the same code under Node.

const now = () => performance.now();

/** Array of rows -> { data: Float64Array (row-major), rows, cols }. */
export function flatten(rows) {
  const cols = rows[0].length;
  const data = new Float64Array(rows.length * cols);
  rows.forEach((row, i) => data.set(row, i * cols));
  return { data, rows: rows.length, cols };
}

/** Columns first..last (half-open) of a flat row-major matrix. */
export function selectColumns(matrix, first, last) {
  const cols = last - first;
  const data = new Float64Array(matrix.rows * cols);
  for (let i = 0; i < matrix.rows; i++) {
    data.set(matrix.data.subarray(i * matrix.cols + first, i * matrix.cols + last), i * cols);
  }
  return { data, rows: matrix.rows, cols };
}

/** Parse the JSON study written by tools/convert_beer.py. */
export function prepareStudy(json) {
  return {
    meta: json,
    axis: Float64Array.from(json.axis),
    cal: { X: flatten(json.calibration.X), y: Float64Array.from(json.calibration.y) },
    test: { X: flatten(json.test.X), y: Float64Array.from(json.test.y) },
  };
}

/**
 * The same shape from a patworks.js Dataset (for example one read from CSV):
 * rows with role "calibration" and "test", each with its ids. A dataset
 * without test rows gives an empty test set.
 */
export function studyFromDataset(dataset) {
  const part = (role) => {
    const positions = [];
    dataset.roles.forEach((r, i) => r === role && positions.push(i));
    const p = dataset.axis.length;
    const data = new Float64Array(positions.length * p);
    positions.forEach((row, k) => data.set(dataset.X.subarray(row * p, (row + 1) * p), k * p));
    return {
      X: { data, rows: positions.length, cols: p },
      y: Float64Array.from(positions, (row) => dataset.y[row]),
      ids: positions.map((row) => dataset.ids[row]),
      groups: dataset.groups ? positions.map((row) => dataset.groups[row]) : null,
    };
  };
  return { meta: null, axis: Float64Array.from(dataset.axis), cal: part("calibration"), test: part("test") };
}

/** Index of the axis value nearest to `value`. */
export function nearestIndex(axis, value) {
  let best = 0;
  for (let i = 1; i < axis.length; i++) {
    if (Math.abs(axis[i] - value) < Math.abs(axis[best] - value)) best = i;
  }
  return best;
}

/** Largest component count the folds allow: smallest training set, or the variable count. */
export function componentLimit(foldIds, cols) {
  const sizes = new Map();
  for (const id of foldIds) sizes.set(id, (sizes.get(id) || 0) + 1);
  const largestFold = Math.max(...sizes.values());
  // One less than the smallest training set: centring uses up one degree of freedom.
  return Math.max(1, Math.min(foldIds.length - largestFold - 1, cols));
}

const rows = (flat, count, width) =>
  Array.from({ length: count }, (_, a) => flat.subarray(a * width, (a + 1) * width));

/**
 * Run the whole analysis.
 *
 * settings: {
 *   first, last        column window, half-open, 0-based
 *   preprocess         "none" | "snv"
 *   cv                 { method: "venetian"|"contiguous"|"kfold"|"loo", folds, blockSize, seed }
 *   maxComponents      largest PLS model tried
 *   numComponents      "auto" (lowest RMSECV) or a number
 *   pcaComponents      PCA components kept
 * }
 */
export function analyze(wasm, study, settings) {
  const timings = {};
  const start = now();
  let mark = start;
  const lap = (name) => {
    const t = now();
    timings[name] = t - mark;
    mark = t;
  };

  const { first, last } = settings;
  const n = study.cal.X.rows;
  const nTest = study.test.X.rows;
  const p = last - first;
  const y = study.cal.y;
  const yTest = study.test.y;
  let X = selectColumns(study.cal.X, first, last).data;
  let XTest = selectColumns(study.test.X, first, last).data;
  lap("window");

  if (settings.preprocess === "snv") {
    X = wasm.snv(X, n, p);
    if (nTest) XTest = wasm.snv(XTest, nTest, p);
  }
  lap("snv");

  const { method, folds, blockSize, seed } = settings.cv;
  const foldIds = wasm.makeFoldIds(n, method, folds, blockSize, seed);
  const limit = componentLimit(foldIds, p);
  const maxComponents = Math.min(settings.maxComponents, limit);

  const cvOut = wasm.crossValidatePls(X, y, n, p, foldIds, maxComponents, false);
  const cv = {
    foldIds,
    numFolds: cvOut.numFolds,
    best: cvOut.bestNumComponents,
    rmsecv: cvOut.rmsecv,
    rmsec: cvOut.rmsec,
    r2cv: cvOut.r2cv,
    biasCv: cvOut.biasCv,
    outOfFold: rows(cvOut.outOfFoldPredictions, maxComponents, n),
  };
  cvOut.free();
  lap("crossValidation");

  const numComponents =
    settings.numComponents === "auto" ? cv.best : Math.max(1, Math.min(settings.numComponents, maxComponents));
  const model = wasm.PlsModel.fit(X, y, n, p, maxComponents, false);
  const fitted = rows(model.predictAll(X, n), maxComponents, n);
  // Without test rows there is nothing to predict: empty rows, NaN metrics.
  const predicted = nTest ? rows(model.predictAll(XTest, nTest), maxComponents, nTest) : rows(new Float64Array(0), maxComponents, 0);
  const testMetrics = predicted.map((row) => (nTest ? wasm.regressionMetrics(yTest, row) : [NaN, NaN, NaN]));
  const pls = {
    maxComponents,
    numComponents,
    maxStableComponents: model.maxStableComponents,
    fitted,
    predicted,
    rmsep: Float64Array.from(testMetrics, (m) => m[0]),
    r2Test: Float64Array.from(testMetrics, (m) => m[1]),
    biasTest: Float64Array.from(testMetrics, (m) => m[2]),
    coef: model.coef(numComponents),
    explainedX: model.explainedX,
    explainedY: model.explainedY,
  };
  model.free();
  lap("pls");

  const pcaComponents = Math.max(2, Math.min(settings.pcaComponents, n - 1, p));
  const pcaModel = wasm.PcaModel.fit(X, n, p, pcaComponents);
  const calDiagnostics = pcaModel.diagnostics(X, n);
  const testDiagnostics = nTest ? pcaModel.diagnostics(XTest, nTest) : new Float64Array(0);
  const pca = {
    numComponents: pcaComponents,
    scores: pcaModel.scores,
    testScores: nTest ? pcaModel.transform(XTest, nTest) : new Float64Array(0),
    explainedVariance: pcaModel.explainedVariance,
    explainedVarianceRatio: pcaModel.explainedVarianceRatio,
    components: pcaModel.components,
    calT2: calDiagnostics.subarray(0, n),
    calQ: calDiagnostics.subarray(n),
    testT2: testDiagnostics.subarray(0, nTest),
    testQ: testDiagnostics.subarray(nTest),
  };
  pcaModel.free();
  lap("pca");
  timings.total = now() - start;

  return {
    settings,
    axis: study.axis.subarray(first, last),
    n,
    nTest,
    p,
    X,
    XTest,
    y,
    yTest,
    cv,
    pls,
    pca,
    componentLimit: limit,
    timings,
  };
}
