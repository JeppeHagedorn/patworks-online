// What the families of methods made from wave 12 on share: preprocessing with a
// step of theirs in it, and their fitted classifier; and what a PCA of any kind
// says of T², Q and DModX, alone or at the end of fitted steps. patworks.js
// loads this file with the first model or step of one of them, beside that
// family's own file and the engine's third module (pkg/patworks_more), or with
// the first pca(). No DOM.
// docs/ADDING_A_FAMILY.md says how a family uses it.

export function functions({ ClassPredictions, Dataset, FittedNativeClassifier, LATER, PatworksError, declared, errorOption, fitPreprocessing, laterEntry, laterInput, learnedBy, leavingColumns, onlyOptions, preparedRows, regressorError, resolvedLater, rowsApart, saidOf, answerNames, asksFor, withheld, withY, requireFinite, severalPart, applySteps, checkConfidence, checkReferences, fittedPca, layoutOf, modelsCall, outlierRow, shown, undefinedLimits, withExtrasModel, xengine }) {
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
      const { names = null, kept = null, axis = null } = fitted; // (`axis`: where the columns that `names` names stand, if anywhere)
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
        axis: columns ? columns.map((j) => data.axis[j]) : axis && Array.from(axis),
        features: names && names.map((name, j) => ({ name, branch: null, column: null, axis: axis?.[j] ?? null })),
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
          if (layout.axis || !/patworks:(data:SpectralAxis|preprocessing:NoAxis|adaptation:(MissingAxis|RegistrationAxis))/.test(error?.message)) throw error;
          throw new PatworksError(error.code, `${error.message} The columns that reach it were computed by ${steps[at - 1].op} and stand at no wavelength: put it before that step.`, error.details);
        }
        parts.push({ at, length: engines?.length ?? 1, steps: engines, op: made.op, codes: made.codes, width: made.cols, axis, handle: made.handle, before: layout });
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
    #layout;
    constructor(parts, layout, { X, cols, groups }, answer) {
      const { kept, axis, features } = (this.#layout = layout);
      this.#parts = parts;
      this.#answer = answer;
      this.transformed = X;
      this.outputColumns = cols;
      this.kept = kept;
      this.axis = axis;
      this.features = features && JSON.stringify(features);
      if (parts.some(({ handle }) => handle.prepGroupNames)) this.prepGroupNames = [...new Set(groups)];
      /** What the steps learned: [{ step (its place), op, ...details }], first those of the families, so that a script finds them where they were. */
      this.laterSteps = [...parts.filter(({ op }) => op).map(({ at, op, handle }) => ({ step: at, op, ...handle.details })), ...parts.flatMap(({ at, op, handle }) => (op ? [] : learnedBy(handle, at)))];
      this.laterWarnings = parts.flatMap(({ op, handle }) => ((op ? handle.warnings : handle.laterWarnings) ?? []));
      /** Those about the rows of the fit alone, without how filling by iteration went (`imputations`). */
      this.fitRowWarnings = parts.flatMap(({ op, handle }) => (handle.imputation ? [] : (op ? handle.warnings : handle.laterWarnings) ?? []));
      /** How the steps that fill gaps by iteration fared: [{ step (its place), ... }] as emStages of patworks.js reads it. */
      this.imputations = parts.filter(({ handle }) => handle.imputation).map(({ at, handle }) => ({ step: at, ...handle.imputation }));
    }

    /** `dataset`: the rows that X holds, for what is known of each (its own X is as it was before the first step). */
    #through(X, rows, codes, dataset) {
      const warnings = (this.rowWarnings = []); // what the steps say of these rows
      for (const part of this.#parts) {
        const { op, handle, width } = part;
        if (op) {
          // (Only a first step that interpolates is given rows on another axis than those of the fit.)
          const data = asApplied(dataset, X, part.at ? part.axis : dataset.axis, { answer: this.#answer, op });
          X = given(part, data, width, "TRANSFORM_FAILED", () => handle.transform(data.X, rows, data));
          warnings.push(...(handle.rowWarnings ?? []));
        } else {
          X = codes && typeof handle.transformGrouped === "function" ? handle.transformGrouped(X, rows, codes) : handle.transform(X, rows);
          warnings.push(...saidOf(handle, dataset));
        }
      }
      return X;
    }

    transform(X, rows, dataset) {
      return this.#through(X, rows, null, dataset);
    }

    transformGrouped(X, rows, codes, dataset) {
      return this.#through(X, rows, codes, dataset);
    }

    /** Whether the last step is one whose model is worth a question of its own: a PCA of any kind. */
    get endsInModel() {
      const { op, handle, steps } = this.#parts.at(-1);
      return op ? Boolean(handle.fitted) : declared(steps.at(-1)).item === "pca";
    }

    /** That model: `fitted(rows)` makes it of the rows that reach it, which `before` gives (null: nothing comes before), and `columns` says what stands at them. */
    ending() {
      const [last, parts] = [this.#parts.at(-1), this.#parts.slice(0, -1)];
      let chain = null;
      let { before: columns } = last;
      let fitted = last.handle.fitted;
      if (!last.op) {
        const model = last.handle.lastScores();
        chain = last.handle.beforeScores();
        if (last.steps.length > 1) {
          chain.prepGroupNames = last.handle.prepGroupNames; // (the engine's copy does not know what the codes of the groups stand for)
          parts.push({ ...last, handle: chain });
          columns = through(columns, leavingColumns(chain, last.axis));
        }
        fitted = (rows) => fittedPca(last.steps.at(-1), model, rows);
      }
      const { axis, features } = columns;
      const before = parts.length ? new FittedChain(parts, columns, { X: null, cols: (features ?? axis).length, groups: this.prepGroupNames ?? [] }, this.#answer) : null;
      if (before) before.copied = chain;
      return { before, columns, fitted, copied: Boolean(chain) };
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

    /** The first `count` steps, for transform(): it holds the parts of this chain, and frees only what it made. */
    first(count) {
      const parts = [];
      let [layout, cut] = [this.#layout, null];
      for (const part of this.#parts) {
        if (part.at >= count) {
          layout = part.before;
          break;
        }
        if (part.at + part.length > count) {
          cut = part.handle.first(count - part.at);
          layout = through(part.before, leavingColumns(cut, part.axis));
          parts.push({ ...part, handle: cut });
          break;
        }
        parts.push(part);
      }
      const chain = new FittedChain(parts, layout, {}, this.#answer);
      chain.free = () => cut?.free();
      return chain;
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

  // ------------------------------------------------------ the views of sport()

  /**
   * SPORT on what reaches it (laterInput). A view is preprocessing as any
   * other: fitted here, with the reference values, the groups and the columns
   * of the rows, when the engine says that there is something left for it. The
   * engine's part gets what comes out. Gives the engine's model, which applies
   * the views too when it is asked about rows (the dataset as they reach it).
   */
  function fitViews({ views, components }, { X, y, rows, cols, axis, dataset }) {
    axis = Float64Array.from(axis ?? new Float64Array(cols).fill(NaN));
    const seen = (rows, X) => new Dataset({ ...rows, X, axis });
    const calibration = seen(dataset, X);
    const fitted = [];
    const free = () => fitted.splice(0).forEach((view) => view?.handle?.free());
    const fit = new (xengine().SportViews)(y, Float64Array.from(components), views.length);
    let model;
    try {
      for (const steps of views) {
        if (!fit.wants()) {
          fitted.push(null);
          continue;
        }
        const made = fitPreprocessing(steps, calibration, "numeric");
        fitted.push({ steps, handle: made.handle });
        fit.add(made.X, rows);
      }
      model = fit.finish();
      // (That a view adds nothing is known only when it has been fitted.)
      JSON.parse(model.details()).numComponentsFitted.forEach((count, k) => {
        if (count) return;
        fitted[k]?.handle?.free();
        fitted[k] = null;
      });
    } catch (error) {
      free();
      if (model) model.free();
      else fit.free();
      throw error;
    }
    const said = (of) => fitted.flatMap((view, k) => (view?.handle?.[of] ?? []).map((text) => `View ${k + 1}: ${text}`));
    /** What the engine reads of the rows of `dataset`, whose spectra are `X` where they reach the model. */
    const blocks = (X, dataset) => {
      const data = seen(dataset, X);
      const parts = fitted.filter(Boolean).map(({ steps, handle }) => applySteps(handle, steps, data));
      const all = new Float64Array(parts.reduce((n, part) => n + part.length, 0));
      parts.reduce((at, part) => (all.set(part, at), at + part.length), 0);
      return all;
    };
    const engines = Object.getPrototypeOf(model);
    const own = {
      warnings: said("laterWarnings"),
      rowWarnings: [],
      predict(X, rows, dataset) {
        const values = engines.predict.call(model, blocks(X, dataset), rows);
        model.rowWarnings = said("rowWarnings");
        return values;
      },
      contributions: (X, rows, dataset) => engines.contributions.call(model, blocks(X, dataset), rows),
      free() {
        free();
        engines.free.call(model);
      },
    };
    for (const [name, value] of Object.entries(own)) Object.defineProperty(model, name, { value, writable: true });
    return model;
  }

  // ---------------------------------------------- the model that steps end in

  const OUTLIER_LIMITS = ["t2", "t2Calibration", "q", "qChiSquare", "qPercentile", "dmodx"];
  /**
   * HotellingT2, QResiduals and DModX of a PCA in any form and of a rotated
   * model, for its diagnostics(dataset, options). `own`: its calibration rows as
   * it sees them, { X, rows, ids }; `rowsOf(dataset)`: the X of others;
   * `limitsOf(X, rows, meanCentered, confidence)`: the engine's outlierLimits.
   * Gives `rows`, what is to be scored, and judge(found): the limits and a row for
   * each of the spectra whose Q and T² the engine `found`. The limits of the own
   * rows are kept, so that other data are judged quickly.
   */
  function outlierJudge(fitted, own, rowsOf, limitsOf) {
    const kept = new Map();
    return (dataset, options, more = []) => {
      onlyOptions("diagnostics()", options, ["confidence", "cohort", "calibration", "meanCentered", ...more]);
      const { confidence = 0.95, cohort = "new", calibration = null, meanCentered = true, missingX } = options;
      checkConfidence(confidence);
      if (cohort !== "new" && cohort !== "calibration") throw new PatworksError("INVALID_OPTION", `cohort must be "new" or "calibration"; got ${shown(cohort)}.`);
      if (typeof meanCentered !== "boolean") throw new PatworksError("INVALID_OPTION", `meanCentered must be true or false; got ${shown(meanCentered)}.`);
      dataset ??= null;
      const isOwn = dataset === null || cohort === "calibration";
      if (isOwn && calibration !== null) throw new PatworksError("INVALID_OPTION", "calibration gives other rows for the limits of Q and DModX to come from; the model's own rows are compared with the limits that they set themselves. Leave it out, or give the rows to be judged as new ones.");
      if (isOwn && missingX !== undefined) throw new PatworksError("INVALID_OPTION", "missingX of diagnostics() is for new rows; the calibration rows are scored with their gaps imputed.");
      let rows = own;
      if (dataset !== null) {
        const X = rowsOf(dataset);
        if (!isOwn) rows = { X, rows: dataset.rows, ids: dataset.ids };
        else if (dataset.rows !== own.rows || dataset.ids.some((id, i) => id !== own.ids[i]) || X.some((v, i) => v !== own.X[i])) {
          throw new PatworksError("NOT_CALIBRATION", 'cohort "calibration" needs the exact rows the model was fitted on (same ids, order and spectra); leave the dataset out for them.');
        }
      }
      const from = calibration === null ? own : { X: rowsOf(calibration), rows: calibration.rows };
      if (calibration !== null) requireFinite(calibration);
      const judge = ({ qResiduals, hotellingT2, residuals }) => {
        const key = `${confidence} ${meanCentered}`;
        const numbers = (from === own && kept.get(key)) || modelsCall("DIAGNOSTICS_FAILED", () => limitsOf(from.X, from.rows, meanCentered, confidence));
        if (from === own) kept.set(key, numbers);
        const limits = Object.fromEntries(OUTLIER_LIMITS.map((name, k) => [name, numbers[k]]));
        // DModX.m: the residual variance of a row over that of the calibration rows; these with their correction (Workset).
        const [sse, ofVariables, ofSamples, n] = numbers.slice(OUTLIER_LIMITS.length);
        const workset = isOwn ? (ofSamples > 0 ? Math.sqrt(n / ofSamples) : NaN) : 1;
        const width = residuals.length / rows.rows;
        const counts = rows.ids.map((_, i) => (missingX === "error" || isOwn ? 0 : residuals.subarray(i * width, (i + 1) * width).filter(Number.isNaN).length));
        const judged = rows.ids.map((id, i) => outlierRow(id, isOwn, hotellingT2[i], qResiduals[i], Math.sqrt(qResiduals[i] / ofVariables / (sse / (ofSamples * ofVariables))) * workset, limits, counts[i]));
        const warnings = undefinedLimits({ components: fitted.numComponentsFitted ?? fitted.numComponents, numSamples: fitted.numSamples, calibration: from, maxStableComponents: fitted.explainedVariance.some((v) => v > 0) ? null : 0 }, limits, isOwn);
        return { dmodx: Float64Array.from(judged, (row) => row.dmodx), confidence, components: fitted.numComponentsFitted ?? fitted.numComponents, cohort: isOwn ? "calibration" : "new", limits, rows: judged, warnings };
      };
      return { ...rows, missingX, judge };
    };
  }

  /**
   * diagnostics(), latentDiagnostics() and modelContributions() of the model
   * that fitted `steps` end in, a PCA of any kind, for datasets as they were
   * before the first step. `handle`: the fitted chain; `fittedOn`: the rows of
   * its fit, which set the limits; `scores()`: copies of the engine's PCA and
   * of the steps before it; `check(dataset)` refuses what the steps cannot take.
   */
  function modelOfSteps(handle, steps, fittedOn, scores, check) {
    let own = [];
    const engines = () => {
      const { preprocessor: before, model } = scores();
      own = [before];
      if (before) before.prepGroupNames = handle.prepGroupNames; // (as in ending())
      const columns = before ? leavingColumns(before, fittedOn.axis) : { kept: Array.from(fittedOn.axis, (_, j) => j), axis: Array.from(fittedOn.axis), features: null };
      return { before, columns, fitted: (rows) => fittedPca(steps.at(-1), model, rows), copied: true };
    };
    const { before, columns, fitted, copied } = handle.ending ? handle.ending() : engines();
    /** `dataset` as it reaches the last step. */
    const seen = (dataset) => {
      if (dataset === undefined || dataset === null) return undefined;
      check(dataset);
      const X = before ? applySteps(before, steps.slice(0, -1), dataset) : dataset.X;
      return new Dataset({ ...dataset, axis: Float64Array.from(columns.features ?? columns.axis, (v, k) => (columns.features ? k : v)), X: Float64Array.from(X) });
    };
    const model = fitted(seen(fittedOn));
    /** The options of a method, the datasets among them (`names`) as they reach the last step. */
    const through = (options, names) => ({ ...options, ...Object.fromEntries(names.filter((name) => options?.[name]).map((name) => [name, seen(options[name])])) });
    return {
      model, // (it, `seen` and `columns`: for the figures)
      seen,
      columns,
      diagnostics: (dataset, options) => model.diagnostics(seen(dataset), through(options, ["calibration"])),
      latentDiagnostics: (reference, options) => model.latentDiagnostics(seen(reference), through(options, ["test", "validation"])),
      async modelContributions(dataset, options) {
        if (!model.modelContributions) throw new PatworksError("UNSUPPORTED_MODEL", "modelContributions() is for pca(), rotatedPca() and sparsePca(): PATworks has none of a robust PCA.");
        const { kept, axis, features } = columns;
        const place = features ? { axis: null, columns: null, names: features.map((f) => f.name) } : { axis: Float64Array.from(axis), columns: kept.slice() };
        return { ...(await model.modelContributions(seen(dataset), options)), ...place };
      },
      /** The copies of the engine's; the model of a family's step is freed with the step. */
      free() {
        if (copied) model.dispose();
        for (const one of [...own, before?.copied]) one?.free();
      },
    };
  }

  // ---------------------------------------------- both blocks of a pls()

  /** transform(dataset, { yScores }) of a fitted pls(): the scores of the spectra, and with true those of their reference values. */
  async function bothScores(fitted, dataset, { yScores, ...others }) {
    if (typeof yScores !== "boolean") throw new PatworksError("INVALID_OPTION", `yScores of transform() must be true or false; got ${shown(yScores)}.`);
    if (!yScores || fitted.modelType === "mlr") return fitted.transform(dataset, others); // (which says that mlr() has no scores at all)
    if (fitted.modelType !== "pls1") throw new PatworksError("UNSUPPORTED_MODEL", `yScores are for a pls(): ${fitted.modelType === "plsda" ? "of a plsda() PATworks gives the scores of the spectra alone, and pays no heed to the labels" : "a pcr() has no scores of the reference values"}.`);
    const out = fitted.transform(dataset, others); // (it checks the model and the spectra)
    let references;
    try {
      if (!fitted.responseNames) checkReferences(fitted, dataset, "data", false);
      const omits = fitted.steps.at(-1).missingY === "omit"; // (PLS.scoreResponses: then a missing one gives NaN)
      references = referencesOf(fitted, dataset, "transform()", !omits);
      if (references.some((v) => v === Infinity || v === -Infinity)) requireFinite(dataset, { response: true });
    } catch (error) {
      await out; // (what is wrong with the spectra comes first)
      throw error;
    }
    const own = withExtrasModel(fitted, (model) => modelsCall("PREDICT_FAILED", () => model.responseScores(references))); // (of the model as it is now: it may be disposed while the others wait)
    return { ...(await out), yScores: await own };
  }

  /** Rows of scores, given as rows or as numbers with their `columns`, for inverseTransform(): { flat, columns }. */
  function givenRows(name, given, columns, most) {
    if (given?.scores !== undefined) throw new PatworksError("INVALID_OPTION", "inverseTransform() takes the numbers alone: give .scores of what transform() gave.");
    const nested = Array.isArray(given) && typeof given[0] === "object";
    if (!nested && !Array.isArray(given) && !ArrayBuffer.isView(given)) throw new PatworksError("INVALID_OPTION", `${name} of inverseTransform() must be a list of rows, or the numbers row by row; got ${typeof given?.then === "function" ? "a promise: write await before the call that makes them" : shown(given)}.`);
    const width = nested ? (given[0]?.length ?? 0) : (columns ?? most);
    const flat = Float64Array.from(nested ? given.flatMap((row) => Array.from(row ?? [])) : given);
    if (!Number.isInteger(width) || width < 1 || width > most || !flat.length || flat.length % width || (nested && given.some((row) => row?.length !== width))) {
      throw new PatworksError("SHAPE_MISMATCH", `${name} of inverseTransform() must be rows of one length, of the first components of the model, which has ${most}; got ${flat.length} numbers${nested ? ` in ${given.length} rows` : ` with ${shown(width)} columns`}. (patworks:regression:ScoreSize)`, { id: "patworks:regression:ScoreSize" });
    }
    if (!flat.every(Number.isFinite)) throw new PatworksError("NON_FINITE", `${name} of inverseTransform() must be finite numbers.`);
    return { flat, width };
  }

  /** inverseTransform() of a fitted pls() or plsda(): see FittedPipeline. */
  async function blocksFrom(fitted, scores, options) {
    onlyOptions("inverseTransform()", options, ["columns", "yScores"]);
    if (!fitted.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (!["pls1", "plsda"].includes(fitted.modelType)) throw new PatworksError("UNSUPPORTED_MODEL", `inverseTransform() is for pls() and plsda(), as in PATworks; ${fitted.modelType === "pcr" ? "for a pcr() take pw.pca() of the same spectra, which has it" : "this model has no scores"}.`);
    const { columns, yScores } = options;
    const t = givenRows("scores", scores, columns, fitted.components);
    const u = yScores === undefined ? null : givenRows("yScores", yScores, columns, fitted.components);
    const rows = t.flat.length / t.width;
    const others = u ? u.flat.length / u.width : rows;
    if (others !== rows) throw new PatworksError("SHAPE_MISMATCH", `scores and yScores of inverseTransform() must be of the same samples; got ${rows} row${rows === 1 ? "" : "s"} of scores and ${others} of yScores.`);
    const place = layoutOf(fitted);
    return withExtrasModel(fitted, (model) => {
      const back = (method, { flat, width }) => modelsCall("PREDICT_FAILED", () => model[method](flat, width));
      const X = back("inverseTransform", t);
      return { X, rows, cols: X.length / rows, ...place, ...(u && { Y: back("inverseResponses", u) }) };
    });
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

  return { FittedLaterClassifier, fitChain, fitViews, outlierJudge, modelOfSteps, bothScores, blocksFrom, requirePredicted, grown, referencesOf, columnOf, squaredRows, shapeOf, everyResponse };
}
