// One fit for the page and for scripts: how a PLS, PCR or PLS-DA model, its
// cross-validation, its predictions with every number of components and its
// outlier statistics are asked of the engine, and how the answers are read.
// analysis.js (the page's worker) and patworks.js (the public API) both call
// these functions, so a setting cannot come to mean one thing on the page and
// another in a script (tools/check_one_fit.mjs compares the two bit for bit).
//
// It imports nothing, as the page's worker loads it before the first model:
// callers pass the engine's modules, `engine` the start module and `extra`
// the extras module. What to fit, what to refuse and in which words is the
// caller's: patworks.js by the contract and with typed errors, analysis.js by
// the page's own rules. An engine error passes as it is.
//
// m         a model step as pls(), pcr(), mlr() and plsda() make it
// steps     the preprocessing as the engine reads it (JSON)
// data      { X (row-major), y, rows, cols, axis }; a Dataset is one

/**
 * The least and the greatest of `values` (an array or an iterator), as
 * Math.min and Math.max give them: Math.max(...values) passes every value as an
 * argument, and engines refuse that from 65,536 values (Safari) or about 1.2e5.
 */
export function least(values) {
  let out = Infinity;
  for (const v of values) out = Math.min(out, v);
  return out;
}
export function greatest(values) {
  let out = -Infinity;
  for (const v of values) out = Math.max(out, v);
  return out;
}

/** The regression models by their step: the engine's name for the fold loop, and the fit. */
export const REGRESSIONS = Object.freeze({
  pls1: { engine: "pls", fit: (engine, m, X, y, rows, cols) => engine.PlsModel.fit(X, y, rows, cols, m.components, m.scale) },
  pcr: { engine: "pcr", fit: (engine, m, X, y, rows, cols) => engine.PcrModel.fit(X, y, rows, cols, m.components, m.fitIntercept, m.scale) },
  mlr: { engine: "mlr", fit: (engine, m, X, y, rows, cols) => engine.MlrModel.fit(X, y, rows, cols, m.fitIntercept, m.scale) },
});

/** Labels as the engine reads them: JSON, with NaN and undefined as null and the infinities as the engine's own tokens (JSON would make them null, which is "missing"). */
export const labelJSON = (labels) =>
  `[${Array.from(labels, (v) => (v === Infinity ? "Infinity" : v === -Infinity ? "-Infinity" : JSON.stringify(v ?? null))).join(",")}]`;

/** Fit a PLS-DA on `classes`, a label per row. */
export const fitClasses = (extra, m, X, classes, rows, cols) => extra.PlsdaModel.fit(X, rows, cols, labelJSON(classes), m.components, m.scale, m.algorithm);

/** Fit preprocessing steps of the start module; the handle has the transformed rows (transformed, outputColumns, kept, axis). */
export const fitChain = (engine, steps, { X, rows, cols, axis }) => engine.Preprocessor.fit(steps, X, rows, cols, Float64Array.from(axis));

/** A flat answer of the engine, a block of `width` values per number of components, as one view per number. */
export const perCount = (flat, count, width) => Array.from({ length: count }, (_, a) => flat.subarray(a * width, (a + 1) * width));

/** The predictions of a fitted model with 1 to `count` components, one view per number. */
export const predictCounts = (model, X, rows, count) => perCount(model.predictAll(X, rows), count, rows);

/** The class labels a fitted PLS-DA gives with 1 to `count` components (they are nested: those of k components are a k-component model's). `classes` in the model's order. */
export const labelCounts = (model, classes, X, rows, count) => perCount(model.predictClassPath(X, rows), count, rows).map((codes) => Array.from(codes, (k) => classes[k]));

/**
 * The engine's cross-validation of a regression with 1 to m.components
 * components (mlr: one entry). Leading row-wise steps run once on all rows;
 * steps that learn from the data, and the model's centring, are fitted in every
 * training fold. `crossValidate`: engine.crossValidateModel, or the extras
 * module's loop for a chain that needs it. `best` is the number of components
 * with the lowest RMSECV; outOfFold holds views, one per number.
 */
export function crossValidateRegression(crossValidate, steps, m, data, foldIds) {
  const components = m.components ?? 1;
  const out = crossValidate(steps, REGRESSIONS[m.op].engine, data.X, data.y, data.rows, data.cols, Float64Array.from(data.axis), foldIds, components, m.fitIntercept ?? true, m.scale);
  try {
    const { numFolds, maxComponents, bestNumComponents: best, rmsecv, rmsec, r2cv, biasCv } = out;
    return { numFolds, maxComponents, best, rmsecv, rmsec, r2cv, biasCv, outOfFold: perCount(out.outOfFoldPredictions, components, data.rows) };
  } finally {
    out.free();
  }
}

/**
 * The engine's PLS-DA path search: `candidates` (JSON, a list of steps each)
 * with every number in `components`, over the folds. Returns the engine's
 * search, for the caller to read and free. As PATworks' plsdaPathSearch:
 * `direction` "auto", `aggregation` "pooled", no tolerance and no weights
 * unless given; a combination that fails is recorded, with errorAction "error"
 * it ends the search.
 */
export function searchClasses(extra, candidates, m, data, classes, foldIds, components, { scoring, direction = "auto", aggregation = "pooled", scoreTolerance = NaN, weights = new Float64Array(0), errorAction }) {
  return extra.plsdaPathSearch(
    candidates,
    data.X,
    data.rows,
    data.cols,
    Float64Array.from(data.axis),
    labelJSON(classes),
    foldIds,
    Float64Array.from(components),
    m.scale,
    m.algorithm,
    scoring,
    direction,
    aggregation,
    scoreTolerance,
    weights,
    errorAction !== "error",
  );
}

/**
 * A searchClasses() of one candidate with 1 to `count` components, read and
 * freed: the engine's `summary`, `scores` (the scoring metric per number, NaN
 * where it has no value) and `outOfFold` (the held-out labels per number).
 */
export function readClassSearch(search, count) {
  try {
    const summary = JSON.parse(search.summary);
    const outOfFold = Array.from({ length: count }, (_, a) => Array.from(search.predictions(a), (k) => summary.classes[k]));
    return { summary, scores: Float64Array.from(summary.rows, (r) => r.selectionScore ?? NaN), outOfFold };
  } finally {
    search.free();
  }
}

/** A classification metric of `predicted` against `truth`, pooled over all rows, with the confusion matrix and its class order (`order`, a list, or the engine's). */
export const classMetric = (engine, truth, predicted, metric, weights = new Float64Array(0), order = null) =>
  JSON.parse(engine.classificationMetric(labelJSON(truth), labelJSON(predicted), metric, weights, order ? labelJSON(order) : ""));

/** The three metrics per number of components of `path` (labels per number). `measure`: classMetric's (truth, predicted, metric). An undefined one (MCC of a constant prediction, null from the engine) is NaN, as in PATworks. */
export const classCurves = (measure, truth, path) =>
  Object.fromEntries(["accuracy", "balancedAccuracy", "mcc"].map((metric) => [metric, Float64Array.from(path, (labels) => measure(truth, labels, metric).value ?? NaN)]));

/**
 * Hotelling T², Q and DModX of a fitted PLS, PCR or PLS-DA: `own` the calibration rows
 * `X` as the model's own, `other` the rows `XOther` as new samples, and their
 * limits at `confidence` (from the calibration rows).
 */
export function outlierStatistics(model, X, rows, XOther, otherRows, confidence) {
  const out = model.outliers(X, rows, XOther, otherRows, confidence);
  try {
    const [t2, t2Calibration, q, qChiSquare, qPercentile, dmodx] = out.limits;
    return {
      limits: { t2, t2Calibration, q, qChiSquare, qPercentile, dmodx },
      own: { t2: out.t2, q: out.q, dmodx: out.dmodx },
      other: { t2: out.t2Other, q: out.qOther, dmodx: out.dmodxOther },
    };
  } finally {
    out.free();
  }
}
