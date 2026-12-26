// Models of arrays with three or more dimensions (pw.parafac(), pw.tucker()):
// the form in which a script gives such data, and what a fitted model can do.
// patworks.js loads this file with the first fit; the engine (parafac.rs,
// tucker.rs and tensor.rs, in the module of the later families) has the
// arithmetic. No DOM.
//
// An array is { data, shape, labels }: `data` a flat list of numbers in C
// order (the last index runs fastest), `shape` the sizes of its modes, and
// `labels`, which may be left out, one list per mode or null: sample names,
// wavelengths, times. Nested lists do too, without labels. Every array that a
// model gives has the same form and the same order of modes.

export function functions({ PatworksError, engine, matrixInput, regressorError, regressorFailure, shown, tensorInput }) {
  const CODES = {
    "patworks:multiway:TensorShape": "SHAPE_MISMATCH",
    "patworks:multiway:ShapeMismatch": "SHAPE_MISMATCH",
    "patworks:multiway:ScoreShape": "SHAPE_MISMATCH",
    "patworks:multiway:Ranks": "COMPONENTS_UNAVAILABLE",
    "patworks:multiway:DegenerateTensor": "COMPONENTS_UNAVAILABLE",
    "patworks:missing:AllVariablesMissing": "ALL_MISSING",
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

  /** An array as a script gives it, checked: { data, shape, labels }. `gaps`: NaN may be in it; `filling`: what to say of NaN where it may not. */
  function arrayOf(given, what, { gaps = false, filling = "" } = {}) {
    const { data, shape } = tensorInput(given, what);
    const labels = labelsOf(given.labels, shape, what);
    const wrong = gaps ? (v) => v === Infinity || v === -Infinity : (v) => !Number.isFinite(v);
    const first = data.findIndex(wrong);
    if (first >= 0) {
      const place = shape.map(() => 0);
      for (let k = shape.length - 1, rest = first; k >= 0; k--) [place[k], rest] = [(rest % shape[k]) + 1, Math.floor(rest / shape[k])];
      const missing = Number.isNaN(data[first]);
      throw regressorFailure("patworks:multiway:TensorShape", `${what}: ${data.filter(wrong).length} of the ${data.length} values are ${missing ? "missing (NaN) or infinite" : "not finite"}, the first at place ${place.join(", ")} (counted from 1).${missing ? filling : ""}`, "NON_FINITE");
    }
    return { data, shape, labels };
  }

  const sizesOf = (t) => Float64Array.from(t.shape);

  class FittedArrayModel {
    #handle;
    #labels;

    constructor(op, options, handle, { data, labels }) {
      this.#handle = handle;
      const { modeSizes, coreConsistency, ...ended } = JSON.parse(handle.details());
      const modes = modeSizes.length;
      this.#labels = labels.slice(0, modes);
      this.model = op;
      Object.assign(this, options);
      this.modeSizes = modeSizes;
      const factor = (X, mode) => ({ X, rows: modeSizes[mode], cols: X.length / modeSizes[mode], labels: this.#labels[mode] });
      const sample = options.sampleMode - 1;
      /** One matrix per mode, row-major: its entries x components, with the labels of the entries. */
      this.factors = modeSizes.map((_, mode) => factor(handle.factor(mode), mode));
      this.trainingScores = factor(handle.trainingScores(), sample);
      if (op === "Tucker") this.core = { data: handle.core(), shape: options.ranks.slice() };
      const { cols } = this.trainingScores;
      /** The pattern of each component over a sample, and the mean sample (zeros without center): arrays with the components, or one, in place of the samples. */
      this.featureBasis = this.#arrayOf(handle.patterns(), cols, null);
      this.mean = this.#arrayOf(handle.mean(), 1, null);
      this.objectiveHistory = handle.objectiveHistory();
      Object.assign(this, ended);
      if (coreConsistency !== undefined) this.coreConsistency = coreConsistency;
      this.missingIndices = handle.missingIndices();
      this.imputedValues = handle.imputedValues();
      this.numMissing = this.missingIndices.length;
      this.missingFraction = this.numMissing / data.length;
      /** What to know of the fit, in words. */
      this.warnings = [];
      if (ended.terminationReason === "maximum-iterations") this.warnings.push(`The fit still improved after ${ended.numIterations} iteration${ended.numIterations === 1 ? "" : "s"}, the most that maxIterations allows; a larger one lets it go on.`);
    }

    #live() {
      if (!this.#handle) throw new PatworksError("STALE_HANDLE", `This fitted ${this.model} was disposed.`);
      return this.#handle;
    }

    /** An array of `count` samples (or components) with the features of the fit. */
    #arrayOf(data, count, samples) {
      const sample = this.sampleMode - 1;
      return { data, shape: this.modeSizes.map((n, mode) => (mode === sample ? count : n)), labels: this.#labels.map((own, mode) => (mode === sample ? samples : own)) };
    }

    /** New samples: an array whose other modes are those of the fit, by size and, where both have them, by label. */
    #samples(given, what) {
      const t = arrayOf(given, what, { filling: " New samples must be complete." });
      this.#labels.forEach((own, mode) => {
        const other = t.labels[mode];
        if (mode === this.sampleMode - 1 || !own || !other || own.length !== other.length) return; // (the engine refuses another size)
        const at = own.findIndex((label, k) => label !== other[k]);
        if (at >= 0) throw new PatworksError("AXIS_MISMATCH", `${what}: entry ${at + 1} of mode ${mode + 1} is ${shown(other[at])}, but ${shown(own[at])} in the array the model was fitted on.`);
      });
      return t;
    }

    /** The scores (amounts) of new samples: { X, rows, cols, labels }, row-major samples x components. */
    async transform(array) {
      const t = this.#samples(array, "transform()");
      const X = call("TRANSFORM_FAILED", () => this.#live().transform(t.data, sizesOf(t)));
      const { cols } = this.trainingScores;
      return { X, rows: X.length / cols, cols, labels: t.labels[this.sampleMode - 1] ?? null };
    }

    /** The array that scores stand for (as transform() gives them, or rows). */
    async inverseTransform(scores) {
      const { X, rows, cols } = matrixInput(scores, "inverseTransform()");
      const data = call("TRANSFORM_FAILED", () => this.#live().inverseTransform(X, rows, cols));
      return this.#arrayOf(data, rows, scores.labels?.length === rows ? Array.from(scores.labels) : null);
    }

    /** The training array as the model describes it, or new samples by their scores. */
    async reconstruct(array) {
      if (array !== undefined) return this.inverseTransform(await this.transform(array));
      const sample = this.sampleMode - 1;
      return this.#arrayOf(this.#live().reconstruct(), this.modeSizes[sample], this.#labels[sample]);
    }

    /** Of new samples: { scores, reconstruction, qResiduals (the sum of squared residuals of each), relativeReconstructionError (of all together), converged, terminationReason }. */
    async diagnostics(array) {
      const t = this.#samples(array, "diagnostics()");
      const all = call("TRANSFORM_FAILED", () => this.#live().diagnostics(t.data, sizesOf(t)));
      const { cols } = this.trainingScores;
      const rows = (all.length - 1 - t.data.length) / (1 + cols);
      const labels = t.labels[this.sampleMode - 1] ?? null;
      const from = 1 + rows + rows * cols;
      return {
        scores: { X: all.slice(1 + rows, from), rows, cols, labels },
        reconstruction: this.#arrayOf(all.slice(from), rows, labels),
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

    dispose() {
      this.#handle?.free();
      this.#handle = null;
    }
  }

  const FILLING = ' Set missingX: "em" to fill missing values during the fit.';
  /** fit(array) of a model: its options are checked. */
  const fitOf = (name, op, run) => async (options, array) => {
    const t = arrayOf(array, `${name}().fit()`, { gaps: options.missingX === "em", filling: FILLING });
    return new FittedArrayModel(op, options, call("FIT_FAILED", () => run(options, t)), t);
  };

  return {
    parafac: fitOf("parafac", "PARAFAC", (o, t) => engine().MultilinearModel.parafac(t.data, sizesOf(t), o.numComponents, o.sampleMode, o.center, o.initialization === "random", o.seed, o.maxIterations, o.tolerance, o.missingX === "em")),
    tucker: fitOf("tucker", "Tucker", (o, t) => engine().MultilinearModel.tucker(t.data, sizesOf(t), Float64Array.from(o.ranks ?? []), o.sampleMode, o.center, o.algorithm === "hooi", o.maxIterations, o.tolerance, o.missingX === "em")),
  };
}
