// Rotated loadings (pw.orthomax(), pw.rotatedPca(), pw.rotatedPredictor()),
// sparse PCA (pw.sparsePca()) and kernel PCA (pw.kernelPca()): the steps of a
// pipeline and the models of their own. patworks.js loads this file with the
// first call; the engine (rotation.rs, sparse_pca.rs and kernel_pca.rs, in the
// module of the later families) has the arithmetic. No DOM.

export function functions({
  Dataset, FittedClassifier, FittedPca, FittedPipeline, FittedSteps, PatworksError,
  checkDataset, engine, families, gappedStatistics, layoutOf, matrixInput, modelInput, onlyOptions, readContributions, regressorError, regressorFailure, requireFinite, requireFiniteSpectra, rotationRules, sameAxis, severalPart, shown, wave7Options, withExtrasModel,
}) {
  const codes = {
    "patworks:decomposition:LatentRange": "FIT_FAILED",
    "patworks:decomposition:LatentRank": "COMPONENTS_UNAVAILABLE",
    "patworks:decomposition:OrthomaxRange": "FIT_FAILED",
    "patworks:decomposition:RotationMatrix": "INVALID_OPTION",
    "patworks:decomposition:SparseComponents": "COMPONENTS_UNAVAILABLE",
    "patworks:decomposition:SparseInitialLoadings": "SHAPE_MISMATCH",
    "patworks:decomposition:SparseL1Bound": "INVALID_OPTION",
    "patworks:decomposition:SparseLoadingRank": "COMPONENTS_UNAVAILABLE",
    "patworks:decomposition:SparseRank": "COMPONENTS_UNAVAILABLE",
    "patworks:decomposition:TooFewSamples": "TOO_FEW_ROWS",
    "patworks:decomposition:TooManyComponents": "COMPONENTS_UNAVAILABLE",
    "patworks:diagnostics:RankDeficientLoadings": "COMPONENTS_UNAVAILABLE",
  };
  /** What `run` gives; an engine error gets the code of its id above, or else `code`. */
  const call = (code, dataset, run) => {
    try {
      return run();
    } catch (error) {
      const id = /\((patworks:[\w:]+)\)$/.exec(error?.message)?.[1];
      throw codes[id] ? new PatworksError(codes[id], error.message, { id }) : regressorError(error, code, dataset);
    }
  };
  const named = (prefix, count) => Array.from({ length: count }, (_, a) => `${prefix}${a}`);
  const numbers = (list) => Float64Array.from(list);
  /** Takes blocks of numbers off a flat list, one after the other. */
  const reader = (flat) => {
    let at = 0;
    return (count) => numbers(flat.subarray(at, (at += count)));
  };

  // ------------------------------------------------------------ rotations

  /** The options of a rotation, checked as those of a step are. */
  function rotationOptions(name, given) {
    const o = wave7Options(name, given, Object.fromEntries(Object.entries(rotationRules).map(([key, [value]]) => [key, value])));
    for (const [key, [, rule]] of Object.entries(rotationRules)) o[key] = rule(name, key, o[key]) ?? o[key];
    return o;
  }

  /** The numbers of the rotation `found` with these options, which is freed. */
  function readRotation(found, { method, normalize }) {
    try {
      const { gamma, ...said } = JSON.parse(found.details());
      const rotation = numbers(found.matrix());
      return {
        rotated: numbers(found.rotated()),
        rotation,
        columns: Math.sqrt(rotation.length),
        history: numbers(found.history()),
        information: { method, gamma, normalize, ...said, normalizedHistory: numbers(found.normalizedHistory()) },
      };
    } finally {
      found.free();
    }
  }

  /** The rotation of variables x components loadings, of a model with these scores. */
  const turn = (loadings, rows, columns, o, scores = []) => readRotation(call("FIT_FAILED", null, () => engine().Rotation.of(loadings, rows, columns, scores, o.method, o.gamma ?? NaN, o.normalize, o.tolerance, o.maxIterations)), o);

  /** The k x k numbers of a rotation given as rows or row by row. */
  function rotationMatrix(given, k) {
    const uneven = Array.isArray(given) && typeof given[0] === "object" && given.some((row) => row?.length !== k);
    if (uneven) throw regressorFailure("patworks:decomposition:RotationMatrix", `The rotation must be ${k} by ${k}, as the model has ${k} component${k > 1 ? "s" : ""}; got ${given.length} row${given.length > 1 ? "s" : ""} of ${[...new Set(given.map((row) => row?.length ?? 0))].join(", ")} numbers.`, "INVALID_OPTION");
    const flat = ArrayBuffer.isView(given) || (Array.isArray(given) && typeof given[0] === "number") ? Array.from(given) : Array.isArray(given) ? given.flatMap((row) => Array.from(row ?? [])) : null;
    if (!flat || !flat.every((v) => typeof v === "number" && Number.isFinite(v))) throw regressorFailure("patworks:decomposition:RotationMatrix", `The rotation must be ${k} rows of ${k} finite numbers.`, "INVALID_OPTION");
    if (flat.length !== k * k) throw regressorFailure("patworks:decomposition:RotationMatrix", `The rotation must be ${k} by ${k}, as the model has ${k} component${k > 1 ? "s" : ""}; got ${flat.length} numbers.`, "INVALID_OPTION");
    return numbers(flat);
  }

  /** What a caller says of a rotation of its own, kept as it is. */
  function informationOf(name, options) {
    onlyOptions(name, options, ["rotationInformation"]);
    const { rotationInformation = {} } = options;
    if (Object.getPrototypeOf(rotationInformation ?? 0) !== Object.prototype) throw new PatworksError("INVALID_OPTION", `rotationInformation of ${name} must be an object; got ${shown(rotationInformation)}.`);
    return { ...rotationInformation };
  }

  // ------------------------------------------------------------ linear models with correlated scores

  /**
   * What rotated PCA, sparse PCA and a rotated predictor share: a linear model
   * whose scores may be correlated. Its numbers are Float64Arrays: `mean`,
   * `scale`, `loadings`, `projection` (variables x components, row-major),
   * `scores` of the calibration rows (rows x components), `scoreMean`,
   * `scoreCovariance`, `scoreWhitening` (components x components) and
   * `explainedVariance`, the variances of the scores.
   */
  class FittedProjection {
    #model;
    #judge;
    constructor(model, { ids, axis, axisUnit, calibration }) {
      this.#model = model;
      const [n, p, k] = model.shape();
      this.numComponents = k;
      this.numSamples = n;
      this.axis = axis.slice();
      this.axisUnit = axisUnit;
      this.trainIds = ids.slice();
      const take = reader(model.numbers());
      this.mean = take(p);
      this.scale = take(p);
      this.loadings = take(p * k);
      this.projection = take(p * k);
      this.scores = take(n * k);
      this.scoreMean = take(k);
      this.scoreCovariance = take(k * k);
      this.scoreWhitening = take(k * k);
      this.explainedVariance = this.scoreCovariance.filter((_, i) => i % (k + 1) === 0);
      // The rows that set the limits, as the model sees them; not listed among its properties.
      Object.defineProperty(this, "calibration", { value: calibration, writable: true });
      this.#judge = families.outlierJudge(this, calibration, (data) => this._rows(data, "diagnostics()", true), (X, rows, centred, confidence) => this._live().outlierLimits(X, rows, centred, confidence));
    }

    _live() {
      if (!this.#model) throw new PatworksError("STALE_HANDLE", "This fitted model was disposed.");
      return this.#model;
    }

    /** The rows of `dataset` as the model takes them. */
    _rows(dataset, what) {
      this._live();
      checkDataset(dataset, what);
      if (!sameAxis(dataset.axis, this.axis)) throw new PatworksError("AXIS_MISMATCH", "These data are not on the model's axis.");
      requireFiniteSpectra(dataset, what);
      return dataset.X;
    }

    /** What gappedStatistics() says of the rows `X` where some have gaps that _rows() let through; else null. */
    _completed() {
      return null;
    }

    /** What stands at each variable of the model. */
    _layout() {
      return { axis: numbers(this.axis), columns: Array.from(this.axis, (_, j) => j) };
    }

    /** The scores of the rows of `dataset`: { ids, scores (rows x columns, row-major), columns, names }, and `warnings` where the scores of a row with gaps are in doubt. */
    async transform(dataset, options = {}) {
      onlyOptions("transform()", options, []);
      const measured = this._rows(dataset, "transform()", true);
      const { X, warnings } = this._completed(measured, dataset.ids) ?? { X: measured, warnings: [] };
      const scores = numbers(call("PREDICT_FAILED", dataset, () => this._live().transform(X, dataset.rows)));
      return { ids: dataset.ids.slice(), scores, columns: this.numComponents, names: this.names.slice(), ...(warnings.length ? { warnings } : {}) };
    }

    /** Spectra from scores, all components (a list of rows, or the numbers row by row): { X, rows, cols, axis }. Of a rotated predictor they are the preprocessed spectra that its model sees. */
    async inverseTransform(scores) {
      if (scores?.scores !== undefined) throw new PatworksError("INVALID_OPTION", "inverseTransform() takes the numbers alone: give .scores of what transform() gave.");
      const nested = Array.isArray(scores) && typeof scores[0] === "object";
      const flat = numbers(nested ? scores.flatMap((row) => Array.from(row)) : (scores ?? []));
      const k = this.numComponents;
      if (flat.length % k || (nested && scores.some((row) => row.length !== k))) {
        throw regressorFailure("patworks:decomposition:ScoreSize", `inverseTransform() needs rows of ${k} scores, one per component; got ${flat.length} numbers${nested ? ` in ${scores.length} rows` : ""}.`, "SHAPE_MISMATCH");
      }
      if (flat.some((v) => !Number.isFinite(v))) throw new PatworksError("NON_FINITE", "inverseTransform() needs scores that are finite numbers.");
      const rows = flat.length / k;
      const X = numbers(call("PREDICT_FAILED", null, () => this._live().inverseTransform(flat, rows)));
      return { X, rows, cols: this.mean.length, axis: this._layout().axis };
    }

    /**
     * { ids, scores, reconstruction, residuals, qResiduals, hotellingT2,
     * columns }, matrices row-major: Q from the residuals, T² with the whole
     * covariance of the calibration scores, as they may be correlated. With
     * them, as of a pca(), `limits`, `rows`, `dmodx`, `components`,
     * `confidence`, `cohort`, and `warnings` where a limit is undefined;
     * options { confidence, cohort, calibration, meanCentered }. A row with
     * gaps, which a rotated predictor takes as its model does, has T² of its
     * estimated scores, Q over what was measured, residuals NaN at the gaps, and
     * in `rows` its numMissing and no dmodx.
     */
    async diagnostics(dataset, options = {}) {
      this._live();
      const { X: measured, rows: m, ids, judge } = this.#judge(dataset, options);
      const gaps = this._completed(measured, ids);
      const X = gaps?.X ?? measured;
      const [k, p] = [this.numComponents, this.mean.length];
      const take = reader(call("DIAGNOSTICS_FAILED", dataset, () => this._live().diagnostics(X, m)));
      const found = { ids: ids.slice(), scores: take(m * k), reconstruction: take(m * p), residuals: take(m * p), qResiduals: take(m), hotellingT2: take(m), columns: k };
      gaps?.counts.forEach((count, i) => {
        if (!count) return;
        for (let at = i * p; at < (i + 1) * p; at++) found.residuals[at] = measured[at] - found.reconstruction[at];
        found.qResiduals[i] = gaps.q[i];
      });
      const { warnings, ...judged } = judge(found);
      for (const text of gaps?.warnings ?? []) warnings.push(text);
      // (T² is measured from the mean of the scores, so its limits hold for these too.)
      const { op, fitIntercept, center } = this.steps[this.steps.length - 1];
      // (For the calibration rows its correction takes that degree of freedom back.)
      if (judged.cohort === "new" && options.meanCentered !== false && (fitIntercept === false || center === false)) {
        warnings.push(`DModX of new rows counts a degree of freedom for the mean of the spectra, which this model does not take away (${op === "pcr" ? "pcr() with fitIntercept: false" : "center: false"}): it comes out a little too small. Give diagnostics() { meanCentered: false }.`);
      }
      return { ...found, ...judged, ...(warnings.length ? { warnings } : {}) };
    }

    /** Refused as in PATworks: the components of these models have no order to follow. */
    async latentDiagnostics() {
      throw regressorFailure("patworks:diagnostics:LatentPrefixUnsupported", "latentDiagnostics() follows a model from its first component to all of them, and rotated or sparse components have no such order. Take diagnostics(), which is of the whole model.", "UNSUPPORTED_MODEL");
    }

    /** patworks.diagnostics.modelContributions: Q and T² of each row over the variables, as modelContributions() of a pls() pipeline gives them. */
    async modelContributions(dataset, options = {}) {
      onlyOptions("modelContributions()", options, []);
      const X = this._rows(dataset, "modelContributions()");
      const flat = call("DIAGNOSTICS_FAILED", dataset, () => this._live().contributions(X, dataset.rows));
      return readContributions(flat, new Uint8Array(this.numComponents).fill(1), dataset.ids.slice(), this._layout(), "original estimator-input units");
    }

    /** Release the engine's copy of the model, and the calibration spectra kept here. */
    dispose() {
      this.#model?.free();
      this.#model = this.#judge = this.calibration = null;
    }
  }
  const placeOf = ({ ids, axis, axisUnit, X, rows }) => ({ ids, axis, axisUnit, calibration: { X: Float64Array.from(X), rows, ids: ids.slice() } });
  /** The fit of `model(step, rows)` on `dataset`, and `made(model)` of it. */
  function fitAlone(name, step, dataset, options, model, made) {
    onlyOptions(`${name}.fit()`, options, []);
    checkDataset(dataset, `The data of ${name}.fit()`);
    requireFiniteSpectra(dataset, `${name}.fit()`);
    return made(call("FIT_FAILED", dataset, () => model(step, dataset)));
  }
  /** The step of a pipeline: `learned(model)` gives its details and warnings. */
  const stepOf = (model, prefix, learned) => ({
    fit: (step, input) => {
      const fitted = call("FIT_FAILED", input.dataset, () => model(step, input));
      return { transform: (X, rows, data) => call("TRANSFORM_FAILED", data, () => fitted.transform(X, rows)), names: named(prefix, step.numComponents), ...learned(fitted, step), free: () => fitted.free() };
    },
  });

  // ------------------------------------------------------------ rotated PCA

  /** A PCA whose loadings were turned: the fit, the residuals and T² of the PCA in other coordinates. */
  class FittedRotatedPca extends FittedProjection {
    constructor(step, model, given, rotation, information) {
      super(model, given);
      this.names = named("rotatedpc", this.numComponents);
      this.steps = [step];
      this.explainedVarianceRatio = numbers(model.ratio());
      /** Components x components, row-major: loadings = those of the PCA x rotation. */
      this.rotation = rotation;
      this.rotationInformation = information;
      this.warnings = slowRotation(information);
    }

    describe() {
      return { ...this.steps[0] };
    }
  }

  const ofFit = ({ numComponents, ...o }, { X, rows, cols }) => engine().LatentModel.rotatedPca(X, rows, cols, numComponents, o.method, o.gamma ?? NaN, o.normalize, o.tolerance, o.maxIterations);
  const slowRotation = ({ converged, iterations }) => (converged === false ? [`The rotation still improved after ${iterations} rounds and was kept as it was then: raise maxIterations.`] : []);

  /** `base`, a fitted pca() or rotated PCA, turned by the components x components `rotation`. */
  function turnedPca(base, rotation, information, step) {
    const { mean, loadings, scores, explainedVariance, explainedVarianceRatio } = base;
    const model = call("FIT_FAILED", null, () => engine().LatentModel.fromPca(mean, loadings, scores, rotation, explainedVariance, explainedVarianceRatio));
    return new FittedRotatedPca(step, model, { ids: base.trainIds, axis: base.axis, axisUnit: base.axisUnit, calibration: base.calibration }, rotation, information);
  }

  /** Refuse a promise in the place of a model, `given` to `what`. */
  function refusePromise(given, what) {
    if (typeof given?.then === "function") throw new PatworksError("INVALID_OPTION", `What ${what} was given is a promise: write await before the call that makes it.`);
  }

  /** The components of a fitted PCA that can be turned; anything else is refused. */
  function componentsOf(base, what) {
    refusePromise(base, what);
    if (unfitted(base)) throw regressorFailure("patworks:estimator:NotFitted", `${what} needs a fitted PCA: fit it first, as in await pw.pca({ numComponents: 3 }).fit(dataset).`, "NOT_FITTED");
    if (!(base instanceof FittedPca || base instanceof FittedRotatedPca)) throw regressorFailure("patworks:decomposition:RotationModel", `${what} needs a PCA that pca().fit() or rotatedPca().fit() gave; got ${wordsOf(base)}.`, "UNSUPPORTED_MODEL");
    if (!base.calibration) throw new PatworksError("STALE_HANDLE", "This fitted PCA was disposed.");
    if (base.whiten) throw regressorFailure("patworks:decomposition:RotationWhitening", `${what} cannot turn a whitened PCA: its scores were brought to one length, and no longer belong to its loadings. Fit it with whiten: false.`, "UNSUPPORTED_MODEL");
    return base.numComponentsFitted ?? base.numComponents;
  }

  // ------------------------------------------------------------ rotated predictor

  /**
   * A fitted pls(), pcr() or plsda() pipeline with its latent variables
   * turned. Its predictions are those of `base`, which it uses: dispose of
   * that one last. Beside the numbers of a rotated PCA it has, with PLS,
   * `weights`, `rotations` (variables x components) and `yLoadings` (responses
   * or classes x components), and `explainedXVarianceRatio` and
   * `explainedYVarianceRatio`: the shares of the base's components dealt out by
   * the squares of the rotation, not those of models with fewer components. It
   * has the responseName and responseUnit of the base, or of several responses
   * their responseNames and responseUnits, and with a regression `coef` and
   * `intercept` as the base has them, and yLoadings a row for each.
   */
  class FittedRotatedPredictor extends FittedProjection {
    constructor(base, model, factors, rotation, information) {
      super(model, { ids: base.trainIds, axis: base.axis, axisUnit: base.axisUnit, calibration: base.calibration });
      this.base = base;
      this.baseKind = KINDS[base.modelType];
      this.names = named(this.baseKind === "pcr" ? "rotatedpc" : "rotatedlv", this.numComponents);
      this.steps = base.steps;
      this.rotation = rotation;
      this.rotationInformation = information;
      const turned = (list) => numbers(engine().turnRows(list, rotation));
      const dealt = (ratio) => numbers(engine().dealShares(ratio, rotation));
      this.explainedXVarianceRatio = dealt(factors.explainedX);
      this.explainedVarianceRatio = this.explainedXVarianceRatio;
      if (this.baseKind !== "pcr") {
        this.weights = turned(factors.weights);
        this.rotations = this.projection;
        this.yLoadings = turned(factors.yLoadings);
        this.explainedYVarianceRatio = dealt(factors.explainedY);
      }
      if (base.coef) {
        this.coef = base.coef.slice();
        this.intercept = base.intercept.slice?.() ?? base.intercept;
      }
      if (base.responseName !== undefined) Object.assign(this, { responseName: base.responseName, responseUnit: base.responseUnit });
      if (base.responseNames) Object.assign(this, { responseNames: base.responseNames, responseUnits: base.responseUnits });
      if (base.classes) this.classes = base.classes.slice();
    }

    /** Whether the model before fills gaps itself: missingX: "em" with no step before it (estimatorRows). Behind a step they are the step's to fill, or refused. */
    get _fillsGaps() {
      return Boolean(this.base.imputation) && this.base.steps.length === 1;
    }

    /** `gaps`: NaN may stand in them where the model before fills it. */
    _rows(dataset, what, gaps = false) {
      this._live();
      if (!gaps || !this._fillsGaps || !(dataset instanceof Dataset) || !dataset.X.some(Number.isNaN)) return modelInput(this.base, dataset, what, { missing: true });
      if (!this.base.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
      if (!sameAxis(dataset.axis, this.base.axis)) throw new PatworksError("AXIS_MISMATCH", "These data are not on the model's axis.");
      requireFinite(dataset, { missing: "em" });
      return dataset.X.slice();
    }

    /** As PATworks' RotatedPredictor.transform, which leaves the gaps to the transform of its BaseModel. */
    _completed(X, ids) {
      return this._fillsGaps && X.some(Number.isNaN) ? gappedStatistics(this.base, { X, ids, gaps: "" }) : null;
    }

    _layout() {
      return layoutOf(this.base);
    }

    /** The predictions of the model that was turned, to the last bit. */
    async predict(dataset, options = {}) {
      this._live();
      return this.base.predict(dataset, options);
    }

    /** score() of the model that was turned. */
    async score(dataset, options = {}) {
      this._live();
      if (!this.base.score) throw new PatworksError("UNSUPPORTED_MODEL", "score() is for a rotated pls() or pcr() model: this one gives classes. Compare the labels of predict() with the known ones in pw.confusionMatrix().");
      return this.base.score(dataset, options);
    }

    /** As of a rotated PCA; with { yScores: true } also `yScores`, the turned response scores of a pls() (rows x columns), from the reference values of `dataset`, of all the responses together. */
    async transform(dataset, options = {}) {
      onlyOptions("transform()", options, ["yScores"]);
      const { yScores = false } = options;
      if (typeof yScores !== "boolean") throw new PatworksError("INVALID_OPTION", `yScores of transform() must be true or false; got ${shown(yScores)}.`);
      if (yScores && this.baseKind !== "pls") throw new PatworksError("UNSUPPORTED_MODEL", `yScores are for a rotated pls(); this one is of ${this.baseKind}().`);
      this._live();
      const relations = yScores ? this.base.plsInnerRelations(dataset, { yScoreMode: "projection" }) : null;
      const out = await super.transform(dataset);
      if (!relations) return out;
      const { yScores: own } = await relations;
      return { ...out, yScores: numbers(engine().turnRows(numbers(own.flatMap((row) => Array.from(row))), this.rotation)) };
    }

    async latentDiagnostics() {
      throw regressorFailure("patworks:diagnostics:LatentPrefixUnsupported", `latentDiagnostics() follows a model from its first component to all of them, and turned components have no such order. Take diagnostics(), which is of the whole model${this.base.latentDiagnostics ? ", or latentDiagnostics() of the model before the rotation (model.base)" : ""}.`, "UNSUPPORTED_MODEL");
    }

    async plsInnerRelations() {
      throw regressorFailure("patworks:diagnostics:RotatedInnerRelations", "Inner relations follow one component after the other, and turned components have no such order: call plsInnerRelations() of the model before the rotation (.base).", "UNSUPPORTED_MODEL");
    }

    async fit() {
      throw regressorFailure("patworks:decomposition:RotatedRefit", "A rotated model is not fitted again: fit the pipeline it was made from, and turn that.", "UNSUPPORTED_MODEL");
    }

    describe() {
      return this.base.describe?.() ?? { steps: this.steps.map((step) => ({ ...step })) };
    }
  }
  const KINDS = { pls1: "pls", pcr: "pcr", plsda: "plsda" };

  /** The latent variables of a fitted pls(), pcr() or plsda() pipeline, by name. */
  async function latentFactors(base) {
    if (!base.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (base.modelType === "pcr") {
      const { model } = base;
      return { mean: model.xMean, scale: model.xScale, loadings: model.loadings, projection: model.loadings, scores: model.scores, explainedX: numbers(model.explainedVarianceRatio) };
    }
    const flat = base.modelType === "plsda" ? base.model.latentState() : await withExtrasModel(base, (model) => model.latentState());
    const [n, p, k] = flat;
    const take = reader(flat.subarray(3));
    const responses = base.classes?.length ?? base.responseNames?.length ?? 1;
    const [weights, projection, loadings, yLoadings, scores, explainedX, explainedY, mean, scale] = [p * k, p * k, p * k, responses * k, n * k, k, k, p, p].map(take);
    return { mean, scale, loadings, projection, scores, weights, yLoadings, explainedX, explainedY };
  }

  /** What a value that is no model to turn is, in words. */
  function wordsOf(value) {
    if (value instanceof FittedSparsePca) return "a sparse PCA, whose zeros a rotation would fill";
    if (value instanceof FittedKernelPca) return "a kernel PCA, which has no loadings";
    if (value instanceof FittedRotatedPredictor) return "a rotated predictor: turn the pipeline it was made from (.base)";
    if (value instanceof FittedSteps) return "fitted preprocessing steps (a PCA among them is not turned there: use pw.rotatedPca() as the step in its place)";
    if (value instanceof FittedPipeline || value?.modelType) return `a fitted pipeline that ends with ${value.modelType === "pls1" ? "pls" : value.modelType}()`;
    return value?.constructor?.name && ![Object, Array].includes(value.constructor) ? `a ${value.constructor.name}` : shown(value);
  }
  /** A pipeline or a model before its fit: it has one. */
  const unfitted = (value) => typeof value?.fit === "function" && !(value instanceof FittedProjection);

  /** A fitted pipeline of the engine's linear models, of one response or several, or of its classifiers. */
  const hasComponents = (value) => value instanceof FittedPipeline || value instanceof FittedClassifier || Boolean(severalPart.now?.isFitted(value));

  /** The components of a fitted pls(), pcr() or plsda() pipeline; anything else is refused. */
  function factorsOf(base, what) {
    refusePromise(base, what);
    if (unfitted(base)) throw regressorFailure("patworks:estimator:NotFitted", `${what} needs a fitted model: fit it first, as in await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(dataset).`, "NOT_FITTED");
    if (hasComponents(base) && KINDS[base.modelType]) return base.components;
    throw regressorFailure("patworks:decomposition:RotationModel", base?.modelType === "mlr" ? `${what} turns the components of a model, and mlr() has none: it regresses on the variables themselves.` : `${what} takes a fitted pls(), pcr() or plsda() pipeline; got ${wordsOf(base)}.`, "UNSUPPORTED_MODEL");
  }

  function turnedPredictor(base, factors, rotation, information) {
    const model = call("FIT_FAILED", null, () => engine().LatentModel.turned(factors.mean, factors.scale, factors.loadings, factors.projection, factors.scores, rotation));
    return new FittedRotatedPredictor(base, model, factors, rotation, information);
  }

  // ------------------------------------------------------------ sparse PCA

  /** A sparse PCA: `loadings` with zeros, and beside the numbers all have, `l1Bound` of each component, `nonzeroLoadings`, `algorithmScores` (as the search left them) and how it went: numIterations, converged, terminationReason, objectiveHistory. */
  class FittedSparsePca extends FittedProjection {
    constructor(step, model, dataset) {
      super(model, placeOf(dataset));
      this.names = named("sparsepc", this.numComponents);
      this.steps = [step];
      this.explainedVarianceRatio = numbers(model.ratio());
      this.algorithmScores = numbers(model.searchScores());
      this.objectiveHistory = numbers(model.searchHistory());
      Object.assign(this, JSON.parse(model.searchDetails()));
      this.warnings = slowSearch(this);
    }

    describe() {
      return { ...this.steps[0] };
    }
  }
  const sparseFit = (o, { X, rows, cols }) => {
    const bounds = o.l1Bound === null ? [] : [o.l1Bound].flat();
    const start = o.initialLoadings ?? [];
    return engine().LatentModel.sparsePca(X, rows, cols, o.numComponents, numbers(bounds), o.algorithm, o.nonnegative, o.orthogonalScores, o.center, o.scale, numbers(start.flat()), start.length, o.tolerance, o.maxIterations);
  };
  const slowSearch = ({ converged, terminationReason }) =>
    converged ? [] : [terminationReason === "iteration-limit" ? "The search for sparse loadings had not settled at maxIterations and was kept as it was then: raise maxIterations." : 'The "als" search stopped at a step that would have made the fit worse, and kept the loadings before it: compare with algorithm: "deflation".'];

  // ------------------------------------------------------------ kernel PCA

  /** A kernel PCA: `scores` of the calibration rows (rows x components), `eigenvalues`, `explainedVarianceRatio` (of the variance the kernel sees), `kernelScale`, and `dualCoefficients` (rows x components). It has no loadings and no way back to spectra. */
  class FittedKernelPca {
    #model;
    constructor(step, model, dataset) {
      this.#model = model;
      const take = reader(model.numbers());
      const [scale, n, p, k] = take(4);
      this.steps = [step];
      this.numComponents = k;
      this.numSamples = n;
      this.names = named("kpca", k);
      const { ids, axis, axisUnit } = dataset;
      this.axis = axis.slice();
      this.axisUnit = axisUnit;
      this.trainIds = ids.slice();
      this.kernelScale = scale;
      this.mean = take(p);
      this.scale = take(p);
      this.eigenvalues = take(k);
      this.explainedVarianceRatio = take(k);
      this.scores = take(n * k);
      this.dualCoefficients = take(n * k);
    }

    /** The scores of the rows of `dataset`: { ids, scores (rows x columns, row-major), columns, names }. */
    async transform(dataset, options = {}) {
      onlyOptions("transform()", options, []);
      if (!this.#model) throw new PatworksError("STALE_HANDLE", "This fitted model was disposed.");
      checkDataset(dataset, "transform()");
      if (!sameAxis(dataset.axis, this.axis)) throw new PatworksError("AXIS_MISMATCH", "These data are not on the model's axis.");
      requireFiniteSpectra(dataset, "transform()");
      const scores = numbers(call("PREDICT_FAILED", dataset, () => this.#model.transform(dataset.X, dataset.rows)));
      return { ids: dataset.ids.slice(), scores, columns: this.numComponents, names: this.names.slice() };
    }

    describe() {
      return { ...this.steps[0] };
    }

    /** Release the engine's copy of the model. */
    dispose() {
      this.#model?.free();
      this.#model = null;
    }
  }
  const kernelFit = (o, { X, rows, cols }) => engine().KernelPcaModel.fit(X, rows, cols, o.numComponents, o.kernel, o.kernelScale === "auto" ? NaN : o.kernelScale, o.degree, o.offset, o.scale);

  return {
    codes,

    steps: {
      RotatedPCA: stepOf(ofFit, "rotatedpc", (fitted, step) => {
        const { rotated: loadings, rotation, information } = readRotation(fitted.rotation(), step);
        return { details: { loadings, rotation, explainedVarianceRatio: numbers(fitted.ratio()), information }, warnings: slowRotation(information), fitted: (data) => new FittedRotatedPca(step, fitted, placeOf(data), rotation, information) };
      }),
      SparsePCA: stepOf(sparseFit, "sparsepc", (fitted, step) => {
        const found = JSON.parse(fitted.searchDetails());
        const [, p, k] = fitted.shape();
        return { details: { loadings: numbers(fitted.numbers().subarray(2 * p, 2 * p + p * k)), explainedVarianceRatio: numbers(fitted.ratio()), ...found }, warnings: slowSearch(found), fitted: (data) => new FittedSparsePca(step, fitted, data) };
      }),
      KernelPCA: stepOf(kernelFit, "kpca", (fitted, step) => {
        const take = reader(fitted.numbers());
        const [kernelScale, , p] = take(4);
        take(2 * p);
        return { details: { kernelScale, eigenvalues: take(step.numComponents), explainedVarianceRatio: take(step.numComponents) } };
      }),
    },

    async orthomax(given, options = {}) {
      const o = rotationOptions("orthomax()", options);
      const what = "orthomax()";
      if (given instanceof FittedPca || given instanceof FittedRotatedPca) {
        const k = componentsOf(given, what);
        const { loadings, scores } = given;
        const { rotation, columns, history, information } = turn(loadings, loadings.length / k, k, o, scores);
        const step = { op: "RotatedPCA", version: 1, numComponents: k, ...o };
        return { rotated: turnedPca(given, rotation, information, step), rotation, columns, history, information };
      }
      if (hasComponents(given)) {
        const k = factorsOf(given, what);
        const factors = await latentFactors(given);
        const { rotation, columns, history, information } = turn(factors.loadings, factors.loadings.length / k, k, o, factors.scores);
        return { rotated: turnedPredictor(given, factors, rotation, information), rotation, columns, history, information };
      }
      refusePromise(given, what);
      if (given?.op === "PCA" || given?.op === "RotatedPCA") componentsOf(given, what);
      if (["SparsePCA", "KernelPCA"].includes(given?.op)) throw regressorFailure("patworks:decomposition:RotationModel", `orthomax() cannot turn ${given.op === "SparsePCA" ? "a sparse PCA, whose zeros a rotation would fill" : "a kernel PCA, which has no loadings"}; take pca() or rotatedPca().`, "UNSUPPORTED_MODEL");
      if (unfitted(given)) factorsOf(given, what);
      if (given instanceof Dataset) throw regressorFailure("patworks:decomposition:RotationModel", "orthomax() turns loadings, and this is a dataset: fit a PCA in turned components with await pw.rotatedPca({ numComponents: 3 }).fit(dataset), or give the loadings of a fitted model.", "UNSUPPORTED_MODEL");
      if (given instanceof FittedProjection || given instanceof FittedKernelPca || given instanceof FittedSteps || given?.modelType) {
        throw regressorFailure("patworks:decomposition:RotationModel", `orthomax() turns loadings, a fitted pca() or rotatedPca(), or a fitted pls(), pcr() or plsda() pipeline; got ${wordsOf(given)}.`, "UNSUPPORTED_MODEL");
      }
      const { X, rows, cols } = matrixInput(given, "The loadings of orthomax()");
      return turn(X, rows, cols, o);
    },

    async fitRotatedPca(step, dataset, options = {}) {
      return fitAlone("rotatedPca()", step, dataset, options, ofFit, (model) => {
        const { rotation, information } = readRotation(model.rotation(), step);
        return new FittedRotatedPca(step, model, placeOf(dataset), rotation, information);
      });
    },

    async rotatedFromPca(base, R, options = {}) {
      const information = informationOf("rotatedPca.fromPca()", options);
      const k = componentsOf(base, "rotatedPca.fromPca()");
      return turnedPca(base, rotationMatrix(R, k), information, { op: "RotatedPCA", version: 1, numComponents: k });
    },

    async rotatedPredictor(base, R, options = {}) {
      const information = informationOf("rotatedPredictor()", options);
      const rotation = rotationMatrix(R, factorsOf(base, "rotatedPredictor()"));
      return turnedPredictor(base, await latentFactors(base), rotation, information);
    },

    async fitSparsePca(step, dataset, options = {}) {
      return fitAlone("sparsePca()", step, dataset, options, sparseFit, (model) => new FittedSparsePca(step, model, dataset));
    },

    async fitKernelPca(step, dataset, options = {}) {
      return fitAlone("kernelPca()", step, dataset, options, kernelFit, (model) => new FittedKernelPca(step, model, dataset));
    },
  };
}
