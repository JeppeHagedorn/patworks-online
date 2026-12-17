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

/** Rows `positions` of a flat row-major matrix. */
export function takeRows(matrix, positions) {
  const data = new Float64Array(positions.length * matrix.cols);
  positions.forEach((row, k) => data.set(matrix.data.subarray(row * matrix.cols, (row + 1) * matrix.cols), k * matrix.cols));
  return { data, rows: positions.length, cols: matrix.cols };
}

/**
 * The axis values to keep inside the window, as RangeSelector ranges
 * ([[low, high], ...], each inclusive, in axis order), when `excluded` (pairs of
 * axis values) removes some of them; null when nothing in the window is
 * excluded. `axis` is the window's axis.
 */
export function keptRanges(axis, excluded) {
  if (!excluded?.length) return null;
  const out = (value) => excluded.some(([a, b]) => value >= Math.min(a, b) && value <= Math.max(a, b));
  const runs = [];
  let start = -1;
  for (let j = 0; j <= axis.length; j++) {
    const keep = j < axis.length && !out(axis[j]);
    if (keep && start < 0) start = j;
    if (!keep && start >= 0) {
      runs.push([Math.min(axis[start], axis[j - 1]), Math.max(axis[start], axis[j - 1])]);
      start = -1;
    }
  }
  if (runs.length === 1 && runs[0][0] === Math.min(axis[0], axis[axis.length - 1]) && runs[0][1] === Math.max(axis[0], axis[axis.length - 1])) return null;
  return runs;
}

/**
 * Run the whole analysis.
 *
 * settings: {
 *   first, last        column window, half-open, 0-based
 *   preprocess         a preprocessing token (see parsePreprocess)
 *   ranges             null, or the axis values kept inside the window as
 *                      [[low, high], ...]: a RangeSelector after the
 *                      preprocessing (keptRanges)
 *   excluded           calibration rows (0-based) left out of every fit and
 *                      of the cross-validation; they are predicted, scored
 *                      and projected as new samples
 *   cv                 { method: "venetian"|"contiguous"|"kfold"|"loo", folds, blockSize, seed }
 *   maxComponents      largest PLS model tried
 *   numComponents      "auto" (lowest RMSECV) or a number
 *   pcaComponents      PCA components kept
 *   pcaSolver          PCA's Solver: "auto" (default) or "full" (the exact
 *                      SVD only, for certified results)
 * }
 *
 * Arrays over the calibration rows (y, X, cv.outOfFold, cv.foldIds,
 * pls.excludedPredicted, outliers.t2/q/dmodx, pca.scores, pca.calT2/calQ)
 * hold every calibration row of the study, excluded or not, in study order;
 * `excluded` marks the excluded ones (1). Out-of-fold predictions and fold
 * ids exist only for the rows that were cross-validated (NaN and -1
 * elsewhere); excludedPredicted only for the excluded rows (NaN elsewhere).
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
  const nAll = study.cal.X.rows;
  const out = new Set(settings.excluded ?? []);
  const included = [];
  const excludedRows = [];
  for (let i = 0; i < nAll; i++) (out.has(i) ? excludedRows : included).push(i);
  const curated = excludedRows.length > 0;
  const n = included.length;
  const nOut = excludedRows.length;
  const nTest = study.test.X.rows;
  const width = last - first;
  const windowed = selectColumns(study.cal.X, first, last);
  const raw = curated ? takeRows(windowed, included).data : windowed.data;
  const rawOut = takeRows(windowed, excludedRows).data;
  const yAll = Float64Array.from(study.cal.y);
  const y = curated ? Float64Array.from(included, (i) => yAll[i]) : yAll;
  const yTest = study.test.y;
  let X = raw;
  let XTest = selectColumns(study.test.X, first, last).data;
  const windowAxis = Float64Array.from(study.axis.subarray(first, last));
  const calIds = (rows) => rows.map((i) => study.cal.ids?.[i] ?? `C${i + 1}`);
  lap("window");

  // Preprocessing fitted on the calibration rows (MSC learns its reference
  // there) and applied to the test rows. Cross-validation refits it per fold.
  // Excluded variable ranges: a RangeSelector after the preprocessing, so
  // derivatives and scatter corrections still see whole spectra.
  const steps = [...preprocessSteps(settings.preprocess), ...(settings.ranges?.length ? [{ step: "RangeSelector", Ranges: settings.ranges }] : [])];
  const stepsJson = JSON.stringify(steps);
  // Engine errors name a row of the block they came from; name the sample.
  const named = (block, ids, prefix) => (error) => {
    const message = String(error?.message ?? error).replace(/row (\d+) \(0-based\)/, (_, k) => `${block} sample ${ids?.[Number(k)] ?? `${prefix}${Number(k) + 1}`}`);
    return new Error(message);
  };
  let p = width;
  let kept = null; // window columns that reach the model, when a selector drops some
  // Excluded rows that could be preprocessed (a flat spectrum cannot be
  // after SNV; it stays excluded, without prediction).
  let outOk = excludedRows.map((_, k) => k);
  let XOut = rawOut;
  const outNotes = [];
  if (steps.length) {
    let pre;
    try {
      pre = wasm.Preprocessor.fit(stepsJson, raw, n, width, windowAxis);
    } catch (error) {
      throw named("calibration", curated ? calIds(included) : study.cal.ids, "C")(error);
    }
    try {
      X = pre.transformed;
      p = pre.outputColumns;
      if (p !== width) kept = Int32Array.from(pre.kept);
      if (nTest) {
        try {
          XTest = pre.transform(XTest, nTest);
        } catch (error) {
          throw named("test", study.test.ids, "T")(error);
        }
      }
      if (nOut) {
        // One at a time, so that one excluded spectrum the chain cannot take
        // (such as a flat one before SNV) does not stop the others.
        const rowsOut = [];
        outOk = [];
        excludedRows.forEach((row, k) => {
          try {
            rowsOut.push(pre.transform(rawOut.subarray(k * width, (k + 1) * width), 1));
            outOk.push(k);
          } catch (error) {
            const id = calIds([row])[0];
            outNotes.push({ id, message: String(error?.message ?? error).replace(/row \d+ \(0-based\)/, `excluded sample ${id}`) });
          }
        });
        XOut = new Float64Array(outOk.length * p);
        rowsOut.forEach((values, k) => XOut.set(values, k * p));
      }
    } finally {
      pre.free();
    }
  }
  const axis = kept ? Float64Array.from(kept, (j) => windowAxis[j]) : windowAxis;
  const nOk = outOk.length;
  lap("preprocess");

  // Every calibration row in study order: included rows from `values` (one
  // per included row), excluded rows from `outValues` (one per excluded row
  // that could be preprocessed), NaN elsewhere.
  const spread = (values, outValues, width = 1, fill = NaN) => {
    if (!curated && width === 1) return values;
    const all = new Float64Array(nAll * width).fill(fill);
    included.forEach((row, k) => all.set(values.subarray(k * width, (k + 1) * width), row * width));
    if (outValues) outOk.forEach((k, j) => all.set(outValues.subarray(j * width, (j + 1) * width), excludedRows[k] * width));
    return all;
  };

  const { method, folds, blockSize, seed } = settings.cv;
  const foldIds = wasm.makeFoldIds(n, method, folds, blockSize, seed);
  const limit = componentLimit(foldIds, p);
  const maxComponents = Math.min(settings.maxComponents, limit);

  const cvOut = wasm.crossValidatePipeline(stepsJson, raw, y, n, width, windowAxis, foldIds, maxComponents, false);
  const outOfFold = rows(cvOut.outOfFoldPredictions, maxComponents, n);
  const cv = {
    foldIds: curated ? (() => {
      const all = new Int32Array(nAll).fill(-1);
      included.forEach((row, k) => (all[row] = foldIds[k]));
      return all;
    })() : foldIds,
    numFolds: cvOut.numFolds,
    best: cvOut.bestNumComponents,
    rmsecv: cvOut.rmsecv,
    rmsec: cvOut.rmsec,
    r2cv: cvOut.r2cv,
    biasCv: cvOut.biasCv,
    outOfFold: outOfFold.map((row) => spread(row, null)),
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
  // Excluded rows: predicted as new samples by the model of the others.
  const outPredicted = nOk ? rows(model.predictAll(XOut, nOk), maxComponents, nOk) : null;
  const excludedPredicted = Array.from({ length: maxComponents }, (_, a) => {
    const all = new Float64Array(nAll).fill(NaN);
    if (outPredicted) outOk.forEach((k, j) => (all[excludedRows[k]] = outPredicted[a][j]));
    return all;
  });
  const pls = {
    maxComponents,
    numComponents,
    maxStableComponents: model.maxStableComponents,
    fitted,
    predicted,
    excludedPredicted,
    rmsep: Float64Array.from(testMetrics, (m) => m[0]),
    r2Test: Float64Array.from(testMetrics, (m) => m[1]),
    biasTest: Float64Array.from(testMetrics, (m) => m[2]),
    coef: model.coef(numComponents),
    intercept: model.intercept(numComponents),
    explainedX: model.explainedX,
    explainedY: model.explainedY,
  };
  model.free();
  lap("pls");

  // Outlier statistics of the chosen model (PATworks sampleDiagnostics'
  // T², Q and DModX): calibration rows as the model's own rows, test rows
  // and excluded rows as new samples; limits at 95 %. VIP of the same model.
  const chosen = wasm.PlsModel.fit(X, y, n, p, numComponents, false);
  const other = new Float64Array((nTest + nOk) * p);
  if (nTest) other.set(XTest);
  if (nOk) other.set(XOut, nTest * p);
  const diagnostics = chosen.outliers(X, n, other, nTest + nOk, OUTLIER_CONFIDENCE);
  const [t2Limit, t2CalibrationLimit, qLimit, qChiSquareLimit, qPercentileLimit, dmodxLimit] = diagnostics.limits;
  const t2Other = diagnostics.t2Other;
  const qOther = diagnostics.qOther;
  const dmodxOther = diagnostics.dmodxOther;
  const outliers = {
    confidence: OUTLIER_CONFIDENCE,
    components: numComponents,
    // Calibration rows: excluded ones scored as new samples (see `excluded`).
    t2: spread(diagnostics.t2, t2Other.subarray(nTest)),
    t2Test: t2Other.subarray(0, nTest),
    q: spread(diagnostics.q, qOther.subarray(nTest)),
    qTest: qOther.subarray(0, nTest),
    dmodx: spread(diagnostics.dmodx, dmodxOther.subarray(nTest)),
    dmodxTest: dmodxOther.subarray(0, nTest),
    limits: { t2: t2Limit, t2Calibration: t2CalibrationLimit, q: qLimit, qChiSquare: qChiSquareLimit, qPercentile: qPercentileLimit, dmodx: dmodxLimit },
  };
  diagnostics.free();
  const vipOut = chosen.vip(1);
  pls.vip = Float64Array.from(vipOut.scores);
  vipOut.free();
  chosen.free();
  lap("outliers");

  const pcaComponents = Math.max(2, Math.min(settings.pcaComponents, n - 1, p));
  const pcaModel = wasm.PcaModel.fit(X, n, p, pcaComponents, settings.pcaSolver ?? "auto");
  const calDiagnostics = pcaModel.diagnostics(X, n);
  const testDiagnostics = nTest ? pcaModel.diagnostics(XTest, nTest) : new Float64Array(0);
  const outDiagnostics = nOk ? pcaModel.diagnostics(XOut, nOk) : new Float64Array(0);
  const pca = {
    numComponents: pcaComponents,
    scores: spread(pcaModel.scores, nOk ? pcaModel.transform(XOut, nOk) : null, pcaComponents),
    testScores: nTest ? pcaModel.transform(XTest, nTest) : new Float64Array(0),
    explainedVariance: pcaModel.explainedVariance,
    explainedVarianceRatio: pcaModel.explainedVarianceRatio,
    components: pcaModel.components,
    mean: pcaModel.mean,
    calT2: spread(calDiagnostics.subarray(0, n), outDiagnostics.subarray(0, nOk)),
    calQ: spread(calDiagnostics.subarray(n), outDiagnostics.subarray(nOk)),
    testT2: testDiagnostics.subarray(0, nTest),
    testQ: testDiagnostics.subarray(nTest),
  };
  pcaModel.free();
  lap("pca");
  timings.total = now() - start;

  return {
    settings,
    axis,
    // Window columns (0-based) that reach the model; null when all do.
    kept,
    n: nAll,
    nIncluded: n,
    nTest,
    p,
    X: spread(X, XOut, p),
    XTest,
    y: yAll,
    yTest,
    excluded: Uint8Array.from({ length: nAll }, (_, i) => (out.has(i) ? 1 : 0)),
    excludedNotes: outNotes,
    cv,
    pls,
    pca,
    outliers,
    componentLimit: limit,
    timings,
  };
}
