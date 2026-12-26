// Explaining a fitted model (PATworks' patworks.explain): what one output of it,
// a response or the score of one class, does with the spectra. patworks.js
// loads this file with the first call; the engine (explain.rs, in the module of
// the later families) draws the orders and sums up. No DOM, and nothing is
// fitted here.
//
// Every prediction goes through predicted(), the one place that reads what a
// model or a function of the caller's gives.

/** What the score of one class is, by the kind of model; any other has PATworks' general words. */
const SCORES = {
  simca: () => "SIMCA negative reduced distance -sqrt((Q/Qlim)^2+(T2/T2lim)^2) to the selected class model; at least -sqrt(2) inside the combined limit; not a probability",
  knn: () => "k-NN weighted vote share of the selected class among the nearest calibration rows (probabilities of predict()); not a calibrated probability",
  plsda: (k, count) =>
    count === 2 ? `PLSDA binary decision margin multiplied by ${2 * k - 1}; positive favors selected class; not a probability` : "PLSDA negative centroid distance for selected class; not a probability",
  discriminantAnalysis: () => "posterior of the selected class from the normal distributions and priors of the model (probabilities of predict()); not a calibrated probability",
};
const GENERAL_SCORE = "unmodified model class score; not assumed calibrated probability";

const isList = (value) => Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));

export function functions({ PatworksError, checkDataset, declared, matlabNumberLabel, onlyOptions, sameAxis, shown, stable }) {
  /** A refusal with PATworks' identifier. */
  const fail = (code, id, message, details = {}) => new PatworksError(code, `${message} (patworks:explain:${id})`, { ...details, id: `patworks:explain:${id}` });

  /** A model and those it is made of: the members of an ensemble, the one below an interval, a bias correction or a transfer. */
  const inside = (model) => [model, ...[...(model.members ?? []), ...(typeof model.model?.predict === "function" && model.model.axis ? [model.model] : [])].flatMap(inside)];

  /** Refuse what cannot be explained: no fitted model, a disposed one, one that takes no dataset, one whose rows depend on each other. */
  function checkModel(model) {
    if (typeof model === "function") return;
    if (Array.isArray(model?.blockNames)) throw new PatworksError("UNSUPPORTED_MODEL", "A model of several blocks predicts from blocks and not from one dataset. Give a function that makes the blocks: (dataset) => fitted.predict({ ... }).");
    if (typeof model?.predict !== "function") {
      throw fail("NOT_FITTED", "UnfittedModel", `Give a fitted model, or a function (dataset) => one number per row.${typeof model?.fit === "function" ? " This one is not fitted yet: const fitted = await template.fit(calibration)." : ""}`);
    }
    const models = inside(model);
    if (models.some((m) => ("model" in m && !m.model) || ("handle" in m && !m.handle) || m.disposed)) throw new PatworksError("STALE_HANDLE", "This fitted model was disposed.");
    const mixing = models.flatMap((m) => m.steps ?? []).flatMap((step) => [step, ...(step.views ?? []).flat()]).find((step) => declared(step).mixesRows);
    if (mixing) throw new PatworksError("UNSUPPORTED_MODEL", `An explanation needs a model that predicts each spectrum on its own; ${mixing.op} works across the rows, so a prediction depends on the spectra beside it.`);
  }

  /** The place of `label` among the classes of a model; a number finds the class of that name. */
  function classPlace(label, classes) {
    const place = classes.findIndex((c) => c === label || (typeof c === "string" && typeof label === "number" && c === matlabNumberLabel(label)));
    if (place < 0) throw fail("UNKNOWN_CLASS", "ClassLabel", `classLabel must be one of the classes of the model (${classes.map(shown).join(", ")}); got ${shown(label)}.`);
    return place;
  }

  /** Numbers a prediction of the spectra `ids` gives, row by row: { values, width }. They come as a list, a list of rows, { values } of a fitted model or the concentrations of a mixture model. */
  function numbersOf(output, ids) {
    const rows = ids.length;
    const wrong = (code, message, details) => fail(code, "Prediction", `${message} The model must give ${rows === 1 ? "one row" : `${rows} rows`} of finite numbers, one row per spectrum.`, details);
    // (A list has a `values` of its own.)
    let values = [output, output?.values, output?.concentrations?.X, output?.X].find(isList) ?? output;
    if (!isList(values)) throw wrong("INVALID_INPUT", `The prediction is ${values === null || typeof values !== "object" ? shown(values) : "no list of numbers"}.`);
    if (Array.isArray(values) && values.some(isList)) {
      const lengths = new Set(values.map((row) => (isList(row) ? row.length : 1)));
      if (values.length !== rows || lengths.size > 1) throw wrong("SHAPE_MISMATCH", `The prediction has ${values.length} rows${lengths.size > 1 ? " that are not of one length" : ""}.`);
      values = values.flatMap((row) => Array.from(row));
    }
    const width = values.length / rows;
    if (!Number.isInteger(width) || width < 1) throw wrong("SHAPE_MISMATCH", `The prediction has ${values.length} values.`);
    const bad = values.findIndex((v) => !Number.isFinite(v));
    if (bad >= 0) throw wrong(typeof values[bad] === "number" ? "NON_FINITE" : "INVALID_INPUT", `The prediction of ${ids[Math.floor(bad / width)]} is ${shown(values[bad])}.`);
    return { values: Float64Array.from(values), width };
  }

  /** The labels a prediction gives, one per row; null for a row that is assigned to no class. */
  function labelsOf(output, rows) {
    const labels = isList(output) ? output : output?.labels;
    const good = isList(labels) && labels.length === rows && Array.from(labels).every((v) => v === null || typeof v === "string" || typeof v === "boolean" || Number.isFinite(v));
    if (!good) throw fail("INVALID_LABELS", "Prediction", `The model must give one class label per row (${rows}): a text or a number, or null for a row that belongs to no class.`);
    return Array.from(labels);
  }

  /** The score of class `k` of `count` in what a classifier of `kind` predicts. */
  function scoresOf(kind, p, k, count, rows) {
    const column = (values) => Float64Array.from({ length: rows }, (_, i) => values[i * count + k]);
    if (kind === "plsda" && count === 2) return p.decision.map((v) => (2 * k - 1) * v);
    if (kind === "simca") {
      const [q, t2] = [column(p.reducedQ), column(p.reducedT2)];
      return q.map((v, i) => -Math.hypot(v, t2[i]));
    }
    // (That of discriminantAnalysis() leaves out what all classes share, which differs from row to row.)
    const given = [kind === "discriminantAnalysis" ? null : p.decision, p.probabilities].filter(Boolean);
    if (!given.length) throw fail("UNSUPPORTED_MODEL", "ClassScoresUnavailable", `${kind} gives labels and no score per class. Give a function that returns one number per row, or use predictionType: "labels".`);
    const scores = given.find(({ length }) => length === rows * count);
    if (!scores) throw fail("SHAPE_MISMATCH", "Prediction", `The scores of ${kind} must have one column per class (${count}).`);
    return column(scores);
  }

  /** The one output of a model that is explained: see predictionGateway() in patworks.js. */
  class PredictionGateway {
    /** The class whose score is explained: { kind, place, count }; null for a response or labels. */
    #score = null;

    constructor(model, options) {
      onlyOptions("predictionGateway()", options, ["response", "classLabel", "predictionType"]);
      const { response = null, classLabel = null, predictionType = "numeric" } = options;
      if (predictionType !== "numeric" && predictionType !== "labels") throw new PatworksError("INVALID_OPTION", `predictionType must be "numeric" or "labels"; got ${shown(predictionType)}.`);
      if (response !== null && !(Number.isSafeInteger(response) && response >= 0)) throw fail("INVALID_OPTION", "TargetIndex", `response must be one whole number, the place of the response among those of the model, counted from 0; got ${shown(response)}.`);
      checkModel(model);
      const labels = predictionType === "labels";
      if (labels && (response !== null || classLabel !== null)) throw fail("INVALID_OPTION", "ClassLabel", `predictionType: "labels" explains the predicted class itself; leave out ${response === null ? "classLabel" : "response"}.`);

      const isFunction = typeof model === "function";
      const fitted = model.transfer ? model.model : model; // (a model behind a transfer: transfer.withModel())
      const kind = isFunction ? "function" : (fitted.modelType ?? fitted.method ?? fitted.constructor.name);
      const classes = !isFunction && fitted.classes?.length ? fitted.classes : null;
      this.outputKind = labels ? "class-label" : "response";
      this.scoreDefinition = labels ? "original predicted class labels" : "numeric model response";
      if (isFunction && classLabel !== null) throw fail("INVALID_OPTION", "ClassLabel", "A function must return the number to explain, one per row; leave out classLabel.");
      if (!isFunction && labels && !classes) throw fail("UNSUPPORTED_MODEL", "ClassificationRequired", `predictionType: "labels" needs a fitted classifier, or a function that returns one label per row; this model is ${kind}.`);
      if (!isFunction && !classes && classLabel !== null) throw fail("INVALID_OPTION", "ClassLabel", `This model (${kind}) has no classes; leave out classLabel.`);
      if (classes && !labels) {
        if (classLabel === null) throw fail("INVALID_OPTION", "ClassRequired", `A classifier has a score per class: say which one in classLabel (${classes.map(shown).join(", ")}), or explain the predicted labels with permutationImportance() and predictionType: "labels".`);
        if (response !== null) throw fail("INVALID_OPTION", "TargetIndex", "Give classLabel or response, not both.");
        const place = classPlace(classLabel, classes);
        this.#score = { kind, place, count: classes.length };
        this.outputKind = "class-score";
        this.scoreDefinition = SCORES[kind]?.(place, classes.length) ?? GENERAL_SCORE;
      }
      this.model = model;
      this.response = response;
      this.classLabel = classLabel;
      this.predictionType = predictionType;
      this.axis = isFunction ? null : (model.axis ?? fitted.axis ?? null);
      this.numFeaturesIn = this.axis?.length ?? null;
      this.responseName = isFunction || classes ? null : (fitted.responseName ?? null);
      this.responseUnit = isFunction || classes ? null : (fitted.responseUnit ?? null);
      const { outputKind, scoreDefinition } = this;
      this.provenance = Object.freeze({ modelClass: kind, fullPipeline: Array.isArray(fitted.steps), outputKind, response, classLabel, scoreDefinition });
      Object.freeze(this);
    }

    /** What is explained, as plain data. */
    describe() {
      return { op: "PredictionGateway", version: 1, ...this.provenance };
    }

    /** The chosen output for every row of `dataset`: { ids, values }, or { ids, labels } with predictionType: "labels". */
    async predict(dataset) {
      checkDataset(dataset, "What predict() is given");
      dataset = stable(dataset);
      const output = await this.predicted(dataset);
      return { ids: dataset.ids.slice(), [this.outputKind === "class-label" ? "labels" : "values"]: output };
    }

    /** As predict(), of a dataset that nobody changes, and the bare list. */
    async predicted(dataset) {
      const { rows } = dataset;
      if (this.axis && !sameAxis(this.axis, dataset.axis)) {
        const ends = (axis, unit) => `${axis.length} variables, ${axis[0]} to ${axis[axis.length - 1]} ${unit ?? ""}`.trim();
        throw fail("AXIS_MISMATCH", "FeatureWidth", `The model was fitted on ${ends(this.axis, this.model.axisUnit)}; these data have ${ends(dataset.axis, dataset.axisUnit)}.`);
      }
      const output = await (typeof this.model === "function" ? this.model(dataset) : this.model.predict(dataset));
      if (this.outputKind === "class-label") return labelsOf(output, rows);
      if (this.#score) {
        const { kind, place, count } = this.#score;
        return numbersOf(scoresOf(kind, output, place, count, rows), dataset.ids).values;
      }
      const { values, width } = numbersOf(output, dataset.ids);
      if (this.response === null && width > 1) throw fail("INVALID_OPTION", "TargetRequired", `The model predicts ${width} responses: say which one to explain in response, 0 to ${width - 1}.`);
      const place = this.response ?? 0;
      if (place >= width) throw fail("INVALID_OPTION", "TargetIndex", `The model predicts ${width === 1 ? "one response, response: 0" : `${width} responses, 0 to ${width - 1}`}; got response ${place}.`);
      return width === 1 ? values : Float64Array.from({ length: rows }, (_, i) => values[i * width + place]);
    }
  }

  return {
    predictionGateway: async (model, options = {}) => new PredictionGateway(model, options),
  };
}
