// The page's fit as it was before fit-core.js: analyze() of web/analysis.js at
// b30f058, word for word, with the helpers of that file it kept to itself
// (those it exports are unchanged and imported). It calls the engine directly,
// so tools/check_one_fit.mjs can hold the shared fit against a route that does
// not go through it. Not for new code; it can go once recipes in the page
// (docs/PORTING.md) are done.

import { BATCH_UNITS, batchScores, bestByUnit, equalBatchScales } from "../web/batches.js";
import {
  OUTLIER_CONFIDENCE, VAN_DER_VOET, canonicalClasses, classLabelsOf, compareClasses, componentLimit, isModelKind, parseClasses, preprocessAxisProblem, preprocessSteps,
  replicateUnits, selectColumns, takeRows, thresholdNames, vanDerVoetChoice,
} from "../web/analysis.js";

const now = () => performance.now();

const rows = (flat, count, width) =>
  Array.from({ length: count }, (_, a) => flat.subarray(a * width, (a + 1) * width));

const modelKind = (value) => {
  if (value === undefined || value === null) return "pls";
  if (!isModelKind(value)) throw new Error(`Unknown model "${value}".`);
  return value;
};
/** The rank an engine TooManyComponents error names, or null. */
const rankIn = (error) => {
  const m = /numerical rank \((\d+)\)/.exec(String(error?.message ?? error));
  return m ? Number(m[1]) : null;
};

/** Labels as the engine reads them (JSON). */
const labelsJson = (labels) => JSON.stringify(Array.from(labels));

const sortClasses = (list) => [...new Set(list)].sort(compareClasses);

/** Folds made by the caller (whole batches), checked: one number per row of the model, 0 to K - 1, every fold with rows. */
function suppliedFolds(ids, n) {
  if (ids.length !== n) throw new Error(`${ids.length} fold numbers for ${n} calibration rows of the model.`);
  const used = new Set(ids);
  if (used.size < 2) throw new Error("Cross-validation needs at least two folds.");
  for (let fold = 0; fold < used.size; fold++) if (!used.has(fold)) throw new Error(`The folds are not numbered 0 to ${used.size - 1}: fold ${fold} has no rows.`);
  return Uint32Array.from(ids);
}

/** The batches of settings.batches and the unit, checked; null without batches. `cal`: the codes of the rows of the model. */
function batchSettings({ batches, unit }, nAll, nTest, included) {
  if (!batches) {
    if (unit !== undefined) throw new Error("A scoring unit needs batches.");
    return null;
  }
  if (batches.cal.length !== nAll || batches.test.length !== nTest) throw new Error(`Batches for ${batches.cal.length} calibration and ${batches.test.length} test rows; the study has ${nAll} and ${nTest}.`);
  // A name would become code 0 in the Uint32Array below, and with it every batch the same one.
  for (const [side, codes] of [["calibration", batches.cal], ["test", batches.test]]) {
    const wrong = Array.from(codes).findIndex((code) => !(Number.isInteger(code) && code >= 0 && code <= 0xffffffff));
    if (wrong >= 0) throw new Error(`The batch of ${side} row ${wrong + 1} is ${JSON.stringify(codes[wrong])}, not a code (a whole number from 0, as batches.js batchCodes gives).`);
  }
  if (!BATCH_UNITS.includes(unit)) throw new Error(`Unknown scoring unit "${unit}".`);
  return { unit, cal: Uint32Array.from(included, (i) => batches.cal[i]), test: batches.test };
}

/** The error of every component count in the three units: { batch, row, mean }, each a Float64Array. */
function unitCurves(reference, predictions, codes) {
  const scores = predictions.map((values) => batchScores(values.map((v, i) => v - reference[i]), codes));
  return Object.fromEntries(BATCH_UNITS.map((unit) => [unit, Float64Array.from(scores, (s) => s[unit])]));
}

export function analyze(wasm, study, settings, extra = null) {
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
  const axisProblem = preprocessAxisProblem(settings.preprocess, windowAxis, settings.axisUnit ?? "");
  if (axisProblem) throw new Error(axisProblem);
  const calIds = (rows) => rows.map((i) => study.cal.ids?.[i] ?? `C${i + 1}`);
  lap("window");

  // Preprocessing fitted on the calibration rows (MSC learns its reference
  // there) and applied to the test rows. Cross-validation refits it per fold.
  // Excluded variable ranges: a RangeSelector after the baseline, scatter
  // correction and derivative, so that they still see whole spectra, and
  // before the scaling (see preprocessCalls).
  const steps = preprocessSteps(settings.preprocess, settings.ranges);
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
  // Two stages: the leading row-wise steps (each output row depends on its
  // own spectrum alone: the baselines, SNV, RNV, the derivatives, the
  // RangeSelector), then the rest (steps that learn from the calibration
  // rows, and whatever follows them). The cross-validation below takes the
  // output of the first stage with the steps of the second: the engine
  // applies leading row-wise steps once to all rows anyway, so the numbers
  // are the same bit for bit, and a slow baseline runs once, not twice.
  const rowwise = steps.length ? wasm.rowwiseSteps(stepsJson) : new Uint8Array(0);
  let lead = 0;
  while (lead < steps.length && rowwise[lead]) lead++;
  const stages = [steps.slice(0, lead), steps.slice(lead)].filter((stage) => stage.length);
  let cvInput = { stepsJson, X: raw, cols: width, axis: windowAxis };
  let stageAxis = windowAxis;
  // Excluded rows still in the chain, as row-major spectra of the current stage.
  let outRows = excludedRows.map((_, k) => rawOut.subarray(k * width, (k + 1) * width));
  for (const [s, stage] of stages.entries()) {
    const json = JSON.stringify(stage);
    let pre;
    try {
      pre = wasm.Preprocessor.fit(json, X, n, p, stageAxis);
    } catch (error) {
      throw named("calibration", curated ? calIds(included) : study.cal.ids, "C")(error);
    }
    try {
      const cols = pre.outputColumns;
      if (cols !== p) {
        const stageKept = pre.kept;
        kept = Int32Array.from(stageKept, (j) => (kept ? kept[j] : j));
      }
      X = pre.transformed;
      stageAxis = Float64Array.from(pre.axis);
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
        const okNow = [];
        const rowsNow = [];
        outOk.forEach((k, j) => {
          try {
            rowsNow.push(pre.transform(outRows[j], 1));
            okNow.push(k);
          } catch (error) {
            const id = calIds([excludedRows[k]])[0];
            outNotes.push({ id, message: String(error?.message ?? error).replace(/row \d+ \(0-based\)/, `excluded sample ${id}`) });
          }
        });
        outOk = okNow;
        outRows = rowsNow;
      }
      p = cols;
      // The first stage done, cross-validation starts from its output.
      if (s === 0 && lead > 0) cvInput = { stepsJson: JSON.stringify(steps.slice(lead)), X, cols: p, axis: stageAxis };
    } finally {
      pre.free();
    }
  }
  if (stages.length && nOut) {
    XOut = new Float64Array(outOk.length * p);
    outRows.forEach((values, k) => XOut.set(values, k * p));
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
  const foldIds = settings.cv.foldIds ? suppliedFolds(settings.cv.foldIds, n) : wasm.makeFoldIds(n, method, folds, blockSize, seed);
  const batches = batchSettings(settings, nAll, nTest, included);
  const limit = componentLimit(foldIds, p);
  let maxComponents = Math.min(settings.maxComponents, limit);
  const kind = modelKind(settings.model);
  if (kind === "plsda") {
    lap("crossValidation");
    return classify(wasm, extra, study, settings, {
      timings, lap, start, X, XTest, XOut, n, nAll, nTest, nOk, p, axis, kept, included, excludedRows, outOk, outNotes, curated, out, yAll, yTest, foldIds, cvInput, maxComponents, limit, spread,
    });
  }

  // The engine's fold loop, as patworks.js crossValidate calls it: steps
  // that learn from the data (MSC, EMSC, the scalers) and the model's
  // centring are fitted inside every training fold. PCR refuses more
  // components than the numerical rank of a training fold (after SNV, for
  // example, a narrow window has rank one below its variable count): the
  // curve then stops at that rank, which the engine names.
  let rankLimit = null;
  const crossValidate = (count) => wasm.crossValidateModel(cvInput.stepsJson, kind, cvInput.X, y, n, cvInput.cols, cvInput.axis, foldIds, count, true, false);
  let cvOut;
  try {
    cvOut = crossValidate(maxComponents);
  } catch (error) {
    const rank = kind === "pcr" ? rankIn(error) : null;
    if (!rank || rank >= maxComponents) throw error;
    rankLimit = rank;
    maxComponents = rank;
    cvOut = crossValidate(maxComponents);
  }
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
  let unitCv = null;
  if (batches) {
    unitCv = { ...unitCurves(y, outOfFold, batches.cal), row: cv.rmsecv };
    cv.best = bestByUnit(unitCv)[batches.unit];
  }
  if (settings.numComponents === "vandervoet") {
    if (!extra) throw new Error("The van der Voet rule needs the engine's extras module.");
    if (batches?.unit === "mean") throw new Error("The van der Voet rule has no form for the mean of the batches' errors.");
    const { codes, units } = batches ? replicateUnits(batches.cal, Array.from(batches.cal.keys())) : replicateUnits(study.cal.groups ?? null, Array.from(included));
    const v = VAN_DER_VOET;
    // Every batch equal: the test compares sums over rows, so each row's error is scaled to its batch's share.
    const scales = batches?.unit === "batch" ? equalBatchScales(batches.cal) : null;
    const scaled = scales ? (values) => values.map((value, i) => value * scales[i]) : (values) => values;
    const chosen = vanDerVoetChoice(batches ? unitCv[batches.unit] : cv.rmsecv, units, (k, best) => extra.randomizationTest(scaled(y), scaled(outOfFold[k]), scaled(outOfFold[best]), n, 1, codes ?? new Uint32Array(0), "squared", v.tail, v.numPermutations, v.seed)[0]);
    cv.vanDerVoet = { ...chosen, components: chosen.index + 1, grouped: Boolean(codes) };
  }
  lap("crossValidation");

  const numComponents =
    settings.numComponents === "auto" ? cv.best : settings.numComponents === "vandervoet" ? cv.vanDerVoet.components : Math.max(1, Math.min(settings.numComponents, maxComponents));
  const fitModel = (count) => (kind === "pcr" ? wasm.PcrModel.fit(X, y, n, p, count, true, false) : wasm.PlsModel.fit(X, y, n, p, count, false));
  const model = fitModel(maxComponents);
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
  // The chosen model's errors with their SEP and RPD (the reference SD of the
  // same rows over their RMSE): calibration fit, cross-validation and test.
  const statistics = (reference, values) => {
    const [, rmse, , r2, sep, , , bias, rpd, , referenceSD] = wasm.regressionScores(reference, values, new Float64Array(0), true);
    return { n: reference.length, rmse, bias, sep, r2, referenceSD, rpd };
  };
  const stats = {
    calibration: statistics(y, fitted[numComponents - 1]),
    crossValidation: statistics(y, outOfFold[numComponents - 1]),
    test: nTest ? statistics(yTest, predicted[numComponents - 1]) : null,
  };
  let unitResult = null;
  if (batches) {
    const unitC = { ...unitCurves(y, fitted, batches.cal), row: cv.rmsec };
    const rmsep = Float64Array.from(testMetrics, (m) => m[0]);
    const unitP = nTest ? { ...unitCurves(yTest, predicted, batches.test), row: rmsep } : { batch: rmsep, row: rmsep, mean: rmsep };
    const best = bestByUnit(unitCv);
    unitResult = Object.fromEntries(BATCH_UNITS.map((unit) => [unit, { rmsec: unitC[unit], rmsecv: unitCv[unit], rmsep: unitP[unit], best: best[unit] }]));
  }
  // PCR: the share of the y variance its calibration fit explains is its
  // calibration R² (as PLS's explainedY), one increment per component.
  const r2Cal = kind === "pcr" ? fitted.map((row) => wasm.regressionMetrics(y, row)[1]) : null;
  // `pls` holds the regression model on screen, PLS or PCR (`model`).
  const pls = {
    model: kind,
    rankLimit,
    maxComponents,
    numComponents,
    maxStableComponents: kind === "pls" ? model.maxStableComponents : null,
    fitted,
    predicted,
    excludedPredicted,
    rmsep: Float64Array.from(testMetrics, (m) => m[0]),
    r2Test: Float64Array.from(testMetrics, (m) => m[1]),
    biasTest: Float64Array.from(testMetrics, (m) => m[2]),
    coef: model.coef(numComponents),
    intercept: model.intercept(numComponents),
    stats,
    explainedX: kind === "pcr" ? Float64Array.from(model.explainedVarianceRatio) : model.explainedX,
    explainedY: kind === "pcr" ? Float64Array.from(r2Cal, (r2, a) => r2 - (a ? r2Cal[a - 1] : 0)) : model.explainedY,
  };
  model.free();
  lap("pls");

  // Outlier statistics of the chosen model (PATworks sampleDiagnostics'
  // T², Q and DModX): calibration rows as the model's own rows, test rows
  // and excluded rows as new samples; limits at 95 %. A PCR's are those of
  // the PCA of the spectra it regresses on. VIP of the same model (PLS only).
  const chosen = fitModel(numComponents);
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
  if (kind === "pls") {
    const vipOut = chosen.vip(1);
    pls.vip = Float64Array.from(vipOut.scores);
    vipOut.free();
  } else {
    pls.vip = null;
  }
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
    ...(unitResult ? { units: unitResult } : {}),
    pls,
    pca,
    outliers,
    componentLimit: limit,
    timings,
  };
}

function classify(wasm, extra, study, settings, c) {
  if (!extra) throw new Error("PLS-DA needs the engine's extras module, which is not loaded.");
  const def = parseClasses(settings.classes);
  if (!def) throw new Error(`Unknown class definition "${settings.classes}".`);
  const { timings, lap, X, XTest, XOut, n, nAll, nTest, nOk, p, included, excludedRows, outOk, curated, foldIds, cvInput, spread } = c;
  let maxComponents = c.maxComponents;
  const calAll = classLabelsOf(def, study.cal.y, study.cal.classes);
  const cal = curated ? included.map((i) => calAll[i]) : calAll;
  const testTruth = nTest ? classLabelsOf(def, c.yTest, study.test.classes) : [];
  const present = sortClasses(cal);
  if (present.length < 2) {
    throw new Error(`PLS-DA needs at least two classes among the calibration rows of the model; ${present.length ? `they are all "${present[0]}"` : "there are none"}.${def.kind === "cut" ? " Move the cut points inside the range of the calibration references." : ""}`);
  }
  // Display order: the thresholds from the lowest, or the engine's order.
  const named = def.kind === "cut" ? thresholdNames(def.cuts) : null;
  const ordered = (labels) => (named ? named.filter((name) => labels.includes(name)) : sortClasses(labels));
  const cuts = def.kind === "cut" ? def.cuts : null;

  // Cross-validation: plsdaPathSearch over 1..maxComponents, one candidate (the steps after the row-wise ones).
  const components = Float64Array.from({ length: maxComponents }, (_, a) => a + 1);
  const search = extra.plsdaPathSearch(`[${cvInput.stepsJson}]`, cvInput.X, n, cvInput.cols, cvInput.axis, labelsJson(cal), foldIds, components, false, 1, "balancedAccuracy", "auto", "pooled", NaN, new Float64Array(0), false);
  let summary;
  let outOfFold;
  try {
    summary = JSON.parse(search.summary);
    outOfFold = Array.from(components, (_, a) => Array.from(search.predictions(a), (k) => summary.classes[k]));
  } finally {
    search.free();
  }
  const metric = (truth, predicted, name) => {
    const value = JSON.parse(wasm.classificationMetric(labelsJson(truth), labelsJson(predicted), name, new Float64Array(0), "")).value;
    return value ?? NaN;
  };
  const curve = (truth, path) => ({
    accuracy: Float64Array.from(path, (labels) => metric(truth, labels, "accuracy")),
    balancedAccuracy: Float64Array.from(path, (labels) => metric(truth, labels, "balancedAccuracy")),
    mcc: Float64Array.from(path, (labels) => metric(truth, labels, "mcc")),
  });
  const cvCurve = curve(cal, outOfFold);
  const best = summary.bestNumComponents;
  lap("crossValidation");

  const numComponents = settings.numComponents === "auto" ? best : Math.max(1, Math.min(settings.numComponents, maxComponents));
  const model = extra.PlsdaModel.fit(X, n, p, labelsJson(cal), maxComponents, false, 1);
  let classes;
  let path;
  let scores;
  let centroids;
  let maxStable;
  let explainedX;
  try {
    classes = JSON.parse(model.classes);
    const classPath = (x, rows) => {
      if (!rows) return Array.from(components, () => []);
      const flat = model.predictClassPath(x, rows);
      return Array.from(components, (_, a) => Array.from(flat.subarray(a * rows, (a + 1) * rows), (k) => classes[k]));
    };
    path = { test: classPath(XTest, nTest), out: classPath(XOut, nOk) };
    // Scores (rows x components) of the calibration rows of the model, then of the test and excluded rows.
    scores = { cal: Float64Array.from(model.scores), test: nTest ? model.transform(XTest, nTest) : new Float64Array(0), out: nOk ? model.transform(XOut, nOk) : new Float64Array(0) };
    centroids = Float64Array.from(model.centroids);
    maxStable = model.maxStableComponents;
    explainedX = Float64Array.from(model.explainedX);
  } finally {
    model.free();
  }
  const testCurve = nTest ? curve(testTruth, path.test) : { accuracy: new Float64Array(maxComponents).fill(NaN), balancedAccuracy: new Float64Array(maxComponents).fill(NaN), mcc: new Float64Array(maxComponents).fill(NaN) };
  // The confusion matrix (true classes in rows) and the report of one count, over the classes present, in display order.
  const scoreOf = (truth, predicted) => {
    const order = ordered([...truth, ...predicted]);
    const details = JSON.parse(wasm.classificationMetric(labelsJson(truth), labelsJson(predicted), "accuracy", new Float64Array(0), labelsJson(order)));
    const report = JSON.parse(wasm.classificationReport(labelsJson(truth), labelsJson(predicted), labelsJson(order), new Uint8Array(0), 0));
    return { classes: details.classOrder, confusion: details.confusionMatrix, report };
  };
  // Every calibration row in study order: out-of-fold (rows of the model) or as a new sample (excluded rows; null without one).
  const calLabels = (a) => {
    const all = new Array(nAll).fill(null);
    included.forEach((row, k) => (all[row] = outOfFold[a][k]));
    outOk.forEach((k, j) => (all[excludedRows[k]] = path.out[a][j]));
    return all;
  };
  lap("pls");

  // The PCA of the preprocessed calibration rows, as for the regression models.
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
  timings.total = performance.now() - c.start;

  const width = maxComponents;
  return {
    settings,
    axis: c.axis,
    kept: c.kept,
    n: nAll,
    nIncluded: n,
    nTest,
    p,
    X: spread(X, XOut, p),
    XTest,
    y: c.yAll,
    yTest: c.yTest,
    excluded: Uint8Array.from({ length: nAll }, (_, i) => (c.out.has(i) ? 1 : 0)),
    excludedNotes: c.outNotes,
    cv: {
      foldIds: curated ? (() => {
        const all = new Int32Array(nAll).fill(-1);
        included.forEach((row, k) => (all[row] = foldIds[k]));
        return all;
      })() : foldIds,
      numFolds: summary.numFolds,
      best,
      // The curves over 1..maxComponents of the out-of-fold classes (rows of the model).
      ...cvCurve,
      // The selection score of the engine's search (balanced accuracy), as pw.crossValidate's `scores`.
      scores: Float64Array.from(summary.rows, (r) => r.selectionScore ?? NaN),
    },
    // `pls` holds the model on screen (as for PLS and PCR): here the classifier.
    pls: {
      model: "plsda",
      rankLimit: null,
      maxComponents,
      numComponents,
      maxStableComponents: maxStable,
      explainedX,
    },
    classes: {
      definition: canonicalClasses(settings.classes),
      cuts,
      // Every class the model knows (the engine's order), and the display order of the calibration classes.
      model: classes,
      order: ordered(calAll),
      // Every calibration row's true class (study order); the test rows' (hidden while blind on the page).
      truth: calAll,
      testTruth,
      // Per count: every calibration row's class (out-of-fold, or as a new sample), the test rows' classes.
      calibration: Array.from(components, (_, a) => calLabels(a)),
      test: path.test,
      testCurve,
      // The confusion matrices and reports with the chosen count.
      cvScore: scoreOf(cal, outOfFold[numComponents - 1]),
      testScore: nTest ? scoreOf(testTruth, path.test[numComponents - 1]) : null,
      // Scores of the model (rows x maxComponents): calibration rows of the model, test rows, excluded rows; and the class centroids.
      scores: { columns: width, cal: spread(scores.cal, scores.out, width), test: scores.test },
      centroids,
    },
    pca,
    outliers: null,
    componentLimit: c.limit,
    timings,
  };
}
