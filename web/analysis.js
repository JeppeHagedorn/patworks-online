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

// ------------------------------------------------------------ preprocessing
//
// The page's preprocessing is one string, kept in the address, saved
// analyses and blind records: "none", or up to one scatter correction and one
// Savitzky-Golay derivative joined by ">", applied in that order:
//   "snv", "msc", "sg(15,2,1)", "snv>sg(15,2,1)", "msc>sg(21,2,2)"
// sg(window, polynomial order, derivative): odd window 5-51, order 2 (the
// order the controls use), derivative 1 or 2.

const SCATTER = { snv: { step: "SNV" }, msc: { step: "MSC" } };
const SG = /^sg\((\d+),(\d+),(\d+)\)$/;

/** The token's parts: { scatter: "snv" | "msc" | null, sg: { window, order, derivative } | null }, or null if invalid. */
export function parsePreprocess(token) {
  if (typeof token !== "string") return null;
  if (token === "none") return { scatter: null, sg: null };
  const parts = token.split(">");
  if (parts.length > 2) return null;
  let scatter = null;
  let sg = null;
  for (const [k, part] of parts.entries()) {
    if (Object.hasOwn(SCATTER, part) && k === 0 && !scatter) scatter = part;
    else {
      const m = SG.exec(part);
      if (!m || sg || k !== parts.length - 1) return null;
      const [window, order, derivative] = m.slice(1).map(Number);
      // Order 2 only: the page's controls cannot show another order, so a
      // link or file with one would change silently on the next click.
      const valid = window % 2 === 1 && window >= 5 && window <= 51 && order === 2 && derivative >= 1 && derivative <= 2;
      if (!valid) return null;
      sg = { window, order, derivative };
    }
  }
  return { scatter, sg };
}

export const isPreprocessToken = (token) => parsePreprocess(token) !== null;

/** The token built from its parts (the inverse of parsePreprocess). */
export function preprocessToken({ scatter = null, sg = null }) {
  const parts = [...(scatter ? [scatter] : []), ...(sg ? [`sg(${sg.window},${sg.order},${sg.derivative})`] : [])];
  return parts.length ? parts.join(">") : "none";
}

/** Engine step specifications (see crates/patworks-core/src/preprocess.rs). */
export function preprocessSteps(token) {
  const parsed = parsePreprocess(token);
  if (!parsed) throw new Error(`Unknown preprocessing "${token}".`);
  return [
    ...(parsed.scatter ? [SCATTER[parsed.scatter]] : []),
    ...(parsed.sg ? [{ step: "SavGol", Window: parsed.sg.window, PolyOrder: parsed.sg.order, Derivative: parsed.sg.derivative, PaddingMode: "nearest" }] : []),
  ];
}

/** Words for the token, e.g. "SNV, 1st derivative (SG 15, order 2)". */
export function describePreprocess(token) {
  const parsed = parsePreprocess(token);
  if (!parsed || (!parsed.scatter && !parsed.sg)) return "no preprocessing";
  return [
    ...(parsed.scatter ? [parsed.scatter.toUpperCase()] : []),
    ...(parsed.sg ? [`${parsed.sg.derivative === 1 ? "1st" : "2nd"} derivative (SG ${parsed.sg.window}, order ${parsed.sg.order})`] : []),
  ].join(", ");
}

/** Confidence of the outlier limits shown in the page. */
export const OUTLIER_CONFIDENCE = 0.95;

/**
 * Run the whole analysis.
 *
 * settings: {
 *   first, last        column window, half-open, 0-based
 *   preprocess         a preprocessing token (see parsePreprocess)
 *   cv                 { method: "venetian"|"contiguous"|"kfold"|"loo", folds, blockSize, seed }
 *   maxComponents      largest PLS model tried
 *   numComponents      "auto" (lowest RMSECV) or a number
 *   pcaComponents      PCA components kept
 *   pcaSolver          PCA's Solver: "auto" (default) or "full" (the exact
 *                      SVD only, for certified results)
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
  const raw = selectColumns(study.cal.X, first, last).data;
  let X = raw;
  let XTest = selectColumns(study.test.X, first, last).data;
  const axis = study.axis.subarray(first, last);
  lap("window");

  // Preprocessing fitted on the calibration rows (MSC learns its reference
  // there) and applied to the test rows. Cross-validation refits it per fold.
  const stepsJson = JSON.stringify(preprocessSteps(settings.preprocess));
  // Engine errors name a row of the block they came from; name the sample.
  const named = (block, ids, prefix) => (error) => {
    const message = String(error?.message ?? error).replace(/row (\d+) \(0-based\)/, (_, k) => `${block} sample ${ids?.[Number(k)] ?? `${prefix}${Number(k) + 1}`}`);
    return new Error(message);
  };
  if (stepsJson !== "[]") {
    let pre;
    try {
      pre = wasm.Preprocessor.fit(stepsJson, raw, n, p, Float64Array.from(axis));
    } catch (error) {
      throw named("calibration", study.cal.ids, "C")(error);
    }
    try {
      X = pre.transformed;
      if (nTest) {
        try {
          XTest = pre.transform(XTest, nTest);
        } catch (error) {
          throw named("test", study.test.ids, "T")(error);
        }
      }
    } finally {
      pre.free();
    }
  }
  lap("preprocess");

  const { method, folds, blockSize, seed } = settings.cv;
  const foldIds = wasm.makeFoldIds(n, method, folds, blockSize, seed);
  const limit = componentLimit(foldIds, p);
  const maxComponents = Math.min(settings.maxComponents, limit);

  const cvOut = wasm.crossValidatePipeline(stepsJson, raw, y, n, p, Float64Array.from(axis), foldIds, maxComponents, false);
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

  // Outlier statistics of the chosen model (PATworks sampleDiagnostics'
  // T², Q and DModX): calibration rows as the model's own rows, test rows as
  // new samples; limits at 95 %.
  const chosen = wasm.PlsModel.fit(X, y, n, p, numComponents, false);
  const diagnostics = chosen.outliers(X, n, nTest ? XTest : new Float64Array(0), nTest, OUTLIER_CONFIDENCE);
  const [t2Limit, t2CalibrationLimit, qLimit, qChiSquareLimit, qPercentileLimit, dmodxLimit] = diagnostics.limits;
  const outliers = {
    confidence: OUTLIER_CONFIDENCE,
    components: numComponents,
    t2: diagnostics.t2,
    t2Test: diagnostics.t2Other,
    q: diagnostics.q,
    qTest: diagnostics.qOther,
    dmodx: diagnostics.dmodx,
    dmodxTest: diagnostics.dmodxOther,
    limits: { t2: t2Limit, t2Calibration: t2CalibrationLimit, q: qLimit, qChiSquare: qChiSquareLimit, qPercentile: qPercentileLimit, dmodx: dmodxLimit },
  };
  diagnostics.free();
  chosen.free();
  lap("outliers");

  const pcaComponents = Math.max(2, Math.min(settings.pcaComponents, n - 1, p));
  const pcaModel = wasm.PcaModel.fit(X, n, p, pcaComponents, settings.pcaSolver ?? "auto");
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
    axis,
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
    outliers,
    componentLimit: limit,
    timings,
  };
}
