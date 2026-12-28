// Several responses together (a dataset with Y and responseNames): the models
// fitted on them, what predictions of them are, how pw.evaluate() scores them,
// and their cross-validation. patworks.js loads this file when it first meets
// several. No DOM.
//
// pls() has one set of latent variables for all of them (PATworks' PLS2).
// pcr(), mlr() and lssvm() learn each response by itself, from one
// decomposition of the spectra (PCR.m, MLR.m, LSSVM.m), and so do svr() and
// gaussianProcess() (SVR.m, GaussianProcess.m): here they are a model of
// the engine for each, with the bits of a fit on that response alone.
// knnRegression() averages the references of the same neighbours, and
// kernelPls(), locallyWeightedPls(), robustPls() and npls() have latent
// variables for all, as pls().
//
// One response keeps the code it had in patworks.js. It comes here with a
// reference that is missing (missingY: "omit"), and for a cross-validation over
// given splits, which waits for every fold anyway. The refusals of what takes
// one response are in contract.js.

/** The functions, made with what they take from patworks.js, which is the caller. */
export function functions({ checkFoldGroups, checkSplitGroups, classMetric, ClassPredictions, heldLabels, nativeScore, requireClasses, SCORINGS, unassignedHeld, ClassifierPipeline, Dataset, FittedNeighborRegression, FittedPipeline, FittedRegressor, MODELS, PLS_ALGORITHMS, PatworksError, Predictions, checkAxis, checkComponents, checkDataset, checkInput, checkModelData, core, countedResponses, crossValidateOptions, cvCode, cvScorer, declared, emLog, emStages, engineCall, errorOption, estimatorRows, evaluate, extraPart, filterWarnings, fitPreprocessing, fitRegressorModel, foldDesign, frozenCopy, gappedModels, groupSpellingWarnings, heldOut, heldOutRows, imputationOf, influenceOf, interpolation, keepRows, kernelTable, keepsGaps, laterFiles, leakWarnings, METRIC_NAMES, missingFitOptions, modelError, modelsCall, modelWithGaps, nativeError, needsRows, NO_CURVE, onceHere, oneBeside, onlyOptions, pipeline, planOf, pooledRMSE, predictedValues, readInfluence, recordCalibrationDigest, refitFailure, refitFolds, regressorError, resolvePlan, responsePositions, rowBlock, rowsApart, rowsOf2, outlierTable, scoredCV, scoreResponse, scriptName, setLayout, SPLIT_KEYS, splitDesign, splitError, splitOnly, studentizedOf, unstable, viaCopies, withGaps, workflowFolds, xengine, LATER, laterInput }) {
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

  /** What an interval says of one response alone: its value in the place of a list with one for each. */
  const OF_EACH = ["quantile", "width"];
  /** Predictions of several responses with their limits (splitConformal(), predictInterval() of a gaussianProcess()): .response() gives one as a model of it does. */
  const severalIntervals = Object.create(severalPredictions, {
    response: {
      value(which) {
        const [j] = responsePositions(this, which);
        const { rows, cols, responseNames, responseUnits, ...all } = this;
        const own = Object.fromEntries(Object.entries(all).map(([key, v]) => [key, ["values", "sd", "lower", "upper"].includes(key) ? column(v, cols, j) : OF_EACH.includes(key) && typeof v !== "number" ? v[j] : v]));
        return Object.freeze({ ...own, responseName: responseNames[j], responseUnit: responseUnits[j] });
      },
    },
  });

  /** `fields` of such a result, with its .response(). */
  const withLimits = (fields) => Object.freeze(Object.assign(Object.create(severalIntervals), fields));

  /** `point`, the predictions of several responses, with `lower` and `upper`, which are `info.width` of each response away, and the rest of `info`. */
  const intervalsOf = (point, info) => {
    const { ids, values, rows, cols, responseNames, responseUnits, warnings } = point;
    const limit = (sign) => values.map((v, k) => v + sign * info.width[k % cols]);
    return withLimits({ ids, values, lower: limit(-1), upper: limit(1), rows, cols, responseNames, responseUnits, ...info, ...(warnings?.length ? { warnings: warnings.slice() } : {}) });
  };

  /** The metrics of patworks.metrics.evaluate, which are averaged over the responses. */
  const AVERAGED = ["rmse", "mse", "mae", "r2", "rpd", "rpdsep", "sep", "syx", "slope"];

  /** pw.evaluate() where the dataset or the predictions have several responses: each by itself, and the plain mean of each metric. */
  async function evaluateSeveral(dataset, predictions, options) {
    const { ids, values, responseNames: names = [] } = predictions;
    const { Y, responseNames, responseUnits, groups } = dataset;
    if (!(responseNames?.length > 1)) throw oneBeside("predictions", names, "data", dataset.responseName);
    if (values.length !== ids.length * (names.length || 1)) throw new PatworksError("SHAPE_MISMATCH", `The predictions have ${values.length} values for ${ids.length} ids${names.length > 1 ? ` of ${names.length} responses` : ""}. Those of several responses have their responseNames, and values row by row.`);
    if (names.length < 2) throw oneBeside("data", responseNames, "predictions", predictions.responseName ?? names[0]);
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

  /**
   * The references of `dataset` for `fitted`, row by row in the order of its
   * responses, which are found by name. `what` asks for them and calls the
   * dataset `called`; `some` says what to do with a few of them, written with
   * the name of one. Unless they need not be `complete`, a row that lacks one
   * is refused.
   */
  const referencesOf = (fitted, dataset, what, { called = "data", complete = true, some = () => `Give ${called} with all of them.` } = {}) => {
    checkModelData(fitted, dataset, what);
    const { responseNames: names } = fitted;
    const known = names.filter((name) => dataset.responseNames.some((other) => other.normalize("NFC") === name.normalize("NFC")));
    if (known.length < names.length) {
      throw new PatworksError("UNKNOWN_RESPONSE", `${what} needs the references of all that the model predicts, ${countedResponses(names)}, and ${called} has ${dataset.responseNames.filter(Boolean).map((name) => JSON.stringify(name)).join(", ") || "none"}. ${some(JSON.stringify(known[0] ?? "..."))}`, { id: "patworks:data:UnknownResponse", responses: dataset.responseNames });
    }
    const at = responsePositions(dataset, names);
    const ids = lacking(dataset, names);
    if (complete && ids.length) throw new PatworksError("NON_FINITE", `These rows have missing or infinite reference values: ${ids.join(", ")}. Leave them out with ${called}.whereReferences(${names.length < dataset.responseNames.length ? "model.responseNames" : ""}).`, { ids, id: NOT_FINITE });
    const { Y, rows, responseNames } = dataset;
    return Float64Array.from({ length: rows * names.length }, (_, k) => Y[Math.floor(k / names.length) * responseNames.length + at[k % names.length]]);
  };

  /** What to write where the errors of prediction of some responses are wanted. */
  const scoredApart = (name) => `For some of them: pw.evaluate(data.response(${name}), predictions.response(${name})).`;

  /** The engine's model of a pls() step on the prepared rows `X`: one set of latent variables for all the responses of `Y`. */
  const fitPls2 = (step, X, Y, rows, cols, q) => {
    const algorithm = step.algorithm ?? "ikpls1";
    if (!keepsGaps(step)) return xengine().Pls2Model.fit(X, Y, rows, cols, q, step.components, step.scale, PLS_ALGORITHMS.indexOf(algorithm) + 1);
    return modelWithGaps(xengine().GappedPls2.fit(X, rows, cols, Y, q, step.components, step.scale, algorithm, JSON.stringify(missingFitOptions("pls()", step))), (handle) => handle.plain());
  };

  /** Lists with a value for each row, one list per response, as one list row by row. */
  const interleaved = (lists) => Float64Array.from({ length: lists.length * lists[0].length }, (_, k) => lists[k % lists.length][Math.floor(k / lists.length)]);

  /**
   * The engine's models of a pcr(), an mlr(), an lssvm(), an svr() or a
   * gaussianProcess(), one for each response, with the methods of one: values are row by row, and `coef` has a
   * row for each response. What comes of the spectra alone is the same in all,
   * and the first one's.
   */
  class ModelPerResponse {
    /** `fitOne(y, j)` fits the model of the references `y`, response `j`; those of `dataset` have no gap. `shared`: what of `details` is the same in all. */
    constructor({ Y, responseNames }, fitOne, shared = []) {
      const q = responseNames.length;
      this.names = responseNames;
      this.shared = shared;
      this.each = [];
      try {
        for (let j = 0; j < q; j++) this.each.push(fitOne(column(Y, q, j), j));
      } catch (error) {
        this.free();
        throw error;
      }
    }

    free() {
      for (const model of this.each) model.free();
    }

    coef(components) {
      return this.each.flatMap((model) => Array.from(typeof model.coef === "function" ? model.coef(components) : model.coef));
    }

    intercept(components) {
      return this.each.map((model) => (typeof model.intercept === "function" ? model.intercept(components) : model.intercept));
    }

    predict(...given) {
      return interleaved(this.each.map((model) => model.predict(...given)));
    }

    /** The values of every row with 1 component, then those with 2, and so on. */
    predictAll(...given) {
      return interleaved(this.each.map((model) => model.predictAll(...given)));
    }

    /** Components x responses, as PATworks' ScoreCoefficients. */
    scoreCoefficients() {
      return interleaved(this.each.map((model) => model.scoreCoefficients()));
    }

    /** Of each response what a model of it gives: influenceOfAll reads the lists. (A refit fits the steps on all the responses of `Y`, as fit() did.) */
    regressionInfluence(X, rows, Y, ...given) {
      const found = [];
      const free = () => found.forEach((out) => out.free());
      try {
        this.each.forEach((model, j) => found.push(model.regressionInfluence(X, rows, column(Y, this.each.length, j), ...given, Y)));
        return { numbers: found.map((out) => out.numbers), codes: found.map((out) => out.codes), text: found.map((out) => out.text), free };
      } catch (error) {
        free();
        throw error;
      }
    }

    /** The table of the response in place `target`, counted from 1. */
    sampleDiagnostics(X, rows, Y, others, otherRows, otherY, confidence, target, ...given) {
      const own = (values) => column(values, this.each.length, target - 1);
      return this.each[target - 1].sampleDiagnostics(X, rows, own(Y), others, otherRows, own(otherY), confidence, 1, ...given, Y);
    }

    /** The models one after another, for an exported program of them all (`ExportProgram.ofMachine`). */
    portable() {
      const parts = this.each.map((model) => model.portable());
      const all = new Float64Array(parts.reduce((count, part) => count + part.length, 0));
      parts.reduce((at, part) => (all.set(part, at), at + part.length), 0);
      return all;
    }

    exportProgram(stages, width) {
      return xengine().ExportProgram.ofMachine(stages, width, this.portable(), "null");
    }

    /** Of pcr(): the limits are of the spectra alone, and those of any response's model. */
    exportDomain(...given) {
      this.each[0].exportDomain(...given);
    }

    exportCheck(program, X, raw, rows, abs, rel) {
      program.check(X, raw, rows, this.predict(X, rows, this.each[0].numComponents), abs, rel);
    }

    /** `details`: what all share, whether all converged, and perResponse. */
    details() {
      const all = this.each.map((model) => JSON.parse(model.details()));
      const those = (details, shared) => Object.fromEntries(Object.entries(details).filter(([key]) => this.shared.includes(key) === shared));
      const perResponse = all.map((details, j) => ({ response: this.names[j], ...those(details, false) }));
      return JSON.stringify({ ...those(all[0], true), ...("converged" in all[0] ? { converged: all.every(({ converged }) => converged) } : {}), perResponse });
    }
  }
  for (const name of ["xMean", "xScale", "scores", "loadings", "explainedVariance", "explainedVarianceRatio", "singularValues"]) {
    Object.defineProperty(ModelPerResponse.prototype, name, { get() { return this.each[0][name]; } });
  }
  for (const name of ["transform", "outliers", "latentDiagnostics", "modelContributions"]) {
    Object.defineProperty(ModelPerResponse.prototype, name, { value(...given) { return this.each[0][name](...given); } });
  }

  /**
   * A fitted pipeline of several responses that ends with pls() (PATworks'
   * PLS with a matrix Y), pcr() or mlr(): what the fitted pipeline of one tells
   * and does (patworks.js), with responseNames and responseUnits for the name
   * and the unit. `coef` has a row of coefficients for each response (responses x
   * variables, row by row) and `intercept` a value; explainedY is that of all
   * the responses together. The statistics of rows against their references
   * have what one response gives in perResponse, an entry for each, or of
   * sampleDiagnostics() for the one asked for. It is no FittedPipeline: what
   * reads one of those expects one response.
   */
  class FittedSeveralPipeline {
    constructor(steps, model, dataset, prepared) {
      const last = steps[steps.length - 1];
      const separate = last.op !== "pls1";
      this.steps = steps;
      this.modelType = last.op;
      this.components = last.components ?? null;
      this.axis = dataset.axis.slice();
      this.axisUnit = dataset.axisUnit;
      this.responseNames = dataset.responseNames;
      this.responseUnits = dataset.responseUnits;
      this.trainIds = dataset.ids.slice();
      this.coef = Float64Array.from(model.coef(last.components));
      this.intercept = Float64Array.from(model.intercept(last.components));
      this.xMean = Float64Array.from(model.xMean);
      if (separate) {
        // What a model of one says of the spectra (rank, maxStableComponents, explainedVarianceRatio) and warns of.
        const { responseName, responseUnit, ...one } = new FittedPipeline(steps, model.each[0], dataset.response(0), prepared);
        for (const [key, value] of Object.entries(one)) if (!Object.hasOwn(this, key)) this[key] = value;
      } else {
        this.maxStableComponents = model.maxStableComponents;
        this.explainedX = Float64Array.from(model.explainedX);
        this.explainedY = Float64Array.from(model.explainedY);
        this.warnings = [...filterWarnings(prepared.handle), ...unstable(this.maxStableComponents, last.components)];
      }
      this.imputation = imputationOf(model, dataset, prepared);
      this.warnings.push(...emStages(this, model).flatMap((stage) => stage.warning("")));
      this.model = model;
      this.preprocessor = prepared.handle;
      setLayout(this, prepared);
      this.calibration = { X: this.imputation?.numMissing ? gappedModels.get(model).completed : Float64Array.from(prepared.X), rows: dataset.rows, ids: dataset.ids.slice() };
      recordCalibrationDigest(this, steps, dataset); // normalizationReport's fitOn check
      keepRows(this, dataset); // exportModel's check of the whole pipeline
    }

    /**
     * Every response of every row of `dataset`, options as with one response:
     * { ids, values, rows, cols, responseNames, responseUnits }, values row by
     * row. `.response("Fat")` gives those of one.
     */
    predict(dataset, options = {}) {
      return FittedPipeline.prototype.predict.call(this, dataset, options);
    }

    /**
     * The predictions with every number of components, 1 to the model's, from
     * this one fit (PATworks' predictAllComponents): values[k] holds those of
     * k + 1 components, rows x responses. Otherwise as with one response.
     */
    async predictPath(dataset, options = {}) {
      if (this.modelType === "mlr") return FittedPipeline.prototype.predictPath.call(this, dataset, options); // (which refuses it)
      const [apart, others] = errorOption("predictPath()", options);
      if (apart) return rowsApart(this, dataset, "predictPath()", (data) => this.predictPath(data, others));
      checkAxis(this, dataset);
      const given = estimatorRows(this, dataset, "predictPath()", others);
      const { X, ids, gaps } = given;
      const { components, responseNames, responseUnits } = this;
      const [rows, cols] = [ids.length, responseNames.length];
      const { values, warnings } = gaps === null ? { values: engineCall("PREDICT_FAILED", () => this.model.predictAll(X, rows)), warnings: given.warnings } : withGaps(this, given, (handle) => handle.predictAll(X, rows, gaps));
      const path = core.perCount(values, components, rows * cols).map((v) => v.slice());
      return Object.freeze({ ids, components, values: path, rows, cols, responseNames, responseUnits, ...(warnings.length ? { warnings } : {}) });
    }

    /** T², Q and DModX of rows, with their limits, as with one response: they are of the spectra. */
    diagnostics(dataset, options = {}) {
      return FittedPipeline.prototype.diagnostics.call(this, dataset, options);
    }

    /**
     * The predictions of `dataset` against its references (PATworks'
     * PLS.diagnostics), which are found by name: { ids, predictions,
     * residuals (reference - prediction), both rows x responses, rows, cols,
     * responseNames, responseUnits, squaredResiduals (a row's, summed over the
     * responses), metrics: [{ response, rmse, mae, ... }] }.
     */
    async predictionDiagnostics(dataset, options = {}) {
      const references = referencesOf(this, dataset, "predictionDiagnostics()", { some: scoredApart });
      needsRows(dataset, "predictionDiagnostics()");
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
      const references = referencesOf(this, dataset, "score()", { some: scoredApart });
      if (this.modelType !== "pls1") needsRows(dataset, "score()");
      const weights = options.sampleWeights === undefined ? new Float64Array(0) : Float64Array.from(options.sampleWeights);
      const { values } = predictedValues(this, estimatorRows(this, dataset, "score()", {}));
      const cols = this.responseNames.length;
      const each = this.responseNames.map((_, j) => modelsCall("DIAGNOSTICS_FAILED", () => xengine().r2Score(column(references, cols, j), column(values, cols, j), weights, this.modelType === "pls1")));
      return each.reduce((sum, v) => sum + v, 0) / cols;
    }

    /**
     * The latent variables of the model, as with one response, and
     * responseNames: yLoadings has a row for each response (responses x
     * components), explainedYVarianceRatio is that of all together. Of pcr()
     * scoreCoefficients has a value per component and response, components x
     * responses.
     */
    async latentVariables() {
      return { ...(await FittedPipeline.prototype.latentVariables.call(this)), responseNames: this.responseNames };
    }

    /**
     * Cook's distance, leverage and residual of every calibration row for each
     * response (PATworks' regressionInfluence), options as with one:
     * { method, definition, threshold, responseNames, perResponse: [{ response,
     * paths, ... }], refitFailures }. An entry of perResponse is what a model
     * of one response gives; the leverage is the same in all.
     */
    async regressionInfluence(calibration, options = {}) {
      const { criticalValue, perResponse, ...common } = await influenceOfAll(this, calibration, options, false);
      return { ...common, perResponse: perResponse.map(({ criticalValue: _, ...one }) => one) };
    }

    /**
     * Cook's distance as a detector, for each response: { method, definition,
     * criticalValue, threshold, responseNames, perResponse: [{ response, paths,
     * rows, ... }], refitFailures }, an entry as cooksDistance() of one response.
     */
    async cooksDistance(calibration, options = {}) {
      const { perResponse, ...common } = await influenceOfAll(this, calibration, options, true);
      return { ...common, perResponse: perResponse.map((one) => ({ ...one, rows: one.paths[one.paths.length - 1].rows })) };
    }

    /**
     * Studentized residuals for each response: { confidence, criticalValue,
     * responseNames, perResponse: [{ response, confidence, criticalValue,
     * spread, calibration, rows }] }. The limit is one for all, the
     * `confidence` percentile of the calibration values of every response
     * together, as in PATworks.
     */
    async studentizedResiduals(calibration, options = {}) {
      const of = await studentizedOf(this, calibration, options);
      const { responseNames } = this;
      const perResponse = responseNames.map((response, j) => ({ response, ...of(j) }));
      const { confidence, criticalValue } = perResponse[0];
      return { confidence, criticalValue, responseNames, perResponse };
    }

    /**
     * The outlier table of one response, `response` (its name, or its place
     * from 0; the first when it is left out, as in PATworks), which the result
     * names; all else as with one response. A training row needs the reference
     * of every response, any other row may lack some.
     */
    async sampleDiagnostics(dataset, options = {}) {
      return tableOf(this, options, (others, at) => outlierTable(this, dataset, others, at));
    }

    /**
     * The inner relations, as with one response, from the references of all:
     * u is what the earlier components left of the responses along the
     * loadings of a component. responseLoadings has a list for each of
     * responseNames, a value per component; the sums of squares of a row are
     * over the responses.
     */
    async plsInnerRelations(dataset, options = {}) {
      const { responseLoadings, ...found } = await FittedPipeline.prototype.plsInnerRelations.call(this, dataset, options);
      const { responseNames } = this;
      const byResponse = () => rowsOf2(responseLoadings, responseNames.length, found.components.length);
      return { ...found, responseLoadings: byResponse(), rawResponseLoadings: byResponse(), responseNames };
    }
  }

  /** sampleDiagnostics() of `fitted` for the response that `options` names: `table(others, at)` makes it, of the other options and the place of that response. */
  async function tableOf(fitted, options, table) {
    const { response = 0, ...others } = options;
    if (typeof response !== "string" && !Number.isInteger(response)) throw new PatworksError("INVALID_OPTION", `response of sampleDiagnostics() must be the name of a response or its place, counted from 0; got ${JSON.stringify(response)}.`);
    const [at] = responsePositions(fitted, response);
    return { response: fitted.responseNames[at], ...(await table(others, at)) };
  }

  /** influenceOf() for every response of `fitted`: what they share, and perResponse. */
  async function influenceOfAll(fitted, calibration, options, detector) {
    const { responseNames } = fitted;
    const apart = fitted.model instanceof ModelPerResponse; // (then each has numbers of its own)
    const reader = (ids, labels) => (...found) => ({ perResponse: responseNames.map((response, j) => ({ response, ...(apart ? readInfluence(ids, labels)(...found.map((list) => list[j])) : readInfluence(ids, labels, j)(...found)) })) });
    const { method, perResponse } = await influenceOf(fitted, calibration, options, detector, reader);
    const { definition, criticalValue, threshold, refitFailures } = perResponse[0];
    return { method, definition, criticalValue, threshold, responseNames, perResponse: perResponse.map(({ response, ...one }) => ({ response, method, ...one })), refitFailures };
  }

  // What else a fitted pipeline of one response has. These hold here as they are: what it tells of its steps, dispose(), what reads the spectra alone (transform(), preprocessed(), inverseTransform(), latentDiagnostics() and modelContributions(): the scores, T² and Q are those of all responses together), and vip() and selectivityRatio(), which are of all of them as those of a plsda() are of all classes. A method that is not named says so for pls(); of pcr() and mlr() it reads the spectra alone.
  const ALIKE = ["transform", "inverseTransform", "preprocessed", "latentDiagnostics", "modelContributions", "vip", "selectivityRatio", "dispose"];
  for (const [name, property] of Object.entries(Object.getOwnPropertyDescriptors(FittedPipeline.prototype))) {
    if (Object.hasOwn(FittedSeveralPipeline.prototype, name)) continue;
    const later = async function (...given) {
      if (this.modelType !== "pls1") return property.value.apply(this, given); // (it reads the spectra alone)
      throw new PatworksError("UNSUPPORTED_MODEL", `${name}() of a model of several responses is not here yet. PATworks has it; here fit one on data.response(${JSON.stringify(this.responseNames[0])}) for it.`);
    };
    Object.defineProperty(FittedSeveralPipeline.prototype, name, property.get || ALIKE.includes(name) ? property : { ...property, value: later });
  }

  /** A fitted knnRegression() of several responses: that of one, which predicts a row of values. */
  class FittedSeveralNeighborRegression extends FittedNeighborRegression {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset.response(0), prepared);
      delete this.responseName;
      delete this.responseUnit;
      const { responseNames, responseUnits } = dataset;
      Object.assign(this, { responseNames, responseUnits });
    }
  }

  /**
   * A fitted lssvm(), kernelPls() or locallyWeightedPls() of several responses:
   * that of one, which predicts a row of values. `details` of a kernelPls() has
   * yMean and dualCoefficients for each of them, in their order, the rest as of
   * one. That of an lssvm() has what all share, { kind, solver, fittedKernelScale,
   * xMean, xScale }, and perResponse, an entry for each with what is its own:
   * { response, alpha, bias, looResiduals, looPredictions, press, rmseLoo, coef,
   * intercept }.
   */
  class FittedSeveralRegressor extends FittedRegressor {
    /** Of locallyWeightedPls(): `predictions` row by row, rows x responses, and responseNames; the neighbours and weights are the same for all. */
    async localDetails(dataset) {
      return { ...(await super.localDetails(dataset)), responseNames: this.responseNames };
    }

    /** Of kernelPls(): the table of one response, `response` as with pls() of several. */
    async sampleDiagnostics(dataset, options = {}) {
      return tableOf(this, options, (others, at) => kernelTable(this, dataset, others, at));
    }
  }

  /** How each model learns several responses: its fit on the prepared rows, the class of what is fitted, and how an error of the engine is typed. */
  const separately = (run, Fitted, failed, shared) => ({ fit: (step, X, data, cols) => new ModelPerResponse(data, (y) => run(step, X, y, data.rows, cols), shared), Fitted, failed });
  const linear = separately((step, ...given) => core.REGRESSIONS[step.op].fit(xengine(), step, ...given), FittedSeveralPipeline, modelError);
  const joint = { fit: (step, X, { Y, rows, responseNames }, cols) => fitRegressorModel(step, X, Y, rows, cols, responseNames.length), Fitted: FittedSeveralRegressor, failed: (error, fallback, data) => regressorError(error, fallback, data) };
  const LEARNERS = {
    pls1: { fit: (step, X, data, cols) => fitPls2(step, X, data.Y, data.rows, cols, data.responseNames.length), Fitted: FittedSeveralPipeline, failed: modelError },
    pcr: linear,
    mlr: linear,
    KernelPLS: joint,
    LocallyWeightedPLS: joint,
    LSSVM: separately(fitRegressorModel, FittedSeveralRegressor, joint.failed, ["kind", "solver", "fittedKernelScale", "xMean", "xScale"]),
    knnRegression: {
      fit: (step, X, { Y, rows, responseNames }, cols) => xengine().KnnRegressorModel.fit(X, Y, rows, cols, responseNames.length, step.neighbors, step.distance, step.distanceWeight, step.scale, step.regularization),
      Fitted: FittedSeveralNeighborRegression,
      failed: (error, fallback) => nativeError(error, fallback),
    },
  };
  /**
   * The same of a model of a later family, whose class of what is fitted is
   * made for one response and for several. Where its entry in the part file has
   * `each`, what of the details is the same for all, its fit() gets one response
   * at a time and its place, `response`; else all of them, `y` row by row and
   * `responses`, how many a row has.
   */
  const learnerOf = ({ op }) => {
    if (LEARNERS[op]) return LEARNERS[op];
    const { codes, models } = LATER[op].part.now;
    const { fit, Fitted, each } = models[op];
    return {
      fit(step, X, data, cols, axis) {
        const input = laterInput(data, { X, cols, axis });
        return each ? new ModelPerResponse(data, (y, response) => fit(step, { ...input, y, response }), each) : fit(step, { ...input, y: data.Y, responses: data.responseNames.length });
      },
      Fitted,
      failed: (error, fallback, data) => regressorError(error, fallback, data, codes),
    };
  };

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
    const { op, missingY } = steps?.[steps.length - 1] ?? { op: "PredictionEnsemble" }; // (whose members' missingY leaves out nothing, as in PATworks)
    const isPls = op === "pls1";
    const learner = without.length && steps?.slice(0, -1).find((step) => declared(step).response === "numeric"); // (which leaves missingY no use)
    if (without.length && missingY !== "omit") refuse(`${isPls ? "pls()" : scriptName(op)} needs a finite reference value of every response, and these rows lack one: $. Leave them out with data.whereReferences()${isPls && !learner ? ', or with missingY: "omit" of pls()' : ""}.`);
    if (learner) refuse(`${scriptName(declared(learner).op)} learns from the reference values, and these rows lack one: $. missingY: "omit" leaves them out of the pls() after it alone: leave them out of both with data.whereReferences().`);
    return has.flatMap((all, i) => (all ? [i] : []));
  };

  /**
   * fit() of a pipeline on a dataset with several responses, for one whose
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
        const every = fitPreprocessing(this.steps.slice(0, -1), rows, omits ? "none" : "numeric"); // (where a row lacks one, no step learns them)
        const { cols } = every;
        const learner = learnerOf(last);
        const data = omits ? rows.take(at) : rows;
        const prepared = omits ? { ...every, X: rowBlock(every.X, cols, at) } : every;
        try {
          checkComponents(last, data.rows, cols);
          const fitted = names.length > 1
            ? new learner.Fitted(this.steps, learner.fit(last, prepared.X, data, cols, prepared.axis), data, prepared)
            : new FittedPipeline(this.steps, MODELS[last.op].fit(last, prepared.X, data.y, data.rows, cols), data, prepared);
          if (!omits) return fitted;
          // What the steps learned from, and the places of the gaps, are those of the rows given.
          fitted.trainIds = rows.ids.slice();
          if (every.handle) keepRows(fitted, data, { X: Float64Array.from(rows.X), rows: rows.rows });
          recordCalibrationDigest(fitted, this.steps, rows);
          if (fitted.imputation) fitted.imputation = Object.freeze({ ...fitted.imputation, missingEntries: fitted.imputation.missingEntries.map((entry) => ({ ...entry, row: at[entry.row] })) });
          return fitted;
        } catch (error) {
          every.handle?.free();
          throw learner.failed(error, "FIT_FAILED", data, every.axis);
        }
      },
      template,
      [dataset],
    );

  // ------------------------------------------------ cross-validation

  const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;

  /** How `q` responses are scored together: pick(matrix, rows) gives a list of rows, and value(truth, predicted, weights) every metric of two such lists, the mean over the responses. */
  const byRows = (q) => ({
    pick: (matrix, at) => Array.from(at, (i) => matrix.slice(i * q, (i + 1) * q)),
    value: (truth, predicted, weights) => {
      const scores = Array.from({ length: q }, (_, j) => scoreResponse(...[truth, predicted].map((list) => Float64Array.from(list, (row) => row[j])), weights));
      return Object.fromEntries(Object.keys(scores[0]).map((key) => [key, mean(scores.map((score) => score[key]))]));
    },
  });

  /**
   * How the held-out predictions of `dataset` are scored (runCVFolds and
   * finalizeCVScore in PATworks), for several responses and for rows that lack
   * one (missingY: "omit"):
   *   scored(rows)  those of them with every reference. The others are
   *                 predicted and have no part in a score
   *   unscored      the ids of the others, as a field of the result
   *   scorer        what cvScorer needs for it. A metric is the mean over the
   *                 responses in each fold, then over the folds, without those
   *                 where no row has a reference; a function gets a list of rows
   *                 (with one response its values)
   */
  function scoringOf(template, dataset) {
    const { ids, responseNames } = dataset;
    const q = responseNames.length;
    const known = new Set(modelRows(template.steps, dataset));
    return {
      scored: (at) => at.filter((i) => known.has(i)),
      unscored: unscored(dataset),
      scorer: { ...(q > 1 ? byRows(q) : {}), omits: known.size < ids.length },
    };
  }

  /** What the cross-validation of `template` gives numbers for: `counts`, the numbers of components that one fit has (null of a model without them, and where each has an imputation of its own), and `curve`, whether there is an RMSE for each, of an mlr(), cls() or pacls() for the one model. */
  function pathOf(template) {
    const { path, engine, library } = planOf(template, "fit").model;
    return { counts: path ? template.steps[template.steps.length - 1].components : null, curve: Boolean(engine) || library !== undefined };
  }

  /** `rmse(y, predicted, weights)` of each response, from the rows `at` of the references `Y` (q wide) and `places` of `predicted`. */
  const ofResponses = (rmse, Y, q, predicted, weights, at, places = at) => {
    const pair = [rowBlock(Y, q, at), rowBlock(predicted, q, places)];
    return Float64Array.from({ length: q }, (_, j) => rmse(...pair.map((matrix) => column(matrix, q, j)), weights && Float64Array.from(at, (i) => weights[i])));
  };
  const weightedRMSE = (...given) => scoreResponse(...given).rmse;

  /** The warning that a mean RMSE which nobody asked for adds up different units: `what` it is, what it `decides`, what has the responses apart, and how to `ask` for another. */
  const mixedUnits = ({ responseUnits }, { scoring }, what, decides, apart, ask = '{ scoring: "r2" }') =>
    scoring === undefined && new Set(responseUnits.filter(Boolean)).size > 1
      ? [`${what} over responses in different units, so the one with the largest numbers decides ${decides}. With ${ask} each counts alike; ${apart}.`]
      : [];

  /**
   * crossValidate() of a dataset with several responses, or in which a row
   * lacks the reference of a pls() with missingY: "omit": the results of one
   * response, with every fold fitted here (refitFolds), once for all numbers of
   * components. Every row is predicted; those without every reference have no
   * part in a score, and unscoredIds names them. Of several responses
   * predictions.values and outOfFold[k] hold a row for each spectrum; rmse,
   * rmsecv and rmsec are the means over the responses and bestComponents is the
   * count with the lowest of them, or the best of `scores` where another
   * scoring is asked for. rmsePerResponse, rmsecvPerResponse, rmsecPerResponse
   * and bestComponentsPerResponse (its lowest RMSECV, whatever the scoring) have
   * those of each response, in the order of the dataset. A model without
   * components has the fields that it has with one response: of mlr(), cls()
   * and pacls() rmsecv and rmsec are one value, of lssvm(), knnRegression() and
   * a predictionEnsemble() null. `folds`: the held-out rows of a partition given as splits.
   */
  const crossValidate = (...args) =>
    viaCopies(
      async (template, dataset, options = {}, folds = null) => {
        checkDataset(dataset, "crossValidate()");
        const o = crossValidateOptions(options);
        if (o.splits !== undefined) return crossValidateSplits(template, dataset, o, (...partition) => crossValidate(template, ...partition));
        const { ids, Y, responseNames: names } = dataset;
        const q = names.length;
        const plan = resolvePlan(template, "crossValidate", { responses: names, missingResponses: Y.some(Number.isNaN) });
        const { scored, unscored, scorer: how } = scoringOf(template, dataset);
        const scorer = cvScorer(template, dataset, o, false, how);
        checkFoldGroups(dataset, o);
        const design = workflowFolds(dataset, splitOnly(o), template);
        checkInput(plan, dataset, { response: false });
        const held = (folds ?? heldOutRows(design.foldIds)).map(scored);
        if (scorer) scorer.folds = held;

        const last = template.steps?.[template.steps.length - 1] ?? {}; // (an ensemble has none)
        const { counts, curve } = pathOf(template);
        const em = emLog(design.numFolds);
        const path = await heldOutPath(template, dataset, design, em);
        const known = scored([...ids.keys()]);
        const weights = scorer?.weights;
        const cross = path.map((v) => (weights ? ofResponses(weightedRMSE, Y, q, v, weights, held.flat()) : ofResponses(pooledRMSE, Y, q, v, null, known)));
        let fitted = null;
        if (curve) {
          const model = await template.fit(dataset);
          try {
            const values = counts ? (await model.predictPath(dataset)).values : [(await model.predict(dataset)).values];
            fitted = values.map((v) => ofResponses(pooledRMSE, Y, q, v, null, known));
          } finally {
            model.dispose();
          }
        }
        const means = (list) => list && Float64Array.from(list, mean);
        const ofEach = (list) => names.map((_, j) => Float64Array.from(list, (row) => row[j]));
        const lowest = (list) => list.indexOf(Math.min(...list)) + 1; // (of equal ones the fewest components)
        const rmsecv = curve ? means(cross) : null;
        const own = cross[cross.length - 1];
        const exact = last.op === "mlr" ? names.map((_, j) => interpolation(column(Y, q, j), fitted[0][j])).find((said) => said.length) ?? [] : [];
        const result = {
          ...design.split,
          ...(design.split.method === "groups" ? { foldNames: design.names } : {}),
          warnings: [...design.warnings, ...exact, ...groupSpellingWarnings(dataset, design.names), ...mixedUnits(dataset, o, "rmse is the mean", ...(counts ? ["it and bestComponents", "rmsePerResponse and bestComponentsPerResponse have each by itself"] : ["it", "rmsePerResponse has each by itself"])), ...em.warnings],
          numFolds: design.numFolds,
          foldIds: Array.from(design.foldIds),
          predictions: heldOut(ids.slice(), path[path.length - 1].slice(), dataset),
          ...(curve ? { outOfFold: path } : {}),
          rmse: mean(own),
          components: last.components ?? null,
          rmsecv,
          rmsec: means(fitted),
          bestComponents: counts && lowest(rmsecv),
          ...(q > 1 ? { rmsePerResponse: own } : {}),
          ...(q > 1 && curve ? { rmsecvPerResponse: ofEach(cross), rmsecPerResponse: ofEach(fitted), ...(counts ? { bestComponentsPerResponse: ofEach(cross).map(lowest) } : {}) } : {}),
          ...unscored,
          ...(last.missingX === "em" ? { curveNote: NO_CURVE } : {}),
          ...em.fields(),
        };
        return scoredCV(result, dataset, scorer, curve ? path : null);
      },
      null,
      args,
    );

  /** The held-out predictions of every row with 1, 2, ... components, every fold of `design` fitted once; of a model without them, and with missingX: "em", which fills the gaps for each number anew, those of the template as it is alone. */
  async function heldOutPath(template, dataset, design, em, onError) {
    const { splits } = design; // (a list of splits: one after the other, not by row)
    const rows = splits ? design.rows.length : dataset.rows;
    const { responseNames: names } = dataset;
    const q = names.length;
    const { counts } = pathOf(template);
    const path = Array.from({ length: counts ?? 1 }, () => new Float64Array(rows * q));
    let done = 0;
    const put = ({ values }, at) => {
      (counts ? values : [values]).forEach((v, a) => at.forEach((row, i) => path[a].set(v.subarray(i * q, (i + 1) * q), (splits ? done + i : row) * q)));
      done += at.length;
    };
    await refitFolds(counts ? withPaths(template) : template, dataset, splits ?? foldDesign(design.foldIds), put, onError ?? refitFailure(dataset, design), null, em);
    return path;
  }

  /** `template` with fitted pipelines whose predict() gives the predictions with every number of components, for refitFolds. */
  const withPaths = (template) =>
    Object.create(template, {
      fit: {
        value: async (rows) => {
          const fitted = await template.fit(rows);
          return Object.create(fitted, { predict: { value: (held) => fitted.predictPath(held) }, dispose: { value: () => fitted.dispose() } });
        },
      },
      withSteps: { value: (steps) => withPaths(pipeline(...steps)) },
    });

  // ---- searches: gridSearch and what goes through it, permutationTest

  /**
   * The held-out predictions of a search's `templates`, one after the other:
   * { predictions, em, fits: cross-validations run }. Those alike but for the
   * number of components of their pls() or pcr() share one fit per fold, with the largest
   * (PATworks' crossValidateCandidates); where that one fails, each is fitted by
   * itself. With missingX: "em", and of other models, none are alike. The predictions are in row
   * order, or one split after the other where `plan` has splits (`onError`
   * then says which split failed).
   */
  function sharedFits(templates, dataset, plan, onError) {
    const alike = new Map();
    const lastOf = ({ steps }) => steps[steps.length - 1];
    const functions = []; // (JSON has none: two steps with functions of the user's are alike only where it is the same one)
    const known = (_, value) => (typeof value !== "function" ? value : `function ${functions.includes(value) ? functions.indexOf(value) : functions.push(value) - 1}`);
    const countOf = (template) => pathOf(template).counts ?? 1;
    const keyOf = (template) => (pathOf(template).counts === null ? template : JSON.stringify([...template.steps.slice(0, -1), { ...lastOf(template), components: 0 }], known));
    for (const template of templates) {
      const group = alike.get(keyOf(template)) ?? { most: 0, path: null };
      group.most = Math.max(group.most, countOf(template));
      alike.set(keyOf(template), group);
    }
    const run = async (template) => {
      const em = emLog(plan.numFolds);
      return { path: await heldOutPath(template, dataset, plan, em, onError), em };
    };
    return async (template) => {
      const group = alike.get(keyOf(template));
      const components = countOf(template);
      let fits = 0;
      if (!group.path && components < group.most) {
        try {
          fits = 1;
          Object.assign(group, await run(pipeline(...template.steps.slice(0, -1), Object.freeze({ ...lastOf(template), components: group.most }))));
        } catch {
          group.most = 0; // (this one and those after it by themselves, which says what fails in which)
        }
      }
      if (group.path) return { predictions: group.path[components - 1], em: group.em, fits };
      const own = await run(template);
      if (components === group.most) Object.assign(group, own);
      return { predictions: own.path[own.path.length - 1], em: own.em, fits: fits + 1 };
    };
  }

  /** cvScores() of the `predicted` rows of `dataset` as crossValidate scores them here (scoringOf; of a classifier the labels), to the bit; where `plan` has splits, `predicted` has one after the other. */
  async function searchScores(template, dataset, { metric, fn, aggregation }, predicted, { foldIds, splits, rows }, weights) {
    const { Y, ids, responseNames: names } = dataset;
    const labels = template instanceof ClassifierPipeline; // (then `predicted` is a list of them)
    const { scored, scorer: how } = !labels && (names.length > 1 || Y.some(Number.isNaN)) ? scoringOf(template, dataset) : { scored: (at) => at, scorer: null };
    const scorer = cvScorer(template, dataset, { scoring: fn ?? metric, aggregation, weights: weights ?? undefined }, true, how);
    if (splits) {
      const known = new Set(scored([...ids.keys()]));
      const rowsAt = (places) => places.map((k) => rows[k]);
      const foldScores = [];
      const all = [];
      let at = 0;
      for (const { testIndices } of splits) {
        const places = testIndices.map((_, k) => at + k).filter((k) => known.has(rows[k]));
        at += testIndices.length;
        foldScores.push(await scorer.score(rowsAt(places), scorer.pick(predicted, places), aggregation === "pooled"));
        for (const k of places) all.push(k);
      }
      const scores = await scorer.finish(foldScores, rowsAt(all), scorer.pick(predicted, all));
      return { ...scores, pooledScore: scores.pooledScore ?? NaN };
    }
    const { score, pooledScore, meanScore, foldScores } = await scorer.all(predicted, heldOutRows(foldIds).map(scored));
    const pooled = metric === "rmse" && aggregation === "pooled" && !weights ? mean(ofResponses(pooledRMSE, Y, names.length, predicted, null, scored([...ids.keys()]))) : null;
    return { score: pooled ?? score, pooledScore: pooled ?? pooledScore ?? NaN, meanScore, foldScores };
  }

  /** The ids of the rows without every reference, which are predicted and not scored, as a field; none when every row has them. */
  const unscored = (dataset) => (lacking(dataset).length ? { unscoredIds: lacking(dataset) } : {});

  /**
   * crossValidate with `splits` (a makeSplits result or a list of { trainIndices,
   * testIndices }): a partition (every row tested once, trained on all others)
   * runs as { foldIds }, with the split and pooled predictions added when a
   * scoring option is given; any other design (holdout, repeats,
   * time windows, partial, or every row tested once but not trained on all
   * others) refits the template on each split's training rows
   * and predicts its test rows, as PATworks' runCVFolds does. Returns the scores (pooled
   * over all held-out appearances in split order, and per split), the split
   * predictions, the pooled predictions with their rows, testCounts and
   * isPartition (every row tested once: `predictions` then has them in row
   * order, as PATworks' OutOfFoldPredictions; else it is null). Of a classifier
   * the predictions are labels, and `metrics` has the pooled accuracy,
   * balancedAccuracy and mcc.
   */
  async function crossValidateSplits(template, dataset, o, runPartition) {
    for (const key of SPLIT_KEYS) {
      if (o[key] !== undefined) throw splitError("patworks:modelSelection:AmbiguousSplits", `Supply Splits or FoldIDs and the split options (${key}), not both.`);
    }
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "crossValidate needs a dataset.");
    const design = splitDesign(o.splits, dataset.rows);
    const { ids, Y, responseNames: names } = dataset;
    const q = names.length;
    const plan = resolvePlan(template, "crossValidate(splits)", { responses: names, missingResponses: Y.some(Number.isNaN) });
    const apart = plan.several || plan.omits ? scoringOf(template, dataset) : null; // (else one response, complete)
    // (cls() and pacls() pipelines predict values: regression templates here.)
    const classifier = template instanceof ClassifierPipeline ? classified(template, dataset) : null;
    const { splits: _, groups, ...rest } = o;
    checkSplitGroups(dataset, groups, design.splits);
    if (design.foldIds) {
      const rows = design.splits.map((split) => split.testIndices);
      const out = await runPartition(dataset, { ...rest, foldIds: design.foldIds }, rows);
      const result = { ...out, testCounts: design.testCounts, isPartition: true, splits: frozenCopy(design.splits) };
      if (["scoring", "aggregation", "weights"].every((key) => o[key] === undefined)) return result;
      const held = (list) => (classifier ? classifier.of(list, rowsOf(out.predictions, list)) : heldOut(list.map((i) => ids[i]), rowBlock(out.predictions.values, q, list), dataset));
      const order = rows.flat();
      return { ...result, numSplits: rows.length, splitPredictions: rows.map(held), pooledPredictions: held(order), pooledSampleIndices: order };
    }
    checkInput(plan, dataset, classifier ? {} : { response: !apart });
    const { metric, aggregation, weights, score, finish, pick } = cvScorer(template, dataset, o, true, apart?.scorer);
    /** The places in a list of rows of those that are scored. */
    const placesOf = (list) => [...list.keys()].filter((k) => !apart || apart.scored([list[k]]).length);
    const splitPredictions = [];
    const foldScores = [];
    const pooledRows = [];
    const pooledValues = []; // (of a classifier the labels)
    const onSplit = async (p, testIndices) => {
      const lists = classifier?.held(p);
      const values = lists?.labels ?? Float64Array.from(p.values);
      splitPredictions.push(classifier ? classifier.of(testIndices, lists) : heldOut(testIndices.map((i) => ids[i]), values, dataset));
      const at = placesOf(testIndices);
      foldScores.push(await score(at.map((k) => testIndices[k]), pick(values, at), aggregation === "pooled"));
      for (const i of testIndices) pooledRows.push(i);
      for (const v of values) pooledValues.push(v);
    };
    const em = emLog(design.splits.length);
    const onError = (error, _, k) => {
      const e = error instanceof PatworksError ? error : new PatworksError("CV_FAILED", error?.message ?? String(error));
      throw new PatworksError(cvCode(e.code), `Split ${k + 1} of ${design.splits.length}: ${e.message}`, { ...(e.details ?? {}), split: k });
    };
    await refitFolds(template, dataset, design.splits, onSplit, onError, null, em);
    const pooled = classifier ? pooledValues : Float64Array.from(pooledValues);
    const at = placesOf(pooledRows);
    const order = at.map((k) => pooledRows[k]);
    const scores = await finish(foldScores, order, pick(pooled, at));
    const all = classifier && together(splitPredictions);
    const said = classifier?.said(all, pooledRows, weights);
    // assembleCVResult: out-of-fold predictions whenever every row is tested once.
    let predictions = null;
    if (design.isPartition && classifier) {
      const placeOf = new Map(pooledRows.map((row, k) => [row, k]));
      const inOrder = [...ids.keys()];
      predictions = classifier.of(inOrder, rowsOf(all, inOrder.map((row) => placeOf.get(row))));
    } else if (design.isPartition) {
      const inOrder = new Float64Array(pooled.length);
      pooledRows.forEach((i, k) => inOrder.set(pooled.subarray(k * q, (k + 1) * q), i * q));
      predictions = heldOut(ids.slice(), inOrder, dataset);
    }
    return {
      method: "splits",
      numSplits: design.splits.length,
      splits: frozenCopy(design.splits),
      testCounts: design.testCounts,
      isPartition: design.isPartition,
      foldIds: null,
      ...scores,
      ...said?.fields,
      rmse: metric === "rmse" && aggregation === "pooled" ? scores.pooledScore : undefined,
      ...(q > 1 && !classifier ? { rmsePerResponse: ofResponses(weightedRMSE, Y, q, pooled, weights, order, at) } : {}),
      predictions,
      splitPredictions,
      pooledPredictions: classifier ? classifier.of(pooledRows, all) : heldOut(pooledRows.map((i) => ids[i]), pooled, dataset),
      pooledSampleIndices: pooledRows,
      ...apart?.unscored,
      ...em.fields(),
      warnings: [...leakWarnings(dataset, design, template), ...(classifier ? [] : mixedUnits(dataset, o, "rmse is the mean", "it", "rmsePerResponse has each by itself")), ...em.warnings, ...(classifier ? [...unlearned(dataset, design.splits), ...said.warnings] : [])],
    };
  }

  // What a classifier says of held-out rows, as lists over them (heldLabels).
  const LISTS = ["labels", "strict", "nearest", "membership", "rejected", "ambiguous"];
  /** The entries at `places` of every list that `lists` has. */
  const rowsOf = (lists, places) => Object.fromEntries(LISTS.filter((key) => lists[key]).map((key) => [key, places.map((k) => lists[key][k])]));
  /** The lists of several, one after the other: those that each of them has. */
  const together = (parts) => Object.fromEntries(LISTS.filter((key) => parts.every((part) => part[key])).map((key) => [key, parts.flatMap((part) => part[key])]));

  /**
   * The held-out predictions of a classifier `template`, in the classes of all
   * rows of `dataset`: held(predictions) their lists, of(rows, lists) a result
   * of these rows, said(lists, rows, weights) the `fields` that a cross-validation
   * adds for all of them (metrics, and of simca() the rows without a label)
   * and its `warnings`. pick(lists, places) are the lists of some of the rows.
   * `template` may be a list, the models of the folds: a result then names the
   * model, or its number of components, where it is the same in all.
   */
  function classified(template, dataset, what = "crossValidate of a classifier") {
    const { ids, classes: truth, className } = dataset;
    const classes = classMetric(requireClasses(dataset, what), truth, "accuracy").classOrder;
    const models = [template].flat().map(({ steps }) => steps[steps.length - 1]);
    const last = models.find((model) => model.predictionRule === "strict") ?? models[0]; // (whose rows may stay without a label)
    const names = models.map((model) => (model.op === "plsda" ? { components: model.components } : { model: model.op }));
    const own = names.every((name) => name.model === names[0].model && name.components === names[0].components) ? names[0] : {};
    return {
      held: (p) => heldLabels(p, classes),
      pick: rowsOf,
      of: (rows, lists) => new ClassPredictions({ ids: rows.map((i) => ids[i]), labels: lists.labels, classes: classes.slice(), className, ...own, ...lists }),
      said(lists, rows, weights) {
        const { counts, warnings } = unassignedHeld({ steps: [last] }, lists);
        const metrics = Object.fromEntries(SCORINGS.map((m) => [m, nativeScore(rows.map((i) => truth[i]), lists.labels, m, weights && Float64Array.from(rows, (i) => weights[i]))]));
        return { fields: { ...own, ...counts, metrics }, warnings };
      },
    };
  }

  /** The warning that splits test a class which none of their training rows has: a design in time can. */
  function unlearned({ classes }, splits) {
    const lacking = splits.flatMap(({ trainIndices, testIndices }, k) => {
      const learned = new Set(trainIndices.map((i) => classes[i]));
      const names = [...new Set(testIndices.map((i) => classes[i]))].filter((name) => !learned.has(name));
      return names.length ? [`split ${k + 1}: ${names.join(", ")}`] : [];
    });
    if (!lacking.length) return [];
    const more = lacking.length > 5 ? `; and ${lacking.length - 5} more` : "";
    return [`${lacking.length} of ${splits.length} splits test samples of a class that is not among their training samples (${lacking.slice(0, 5).join("; ")}${more}), which no model can predict.`];
  }

  return { byRows, classified, crossValidate, crossValidateSplits, evaluate: evaluateSeveral, fit, intervalsOf, isFitted: (model) => model instanceof FittedSeveralPipeline || model instanceof FittedSeveralNeighborRegression || (model instanceof FittedRegressor && model.responseNames !== undefined), mixedUnits, predictionsOf, referencesOf, searchScores, sharedFits, tableOf, together, unlearned, unscored, withLimits };
}
