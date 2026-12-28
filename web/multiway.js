// Models of arrays with three or more dimensions (pw.parafac(), pw.tucker(),
// pw.npls()), and of a matrix with an error for every value (pw.mlpca()): the
// form in which a script gives such data, and what a fitted model can do.
// patworks.js loads this file with the first fit; the engine (parafac.rs,
// tucker.rs, npls.rs, mlpca.rs and tensor.rs, in the module of the later
// families) has the arithmetic. No DOM.
//
// An array is { data, shape, labels }: `data` a flat list of numbers in C
// order (the last index runs fastest), `shape` the sizes of its modes, and
// `labels`, which may be left out, one list per mode or null: sample names,
// wavelengths, times. Nested lists do too, without labels. Every array that a
// model gives has the same form and the same order of modes. The responses of
// npls() are such an array of two modes, samples x responses.

export function functions({ FittedRegressor, PatworksError, engine, engineCall, matrixInput, metricDefinition, onlyOptions, oneWeightsOption, regressorError, regressorFailure, regressorRows, resolveSplit, rowWeights, scoreResponse, shown, splitDesign, splitFoldIds, tensorInput }) {
  const CODES = {
    "patworks:multiway:TensorShape": "SHAPE_MISMATCH",
    "patworks:multiway:ShapeMismatch": "SHAPE_MISMATCH",
    "patworks:multiway:ScoreShape": "SHAPE_MISMATCH",
    "patworks:multiway:Ranks": "COMPONENTS_UNAVAILABLE",
    "patworks:multiway:DegenerateTensor": "COMPONENTS_UNAVAILABLE",
    "patworks:multiway:TensorNumerics": "NON_FINITE",
    "patworks:multiway:MemoryLimit": "INVALID_OPTION",
    "patworks:multiway:Responses": "SHAPE_MISMATCH",
    "patworks:missing:AllVariablesMissing": "ALL_MISSING",
    "patworks:multiway:MLPCAData": "NON_FINITE",
    "patworks:multiway:Uncertainties": "INVALID_OPTION",
    "patworks:multiway:MLPCARank": "COMPONENTS_UNAVAILABLE",
    "patworks:multiway:MLPCARange": "NON_FINITE",
    "patworks:multiway:Scores": "SHAPE_MISMATCH",
  };
  /** Run `make`; an error of the engine gets its code. */
  function call(failed, make) {
    try {
      return make();
    } catch (error) {
      throw regressorError(error, failed, null, CODES);
    }
  }

  /** The labels of every mode of an array of `shape`: a list of texts or of numbers, or null. */
  function labelsOf(given, shape, what) {
    if (given === undefined || given === null) return shape.map(() => null);
    if (!Array.isArray(given) || given.length !== shape.length) throw new PatworksError("SHAPE_MISMATCH", `${what}: labels must be a list with one entry per dimension of the array (${shape.length}), each a list of labels or null.`);
    return given.map((own, mode) => {
      if (own === null || own === undefined) return null;
      const list = Array.isArray(own) || ArrayBuffer.isView(own) ? Array.from(own) : null;
      if (!list || !(list.every((v) => typeof v === "string") || list.every(Number.isFinite))) throw new PatworksError("INVALID_OPTION", `${what}: the labels of mode ${mode + 1} must be a list of texts or of finite numbers, or null.`);
      if (list.length !== shape[mode]) throw new PatworksError("SHAPE_MISMATCH", `${what}: mode ${mode + 1} has ${shape[mode]} entries, but ${list.length} labels.`);
      return list;
    });
  }

  /** The place of the value at `index` of an array of `shape`, for a message: "2, 1, 5", counted from 1. */
  function placeOf(index, shape) {
    const place = shape.map(() => 0);
    for (let k = shape.length - 1, rest = index; k >= 0; k--) [place[k], rest] = [(rest % shape[k]) + 1, Math.floor(rest / shape[k])];
    return place.join(", ");
  }

  /** An array as a script gives it, checked: { data, shape, labels }. `gaps`: NaN may be in it; `filling`: what to say of NaN where it may not, or a function of the array for it; `id`: of the refusal. */
  function arrayOf(given, what, { gaps = false, filling = "", id = "patworks:multiway:TensorShape" } = {}) {
    const { data, shape } = tensorInput(given, what);
    const labels = labelsOf(given.labels, shape, what);
    const wrong = gaps ? (v) => v === Infinity || v === -Infinity : (v) => !Number.isFinite(v);
    const first = data.findIndex(wrong);
    if (first >= 0) {
      const missing = Number.isNaN(data[first]);
      throw regressorFailure(id, `${what}: ${data.filter(wrong).length} of the ${data.length} values are ${missing ? "missing (NaN) or infinite" : "not finite"}, the first at place ${placeOf(first, shape)} (counted from 1).${!missing ? "" : typeof filling === "function" ? filling({ shape }) : filling}`, "NON_FINITE");
    }
    return { data, shape, labels };
  }

  /** A matrix as a script gives it. What is no number in a list stays a gap, which the engine refuses: null, as JSON writes NaN, would be 0 in a typed array. */
  function matrixOf(given, what) {
    const own = (list) => (Array.isArray(list) ? list.map((v) => (typeof v === "number" ? v : NaN)) : list);
    return matrixInput(Array.isArray(given) ? given.map(own) : given && { X: own(given.X), rows: given.rows, cols: given.cols }, what);
  }

  const sizesOf = (t) => Float64Array.from(t.shape);
  /** The first difference of two lists of labels of one length; -1 where one is null, or they are of another length. */
  const firstOther = (own, other) => (own && other && own.length === other.length ? own.findIndex((label, k) => label !== other[k]) : -1);

  /** What a fitted model keeps of the array it was fitted on: its sizes, which mode the samples are, and the labels. */
  class ArrayForm {
    constructor(modeSizes, sampleMode, labels) {
      this.modeSizes = modeSizes;
      this.sample = sampleMode - 1;
      this.labels = modeSizes.map((_, mode) => labels[mode] ?? null);
      /** The names of the columns, of samples given as rows (featureShape). */
      this.columns = null;
    }

    /** The matrix of a mode, row-major: its entries x components. */
    factor(X, mode, rows = this.modeSizes[mode]) {
      return { X, rows, cols: X.length / rows, labels: this.labels[mode] };
    }

    /** An array of `count` samples (or components) with the features of the fit. */
    array(data, count, samples) {
      return { data, shape: this.modeSizes.map((n, mode) => (mode === this.sample ? count : n)), labels: this.labels.map((own, mode) => (mode === this.sample ? samples : own)) };
    }

    /** Refuse new samples whose other modes are not those of the fit by label, where both have labels. (The engine refuses other sizes.) */
    check(t, what) {
      this.labels.forEach((own, mode) => {
        const at = mode === this.sample ? -1 : firstOther(own, t.labels[mode]);
        if (at >= 0) throw new PatworksError("AXIS_MISMATCH", `${what}: entry ${at + 1} of mode ${mode + 1} is ${shown(t.labels[mode][at])}, but ${shown(own[at])} in the array the model was fitted on.`);
      });
    }

    /** The same of new samples given as rows, by the names of their columns. */
    checkRows(t, what) {
      const at = firstOther(this.columns, t.labels[1]);
      if (at >= 0) throw new PatworksError("AXIS_MISMATCH", `${what}: column ${at + 1} is ${shown(t.labels[1][at])}, but ${shown(this.columns[at])} in the rows the model was fitted on.`);
    }

    /** The sample names of an array, or null. */
    names(t) {
      return t.labels[this.sample] ?? null;
    }
  }

  /** The engine's part of every fitted model of an array, while it has one, and the form of its array. */
  const kept = new WeakMap();
  const formOf = (model) => kept.get(model).form;
  function engineOf(model) {
    const { handle } = kept.get(model);
    if (!handle) throw new PatworksError("STALE_HANDLE", `This fitted ${model.model} was disposed.`);
    return handle;
  }
  const COMPLETE = " New samples must be complete.";
  /** The places of the zeros in a list. */
  const zerosOf = (list) => Array.from(list.keys()).filter((k) => !list[k]);

  /**
   * What no sample has and a fit cannot fill, a warning each: the entries of a
   * mode without any value and, with `center`, single cells. The mean of such a
   * cell stays where the search starts, at the mean of all values: the scores
   * have the mean zero, so what the model puts there does not move it.
   */
  function neverSeen(data, { modeSizes, labels, sample }, center) {
    const seen = modeSizes.map((n) => new Uint8Array(n));
    const cells = new Uint8Array(data.length / modeSizes[sample]);
    data.forEach((v, index) => {
      if (Number.isNaN(v)) return;
      let [rest, cell, step] = [index, 0, 1];
      for (let mode = modeSizes.length - 1; mode >= 0; mode--) {
        const entry = rest % modeSizes[mode];
        rest = (rest - entry) / modeSizes[mode];
        seen[mode][entry] = 1;
        if (mode === sample) continue;
        cell += entry * step;
        step *= modeSizes[mode];
      }
      cells[cell] = 1;
    });
    /** The entry of every other mode at which the cell with this number stands. */
    const placeIn = (cell) => {
      const place = [];
      for (let mode = modeSizes.length - 1; mode >= 0; mode--) {
        if (mode === sample) continue;
        place.unshift({ mode, entry: cell % modeSizes[mode] });
        cell = Math.floor(cell / modeSizes[mode]);
      }
      return place;
    };
    const named = (mode, entry) => `entry ${entry + 1}${labels[mode] ? ` (${shown(labels[mode][entry])})` : ""}`;
    const warnings = seen.flatMap((own, mode) => {
      const empty = zerosOf(own);
      if (!empty.length) return [];
      const one = empty.length === 1;
      return [`Mode ${mode + 1} has ${one ? `no value at all at ${named(mode, empty[0])}` : `${empty.length} entries without any value, the first of them ${named(mode, empty[0])}`}. Nothing says what belongs there: what the model gives is left over from the start of the search. Leave ${one ? "it" : "them"} out of the array.`];
    });
    if (!center) return warnings;
    const places = zerosOf(cells).map(placeIn).filter((place) => place.every(({ mode, entry }) => seen[mode][entry]));
    if (places.length) {
      const one = places.length === 1;
      const first = places[0].map(({ mode, entry }) => `${named(mode, entry)} of mode ${mode + 1}`).join(", ");
      warnings.push(`${one ? `One cell has no value in any sample (${first})` : `${places.length} cells have no value in any sample, the first of them at ${first}`}. With center: true ${one ? "its mean" : "their mean"} is unknown and that of all values stands in for it, so what the model gives there is wrong, and so are the scores of new samples that have a value there. With center: false the model fills ${one ? "it" : "them"} from the other cells, as long as it has fewer components than the sizes of the modes allow.`);
    }
    return warnings;
  }

  /** What every fitted model of an array can do; a model of its own adds to it. */
  class ArrayModel {
    constructor(op, options, handle, form) {
      kept.set(this, { handle, form });
      this.model = op;
      Object.assign(this, options);
      this.modeSizes = form.modeSizes;
    }

    /** The array that scores stand for (as transform() gives them, or rows). */
    async inverseTransform(scores) {
      const { X, rows, cols } = matrixOf(scores, "inverseTransform()");
      const data = call("TRANSFORM_FAILED", () => engineOf(this).inverseTransform(X, rows, cols));
      return formOf(this).array(data, rows, scores.labels?.length === rows ? Array.from(scores.labels) : null);
    }

    /** The training array as the model describes it, or new samples by their scores. */
    async reconstruct(array) {
      return this.inverseTransform(array === undefined ? this.trainingScores : await this.transform(array));
    }

    dispose() {
      const own = kept.get(this);
      own.handle?.free();
      own.handle = null;
    }
  }

  class FittedArrayModel extends ArrayModel {
    constructor(op, options, handle, { data, labels }) {
      const { modeSizes, coreConsistency, ...ended } = JSON.parse(handle.details());
      const form = new ArrayForm(modeSizes, options.sampleMode, labels);
      super(op, options, handle, form);
      /**
       * One matrix per mode, row-major: its entries x components, with the
       * labels of the entries. In PARAFAC every profile has length one and a
       * positive largest entry, the samples' matrix has the size (the scores),
       * and the components stand by the size of their scores, largest first.
       */
      this.factors = modeSizes.map((_, mode) => form.factor(handle.factor(mode), mode));
      this.trainingScores = form.factor(handle.trainingScores(), form.sample);
      if (op === "Tucker") this.core = { data: handle.core(), shape: options.ranks.slice() };
      const { cols } = this.trainingScores;
      /** The pattern of each component over a sample, and the mean sample (zeros without center): arrays with the components, or one, in place of the samples. */
      this.featureBasis = form.array(handle.patterns(), cols, null);
      this.mean = form.array(handle.mean(), 1, null);
      this.objectiveHistory = handle.objectiveHistory();
      Object.assign(this, ended);
      if (coreConsistency !== undefined) this.coreConsistency = coreConsistency;
      this.missingIndices = handle.missingIndices();
      this.imputedValues = handle.imputedValues();
      this.numMissing = this.missingIndices.length;
      this.missingFraction = this.numMissing / data.length;
      /** What to know of the fit, in words. */
      this.warnings = this.numMissing ? neverSeen(data, form, options.center) : [];
      if (ended.terminationReason === "maximum-iterations") this.warnings.push(`The fit still improved after ${ended.numIterations} iteration${ended.numIterations === 1 ? "" : "s"}, the most that maxIterations allows; a larger one lets it go on.`);
    }

    #samples(array, what) {
      const t = arrayOf(array, what, { filling: COMPLETE });
      formOf(this).check(t, what);
      return t;
    }

    /** The scores (amounts) of new samples: { X, rows, cols, labels }, row-major samples x components. */
    async transform(array) {
      const t = this.#samples(array, "transform()");
      const X = call("TRANSFORM_FAILED", () => engineOf(this).transform(t.data, sizesOf(t)));
      const { cols } = this.trainingScores;
      return { X, rows: X.length / cols, cols, labels: formOf(this).names(t) };
    }

    /** The training array as the decomposition has it, or new samples by their scores. */
    async reconstruct(array) {
      if (array !== undefined) return super.reconstruct(array);
      const form = formOf(this);
      return form.array(engineOf(this).reconstruct(), this.modeSizes[form.sample], form.labels[form.sample]);
    }

    /** Of new samples: { scores, reconstruction, qResiduals (the sum of squared residuals of each), relativeReconstructionError (of all together), converged, terminationReason }. */
    async diagnostics(array) {
      const t = this.#samples(array, "diagnostics()");
      const all = call("TRANSFORM_FAILED", () => engineOf(this).diagnostics(t.data, sizesOf(t)));
      const { cols } = this.trainingScores;
      const rows = (all.length - 1 - t.data.length) / (1 + cols);
      const labels = formOf(this).names(t);
      const from = 1 + rows + rows * cols;
      return {
        scores: { X: all.slice(1 + rows, from), rows, cols, labels },
        reconstruction: formOf(this).array(all.slice(from), rows, labels),
        qResiduals: all.slice(1, 1 + rows),
        relativeReconstructionError: all[0],
        converged: this.converged,
        terminationReason: this.terminationReason,
      };
    }

    describe() {
      const { model, modeSizes, numComponents, ranks } = this;
      return { op: model, version: 1, ...(ranks ? { ranks } : { numComponents }), sampleMode: this.sampleMode, center: this.center, modeSizes };
    }
  }

  const FILLING = ' Set missingX: "em" to fill missing values during the fit.';
  /** fit(array) of a model: its options are checked. */
  const fitOf = (name, op, run) => async (options, array) => {
    const t = arrayOf(array, `${name}().fit()`, { gaps: options.missingX === "em", filling: FILLING });
    return new FittedArrayModel(op, options, call("FIT_FAILED", () => run(options, t)), t);
  };

  // ---------------------------------------------------------------- N-PLS

  /** The responses as a script gives them: a list with one number per sample, or an array of samples x responses. { data, rows, cols, ids, names }. */
  function responsesOf(given, what, n) {
    if (given === undefined || given === null) throw new PatworksError("INVALID_OPTION", `${what} needs the responses after the array: a list with one number per sample, or { data, shape: [samples, responses], labels }.`);
    const list = Array.isArray(given) || ArrayBuffer.isView(given) ? Array.from(given) : null;
    const input = list?.every((v) => typeof v === "number") ? { data: list, shape: [list.length, 1] } : given;
    const { data, shape, labels } = arrayOf(input, `The responses of ${what}`, { id: "patworks:multiway:Responses", filling: " Leave a sample without a reference value out of the array and of the responses." });
    if (shape.length > 2) throw regressorFailure("patworks:multiway:Responses", `The responses of ${what} are an array of ${shape.join(" x ")}; they need two dimensions, samples x responses.`, "SHAPE_MISMATCH");
    if (n > 1 && shape[0] === 1 && shape[1] === n) return { data, rows: n, cols: 1, ids: labels[1], names: labels[0] }; // (one response, in a row; 1 x 1 is one sample)
    return { data, rows: shape[0], cols: shape[1] ?? 1, ids: labels[0], names: labels[1] ?? null };
  }

  /** Whether an array has a sample in each row, for featureShape to say how to read it (as MATLAB counts dimensions). */
  const asRows = ({ featureShape }, { shape }) => Boolean(featureShape) && shape.slice(2).every((n) => n === 1);
  /** The names of the samples: those of the array, or else of the responses; where both have some they must agree. */
  function sameSamples(own, { ids }, what) {
    const k = firstOther(own, ids);
    if (k >= 0) throw new PatworksError("AXIS_MISMATCH", `${what}: sample ${k + 1} is ${shown(own[k])} in the array and ${shown(ids[k])} in the responses.`);
    return own ?? ids;
  }
  /** How to fill the gaps of an array, or of rows that featureShape makes one of: parafac() needs its shape. */
  const fillFirst = (options) => (t) => {
    const whole = asRows(options, t) ? `the same data with shape: [${[t.shape[0], ...options.featureShape.slice().reverse()].join(", ")}]` : "the array";
    return ` Fill the gaps, and only them: fit pw.parafac({ numComponents, missingX: "em" }) to ${whole} and put its imputedValues[k] at place missingIndices[k] of data. Its reconstruct() would replace the measured values too. In a cross-validation the filled values know the samples left out, so its error can come out too low.`;
  };
  /** What a fit or a cross-validation is given, checked: the array, which of its modes the samples are, the responses and the names of the samples. */
  function trainingData(options, array, Y, what) {
    const t = arrayOf(array, what, { filling: fillFirst(options) });
    const sample = asRows(options, t) ? 0 : options.sampleMode - 1;
    const y = responsesOf(Y, what, t.shape[sample] ?? 1);
    return { t, sample, y, ids: sameSamples(t.labels[sample] ?? null, y, what) };
  }

  const nplsFit = (o, t, y) =>
    engine().NplsModel.fit(t.data, sizesOf(t), y.data, y.rows, y.cols, o.numComponents, o.sampleMode, o.center, Float64Array.from(o.featureShape ?? []), o.seed, o.maxIterations, o.tolerance, o.maxBytes);

  /** What a fit that ended early, or did not settle, has to say. */
  function nplsWarnings({ numComponents, maxIterations }, { numComponentsFitted, terminationReason }) {
    const only = `Only ${numComponentsFitted} of ${numComponents} component${numComponents === 1 ? "" : "s"} could be fitted`;
    const said = {
      "no-response-variation": "The responses are constant, so no component was fitted: the model predicts their mean.",
      "no-predictive-covariance": `${only}: what is left of the responses has nothing to do with the array.`,
      "response-residual-tolerance": `${only}: with ${numComponentsFitted === 1 ? "it" : "them"} nothing is left of the responses.`,
      "dependent-scores": `${only}: the next one would repeat what ${numComponentsFitted === 1 ? "it says" : "they say"}.`,
      "iteration-limit": `A component still changed after ${maxIterations} iteration${maxIterations === 1 ? "" : "s"}, the most that maxIterations allows; a larger one lets it go on.`,
    }[terminationReason];
    return said ? [said] : [];
  }

  const METRICS = ["rmse", "mae", "bias", "sep", "syx", "r2", "slope", "intercept", "referenceSD", "rpd"];
  const meanOf = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
  const responseNames = ({ names, cols }) => names?.slice() ?? Array.from({ length: cols }, (_, j) => (cols === 1 ? "y" : `y${j + 1}`));

  class FittedNpls extends ArrayModel {
    /** The names of the responses as the fit was given them, or null. */
    #given;
    constructor(options, handle, { t, y, ids }) {
      const { modeSizes, weights, yLoadings, scoreCoefficients, yMean, ...ended } = JSON.parse(handle.details());
      // Samples given as rows have names of their columns, not of the modes that featureShape makes of them, unless one mode has them all.
      const rows = asRows(options, t);
      const form = new ArrayForm(modeSizes, options.sampleMode, rows ? modeSizes.map((n) => (n === t.shape[1] ? t.labels[1] : null)) : t.labels);
      if (rows) form.columns = t.labels[1] ?? null;
      super("NPLS", options, handle, form);
      form.labels[form.sample] = ids;
      const cols = ended.numComponentsFitted;
      const table = (rows, labels, width = cols) => ({ X: Float64Array.from(rows.flat()), rows: rows.length, cols: width, labels });
      /** The names of the responses. */
      this.responseNames = responseNames(y);
      this.#given = y.names;
      this.trainingScores = { X: handle.trainingScores(), rows: modeSizes[form.sample], cols, labels: ids };
      /** One matrix per mode, row-major: its entries x components. That of the samples has the scores, the others the weights, each of length one. */
      this.factors = modeSizes.map((_, mode) => (mode === form.sample ? this.trainingScores : table(weights[mode - (mode > form.sample)], form.labels[mode])));
      /** The weight of every value of a sample in each score: an array with the components in place of the samples. */
      this.featureWeights = form.array(handle.featureWeights(), cols, null);
      /** The least-squares core of these factors (Bro, Smilde and de Jong 2001). */
      this.core = { data: handle.core(), shape: modeSizes.map(() => cols) };
      this.mean = form.array(handle.mean(), 1, null);
      this.yMean = Float64Array.from(yMean);
      this.yLoadings = table(yLoadings, this.responseNames);
      /** The regression of the responses on the scores: components x responses. */
      this.scoreCoefficients = table(scoreCoefficients, null, y.cols);
      Object.assign(this, ended);
      this.warnings = nplsWarnings(options, ended);
    }

    /** New samples, as an array or, with featureShape, as rows: the array, how many there are and their names. */
    #samples(array, what) {
      const t = arrayOf(array, what, { filling: COMPLETE });
      const form = formOf(this);
      const size = this.modeSizes.reduce((product, n, mode) => (mode === form.sample ? product : product * n), 1);
      if (asRows(this, t) && (t.shape[1] ?? 1) === size) {
        form.checkRows(t, what);
        return { t, count: t.shape[0], names: t.labels[0] };
      }
      form.check(t, what);
      return { t, count: t.shape[form.sample] ?? 1, names: form.names(t) };
    }

    /** The reference values of `count` new samples: their names must be those of the fit, in its order, where both have some. */
    #references(Y, what, count) {
      const y = responsesOf(Y, what, count);
      const at = firstOther(this.#given, y.names);
      if (at >= 0) throw new PatworksError("AXIS_MISMATCH", `${what}: response ${at + 1} is ${shown(y.names[at])}, but ${shown(this.#given[at])} in the fit. Give the reference values the responses of the fit, in its order.`);
      return y;
    }

    #responses(data, count, names) {
      return { data, shape: [count, this.numResponses], labels: [names, this.responseNames.slice()] };
    }

    /** The responses of new samples: { data, shape: [samples, responses], labels }. */
    async predict(array) {
      const { t, count, names } = this.#samples(array, "predict()");
      return this.#responses(call("PREDICT_FAILED", () => engineOf(this).predictArray(t.data, sizesOf(t))), count, names);
    }

    /** The scores of new samples: { X, rows, cols, labels }, row-major samples x components. */
    async transform(array) {
      const { t, count, names } = this.#samples(array, "transform()");
      const X = call("TRANSFORM_FAILED", () => engineOf(this).transformArray(t.data, sizesOf(t)));
      return { X, rows: count, cols: this.numComponentsFitted, labels: names };
    }

    /**
     * Of new samples: { scores, predictions, reconstruction, qResiduals (the
     * sum of squared residuals of each, in the array) }; with their reference
     * values also `residuals` (reference less prediction) and `perResponse`:
     * [{ response, rmse, mae, bias, sep, syx, r2, slope, intercept,
     * referenceSD, rpd }].
     */
    async diagnostics(array, Y) {
      const { t, count, names: own } = this.#samples(array, "diagnostics()");
      const y = Y === undefined || Y === null ? null : this.#references(Y, "diagnostics()", count);
      const names = y ? sameSamples(own, y, "diagnostics()") : own;
      const all = call("DIAGNOSTICS_FAILED", () => engineOf(this).diagnostics(t.data, sizesOf(t), y?.data ?? new Float64Array(0), y?.rows ?? 0));
      const cols = this.numComponentsFitted;
      const values = count * this.numResponses;
      let at = 0;
      const take = (length) => all.slice(at, (at += length));
      const qResiduals = take(count);
      const scores = { X: take(count * cols), rows: count, cols, labels: names };
      const predictions = this.#responses(take(values), count, names);
      const out = { scores, predictions, reconstruction: formOf(this).array(take(t.data.length), count, names), qResiduals };
      if (y) {
        out.residuals = this.#responses(take(values), count, names);
        out.perResponse = this.responseNames.map((response) => ({ response, ...Object.fromEntries(METRICS.map((key) => [key, all[at++]])) }));
      }
      return out;
    }

    /** R² of samples with reference values: the mean over the responses. `weights`: how much each sample counts. */
    async score(array, Y, options = {}) {
      if (Y === undefined || Y === null) throw regressorFailure("patworks:estimator:MissingResponses", "score() needs the reference values of the samples after the array.", "INVALID_OPTION");
      onlyOptions("score()", options, ["weights", "sampleWeights"]);
      const { count, names } = this.#samples(array, "score()");
      const weights = rowWeights(oneWeightsOption(options).weights, count);
      const y = this.#references(Y, "score()", count);
      sameSamples(names, y, "score()");
      if (y.rows !== count || y.cols !== this.numResponses) throw regressorFailure("patworks:multiway:Responses", `score(): the model gives ${count} x ${this.numResponses} predictions, and the reference values are ${y.rows} x ${y.cols}.`, "SHAPE_MISMATCH");
      const { data } = await this.predict(array);
      const column = (values, j) => Float64Array.from({ length: count }, (_, i) => values[i * this.numResponses + j]);
      return meanOf(this.responseNames.map((_, j) => scoreResponse(column(y.data, j), column(data, j), weights).r2));
    }

    describe() {
      const { model, numComponents, sampleMode, center, featureShape, modeSizes, numResponses } = this;
      return { op: model, version: 1, numComponents, sampleMode, center, ...(featureShape ? { featureShape } : {}), modeSizes, numResponses };
    }
  }

  /** Samples `rows` of an array, in that order. */
  function samplesAt({ data, shape }, sample, rows) {
    const inner = shape.slice(sample + 1).reduce((a, b) => a * b, 1);
    const block = inner * shape[sample];
    const out = new Float64Array((data.length / shape[sample]) * rows.length);
    let at = 0;
    for (let start = 0; start < data.length; start += block) {
      for (const row of rows) {
        out.set(data.subarray(start + row * inner, start + (row + 1) * inner), at);
        at += inner;
      }
    }
    return { data: out, shape: shape.map((n, mode) => (mode === sample ? rows.length : n)) };
  }

  /**
   * npls().crossValidate(array, Y, { method, folds, blockSize, seed; or
   * foldIds; or splits (makeSplits() or a list of { trainIndices,
   * testIndices }); scoring, aggregation, weights }): what a model fitted on
   * the other samples predicts of each sample held out, and what it scores.
   */
  async function nplsCrossValidate(o, array, Y, options) {
    const what = "npls().crossValidate()";
    onlyOptions(what, options ?? {}, ["method", "folds", "blockSize", "seed", "foldIds", "splits", "scoring", "aggregation", "weights", "sampleWeights"]);
    const { scoring = "auto", aggregation: how = "auto", weights: given, splits, ...asked } = oneWeightsOption(options ?? {});
    if (typeof scoring !== "string") throw new PatworksError("INVALID_OPTION", `scoring of ${what} must be the name of a metric, such as "rmse" or "r2"; for another score use the predictions and foldIds of its result.`);
    const metric = metricDefinition(/^auto$/i.test(scoring) ? "rmse" : scoring);
    if (metric.task !== "regression") throw new PatworksError("INVALID_OPTION", `Scoring ${metric.name} is for classes; ${what} predicts numbers.`);
    if (!["auto", "pooled", "mean-fold"].includes(how)) throw new PatworksError("INVALID_OPTION", `aggregation of ${what} must be "auto", "pooled" or "mean-fold"; got ${shown(how)}.`);
    const aggregation = how === "mean-fold" ? how : "pooled";
    if (asked.method === "groups") throw new PatworksError("INVALID_SPLIT", `${what} has no groups to read: give { splits: await pw.makeSplits(n, { method: "group", groups }) }, with a label per sample in groups.`);
    const { t, sample, y, ids } = trainingData(o, array, Y, what);
    const n = t.shape[sample] ?? 1;
    if (y.rows !== n) throw regressorFailure("patworks:multiway:Responses", `${what}: the array has ${n} samples, and there are ${y.rows} rows of responses.`, "SHAPE_MISMATCH");
    const weights = rowWeights(given, n);
    const design = splits === undefined ? null : splitDesign(splits, n);
    const own = Object.keys(asked).find((key) => asked[key] !== undefined);
    if (design && own) throw regressorFailure("patworks:modelSelection:AmbiguousSplits", `Give ${what} splits or ${own}, not both.`, "INVALID_SPLIT");
    const split = design && !design.foldIds ? { method: "splits" } : resolveSplit(n, design ? { foldIds: design.foldIds } : asked);
    const foldIds = split.method === "splits" ? null : splitFoldIds({ rows: n }, split, []);
    const parts = design?.splits ?? [];
    if (!design) {
      foldIds.forEach((fold, i) => (parts[fold] ??= { trainIndices: [], testIndices: [] }).testIndices.push(i));
      parts.forEach((part, fold) => foldIds.forEach((own, i) => own !== fold && part.trainIndices.push(i)));
    }

    const q = y.cols;
    const names = responseNames(y);
    const picked = (rows) => Float64Array.from(rows.flatMap((i) => Array.from(y.data.subarray(i * q, (i + 1) * q))));
    const column = (values, j) => Float64Array.from({ length: values.length / q }, (_, i) => values[i * q + j]);
    const numComponentsFitted = [];
    const warnings = [];
    const heldOut = parts.map(({ trainIndices, testIndices }, k) => {
      const which = `${split.method === "splits" ? "Split" : "Fold"} ${k + 1} of ${parts.length}`;
      let model = null;
      try {
        model = call("FIT_FAILED", () => nplsFit(o, samplesAt(t, sample, trainIndices), { data: picked(trainIndices), rows: trainIndices.length, cols: q }));
        const test = samplesAt(t, sample, testIndices);
        const ended = JSON.parse(model.details());
        numComponentsFitted.push(ended.numComponentsFitted);
        nplsWarnings(o, ended).forEach((text) => warnings.push(`${which}: ${text}`));
        return call("PREDICT_FAILED", () => model.predictArray(test.data, sizesOf(test)));
      } catch (error) {
        throw new PatworksError(error.code ?? "FIT_FAILED", `${which}: ${error.message}`, error.details);
      } finally {
        model?.free();
      }
    });

    /** Every metric of each response, of the samples `rows` as `data` predicts them; null without a sample that counts. */
    const scoresOf = (rows, data) => {
      const w = weights && Float64Array.from(rows, (i) => weights[i]);
      if (w && !w.some((v) => v > 0)) return null;
      const truth = picked(rows);
      return names.map((_, j) => scoreResponse(column(truth, j), column(data, j), w));
    };
    const scoreOf = (scores) => (scores ? meanOf(scores.map((s) => s[metric.name])) : NaN);
    const foldScores = parts.map(({ testIndices }, k) => scoreOf(scoresOf(testIndices, heldOut[k])));
    const order = parts.flatMap(({ testIndices }) => testIndices);
    const pooled = new Float64Array(order.length * q);
    heldOut.reduce((at, values) => (pooled.set(values, at), at + values.length), 0);
    const all = scoresOf(order, pooled);
    const pooledScore = scoreOf(all);
    const meanScore = meanOf(foldScores);
    const score = aggregation === "pooled" ? pooledScore : meanScore;
    if (!Number.isFinite(score)) throw regressorFailure("patworks:modelSelection:InvalidScore", `The ${metric.name} of this cross-validation is not a finite number (${score})${aggregation === "mean-fold" ? `: a fold has too few samples${weights ? " that count" : ""} for it, so take aggregation "pooled"` : ""}.`, "INVALID_SCORE");
    const held = (data, rows) => ({ data, shape: [rows.length, q], labels: [ids && rows.map((i) => ids[i]), names.slice()] });
    const inOrder = new Float64Array(n * q);
    order.forEach((i, k) => inOrder.set(pooled.subarray(k * q, (k + 1) * q), i * q));
    return {
      ...split,
      foldIds,
      ...(design && { numSplits: parts.length, splits: parts, testCounts: design.testCounts, isPartition: design.isPartition, splitPredictions: parts.map(({ testIndices }, k) => held(heldOut[k], testIndices)), pooledPredictions: held(pooled, order), pooledSampleIndices: order }),
      /** One row per sample; null when a design does not hold out each of them once. */
      predictions: !design || design.isPartition ? held(inOrder, Array.from({ length: n }, (_, i) => i)) : null,
      rmse: meanOf(all.map((s) => s.rmse)),
      scoring: metric.name,
      aggregation,
      score,
      pooledScore,
      meanScore,
      foldScores,
      perResponse: all.map(({ rmse, mae, bias, sep, syx, r2, slope, referenceSD, rpd }, j) => ({ response: names[j], rmse, mae, bias, sep, syx, r2, slope, referenceSD, rpd })),
      numComponentsFitted,
      warnings,
    };
  }

  /** npls() at the end of a pipeline: every spectrum is an array of featureShape. Of several responses `details` has their yMean, yLoadings (a row for each) and scoreCoefficients (a row for each component). */
  class FittedNplsPipeline extends FittedRegressor {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      this.warnings.push(...nplsWarnings(steps[steps.length - 1], this.details));
    }

    /** The scores of `dataset`: { ids, scores (rows x columns, row-major), columns, names }. */
    async transform(dataset, options = {}) {
      onlyOptions("transform()", options, []);
      const X = regressorRows(this, dataset);
      const columns = this.details.numComponentsFitted;
      const scores = Float64Array.from(dataset.rows ? engineCall("PREDICT_FAILED", () => this.model.transform(X, dataset.rows)) : []);
      return { ids: dataset.ids.slice(), scores, columns, names: Array.from({ length: columns }, (_, k) => `npls${k}`) };
    }
  }

  // ---------------------------------------------------------------- MLPCA

  /** A matrix and the standard deviation of each of its values, as a script gives them, with the names that a dataset has. */
  function uncertain(X, errors, what) {
    if (errors === undefined || errors === null) throw regressorFailure("patworks:multiway:Uncertainties", `${what} needs the standard deviation of every value after the matrix: a matrix of the same size.`, "INVALID_OPTION");
    const x = matrixOf(X, `The matrix of ${what}`);
    const s = matrixOf(errors, `The standard deviations of ${what}`);
    const names = (list, n) => (list?.length === n ? Array.from(list) : null);
    return { given: [x.X, Float64Array.of(x.rows, x.cols), s.X, Float64Array.of(s.rows, s.cols)], rows: x.rows, cols: x.cols, ids: names(X.ids, x.rows), axis: names(X.axis, x.cols) };
  }

  class FittedMlpca {
    #handle;
    constructor(options, handle, { rows, cols, ids, axis }) {
      this.#handle = handle;
      this.model = "MLPCA";
      Object.assign(this, options);
      const count = options.numComponents;
      /** Variables x components, row-major, with the axis of a dataset; and rows x components, with its sample ids. */
      this.loadings = { X: handle.loadings(), rows: cols, cols: count, labels: axis };
      this.trainingScores = { X: handle.trainingScores(), rows, cols: count, labels: ids };
      Object.assign(this, JSON.parse(handle.details()));
      /** What to know of the fit, in words. */
      this.warnings = [];
      if (this.terminationReason === "maximum-iterations") this.warnings.push(`The fit still improved after ${this.numIterations} iteration${this.numIterations === 1 ? "" : "s"}, the most that maxIterations allows; a larger one lets it go on.`);
      if (this.terminationReason === "nonmonotone-update") this.warnings.push("The fit stopped before it settled, because rounding made the next step worse: either next to nothing is left to explain, or the standard deviations are too far apart.");
    }

    get #engine() {
      if (!this.#handle) throw new PatworksError("STALE_HANDLE", "This fitted MLPCA was disposed.");
      return this.#handle;
    }

    #rows(X, errors, what) {
      const own = uncertain(X, errors, what);
      const at = firstOther(this.loadings.labels, own.axis);
      if (at >= 0) throw new PatworksError("AXIS_MISMATCH", `${what}: variable ${at + 1} is ${shown(own.axis[at])}, but ${shown(this.loadings.labels[at])} in the data the model was fitted on.`);
      return own;
    }

    /** The scores of new rows, each value counting by its own standard deviation: { X, rows, cols, labels, patternCount }. */
    async transform(X, standardDeviations) {
      const own = this.#rows(X, standardDeviations, "transform()");
      const all = call("TRANSFORM_FAILED", () => this.#engine.transform(...own.given));
      return { X: all.slice(1), rows: own.rows, cols: this.numComponents, labels: own.ids, patternCount: all[0] };
    }

    /** The rows that scores stand for: { X, rows, cols }. */
    async inverseTransform(scores) {
      const { X, rows, cols } = matrixOf(scores, "inverseTransform()");
      return { X: call("TRANSFORM_FAILED", () => this.#engine.inverseTransform(X, rows, cols)), rows, cols: this.loadings.rows };
    }

    /** The training rows as the model describes them, or new rows by their scores. */
    async reconstruct(X, standardDeviations) {
      if (X === undefined && standardDeviations !== undefined) throw regressorFailure("patworks:multiway:Uncertainties", "reconstruct() was given standard deviations without the matrix they belong to.", "INVALID_OPTION");
      return this.inverseTransform(X === undefined ? this.trainingScores : await this.transform(X, standardDeviations));
    }

    /** Of new rows: { scores, reconstruction, weightedResiduals (per row the sum of squares of its residuals over their standard deviations), patternCount, converged, terminationReason }. */
    async diagnostics(X, standardDeviations) {
      const { given, rows, cols, ids } = this.#rows(X, standardDeviations, "diagnostics()");
      const all = call("DIAGNOSTICS_FAILED", () => this.#engine.diagnostics(...given));
      const from = 1 + rows * (1 + this.numComponents);
      return {
        scores: { X: all.slice(1 + rows, from), rows, cols: this.numComponents, labels: ids },
        reconstruction: { X: all.slice(from), rows, cols },
        weightedResiduals: all.slice(1, 1 + rows),
        patternCount: all[0],
        converged: this.converged,
        terminationReason: this.terminationReason,
      };
    }

    describe() {
      const { model, numComponents, maxIterations, tolerance } = this;
      return { op: model, version: 1, numComponents, maxIterations, tolerance };
    }

    dispose() {
      this.#handle?.free();
      this.#handle = null;
    }
  }

  return {
    codes: CODES,
    models: {
      NPLS: {
        fit: (step, { X, y, rows, cols, responses = 1 }) => {
          if (!step.featureShape) throw regressorFailure("patworks:multiway:TensorShape", `npls() in a pipeline reads each row of the dataset as an array, and needs featureShape for it: a list of sizes whose product is the number of variables (${cols}), the first of them running fastest. An array itself goes to npls().fit(array, Y).`, "SHAPE_MISMATCH");
          return nplsFit(step, { data: X, shape: [rows, cols] }, { data: y, rows, cols: responses });
        },
        Fitted: FittedNplsPipeline,
      },
    },
    /** npls().fit(array, Y). */
    npls: async (options, array, Y) => {
      const given = trainingData(options, array, Y, "npls().fit()");
      return new FittedNpls(options, call("FIT_FAILED", () => nplsFit(options, given.t, given.y)), given);
    },
    nplsCrossValidate,
    /** mlpca().fit(X, standardDeviations). */
    mlpca: async (options, X, standardDeviations) => {
      const own = uncertain(X, standardDeviations, "mlpca().fit()");
      const { numComponents, maxIterations, tolerance } = options;
      return new FittedMlpca(options, call("FIT_FAILED", () => engine().MlpcaModel.fit(...own.given, numComponents, maxIterations, tolerance)), own);
    },
    parafac: fitOf("parafac", "PARAFAC", (o, t) => engine().MultilinearModel.parafac(t.data, sizesOf(t), o.numComponents, o.sampleMode, o.center, o.initialization === "random", o.seed, o.maxIterations, o.tolerance, o.missingX === "em")),
    tucker: fitOf("tucker", "Tucker", (o, t) => engine().MultilinearModel.tucker(t.data, sizesOf(t), Float64Array.from(o.ranks ?? []), o.sampleMode, o.center, o.algorithm === "hooi", o.maxIterations, o.tolerance, o.missingX === "em")),
  };
}
