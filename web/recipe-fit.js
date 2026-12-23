// The fit of a recipe whose steps the page's controls cannot show. The page's
// worker loads this module, and with it the whole public API (patworks.js),
// when the first such recipe is fitted; the page itself does when no worker
// can start.
//
// The numbers are those of pw.crossValidate and of the pipeline's fit, as a
// script gets them: the folds, the chain and the models are made here through
// the API, and analyze() (analysis.js) takes them from there. So everything
// after the fit (scores per batch, outlier statistics, VIP, PCA, the class
// view) is the same code for every model of the page.
// tools/check_recipe_page.mjs compares the two bit for bit.
//
// No DOM: tools/check_recipe_page.mjs runs it under Node.

import * as pw from "./patworks.js";
import { analyze, calibrationClasses } from "./analysis.js";

/** The words of an API error without PATworks' id and without the advice on options, which are for scripts. */
const plainWords = (error) => String(error?.message ?? error).replace(/ ?\(patworks:[\w:]+\)\.?$/, "").replace(/ ?Positions are axis values here; pass PositionUnits="index" to give variable indices\.?/, "").replace(/ groupCenterStep\(.*$/s, "");

/** Rows of one part of the study (calibration or test) on the window [first, last), as a dataset of the API. */
function datasetOf(study, part, role, rows, [first, last], classes) {
  const { X, y, ids, groups } = study[part];
  const width = last - first;
  const data = new Float64Array(rows.length * width);
  rows.forEach((row, k) => data.set(X.data.subarray(row * X.cols + first, row * X.cols + last), k * width));
  return new pw.Dataset({
    name: "study", axis: Float64Array.from(study.axis.subarray(first, last)), axisName: "", axisUnit: "", responseName: "", responseUnit: "",
    X: data, y: Float64Array.from(rows, (row) => y[row]), ids: rows.map((row) => ids?.[row] ?? `${role === "test" ? "T" : "C"}${row + 1}`),
    roles: rows.map(() => role), sourceRows: rows.slice(), source: null,
    ...(groups ? { groups: rows.map((row) => String(groups[row])), groupName: "batch" } : {}),
    ...(classes ? { classes, className: "class" } : {}),
  });
}

/**
 * The fitted preprocessing as analyze() uses a chain of the engine: its
 * transformed calibration rows, and transform(X, rows, groups) for others. A
 * step that reads batches gets their codes as at the fit, and a batch not seen
 * there one of its own (as patworks.js does it).
 */
function chainOf(fitted, features, kept) {
  const handle = fitted.preprocessor;
  if (!handle) return null;
  const names = handle.prepGroupNames;
  const grouped = Boolean(names) && typeof handle.transformGrouped === "function";
  return {
    transformed: fitted.calibration?.X ?? handle.transformed,
    outputColumns: handle.outputColumns,
    kept,
    axis: features ? [] : fitted.outputAxis,
    transform(X, rows, groups) {
      if (!grouped) return handle.transform(X, rows);
      const codes = new Map(names.map((name, k) => [name, k]));
      const code = (name) => codes.get(name) ?? (codes.set(name, codes.size), codes.size - 1);
      return handle.transformGrouped(X, rows, Uint32Array.from(groups ?? [], (name) => code(String(name))));
    },
    free() {}, // (the fitted pipeline's own: analyzeRecipe disposes of it)
  };
}

/**
 * analyze() for settings.recipe = { steps, model }: the preprocessing steps
 * and the model step, resolved, as pw.openRecipe's template describes them.
 * settings.maxComponents is the recipe's own count, numComponents one of 1 to
 * it. The folds, the excluded rows, the batches and the classes are those of
 * analyze(). A recipe that these rows cannot fit is refused in the API's
 * words; its count of components is never lowered.
 */
export async function analyzeRecipe(wasm, study, settings) {
  await pw.load({ prefetch: false });
  const { steps, model } = settings.recipe;
  const window = [settings.first, settings.last];
  const out = new Set(settings.excluded ?? []);
  const included = Array.from({ length: study.cal.X.rows }, (_, i) => i).filter((i) => !out.has(i));
  const classifies = model.op === "plsda";
  const cal = datasetOf(study, "cal", "calibration", included, window, classifies ? calibrationClasses(study, settings, included) : null);
  const count = settings.maxComponents;
  const template = (components) => pw.pipeline(...steps, { ...model, components });
  const held = [];
  try {
    const { foldIds: given, method, folds, blockSize, seed } = settings.cv;
    const foldIds = given ? Array.from(given) : Array.from(wasm.makeFoldIds(cal.rows, method, folds, blockSize, seed));
    const cv = await pw.crossValidate(template(count), cal, { foldIds });
    if (!cv.outOfFold) throw new Error("Its cross-validation gives no curve over the number of components, which the page shows.");
    const fitted = await template(count).fit(cal);
    held.push(fitted);
    let features = fitted.keptColumns ? null : fitted.features.map(({ name }) => name);
    let kept = fitted.keptColumns;
    // Variables in another order than the axis stand beside each other as features do.
    if (kept && kept.some((column, k) => k && column <= kept[k - 1])) [features, kept] = [Array.from(fitted.outputAxis, String), null];
    const width = features?.length ?? kept.length;
    if (width < 2) throw new Error("Its steps leave one variable, and the charts here need at least 2.");
    if (kept?.length === cal.cols) kept = null;
    const chain = chainOf(fitted, features, kept);
    const made = { chain, features, foldIds: Uint32Array.from(foldIds), full: fitted.model, notes: fitted.warnings.map(plainWords) };
    if (classifies) {
      made.search = { summary: { bestNumComponents: cv.bestComponents, numFolds: cv.numFolds }, scores: cv.scores, outOfFold: cv.outOfFold };
    } else {
      const metrics = cv.outOfFold.map((values) => wasm.regressionMetrics(cal.y, values));
      made.cv = {
        numFolds: cv.numFolds, best: cv.bestComponents, rmsecv: cv.rmsecv, rmsec: cv.rmsec, outOfFold: cv.outOfFold,
        r2cv: Float64Array.from(metrics, (m) => m[1]), biasCv: Float64Array.from(metrics, (m) => m[2]),
      };
      // The model with the chosen count, on the rows as the chain left them.
      const X = chain ? chain.transformed : cal.X;
      const rows = new pw.Dataset({ ...cal, X, axis: Float64Array.from({ length: width }, (_, j) => j) });
      const chosen = settings.numComponents === count ? fitted : await pw.pipeline({ ...model, components: settings.numComponents }).fit(rows);
      if (chosen !== fitted) held.push(chosen);
      made.chosen = chosen.model;
      if (model.op === "pcr" && !model.fitIntercept) made.withoutOutliers = "A PCR without an intercept has no T², Q and DModX: its scores are not centred.";
    }
    return analyze(wasm, study, settings, null, made);
  } catch (error) {
    throw new Error(plainWords(error));
  } finally {
    for (const fitted of held) fitted.dispose();
  }
}
