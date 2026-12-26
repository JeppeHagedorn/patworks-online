// What the families of methods made from wave 12 on share: preprocessing with a
// step of theirs in it, and their fitted classifier. patworks.js loads this
// file with the first model or step of one of them, beside that family's own
// file and the engine's third module (pkg/patworks_more). No DOM.
// docs/ADDING_A_FAMILY.md says how a family uses it.

export function functions({ ClassPredictions, Dataset, FittedNativeClassifier, LATER, PatworksError, declared, engineCall, errorOption, fitPreprocessing, laterInput, onlyOptions, preparedRows, regressorError, rowsApart, stepName }) {
  // ------------------------------------------------------------- steps
  //
  // The engine fits and applies a whole chain of its own steps at once. A step
  // of a family is not one of them, so preprocessing that holds one is fitted
  // in parts: the engine's steps between two of ours as one chain, each of ours
  // by its part file. FittedChain has what patworks.js reads of the engine's
  // chain, so that every fitted pipeline can hold it in its place.

  const laterOf = (step) => LATER[stepName(step.op)];

  /** The steps as parts: { at, steps } of the engine, or { at, step } of a family; `at` is the place of the first. */
  function partsOf(steps) {
    const parts = [];
    steps.forEach((step, at) => {
      if (laterOf(step)) parts.push({ at, step });
      else if (parts.at(-1)?.steps) parts.at(-1).steps.push(step);
      else parts.push({ at, steps: [step] });
    });
    return parts;
  }

  /** Fit a step of a family: what its fit() gives, with what came out of it as fitPreprocessing says it. */
  function fitStep(step, dataset) {
    const { part } = laterOf(step);
    const cols = dataset.cols;
    let fitted;
    try {
      fitted = part.now.steps[stepName(step.op)].fit(step, laterInput(dataset, { X: dataset.X, cols, axis: dataset.axis }));
      const { names = null, kept = null } = fitted;
      const X = fitted.transformed ?? fitted.transform(dataset.X, dataset.rows);
      const width = names?.length ?? kept?.length ?? cols;
      if (X.length !== dataset.rows * width) throw new PatworksError("ENGINE_FAILED", `${step.op} gave ${X.length} values for ${dataset.rows} rows of ${width} columns.`);
      const bad = X.findIndex((v) => !Number.isFinite(v));
      if (bad >= 0) throw new PatworksError("NON_FINITE_OUTPUT", `${step.op} gave a value that is no finite number for ${dataset.ids[Math.floor(bad / width)]}.`, { ids: [dataset.ids[Math.floor(bad / width)]] });
      const columns = names ? null : (kept ?? Array.from({ length: cols }, (_, j) => j));
      return {
        X,
        cols: width,
        handle: fitted,
        kept: columns,
        axis: columns && columns.map((j) => dataset.axis[j]),
        features: names && names.map((name) => ({ name, branch: null, column: null, axis: null })),
      };
    } catch (error) {
      fitted?.free?.();
      throw regressorError(error, "FIT_FAILED", dataset, part.now.codes);
    }
  }

  /** What the columns after a part are, in terms of the data's own: `before` is the same of the columns that reached it. */
  function through(before, { kept, axis, features }) {
    const of = (list, j) => (list ? list[j] : null);
    if (!features) {
      return before.features
        ? { kept: null, axis: before.axis && kept.map((j) => before.axis[j]), features: kept.map((j) => before.features[j]) }
        : { kept: kept.map((j) => before.kept[j]), axis, features: null };
    }
    // The engine calls a column that a composite passes on by its place ("a__x3"): among computed features it keeps its own name.
    const own = (f) => (f.column === null || !before.features ? f.name : f.name.replace(/x\d+$/, before.features[f.column].name));
    const made = features.map((f) => (f.column === null ? f : { ...f, name: own(f), column: before.features ? before.features[f.column].column : of(before.kept, f.column) }));
    return { kept: null, axis: before.axis ? axis : null, features: made };
  }

  /** patworks.js fitPreprocessing() of steps with one of a family among them. */
  function fitChain(steps, dataset, response) {
    const parts = [];
    let data = dataset;
    let layout = { kept: Array.from(dataset.axis, (_, j) => j), axis: Array.from(dataset.axis), features: null };
    try {
      for (const { at, steps: engines, step } of partsOf(steps)) {
        let made;
        try {
          made = engines ? fitPreprocessing(engines, data, response) : fitStep(step, data);
        } catch (error) {
          // The columns have no wavelength any more, and the engine says only that it needs one.
          if (layout.axis || !/patworks:(data:SpectralAxis|preprocessing:NoAxis)/.test(error?.message)) throw error;
          throw new PatworksError(error.code, `${error.message} The columns that reach it were computed by ${steps[at - 1].op} and stand at no wavelength: put it before that step.`, error.details);
        }
        parts.push({ at, op: step?.op, handle: made.handle, before: layout });
        layout = through(layout, made);
        data = new Dataset({ ...data, X: made.X, axis: Float64Array.from(layout.axis ?? new Float64Array(made.cols).fill(NaN)) });
      }
    } catch (error) {
      for (const { handle } of parts) handle.free?.();
      throw error;
    }
    const handle = new FittedChain(parts, layout, data);
    return { X: data.X, cols: data.cols, handle, ...layout, features: layout.features && Object.freeze(layout.features.map(Object.freeze)) };
  }

  /** The fitted parts, with what patworks.js reads of the engine's fitted chain. */
  class FittedChain {
    #parts;
    constructor(parts, { kept, axis, features }, { X, cols, groups }) {
      this.#parts = parts;
      this.transformed = X;
      this.outputColumns = cols;
      this.kept = kept;
      this.axis = axis;
      this.features = features && JSON.stringify(features);
      if (parts.some(({ handle }) => handle.prepGroupNames)) this.prepGroupNames = [...new Set(groups)];
      /** What the families' steps learned: [{ step (its place), op, ...details }]. */
      this.laterSteps = parts.filter(({ op }) => op).map(({ at, op, handle }) => ({ step: at, op, ...handle.details }));
      this.laterWarnings = parts.flatMap(({ op, handle }) => (op ? (handle.warnings ?? []) : []));
    }

    #through(X, rows, codes) {
      for (const { op, handle } of this.#parts) {
        X = codes && !op && typeof handle.transformGrouped === "function" ? handle.transformGrouped(X, rows, codes) : handle.transform(X, rows);
      }
      return X;
    }

    transform(X, rows) {
      return this.#through(X, rows, null);
    }

    transformGrouped(X, rows, codes) {
      return this.#through(X, rows, codes);
    }

    /** One list of the engine's chains (JSON), its columns those of the data. */
    #listed(name) {
      const all = this.#parts.flatMap(({ op, handle, before }) => {
        if (op || typeof handle[name] !== "string") return [];
        return JSON.parse(handle[name]).map((entry) => {
          if (!entry.inputColumns || entry.inputNames) return entry;
          return before.features ? { ...entry, inputNames: entry.inputColumns.map((j) => before.features[j].name) } : { ...entry, inputColumns: entry.inputColumns.map((j) => before.kept[j]) };
        });
      });
      return JSON.stringify(all);
    }
    get selectors() {
      return this.#listed("selectors");
    }
    get filters() {
      return this.#listed("filters");
    }
    get prepSteps() {
      return this.#listed("prepSteps");
    }
    get filterWarnings() {
      return this.#listed("filterWarnings");
    }

    /** For the export of a model as a program, which knows the engine's steps alone. */
    portable() {
      const { op } = this.#parts.find((part) => part.op);
      throw new PatworksError("UNSUPPORTED_EXPORT", `A pipeline with ${op} cannot be exported as a program yet.`);
    }

    free() {
      for (const { handle } of this.#parts.splice(0)) handle.free?.();
    }
  }

  // ------------------------------------------------------- classifiers

  /**
   * A fitted classifier of a family. Its engine model has `classes` (the labels
   * in order, JSON) and `details()` (JSON), and classify(X, rows) of this class
   * gives of rows as the model sees them `labels`, the place of each row's class
   * among them (-1: in none), and what else predict() is to give.
   */
  class FittedLaterClassifier extends FittedNativeClassifier {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      this.details = Object.freeze(JSON.parse(model.details()));
    }

    /** One pass of the engine: an object with labels, probabilities and more, all typed arrays. A family with other results has a class of its own. */
    classify(X, rows) {
      const { labels, ...more } = JSON.parse(this.model.classify(X, rows));
      return { labels, ...Object.fromEntries(Object.entries(more).map(([key, value]) => [key, Array.isArray(value) ? Float64Array.from(value, (v) => v ?? NaN) : value])) };
    }

    async predict(dataset, options = {}) {
      const [apart, others] = errorOption("predict()", options);
      onlyOptions("predict()", others, []);
      if (apart) return rowsApart(this, dataset, "predict()", (data) => this.predict(data));
      const X = preparedRows(this, dataset);
      const { labels, ...more } = engineCall("PREDICT_FAILED", () => this.classify(X, dataset.rows));
      return new ClassPredictions({ ids: dataset.ids.slice(), classes: this.classes.slice(), className: this.className, model: this.modelType, labels: Array.from(labels, (k) => (k < 0 ? null : this.classes[k])), ...more });
    }

    async diagnostics() {
      throw new PatworksError("UNSUPPORTED_MODEL", `diagnostics() is not made for ${this.modelType}: predict() gives what there is of each row.`);
    }
  }

  return { FittedLaterClassifier, fitChain };
}
