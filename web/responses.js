// Several responses together (a dataset with Y and responseNames): a pls()
// fitted on them (PATworks' PLS2), what predictions of them are, and how
// pw.evaluate() scores them. patworks.js loads this file when it first meets
// several. No DOM.
//
// One response keeps the code it had in patworks.js. It comes here with a
// reference that is missing (missingY: "omit"), and for a cross-validation over
// given splits, which waits for every fold anyway. The refusals of what takes
// one response are in contract.js.

/** The functions, made with what they take from patworks.js, which is the caller. */
export function functions({ ClassifierPipeline, Dataset, FittedPipeline, MODELS, PatworksError, Predictions, checkAxis, checkComponents, checkDataset, checkInput, checkModelData, core, cvCode, cvScorer, declared, emLog, emStages, engineCall, errorOption, estimatorRows, evaluate, exportsWaiting, extraPart, filterWarnings, fitPreprocessing, frozenCopy, gappedModels, imputationOf, keepsGaps, laterFiles, leakWarnings, METRIC_NAMES, missingFitOptions, modelError, modelsCall, modelWithGaps, onceHere, oneBeside, onlyOptions, planOf, predictedValues, recordCalibrationDigest, refitFolds, resolvePlan, responsePositions, rowBlock, rowsApart, setLayout, SPLIT_KEYS, splitDesign, splitError, unstable, withGaps, xengine }) {
  /** What predictions of several responses can do. (It inherits from Predictions, so that a copy of an argument keeps it.) */
  const severalPredictions = Object.create(Predictions.prototype, {
    response: {
      /** The predictions of one response (its name, or its place from 0), as a model of that one gives them: { ids, values, responseName, responseUnit }. */
      value(which) {
        const [j] = responsePositions(this, which);
        const { ids, values, cols, responseNames, responseUnits, warnings, failed } = this;
        const one = new Predictions(ids.slice(), values.filter((_, k) => k % cols === j), responseNames[j], responseUnits[j], warnings);
        return failed ? Object.freeze(Object.assign(Object.create(Predictions.prototype), one, { failed })) : one;
      },
    },
  });

  /** Predictions of the responses of `source` (a dataset, a model): `values` holds a row for each of `ids`, `cols` responses wide. */
  const predictionsOf = (ids, values, { responseNames, responseUnits }, warnings = []) =>
    Object.freeze(Object.assign(Object.create(severalPredictions), { ids, values, rows: ids.length, cols: responseNames.length, responseNames, responseUnits, ...(warnings.length ? { warnings } : {}) }));

  /** The metrics of patworks.metrics.evaluate, which are averaged over the responses. */
  const AVERAGED = ["rmse", "mse", "mae", "r2", "rpd", "rpdsep", "sep", "syx", "slope"];

  /** pw.evaluate() where the dataset or the predictions have several responses: each by itself, and the plain mean of each metric. */
  async function evaluateSeveral(dataset, predictions, options) {
    const { ids, values, responseNames: names = [] } = predictions;
    const { Y, responseNames, responseUnits, groups } = dataset;
    if (!(responseNames?.length > 1)) throw oneBeside("predictions", names, "data");
    if (values.length !== ids.length * (names.length || 1)) throw new PatworksError("SHAPE_MISMATCH", `The predictions have ${values.length} values for ${ids.length} ids${names.length > 1 ? ` of ${names.length} responses` : ""}. Those of several responses have their responseNames, and values row by row.`);
    if (names.length < 2) throw oneBeside("data", responseNames, "predictions");
    // (evaluate() reads all it is given before it returns: nothing here is read after a wait.)
    const perResponse = await Promise.all(
      responsePositions(dataset, names).map((at, j) => {
        const one = { ids: dataset.ids, groups, y: column(Y, responseNames.length, at), responseUnit: responseUnits[at] };
        return evaluate(one, { ids, values: column(values, names.length, j) }, options).then((scored) => ({ response: responseNames[at], ...scored }));
      }),
    );
    const mean = (key) => perResponse.reduce((sum, scored) => sum + scored[key], 0) / names.length;
    return { n: ids.length, responseNames: perResponse.map(({ response }) => response), ...Object.fromEntries(AVERAGED.map((key) => [key, mean(key)])), perResponse };
  }

  /** Column `j` of the row-major `matrix`, `cols` wide. */
  const column = (matrix, cols, j) => Float64Array.from({ length: matrix.length / cols }, (_, i) => matrix[i * cols + j]);

  /** The rows of `dataset` that lack a finite reference of one of the responses `names`. */
  const lacking = (dataset, names) => {
    const has = dataset.hasReference(names);
    return dataset.ids.filter((_, i) => !has[i]);
  };
  const NOT_FINITE = "MATLAB:validators:mustBeFinite";

  /** The references of `dataset` for `fitted`, row by row in the order of its responses, which are found by name. */
  const referencesOf = (fitted, dataset, what) => {
    checkModelData(fitted, dataset, what);
    const { responseNames: names } = fitted;
    const at = responsePositions(dataset, names);
    const ids = lacking(dataset, names);
    if (ids.length) throw new PatworksError("NON_FINITE", `These rows have missing or infinite reference values: ${ids.join(", ")}.`, { ids, id: NOT_FINITE });
    const { Y, rows, responseNames } = dataset;
    return Float64Array.from({ length: rows * names.length }, (_, k) => Y[Math.floor(k / names.length) * responseNames.length + at[k % names.length]]);
  };

  /** The engine's model of a pls() step on the prepared rows `X`: one set of latent variables for all the responses of `Y`. */
  const fitPls2 = (step, X, Y, rows, cols, q) => {
    const algorithm = step.algorithm === "ikpls2" ? 2 : 1;
    if (!keepsGaps(step)) return xengine().Pls2Model.fit(X, Y, rows, cols, q, step.components, step.scale, algorithm);
    return modelWithGaps(xengine().GappedPls2.fit(X, rows, cols, Y, q, step.components, step.scale, algorithm, JSON.stringify(missingFitOptions("pls()", step))), (handle) => handle.plain());
  };

  /**
   * A fitted pipeline of several responses that ends with pls() (PATworks'
   * PLS with a matrix Y): what the fitted pipeline of one tells and does
   * (patworks.js), with responseNames and responseUnits for the name and the
   * unit. `coef` has a row of coefficients for each response (responses x
   * variables, row by row) and `intercept` a value; explainedY is that of all
   * the responses together. It is no FittedPipeline: what reads one of those
   * expects one response.
   */
  class FittedSeveralPipeline {
    constructor(steps, model, dataset, prepared) {
      const last = steps[steps.length - 1];
      this.steps = steps;
      this.modelType = last.op;
      this.components = last.components;
      this.axis = dataset.axis.slice();
      this.axisUnit = dataset.axisUnit;
      this.responseNames = dataset.responseNames;
      this.responseUnits = dataset.responseUnits;
      this.trainIds = dataset.ids.slice();
      this.coef = Float64Array.from(model.coef(last.components));
      this.intercept = Float64Array.from(model.intercept(last.components));
      this.xMean = Float64Array.from(model.xMean);
      this.maxStableComponents = model.maxStableComponents;
      this.explainedX = Float64Array.from(model.explainedX);
      this.explainedY = Float64Array.from(model.explainedY);
      this.warnings = [...filterWarnings(prepared.handle), ...unstable(this.maxStableComponents, last.components)];
      this.imputation = imputationOf(model, dataset, prepared);
      this.warnings.push(...emStages(this, model).flatMap((stage) => stage.warning("")));
      this.model = model;
      this.preprocessor = prepared.handle;
      setLayout(this, prepared);
      this.calibration = { X: this.imputation?.numMissing ? gappedModels.get(model).completed : Float64Array.from(prepared.X), rows: dataset.rows, ids: dataset.ids.slice() };
      recordCalibrationDigest(this, steps, dataset); // normalizationReport's fitOn check
    }

    /**
     * Every response of every row of `dataset`, options as with one response:
     * { ids, values, rows, cols, responseNames, responseUnits }, values row by
     * row. `.response("Fat")` gives those of one.
     */
    async predict(dataset, options = {}) {
      return FittedPipeline.prototype.predict.call(this, dataset, options);
    }

    /**
     * The predictions with every number of components, 1 to the model's, from
     * this one fit (PATworks' predictAllComponents): values[k] holds those of
     * k + 1 components, rows x responses. Otherwise as with one response.
     */
    async predictPath(dataset, options = {}) {
      const [apart, others] = errorOption("predictPath()", options);
      if (apart) return rowsApart(this, dataset, "predictPath()", (data) => this.predictPath(data, others));
      checkAxis(this, dataset);
      const given = estimatorRows(this, dataset, "predictPath()", others);
      const { X, ids, gaps } = given;
      const { components, responseNames, responseUnits } = this;
      const [rows, cols] = [ids.length, responseNames.length];
      const { values, warnings } = gaps === null ? { values: engineCall("PREDICT_FAILED", () => this.model.predictAll(X, rows)), warnings: [] } : withGaps(this, given, (handle) => handle.predictAll(X, rows, gaps));
      const path = core.perCount(values, components, rows * cols).map((v) => v.slice());
      return Object.freeze({ ids, components, values: path, rows, cols, responseNames, responseUnits, ...(warnings.length ? { warnings } : {}) });
    }

    /** T², Q and DModX of rows, with their limits, as with one response: they are of the spectra. */
    async diagnostics(dataset, options = {}) {
      // The statistics of rows with gaps wait, and need the model after it: dispose() frees it when they have ended.
      const held = Object.create(this, { model: { value: this.model } });
      const waiting = exportsWaiting.get(this) ?? { exports: 0, free: () => {} };
      waiting.exports++;
      exportsWaiting.set(this, waiting);
      try {
        return await FittedPipeline.prototype.diagnostics.call(held, dataset, options);
      } finally {
        if (!--waiting.exports) {
          exportsWaiting.delete(this);
          waiting.free();
        }
      }
    }

    /**
     * The predictions of `dataset` against its references (PATworks'
     * PLS.diagnostics), which are found by name: { ids, predictions,
     * residuals (reference - prediction), both rows x responses, rows, cols,
     * responseNames, responseUnits, squaredResiduals (a row's, summed over the
     * responses), metrics: [{ response, rmse, mae, ... }] }.
     */
    async predictionDiagnostics(dataset, options = {}) {
      const references = referencesOf(this, dataset, "predictionDiagnostics()");
      const given = estimatorRows(this, dataset, "predictionDiagnostics()", options);
      const { values: predictions, warnings } = predictedValues(this, given);
      const { responseNames, responseUnits } = this;
      const cols = responseNames.length;
      const residuals = references.map((v, k) => v - predictions[k]);
      const squaredResiduals = Float64Array.from(given.ids, (_, i) => residuals.subarray(i * cols, (i + 1) * cols).reduce((sum, e) => sum + e * e, 0));
      const metrics = responseNames.map((response, j) => {
        const v = modelsCall("DIAGNOSTICS_FAILED", () => xengine().predictionMetrics(column(references, cols, j), column(predictions, cols, j)));
        return { response, ...Object.fromEntries(METRIC_NAMES.map((name, k) => [name, v[k]])) };
      });
      return { ids: given.ids, predictions, residuals, squaredResiduals, metrics, rows: given.ids.length, cols, responseNames, responseUnits, ...(warnings.length ? { warnings } : {}) };
    }

    /**
     * R² of the predictions of `dataset`, the mean over the responses
     * (PATworks' PLS.score), which are found by name; options and what is
     * undefined as with one response.
     */
    async score(dataset, options = {}) {
      onlyOptions("score()", options, ["sampleWeights"]);
      const references = referencesOf(this, dataset, "score()");
      const weights = options.sampleWeights === undefined ? new Float64Array(0) : Float64Array.from(options.sampleWeights);
      const { values } = predictedValues(this, estimatorRows(this, dataset, "score()", {}));
      const cols = this.responseNames.length;
      const each = this.responseNames.map((_, j) => modelsCall("DIAGNOSTICS_FAILED", () => xengine().r2Score(column(references, cols, j), column(values, cols, j), weights, true)));
      return each.reduce((sum, v) => sum + v, 0) / cols;
    }
  }

  // What else a fitted pipeline of one response has: what it tells of its steps, its scores and dispose() hold here too, the rest is still to come.
  for (const [name, property] of Object.entries(Object.getOwnPropertyDescriptors(FittedPipeline.prototype))) {
    if (Object.hasOwn(FittedSeveralPipeline.prototype, name)) continue;
    const later = async function () {
      throw new PatworksError("UNSUPPORTED_MODEL", `${name}() of a model of several responses is not here yet. PATworks has it; here fit one on data.response(${JSON.stringify(this.responseNames[0])}) for it.`);
    };
    Object.defineProperty(FittedSeveralPipeline.prototype, name, property.get || name === "transform" || name === "dispose" ? property : { ...property, value: later });
  }

  /**
   * The places of the rows of `dataset` that the model at the end of `steps`
   * learns from: those with a reference of every response where it is a pls()
   * with missingY: "omit" (PATworks' MissingY), else all of them. Refused are
   * an infinite reference, and a missing one without that option or where a
   * step before the model learns the references.
   */
  const modelRows = (steps, dataset) => {
    const { ids, Y, responseNames } = dataset;
    const has = dataset.hasReference();
    const without = lacking(dataset);
    const refuse = (message, rows = without) => {
      throw new PatworksError("NON_FINITE", message.replace("$", () => rows.join(", ")), { ids: rows, id: NOT_FINITE });
    };
    const infinite = [...new Set(Array.from(Y.keys()).filter((k) => Math.abs(Y[k]) === Infinity).map((k) => ids[Math.floor(k / responseNames.length)]))];
    if (infinite.length) refuse("These rows have infinite reference values: $. A missing one is NaN.", infinite);
    if (without.length && steps[steps.length - 1].missingY !== "omit") refuse('pls() needs a finite reference value of every response, and these rows lack one: $. Leave them out with data.whereReferences(), or with missingY: "omit" of pls().');
    const learner = without.length && steps.slice(0, -1).map(declared).find((step) => step.response === "numeric");
    if (learner) refuse(`${learner.as} learns from the reference values, and these rows lack one: $. missingY: "omit" leaves them out of the pls() after it alone: leave them out of both with data.whereReferences().`);
    return has.flatMap((all, i) => (all ? [i] : []));
  };

  /**
   * Pipeline.fit() of a dataset with several responses, for a template whose
   * steps and model take them together (responsesRefusal in contract.js), or
   * with a missing reference that pls() leaves out (missingY: "omit"), then of
   * one response too. The steps learn from every row, as in PATworks, and the
   * model from those of modelRows, which are its calibration rows: with one
   * response it is a fitted pipeline as any other.
   */
  const fit = (template, dataset) =>
    onceHere(
      [extraPart, ...laterFiles(template.steps)],
      async function (rows) {
        checkDataset(rows, "fit()");
        const { responseNames: names } = rows;
        const last = this.steps[this.steps.length - 1];
        const at = modelRows(this.steps, rows);
        checkInput(planOf(this, "fit", { responses: names }), rows, { response: false });
        const omits = at.length < rows.rows;
        if (omits && at.length < 2) throw new PatworksError("TOO_FEW_SAMPLES", `pls() needs at least two calibration rows with a reference value of every response; ${at.length} of these ${rows.rows} ${at.length ? "has" : "have"} one.`, { id: "patworks:regression:TooFewSamples" });
        const every = fitPreprocessing(this.steps.slice(0, -1), rows, "none"); // (no step here learns the references)
        const { cols } = every;
        const data = omits ? rows.take(at) : rows;
        const prepared = omits ? { ...every, X: rowBlock(every.X, cols, at) } : every;
        try {
          checkComponents(last, data.rows, cols);
          const fitted = names.length > 1
            ? new FittedSeveralPipeline(this.steps, fitPls2(last, prepared.X, data.Y, data.rows, cols, names.length), data, prepared)
            : new FittedPipeline(this.steps, MODELS[last.op].fit(last, prepared.X, data.y, data.rows, cols), data, prepared);
          if (!omits) return fitted;
          // What the steps learned from, and the places of the gaps, are those of the rows given.
          fitted.trainIds = rows.ids.slice();
          recordCalibrationDigest(fitted, this.steps, rows);
          if (fitted.imputation) fitted.imputation = Object.freeze({ ...fitted.imputation, missingEntries: fitted.imputation.missingEntries.map((entry) => ({ ...entry, row: at[entry.row] })) });
          return fitted;
        } catch (error) {
          every.handle?.free();
          throw modelError(error, "FIT_FAILED", data, every.axis);
        }
      },
      template,
      [dataset],
    );

  /**
   * crossValidate with `splits` (a makeSplits result or a list of { trainIndices,
   * testIndices }): a partition (every row tested once, trained on all others)
   * runs as { foldIds }, with the split and pooled predictions added when a
   * regression is given a scoring option; any other design (holdout, repeats,
   * time windows, partial, or every row tested once but not trained on all
   * others) refits the template on each split's training rows
   * and predicts its test rows, as PATworks' runCVFolds does. Returns the scores (pooled
   * over all held-out appearances in split order, and per split), the split
   * predictions, the pooled predictions with their rows, testCounts and
   * isPartition (every row tested once: `predictions` then has them in row
   * order, as PATworks' OutOfFoldPredictions; else it is null).
   */
  async function crossValidateSplits(template, dataset, o, runPartition) {
    for (const key of SPLIT_KEYS) {
      if (o[key] !== undefined) throw splitError("patworks:modelSelection:AmbiguousSplits", `Supply Splits or FoldIDs and the split options (${key}), not both.`);
    }
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "crossValidate needs a dataset.");
    const design = splitDesign(o.splits, dataset.rows);
    const plan = resolvePlan(template, "crossValidate(splits)");
    // cls() / pacls() pipelines predict one value per row: regression templates here.
    const classifier = template instanceof ClassifierPipeline;
    if (design.foldIds) {
      const { splits: _, ...rest } = o;
      const rows = design.splits.map((split) => split.testIndices);
      const out = await runPartition(dataset, { ...rest, foldIds: design.foldIds }, rows);
      const result = { ...out, testCounts: design.testCounts, isPartition: true, splits: frozenCopy(design.splits) };
      if (classifier || out.score === undefined) return result;
      const held = (list) => new Predictions(list.map((i) => dataset.ids[i]), Float64Array.from(list, (i) => out.predictions.values[i]), dataset.responseName, dataset.responseUnit);
      const order = rows.flat();
      return { ...result, numSplits: rows.length, splitPredictions: rows.map(held), pooledPredictions: held(order), pooledSampleIndices: order };
    }
    if (classifier) {
      throw new PatworksError("INVALID_SPLIT", "Splits that do not test every row exactly once with all other rows in training are cross-validated for regression models and ensembles only, not for classifiers; give a partition, or { foldIds }.");
    }
    checkInput(plan, dataset, { response: true });
    const { metric, aggregation, score, finish } = cvScorer(template, dataset, o, true);
    const splitPredictions = [];
    const foldScores = [];
    const pooledRows = [];
    const pooledValues = [];
    const onSplit = async (p, testIndices) => {
      const values = Float64Array.from(p.values);
      splitPredictions.push(new Predictions(testIndices.map((i) => dataset.ids[i]), values, dataset.responseName, dataset.responseUnit));
      foldScores.push(await score(testIndices, values, aggregation === "pooled"));
      for (const i of testIndices) pooledRows.push(i);
      for (const v of values) pooledValues.push(v);
    };
    const em = emLog(design.splits.length);
    const onError = (error, _, k) => {
      const e = error instanceof PatworksError ? error : new PatworksError("CV_FAILED", error?.message ?? String(error));
      throw new PatworksError(cvCode(e.code), `Split ${k + 1} of ${design.splits.length}: ${e.message}`, { ...(e.details ?? {}), split: k });
    };
    await refitFolds(template, dataset, design.splits, onSplit, onError, null, em);
    const scores = await finish(foldScores, pooledRows, Float64Array.from(pooledValues));
    // assembleCVResult: out-of-fold predictions whenever every row is tested once.
    let predictions = null;
    if (design.isPartition) {
      const inOrder = new Float64Array(dataset.rows);
      pooledRows.forEach((i, j) => (inOrder[i] = pooledValues[j]));
      predictions = new Predictions(dataset.ids.slice(), inOrder, dataset.responseName, dataset.responseUnit);
    }
    return {
      method: "splits",
      numSplits: design.splits.length,
      splits: frozenCopy(design.splits),
      testCounts: design.testCounts,
      isPartition: design.isPartition,
      foldIds: null,
      ...scores,
      rmse: metric === "rmse" && aggregation === "pooled" ? scores.pooledScore : undefined,
      predictions,
      splitPredictions,
      pooledPredictions: new Predictions(pooledRows.map((i) => dataset.ids[i]), Float64Array.from(pooledValues), dataset.responseName, dataset.responseUnit),
      pooledSampleIndices: pooledRows,
      ...em.fields(),
      warnings: [...leakWarnings(dataset, design, template), ...em.warnings],
    };
  }

  return { crossValidateSplits, evaluate: evaluateSeveral, fit, isFitted: (model) => model instanceof FittedSeveralPipeline, predictionsOf };
}
