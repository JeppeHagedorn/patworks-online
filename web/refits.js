// The searches, and what fits a model many times over to judge it: which
// settings (pw.gridSearch, pw.randomSearch), which preprocessing and how many
// components (pw.plsPathSearch, pw.plsdaPathSearch), which windows of the
// spectrum (pw.intervalPLSSearch, pw.multiIntervalPLSSearch), and bootstrap
// intervals (pw.bootstrapPLS, pw.bootstrapPCA). Also the cross-validations that
// fit the pipeline anew in every fold in JavaScript (all but those of pls(), pcr()
// and mlr()), the scores of predicted classes, and the models of several named
// blocks (pw.multiBlockRegressor). patworks.js loads this file with the first
// call of one of them. No DOM.

/** The functions, made with what they take from patworks.js, which is the caller. */
export function functions({ applySteps, asPatworksError, callback, callScore, chainPayload, chainPayloadWithGroups, chainPredictions, checkAxis, checkFlat, checkInput, checkRows, checkSplitGroups, classMetric, ClassPredictions, classScoring, leavingColumns, core, countList, cvCode, cvScores, Dataset, declared, describeWorkflow, emLog, emWarnings, engineFailure, engineSteps, FittedPipeline, fittedGroupCodes, fitWarnings, flag, foldDesign, foldSplits, frozenCopy, groupCodes, heldOut, isAnyModel, isClassifier, isModel, isPipelineTemplate, isPlainObject, isRefitFitted, labelsOf, leadKey, leakWarnings, MAX_BOOTSTRAP_MEMORY_MB, MAX_GRID_CANDIDATES, metricDefinition, missingPredictors, MODELS, namingSplitSeed, oneOf, oneWeightsOption, onlyOptions, outOfFold, parameterGrid, partOfY, PatworksError, pipeline, plainCopy, planOf, pls, plsda, plsFamilyError, positive, predefinedSplit, Predictions, probability, refitFailure, refitFolds, report, requireClasses, requireEngine, requireFinite, resolvePlan, resolveSplit, resolveSteps, rowsTogether, rowWarnings, rowWeights, runClassSearch, sameAxis, searching, searchInput, searchScoring, selectFeatures, selectionEngineError, selectionError, severalPart, shown, sortedCodes, sourceAfter, SPLIT_KEYS, splitDesign, splitError, splitFoldIds, splitOnly, splitRecord, strictJSON, tiedScores, uncertaintyError, uncertaintyFailure, UNSEEN_ADVICE, unpackResult, viaCopies, viaExtras, wholeNumber, withNotes, workflowError, workflowFolds, workflowOptions, xengine, NO_CURVE, rethrow, heldLabels, unassignedHeld, mixtureError, foldStage, pooledRMSE, groupSpellingWarnings, checkDataset, heldOutRows, nativeScore, SCORINGS, scoreCurve, scoringOptions, isUnassigned, unassignedAsText, classificationScore, classificationReport, regressorFailure, refused, predictsOne, step, withoutReferences, withY, fitPreprocessing, regressorError, responsesOf, filterWarnings, doubtsOf, chainRows, predictionsOf, oneBeside, responsePositions, scoreResponse, hasColumns, responseMatrix }) {
  /** `fitted.preprocessed(dataset, { steps })`: see patworks.js. */
  function preprocessed(fitted, dataset, options) {
    onlyOptions("preprocessed()", options, ["steps"]);
    checkAxis(fitted, dataset);
    const before = fitted.steps.slice(0, -1);
    const { steps: count = before.length } = options;
    if (!Number.isInteger(count) || count < 0 || count > before.length) {
      throw new PatworksError("INVALID_OPTION", `steps of preprocessed() must be a whole number from 0 to ${before.length}, the number of steps before the model; got ${shown(count)}. (patworks:pipeline:InvalidStep)`, { id: "patworks:pipeline:InvalidStep" });
    }
    checkRows(fitted, dataset);
    if (!count) return dataset.take(dataset.ids.map((_, i) => i));
    const whole = fitted.preprocessor;
    const handle = count === before.length ? whole : whole.first(count);
    try {
      if (handle !== whole && whole.prepGroupNames) handle.prepGroupNames = whole.prepGroupNames;
      const X = Float64Array.from(applySteps(handle, before, dataset));
      const { axis, features } = leavingColumns(handle, fitted.axis);
      const said = rowWarnings(handle);
      const after = sourceAfter(dataset, before.slice(0, count));
      return new Dataset({ ...dataset, X, axis: Float64Array.from(features ?? axis, (v, k) => (features ? k : v)), ...(features ? { axisName: "feature", axisUnit: "" } : {}), source: said.length ? withNotes({ ...dataset, source: after }, said) : after });
    } finally {
      if (handle !== whole) handle.free();
    }
  }

  /** A pipeline template as the engine's grid candidate. */
  function candidateSpec(template) {
    const last = template.steps[template.steps.length - 1];
    return {
      steps: JSON.parse(engineSteps(template.steps.slice(0, -1))),
      model: MODELS[last.op].engine,
      components: last.components ?? 1,
      fitIntercept: last.fitIntercept ?? true,
      scale: last.scale,
    };
  }

  // ---- the folds or splits of a search, and what it holds out

  const NONE = new Uint32Array(0);

  /**
   * The rows that a search holds out: its folds (the split options, or
   * foldIds), or `splits`, a makeSplits result or a list of { trainIndices,
   * testIndices } as crossValidate takes it. One that says no more than fold
   * ids do (every row held out once, trained on all others) runs as these,
   * with `design` beside them. Any other has `splits` and no foldIds; its
   * predictions are stored one split after the other, and `rows` names the row
   * of each. `groups`: a split that puts one group on both sides is refused.
   */
  function searchPlan(dataset, o) {
    if (o.splits === undefined) {
      const plan = workflowFolds(dataset, splitOnly(o));
      if ((o.groups ?? false) !== false) checkSplitGroups(dataset, o.groups, foldSplits(plan.foldIds));
      return plan;
    }
    for (const key of SPLIT_KEYS) {
      if (o[key] !== undefined) throw splitError("patworks:modelSelection:AmbiguousSplits", `Supply Splits or FoldIDs and the split options (${key}), not both.`);
    }
    requireEngine();
    const design = splitDesign(o.splits, dataset.rows);
    checkSplitGroups(dataset, o.groups, design.splits);
    if (design.foldIds) return { ...workflowFolds(dataset, { foldIds: design.foldIds }), design };
    const { splits } = design;
    return { split: { method: "splits" }, design, splits, flat: flatSplits(splits), rows: splits.flatMap((s) => s.testIndices), foldIds: null, names: dataset.groupNames(), numFolds: splits.length };
  }

  /** Splits as the engine reads them: of each the numbers of its training and test rows, then these rows, each by its `place` where the engine gets part of them. */
  function flatSplits(splits, place = (row) => row) {
    return Uint32Array.from(splits.flatMap(({ trainIndices: train, testIndices: test }) => [train.length, test.length, ...train.map((row) => place(row)), ...test.map((row) => place(row))]));
  }

  /**
   * What the engine's loops get of `dataset` on `plan`: { data, splits, part }.
   * A row that no split has goes to no step, as one that a step refuses is no
   * fault of the model: `part` are the rows that are left, null for all.
   */
  function engineRows(dataset, plan) {
    const listed = plan.splits && new Set(plan.splits.flatMap((s) => [...s.trainIndices, ...s.testIndices]));
    if (!listed || listed.size === dataset.rows) return { part: null, data: dataset, splits: plan.flat ?? NONE };
    const part = [...listed].sort((a, b) => a - b);
    const place = new Map(part.map((row, k) => [row, k]));
    return { part, data: dataset.take(part), splits: flatSplits(plan.splits, (row) => place.get(row)) };
  }

  /** Throws the error of a split of `plan` with its number, in the words of crossValidate. */
  const splitFailure = (plan) => (error, _, k) => {
    const e = asPatworksError(error, "CV_FAILED");
    throw new PatworksError(cvCode(e.code), `Split ${k + 1} of ${plan.numFolds}: ${e.message}`, { ...(e.details ?? {}), split: k });
  };

  /** An engine error of the cross-validation of `dataset` on `plan`, typed, its fold or split named. */
  function planFailure(error, dataset, plan) {
    if (!plan.splits) return engineFailure(error, "CV_FAILED", dataset, plan);
    const message = error.message.replace(/training rows of fold (\d+) \(0-based\)/i, (_, k) => `Split ${Number(k) + 1} of ${plan.numFolds}`);
    return engineFailure(new Error(message), "CV_FAILED", dataset);
  }

  /** The held-out predictions of `template` fitted for every fold or split of `plan`: in row order, or one split after the other. Of a classifier (`classed`: responses.js' classified) its lists. */
  async function refittedHeld(template, dataset, plan, em, classed = null) {
    if (classed) {
      const lists = {};
      let done = 0;
      const put = (p, rows) => {
        for (const [key, list] of Object.entries(classed.held(p))) rows.forEach((row, j) => ((lists[key] ??= [])[plan.splits ? done + j : row] = list[j]));
        done += rows.length;
      };
      await refitFolds(template, dataset, plan.splits ?? foldDesign(plan.foldIds), put, plan.splits ? splitFailure(plan) : refitFailure(dataset, plan), null, em);
      return lists;
    }
    if (!plan.splits) return outOfFold(template, dataset, plan.foldIds, refitFailure(dataset, plan), em);
    const values = new Float64Array(plan.rows.length);
    let at = 0;
    const put = (p) => {
      values.set(p.values, at);
      at += p.values.length;
    };
    await refitFolds(template, dataset, plan.splits, put, splitFailure(plan), null, em);
    return values;
  }

  /** The scores of the held-out `predictions` on `plan`: with splits every appearance of a row counts. `apart`: responses.js, for several responses, missing references or labels. */
  async function scoreHeld(template, dataset, scoring, predictions, plan, weights, apart) {
    if (!apart && !plan.splits) return cvScores(scoring, dataset.y, predictions, plan.foldIds, weights);
    if (apart || scoring.fn) return (apart ?? (await severalPart.get())).searchScores(template, dataset, scoring, predictions, plan, weights);
    try {
      const [score, pooledScore, meanScore, ...foldScores] = xengine().cvScore(scoring.metric, scoring.aggregation, dataset.y, predictions, NONE, weights ?? new Float64Array(0), plan.flat);
      return { score, pooledScore, meanScore, foldScores };
    } catch (error) {
      throw engineFailure(error, "INVALID_SCORE");
    }
  }

  /** What a result says of the list of splits it was given: these, and how often each row was held out. */
  const designFields = ({ design }) => design && { splits: frozenCopy(design.splits), testCounts: design.testCounts.slice(), isPartition: design.isPartition };
  /** What a result says of the rows it held out: the record of its folds, or of its splits. */
  const planRecord = (plan) => ({ ...(plan.splits ? { method: "splits", numFolds: plan.numFolds, foldIds: null } : splitRecord(plan)), ...(plan.design ? { numSplits: plan.numFolds } : {}), ...designFields(plan) });

  /**
   * The held-out predictions as a result gives them: `predictions` in row
   * order where every row was held out once, else null; of a list of splits
   * also those of each split, and all of them one split after the other
   * (pooledPredictions) with their rows (pooledSampleIndices), and the design.
   * `classed`: of a classifier, whose `held` are lists.
   */
  function heldFields(plan, held, dataset, classed = null) {
    const { design } = plan;
    const q = dataset.responseNames.length;
    const { pick, of } = classed ?? {
      pick: (values, places) => partOfY(values, q, places, [...Array(q).keys()]),
      of: (rows, values) => heldOut(rows.map((i) => dataset.ids[i]), values, dataset),
    };
    const rows = [...dataset.ids.keys()];
    if (!design) return { predictions: of(rows, pick(held, rows)) };
    const order = design.splits.flatMap((s) => s.testIndices);
    const pooled = plan.splits ? held : pick(held, order);
    const places = new Map(order.map((row, k) => [row, k]));
    const predictions = design.isPartition ? of(rows, pick(pooled, rows.map((row) => places.get(row)))) : null;
    let at = 0;
    const splitPredictions = design.splits.map(({ testIndices }) => of(testIndices, pick(pooled, testIndices.map(() => at++))));
    return { predictions, splitPredictions, pooledPredictions: of(order, pick(pooled, order.map((_, k) => k))), pooledSampleIndices: order, ...designFields(plan) };
  }

  /** The chosen `template` fitted on all rows of `dataset`, those that no split of `plan` lists among them. */
  async function refitBest(template, dataset, plan) {
    try {
      return await template.fit(dataset);
    } catch (error) {
      const e = asPatworksError(error, "FIT_FAILED");
      const listed = new Set(plan.splits?.flatMap((s) => [...s.trainIndices, ...s.testIndices]));
      const unlisted = plan.splits ? dataset.rows - listed.size : 0;
      const also = unlisted ? ` That fit takes the ${unlisted === 1 ? "sample" : `${unlisted} samples`} in none of the splits too.` : "";
      throw new PatworksError(e.code, `The candidates are compared, but the best cannot be fitted on all samples: ${e.message}${also} Leave out the samples at fault, or search with refit: false.`, e.details);
    }
  }

  const GRID_SEARCH_OPTIONS = [...SPLIT_KEYS, "splits", "groups", "scoring", "direction", "aggregation", "refit", "errorAction", "weights", "sampleWeights", "allowNonconvergedEM", "onProgress"];

  /** PATworks' AllowNonconvergedEM of the searches: whether a candidate is ranked when the imputation of missingX: "em" stopped at its limit in a fold. */
  function checkAllowNonconvergedEM(value) {
    if (value !== undefined && typeof value !== "boolean") throw new PatworksError("INVALID_OPTION", `allowNonconvergedEM must be true or false; got ${shown(value)}.`);
  }

  /**
   * Port of patworks.modelSelection.gridSearch: cross-validate a pipeline for
   * every candidate on the same folds, rank them and refit the best on all
   * rows.
   *   const grid = pw.parameterGrid({ window: [7, 11, 15], components: [2, 3, 4, 5] });
   *   const factory = (p) => pw.pipeline(pw.savgol({ window: p.window, polyOrder: 2, derivative: 1 }), pw.pls({ components: p.components }));
   *   const search = await pw.gridSearch(factory, grid, cal, { method: "venetian", folds: 5 });
   * `factory(settings)` returns a pipeline template; `candidates` is a list of
   * settings (parameterGrid) or a grid object. options:
   *   method, folds, blockSize, seed   the folds, as crossValidate's
   *   splits       instead of these or foldIds: any makeSplits result or list
   *                of { trainIndices, testIndices } (repeats, hold-outs, time
   *                windows). Every held-out appearance of a row counts in the
   *                score
   *   groups       labels, the name of a column, or true for the dataset's
   *                groups: refuse folds or splits that put one group in
   *                training and test (GROUP_LEAKAGE). It draws none
   *   scoring      "auto" (the RMSE; of classifiers the accuracy), a metric
   *                name ("rmse", "r2", "sep", ...; "balancedAccuracy", "mcc")
   *                or (truth, predictions[, weights]) => number
   *   direction    "auto" (the metric's), "minimize" or "maximize"; required
   *                with a scoring function
   *   aggregation  "auto" or "pooled" (one score of all held-out predictions)
   *                or "mean-fold" (the mean of the fold scores)
   *   weights      one nonnegative weight per row, used in scoring (also
   *                accepted as sampleWeights)
   *   allowNonconvergedEM  true or false (default): a candidate with
   *                missingX: "em" whose imputation did not converge in a fold
   *                is failed (EM_NOT_CONVERGED); with true it is ranked, with
   *                a warning
   *   refit        refit the best on all rows (default true): bestEstimator
   *   errorAction  "record" (default: a failing candidate is marked failed)
   *                or "error" (the first failing candidate's error is thrown)
   *   onProgress   ({ stage, done, total }) after each cross-validation
   * Candidates that share their leading row-wise steps (SNV, derivatives,
   * selectors) compute them once, and candidates that differ only in the
   * component count share one fit per fold; everything that learns from the
   * data is fitted in each training fold. Templates with selector steps
   * (foldPLSSelector, carsSelector, covSelSelector, ... ; e.g. a grid over carsSelector's
   * stopIteration or spaSelector's numVariables) run crossValidate's chain
   * cross-validation, one per candidate, which refits the selectors on every
   * training fold with the dataset's groups. A pipeline ending with
   * huberPls(), kernelPls(), locallyWeightedPls(), lssvm() or sport(), or a
   * predictionEnsemble(), is cross-validated by refitting it on every
   * training fold (as crossValidate does), whatever its steps. Ties keep the
   * earlier candidate; scores of labels that differ by rounding alone are ties.
   * A classification pipeline is refitted in every fold too, and scored by its
   * labels against the dataset's classes; reference values are then not
   * needed. bestCV has labels for predictions, and the pooled accuracy,
   * balanced accuracy and MCC (metrics). plsda() with "auto" is scored by the
   * accuracy here, as in PATworks, where crossValidate takes the balanced
   * accuracy. A grid with classifiers and regressions is refused (MIXED_SCORING)
   * unless `scoring` names a metric: the classifiers fail one of values, and
   * the values of a regression have next to no accuracy.
   * Spectra may contain NaN (missing values): a candidate whose first step is
   * fittedImputerStep(), with any model or in every member of an ensemble, or
   * a pls() with missingX: "em" and no step before it, is then evaluated as
   * crossValidate evaluates it (the gaps filled from each training fold
   * alone); any other candidate fails with NON_FINITE
   * (MATLAB:validators:mustBeFinite), recorded or thrown as errorAction says.
   * Several responses are scored together, as crossValidate scores them; rows
   * without a reference value need pls({ missingY: "omit" }), and other
   * candidates fail there. Infinite spectra, and missing references that no
   * candidate leaves out, are refused.
   * More than MAX_GRID_CANDIDATES candidates are refused (GRID_TOO_LARGE).
   * bestScore is optimistic, since it was used to choose: validate the whole
   * search with nestedValidate.
   */
  function gridSearch(...args) {
    return searchGrid("gridSearch", args);
  }

  /**
   * gridSearch for `route`, which may be another that searches through it
   * (plsPathSearch): what can fill gaps there is that route's, and
   * `choose(results, best)` takes another row than the best score's.
   */
  function searchGrid(route, args, choose = (_, best) => best) {
    const run = async (factory, candidates, dataset, options = {}) => {
      const o = oneWeightsOption(workflowOptions("gridSearch", options, GRID_SEARCH_OPTIONS));
      if (typeof factory !== "function") throw new PatworksError("INVALID_OPTION", "gridSearch needs a factory: (settings) => pw.pipeline(...).");
      const grid = isPlainObject(candidates) ? parameterGrid(candidates) : candidates;
      if (!Array.isArray(grid) || !grid.length) {
        throw workflowError("patworks:modelSelection:InvalidGrid", "candidates must be a nonempty list of settings (parameterGrid's) or a grid object.");
      }
      if (grid.length > MAX_GRID_CANDIDATES) {
        throw workflowError("patworks:modelSelection:GridTooLarge", `${grid.length} candidates are more than the ${MAX_GRID_CANDIDATES} a grid search may hold.`);
      }
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "gridSearch needs a dataset.");
      const errorAction = oneOf(o.errorAction ?? "record", "errorAction", ["record", "error"]);
      const refit = o.refit ?? true;
      if (typeof refit !== "boolean") throw new PatworksError("INVALID_OPTION", `refit must be true or false; got ${shown(refit)}.`);
      checkAllowNonconvergedEM(o.allowNonconvergedEM);
      const onProgress = callback(o.onProgress, "onProgress");
      // What "auto" is, and whether a direction agrees with it, is known with the candidates.
      const auto = o.scoring === undefined || /^auto$/i.test(o.scoring);
      if (auto) oneOf(o.direction ?? "auto", "direction of gridSearch", ["auto", "minimize", "maximize"]);
      let scoring = searchScoring("gridSearch", auto ? { ...o, direction: "auto" } : o);
      // Several responses, or rows without a reference, which only a pls() with missingY: "omit" leaves out: scored in responses.js.
      const { responseNames: responses, Y } = dataset;
      const known = dataset.hasReference();
      const infinite = (values) => values.some((v) => Math.abs(v) === Infinity);
      const missingResponses = Y.some(Number.isNaN) && !infinite(Y) && !infinite(dataset.X);
      let apart = responses.length > 1 || missingResponses ? await severalPart.get() : null;
      // (Classifiers read none: whether they matter is then known with the candidates. Of two faults the missing reference is named first, unless there is none at all.)
      const unsure = missingResponses || (dataset.classes !== null && !Y.every(Number.isFinite) && !(infinite(dataset.X) && known.includes(true)));
      const gapped = searchInput(dataset, unsure ? false : known);
      // (Behind a step that learns the references missingY is no way out: a search names it where one candidate has none.)
      let omitting = false;
      const needsAll = (offered) => searchInput(dataset, known, route === "gridSearch" && offered ? ', or with missingY: "omit" of pls()' : "");
      let plan;
      let weights;
      const design = () => {
        plan = searchPlan(dataset, o);
        weights = rowWeights(o.weights, dataset.rows);
      };
      if (!unsure) design(); // (else once a candidate leaves such rows out: without one they are the first fault)
      const total = grid.length;

      // Build every candidate and check its options, as PATworks' constructors
      // do inside the factory: a candidate that fails fails alone. The factory
      // gets a copy of its settings, and the results keep another, so a
      // factory that changes its argument cannot rewrite what is reported.
      const parameters = grid.map((settings) => frozenCopy(settings));
      const outcomes = grid.map(() => ({}));
      const templates = [];
      const specs = [];
      const built = [];
      const chained = [];
      // Wave-7 regressors, ensembles and classifiers: cross-validated by refitting every fold (their section).
      const refitted = [];
      const classed = []; // of a classifier what its held-out labels are (responses.js)
      const kinds = new Set();
      for (let k = 0; k < total; k++) {
        try {
          const template = await factory(plainCopy(grid[k]));
          const how = resolvePlan(isPipelineTemplate(template) ? template : null, "gridSearch", { k, got: describeWorkflow(template), responses, missingResponses });
          const pre = template.steps?.slice(0, -1) ?? [];
          if (pre.length) resolveSteps(pre);
          const labels = how.model.kind === "classifier";
          kinds.add(labels);
          if (labels) {
            classed[k] = (await severalPart.get()).classified(template, dataset, "A classifier");
            if (scoring.metric && !auto) classScoring(scoring.metric);
          } else if (responses.length > 1 && !how.several) checkInput(how, dataset, { response: true }); // (a model of pure spectra learns none of them, but its score needs one)
          // predictorMatrix: gaps only for a candidate that fits with missing values.
          if (gapped && !how.missing) throw missingPredictors(dataset, route === "gridSearch" ? how : planOf(pre, route));
          if (unsure && !labels && !how.omits) {
            const offered = !pre.some((step) => declared(step).response === "numeric");
            omitting ||= offered;
            needsAll(offered);
          }
          // Plain steps share their work between the candidates; a chain with
          // steps refitted in every fold runs alone, and so does a template
          // the engine's loops do not take (another model, an orthogonal
          // filter, an ensemble), refitted through template.fit.
          if (how.loop === "engine-plain") specs.push(candidateSpec(template));
          templates[k] = template;
          // (The engine's loop for chains takes folds alone.)
          const loop = plan?.splits && how.loop === "engine-chain" ? "refit" : how.loop;
          ({ "engine-plain": built, "engine-chain": chained, refit: refitted })[loop].push(k);
        } catch (error) {
          outcomes[k].error = asPatworksError(error, "FACTORY_FAILED");
        }
      }
      if (kinds.size > 1 && !scoring.metric) throw workflowError("patworks:modelSelection:MixedScoring", "A scoring function would compare values of some candidates (regressions) with classes of others (classifiers): search them apart.");
      if (kinds.size > 1 && auto) throw workflowError("patworks:modelSelection:MixedScoring", 'Scoring="auto" chose different metrics for different candidates (regressions: "rmse", classifiers: "accuracy"): search them apart, or set scoring explicitly.');
      if (auto && kinds.size) scoring = searchScoring("gridSearch", o, kinds.has(true) ? "accuracy" : "rmse");
      if (unsure) {
        if (!refitted.length && !kinds.has(true)) needsAll(omitting);
        design();
      }
      if (!kinds.has(false)) apart = null; // (labels, whatever the responses are)
      // Candidates that begin with the same row-wise steps follow each other: those steps then run once for all of them.
      for (const list of [chained, refitted]) {
        const keys = new Map(list.map((k) => [k, templates[k].steps ? leadKey(templates[k].steps.slice(0, -1)) : ""]));
        const order = [...new Set(keys.values())];
        list.sort((a, b) => order.indexOf(keys.get(a)) - order.indexOf(keys.get(b)) || a - b);
      }
      const warnings = [...leakWarnings(dataset, plan, templates), ...(apart?.mixedUnits(dataset, o, "The score is the mean RMSE", "which candidate is best", `data.response(${JSON.stringify(responses[0])}) searches for one alone`) ?? [])];
      let numCrossValidations = 0;
      if (built.length) {
        let run;
        const { data, splits } = engineRows(dataset, plan);
        try {
          run = new (xengine().GridSearchRun)(JSON.stringify(specs), data.X, data.y, data.rows, data.cols, Float64Array.from(data.axis), plan.foldIds ?? NONE, splits);
        } catch (error) {
          run?.free();
          throw engineFailure(error, "GRID_SEARCH_FAILED", data, plan.splits ? null : plan);
        }
        try {
          numCrossValidations = run.numUnits;
          const failed = total - built.length - chained.length - refitted.length;
          while (run.step()) await report(onProgress, { stage: "cross-validation", done: failed + run.numEvaluated, total });
          built.forEach((k, j) => {
            const message = run.error(j);
            if (message) outcomes[k].error = planFailure(new Error(message), data, plan);
            else outcomes[k].predictions = run.predictions(j);
          });
        } finally {
          run.free();
        }
      }
      for (const [j, k] of chained.entries()) {
        try {
          outcomes[k].predictions = chainPredictions(templates[k], dataset, plan, dataset.y);
        } catch (error) {
          outcomes[k].error = engineFailure(error, "CV_FAILED", dataset, plan);
        }
        numCrossValidations++;
        await report(onProgress, { stage: "cross-validation", done: total - chained.length - refitted.length + j + 1, total });
      }
      const shared = apart?.sharedFits(refitted.filter((k) => !classed[k]).map((k) => templates[k]), dataset, plan, plan.splits && splitFailure(plan));
      for (const [j, k] of refitted.entries()) {
        let fits = 1;
        try {
          const em = emLog(plan.numFolds);
          const held = shared && !classed[k] ? await shared(templates[k]) : { em, predictions: await refittedHeld(templates[k], dataset, plan, em, classed[k]) };
          fits = held.fits ?? 1;
          if (!o.allowNonconvergedEM) held.em.requireConvergence(route === "plsPathSearch" ? "gridSearch ranks it with allowNonconvergedEM: true." : undefined);
          Object.assign(outcomes[k], held);
        } catch (error) {
          outcomes[k].error = asPatworksError(error, "CV_FAILED");
        }
        numCrossValidations += fits;
        await report(onProgress, { stage: "cross-validation", done: total - refitted.length + j + 1, total });
      }
      outcomes.forEach(({ em }, k) => em && warnings.push(...em.warnings.map((text) => `Candidate ${k}: ${text}`)));

      const scores = new Float64Array(total).fill(NaN);
      const results = [];
      for (let k = 0; k < total; k++) {
        const outcome = outcomes[k];
        let s = null;
        if (outcome.predictions) {
          try {
            s = await (classed[k] ? scoreHeld(templates[k], dataset, scoring, outcome.predictions.labels, plan, weights, severalPart.now) : scoreHeld(templates[k], dataset, scoring, outcome.predictions, plan, weights, apart));
            if (!Number.isFinite(s.score)) throw workflowError("patworks:modelSelection:InvalidScore", "Candidate selection score is undefined or nonfinite and cannot be ranked.");
            scores[k] = s.score;
          } catch (error) {
            outcome.error = asPatworksError(error, "INVALID_SCORE");
            s = null;
          }
        }
        results.push({
          candidate: k,
          parameters: parameters[k],
          score: s ? s.score : NaN,
          meanScore: s ? s.meanScore : NaN,
          pooledScore: s ? s.pooledScore : NaN,
          foldScores: s ? s.foldScores : [],
          rank: null,
          status: s ? "passed" : "failed",
          errorCode: s ? null : outcome.error.code,
          errorId: s ? null : (outcome.error.details?.id ?? null),
          errorMessage: s ? null : outcome.error.message,
        });
      }
      if (errorAction === "error") {
        const first = outcomes.find((outcome) => outcome.error);
        if (first) throw first.error;
      }
      const ofLabels = scoring.metric ? metricDefinition(scoring.metric).task === "classification" : kinds.has(true);
      const ranked = xengine().rankScores(ofLabels ? tiedScores(scores, scoring.metric) : scores, scoring.maximize);
      if (!ranked.length) {
        throw workflowError("patworks:modelSelection:NoSuccessfulCandidates", `All ${total} candidates failed. First failure [${results[0].errorCode}]: ${results[0].errorMessage}`);
      }
      results.forEach((row, k) => (row.rank = ranked[k] || null));
      const best = choose(results, ranked[total]);
      const bestRow = results[best];
      let bestEstimator = null;
      if (refit) {
        await report(onProgress, { stage: "refit", done: total, total });
        bestEstimator = await refitBest(templates[best], dataset, plan);
        warnings.push(...fitWarnings(bestEstimator, "the refit on all rows"));
      }
      const said = classed[best]?.said(outcomes[best].predictions, plan.rows ?? [...dataset.ids.keys()], weights);
      if (said) for (const text of [...(plan.splits ? severalPart.now.unlearned(dataset, plan.splits) : []), ...said.warnings.map((text) => `Candidate ${best}: ${text}`)]) warnings.push(text);
      return {
        results,
        bestIndex: best,
        bestParameters: parameters[best],
        bestScore: bestRow.score,
        bestCV: {
          ...heldFields(plan, outcomes[best].predictions, dataset, classed[best]),
          ...said?.fields,
          score: bestRow.score,
          pooledScore: bestRow.pooledScore,
          meanScore: bestRow.meanScore,
          foldScores: bestRow.foldScores,
          ...(classed[best] ? {} : apart?.unscored(dataset)),
          ...(outcomes[best].em ?? emLog(plan.numFolds)).fields(),
        },
        bestEstimator,
        scoring: scoring.label,
        direction: scoring.direction,
        aggregation: scoring.aggregation,
        ...planRecord(plan),
        numCandidates: total,
        numCrossValidations,
        warnings,
      };
    };
    return viaCopies((...given) => searching(given[2], () => run(...given)), this, args);
  }

  const RANDOM_SEARCH_OPTIONS = [...GRID_SEARCH_OPTIONS.filter((k) => k !== "seed"), "numCandidates", "seed", "splitSeed"];

  /**
   * Port of patworks.modelSelection.randomSearch: `numCandidates` (default
   * min(10, candidates)) settings drawn without replacement from
   * `candidates` (a list, or a grid object as parameterGrid takes) with
   * `seed` (2300), evaluated exactly as gridSearch does (its options; the
   * kfold split seed is `splitSeed` here, since `seed` is the draw's). Adds
   * candidateIndices (0-based in `candidates`), bestOriginalIndex and seed;
   * bestIndex counts within the drawn subset. The draw is on MATLAB's
   * mt19937ar stream but is not MATLAB's randperm(n, k), which this port
   * cannot reproduce: the subset differs from PATworks'.
   */
  function randomSearch(...args) {
    const run = async (factory, candidates, dataset, options = {}) => {
      const o = oneWeightsOption(workflowOptions("randomSearch", options, RANDOM_SEARCH_OPTIONS));
      checkAllowNonconvergedEM(o.allowNonconvergedEM);
      const list = isPlainObject(candidates) ? parameterGrid(candidates) : candidates;
      if (!Array.isArray(list) || !list.length) throw workflowError("patworks:modelSelection:InvalidGrid", "candidates must be a nonempty list of settings or a grid object.");
      const k = o.numCandidates ?? Math.min(10, list.length);
      wholeNumber(k, "numCandidates", 1, 1e9);
      if (k > list.length) throw selectionError("patworks:modelSelection:InvalidCandidateCount", "numCandidates exceeds the finite candidate list.");
      const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
      let drawn;
      try {
        drawn = Array.from(xengine().randomSearchIndices(list.length, k, seed));
      } catch (error) {
        throw selectionEngineError(error, "INVALID_OPTION");
      }
      const { numCandidates, seed: _drawSeed, splitSeed, ...search } = o;
      if (splitSeed !== undefined) search.seed = splitSeed;
      const result = await namingSplitSeed(() => gridSearch(factory, drawn.map((i) => list[i]), dataset, search), splitSeed);
      return { ...result, candidateIndices: drawn, bestOriginalIndex: drawn[result.bestIndex], seed };
    };
    return viaCopies(run, this, args);
  }

  // ---- interval PLS

  const SEARCH_OPTIONS = [
    "width", "step", "physicalIntervals", "mandatoryFeatures", "excludedFeatures", "components", "scale", "algorithm",
    "scoring", "direction", "aggregation", "errorAction", "refit", "steps", "preprocessingCandidates",
    ...SPLIT_KEYS, "splits", "groups", "weights", "sampleWeights",
  ];
  const MULTI_OPTIONS = ["strategy", "minIntervals", "maxIntervals", "maxCandidates", "stopOnNoImprovement", "improvementTolerance"];
  const GENETIC_OPTIONS = ["populationSize", "numGenerations", "mutationProbability", "searchSeed"];

  /**
   * The rows that an interval search holds out, as searchPlan gives them.
   * Numbers in `foldIds` stay as they are given; names are coded in the order
   * they come.
   */
  function intervalPlan(dataset, o) {
    if (o.splits !== undefined) {
      const plan = searchPlan(dataset, o);
      return plan.splits ? plan : { ...plan, split: { method: "foldIds" } };
    }
    const names = dataset.groupNames();
    let split;
    let foldIds;
    if (o.foldIds !== undefined) {
      for (const key of ["method", "folds", "blockSize", "seed"]) {
        if (o[key] !== undefined) throw new PatworksError("INVALID_SPLIT", `Give foldIds or the split options (${key}), not both.`);
      }
      const list = Array.isArray(o.foldIds) || ArrayBuffer.isView(o.foldIds) ? Array.from(o.foldIds) : null;
      if (list?.every((v) => typeof v === "number") && !(list.length === dataset.rows && list.every((v) => Number.isInteger(v) && v >= 0 && v < 2 ** 32))) {
        throw new PatworksError("INVALID_SPLIT", `foldIds must hold one whole number of at least 0, or one name, per row (${dataset.rows}).`);
      }
      split = { method: "foldIds" };
      foldIds = Uint32Array.from(list?.every((v) => typeof v === "number") ? list : predefinedSplit(dataset.rows, { foldIds: o.foldIds }).foldIds);
    } else {
      split = resolveSplit(dataset.rows, splitOnly(o), names.length);
      foldIds = splitFoldIds(dataset, split, names);
    }
    if ((o.groups ?? false) !== false) checkSplitGroups(dataset, o.groups, foldDesign(predefinedSplit(dataset.rows, { foldIds }).foldIds));
    return { split, foldIds, names, numFolds: new Set(foldIds).size };
  }

  /** The engine's options JSON of a search, the recipes as step lists, and what their steps read besides: [groups, nuisance matrices, shapes]. */
  function searchRequest(kind, dataset, options, extra) {
    const { steps, preprocessingCandidates, components = [1, 2, 3, 4, 5], physicalIntervals, ...rest } = options;
    if (steps !== undefined && preprocessingCandidates !== undefined) {
      throw new PatworksError("INVALID_OPTION", "Give steps (one preprocessing recipe) or preprocessingCandidates (several), not both.");
    }
    const recipes = preprocessingCandidates ?? (steps === undefined ? [[]] : [steps]);
    if (!Array.isArray(recipes) || !recipes.length || !recipes.every(Array.isArray)) {
      throw new PatworksError("INVALID_OPTION", "preprocessingCandidates must be a nonempty list of step lists.");
    }
    for (const recipe of recipes) {
      resolvePlan(recipe, kind, { responses: dataset.responseNames });
      if (recipe.some(isAnyModel)) {
        throw new PatworksError("INVALID_OPTION", "The preprocessing of an interval search holds preprocessing steps only (no model, no selector).");
      }
    }
    if ((rest.scoring ?? null) !== null && typeof rest.scoring !== "string") {
      throw new PatworksError("INVALID_OPTION", `scoring of ${kind}() must be the name of a regression metric. gridSearch() over the steps of intervalSteps() takes a function too.`);
    }
    const counts = countList(`${kind}()`, components);
    const { json, data, shapes } = chainPayload(recipes, dataset, true);
    const plain = (value) => (ArrayBuffer.isView(value) ? Array.from(value) : value);
    const request = {
      width: rest.width,
      step: rest.step,
      ranges: physicalIntervals?.map((r) => Array.from(r)),
      mandatoryFeatures: plain(rest.mandatoryFeatures),
      excludedFeatures: plain(rest.excludedFeatures),
      components: counts,
      scale: rest.scale,
      algorithm: pls({ components: 1, algorithm: rest.algorithm }).algorithm, // (none for the default)
      scoring: rest.scoring,
      direction: rest.direction,
      aggregation: rest.aggregation,
      errorAction: rest.errorAction,
      recipes: JSON.parse(json),
      ...extra,
    };
    return { request: strictJSON(kind, request), recipes, counts, reads: [groupCodes(dataset), data, shapes] };
  }

  /** Run one engine search and the parts of the result both searches share. */
  async function runIntervalSearch(kind, dataset, options, allowed, extra) {
    requireEngine();
    onlyOptions(`${kind}()`, options, allowed, ["scale", "refit", "stopOnNoImprovement"]);
    const o = oneWeightsOption(options);
    const { responseNames: names } = dataset;
    resolvePlan([], kind, { responses: names });
    const several = names.length > 1 ? await severalPart.get() : null;
    if (several) searchInput(dataset, dataset.hasReference()); // (says how to leave out a row that lacks one)
    requireFinite(dataset, { response: true });
    const { refit = true } = options;
    const plan = intervalPlan(dataset, o);
    const weights = rowWeights(o.weights, dataset.rows);
    const { part, data, splits } = engineRows(dataset, plan);
    const { request, recipes, counts, reads } = searchRequest(kind, data, options, extra);
    for (const recipe of recipes) checkFlat(recipe, data);
    const run = kind === "intervalPLSSearch" ? xengine().intervalPlsSearch : xengine().multiIntervalPlsSearch;
    let out;
    try {
      out = JSON.parse(run(request, data.X, data.Y, data.rows, data.cols, Float64Array.from(data.axis), data.axisUnit ?? "", plan.foldIds ?? NONE, ...reads, splits, weights ? (part ? Float64Array.from(part, (i) => weights[i]) : weights) : new Float64Array(0)));
    } catch (error) {
      throw plsFamilyError(error, "SEARCH_FAILED", data);
    }
    const num = (v) => v ?? NaN;
    const intervals = out.intervals.map((columns, index) => ({
      index,
      start: out.starts[index],
      columns,
      axis: columns.length ? [dataset.axis[columns[0]], dataset.axis[columns[columns.length - 1]]] : null,
    }));
    const selected = { columns: out.selected, axis: Float64Array.from(out.selected, (j) => dataset.axis[j]) };
    const supportMask = Array.from({ length: dataset.cols }, () => false);
    for (const j of out.selected) supportMask[j] = true;
    const pipelineOf = (recipe, columns, components) =>
      pipeline(...recipes[recipe], selectFeatures({ features: columns }), pls({ components, scale: options.scale ?? false, algorithm: options.algorithm }));
    const common = {
      ...plan.split,
      foldIds: plan.foldIds && Array.from(plan.foldIds),
      numFolds: plan.numFolds,
      ...(plan.design ? { numSplits: plan.numFolds, ...designFields(plan) } : {}),
      warnings: [...leakWarnings(dataset, plan, recipes, "the search"), ...(several?.mixedUnits(dataset, { scoring: options.scoring ?? undefined }, "The score is the mean RMSE", "which interval is best", `data.response(${JSON.stringify(names[0])}) searches for one alone`) ?? [])],
      width: out.width,
      step: out.step,
      physicalIntervals: options.physicalIntervals?.map((r) => Array.from(r)) ?? null,
      components: counts,
      scoring: out.scoring,
      direction: out.direction,
      aggregation: options.aggregation === "mean-fold" ? "mean-fold" : "pooled",
      intervals,
      selected,
      supportMask,
      bestScore: num(out.bestScore),
      bestComponents: out.bestComponents,
      bestRecipe: out.bestRecipe,
    };
    const bestCV = {
      ...heldFields(plan, Float64Array.from(out.bestPredictions, num), dataset),
      foldScores: Float64Array.from(out.bestFoldScores, num),
    };
    // (The engine numbers the rows it got: those that a split lists.)
    const failed = ({ status, errorId, errorMessage }) =>
      status === "failed" ? { errorId, errorMessage: part ? errorMessage.replace(/\brow (\d+) \(0-based\)/g, (_, i) => `row ${part[i]} (0-based)`) : errorMessage } : {};
    const row = (r) => ({
      components: r.components,
      score: num(r.selectionScore),
      meanScore: num(r.meanScore),
      pooledScore: num(r.pooledScore),
      rank: r.rank,
      status: r.status,
      ...failed(r),
    });
    const refitted = () => (refit ? refitBest(pipelineOf(out.bestRecipe, out.selected, out.bestComponents), dataset, plan) : null);
    return { out, common, bestCV, row, failed, num, refit, refitted };
  }

  /**
   * Interval PLS (patworks.modelSelection.intervalPLSSearch; Nørgaard et al.
   * 2000): cut the spectrum into windows of `width` variables (or the axis
   * ranges `physicalIntervals: [[low, high], ...]`, inclusive), cross-validate
   * PLS on each window with every count in `components` (the counts to try,
   * default [1, 2, 3, 4, 5]; one number is that count alone, as PATworks'
   * Components), and return the best window and count, refitted on
   * all rows (`refit`, default true).
   *
   * Options: width (50), step (default width: windows do not overlap; the last
   * can be shorter), mandatoryFeatures / excludedFeatures (0-based columns or a
   * mask, added to / removed from every window), steps (preprocessing fitted on
   * the FULL spectrum, and the references of the same rows, inside every
   * training fold before the window is cut: any step that keeps every variable,
   * so also the orthogonal filters, smoothers, groupCenterStep and
   * fittedImputerStep) or preprocessingCandidates (several such recipes,
   * searched too), scale (PLS autoscaling), algorithm (of pls(); with one
   * response all give the same model), scoring ("rmse"; any regression metric), direction ("auto"),
   * aggregation ("pooled": one score of all held-out rows; or "mean-fold"),
   * errorAction ("record": a failing window or count is recorded and skipped;
   * "error"), weights (or sampleWeights: one per row, for the scores), and the
   * split options of crossValidate (method, folds, blockSize, seed), foldIds
   * (numbers or names) or splits (any makeSplits result or list, as gridSearch:
   * every held-out appearance of a row counts; more than 2^24 values of rows
   * fitted by steps that learn is BUDGET_EXCEEDED); groups (labels, the name of
   * a column, or true: an error if a fold or a split puts one group in training
   * and test). A scoring function is not taken: gridSearch over intervalSteps()
   * takes one. Several responses are predicted by one PLS, and every score is
   * the mean of the metric over them, as in gridSearch; the predictions of
   * bestCV then hold a value of each for every row.
   *
   * Returns { intervals: [{ index, start, columns, axis: [first, last] }],
   * scores: per window the score of every count with the chosen recipe (NaN
   * where it failed or the window is empty; the RMSECV curves with the default
   * scoring, also as `rmsecv`), results (one
   * row per window, recipe and count), bestInterval, bestComponents,
   * bestScore, bestRecipe, selected: { columns, axis }, supportMask, bestCV:
   * { predictions, foldScores } (out-of-fold; with splits also what gridSearch
   * gives of them), bestEstimator (a fitted
   * pipeline: the recipe, selectFeatures, pls) or null, and the resolved
   * split, foldIds, warnings }. bestScore is optimistic after choosing among
   * many windows: validate on other rows.
   */
  function intervalPLSSearch(...args) {
    const run = async (dataset, options = {}) => {
      const { out, common, bestCV, row, num, refitted } = await runIntervalSearch("intervalPLSSearch", dataset, options, SEARCH_OPTIONS, {});
      const counts = common.components;
      const scores = common.intervals.map(() => Float64Array.from(counts, () => NaN));
      for (const r of out.rows) if (r.recipe === out.bestRecipe) scores[r.interval][counts.indexOf(r.components)] = num(r.selectionScore);
      const results = out.rows.map((r) => ({ interval: r.interval, recipe: r.recipe, ...row(r) }));
      const bestEstimator = await refitted();
      return {
        ...common,
        scores,
        ...(out.scoring === "rmse" ? { rmsecv: scores } : {}),
        results,
        bestInterval: out.bestInterval,
        bestCV,
        bestEstimator,
      };
    };
    return viaCopies(run, this, args);
  }

  /**
   * Combinations of windows (patworks.modelSelection.multiIntervalPLSSearch):
   * as intervalPLSSearch, but searching combinations of minIntervals (1) to
   * maxIntervals (default min(3, windows)) windows. strategy "forward"
   * (default: the best window, then add one at a time while the score improves
   * by more than improvementTolerance, 1e-12; stopOnNoImprovement: false goes
   * on to maxIntervals), "backward" (all windows, removing one at a time) or
   * "exhaustive" (every combination) or "genetic": numGenerations (8) of
   * populationSize (12) combinations each, the first drawn, the others put
   * together of two from the better half of all so far, every window flipped
   * with mutationProbability (1 / windows). It draws with searchSeed (2300;
   * PATworks' Seed, since `seed` is that of the folds here): the same
   * combinations on every run, but others than MATLAB's for that seed.
   * maxCandidates (200) bounds the combinations evaluated; a first stage over it
   * is BUDGET_EXCEEDED ("genetic" ends there). Within the tolerance the
   * combination with fewer windows wins.
   *
   * Returns { selectedIntervals, selected: { columns, axis }, supportMask,
   * bestScore, bestComponents, bestRecipe, subsets: one per evaluated
   * combination ({ intervals, score, components, recipe, stage, status }),
   * results (every row of every stage), evaluatedCandidates, searchTruncated,
   * intervals, bestCV and bestEstimator (with refit, as PATworks; else null),
   * and the resolved split }.
   */
  function multiIntervalPLSSearch(...args) {
    const run = async (dataset, options = {}) => {
      const allowed = [...MULTI_OPTIONS, ...GENETIC_OPTIONS];
      const multi = Object.fromEntries(allowed.filter((k) => options?.[k] !== undefined).map((k) => [k, options[k]]));
      const genetic = multi.strategy === "genetic";
      const stray = GENETIC_OPTIONS.find((k) => multi[k] !== undefined);
      if (stray && !genetic) throw new PatworksError("INVALID_OPTION", `${stray} is an option of strategy "genetic" alone; this search is "${multi.strategy ?? "forward"}".`);
      if (genetic) multi.searchSeed = wholeNumber(multi.searchSeed ?? 2300, "searchSeed", 0, 4294967295);
      if (genetic && options.seed !== undefined && ((options.foldIds ?? options.splits) !== undefined || options.method !== "kfold")) {
        throw new PatworksError("INVALID_SPLIT", 'seed deals the folds of method "kfold" alone, and these folds draw nothing. The genetic search draws with searchSeed.');
      }
      const { out, common, bestCV, row, failed, num, refit, refitted } = await runIntervalSearch("multiIntervalPLSSearch", dataset, options, [...SEARCH_OPTIONS, ...allowed], multi);
      const subsets = out.records.map((r) => ({
        intervals: r.intervals,
        score: num(r.bestScore),
        components: r.bestComponents,
        recipe: r.bestRecipe,
        stage: r.stage,
        status: r.status,
        ...failed(r),
      }));
      const results = out.rows.map((r) => ({ subset: r.subset, intervals: out.records[r.subset].intervals, recipe: r.recipe, stage: r.stage, ...row(r) }));
      return {
        ...common,
        strategy: out.strategy,
        ...(genetic ? { searchSeed: multi.searchSeed } : {}),
        minIntervals: out.minIntervals,
        maxIntervals: out.maxIntervals,
        maxCandidates: out.maxCandidates,
        selectedIntervals: out.selectedIntervals,
        subsets,
        results,
        evaluatedCandidates: subsets.length,
        searchTruncated: out.truncated,
        bestCV: refit ? bestCV : null,
        bestEstimator: await refitted(),
      };
    };
    return viaCopies(run, this, args);
  }

  // plsdaPathSearch: scoring callbacks, any makeSplits design, Groups, smoother candidates.
  const PLSDA_PATH_KEYS = ["foldIds", "splits", "groups"];

  /** The design of plsdaPathSearch: split options, foldIds, or `splits` (any makeSplits design). */
  function plsdaPathSplits(dataset, options, names) {
    if (options.splits === undefined) {
      const split = resolveSplit(dataset.rows, splitOnly(options), names.length);
      return { split, foldIds: splitFoldIds(dataset, split, names), design: null };
    }
    for (const key of ["method", "folds", "blockSize", "seed", "foldIds"]) {
      if (options[key] !== undefined) throw splitError("patworks:modelSelection:AmbiguousSplits", `Supply Splits or the split options (${key}), not both.`);
    }
    const design = splitDesign(options.splits, dataset.rows);
    if (design.foldIds) {
      const split = predefinedSplit(dataset.rows, { foldIds: design.foldIds });
      return { split, foldIds: Uint32Array.from(split.foldIds), design };
    }
    return { split: { method: "splits", numSplits: design.splits.length }, foldIds: null, design };
  }

  /**
   * plsdaPathSearch by refitting every candidate on each split's training
   * rows (componentPathTask without the batched route): the candidate's
   * steps (smoothers included) and one PLS-DA model per component count, the
   * counts above min(training rows, variables) of a split failing on their
   * own (patworks:regression:TooManyComponents). Scores by a metric name or
   * a callback, per split and pooled over all held-out appearances in split
   * order; ranked as the engine's path search ranks (the first best on ties;
   * with a tolerance the fewest components within it).
   */
  async function plsdaPathByRefit(dataset, candidates, plans, components, splits, model, settings) {
    const truthAll = requireClasses(dataset, "PLS-DA cross-validation");
    const classes = classMetric(truthAll, truthAll, "accuracy").classOrder;
    // Gaps are for a candidate that starts with an imputer; another fails alone.
    const gapped = dataset.X.some(Number.isNaN);
    requireFinite(dataset, { missing: gapped });
    for (const steps of candidates) checkFlat(steps, dataset);
    if (new Set(components).size !== components.length) throw workflowError("patworks:modelSelection:DuplicateComponents", "Component counts must be distinct.");
    const n = dataset.rows;
    const pooled = settings.aggregation === "pooled";
    const w = settings.weights ?? null;
    const fn = typeof settings.scoring === "function" ? settings.scoring : null;
    const scoreOf = async (rows, labels, allowNaN) => {
      const truth = rows.map((i) => truthAll[i]);
      const wr = w && Float64Array.from(rows, (i) => w[i]);
      if (fn) return callScore(fn, truth, labels, wr, allowNaN);
      return classMetric(truth, labels, settings.scoring, wr).value ?? NaN;
    };
    const record = settings.errorAction !== "error";
    // As the engine's search records it: a flat spectrum by its PATworks id, which preprocessError leaves out.
    const failure = (error) => ({
      errorId: error?.details?.id ?? (error?.code === "FLAT_SPECTRUM" ? "patworks:preprocessing:FlatSpectrum" : /\((patworks:[\w:]+)\)$/.exec(error?.message ?? "")?.[1] ?? error?.code ?? "patworks:modelSelection:CandidateFailed"),
      errorMessage: error?.message ?? String(error),
    });
    const rows = [];
    const labelsOf = [];
    const warnings = new Set(); // (a candidate that failed on the way is fitted twice, see refitFolds)
    for (let g = 0; g < candidates.length; g++) {
      const steps = candidates[g];
      // Per count: the labels of each split, or its first failure.
      const perCount = new Map(components.map((a) => [a, { labels: [], failed: null }]));
      const onError = (error, _stage, _k, count) => {
        if (!record) throw error;
        for (const p of count === undefined ? perCount.values() : [perCount.get(count)]) p.failed ??= failure(error);
      };
      if (gapped && !plans[g].missing) onError(missingPredictors(dataset, plans[g]));
      const em = emLog(splits.length);
      await refitFolds({ steps: [...steps, model] }, dataset, splits, (labels, _, k, count) => (perCount.get(count).labels[k] = labels), onError, {
        plan: plans[g],
        counts: () => components.filter((a) => !perCount.get(a).failed),
        tooMany({ rows, cols }, k, count) {
          const limit = Math.min(rows, cols);
          if (count > limit) throw workflowError("patworks:regression:TooManyComponents", `NumComponents (${count}) exceeds the ${limit} supported by split ${k + 1} (min(training rows, variables)).`);
        },
      }, em);
      for (const text of em.warnings) warnings.add(`Candidate ${g}: ${text}`);
      try {
        em.requireConvergence("Fewer components of the imputer may settle, or another way to fill the gaps.");
      } catch (error) {
        onError(error);
      }
      for (let c = 0; c < components.length; c++) {
        const row = { candidate: g, numComponents: components[c], passed: false, meanScore: NaN, pooledScore: NaN, selectionScore: NaN, rank: null, errorId: "", errorMessage: "", foldScores: [] };
        const p = perCount.get(components[c]);
        if (p.failed) {
          Object.assign(row, p.failed);
        } else {
          try {
            for (let k = 0; k < splits.length; k++) row.foldScores.push(await scoreOf(splits[k].testIndices, p.labels[k], pooled));
            row.meanScore = row.foldScores.reduce((t, v) => t + v, 0) / splits.length;
            if (!fn || pooled) row.pooledScore = await scoreOf(splits.flatMap((s) => s.testIndices), p.labels.flat(), false);
            row.selectionScore = pooled ? row.pooledScore : row.meanScore;
            if (!Number.isFinite(row.selectionScore)) {
              throw workflowError("patworks:modelSelection:InvalidScore", pooled ? "The pooled scoring rule must produce one finite real scalar." : "Candidate selection score is nonfinite and cannot be ranked.");
            }
            row.passed = true;
          } catch (error) {
            if (!record) throw error;
            Object.assign(row, failure(error), { selectionScore: NaN });
          }
        }
        rows.push(row);
        labelsOf.push(row.passed ? p.labels : null);
      }
    }
    const maximize = settings.direction === "maximize";
    const scores = tiedScores(rows.map((row) => row.selectionScore), fn ? null : settings.scoring);
    const better = (r, best) => best === null || (maximize ? scores[r] > scores[best] : scores[r] < scores[best]);
    let optimal = null;
    const bestAt = components.map(() => null);
    rows.forEach((row, r) => {
      if (!row.passed) return;
      if (better(r, optimal)) optimal = r;
      const c = r % components.length;
      if (better(r, bestAt[c])) bestAt[c] = r;
    });
    if (optimal === null) {
      throw workflowError("patworks:modelSelection:NoSuccessfulCandidates", `All ${rows.length} path candidates failed. First failure [${rows[0].errorId}]: ${rows[0].errorMessage}`);
    }
    const signed = (r) => (maximize ? -scores[r] : scores[r]);
    const ranked = rows.map((_, r) => r).filter((r) => rows[r].passed).sort((p, q) => signed(p) - signed(q) || p - q);
    ranked.forEach((r, k) => (rows[r].rank = k + 1));
    let bestIndex = optimal;
    if (settings.scoreTolerance !== undefined) {
      const fewest = core.least(ranked.filter((r) => Math.abs(scores[r] - scores[optimal]) <= settings.scoreTolerance).map((r) => rows[r].numComponents));
      bestIndex = bestAt[components.indexOf(fewest)];
    }
    const max = Math.max(...components);
    const bestSplitLabels = labelsOf[bestIndex];
    const testCounts = new Array(n).fill(0);
    splits.forEach((s) => s.testIndices.forEach((i) => testCounts[i]++));
    let bestLabels = null;
    if (testCounts.every((c) => c === 1)) {
      bestLabels = new Array(n);
      splits.forEach((s, k) => s.testIndices.forEach((i, j) => (bestLabels[i] = bestSplitLabels[k][j])));
    }
    return {
      warnings: [...warnings],
      summary: {
        rows,
        classes,
        scoring: fn ? "custom" : settings.scoring,
        direction: settings.direction,
        aggregation: settings.aggregation,
        scoreTolerance: settings.scoreTolerance ?? null,
        numFolds: splits.length,
        bestIndex,
        bestNumComponents: rows[bestIndex].numComponents,
        bestScore: rows[bestIndex].selectionScore,
        optimalIndex: optimal,
        optimalNumComponents: rows[optimal].numComponents,
        optimalScore: rows[optimal].selectionScore,
        atUpperComponentLimit: rows[bestIndex].numComponents === max,
      },
      bestLabels,
      splitPredictions: splits.map((s, k) => ({ ids: s.testIndices.map((i) => dataset.ids[i]), labels: bestSplitLabels[k] })),
    };
  }

  const PLS_PATH_OPTIONS = [...SPLIT_KEYS, "splits", "scoring", "scoreTolerance", "direction", "aggregation", "modelOptions", "refit", "errorAction", "groups", "weights", "onProgress"];

  /**
   * Port of patworks.modelSelection.plsPathSearch: cross-validate every
   * preprocessing recipe of `candidates` (lists of steps; [] for none) with
   * each PLS component count of `components` on the same folds, and choose
   * the best (gridSearch shares one PLS fit per fold and recipe for all
   * counts, as plsPathSearch's path does). options: the split options or
   * foldIds, or splits (any makeSplits result or list, as gridSearch: every
   * held-out appearance of a row counts), scoring ("auto" = RMSE, a
   * regression metric or a function), direction (required for a function),
   * aggregation ("pooled" or "mean-fold"), scoreTolerance (the fewest components whose score is within
   * this ABSOLUTE difference of the best; default none), modelOptions
   * ({ scale, algorithm } of pls(); PLS centres but does not scale by default), refit (true),
   * errorAction ("record"), groups (labels, the name of a column, or true: an
   * error if a fold or a split puts one group in training and test), weights,
   * onProgress. Returns results (one row per recipe and count, recipe-major: candidate, components, score, meanScore, pooledScore,
   * foldScores, rank, status, error), candidates (the recipes), bestIndex, bestCandidate,
   * bestNumComponents, bestScore, bestCV, bestEstimator, optimalIndex,
   * optimalNumComponents, optimalScore, atUpperComponentLimit, and the split.
   * Several responses are predicted and scored together.
   */
  function plsPathSearch(...args) {
    const run = async (candidates, components, dataset, options = {}) => {
      const o = workflowOptions("plsPathSearch", options, PLS_PATH_OPTIONS);
      if (!Array.isArray(candidates) || !candidates.length || !candidates.every(Array.isArray)) {
        throw new PatworksError("INVALID_OPTION", "candidates must be a non-empty list of step lists ([] for no preprocessing).");
      }
      if (!Array.isArray(components) || !components.length || !components.every((c) => Number.isInteger(c) && c >= 1)) {
        throw new PatworksError("INVALID_OPTION", "components must be a non-empty list of whole numbers of at least 1.");
      }
      if (new Set(components).size !== components.length) throw workflowError("patworks:modelSelection:DuplicateComponents", "Component counts must be distinct.");
      const modelOptions = o.modelOptions ?? {};
      if (!isPlainObject(modelOptions)) throw new PatworksError("INVALID_OPTION", "modelOptions must be an object, e.g. { scale: true }.");
      if (Object.keys(modelOptions).some((k) => /^(numComponents|components)$/i.test(k))) {
        throw workflowError("patworks:modelSelection:PathModelOptions", "Set component counts through components, not modelOptions.");
      }
      onlyOptions("modelOptions of plsPathSearch", modelOptions, ["scale", "algorithm"], ["scale"]);
      const { scale = false, algorithm } = modelOptions;
      pls({ components: 1, scale, algorithm }); // (an algorithm that there is not is a mistake of the call)
      const tolerance = o.scoreTolerance;
      if (tolerance !== undefined && !(typeof tolerance === "number" && Number.isFinite(tolerance) && tolerance >= 0)) {
        throw new PatworksError("INVALID_OPTION", `scoreTolerance must be a finite number of at least 0; got ${shown(tolerance)}.`);
      }
      const refit = o.refit ?? true;
      if (typeof refit !== "boolean") throw new PatworksError("INVALID_OPTION", `refit must be true or false; got ${shown(refit)}.`);
      const scoring = searchScoring("plsPathSearch", o);
      if (scoring.metric && metricDefinition(scoring.metric).task !== "regression") {
        throw workflowError("patworks:modelSelection:PathScoring", "This path search requires a regression metric.");
      }
      const grid = candidates.flatMap((steps, c) => components.map((a) => ({ candidate: c, components: a })));
      const factory = (p) => pipeline(...candidates[p.candidate], pls({ components: p.components, scale, algorithm }));
      // (Gaps as gridSearch takes them, for recipes that start with an imputer: PATworks' plsPathSearch refuses them.)
      const searchOptions = {
        ...splitOnly(o),
        splits: o.splits,
        groups: o.groups,
        scoring: o.scoring,
        direction: o.direction,
        aggregation: o.aggregation,
        weights: o.weights,
        errorAction: o.errorAction,
        onProgress: o.onProgress,
        refit: false,
      };
      const better = (a, b) => (scoring.maximize ? a > b : a < b);
      let optimal;
      // The fewest components within the tolerance of the best score, and of the recipes with these the best.
      const choose = (results, top) => {
        optimal = top;
        if (tolerance === undefined) return top;
        const passed = [...results.keys()].filter((k) => results[k].status === "passed");
        const fewest = core.least(passed.filter((k) => Math.abs(results[k].score - results[top].score) <= tolerance).map((k) => grid[k].components));
        return passed.filter((k) => grid[k].components === fewest).reduce((best, k) => (better(results[k].score, results[best].score) ? k : best));
      };
      const search = await searchGrid("plsPathSearch", [factory, grid, dataset, searchOptions], choose);
      const rows = search.results.map((r, k) => ({ ...r, candidate: grid[k].candidate, components: grid[k].components, parameters: undefined }));
      const best = search.bestIndex;
      const chosen = grid[best];
      const bestEstimator = refit ? await refitBest(factory(chosen), dataset, search) : null;
      if (bestEstimator) search.warnings.push(...emWarnings(bestEstimator, "the refit on all rows"));
      const { results: _r, bestIndex: _b, bestParameters: _p, bestScore: _s, bestCV, bestEstimator: _e, ...rest } = search;
      return {
        ...rest,
        results: rows.map(({ parameters, ...r }) => r),
        candidates: candidates.map((steps) => Object.freeze(steps.slice())),
        scoreTolerance: tolerance ?? null,
        bestIndex: best,
        bestCandidate: chosen.candidate,
        bestSteps: candidates[chosen.candidate],
        bestNumComponents: chosen.components,
        bestScore: rows[best].score,
        bestCV,
        bestEstimator,
        optimalIndex: optimal,
        optimalNumComponents: grid[optimal].components,
        optimalScore: rows[optimal].score,
        atUpperComponentLimit: chosen.components === Math.max(...components),
      };
    };
    return viaCopies((...given) => searching(given[2], () => run(...given)), this, args);
  }

  const BOOTSTRAP_OPTIONS = ["numBootstraps", "confidence", "method", "resample", "groups", "blockLength", "queryX", "quantities", "alignment", "procrustesMode", "allowReflection", "jackknife", "keepBootstraps", "seed", "maxMemoryMB"];

  /** maxMemoryMB, clamped to MAX_BOOTSTRAP_MEMORY_MB (PATworks has no upper bound): { value, warning }. */
  function bootstrapMemory(value) {
    positive(value, "maxMemoryMB");
    if (value <= MAX_BOOTSTRAP_MEMORY_MB) return { value, warning: null };
    return {
      value: MAX_BOOTSTRAP_MEMORY_MB,
      warning: `maxMemoryMB ${value} was lowered to ${MAX_BOOTSTRAP_MEMORY_MB} MB (pw.MAX_BOOTSTRAP_MEMORY_MB): the WebAssembly engine addresses 4 GiB in all, with room needed for the engine and the data.`,
    };
  }

  /** Options of bootstrapPLS / bootstrapPCA as the engine reads them. */
  function bootstrapSettings(kind, o, dataset) {
    const resamples = kind === "pls" ? ["samples", "groups", "moving-block", "wild-rademacher", "wild-mammen"] : ["samples", "groups", "moving-block"];
    const settings = {
      // PATworks has no upper bound; maxMemoryMB refuses runs too large, and
      // counts cross to the engine as 32-bit (wasm32) sizes.
      numBootstraps: wholeNumber(o.numBootstraps ?? 500, "numBootstraps", 50, 4294967295),
      confidence: probability(o.confidence ?? 0.95, "confidence"),
      method: oneOf(o.method ?? "bca", "method", ["bca", "bc", "percentile", "basic"]),
      resample: oneOf(o.resample ?? "samples", "resample", resamples),
      alignment: oneOf(o.alignment ?? "correlation", "alignment", ["correlation", "procrustes", "none"]),
      procrustesMode: oneOf(o.procrustesMode ?? "both", "procrustesMode", ["scores", "loadings", "both"]),
      allowReflection: flag(o.allowReflection ?? true, "allowReflection"),
      jackknife: oneOf(o.jackknife ?? "auto", "jackknife", ["on", "off", "auto"]),
      keepBootstraps: flag(o.keepBootstraps ?? false, "keepBootstraps"),
      seed: wholeNumber(o.seed ?? 0, "seed", 0, 4294967295),
      maxMemoryMB: 512,
    };
    if (o.blockLength !== undefined && o.blockLength !== null) settings.blockLength = wholeNumber(o.blockLength, "blockLength", 0, Number.MAX_SAFE_INTEGER);
    if (o.extraComponents !== undefined) settings.extraComponents = wholeNumber(o.extraComponents, "extraComponents", 0, Number.MAX_SAFE_INTEGER);
    if (o.quantities !== undefined) {
      const list = typeof o.quantities === "string" ? [o.quantities] : o.quantities;
      if (!Array.isArray(list) || !list.length || list.some((q) => typeof q !== "string")) throw uncertaintyError("patworks:modelSelection:Quantities", "Select at least one supported bootstrap quantity.");
      settings.quantities = list;
    }
    let labels = null;
    if (o.groups !== undefined && o.groups !== null && o.groups !== false) {
      const list = labelsOf(dataset, o.groups, "groups");
      const values = list && typeof list.length === "number" ? Array.from(list) : null;
      const kinds = new Set(values?.map((v) => typeof v));
      if (!values || values.length !== dataset.rows || kinds.size !== 1 || !["string", "number", "boolean"].includes([...kinds][0]) || values.some((v) => (typeof v === "number" && !Number.isFinite(v)) || v === "")) {
        throw uncertaintyError("patworks:modelSelection:Groups", "Group resampling needs one explicit finite, nonmissing group label per row.");
      }
      const coded = sortedCodes(values.map((v) => (typeof v === "boolean" ? Number(v) : v)));
      settings.groups = Array.from(coded.codes);
      labels = { rows: values.slice(), distinct: coded.labels };
    }
    const memory = bootstrapMemory(o.maxMemoryMB ?? 512);
    settings.maxMemoryMB = memory.value;
    return { settings, labels, notes: memory.warning ? [memory.warning] : [] };
  }

  /** The template of bootstrapPLS: a component count or a pipeline ending in pls() (null: neither). */
  function plsBootstrapTemplate(template) {
    if (typeof template === "number") {
      if (!Number.isInteger(template) || template < 1) throw uncertaintyError("patworks:modelSelection:Template", "A component-count template must be a positive integer.");
      return pipeline(pls({ components: template, scale: false }));
    }
    if (template instanceof FittedPipeline || isRefitFitted(template)) throw uncertaintyError("patworks:modelSelection:FittedTemplate", "Supply an unfitted template so every bootstrap and reference fit recalibrates.");
    return isPipelineTemplate(template) ? template : null;
  }

  const UNSEEN = "patworks:preprocessing:UnseenGroup";
  // Why replicates fail when the first did for a group that its draw had not, or for a wavelength without a value in it, and what to do.
  const undrawn = `A draw that holds no row of a group has no mean for the rows of that group which it left out, or for those of queryX. ${UNSEEN_ADVICE}`;
  const unfilled = 'A draw in which a wavelength has no value at all learns nothing to fill it with: leave such wavelengths out, or give fittedImputerStep() the option allMissing: "constant" (then fillValue stands there) or strategy: "interpolate".';

  /** Run the engine's latent bootstrap and add the axis, ids and timing. */
  function runLatentBootstrap(kind, loop, steps, components, scale, dataset, settings, labels, query, notes = []) {
    const started = performance.now();
    let result;
    try {
      result = unpackResult(
        loop === "engine-chain" ? bootstrapChainCall(kind, steps, components, scale, dataset, settings, query) :
        xengine().latentBootstrap(kind, engineSteps(steps), dataset.X, dataset.rows, dataset.cols, kind === "pls" ? dataset.Y : new Float64Array(0), Float64Array.from(dataset.axis), components, scale, JSON.stringify(settings), query ? query.X : new Float64Array(0), query ? query.rows : 0),
      );
    } catch (error) {
      const all = "patworks:modelSelection:AllReplicatesFailed";
      const failure = uncertaintyFailure(error, "BOOTSTRAP_FAILED", dataset, query);
      if (failure.message.includes(all) && failure.details?.id === UNSEEN) throw uncertaintyError(all, `${failure.message.replace(` (${all})`, "").replace(`${UNSEEN_ADVICE} (${UNSEEN})`, undrawn)}`);
      if (failure.details?.id === "patworks:modelSelection:MemoryLimit") {
        const id = ` (${failure.details.id})`;
        const text = failure.message.endsWith(id) ? failure.message.slice(0, -id.length) : failure.message;
        // The engine's address bound (not PATworks' MaxMemoryMB): maxMemoryMB cannot help.
        const address = /^The bootstrap needs about/.test(text);
        // The jackknife runs for BCa only when on, or "auto" with at most 2000 units (runLatentBootstrap.m).
        const units = (() => {
          if (settings.resample === "moving-block") {
            const n = dataset.rows;
            const length = settings.blockLength ?? Math.max(2, Math.min(n - 1, Math.floor(Math.cbrt(n) + 0.5)));
            return Math.max(2, Math.floor(n / length));
          }
          if (settings.groups && (settings.resample === "groups" || settings.resample.startsWith("wild"))) return new Set(settings.groups).size;
          return dataset.rows;
        })();
        const jackknife = settings.method === "bca" && (settings.jackknife === "on" || (settings.jackknife === "auto" && units <= 2000));
        const advice = address
          ? ` Reduce ${((items) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}` : items[0]))(["numBootstraps", "quantities", ...(settings.keepBootstraps ? ["keepBootstraps"] : []), ...(query ? ["the queryX rows"] : [])])}${jackknife ? ', or use jackknife: "off" or method "percentile"' : ""} (raising maxMemoryMB does not raise this bound).`
          : ` Reduce numBootstraps or quantities (e.g. ["reg", "vip"]: loadings and weights hold variables x components values per draw)${jackknife ? ', use jackknife: "off" or method "percentile" (the BCa jackknife adds one set of arrays per row or group)' : ""}${settings.maxMemoryMB < MAX_BOOTSTRAP_MEMORY_MB ? `, or raise maxMemoryMB if the device has the memory (at most ${MAX_BOOTSTRAP_MEMORY_MB} MB in WebAssembly)` : ""}.`;
        throw new PatworksError(failure.code, `${text}${advice}${id}`, failure.details);
      }
      throw failure;
    }
    const index = (list) => list.map((v) => Array.from(v));
    // After band features or a composite the variables of the loadings are named, and stand at no wavelength.
    const { featureNames } = result;
    delete result.featureNames;
    if (featureNames) Object.assign(result, { keptColumns: null, featureAxis: null, featureNames });
    else {
      result.keptColumns = Array.from(result.keptColumns);
      result.featureAxis = Float64Array.from(result.keptColumns, (j) => dataset.axis[j]);
    }
    result.axisName = dataset.axisName;
    result.axisUnit = dataset.axisUnit;
    result.ids = dataset.ids.slice();
    // PATworks' Groups (one label per row) and the units in their code order.
    result.groups = labels?.rows ?? null;
    result.groupLabels = labels?.distinct ?? null;
    result.resampleIndices = index(result.resampleIndices);
    result.jackknife.indices = index(result.jackknife.indices);
    if (result.oobPrediction) result.outOfBagPredictions = result.oobPrediction;
    const why = { [UNSEEN]: undrawn, "patworks:preprocessing:AllMissingColumn": unfilled }[result.diagnostics.errorIdentifiers.find(Boolean)];
    if (why) result.warnings = result.warnings.map((text) => text.replace(" (patworks:modelSelection:FailedReplicates)", ` ${why}$&`));
    if (notes.length) result.warnings = [...notes, ...result.warnings];
    // PATworks resamples rows unless told the unit (Resample="groups", or
    // Groups with a wild bootstrap); replicates of one group drawn row by row
    // make the intervals too narrow for new groups: say so.
    const told = dataset.groups ? { name: dataset.groupName ?? "group", labels: dataset.groups, ask: "true" } : rowsTogether(dataset, steps).map((column) => ({ ...column, ask: `"${column.name}"` }))[0];
    if (told && settings.groups === undefined) {
      const sizes = new Map();
      for (const g of told.labels) sizes.set(g, (sizes.get(g) ?? 0) + 1);
      const largest = core.greatest(sizes.values());
      if (largest > 1) {
        result.warnings = [
          ...result.warnings,
          `The dataset has ${sizes.size} groups (${told.name}) of up to ${largest} rows, but resample "${settings.resample}" ${settings.resample.startsWith("wild") ? "draws one multiplier per row" : "draws rows, not groups"}: rows of one group stay correlated, so these intervals are too narrow for new groups. Use { ${settings.resample.startsWith("wild") ? "" : 'resample: "groups", '}groups: ${told.ask} } to resample whole groups.`,
        ];
      }
    }
    if (result.queryPrediction) result.queryPrediction.ids = query.ids.slice();
    const { responseNames, responseUnits } = dataset;
    if (kind === "pls" && responseNames.length > 1) {
      const named = { responseNames: responseNames.slice(), responseUnits: responseUnits.slice() };
      Object.assign(result, named);
      for (const of of [result.oobPrediction, result.queryPrediction]) if (of) Object.assign(of, { cols: responseNames.length, ...named });
    } else if (kind === "pls" && responseNames[0]) {
      const named = { responseName: responseNames[0], responseUnit: responseUnits[0] ?? "" };
      for (const of of [result, result.oobPrediction, result.queryPrediction]) if (of) Object.assign(of, named);
    }
    result.seconds = (performance.now() - started) / 1000;
    return result;
  }

  /**
   * Port of patworks.modelSelection.bootstrapPLS: refit a PLS pipeline on
   * numBootstraps resampled calibration sets and return confidence intervals
   * for its regression coefficients, VIP, X loadings and X weights (pointwise
   * and simultaneous bands over the variables), plus out-of-bag predictions
   * and, for options.queryX, jackknife+-after-bootstrap prediction intervals.
   * `template` is a pipeline ending with pls() (its preprocessing is refitted
   * in every replicate) or a number of components (pls({ components, scale:
   * false })). options (PATworks' defaults):
   *   numBootstraps   500 (at least 50)
   *   confidence      0.95
   *   method          "bca" (bias-corrected and accelerated: needs the
   *                   jackknife), "bc", "percentile" or "basic"
   *   resample        "samples", "groups" (whole groups), "moving-block"
   *                   (circular blocks of consecutive rows), "wild-rademacher"
   *                   or "wild-mammen" (responses yhat + v e)
   *   groups          one label per row, the name of a column, or true for the dataset's groups
   *   blockLength     rows per block (default round(n^(1/3)), 2..n-1)
   *   queryX          a dataset of new spectra on the same axis
   *   quantities      any of "loadings", "weights", "reg", "vip", "scores"
   *                   (default the first four)
   *   alignment       "correlation" (sign and order), "procrustes" or "none"
   *   procrustesMode  "both", "scores" or "loadings"; allowReflection (true)
   *   jackknife       "auto" (on up to 2000 units), "on" or "off"
   *   keepBootstraps  keep every replicate (false)
   *   seed            0; maxMemoryMB 512
   * Returns regressionCoefficients and vip (variables x 1), loadings and
   * weights (variables x components), each { original, lower, upper,
   * simultaneousLower, simultaneousUpper, mean, standardDeviation, bias, ... }
   * as matrices; oobPrediction (mean, median, lower, upper, residuals,
   * counts per calibration row, rmse); queryPrediction (nominal, lower,
   * upper); method (as used), methodFallback, numValid, numFailed,
   * jackknife, diagnostics, resampleIndices (0-based rows), featureAxis and
   * keptColumns (the variables the model saw; both null after band features or
   * a composite, where featureNames names them).
   *
   * Of a dataset with several responses one PLS is fitted to all: then
   * regressionCoefficients and vip have a column for each (its VIP by the
   * formula of one response, not the pooled one of vip()), and mean, median,
   * lower, upper, residuals and nominal a value for each, row by row, `cols`
   * wide. oobPrediction.rmse is the mean over the responses, rmsePerResponse
   * has each; responseNames and responseUnits are those of the dataset (of one
   * that has a name, responseName and responseUnit). The
   * refits use the algorithm of pls().
   *
   * Spectra with gaps (NaN), queryX too, need fittedImputerStep() as the
   * first step, which every draw fits anew; PATworks takes complete ones only.
   *
   * The resamples are drawn from MATLAB's mt19937ar stream seeded with
   * `seed`, replicate after replicate; PATworks draws replicate b from
   * substream b of an mrg32k3a stream, so the same seed gives other
   * resamples (the intervals have the same definition).
   */
  function bootstrapPLS(...args) {
    const run = async (template, dataset, options = {}) => {
      const resolved = plsBootstrapTemplate(template);
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "bootstrapPLS needs a dataset.");
      const o = workflowOptions("bootstrapPLS", options, BOOTSTRAP_OPTIONS);
      const plan = resolvePlan(resolved, "bootstrapPLS");
      const steps = resolved.steps.slice(0, -1);
      checkInput(plan, dataset);
      checkFlat(steps, dataset);
      const { settings, labels, notes } = bootstrapSettings("pls", o, dataset);
      let query = null;
      if (o.queryX !== undefined) {
        if (!(o.queryX instanceof Dataset)) throw uncertaintyError("patworks:modelSelection:QueryX", "queryX must be a dataset of new spectra.");
        if (o.queryX.cols !== dataset.cols) throw uncertaintyError("patworks:modelSelection:QueryX", `QueryX width (${o.queryX.cols}) must match training X width (${dataset.cols}).`);
        if (!sameAxis(o.queryX.axis, dataset.axis)) {
          const j = o.queryX.axis.findIndex((v, k) => v !== dataset.axis[k]);
          throw uncertaintyError("patworks:modelSelection:QueryX", `QueryX has the training width (${dataset.cols}) but another axis: variable ${j + 1} is ${o.queryX.axis[j]} ${o.queryX.axisUnit ?? ""}, the training spectra's ${dataset.axis[j]} ${dataset.axisUnit ?? ""}.`.replace(/ +,/g, ","));
        }
        checkInput(plan, o.queryX, { response: false });
        query = o.queryX;
      }
      if (query && !query.groups && steps.some((step) => declared(step).rows.some(({ at }) => at !== "fit"))) throw new PatworksError("INVALID_STEP", "queryX has no groups, and a step of the template centres each new row by the mean of its own: give them with queryX.withGroups(), or use mode: \"centroid\".", { id: "patworks:preprocessing:MissingGroupLabels" });
      const last = resolved.steps[resolved.steps.length - 1];
      if (last.algorithm) settings.algorithm = last.algorithm;
      return runLatentBootstrap("pls", plan.loop, steps, last.components, last.scale, dataset, settings, labels, query, notes);
    };
    return viaExtras(run, this, args);
  }

  /**
   * Port of patworks.modelSelection.bootstrapPCA: confidence intervals for
   * the loadings and scores of a PCA (mean-centred, exact SVD) refitted on
   * resampled rows. `template` is a number of components, or { components,
   * steps } with preprocessing steps (refitted in every replicate). Options
   * as bootstrapPLS (resample "samples", "groups" or "moving-block"; no
   * queryX), plus extraComponents (1: components fitted beyond `components`
   * in each replicate, so that components that swap order can be matched);
   * quantities "loadings" and "scores" (default both). Returns loadings and
   * scores blocks, scoreGlobalLimits and scoreAsymptoticLimits (descriptive
   * score ranges), varianceExplained and the rest as bootstrapPLS.
   */
  function bootstrapPCA(...args) {
    const run = async (template, dataset, options = {}) => {
      let components = template;
      let steps = [];
      if (isPlainObject(template)) {
        const t = workflowOptions("bootstrapPCA's template", template, ["components", "steps"]);
        components = t.components;
        steps = t.steps ?? [];
        if (!Array.isArray(steps) || steps.some((s) => !s || typeof s.op !== "string" || isModel(s) || isClassifier(s))) {
          throw uncertaintyError("patworks:modelSelection:Preprocessing", "steps must be a list of preprocessing steps (no model).");
        }
      }
      if (!Number.isInteger(components) || components < 1) throw uncertaintyError("patworks:modelSelection:Template", "bootstrapPCA needs a number of components (a positive integer), or { components, steps }.");
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "bootstrapPCA needs a dataset.");
      const o = workflowOptions("bootstrapPCA", options, [...BOOTSTRAP_OPTIONS.filter((k) => k !== "queryX"), "extraComponents"]);
      const plan = resolvePlan(steps, "bootstrapPCA");
      // A step that learns references is refused by the engine: a PCA has none.
      checkInput(plan, dataset, { response: false });
      checkFlat(steps, dataset);
      const { settings, labels, notes } = bootstrapSettings("pca", o, dataset);
      return runLatentBootstrap("pca", plan.loop, steps, components, false, dataset, settings, labels, null, notes);
    };
    return viaExtras(run, this, args);
  }

  /**
   * Port of patworks.modelSelection.plsdaPathSearch: cross-validate every
   * preprocessing candidate (a list of steps; [] for none) with each count of
   * `components` using PLS-DA, rank them by the score (balanced accuracy by
   * default) and refit the best on all rows of `dataset`.
   *
   * options: the split options of crossValidate (method, folds, blockSize,
   * seed), and
   *   scoring          "balancedAccuracy" (default; "auto" too), "accuracy", "mcc"
   *   scoreTolerance   choose the fewest components whose score is within this
   *                    absolute difference of the best (default none)
   *   direction        "auto" (maximize), "maximize" or "minimize"
   *   aggregation      "pooled" (default; "auto" too): one score over all
   *                    held-out rows, or "mean-fold": the mean of fold scores
   *   weights          one nonnegative weight per row, used in scoring
   *   modelOptions     { scale, algorithm } of plsda() (not components)
   *   errorAction      "record" (default: a failing combination is recorded)
   *                    or "error"
   *   refit            fit the best pipeline on all rows (default true)
   *
   * Returns results (one row per candidate and count: candidate, components,
   * status, selectionScore, pooledScore, meanScore, foldScores, rank,
   * errorId, errorMessage), best and optimal (tolerance aside) index,
   * components and score, atUpperComponentLimit, the best row's out-of-fold
   * predictions, and bestEstimator (the refitted pipeline).
   */
  function plsdaPathSearch(...args) {
    const run = async (candidates, components, dataset, options = {}) => {
      if (options === null || typeof options !== "object" || Array.isArray(options)) throw new PatworksError("INVALID_OPTION", "plsdaPathSearch options must be an object.");
      const known = ["method", "folds", "blockSize", "seed", "scoring", "scoreTolerance", "direction", "aggregation", "weights", "modelOptions", "errorAction", "refit", ...PLSDA_PATH_KEYS];
      for (const key of Object.keys(options)) {
        if (!known.includes(key)) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of plsdaPathSearch (${known.join(", ")}).`);
      }
      if (!Array.isArray(candidates) || !candidates.length || !candidates.every(Array.isArray)) {
        throw new PatworksError("INVALID_OPTION", "candidates must be a non-empty list of step lists ([] for no preprocessing).");
      }
      const plans = candidates.map((steps) => {
        if (steps.some((s) => !s || typeof s.op !== "string" || isAnyModel(s))) {
          throw new PatworksError("INVALID_OPTION", "A candidate holds preprocessing steps only; the model is plsda() with modelOptions.");
        }
        return resolvePlan(steps, "plsdaPathSearch");
      });
      if (!Array.isArray(components) || !components.length || !components.every((c) => Number.isInteger(c) && c >= 1)) {
        throw new PatworksError("INVALID_OPTION", "components must be a non-empty list of whole numbers of at least 1.");
      }
      const { scoring = "balancedAccuracy", scoreTolerance, direction = "auto", aggregation = "auto", weights, modelOptions = {}, errorAction = "record", refit = true } = options;
      if (modelOptions && typeof modelOptions === "object" && Object.keys(modelOptions).some((k) => k.toLowerCase() === "components" || k.toLowerCase() === "numcomponents")) {
        throw new PatworksError("INVALID_OPTION", "Set component counts through components, not modelOptions. (patworks:modelSelection:PathModelOptions)");
      }
      const model = plsda({ components: 1, ...modelOptions });
      if (!["auto", "maximize", "minimize"].includes(direction)) throw new PatworksError("INVALID_OPTION", `direction must be "auto", "maximize" or "minimize"; got ${shown(direction)}.`);
      if (!["auto", "pooled", "mean-fold"].includes(aggregation)) throw new PatworksError("INVALID_OPTION", `aggregation must be "auto", "pooled" or "mean-fold"; got ${shown(aggregation)}.`);
      if (!["record", "error"].includes(errorAction)) throw new PatworksError("INVALID_OPTION", `errorAction must be "record" or "error"; got ${shown(errorAction)}.`);
      if (typeof refit !== "boolean") throw new PatworksError("INVALID_OPTION", `refit must be true or false; got ${shown(refit)}.`);
      if (scoreTolerance !== undefined && !(typeof scoreTolerance === "number" && Number.isFinite(scoreTolerance) && scoreTolerance >= 0)) {
        throw new PatworksError("INVALID_OPTION", `scoreTolerance must be a finite number of at least 0; got ${shown(scoreTolerance)}.`);
      }
      let w;
      if (weights !== undefined) {
        if (!weights || weights.length !== dataset.rows || !Array.from(weights).every((v) => typeof v === "number")) {
          throw new PatworksError("INVALID_OPTION", `weights must hold one number per row (${dataset.rows}).`);
        }
        w = Float64Array.from(weights);
      }
      // Scoring callbacks, any makeSplits design, Groups and smoother candidates: model-selection completions section.
      if (typeof scoring === "function" && direction === "auto") {
        throw workflowError("patworks:modelSelection:MissingDirection", "Callback scoring requires an explicit optimization Direction.");
      }
      const resolved = typeof scoring === "function" ? null : classScoring(scoring);
      const names = dataset.groupNames();
      const { split, foldIds, design } = plsdaPathSplits(dataset, options, names);
      requireClasses(dataset, "plsdaPathSearch");
      checkSplitGroups(dataset, options.groups, design ? design.splits : foldSplits(foldIds));
      let summary;
      let bestLabels;
      let splitPredictions = null;
      let told = [];
      if (resolved && foldIds && plans.every((plan) => plan.loop === "engine-plain")) {
        const search = runClassSearch(dataset, candidates, components, foldIds, model, { scoring: resolved, direction, aggregation, scoreTolerance, weights: w, errorAction }, plans[0]);
        try {
          summary = JSON.parse(search.summary);
          bestLabels = Array.from(search.predictions(summary.bestIndex), (k) => summary.classes[k]);
        } finally {
          search.free();
        }
      } else {
        ({ summary, bestLabels, splitPredictions, warnings: told } = await plsdaPathByRefit(dataset, candidates, plans, components, design ? design.splits : foldSplits(foldIds), model, {
          scoring: resolved ?? scoring,
          direction: direction === "auto" ? "maximize" : direction,
          aggregation: aggregation === "auto" ? "pooled" : aggregation,
          scoreTolerance,
          weights: w,
          errorAction,
        }));
      }
      const results = summary.rows.map((r) => ({
        candidate: r.candidate,
        components: r.numComponents,
        status: r.passed ? "passed" : "failed",
        selectionScore: r.selectionScore ?? NaN,
        pooledScore: r.pooledScore ?? NaN,
        meanScore: r.meanScore ?? NaN,
        foldScores: Float64Array.from(r.foldScores, (v) => v ?? NaN),
        rank: r.rank,
        errorId: r.errorId,
        errorMessage: r.errorMessage,
      }));
      const best = results[summary.bestIndex];
      const bestSteps = candidates[best.candidate];
      const bestEstimator = refit ? await refitBest(pipeline(...bestSteps, plsda({ ...modelOptions, components: best.components })), dataset, { splits: design?.splits }) : null;
      return {
        ...split,
        ...(split.method === "groups" ? { foldNames: names } : {}),
        warnings: [...(foldIds ? leakWarnings(dataset, { split, foldIds, names }, candidates) : []), ...told],
        numFolds: summary.numFolds,
        foldIds: foldIds ? Array.from(foldIds) : null,
        scoring: summary.scoring,
        direction: summary.direction,
        aggregation: summary.aggregation,
        scoreTolerance: summary.scoreTolerance,
        classes: summary.classes,
        results,
        candidates: candidates.map((steps) => Object.freeze(steps.slice())),
        bestIndex: summary.bestIndex,
        bestCandidate: best.candidate,
        bestSteps,
        bestComponents: summary.bestNumComponents,
        bestScore: summary.bestScore,
        optimalIndex: summary.optimalIndex,
        optimalComponents: summary.optimalNumComponents,
        optimalScore: summary.optimalScore,
        atUpperComponentLimit: summary.atUpperComponentLimit,
        optimalAtUpperComponentLimit: summary.optimalAtUpperComponentLimit,
        bestPredictions: bestLabels ? new ClassPredictions({ ids: dataset.ids.slice(), labels: bestLabels, classes: summary.classes, className: dataset.className, components: best.components }) : null,
        ...(design ? { testCounts: design.testCounts, isPartition: design.isPartition, splits: frozenCopy(design.splits), bestSplitPredictions: splitPredictions } : {}),
        bestEstimator,
      };
    };
    return viaCopies((...given) => searching(given[2], () => run(...given)), this, args);
  }

  /**
   * The engine's latent bootstrap with the steps as a chain: PATworks refits
   * the whole pipeline in every replicate (fitBootstrapModel), so each filter
   * and smoother is fitted on the replicate's rows, with its responses (PLS)
   * and the groups of its rows (GLSW mode "grouped" without xExternal), and
   * the external spectra of EPO and GLSW whole.
   */
  function bootstrapChainCall(kind, steps, components, scale, dataset, settings, query) {
    const { json, data, shapes, codes } = chainPayloadWithGroups(steps, dataset);
    return xengine().latentBootstrapChain(
      kind,
      json,
      dataset.X,
      dataset.rows,
      dataset.cols,
      kind === "pls" ? dataset.Y : new Float64Array(0),
      Float64Array.from(dataset.axis),
      components,
      scale,
      JSON.stringify(settings),
      query ? query.X : new Float64Array(0),
      query ? query.rows : 0,
      codes,
      data,
      shapes,
      fittedGroupCodes(dataset.groups && [...new Set(dataset.groups)], query?.groups),
    );
  }

  // (The first line are the functions; the second serves permutationTest() and nestedValidate() in studies.js.)
  /** scoredCV for a classifier route: from its out-of-fold labels (plsda(): of every count), every metric weighted. */
  async function scoredClassCV(result, dataset, scorer) {
    const folds = scorer.folds ?? heldOutRows(result.foldIds);
    const scored = await scorer.all(result.predictions.labels, folds);
    const weighted = (labels, metric) => nativeScore(dataset.classes, labels, metric, scorer.weights);
    if (!result.outOfFold) {
      return { ...result, ...scored, foldScores: Float64Array.from(scored.foldScores), metrics: Object.fromEntries(SCORINGS.map((m) => [m, weighted(result.predictions.labels, m)])) };
    }
    const { scores, best } = scorer.metric ? await scoreCurve(result.outOfFold, folds, scorer) : { scores: null, best: null };
    return {
      ...result,
      ...scored,
      scores,
      curve: Object.fromEntries(SCORINGS.map((m) => [m, Float64Array.from(result.outOfFold, (labels) => weighted(labels, m))])),
      bestComponents: best === null ? null : best + 1,
    };
  }

  /**
   * crossValidate for a plsda() pipeline: out-of-fold class labels with
   * 1..components components (one PLS-DA fit per fold, preprocessing that
   * learns from the data refitted in every training fold), scored on all
   * held-out rows together. options: the split options of crossValidate and
   * `scoring` ("balancedAccuracy", the default of plsdaPathSearch, or
   * "accuracy", "mcc"). Returns the resolved split, `predictions` (labels
   * with `components`), `score` (the scoring metric with `components`), the
   * curves `curve.accuracy`, `curve.balancedAccuracy`, `curve.mcc` over
   * 1..components, `scores` (the scoring metric's curve), `bestComponents`
   * (highest score, the fewest on ties) and `outOfFold` (labels per count).
   */
  async function crossValidateClasses(template, dataset, options, plan) {
    const last = template.steps[template.steps.length - 1];
    const scoring = classScoring(options.scoring ?? "balancedAccuracy");
    const names = dataset.groupNames();
    const split = resolveSplit(dataset.rows, splitOnly(options), names.length);
    requireClasses(dataset, "crossValidate of plsda()");
    const foldIds = splitFoldIds(dataset, split, names);
    const components = Array.from({ length: last.components }, (_, a) => a + 1);
    // The engine's PLS-DA path search takes plain steps only.
    if (plan.loop === "refit") return crossValidateClassesByRefit(template, dataset, split, foldIds, names, scoring, plan);
    const search = runClassSearch(dataset, [template.steps.slice(0, -1)], components, foldIds, last, { scoring, errorAction: "error" }, plan);
    const { summary, scores, outOfFold } = core.readClassSearch(search, last.components);
    const curve = core.classCurves(classMetric, dataset.classes, outOfFold);
    return {
      ...split,
      ...(split.method === "groups" ? { foldNames: names } : {}),
      warnings: leakWarnings(dataset, { split, foldIds, names }),
      numFolds: summary.numFolds,
      foldIds: Array.from(foldIds),
      scoring,
      components: last.components,
      predictions: new ClassPredictions({ ids: dataset.ids.slice(), labels: outOfFold[last.components - 1], classes: summary.classes, className: dataset.className, components: last.components }),
      score: scores[last.components - 1],
      scores,
      curve,
      bestComponents: summary.bestNumComponents,
      outOfFold,
    };
  }

  /**
   * crossValidateClasses for steps the engine's path search does not take (the
   * smoothers section's): in every training fold the preprocessing is fitted
   * on the training rows, as plsda().fit fits it, and PLS-DA with 1..components
   * components (one fit per count: the first a components of a PLS fit do not
   * depend on how many follow) classifies the held-out rows. Same result
   * object, scored on all held-out rows together, as the engine's route.
   *
   * With missingX: "em" and no step before it every count has an imputation of
   * its own, so only `components` is fitted: `scores`, `curve`,
   * `bestComponents` and `outOfFold` are null, and `metrics` has the pooled
   * accuracy, balancedAccuracy and mcc.
   */
  async function crossValidateClassesByRefit(template, dataset, split, foldIds, names, scoring, plan) {
    const last = template.steps[template.steps.length - 1];
    const pre = template.steps.slice(0, -1);
    const classes = classMetric(requireClasses(dataset, "PLS-DA cross-validation"), dataset.classes, "accuracy").classOrder;
    checkInput(plan, dataset);
    checkFlat(pre, dataset);
    const numFolds = core.greatest(foldIds) + 1;
    if (!plan.model.path) {
      const labels = new Array(dataset.rows).fill(null);
      const em = emLog(numFolds);
      await refitFolds(template, dataset, foldDesign(foldIds), (p, test) => test.forEach((row, j) => (labels[row] = p.labels[j])), foldFailure(dataset, { split, foldIds, names }), null, em);
      const metrics = nativeScores(dataset.classes, labels);
      if (!Number.isFinite(metrics[scoring])) throw workflowError("patworks:modelSelection:InvalidScore", "The pooled scoring rule must produce one finite real scalar.");
      return {
        ...split,
        ...(split.method === "groups" ? { foldNames: names } : {}),
        warnings: [...leakWarnings(dataset, { split, foldIds, names }, template), ...em.warnings],
        numFolds,
        foldIds: Array.from(foldIds),
        scoring,
        components: last.components,
        predictions: new ClassPredictions({ ids: dataset.ids.slice(), labels, classes: classes.slice(), className: dataset.className, components: last.components }),
        score: metrics[scoring],
        scores: null,
        curve: null,
        bestComponents: null,
        outOfFold: null,
        curveNote: NO_CURVE,
        metrics,
        ...em.fields(),
      };
    }
    const outOfFold = Array.from({ length: last.components }, () => new Array(dataset.rows).fill(null));
    const em = emLog(numFolds);
    await refitFolds(template, dataset, foldDesign(foldIds), (labels, test, _, a) => test.forEach((row, j) => (outOfFold[a - 1][row] = labels[j])), rethrow, {
      plan,
      counts: () => outOfFold.map((_, a) => a + 1),
      // All counts are reported, so the largest decides before any is fitted.
      tooMany({ rows, cols }, k) {
        const limit = Math.min(rows, cols);
        if (last.components <= limit) return;
        throw new PatworksError(
          "COMPONENTS_UNAVAILABLE",
          `plsda() with ${last.components} components needs at least that many rows and variables in every training fold; fold ${k + 1} of ${numFolds} gives min(${rows}, ${cols}) = ${limit}.`,
        );
      },
    }, em);
    const curve = core.classCurves(classMetric, dataset.classes, outOfFold);
    const scores = curve[scoring];
    // As the engine's path search with errorAction "error": an undefined score cannot be ranked.
    if (!scores.every(Number.isFinite)) throw workflowError("patworks:modelSelection:InvalidScore", "The pooled scoring rule must produce one finite real scalar.");
    const ranked = tiedScores(scores, scoring);
    let best = 0;
    ranked.forEach((v, a) => v > ranked[best] && (best = a));
    return {
      ...split,
      ...(split.method === "groups" ? { foldNames: names } : {}),
      warnings: [...leakWarnings(dataset, { split, foldIds, names }, template), ...em.warnings],
      numFolds,
      foldIds: Array.from(foldIds),
      scoring,
      components: last.components,
      predictions: new ClassPredictions({ ids: dataset.ids.slice(), labels: outOfFold[last.components - 1], classes: classes.slice(), className: dataset.className, components: last.components }),
      score: scores[last.components - 1],
      scores: Float64Array.from(scores),
      curve,
      bestComponents: best + 1,
      outOfFold,
      ...em.fields(),
    };
  }

  /**
   * evaluate() for class predictions (of a classifier pipeline): the labels of
   * `predictions` against dataset.classes, matched by row id. Returns n,
   * accuracy, balancedAccuracy, mcc, the confusion matrix (counts, true
   * classes in rows) with its classes, classRecall, classMcc, the
   * classification report and one row per prediction { id, reference,
   * predicted, correct }. options: weights (one per prediction, in
   * predictions.ids order: every metric but the report is weighted),
   * classOrder. A label null (or "", NaN) is "not assigned" (a strict SIMCA
   * prediction): the metrics then compare the labels as text with "" as one
   * more class, as PATworks scores SIMCA's string labels, and `notAssigned`
   * counts them; predictions with a SIMCA `membership` also get
   * `membershipReport` (every class model judged on its own).
   */
  async function evaluateClasses(dataset, predictions, options) {
    if (options === null || typeof options !== "object" || Array.isArray(options) || ArrayBuffer.isView(options)) throw new PatworksError("INVALID_OPTION", "evaluate options must be an object.");
    if (options.by !== undefined) throw new PatworksError("INVALID_OPTION", "Scoring by group is for numeric predictions; class predictions are scored as a whole.");
    scoringOptions(options, ["weights", "classOrder"]);
    if (!Array.isArray(predictions.ids) || !predictions.labels || typeof predictions.labels.length !== "number" || predictions.labels.length !== predictions.ids.length) {
      throw new PatworksError("INVALID_OPTION", "Class predictions need ids and one label per id ({ ids, labels }, as predict() returns them).");
    }
    if (!predictions.ids.length) throw new PatworksError("EMPTY", "There are no predictions to score.");
    requireEngine();
    // (a boundary's labels: numbers, and no list of classes beside them)
    if (!predictions.classes && Array.from(predictions.labels).every((label) => label === 1 || label === -1) && typeof dataset.classes?.[0] !== "number") {
      throw new PatworksError(dataset.classes ? "INVALID_LABELS" : "NO_CLASSES", "These predictions say 1 for a sample inside a boundary and -1 for one outside. To count how many are right, give the samples the classes 1 (belongs inside) and -1, as numbers: pw.datasets.withClasses(dataset, labels).");
    }
    const classes = requireClasses(dataset, "Scoring class predictions");
    const position = new Map(dataset.ids.map((id, i) => [id, i]));
    const truth = predictions.ids.map((id) => {
      if (!position.has(id)) throw new PatworksError("UNKNOWN_ID", `Prediction for "${id}" has no reference row.`);
      return classes[position.get(id)];
    });
    const labels = Array.from(predictions.labels);
    const weightKeys = Object.keys(options).filter((key) => ["weights", "sampleweights"].includes(key.toLowerCase()) && options[key] !== undefined);
    if (weightKeys.length > 1) throw new PatworksError("INVALID_OPTION", `Give the weights once, not as ${weightKeys.join(" and ")}.`);
    const weights = weightKeys.length ? options[weightKeys[0]] : undefined;
    // Not assigned (a strict SIMCA label): scored as PATworks scores SIMCA's
    // string labels, every label as text and "" one more (always wrong) class.
    const unassigned = labels.filter(isUnassigned).length;
    const [t, p, order] = unassigned ? unassignedAsText(truth, labels, options.classOrder) : [truth, labels, options.classOrder];
    const scored = Object.fromEntries(
      SCORINGS.map((metric) => [metric, classificationScore(t, p, { metric, weights, classOrder: order })]),
    );
    const details = scored.accuracy;
    const membership = Array.isArray(predictions.membership) && Array.isArray(predictions.classes) && predictions.membership.length === labels.length;
    return {
      n: truth.length,
      ...(unassigned || membership ? { notAssigned: unassigned } : {}),
      accuracy: details.value,
      balancedAccuracy: scored.balancedAccuracy.value,
      mcc: scored.mcc.value,
      classes: details.classOrder,
      confusion: details.confusionMatrix,
      classRecall: details.classRecall,
      classMcc: details.classMcc,
      ...(weights !== undefined ? { totalWeight: details.totalWeight, positiveWeightCount: details.positiveWeightCount } : {}),
      report: classificationReport(truth, labels),
      // SIMCA: every class model judged on its own (sensitivity = acceptance by the own class).
      ...(membership ? { membershipReport: classificationReport(truth, predictions.membership, { classes: predictions.classes }) } : {}),
      rows: predictions.ids.map((id, k) => ({ id, reference: truth[k], predicted: labels[k], correct: truth[k] === labels[k] })),
    };
  }

  /** What crossValidate of a native classifier and of knnRegression() says of a failing fold: the rows that failed, then the error. */
  const foldFailure = (dataset, folds) => (error, stage, k) => {
    if (!(error instanceof PatworksError)) throw error;
    throw new PatworksError(error.code, `${foldStage(dataset, folds, k, stage, true)}: ${error.message}`, error.details);
  };

  /** Accuracy, balanced accuracy and MCC of labels that may be "not assigned". */
  function nativeScores(truth, labels) {
    return Object.fromEntries(SCORINGS.map((m) => [m, nativeScore(truth, labels, m)]));
  }

  /**
   * crossValidate for a simca(), knn() or discriminantAnalysis() pipeline,
   * as PATworks' crossValidate: the whole pipeline refitted on the training
   * rows of every fold, the held-out rows predicted. options: the split
   * options of crossValidate and `scoring` ("accuracy", PATworks' default for
   * classifiers; "balancedAccuracy", "mcc"). Returns the resolved split,
   * `predictions` (out-of-fold labels; for SIMCA also strict, nearest,
   * membership, rejected and ambiguous, in the classes of all rows), `score`
   * (pooled over all held-out rows), `foldScores` and `meanScore`, and
   * `metrics` (pooled accuracy, balancedAccuracy, mcc), and `scoring` (the
   * metric of `score`). A strict SIMCA label null counts as wrong; for SIMCA
   * the result also counts `notAssigned`, `rejected` (no class model accepts)
   * and `ambiguous` (several do) out of fold, and warns when most rows are
   * not assigned.
   */
  async function crossValidateNative(template, dataset, options, plan) {
    const scoring = classScoring(options.scoring ?? "accuracy");
    const names = dataset.groupNames();
    const split = resolveSplit(dataset.rows, splitOnly(options), names.length);
    const truth = requireClasses(dataset, `crossValidate of ${template.steps[template.steps.length - 1].op}()`);
    checkInput(plan, dataset);
    const foldIds = splitFoldIds(dataset, split, names);
    const classes = classMetric(truth, truth, "accuracy").classOrder;
    const held = {};
    const foldScores = [];
    const onFold = (p, test) => {
      const parts = heldLabels(p, classes);
      for (const [key, list] of Object.entries(parts)) test.forEach((row, j) => ((held[key] ??= new Array(dataset.rows).fill(null))[row] = list[j]));
      foldScores.push(nativeScores(test.map((i) => truth[i]), parts.labels)[scoring]);
    };
    const em = emLog(core.greatest(foldIds) + 1);
    await refitFolds(template, dataset, foldDesign(foldIds), onFold, foldFailure(dataset, { split, foldIds, names }), null, em);
    const metrics = nativeScores(truth, held.labels);
    const { counts, warnings } = unassignedHeld(template, held);
    return {
      ...split,
      ...(split.method === "groups" ? { foldNames: names } : {}),
      warnings: [...leakWarnings(dataset, { split, foldIds, names }, template), ...em.warnings, ...warnings],
      numFolds: core.greatest(foldIds) + 1,
      foldIds: Array.from(foldIds),
      scoring,
      model: template.steps[template.steps.length - 1].op,
      ...counts,
      predictions: new ClassPredictions({ ids: dataset.ids.slice(), labels: held.labels, classes, className: dataset.className, model: template.steps[template.steps.length - 1].op, ...held }),
      score: metrics[scoring],
      foldScores: Float64Array.from(foldScores),
      meanScore: foldScores.reduce((s, v) => s + v, 0) / foldScores.length,
      metrics,
      ...em.fields(),
    };
  }

  /**
   * crossValidate for a knnRegression() pipeline: refitted on every training
   * fold (PATworks' crossValidate); returns the resolved split,
   * `predictions` (out of fold) and `rmse` (the pooled RMSECV).
   */
  async function crossValidateNeighbors(template, dataset, options, plan) {
    const names = dataset.groupNames();
    const split = resolveSplit(dataset.rows, options, names.length);
    checkInput(plan, dataset);
    const foldIds = splitFoldIds(dataset, split, names);
    const em = emLog(core.greatest(foldIds) + 1);
    const values = await outOfFold(template, dataset, foldIds, foldFailure(dataset, { split, foldIds, names }), em);
    const rmse = pooledRMSE(dataset.y, values);
    return {
      ...split,
      ...(split.method === "groups" ? { foldNames: names } : {}),
      warnings: [...leakWarnings(dataset, { split, foldIds, names }, template), ...groupSpellingWarnings(dataset, names), ...em.warnings],
      numFolds: core.greatest(foldIds) + 1,
      foldIds: Array.from(foldIds),
      predictions: new Predictions(dataset.ids.slice(), values, dataset.responseName, dataset.responseUnit),
      rmse,
      components: null,
      ...em.fields(),
    };
  }

  /**
   * crossValidate of a cls() or pacls() pipeline: the whole pipeline is
   * refitted on every training fold (preprocessing and model, a fixed
   * library included) and predicts the held-out rows. Same result as
   * crossValidate's, with components and bestComponents null and one-value
   * rmsecv and rmsec (the RMSE of the model fitted on every row, on its rows).
   */
  async function crossValidateMixture(template, dataset, options, plan) {
    const names = dataset.groupNames();
    const split = resolveSplit(dataset.rows, options, names.length);
    // The score needs the references, a fixed library or not.
    checkInput(plan, dataset, { response: true });
    checkFlat(template.steps.slice(0, -1), dataset);
    const foldIds = splitFoldIds(dataset, split, names);
    const em = emLog(core.greatest(foldIds) + 1);
    const values = await outOfFold(template, dataset, foldIds, (error, stage, k) => {
      const typed = error instanceof PatworksError ? error : mixtureError(error, "CV_FAILED");
      throw new PatworksError(cvCode(typed.code), `${foldStage(dataset, { split, foldIds, names }, k, stage)}: ${typed.message}`, typed.details);
    }, em);
    const full = await template.fit(dataset);
    let rmsec;
    try {
      rmsec = pooledRMSE(dataset.y, (await full.predict(dataset)).values);
    } finally {
      full.dispose();
    }
    const rmse = pooledRMSE(dataset.y, values);
    return {
      ...split,
      ...(split.method === "groups" ? { foldNames: names } : {}),
      warnings: [...leakWarnings(dataset, { split, foldIds, names }, template), ...em.warnings],
      numFolds: core.greatest(foldIds) + 1,
      foldIds: Array.from(foldIds),
      predictions: new Predictions(dataset.ids.slice(), values, dataset.responseName, dataset.responseUnit),
      rmse,
      components: null,
      rmsecv: Float64Array.of(rmse),
      rmsec: Float64Array.of(rmsec),
      bestComponents: null,
      ...em.fields(),
    };
  }

  /**
   * Cross-validation by refitting `template` on every training fold: the
   * out-of-fold predictions and their RMSE. Same split options, folds and
   * warnings (grouped data split row-wise, group names alike) as
   * crossValidate. These models, and pls() with missingX: "em", have no curve
   * over component counts:
   * rmsecv, rmsec and bestComponents are null.
   */
  async function refitCrossValidate(template, dataset, options, how) {
    checkDataset(dataset, "crossValidate()");
    const plan = workflowFolds(dataset, options, template);
    checkInput(how, dataset);
    const em = emLog(plan.numFolds);
    const values = await outOfFold(template, dataset, plan.foldIds, refitFailure(dataset, plan), em);
    const last = template.steps?.[template.steps.length - 1];
    const warnings = plan.warnings.slice();
    warnings.push(...groupSpellingWarnings(dataset, plan.names), ...em.warnings);
    return {
      ...plan.split,
      ...(plan.split.method === "groups" ? { foldNames: plan.names } : {}),
      warnings,
      numFolds: plan.numFolds,
      foldIds: Array.from(plan.foldIds),
      predictions: new Predictions(dataset.ids.slice(), values, dataset.responseName, dataset.responseUnit),
      rmse: pooledRMSE(dataset.y, values),
      components: last?.components ?? null,
      rmsecv: null,
      rmsec: null,
      bestComponents: null,
      ...(last?.op === "pls1" ? { curveNote: NO_CURVE } : {}),
      ...em.fields(),
    };
  }

  /** A dataset of row-major rows with a plain index axis (blocks, joined matrices); `responses`: { responseNames, responseUnits } of a `y` with a row of values for each. */
  function matrixDataset(X, rows, cols, ids, y, name = "matrix", responses = null) {
    return new Dataset({
      name, axis: Float64Array.from({ length: cols }, (_, j) => j), axisName: "column", axisUnit: "index",
      ...(responses ? { ...responses, Y: y } : { responseName: "y", responseUnit: "", y: y ? Float64Array.from(y) : new Float64Array(rows).fill(NaN) }), X: Float64Array.from(X),
      ids: ids.slice(), roles: ids.map(() => "calibration"), sourceRows: ids.map((_, i) => i), source: {},
    });
  }

  /** A block as { X (row-major Float64Array or array of rows), ids } or a Dataset. */
  function blockOf(name, block) {
    if (block instanceof Dataset) return { X: block.X, rows: block.rows, cols: block.cols, ids: block.ids.map(String), axis: block.axis, dataset: block };
    if (!block || typeof block !== "object" || !("X" in block) || !("ids" in block)) {
      throw regressorFailure("patworks:regression:InvalidBlocks", `Block "${name}" needs data and sample ids: a dataset, or { X, ids }.`);
    }
    const ids = Array.from(block.ids, (id) => {
      if ((typeof id !== "string" && typeof id !== "number") || id === "" || (typeof id === "number" && !Number.isFinite(id))) {
        throw regressorFailure("patworks:regression:InvalidSampleIDs", "Use non-empty text or finite numeric sample ids.");
      }
      return String(id);
    });
    let X;
    let cols;
    if (Array.isArray(block.X) && Array.isArray(block.X[0])) {
      cols = block.X[0].length;
      if (!block.X.every((r) => r.length === cols)) throw regressorFailure("patworks:regression:InvalidBlocks", `The rows of block "${name}" differ in length.`);
      X = Float64Array.from(block.X.flat());
    } else {
      X = Float64Array.from(block.X);
      cols = ids.length ? X.length / ids.length : 0;
    }
    const rows = Array.isArray(block.X) && Array.isArray(block.X[0]) ? block.X.length : ids.length;
    if (rows !== ids.length || !Number.isInteger(cols)) throw regressorFailure("patworks:regression:SampleIDsMismatch", `Block "${name}": its ids must label every data row.`);
    return { X, rows, cols, ids, axis: block.axis ? Float64Array.from(block.axis) : null, dataset: null };
  }

  function validateBlocks(blocks) {
    if (!blocks || typeof blocks !== "object" || Array.isArray(blocks) || blocks instanceof Dataset || !Object.keys(blocks).length) {
      throw regressorFailure("patworks:regression:InvalidBlocks", "Supply an object of named spectral blocks, e.g. { nir, raman }.");
    }
    const parsed = {};
    for (const [name, block] of Object.entries(blocks)) {
      const b = blockOf(name, block);
      if (new Set(b.ids).size !== b.ids.length) throw regressorFailure("patworks:regression:DuplicateSampleIDs", "Sample identifiers must be unique within each block.");
      if (!b.ids.length) throw regressorFailure("patworks:regression:InvalidSampleIDs", "Use a nonempty numeric or text identifier vector.");
      parsed[name] = b;
    }
    return parsed;
  }

  /** PATworks' alignedBlocks: the requested ids each block holds (strict: all of them), and the rows of each block for them, as a dataset with its columns and groups. */
  function alignBlocks(parsed, names, requested, join) {
    let retained = requested.slice();
    for (const name of names) {
      const ids = new Set(parsed[name].ids);
      if (join === "strict" && (parsed[name].ids.length !== requested.length || !requested.every((id) => ids.has(id)))) {
        throw regressorFailure("patworks:regression:SampleIDsMismatch", "Strict block alignment requires matching sample sets.");
      }
      retained = retained.filter((id) => ids.has(id));
    }
    if (!retained.length) throw regressorFailure("patworks:regression:SampleIDsMismatch", "The blocks have no common samples.");
    const parts = names.map((name) => {
      const b = parsed[name];
      const position = new Map(b.ids.map((id, i) => [id, i]));
      const rows = retained.map((id) => position.get(id));
      if (b.dataset) return b.dataset.take(rows);
      const X = new Float64Array(rows.length * b.cols);
      rows.forEach((i, k) => X.set(b.X.subarray(i * b.cols, (i + 1) * b.cols), k * b.cols));
      return new Dataset({ ...matrixDataset(X, rows.length, b.cols, retained, null, name), ...(b.axis ? { axis: b.axis } : {}) });
    });
    return { parts, retained };
  }

  /**
   * The references that `what` is given, and the ids of their rows: `y` with
   * `sampleIds` (default: the ids of the first block), or those of the first
   * block, a dataset. `response` is null where there are none, else row by row
   * with `cols` values each, of the responses `names`, where these are known.
   */
  function blockReferences(parsed, { y, sampleIds, responseNames, responseUnits }, what) {
    const first = Object.values(parsed)[0];
    if (y === undefined && sampleIds !== undefined) throw new PatworksError("INVALID_OPTION", `${what}: sampleIds are the ids of the rows of y; give y too.`);
    const ids = sampleIds !== undefined ? Array.from(sampleIds, String) : y instanceof Dataset ? y.ids : first.ids;
    const source = y ?? first.dataset;
    if ((source ?? null) === null || (y === undefined && source.Y.every(Number.isNaN))) return { ids, response: null };
    const { values: response, cols } = source instanceof Dataset ? { values: source.Y, cols: source.responseNames.length } : hasColumns(source) ? responseMatrix(source, "y") : { values: Float64Array.from(source), cols: 1 };
    if (response.length !== ids.length * cols) throw regressorFailure("patworks:regression:ResponseSize", "Responses must have one row per sample id.");
    if (new Set(ids).size !== ids.length) throw regressorFailure("patworks:regression:DuplicateSampleIDs", "Sample identifiers must be unique.");
    if (responseNames !== undefined && [responseNames].flat().length !== cols) throw new PatworksError("INVALID_OPTION", `${what}: responseNames needs a name for each of the ${cols} column${cols > 1 ? "s" : ""} of y; got ${shown(responseNames)}.`);
    const names = responseNames ?? (cols > 1 ? source.responseNames : undefined);
    return { ids, response, cols, names, units: responseUnits ?? (cols > 1 ? source.responseUnits : undefined) };
  }

  /** An error of the steps of the block `name`: one that names no sample says which block it is. */
  function blockError(error, name, fallback, ids) {
    const e = regressorError(error, fallback, { ids });
    return e.details?.ids ? e : new PatworksError(e.code, `Block "${name}": ${e.message}`, e.details);
  }

  /** What the steps of a block say, with its name. */
  const saidOfBlock = (name, texts) => texts.map((text) => `Block "${name}": ${text}`);

  async function fitMultiBlock(o, blocks, given = {}) {
    const parsed = validateBlocks(blocks);
    const names = Object.keys(parsed);
    onlyOptions("fit()", given, ["y", "sampleIds", "responseNames", "responseUnits"]);
    const { ids, response, cols: q, names: called, units } = blockReferences(parsed, given, "fit(blocks, { y, sampleIds })");
    if (!response) throw new PatworksError("INVALID_OPTION", "fit(blocks, { y }) needs the responses y (or a first block that is a dataset with references).");
    const { parts, retained } = alignBlocks(parsed, names, ids, o.join);
    const position = new Map(ids.map((id, i) => [id, i]));
    const yAligned = partOfY(response, q, retained.map((id) => position.get(id)), [...Array(q).keys()]);
    if (retained.length < 2) throw regressorFailure("patworks:regression:TooFewSamples", "At least two aligned calibration samples are required.");
    const unknown = Object.keys(o.preprocessing).filter((name) => !names.includes(name));
    if (unknown.length) throw regressorFailure("patworks:regression:BlockNamesMismatch", `Preprocessing names must refer to actual blocks (${unknown.join(", ")}).`);
    /** The references of several responses, as a dataset has them; null of one. */
    const responses = q > 1 ? { responseNames: called ?? Array.from({ length: q }, (_, j) => `y${j + 1}`), ...(units === undefined ? {} : { responseUnits: units }) } : null;
    const plan = responses && planOf(o.estimator, "multiBlockRegressor");
    if (plan?.model.response === "none") throw refused(predictsOne(plan.model, responses.responseNames));
    const fittedBlocks = [];
    const joined = [];
    try {
      names.forEach((name, b) => {
        const part = parts[b];
        const steps = o.preprocessing[name] ?? [step("StandardScaler", { WithStd: false })];
        const ds = new Dataset(responses ? { ...withoutReferences(part), ...responses, Y: yAligned } : withY(part, yAligned));
        let prepared;
        try {
          prepared = fitPreprocessing(steps, ds, resolvePlan(steps, "multiBlockRegressor", { responses: responses?.responseNames }).response);
        } catch (error) {
          throw blockError(error, name, "FIT_FAILED", retained);
        }
        let scale = 1;
        if (o.blockScaling === "unit-variance") {
          // sqrt(sum(var(processed, 0, 1))): the block's total standard deviation.
          const n = retained.length;
          let total = 0;
          for (let j = 0; j < prepared.cols; j++) {
            let mean = 0;
            for (let i = 0; i < n; i++) mean += prepared.X[i * prepared.cols + j];
            mean /= n;
            let ss = 0;
            for (let i = 0; i < n; i++) ss += (prepared.X[i * prepared.cols + j] - mean) ** 2;
            total += ss / (n - 1);
          }
          if (Math.sqrt(total) > 0) scale = Math.sqrt(total);
        }
        fittedBlocks.push({ name, steps, handle: prepared.handle, width: part.cols, outCols: prepared.cols, scale, axis: parsed[name].axis?.slice() ?? null });
        joined.push(Float64Array.from(prepared.X, (v) => v / scale));
      });
    } catch (error) {
      fittedBlocks.forEach((b) => b.handle?.free());
      throw regressorError(error, "FIT_FAILED");
    }
    const width = fittedBlocks.reduce((t, b) => t + b.outCols, 0);
    const matrix = joinColumns(joined, fittedBlocks.map((b) => b.outCols), retained.length);
    let model;
    try {
      model = await o.estimator.fit(matrixDataset(matrix, retained.length, width, retained, yAligned, "joined blocks", responses));
    } catch (error) {
      fittedBlocks.forEach((b) => b.handle?.free());
      throw error;
    }
    return new FittedMultiBlock(o, fittedBlocks, model, retained, width);
  }

  function joinColumns(parts, widths, rows) {
    const total = widths.reduce((t, w) => t + w, 0);
    const out = new Float64Array(rows * total);
    for (let i = 0; i < rows; i++) {
      let offset = 0;
      parts.forEach((part, b) => {
        out.set(part.subarray(i * widths[b], (i + 1) * widths[b]), i * total + offset);
        offset += widths[b];
      });
    }
    return out;
  }

  class FittedMultiBlock {
    #says;
    constructor(options, blocks, model, retained, width) {
      this.modelType = "MultiBlockRegressor";
      this.options = options;
      this.blocks = blocks;
      this.model = model;
      this.blockNames = blocks.map((b) => b.name);
      this.blockWidths = blocks.map((b) => b.width);
      this.blockScale = Float64Array.from(blocks, (b) => b.scale);
      this.trainingSampleIds = retained.slice();
      this.numFeaturesIn = width;
      if (model.responseNames) Object.assign(this, responsesOf(model));
      this.#says = { warnings: [...blocks.flatMap(({ name, handle }) => saidOfBlock(name, filterWarnings(handle))), ...(model.warnings ?? [])], doubts: doubtsOf(model) };
    }

    /** What the steps of the blocks and the model said of the fit. */
    get warnings() {
      return this.#says.warnings.slice();
    }

    /** Why its numbers may be far off, as the model has it: see doubtsOf. */
    get doubts() {
      return this.#says.doubts.slice();
    }

    /** The joined, preprocessed (and block-scaled) matrix of `blocks`: { X, rows, cols, ids }, and `warnings` where the steps have something to say of these rows. */
    transform(blocks) {
      if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted model was disposed.");
      const parsed = validateBlocks(blocks);
      const given = Object.keys(parsed);
      if (given.length !== this.blockNames.length || !given.every((n) => this.blockNames.includes(n))) {
        throw regressorFailure("patworks:regression:BlockNamesMismatch", "Prediction needs the same named blocks.");
      }
      const requested = parsed[given[0]].ids;
      const { parts, retained } = alignBlocks(parsed, this.blockNames, requested, this.options.join);
      const warnings = [];
      const joined = this.blocks.map((b, k) => {
        if (parts[k].cols !== b.width) throw regressorFailure("patworks:regression:BlockFeatureMismatch", "Each block must preserve its calibration feature count.");
        let X = parts[k].X;
        if (b.handle) {
          try {
            X = Float64Array.from(chainRows(b.handle, X, parts[k]));
            saidOfBlock(b.name, rowWarnings(b.handle)).forEach((text) => warnings.push(text));
          } catch (error) {
            // The engine numbers the aligned rows, which are the retained ids.
            throw blockError(error, b.name, "PREDICT_FAILED", retained);
          }
        }
        return Float64Array.from(X, (v) => v / b.scale);
      });
      return { X: joinColumns(joined, this.blocks.map((b) => b.outCols), retained.length), rows: retained.length, cols: this.numFeaturesIn, ids: retained, ...(warnings.length && { warnings }) };
    }

    /** Predictions of `blocks`, in the order of the first given block's ids: { ids, values }, and `warnings` as predict() of a pipeline; of several responses all that such a pipeline gives. */
    async predict(blocks) {
      const m = this.transform(blocks);
      const p = await this.model.predict(matrixDataset(m.X, m.rows, m.cols, m.ids, null, "joined blocks"));
      const warnings = [...(m.warnings ?? []), ...(p.warnings ?? [])];
      if (this.responseNames) return predictionsOf(m.ids, p.values, this, warnings);
      return { ids: m.ids, values: p.values, ...(warnings.length && { warnings }) };
    }

    /**
     * PATworks' diagnostics(BLOCKS, Y): the predictions of `blocks` against
     * their references: { ids, values, residuals (reference - prediction),
     * metrics (as evaluate(): rmse, mae, bias, r2, ...) }. `y` and `sampleIds`
     * as in fit(): by default the references of the first block. residuals and
     * metrics are null without any; a sample that lacks its own is refused. Of
     * several responses, matched by name where `y` has names, residuals are row by
     * row and metrics a list with { response, rmse, ... } for each.
     */
    async diagnostics(blocks, options = {}) {
      onlyOptions("diagnostics()", options, ["y", "sampleIds", "responseNames"]);
      return this.#judged(blocks, blockReferences(validateBlocks(blocks), options, "diagnostics(blocks, { y, sampleIds })"));
    }

    /** R² of the predictions of `blocks` (PATworks' score), of several responses their mean; `y` and `sampleIds` as in diagnostics(). */
    async score(blocks, options = {}) {
      onlyOptions("score()", options, ["y", "sampleIds", "responseNames"]);
      const source = blockReferences(validateBlocks(blocks), options, "score(blocks, { y, sampleIds })");
      if (!source.response) throw new PatworksError("MISSING_RESPONSES", "score(blocks, { y }) needs the responses y (or a first block that is a dataset with references). (patworks:estimator:MissingResponses)", { id: "patworks:estimator:MissingResponses" });
      const { metrics } = await this.#judged(blocks, source);
      return [metrics].flat().reduce((sum, { r2 }) => sum + r2, 0) / [metrics].flat().length;
    }

    async #judged(blocks, { ids: rows, response, cols, names }) {
      const mine = this.responseNames;
      const q = mine?.length ?? 1;
      if (response && !mine && names?.length > 1) throw oneBeside("y", names, "the model predicts");
      if (response && cols !== q && !(mine && names)) throw regressorFailure("patworks:regression:ResponseSize", `Expected ${q} response columns${mine ? ` (${mine.join(", ")})` : ""}, received ${cols}.`);
      const places = response && (mine && names ? responsePositions({ responseNames: names }, mine) : [...Array(q).keys()]);
      const { ids, values, warnings } = await this.predict(blocks);
      const said = { ...(mine && { rows: ids.length, cols: q, ...responsesOf(this) }), ...(warnings && { warnings }) };
      if (!response) return { ids, values, residuals: null, metrics: null, ...said };
      const position = new Map(rows.map((id, i) => [id, i]));
      const unknown = ids.filter((id) => !position.has(id));
      if (unknown.length) throw regressorFailure("patworks:regression:SampleIDsMismatch", `Every aligned sample id must be among the sampleIds of y; these are not: ${unknown.join(", ")}.`);
      const reference = partOfY(response, cols, ids.map((id) => position.get(id)), places);
      const missing = ids.filter((_, i) => !reference.slice(i * q, (i + 1) * q).every(Number.isFinite));
      if (missing.length) throw new PatworksError("NON_FINITE", `These rows have missing or infinite reference values: ${missing.join(", ")}. Leave them out of the blocks.`, { ids: missing, id: "MATLAB:validators:mustBeFinite" });
      const own = (list, j) => list.filter((_, k) => k % q === j);
      const metrics = mine ? mine.map((response, j) => ({ response, ...scoreResponse(own(reference, j), own(values, j)) })) : scoreResponse(reference, values);
      return { ids, values, residuals: reference.map((v, i) => v - values[i]), metrics, ...said };
    }

    /** Release the engine's copies of the steps and the model. */
    dispose() {
      for (const b of this.blocks) {
        b.handle?.free();
        b.handle = null;
      }
      this.model?.dispose();
      this.model = null;
    }
  }

  return { preprocessed, gridSearch, randomSearch, plsPathSearch, plsdaPathSearch, intervalPLSSearch, multiIntervalPLSSearch, bootstrapPLS, bootstrapPCA,
    crossValidateClasses, crossValidateMixture, crossValidateNative, crossValidateNeighbors, evaluateClasses, fitMultiBlock, refitCrossValidate, scoredClassCV,
    engineRows, heldFields, planFailure, planRecord, refittedHeld, scoreHeld, searchPlan, splitFailure };
}
