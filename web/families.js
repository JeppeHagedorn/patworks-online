// What the families of methods made from wave 12 on share: preprocessing with a
// step of theirs in it, and their fitted classifier. patworks.js loads this
// file with the first model or step of one of them, beside that family's own
// file and the engine's third module (pkg/patworks_more). No DOM.
// docs/ADDING_A_FAMILY.md says how a family uses it.

export function functions({ ClassPredictions, Dataset, FittedNativeClassifier, LATER, PatworksError, declared, errorOption, fitPreprocessing, laterEntry, laterInput, onlyOptions, preparedRows, regressorError, requireFinite, resolvedLater, rowsApart, answerNames, asksFor, severalPart, withheld, withY }) {
  // ------------------------------------------------------------- steps
  //
  // The engine fits and applies a whole chain of its own steps at once. A step
  // of a family is not one of them, so preprocessing that holds one is fitted
  // in parts: the engine's steps between two of ours as one chain, each of ours
  // by its part file. FittedChain has what patworks.js reads of the engine's
  // chain, so that every fitted pipeline can hold it in its place.

  /** The steps as parts: { at, steps } of the engine, or { at, step } of a family; `at` is the place of the first. */
  function partsOf(steps) {
    const parts = [];
    steps.forEach((step, at) => {
      if (laterEntry(step)) parts.push({ at, step });
      else if (parts.at(-1)?.steps) parts.at(-1).steps.push(step);
      else parts.push({ at, steps: [step] });
    });
    return parts;
  }

  const unknown = (dataset) => new Float64Array(dataset.ids.length).fill(NaN);

  /**
   * The rows that a step of a family (`op`) is applied to, as it sees them:
   * `X` and `axis` as they reach it, with the groups, the classes and the
   * columns of samples they have. What is to be predicted is not there: `y` is
   * NaN, one per row however many responses the dataset has, and before a
   * classifier the column called `answer` (answerNames of the rows it was
   * fitted to) is refused, whether it is these rows' classes or in their table. (`answer` null: no classifier follows.)
   */
  function asApplied(dataset, X, axis, { answer, op }) {
    const seen = new Dataset({ ...withY(dataset, unknown(dataset)), X, axis, ...(answer?.includes((dataset.className ?? "class").normalize("NFC")) ? { classes: null } : {}) });
    if (answer !== null) withheld.set(seen, { names: answer, op });
    return seen;
  }

  /** Refuse what a model of a family gives for the rows of `dataset` unless it is one value a row, or `responses` of them, each `right`. */
  function requirePredicted(op, values, dataset, right, responses = 1) {
    if (values.length !== dataset.rows * responses) throw new PatworksError("ENGINE_FAILED", `${op} gave ${values.length} predictions for ${dataset.rows} rows${responses > 1 ? ` of ${responses} responses` : ""}.`);
    const bad = values.findIndex((v) => !right(v));
    if (bad < 0) return;
    const id = dataset.ids[Math.floor(bad / responses)];
    throw new PatworksError("NON_FINITE_OUTPUT", `${op} gave no prediction that can be used for ${id}: ${values[bad]}.`, { ids: [id] });
  }

  // ------------------------------------------------- one response or several

  /**
   * The references of `dataset` for what the regression `fitted` predicts, a
   * copy: a value for each row, of several responses (found by name) row by
   * row. `complete` refuses a row that lacks one, and data without one of the
   * responses; else it is NaN there. Data with others alone are refused.
   */
  function referencesOf(fitted, dataset, what, complete = false) {
    if (!fitted.responseNames) {
      if (complete) requireFinite(dataset, { response: true });
      return Float64Array.from(dataset.y);
    }
    const { Y, rows, responseNames: theirs } = dataset;
    const at = fitted.responseNames.map((name) => theirs.findIndex((other) => other.normalize("NFC") === name.normalize("NFC")));
    if (complete || (at.every((j) => j < 0) && Y.some(Number.isFinite))) return severalPart.now.referencesOf(fitted, dataset, what);
    return Float64Array.from({ length: rows * at.length }, (_, k) => (at[k % at.length] < 0 ? NaN : Y[Math.floor(k / at.length) * theirs.length + at[k % at.length]]));
  }
  /** Column `j` of `values`, row by row and `cols` wide. */
  const columnOf = (values, cols, j) => values.filter((_, k) => k % cols === j);
  /** The sum of the squares of every row of `values`. */
  const squaredRows = (values, cols) => Float64Array.from({ length: values.length / cols }, (_, i) => values.subarray(i * cols, (i + 1) * cols).reduce((sum, e) => sum + e * e, 0));
  /** What a result of `fitted` for `rows` rows says of its responses, where it has several. */
  const shapeOf = ({ responseNames, responseUnits }, rows) => (responseNames ? { rows, cols: responseNames.length, responseNames, responseUnits } : {});
  /**
   * What a model that learns each response by itself found for each of them:
   * calls `each(details, y, name)`, `name` as a warning begins with it: `"Fat": `,
   * and "" where there is one response.
   */
  const everyResponse = ({ details }, dataset, each) =>
    (details.perResponse ?? [details]).forEach((own, j) => each(own, dataset.response(j).y, own.response === undefined ? "" : `${JSON.stringify(own.response)}: `));

  /**
   * What `give` makes of `data` in a step of a family: refused where a step of
   * the engine is too, for a value that is no finite number (with the sample),
   * and its errors with the codes of the family.
   */
  function given({ op, codes }, data, width, failed, give) {
    try {
      const X = give();
      if (X.length !== data.rows * width) throw new PatworksError("ENGINE_FAILED", `${op} gave ${X.length} values for ${data.rows} rows of ${width} columns.`);
      const bad = X.findIndex((v) => !Number.isFinite(v));
      if (bad >= 0) {
        const id = data.ids[Math.floor(bad / width)];
        throw new PatworksError("NON_FINITE_OUTPUT", `${op} gave a value that is no finite number for ${id}.`, { ids: [id] });
      }
      return X;
    } catch (error) {
      throw regressorError(error, failed, data, codes);
    }
  }

  /**
   * Fit a step of a family: what its fit() gives, with what came out of it as
   * fitPreprocessing says it. `measured`: the axis of the chain's data, and
   * `kept`, the places there of the columns that reach the step (null for
   * computed ones). `answer`: the names of the column that a classifier behind
   * the step is to predict, or null.
   */
  function fitStep(written, dataset, measured, answer) {
    const step = resolvedLater(written); // (a script may have written it by hand: checked, and its defaults filled in)
    const { op } = step;
    const { steps, codes } = laterEntry(step).part.now;
    const { cols } = dataset;
    const { response, columns: read } = declared(step);
    const learnsY = response === "numeric";
    // The fit alone sees what is to be predicted: the classes, and the reference values where contract.js says that the step learns from them.
    const data = new Dataset(withY(dataset, learnsY ? dataset.y : unknown(dataset)));
    const input = { ...laterInput(data, { X: data.X, cols, axis: data.axis }), measured };
    if (!learnsY) {
      Object.defineProperty(input, "y", {
        get() {
          throw new PatworksError("INVALID_STEP", `${op} reads the reference values, and its line in contract.js does not say so: { ...laterStep, learns: "y", response: "numeric" }.`);
        },
      });
    }
    let fitted;
    try {
      fitted = steps[op].fit(step, input);
      const { names = null, kept = null } = fitted;
      const width = names?.length ?? kept?.length ?? cols;
      const asNew = asApplied(dataset, data.X, data.axis, { answer, op });
      // A step that names the answer among its columns: if it needs it of new rows, it is refused now and not at the first of them.
      if (fitted.transformed && answer !== null && read.some((name) => asksFor(asNew, name, answer))) fitted.transform(data.X, data.rows, asNew);
      const X = given({ op, codes }, data, width, "FIT_FAILED", () => fitted.transformed ?? fitted.transform(data.X, data.rows, asNew));
      const columns = names ? null : (kept ?? Array.from({ length: cols }, (_, j) => j));
      return {
        X,
        cols: width,
        op,
        codes,
        handle: fitted,
        kept: columns,
        axis: columns && columns.map((j) => data.axis[j]),
        features: names && names.map((name) => ({ name, branch: null, column: null, axis: null })),
      };
    } catch (error) {
      fitted?.free?.();
      throw regressorError(error, "FIT_FAILED", data, codes);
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
    const answer = response === "labels" ? answerNames(dataset) : null;
    let data = dataset;
    let layout = { kept: Array.from(dataset.axis, (_, j) => j), axis: Array.from(dataset.axis), features: null };
    try {
      for (const { at, steps: engines, step } of partsOf(steps)) {
        const { axis } = data;
        let made;
        try {
          made = engines ? fitPreprocessing(engines, data, response) : fitStep(step, data, { axis: dataset.axis, kept: layout.kept }, answer);
        } catch (error) {
          // The columns have no wavelength any more, and the engine says only that it needs one.
          if (layout.axis || !/patworks:(data:SpectralAxis|preprocessing:NoAxis)/.test(error?.message)) throw error;
          throw new PatworksError(error.code, `${error.message} The columns that reach it were computed by ${steps[at - 1].op} and stand at no wavelength: put it before that step.`, error.details);
        }
        parts.push({ at, op: made.op, codes: made.codes, width: made.cols, axis, handle: made.handle, before: layout });
        layout = through(layout, made);
        data = new Dataset({ ...data, X: made.X, axis: Float64Array.from(layout.axis ?? new Float64Array(made.cols).fill(NaN)) });
      }
    } catch (error) {
      for (const { handle } of parts) handle.free?.();
      throw error;
    }
    const handle = new FittedChain(parts, layout, data, answer);
    return { X: data.X, cols: data.cols, handle, ...layout, features: layout.features && Object.freeze(layout.features.map(Object.freeze)) };
  }

  /** The fitted parts, with what patworks.js reads of the engine's fitted chain. */
  class FittedChain {
    #parts;
    #answer;
    constructor(parts, { kept, axis, features }, { X, cols, groups }, answer) {
      this.#parts = parts;
      this.#answer = answer;
      this.transformed = X;
      this.outputColumns = cols;
      this.kept = kept;
      this.axis = axis;
      this.features = features && JSON.stringify(features);
      if (parts.some(({ handle }) => handle.prepGroupNames)) this.prepGroupNames = [...new Set(groups)];
      /** What the families' steps learned: [{ step (its place), op, ...details }]. */
      this.laterSteps = parts.filter(({ op }) => op).map(({ at, op, handle }) => ({ step: at, op, ...handle.details }));
      this.laterWarnings = parts.flatMap(({ op, handle }) => (op ? (handle.warnings ?? []) : []));
      /** Those about the rows of the fit alone, without how filling by iteration went (`imputations`). */
      this.fitRowWarnings = parts.flatMap(({ op, handle }) => (op && !handle.imputation ? (handle.warnings ?? []) : []));
      /** How the steps that fill gaps by iteration fared: [{ step (its place), ... }] as emStages of patworks.js reads it. */
      this.imputations = parts.filter(({ handle }) => handle.imputation).map(({ at, handle }) => ({ step: at, ...handle.imputation }));
    }

    /** `dataset`: the rows that X holds, for what is known of each (its own X is as it was before the first step). */
    #through(X, rows, codes, dataset) {
      const warnings = (this.rowWarnings = []); // what the families' steps say of these rows
      for (const part of this.#parts) {
        const { op, handle, width, axis } = part;
        if (op) {
          const data = asApplied(dataset, X, axis, { answer: this.#answer, op });
          X = given(part, data, width, "TRANSFORM_FAILED", () => handle.transform(data.X, rows, data));
          warnings.push(...(handle.rowWarnings ?? []));
        } else X = codes && typeof handle.transformGrouped === "function" ? handle.transformGrouped(X, rows, codes) : handle.transform(X, rows);
      }
      return X;
    }

    transform(X, rows, dataset) {
      return this.#through(X, rows, null, dataset);
    }

    transformGrouped(X, rows, codes, dataset) {
      return this.#through(X, rows, codes, dataset);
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
      const { op, at } = this.#parts.find((part) => part.op);
      const why = LATER[op].part.now.steps[op].notExported;
      throw new PatworksError("UNSUPPORTED_EXPORT", why ? `Step ${at + 1} (${op}) ${why} (patworks:io:UnsupportedExport)` : `A pipeline with ${op} cannot be exported as a program yet.`, why && { id: "patworks:io:UnsupportedExport" });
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
      let result;
      try {
        result = this.classify(X, dataset.rows);
      } catch (error) {
        throw regressorError(error, "PREDICT_FAILED", dataset, LATER[this.modelType].part.now.codes);
      }
      const { labels, ...more } = result;
      requirePredicted(this.modelType, labels, dataset, (k) => Number.isInteger(k) && k < this.classes.length); // (below 0: no class)
      const warnings = this.preprocessor?.rowWarnings ?? []; // (what a step before it says of these rows)
      return new ClassPredictions({ ids: dataset.ids.slice(), classes: this.classes.slice(), className: this.className, model: this.modelType, ...(warnings.length ? { warnings: warnings.slice() } : {}), labels: Array.from(labels, (k) => (k < 0 ? null : this.classes[k])), ...more });
    }

    async diagnostics() {
      throw new PatworksError("UNSUPPORTED_MODEL", `diagnostics() is not made for ${this.modelType}: predict() gives what there is of each row.`);
    }
  }

  // ---------------------------------------------- models that grow bit by bit

  /**
   * fit(dataset, { onProgress }) of a model whose entry in its part file says
   * `grows: "trees"` (what of it is counted): its fit(step, input, watched)
   * leaves the growing to this when `watched` is true. The engine's model has
   * `total` and grow(count), which adds up to `count` and gives how many there
   * are. Gives what grows such a model, tells onProgress ten times a second and
   * at the end, and then calls `fitted`. What onProgress throws stops it, and
   * reaches the caller as it is, with the model and the fitted preprocessing
   * released.
   */
  function grown(stage, options) {
    onlyOptions("fit()", options, ["onProgress"]);
    const { onProgress } = options;
    if (onProgress === undefined) return null;
    if (typeof onProgress !== "function") throw new PatworksError("INVALID_OPTION", "onProgress must be a function.");
    return async (model, prepared, fitted) => {
      try {
        const { total } = model;
        for (let done = 0; done < total; ) {
          const pause = performance.now() + 100;
          do done = model.grow(1);
          while (done < total && performance.now() < pause);
          await onProgress({ stage, done, total });
        }
      } catch (error) {
        model.free();
        prepared?.free();
        throw error;
      }
      return fitted();
    };
  }

  return { FittedLaterClassifier, fitChain, requirePredicted, grown, referencesOf, columnOf, squaredRows, shapeOf, everyResponse };
}
