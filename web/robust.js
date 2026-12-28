// The robust models. Robust PCA (pw.robustPca()): the step of a pipeline and
// the model of its own. Robust PLS (pw.robustPls()): the model at the end of a
// pipeline, with what a fitted one can do beside predicting. patworks.js loads
// this file with the first fit; the engine (robust/ in the core, in the module
// of the later families) has the arithmetic. No DOM.

const METRICS = ["rmse", "mae", "bias", "sep", "syx", "r2", "slope", "intercept", "referenceSD", "rpd", "numSamples"];

/** Below this part of the range of all references, the samples that robust PLS rests on tell nothing of the rest. */
const NARROW = 0.2;

export function functions({
  Dataset, FittedRegressor, PatworksError, checkConfidence, checkDataset, componentCounts, engine, onlyOptions, regressorError, regressorFailure, regressorRows, requireFinite, requireFiniteSpectra, rowBlock, sameAxis, shown, trainingOrder,
}) {
  const codes = {
    "patworks:robust:TooManyComponents": "COMPONENTS_UNAVAILABLE",
    "patworks:robust:TooFewSamples": "TOO_FEW_ROWS",
    "patworks:diagnostics:InfluenceCalibrationOnly": "NOT_CALIBRATION",
    "patworks:diagnostics:InvalidComponent": "INVALID_OPTION",
  };
  const call = (code, dataset, run) => {
    try {
      return run();
    } catch (error) {
      throw regressorError(error, code, dataset, codes);
    }
  };

  /** What the engine makes of `rows` rows; of none it is no number at all (it could not tell how many variables they have). */
  const ofRows = (rows, run) => Float64Array.from(rows ? run() : []);

  const fitted = ({ numComponents, alpha, confidence, numTrials, seed, useMCD }, { X, rows, cols }) => engine().RobustPcaModel.fit(X, rows, cols, numComponents, alpha, confidence, numTrials, seed, useMCD);
  const namesOf = (count) => Array.from({ length: count }, (_, a) => `robpca${a}`);
  /** What a fit learned, its rows by their ids: the details of the step, and what the model's own properties are made of. */
  const learned = (model, ids) => {
    const { inliers, initial, refined, reweighted, ...rest } = JSON.parse(model.details());
    const said = (rows) => rows.map((i) => ids[i]);
    const inside = new Set(inliers);
    return { ...rest, outliers: ids.filter((_, i) => !inside.has(i)), hSubsets: { initial: said(initial), refined: said(refined), reweighted: said(reweighted) } };
  };

  const isList = (value) => Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));
  /** The rows of scores that an inverseTransform() got, checked: [the numbers row by row, their columns]. */
  const givenScores = (scores, columns, most, id) => {
    if (!isList(scores)) {
      throw new PatworksError("INVALID_OPTION", `inverseTransform() needs scores: a list of rows, or the numbers row by row with their number of columns${scores?.scores ? ". From what transform() gave, give its scores and its columns: inverseTransform(t.scores, t.columns)" : `; got ${shown(scores)}`}.`);
    }
    const nested = isList(scores[0]);
    const width = columns ?? (nested ? scores[0].length : most);
    const flat = nested ? Array.from(scores).flatMap((row) => (isList(row) ? Array.from(row) : [row])) : Array.from(scores);
    if (!(Number.isInteger(width) && width > 0 && width <= most) || flat.length % width || (nested && scores.some((row) => row?.length !== width))) {
      throw regressorFailure(id, `inverseTransform() needs rows of equally many scores, at most ${most} each; got ${flat.length} numbers in rows of ${shown(width)}.`, "SHAPE_MISMATCH");
    }
    if (!flat.every(Number.isFinite)) throw new PatworksError("NON_FINITE", "inverseTransform() needs scores that are finite numbers.");
    return [Float64Array.from(flat), width];
  };

  /** Matrices and columns one after the other: `take(count)` gives the next ones. */
  const reader = (all) => {
    let at = 0;
    return (count) => Float64Array.from(all.subarray(at, (at += count)));
  };

  /**
   * latentDiagnostics() of a robust model: Q and T² of every row with the first
   * 1, 2, ... components, with the percentiles of the reference rows as limits.
   * `rowsOf(dataset)` gives the numbers the model takes; `own` are its
   * calibration rows. The result is that of a pls() pipeline.
   */
  const alongComponents = (model, own, rowsOf, reference, options) => {
    onlyOptions("latentDiagnostics()", options, ["test", "validation", "components", "confidence"]);
    const { test, validation, components, confidence = 0.95 } = options;
    checkConfidence(confidence);
    const counts = Uint32Array.from(componentCounts("components", components));
    const of = (dataset) => ({ X: rowsOf(dataset), ids: dataset.ids }); // (rowsOf() refuses what is no dataset)
    const cohorts = [(reference ?? null) === null ? own : of(reference), ...[test, validation].map((d) => (d === undefined ? { ids: [], X: [] } : of(d)))];
    if (!cohorts[0].ids.length) throw new PatworksError("TOO_FEW_ROWS", "The reference rows of latentDiagnostics() set the limits: give at least one, or none at all for the calibration samples.");
    const X = new Float64Array(cohorts.reduce((sum, c) => sum + c.X.length, 0));
    cohorts.reduce((at, c) => (X.set(c.X, at), at + c.X.length), 0);
    const path = call("DIAGNOSTICS_FAILED", reference, () => model.latentDiagnostics(X, Uint32Array.from(cohorts, (c) => c.ids.length), counts, confidence));
    try {
      const { kind, componentLabel, stableComponents, ...found } = JSON.parse(path.text);
      const k = found.components.length;
      const take = reader(path.numbers);
      const [qLimit, t2Limit] = [take(k), take(k)];
      const [calibration, ...others] = cohorts.map(({ ids }) => {
        const [q, t2, t2Increment, scores] = Array.from({ length: 4 }, () => ids.map(() => take(k)));
        return { ids: ids.slice(), q, t2, t2Increment, scores };
      });
      return { kind, componentLabel, confidence, ...found, qLimit, t2Limit, stableComponents, calibration, test: test === undefined ? null : others[0], validation: validation === undefined ? null : others[1] };
    } finally {
      path.free();
    }
  };

  class FittedRobustPca {
    #model;
    #calibration;
    constructor(step, model, dataset) {
      this.#model = model;
      this.#calibration = { ids: dataset.ids.slice(), X: Float64Array.from(dataset.X) };
      this.steps = [step];
      const { loadings, mean, explainedVariance, scoreDistance, orthogonalDistance, ...rest } = learned(model, dataset.ids);
      this.numSamples = dataset.rows;
      this.numComponents = loadings[0].length;
      this.trainIds = dataset.ids.slice();
      this.axis = dataset.axis.slice();
      this.axisUnit = dataset.axisUnit;
      this.mean = Float64Array.from(mean);
      /** Variables x components, row-major. */
      this.loadings = Float64Array.from(loadings.flat());
      this.explainedVariance = Float64Array.from(explainedVariance);
      /** Of the calibration rows: rows x components (row-major), and their distances. */
      this.scores = Float64Array.from(model.scores);
      this.scoreDistance = Float64Array.from(scoreDistance);
      this.orthogonalDistance = Float64Array.from(orthogonalDistance);
      const outside = new Set(rest.outliers);
      this.inliers = dataset.ids.map((id) => !outside.has(id));
      Object.assign(this, rest);
    }

    #live() {
      if (!this.#model) throw new PatworksError("STALE_HANDLE", "This fitted robust PCA was disposed.");
      return this.#model;
    }

    #rows(dataset, what) {
      this.#live();
      checkDataset(dataset, what);
      if (!sameAxis(dataset.axis, this.axis)) throw new PatworksError("AXIS_MISMATCH", "These data are not on the model's axis.");
      requireFiniteSpectra(dataset, what);
      return dataset.X;
    }

    /** The scores of the rows of `dataset`: { ids, scores (rows x columns, row-major), columns, names }. */
    async transform(dataset) {
      const X = this.#rows(dataset, "transform()");
      const scores = ofRows(dataset.rows, () => call("PREDICT_FAILED", dataset, () => this.#live().transform(X, dataset.rows)));
      return { ids: dataset.ids.slice(), scores, columns: this.numComponents, names: namesOf(this.numComponents) };
    }

    /** Spectra from scores, { X, rows, cols, axis }: a list of rows, or the numbers row by row with their `columns` (all components when left out). Fewer columns than components: from the first ones. */
    async inverseTransform(scores, columns) {
      const [flat, width] = givenScores(scores, columns, this.numComponents, "patworks:decomposition:ScoreSize");
      const X = Float64Array.from(call("PREDICT_FAILED", null, () => this.#live().inverseTransform(flat, width)));
      return { X, rows: flat.length / width, cols: this.axis.length, axis: this.axis.slice() };
    }

    /** The rows of `dataset` as the model describes them: a dataset. */
    async reconstruct(dataset) {
      const X = this.#rows(dataset, "reconstruct()");
      const model = this.#live();
      return new Dataset({ ...dataset, X: ofRows(dataset.rows, () => call("PREDICT_FAILED", dataset, () => model.inverseTransform(model.transform(X, dataset.rows), this.numComponents))) });
    }

    /**
     * How far rows are from the model: { ids, scoreDistance, orthogonalDistance,
     * scoreCutoff, orthogonalCutoff, inliers, scores, reconstruction,
     * residuals, columns } (matrices row-major). A row is an inlier within
     * both limits; each is judged by itself.
     */
    async diagnostics(dataset) {
      const X = this.#rows(dataset, "diagnostics()");
      const all = ofRows(dataset.rows, () => call("DIAGNOSTICS_FAILED", dataset, () => this.#live().diagnostics(X, dataset.rows)));
      const [n, k, p] = [dataset.rows, this.numComponents, this.axis.length];
      const [scores, reconstruction, residuals, scoreDistance, orthogonalDistance, within] = [n * k, n * p, n * p, n, n, n].map(reader(all));
      const { scoreCutoff, orthogonalCutoff } = this;
      return { ids: dataset.ids.slice(), scoreDistance, orthogonalDistance, scoreCutoff, orthogonalCutoff, inliers: Array.from(within, Boolean), scores, reconstruction, residuals, columns: k };
    }

    /**
     * Q and T² with the first 1, 2, ... components, as latentDiagnostics() of
     * a pls() pipeline gives them: { kind, componentLabel, confidence,
     * components, validComponents, invalidReasons, qLimit, t2Limit,
     * stableComponents, calibration, test, validation }. The limits are the
     * `confidence` percentiles of the `reference` rows (the calibration rows
     * when left out).
     */
    async latentDiagnostics(reference, options = {}) {
      return alongComponents(this.#live(), this.#calibration, (dataset) => this.#rows(dataset, "latentDiagnostics()"), reference, options);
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

  /** The rows of `dataset` as a fitted robustPls() pipeline takes them, for `what`. */
  const rowsFor = (fitted, dataset, what) => {
    checkDataset(dataset, `The data of ${what}`);
    return regressorRows(fitted, dataset);
  };

  /** What a robustPls() pipeline is after its fit. */
  class FittedRobustPls extends FittedRegressor {
    #calibration;
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      this.#calibration = { ids: dataset.ids.slice(), X: Float64Array.from(prepared.X) };
      const { inliers, reweighted, responseDistance, ...details } = this.details;
      const mask = (rows) => {
        const inside = new Set(rows);
        return dataset.ids.map((_, i) => inside.has(i));
      };
      /** Of the calibration samples, in their order: within the limits of the orthogonal and the response distance; used in the final regression. */
      this.inliers = mask(inliers);
      this.trainingWeights = Float64Array.from(mask(reweighted), Number);
      /** The ids of the others. */
      this.outliers = dataset.ids.filter((_, i) => !this.inliers[i]);
      // (JSON has no infinity: the distance of a wrong value from an exact fit.)
      this.details = Object.freeze({ ...details, responseDistance: responseDistance.map((d) => d ?? Infinity) });
      const { numComponents, alpha } = steps[steps.length - 1];
      const { numComponentsFitted } = details;
      if (numComponentsFitted < numComponents) this.warnings.push(`Only ${numComponentsFitted} of ${numComponents} components were fitted: they explain all covariance between spectra and response.`);
      const used = dataset.y.filter((_, i) => this.trainingWeights[i]);
      const rangeOf = (values) => values.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
      const [low, high] = rangeOf(used);
      const [lowest, highest] = rangeOf(dataset.y);
      const past = (i) => Math.max(low - dataset.y[i], dataset.y[i] - high);
      const outside = [...dataset.ids.keys()].filter((i) => past(i) > 0).sort((a, b) => past(b) - past(a)).map((i) => dataset.ids[i]); // (the farthest first)
      const beyond = outside.length;
      // (A tenth of the samples; or fewer that lie far out, as spiked ones do beside many blanks. One reference typed ten times too large is no different by its number.)
      const far = high - low < NARROW * (highest - lowest);
      if (beyond >= Math.max(3, dataset.rows / 10) || far) this.warnings.push(`${beyond} of ${dataset.rows} calibration samples ${beyond === 1 ? "has a reference value" : "have reference values"} outside ${Number(low.toPrecision(6))} to ${Number(high.toPrecision(6))}, the range of the samples that the final regression rests on. Check ${beyond === 1 ? "it" : "them"} first (${outside.slice(0, 5).join(", ")}${beyond > 5 ? ", …" : ""}): a wrong value is rightly left out. If ${beyond === 1 ? "it is" : "they are"} right, the model leaves out an end of the range and may predict badly there: compare with pls() by cross-validation.`);
      if (alpha < 1 && this.outliers.length > dataset.rows / 4) this.warnings.push(`${this.outliers.length} of ${dataset.rows} calibration samples lie outside the limits. With few samples, or many components for them, the limits are too narrow for good samples too: compare with alpha 1 and with fewer components.`);
    }

    /** The scores of `dataset`: { ids, scores (rows x columns, row-major), columns, names }. */
    async transform(dataset) {
      const X = rowsFor(this, dataset, "transform()");
      const columns = this.details.numComponentsFitted;
      const scores = ofRows(dataset.rows, () => call("PREDICT_FAILED", dataset, () => this.model.transform(X, dataset.rows)));
      return { ids: dataset.ids.slice(), scores, columns, names: Array.from({ length: columns }, (_, a) => `rsimpls${a}`) };
    }

    /** Spectra as the model takes them (after the pipeline's steps), from scores: as robustPca()'s inverseTransform(); { X, rows, cols }. */
    async inverseTransform(scores, columns) {
      if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted model was disposed.");
      const [flat, width] = givenScores(scores, columns, this.details.numComponentsFitted, "patworks:regression:ScoreSize");
      const X = Float64Array.from(call("PREDICT_FAILED", null, () => this.model.inverseTransform(flat, width)));
      return { X, rows: flat.length / width, cols: this.details.xMean.length };
    }

    /** The rows of `dataset` as the model describes them, after the pipeline's steps: { ids, X, rows, cols }. */
    async reconstruct(dataset) {
      const X = rowsFor(this, dataset, "reconstruct()");
      const back = ofRows(dataset.rows, () => call("PREDICT_FAILED", dataset, () => this.model.inverseTransform(this.model.transform(X, dataset.rows), this.details.numComponentsFitted)));
      return { ids: dataset.ids.slice(), X: back, rows: dataset.rows, cols: this.details.xMean.length };
    }

    /**
     * How far rows are from the model (RobustPLS.diagnostics): { ids,
     * predictions, scoreDistance, orthogonalDistance, scoreCutoff,
     * orthogonalCutoff, responseCutoff, predictorInliers (within the limits of
     * the first two), scores, reconstruction, residuals (of the spectra), columns,
     * response }. `response`: null without any reference value, else {
     * residuals, distance, inliers (within the limits of the orthogonal and
     * this distance), metrics }, with NaN, and null in `inliers`, for a row
     * that has none. Each row is judged by itself.
     */
    async diagnostics(dataset) {
      const X = rowsFor(this, dataset, "diagnostics()");
      const [n, k, p] = [dataset.rows, this.details.numComponentsFitted, this.details.xMean.length];
      const y = Float64Array.from(dataset.y, (v) => (Number.isFinite(v) ? v : NaN));
      const take = reader(ofRows(n, () => call("DIAGNOSTICS_FAILED", dataset, () => this.model.diagnostics(X, n, y))));
      const [scores, reconstruction, residuals, predictions, scoreDistance, orthogonalDistance, near] = [n * k, n * p, n * p, n, n, n, n].map(take);
      const { scoreCutoff, orthogonalCutoff, responseCutoff } = this.details;
      let response = null;
      if (y.some(Number.isFinite)) {
        const [rest, distance, within, metrics] = [n, n, n, METRICS.length].map(take);
        response = { residuals: rest, distance, inliers: Array.from(within, (v) => (Number.isNaN(v) ? null : Boolean(v))), metrics: Object.fromEntries(METRICS.map((name, at) => [name, metrics[at]])) };
      }
      return { ids: dataset.ids.slice(), predictions, scoreDistance, orthogonalDistance, scoreCutoff, orthogonalCutoff, responseCutoff, predictorInliers: Array.from(near, Boolean), scores, reconstruction, residuals, columns: k, response };
    }

    /** R² of the predictions of `dataset` (RobustPLS.score). `sampleWeights`: one nonnegative weight for every row. */
    async score(dataset, options = {}) {
      onlyOptions("score()", options, ["sampleWeights"]);
      const X = rowsFor(this, dataset, "score()");
      requireFinite(dataset, { response: true });
      if (!dataset.rows) return NaN; // as of one row, and as pls() gives
      return call("DIAGNOSTICS_FAILED", dataset, () => engine().RobustPlsModel.score(dataset.y, this.model.predict(X, dataset.rows), Float64Array.from(options.sampleWeights ?? [])));
    }

    /**
     * One row for every row of `dataset` (patworks.diagnostics.
     * sampleDiagnostics), as sampleDiagnostics() of a pls() pipeline gives
     * them, by the robust distances of Hubert and Vanden Branden (2003): t2
     * and q are the squared score and orthogonal distances, their limits the
     * squared limits at `confidence` (0.95), the same for calibration and
     * other rows. Leverage, studentized residual and Cook's distance are of
     * least squares and NaN here. In their place every row has scoreDistance,
     * orthogonalDistance and standardizedResidual (the residual in robust
     * residual SDs), and `limits` has theirs. The archetype is that of the
     * outlier maps: "inlier", "good-leverage", "spectral-residual",
     * "vertical-outlier" (a wrong reference value) or "bad-leverage". Training
     * rows (default: role "calibration"; `trainingRows`: ids) must be the
     * model's own calibration rows in order (NOT_CALIBRATION otherwise).
     */
    async sampleDiagnostics(dataset, options = {}) {
      onlyOptions("sampleDiagnostics()", options, ["confidence", "trainingRows"]);
      const { confidence = 0.95, trainingRows } = options;
      checkConfidence(confidence);
      checkDataset(dataset, "The data of sampleDiagnostics()");
      requireFinite(dataset); // (takes no gaps, whatever fills them)
      const X = regressorRows(this, dataset);
      const { training, order, n } = trainingOrder(dataset, trainingRows);
      const [train, others] = [order.slice(0, n), order.slice(n)];
      const bad = train.filter((i) => !Number.isFinite(dataset.y[i])).map((i) => dataset.ids[i]);
      if (bad.length) throw new PatworksError("NON_FINITE", `Every training row needs a finite reference value: ${bad.join(", ")}.`, { ids: bad });
      const p = this.details.xMean.length;
      const yOf = (rows) => Float64Array.from(rows, (i) => (Number.isFinite(dataset.y[i]) ? dataset.y[i] : NaN));
      const take = reader(call("DIAGNOSTICS_FAILED", dataset, () => this.model.sampleDiagnostics(rowBlock(X, p, train), yOf(train), rowBlock(X, p, others), yOf(others), confidence)));
      const names = engine().RobustPlsModel.archetypes().split(" ");
      const [scoreDistance, orthogonalDistance, standardizedResidual, t2, q] = take(5);
      const rows = new Array(dataset.rows);
      for (const i of order) {
        const [reference, predicted, residual, t2, q, reducedT2, reducedQ, scoreDistance, orthogonalDistance, standardizedResidual, place] = take(11);
        rows[i] = {
          position: i, id: dataset.ids[i], cohort: dataset.roles[i], training: training[i], reference, predicted, residual,
          leverage: NaN, studentizedResidual: NaN, t2, q, cooksDistance: NaN, reducedT2, reducedQ, normalizedCooksD: NaN, absStudentizedY: NaN,
          archetype: names[place], scoreDistance, orthogonalDistance, standardizedResidual,
        };
      }
      const { numComponentsFitted: components } = this.details;
      return {
        modelKind: "robustpls", method: "conditional", confidence,
        limits: { t2Calibration: t2, t2Prediction: t2, q, cooksDistance: NaN, studentized: NaN, numTraining: n, components, stableComponents: components, scoreDistance, orthogonalDistance, standardizedResidual },
        rows,
      };
    }

    /**
     * Q and T² of every row with the first 1, 2, ... components, as
     * latentDiagnostics() of a pls() pipeline gives them. T² is measured from
     * the robust centre of the scores by the leading part of their robust
     * covariance, which is not diagonal.
     */
    async latentDiagnostics(reference, options = {}) {
      if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted model was disposed.");
      return alongComponents(this.model, this.#calibration, (dataset) => rowsFor(this, dataset, "latentDiagnostics()"), reference, options);
    }
  }

  return {
    codes,
    steps: {
      RobustPCA: {
        fit: (step, input) => {
          const model = fitted(step, input);
          try {
            const { scoreDistance, orthogonalDistance, ...details } = learned(model, input.dataset.ids);
            return { transform: (X, rows) => ofRows(rows, () => model.transform(X, rows)), transformed: model.scores, names: namesOf(step.numComponents), details, free: () => model.free() };
          } catch (error) {
            model.free();
            throw error;
          }
        },
      },
    },

    models: {
      RobustPLS: {
        fit: ({ numComponents, robustComponents, alpha, confidence, numTrials, seed }, { X, y, rows, cols }) => engine().RobustPlsModel.fit(X, y, rows, cols, numComponents, robustComponents ?? 0, alpha, confidence, numTrials, seed),
        Fitted: FittedRobustPls,
      },
    },

    /** robustPca().fit(dataset). */
    async fitRobustPca(step, dataset) {
      checkDataset(dataset, "The data of robustPca().fit()");
      requireFiniteSpectra(dataset, "robustPca().fit()");
      const model = call("FIT_FAILED", dataset, () => fitted(step, dataset));
      return new FittedRobustPca(step, model, dataset);
    },
  };
}
