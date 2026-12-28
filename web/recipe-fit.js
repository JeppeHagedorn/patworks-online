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
import { analyze, calibrationClasses, classLabelsOf, isClassifier, isRecipeModel, NOT_ASSIGNED, parseClasses, plainWords, RECIPE_MODELS, withGaps } from "./analysis.js";
import { declared, planOf } from "./contract.js";

/** The unit of the axis for steps that need one: the page does not send its own. All rows here have the same, and recipe-card.js has seen that the study states it. */
const OF_THE_STUDY = "in the unit of the study";
/** What `steps`, those in the views of a SPORT among them, are to be told of the unit. */
const unitFor = (steps) => (steps.flatMap((step) => [step, ...(step.views ?? []).flat()]).some((step) => declared(step).unit) ? OF_THE_STUDY : "");

/** Rows of one part of the study (calibration or test) on the window [first, last), as a dataset of the API. */
function datasetOf(study, part, role, rows, [first, last], classes, axisUnit) {
  const { X, y, ids, groups } = study[part];
  const width = last - first;
  const data = new Float64Array(rows.length * width);
  rows.forEach((row, k) => data.set(X.data.subarray(row * X.cols + first, row * X.cols + last), k * width));
  return new pw.Dataset({
    name: "study", axis: Float64Array.from(study.axis.subarray(first, last)), axisName: "", axisUnit, responseName: "", responseUnit: "",
    X: data, y: Float64Array.from(rows, (row) => y[row]), ids: rows.map((row) => ids?.[row] ?? `${role === "test" ? "T" : "C"}${row + 1}`),
    roles: rows.map(() => role), sourceRows: rows.slice(), source: null,
    ...(groups ? { groups: rows.map((row) => String(groups[row])), groupName: study.groupName ?? null } : {}), // (a step can name the groups it reads)
    ...(classes ? { classes, className: "class" } : {}),
  });
}

/**
 * The fitted preprocessing as analyze() uses a chain of the engine: its
 * transformed calibration rows, and transform(X, rows, groups) for others. A
 * step that reads batches gets their codes as at the fit, and a batch not seen
 * there one of its own (as patworks.js does it); a step of a later family gets
 * the rows as a dataset.
 */
function chainOf(fitted, features, kept, axisUnit) {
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
      const places = Array.from({ length: rows }, (_, i) => i);
      // (An error names a row as the engine does: analyze() puts the sample's name there.)
      const known = handle.laterSteps && new pw.Dataset({ name: "study", axis: fitted.axis, axisUnit, X, y: new Float64Array(rows).fill(NaN), ids: places.map((i) => `row ${i} (0-based)`), roles: places.map(() => "test"), sourceRows: places, groups: groups ? Array.from(groups, String) : null });
      if (!grouped) return handle.transform(X, rows, known);
      const codes = new Map(names.map((name, k) => [name, k]));
      const code = (name) => codes.get(name) ?? (codes.set(name, codes.size), codes.size - 1);
      return handle.transformGrouped(X, rows, Uint32Array.from(groups ?? [], (name) => code(String(name))), known);
    },
    free() {}, // (the fitted pipeline's own: analyzeRecipe disposes of it)
  };
}

/**
 * How clearly each row is of its own class (`truth`, a label per row), from the
 * predictions of a classifier. With probabilities (k-NN: the shares of the
 * votes): that of its own class minus the highest of the others, above 0 where
 * its own class wins. SIMCA: the base-10 logarithm of the distance to its own
 * class over the limit of that class, under the model's rule; at most 0 where
 * its own class accepts it. NaN for a class the model does not know.
 */
function ownClass(p, truth) {
  const width = p.classes.length;
  return Float64Array.from(truth, (name, i) => {
    const k = p.classes.indexOf(name);
    if (k < 0) return NaN;
    const at = (values, j = k) => values[i * width + j];
    if (p.probabilities) return at(p.probabilities) - Math.max(...p.classes.map((_, j) => (j === k ? -Infinity : at(p.probabilities, j))));
    const [q, t2] = [at(p.reducedQ), at(p.reducedT2)];
    return Math.log10({ both: Math.max(q, t2), q, t2, combined: Math.hypot(q, t2) / Math.SQRT2 }[p.rule]);
  });
}

/**
 * A model that has no number of components to choose (RECIPE_MODELS), as
 * analyze() takes it: its predictions of every row, made here, and one
 * cross-validation in the place of a curve.
 */
async function withoutCounts(wasm, study, settings, { model, cal, included, template, foldIds, window }) {
  const { axisUnit } = cal;
  const kind = model.op;
  const { name } = RECIPE_MODELS[kind];
  const classifies = isClassifier(kind);
  const own = new Float64Array(cal.rows).fill(NaN);
  // Every fold's predictions pass by here: what the classes were decided from is not kept by pw.crossValidate.
  // (crossValidate works on copies of what it is given, but keeps a template with a fit() of its own.)
  const position = new Map(cal.ids.map((id, i) => [id, i]));
  // (withSteps: the same for the steps that are left once pw.crossValidate has applied the leading ones to all rows.)
  const watch = (template) => Object.create(template, {
    withSteps: { value: (steps) => watch(pw.pipeline(...steps)) },
    fit: {
      value: async (rows) => {
        const fitted = await template.fit(rows);
        const predict = fitted.predict.bind(fitted);
        return Object.create(fitted, {
          model: { value: fitted.model },
          warnings: { value: fitted.warnings },
          dispose: { value: () => fitted.dispose() },
          predict: {
            value: async (held) => {
              const p = await predict(held);
              ownClass(p, held.classes).forEach((value, j) => (own[position.get(held.ids[j])] = value));
              return p;
            },
          },
        });
      },
    },
  });
  const cv = await pw.crossValidate(classifies ? watch(template) : template, cal, { foldIds });
  const fitted = await template.fit(cal);
  try {
    const rowsOf = (part, role, rows) => datasetOf(study, part, role, rows, window, null, axisUnit);
    const nTest = study.test.X.rows;
    const answer = (p) => (classifies ? p.labels.map((label) => label ?? NOT_ASSIGNED) : p.values);
    const test = nTest ? await fitted.predict(rowsOf("test", "test", Array.from({ length: nTest }, (_, i) => i))) : null;
    // Excluded rows one at a time: one that the model cannot take does not stop the others.
    const known = new Set(included);
    const excluded = Array.from({ length: study.cal.X.rows }, (_, i) => i).filter((i) => !known.has(i));
    const out = [];
    for (const row of excluded) {
      try {
        out.push(await fitted.predict(rowsOf("cal", "calibration", [row])));
      } catch {
        out.push(null);
      }
    }
    const made = { fitted, notes: [...new Set([...(cv.warnings ?? []), ...fitted.warnings].map(plainWords))], full: null };
    if (classifies) {
      const def = parseClasses(settings.classes);
      const all = classLabelsOf(def, study.cal.y, study.cal.classes);
      const measured = test && ownClass(test, classLabelsOf(def, study.test.y, study.test.classes));
      made.search = { summary: { bestNumComponents: 1, numFolds: cv.numFolds }, scores: Float64Array.of(cv.metrics.balancedAccuracy ?? NaN), outOfFold: [answer(cv.predictions)] };
      made.values = {
        classes: fitted.classes.slice(), test: test ? answer(test) : [], out: out.map((p) => p && answer(p)[0]),
        measure: kind === "simca" ? "distance" : "probability", ownCal: own, ownTest: measured ?? new Float64Array(0), ownOut: out.map((p, k) => (p ? ownClass(p, [all[excluded[k]]])[0] : NaN)),
      };
      return made;
    }
    const fit = await fitted.predict(cal);
    const values = Float64Array.from(cv.predictions.values);
    const [, r2, bias] = wasm.regressionMetrics(cal.y, values);
    made.cv = {
      numFolds: cv.numFolds, best: 1, rmsecv: Float64Array.of(cv.rmse), rmsec: Float64Array.of(wasm.regressionMetrics(cal.y, fit.values)[0]), outOfFold: [values],
      r2cv: Float64Array.of(r2), biasCv: Float64Array.of(bias),
    };
    made.values = { cal: Float64Array.from(fit.values), test: test && Float64Array.from(test.values), out: out.map((p) => (p ? p.values[0] : NaN)) };
    made.coef = fitted.coef ? Float64Array.from(fitted.coef) : null;
    made.intercept = made.coef ? fitted.intercept : null;
    made.withoutOutliers = `T² and Q are of the components of PLS and PCR models; the page has none of ${name}.`;
    return made;
  } catch (error) {
    fitted.dispose();
    throw error;
  }
}

/**
 * analyze() for settings.recipe = { steps, model }: the preprocessing steps
 * and the model step, resolved, as pw.openRecipe's template describes them.
 * settings.maxComponents is the recipe's own count, numComponents one of 1 to
 * it. The folds, the excluded rows, the batches and the classes are those of
 * analyze(). A recipe that these rows cannot fit is refused in the API's
 * words; its count of components is never lowered. A model without a count to
 * choose is withoutCounts().
 *
 * study.gaps, when there: where the gaps were that the page filled at opening
 * (gapsOfParts). A recipe whose first step fills gaps gets them back, and
 * fills them by its own rule in every fold.
 */
export async function analyzeRecipe(wasm, study, settings) {
  await pw.load({ prefetch: false });
  const { steps, model } = settings.recipe;
  const window = [settings.first, settings.last];
  const single = isRecipeModel(model.op);
  const unit = unitFor([...steps, model]);
  const template = (components) => pw.pipeline(...steps, single ? model : { ...model, components });
  if (study.gaps && planOf(template(settings.maxComponents), "fit").missing) {
    const back = (part) => ({ ...study[part], X: { ...study[part].X, data: withGaps(study[part].X.data, study.gaps[part]) } });
    study = { ...study, cal: back("cal"), test: back("test") };
  }
  const out = new Set(settings.excluded ?? []);
  const included = Array.from({ length: study.cal.X.rows }, (_, i) => i).filter((i) => !out.has(i));
  const classifies = isClassifier(model.op);
  const cal = datasetOf(study, "cal", "calibration", included, window, classifies ? calibrationClasses(study, settings, included) : null, unit);
  const count = settings.maxComponents;
  const held = [];
  try {
    const { foldIds: given, method, folds, blockSize, seed } = settings.cv;
    const foldIds = given ? Array.from(given) : Array.from(wasm.makeFoldIds(cal.rows, method, folds, blockSize, seed));
    const alone = single && (await withoutCounts(wasm, study, settings, { model, cal, included, template: template(), foldIds, window }));
    const cv = alone ? null : await pw.crossValidate(template(count), cal, { foldIds });
    if (cv && !cv.outOfFold) throw new Error("Its cross-validation gives no curve over the number of components, which the page shows.");
    const fitted = alone ? alone.fitted : await template(count).fit(cal);
    held.push(fitted);
    let features = fitted.keptColumns ? null : fitted.features.map(({ name }) => name);
    let kept = fitted.keptColumns;
    // Variables in another order than the axis stand beside each other as features do.
    if (kept && kept.some((column, k) => k && column <= kept[k - 1])) [features, kept] = [Array.from(fitted.outputAxis, String), null];
    const width = features?.length ?? kept.length;
    if (width < 2) throw new Error("Its steps leave one variable, and the charts here need at least 2.");
    if (kept?.length === cal.cols) kept = null;
    const chain = chainOf(fitted, features, kept, unit);
    const made = { chain, features, foldIds: Uint32Array.from(foldIds), full: fitted.model, notes: fitted.warnings.map(plainWords), ...alone };
    if (alone) {
      // (all of it is there)
    } else if (classifies) {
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
