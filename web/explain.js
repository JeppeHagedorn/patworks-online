// Explaining a fitted model (PATworks' patworks.explain): what one output of it,
// a response or the score of one class, does with the spectra. patworks.js
// loads this file with the first call; the engine (explain.rs, in the module of
// the later families) draws the orders, sets the grids and sums up. No DOM, and
// nothing is fitted here.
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
  RandomForestClassifier: () => "share of the trees' votes for the selected class (probabilities of predict()); not a calibrated probability",
  GradientBoostingClassifier: () => "boosted trees' score of the selected class before the softmax (decision of predict()), of any size and sign; not a probability",
};
const GENERAL_SCORE = "unmodified model class score; not assumed calibrated probability";

/** PATworks' names of the fitted models that wrap another and say no name of their own. (The `method` of a conformal model is how it takes its groups.) */
const WRAPPERS = { FittedConformal: "SplitConformalRegressor", FittedBiasCorrected: "BiasCorrectedRegressor" };

const isList = (value) => Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));

export function functions({ Dataset, PatworksError, checkDataset, declared, declaredModel, engine, isPlainObject, labelsOf: labelsGiven, matlabNumberLabel, metricDefinition, nativeScore, onlyOptions, requireFiniteSpectra, rowWeights, sameAxis, scoreResponse, shown, sortedCodes, stable, wholeAtLeast, wholeNumber }) {
  /** A refusal with PATworks' identifier. */
  const fail = (code, id, message, details = {}) => new PatworksError(code, `${message} (patworks:explain:${id})`, { ...details, id: `patworks:explain:${id}` });

  /** A model and those it is made of: the members of an ensemble, the one below an interval, a bias correction or a transfer. */
  const inside = (model) => [model, ...[...(model.members ?? []), ...(typeof model.model?.predict === "function" && model.model.axis ? [model.model] : [])].flatMap(inside)];

  /** Every step before the models of it, those in branches too. */
  const stepsOf = (model) => inside(model).flatMap((m) => m.steps ?? []).flatMap((step) => [step, ...(step.views ?? []).flat()]);

  /** Whether a step (its declaration) reads more of the rows it is applied to than their spectra: their group, or a column about the samples. */
  const readsNewRows = ({ rows, columns, columnsAt }) => rows?.some(({ at }) => at !== "fit") || (columns?.length > 0 && columnsAt !== "fit");

  /** An axis in a message. */
  const axisWords = (axis, unit) => `${axis.length} variables, ${axis[0]} to ${axis[axis.length - 1]} ${unit ?? ""}`.trim();

  /** Refuse what is no dataset or has no spectra; `what` names it. */
  function checkRows(dataset, what) {
    checkDataset(dataset, what);
    if (!dataset.rows) throw new PatworksError("EMPTY", `${what} has no spectra.`);
  }

  /** Refuse spectra with gaps, also for a model that fills them, and say how to get rid of them. */
  function checkWhole(dataset, what) {
    try {
      requireFiniteSpectra(dataset, what);
    } catch (error) {
      if (dataset.X.some(Number.isNaN)) {
        error.message += ` An explanation changes some values of a spectrum and keeps the others, so it needs them all, also of a model that fills gaps. Leave these spectra out, or fill their gaps first: const imputer = await pw.fittedImputer().fit(calibration); await imputer.transform(dataset).`;
      }
      throw error;
    }
  }

  /** Refuse what cannot be explained: no fitted model, a disposed one, one that takes no dataset, one whose rows depend on each other. */
  function checkModel(model) {
    if (typeof model === "function") return;
    // (A gateway of a gateway would forget which number it is.)
    if (model instanceof PredictionGateway) throw fail("INVALID_OPTION", "UnfittedModel", `This is a gateway already (${model.outputKind}): give it to the function that explains as it is, or make another of its model: pw.predictionGateway(gateway.model, { ... }).`);
    if (Array.isArray(model?.blockNames)) throw new PatworksError("UNSUPPORTED_MODEL", "A model of several blocks predicts from blocks and not from one dataset. Give a function that makes the blocks: (dataset) => fitted.predict({ ... }).");
    if (typeof model?.predict !== "function") {
      throw fail("NOT_FITTED", "UnfittedModel", `Give a fitted model, or a function (dataset) => one number per row.${typeof model?.fit === "function" ? " This one is not fitted yet: const fitted = await template.fit(calibration)." : ""}`);
    }
    const models = inside(model);
    if (models.some((m) => ("model" in m && !m.model) || ("handle" in m && !m.handle) || m.disposed)) throw new PatworksError("STALE_HANDLE", "This fitted model was disposed.");
    const mixing = stepsOf(model).find((step) => declared(step).mixesRows);
    if (mixing) throw new PatworksError("UNSUPPORTED_MODEL", `An explanation needs a model that predicts each spectrum on its own; ${mixing.op} works across the rows, so a prediction depends on the spectra beside it.`);
  }

  /** The place of `label` among the classes of a model; a number finds the class of that name. */
  function classPlace(label, classes) {
    const place = classes.findIndex((c) => c === label || (typeof c === "string" && typeof label === "number" && c === matlabNumberLabel(label)));
    if (place < 0) throw fail("UNKNOWN_CLASS", "ClassLabel", `classLabel must be one of the classes of the model (${classes.map(shown).join(", ")}); got ${shown(label)}.`);
    return place;
  }

  /** Whether `model` says inside or outside of a boundary, 1 or -1 (oneClassSvm()): it has labels, and no classes. PATworks explains these labels as numbers. */
  const isBoundary = (model) => declaredModel({ op: (model.transfer ? model.model : model).modelType }).kind === "detector";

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
    // PATworks takes what predict() of a classifier gives second: here `decision`, or `scores` where there is none. (The
    // decision of discriminantAnalysis() leaves out what all classes share, which differs from row to row.)
    const given = [kind === "discriminantAnalysis" ? null : p.decision, p.scores, p.probabilities].filter(Boolean);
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
      const kind = isFunction ? "function" : (fitted.modelType ?? WRAPPERS[fitted.constructor?.name] ?? fitted.method ?? fitted.constructor.name);
      const classes = !isFunction && fitted.classes?.length ? fitted.classes : null;
      this.outputKind = labels ? "class-label" : "response";
      this.scoreDefinition = labels ? "original predicted class labels" : "numeric model response";
      if (isFunction && classLabel !== null) throw fail("INVALID_OPTION", "ClassLabel", "A function must return the number to explain, one per row; leave out classLabel.");
      if (!isFunction && labels && !classes) throw fail("UNSUPPORTED_MODEL", "ClassificationRequired", `predictionType: "labels" needs a fitted classifier, or a function that returns one label per row; this model is ${kind}${isBoundary(model) ? ", whose 1 (inside) and -1 (outside) are explained as numbers: leave out predictionType" : ""}.`);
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
      const several = !isFunction && !classes && fitted.responseNames?.length > 1; // (of the one that is explained)
      if (several && response === null) throw fail("INVALID_OPTION", "TargetRequired", `The model predicts ${fitted.responseNames.length} responses: say which one to explain in response, 0 to ${fitted.responseNames.length - 1}.`);
      if (several && response >= fitted.responseNames.length) throw fail("INVALID_OPTION", "TargetIndex", `The model predicts ${fitted.responseNames.length} responses, 0 to ${fitted.responseNames.length - 1}; got response ${response}.`);
      this.responseName = isFunction || classes ? null : ((several ? fitted.responseNames[response] : fitted.responseName) ?? null);
      this.responseUnit = isFunction || classes ? null : ((several ? fitted.responseUnits?.[response] : fitted.responseUnit) ?? null);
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
      checkRows(dataset, "What predict() is given");
      dataset = stable(dataset);
      const output = await this.predicted(dataset);
      return { ids: dataset.ids.slice(), [this.outputKind === "class-label" ? "labels" : "values"]: output };
    }

    /** Refuse data on another axis than that of the model. */
    checkAxis(dataset) {
      if (this.axis && !sameAxis(this.axis, dataset.axis)) {
        throw fail("AXIS_MISMATCH", "FeatureWidth", `The model was fitted on ${axisWords(this.axis, this.model.axisUnit)}; these data have ${axisWords(dataset.axis, dataset.axisUnit)}.`);
      }
    }

    /** As predict(), of a dataset that nobody changes, and the bare list. */
    async predicted(dataset) {
      const { rows } = dataset;
      this.checkAxis(dataset);
      const output = await (typeof this.model === "function" ? this.model(dataset) : this.model.predict(dataset));
      if (this.outputKind === "class-label") return labelsOf(output, rows);
      if (this.#score) {
        const { kind, place, count } = this.#score;
        return numbersOf(scoresOf(kind, output, place, count, rows), dataset.ids).values;
      }
      const { values, width } = numbersOf(isBoundary(this.model) ? output.labels : output, dataset.ids);
      if (this.response === null && width > 1) throw fail("INVALID_OPTION", "TargetRequired", `The model predicts ${width} responses: say which one to explain in response, 0 to ${width - 1}.`);
      const place = this.response ?? 0;
      if (place >= width) throw fail("INVALID_OPTION", "TargetIndex", `The model predicts ${width === 1 ? "one response, response: 0" : `${width} responses, 0 to ${width - 1}`}; got response ${place}.`);
      return width === 1 ? values : Float64Array.from({ length: rows }, (_, i) => values[i * width + place]);
    }
  }

  /** The gateway of what an explanation is given: a gateway, or the model with the options that make one. Data on another axis than the model are refused here, before the budget is looked at and anything predicted. */
  function gatewayOf(model, dataset, { response = null, classLabel = null, predictionType = "numeric" }) {
    const isGateway = model instanceof PredictionGateway;
    const fixed = (what) => fail("INVALID_OPTION", "GatewayOptions", `The gateway has fixed what is explained (${model.outputKind}): ${what}`);
    if (isGateway && (response !== null || classLabel !== null)) throw fixed(`leave out ${response === null ? "classLabel" : "response"}, or give the model instead of the gateway.`);
    if (isGateway && predictionType !== "numeric" && predictionType !== model.predictionType) throw fixed(`predictionType ${shown(predictionType)} needs a gateway made with it.`);
    const gateway = isGateway ? model : new PredictionGateway(model, { response, classLabel, predictionType });
    gateway.checkAxis(dataset);
    return gateway;
  }

  /** Refuse a gateway of labels: `why` it cannot be explained so. */
  function requireNumber(gateway, why) {
    if (gateway.outputKind === "class-label") throw fail("INVALID_OPTION", "ContinuousRequired", `${why}: explain the score of a class (classLabel), or the labels with permutationImportance().`);
  }

  /** The columns of `dataset` whose place on the axis is in the range { start, end }, both ends in. */
  function columnsWithin(range, { axis, axisUnit }, wrong) {
    const { start, end, ...rest } = range;
    if (!Number.isFinite(start) || !Number.isFinite(end) || Object.keys(rest).length) throw wrong(`a range is { start, end }, two numbers on the axis; got ${JSON.stringify(range)}.`);
    const columns = Array.from(axis.keys()).filter((c) => axis[c] >= Math.min(start, end) && axis[c] <= Math.max(start, end));
    if (!columns.length) throw wrong(`no variable lies from ${start} to ${end}; the axis has ${axisWords(axis, axisUnit)}.`);
    return columns;
  }

  /** variableGroups as lists of columns, each column in one group at most (`complete`: in exactly one), with their names and where each lies on the axis. */
  function columnGroups(given, givenNames, dataset, complete) {
    const { axis, cols } = dataset;
    const wrong = (message) => fail("INVALID_OPTION", "Groups", message);
    const all = given === null || (isList(given) && !given.length);
    if (!all && !(Array.isArray(given) && given.every((group) => isList(group) || isPlainObject(group)))) {
      throw wrong("variableGroups must be a list of groups, each a list of columns counted from 0 or a range on the axis: [[0, 1, 2], { start: 1200, end: 1300 }].");
    }
    const owner = new Uint32Array(cols);
    const groups = all
      ? Array.from({ length: cols }, (_, c) => [c])
      : given.map((group, k) => {
          const here = (message) => wrong(`Group ${k + 1} of variableGroups: ${message}`);
          const columns = isList(group) ? Array.from(group) : columnsWithin(group, dataset, here);
          if (!columns.length) throw here("it holds no variable.");
          for (const c of columns) {
            if (!Number.isInteger(c) || c < 0 || c >= cols) throw here(`columns are whole numbers from 0 to ${cols - 1}; got ${shown(c)}.`);
            if (owner[c]) throw here(`column ${c} (${axis[c]}) is ${owner[c] === k + 1 ? "in it twice" : `in group ${owner[c]} too`}; a variable belongs to one group at most.`);
            owner[c] = k + 1;
          }
          return columns;
        });
    if (complete && !all) {
      const left = Array.from(owner.keys()).filter((c) => !owner[c]);
      if (left.length) throw fail("INVALID_OPTION", "GroupPartition", `The groups must hold every variable once, as the parts add up to the whole prediction; ${left.length} of ${cols} are in none, the first is column ${left[0]} (${axis[left[0]]}). Put the rest in a group of its own.`);
    }
    const names = givenNames === null || (isList(givenNames) && !givenNames.length) ? groups.map((_, k) => `group_${k + 1}`) : givenNames;
    if (!Array.isArray(names) || names.length !== groups.length || !names.every((name) => typeof name === "string" && name.length)) {
      throw wrong(`variableGroupNames must be a list of ${groups.length} texts, one per group and none empty.`);
    }
    const ranges = groups.map((columns) => {
      const [first, last] = columns.reduce(([a, b], c) => [Math.min(a, c), Math.max(b, c)], [cols, 0]);
      return { start: axis[first], end: axis[last] };
    });
    return { groups, names: names.slice(), ranges };
  }

  /** What a result says of its groups, under both of PATworks' names, and the axis that they lie on. */
  const groupFields = ({ groups, names, ranges }, { axis, axisName, axisUnit }) => ({ groups, groupNames: names, variableGroups: groups, variableGroupNames: names, groupRanges: ranges, axis: axis.slice(), axisName, axisUnit });

  /** Predictions through `gateway`, counted; refused before the first of them when `required` rows are more than `maximum` allows. `sum`: how they come about. */
  function evaluator(gateway, maximum, required, sum, less) {
    if (!Number.isInteger(maximum) || maximum < 1) throw fail("INVALID_OPTION", "Budget", `maxEvaluations must be a whole number of at least 1; got ${shown(maximum)}.`);
    if (required > maximum) throw fail("TOO_LARGE", "Budget", `This asks the model for ${required} predictions (${sum}), and maxEvaluations allows ${maximum}. ${less}, or raise maxEvaluations.`);
    const work = { predictionRows: 0, predictionCalls: 0, maxEvaluations: maximum, fits: 0 };
    /**
     * The predictions of a dataset. When the model refuses it, the error says `how`
     * it was changed from the spectra as measured; not when it refuses those too:
     * `measured` are they, where it has not been asked for them yet (within the
     * maximum, which leaves room for it whenever the first call of several fails).
     */
    const predict = async (dataset, how = "", measured = null) => {
      work.predictionRows += dataset.rows;
      work.predictionCalls++;
      try {
        return await gateway.predicted(dataset);
      } catch (error) {
        if (!how || !(error instanceof PatworksError)) throw error;
        if (measured && work.predictionRows + measured.rows <= maximum) await gateway.predicted(withSpectra(measured, measured.X.slice(), gateway));
        error.message = `With ${how}: ${error.message}`;
        throw error;
      }
    };
    return { predict, work };
  }

  /** One true value per row, to score the predictions with: numbers, or labels where labels are explained. */
  function truthOf(reference, gateway, dataset) {
    const { rows, ids } = dataset;
    const labels = gateway.outputKind === "class-label";
    if (reference === null && gateway.outputKind === "class-score") {
      throw fail("INVALID_OPTION", "Response", 'The score of a class has no reference values: give in reference what it should be, one number per row, with a scoring that suits it. Or explain the predicted classes: predictionType: "labels".');
    }
    if (reference === null && isBoundary(gateway.model)) {
      throw fail("INVALID_OPTION", "Response", `The model predicts 1 for a sample inside its boundary and -1 for one outside, and the reference values of the data say something else: give in reference what it should be, 1 or -1 for each row.`);
    }
    // (of a dataset with several responses the one that is explained, by its name)
    const own = () => (dataset.responseNames.length > 1 && gateway.response !== null && gateway.responseName ? dataset.response(gateway.responseName) : dataset).y;
    const given = reference ?? (labels ? dataset.classes : own());
    if (given === null) throw fail("INVALID_LABELS", "Response", "Labels are scored against the class of each row: give a dataset with classes (pw.datasets.withClasses), or one label per row in reference.");
    if (!isList(given) || given.length !== rows) throw fail(labels ? "INVALID_LABELS" : "SHAPE_MISMATCH", "Response", `reference must hold one ${labels ? "label" : "number"} per row (${rows})${isList(given) ? `; got ${given.length}` : ""}.`);
    const values = Array.from(given);
    const good = labels ? (v) => (typeof v === "string" && v !== "") || typeof v === "boolean" || Number.isFinite(v) : Number.isFinite;
    const bad = values.flatMap((v, i) => (good(v) ? [] : [ids[i]]));
    if (bad.length) throw fail(labels ? "INVALID_LABELS" : "NON_FINITE", "Response", `These rows have no ${labels ? "class" : "reference value"}: ${bad.join(", ")}. Leave them out.`, { ids: bad });
    return labels ? values : Float64Array.from(values);
  }

  /** The labels that a metric compares: true and false as 1 and 0, as PATworks' metrics count them, and refused beside other labels, as there. */
  function comparable(truth, predicted) {
    const isLogical = (v) => typeof v === "boolean";
    const given = [truth, predicted].flat().filter((v) => v !== null);
    if (!given.some(isLogical)) return [truth, predicted];
    if (!given.every(isLogical)) throw new PatworksError("INVALID_LABELS", `The reference and the model must give labels of one kind; got ${given.find(isLogical)} beside ${shown(given.find((v) => !isLogical(v)))}. (patworks:metrics:InvalidLabels)`);
    return [truth, predicted].map((labels) => labels.map((v) => (v === null ? null : Number(v))));
  }

  /** How predictions are scored against `truth`: { name, direction, score(predicted, of what) }. */
  function scorer(scoring, direction, labels, truth, weights) {
    if (!["auto", "minimize", "maximize"].includes(direction)) throw new PatworksError("INVALID_OPTION", `direction must be "auto", "minimize" or "maximize"; got ${shown(direction)}.`);
    const own = typeof scoring === "function";
    let name = "callback";
    if (own) {
      if (direction === "auto") throw fail("MISSING_DIRECTION", "Direction", 'A scoring function needs direction: "minimize" when a low value is good (an error), "maximize" when a high one is.');
    } else {
      const metric = metricDefinition(scoring === "auto" ? (labels ? "accuracy" : "rmse") : scoring);
      name = metric.name;
      if ((metric.task === "classification") !== labels) {
        throw fail("INVALID_OPTION", "Metric", labels ? `${name} compares numbers, and labels are explained: use "accuracy", "balancedAccuracy", "mcc" or a function.` : `${name} compares labels, and a number is explained: use a metric of numbers such as "rmse", or explain the labels with predictionType: "labels".`);
      }
      if (direction === "auto") direction = metric.direction;
      if (direction === "none") throw fail("MISSING_DIRECTION", "Direction", `${name} has a value to reach and no better direction: use a scoring function with a direction, such as its distance from that value.`);
    }
    const value = (predicted) => {
      if (own) return weights ? scoring(truth.slice(), predicted, weights.slice()) : scoring(truth.slice(), predicted);
      if (!labels) return scoreResponse(truth, predicted, weights)[name];
      const [known, said] = comparable(truth, predicted);
      return nativeScore(known, said, name, weights);
    };
    const score = async (predicted, what) => {
      const found = await value(predicted);
      if (!Number.isFinite(found)) throw fail("INVALID_SCORE", "Metric", `A score must be one finite number; ${own ? "the scoring function" : name} gives ${shown(found)} for ${what}.`);
      return found;
    };
    return { name, direction, score };
  }

  /** The block of each row as a code from 0, in the order of the labels. */
  function blockCodes(given, dataset) {
    const labels = labelsGiven(dataset, given, "rowBlocks");
    if (labels === null || (isList(labels) && !labels.length)) return new Uint32Array(dataset.rows);
    const good = (v) => (typeof v === "string" && v !== "") || typeof v === "boolean" || Number.isFinite(v);
    if (!isList(labels) || labels.length !== dataset.rows || !Array.from(labels).every(good)) {
      throw fail("INVALID_LABELS", "RowBlocks", `rowBlocks must hold one label per row (${dataset.rows}) and none missing, or be the name of a column, or true for the groups of the dataset.`);
    }
    return sortedCodes(Array.from(labels)).codes;
  }

  function checkProgress(onProgress) {
    if (onProgress !== null && typeof onProgress !== "function") throw new PatworksError("INVALID_OPTION", "onProgress must be a function.");
  }

  /** The two options that every drawn explanation has. */
  function checkRun(seed, onProgress) {
    wholeNumber(seed, "seed", 0, 4294967295);
    checkProgress(onProgress);
  }

  /** `spectra` (row-major) on the axis of `like`, with these `ids`, what else is known of the `rows`, and no reference values. */
  function unlabelled({ name, axis, axisName, axisUnit }, spectra, ids, rows) {
    return new Dataset({ name, axis, axisName, axisUnit, responseName: "", responseUnit: "", X: spectra, y: new Float64Array(ids.length).fill(NaN), ids, source: null, ...rows });
  }

  /**
   * `dataset` with other values: its batches and columns stay, and the model does
   * not see what it should say. Before a regression the classes are a column
   * about the samples as any other, which a step may read.
   */
  function withSpectra(dataset, spectra, { model, outputKind }) {
    const { ids, roles, sourceRows, groups, groupName, classes, className, samples, source } = dataset;
    const known = outputKind === "response" && typeof model !== "function" ? { classes, className } : {};
    return unlabelled(dataset, spectra, ids, { roles, sourceRows, groups, groupName, ...known, samples, source });
  }

  /** A result that the engine finds too large for a number, in its words. */
  function summed(run) {
    try {
      return run();
    } catch (error) {
      throw new PatworksError("NON_FINITE_OUTPUT", error?.message ?? String(error), { id: "patworks:explain:Numerics" });
    }
  }

  /** The mean of `count` values from `from` on. */
  function mean(values, from, count) {
    let sum = 0;
    for (let k = from; k < from + count; k++) sum += values[k];
    return sum / count;
  }

  /** `flat` as lists of `size`. */
  const listsOf = (flat, size) => Array.from({ length: flat.length / size }, (_, k) => flat.slice(k * size, (k + 1) * size));

  /** How much worse a model scores when a group of variables changes places between the spectra: see permutationImportance() in patworks.js. */
  async function permutationImportance(model, dataset, options = {}) {
    const f = "permutationImportance()";
    onlyOptions(f, options, ["variableGroups", "variableGroupNames", "numRepeats", "seed", "rowBlocks", "scoring", "direction", "weights", "sampleWeights", "reference", "response", "classLabel", "predictionType", "maxEvaluations", "onProgress"]);
    checkRows(dataset, `What ${f} is given beside the model`);
    [dataset, options] = stable([dataset, options]);
    const { variableGroups = null, variableGroupNames = null, numRepeats = 10, seed = 2300, rowBlocks = null, scoring = "auto", direction = "auto", weights = null, sampleWeights = null, reference = null, maxEvaluations = 100000, onProgress = null } = options;
    wholeAtLeast(f, "numRepeats", numRepeats, 1);
    checkRun(seed, onProgress);
    if (weights !== null && sampleWeights !== null) throw new PatworksError("INVALID_OPTION", "Give the weights once, not as weights and sampleWeights.");
    checkWhole(dataset, f);
    const { X, rows, cols, ids } = dataset;
    const columns = columnGroups(variableGroups, variableGroupNames, dataset, false);
    const { groups, names } = columns;
    const gateway = gatewayOf(model, dataset, options);
    const truth = truthOf(reference, gateway, dataset);
    const w = rowWeights(weights ?? sampleWeights, rows, "patworks:metrics:InvalidWeights");
    const total = groups.length * numRepeats;
    const { predict, work } = evaluator(gateway, maxEvaluations, rows * (1 + total), `${rows} spectra, as they are and with ${groups.length} groups shuffled ${numRepeats} times`, "Join variables in fewer variableGroups, take fewer numRepeats");
    const metric = scorer(scoring, direction, gateway.outputKind === "class-label", truth, w);
    const orders = listsOf(engine().explainRowOrders(blockCodes(rowBlocks, dataset), numRepeats, seed), rows);

    const baseline = await metric.score(await predict(withSpectra(dataset, X.slice(), gateway)), "the spectra as they are");
    const permuted = new Float64Array(total);
    let done = 0;
    for (const [g, group] of groups.entries()) {
      for (const [r, order] of orders.entries()) {
        const changed = X.slice();
        for (let i = 0; i < rows; i++) for (const c of group) changed[i * cols + c] = X[order[i] * cols + c];
        permuted[done] = await metric.score(await predict(withSpectra(dataset, changed, gateway), `${names[g]} shuffled (repeat ${r + 1})`), `the spectra with ${names[g]} shuffled (repeat ${r + 1})`);
        done++;
        if (onProgress) await onProgress({ stage: "permutations", done, total });
      }
    }
    const summary = listsOf(engine().explainImportance(baseline, permuted, groups.length, numRepeats, metric.direction === "maximize"), numRepeats + 2);
    return {
      method: "group-predictor-permutation",
      ...groupFields(columns, dataset),
      baselineScore: baseline,
      permutedScores: listsOf(permuted, numRepeats),
      importance: summary.map((row) => row.slice(0, numRepeats)),
      meanImportance: Float64Array.from(summary, (row) => row[numRepeats]),
      standardDeviation: Float64Array.from(summary, (row) => row[numRepeats + 1]),
      variabilityKind: "repeat-standard-deviation",
      metric: metric.name,
      scoring: metric.name,
      direction: metric.direction,
      ids: ids.slice(),
      rowPermutations: orders,
      seed,
      responseName: gateway.responseName,
      responseUnit: gateway.responseUnit,
      work,
      provenance: gateway.provenance,
    };
  }

  /** Spectra of which nothing is known but their ids: a mixture of two belongs to neither. */
  const bare = (like, spectra, ids) => unlabelled(like, spectra, ids, { roles: ids.map(() => "explained"), sourceRows: ids.map((_, i) => i) });

  /** The most rows that one call asks a model for: many coalitions together save calls, and a report comes often enough. */
  const BATCH = 256;

  /** The parts of single predictions that groups of variables are answerable for: see permutationShapley() in patworks.js. */
  async function permutationShapley(model, dataset, background, options = {}) {
    const f = "permutationShapley()";
    onlyOptions(f, options, ["variableGroups", "variableGroupNames", "numPermutations", "seed", "response", "classLabel", "maxEvaluations", "onProgress"]);
    checkRows(dataset, `What ${f} explains the predictions of`);
    checkRows(background, `The background of ${f}`);
    [dataset, background, options] = stable([dataset, background, options]);
    const { variableGroups = null, variableGroupNames = null, numPermutations = 64, seed = 2300, maxEvaluations = 200000, onProgress = null } = options;
    wholeAtLeast(f, "numPermutations", numPermutations, 1);
    checkRun(seed, onProgress);
    checkWhole(dataset, `${f}, the spectra to explain`);
    checkWhole(background, `${f}, the background`);
    const { X, rows, cols, ids } = dataset;
    if (!sameAxis(dataset.axis, background.axis)) throw fail("AXIS_MISMATCH", "FeatureWidth", `The spectra to explain have ${axisWords(dataset.axis, dataset.axisUnit)}, the background has ${axisWords(background.axis, background.axisUnit)}; both must have the same axis.`);
    const columns = columnGroups(variableGroups, variableGroupNames, dataset, true);
    const { groups } = columns;
    const count = groups.length;
    const limits = [
      [rows, 32, "spectra to explain", "explain some of them: dataset.take([0, 1, 2])"],
      [background.rows, 64, "spectra in the background", "take some that stand for all: pw.selectSamples()"],
      [count, 32, "groups of variables", "join neighbours to bands in variableGroups"],
      [numPermutations, 512, "permutations", "lower numPermutations"],
    ].filter(([given, most]) => given > most);
    if (limits.length) throw fail("TOO_LARGE", "Limits", `Too much for one run: ${limits.map(([given, most, what, advice]) => `${given} ${what}, at most ${most} (${advice})`).join("; ")}.`);
    const gateway = gatewayOf(model, dataset, options);
    requireNumber(gateway, "A label has no parts that add up");
    const reads = typeof gateway.model === "function" ? null : stepsOf(gateway.model).find((step) => readsNewRows(declared(step)));
    if (reads) throw new PatworksError("UNSUPPORTED_MODEL", `${reads.op} reads what is known of a sample beside its spectrum, and a mixture of two spectra belongs to neither sample. Give a function that says what it is to be: (dataset) => fitted.predict(...).`);
    const m = background.rows;
    const total = rows * numPermutations * (count - 1);
    const { predict, work } = evaluator(gateway, maxEvaluations, m + rows + total * m, `${rows} spectra × ${numPermutations} permutations × ${count - 1} steps × ${m} spectra of the background, and ${m + rows} as they are`, "Take fewer groups, fewer numPermutations or fewer spectra");

    const base = mean(await predict(bare(background, background.X.slice(), background.ids.slice())), 0, m);
    const prediction = await predict(bare(dataset, X.slice(), ids.slice()));
    const drawn = engine().explainGroupOrders(count, numPermutations, seed);
    const orders = listsOf(drawn, count);
    // One coalition: the background with the values of the row in the groups replaced so far.
    const means = new Float64Array(total);
    const most = Math.max(1, Math.floor(BATCH / m));
    let done = 0;
    let batch = null; // the coalitions of the next call: { spectra, names, size }
    const place = (coalition, what) => {
      batch ??= { spectra: new Float64Array(Math.min(most, total - done) * m * cols), names: [], size: 0 };
      batch.spectra.set(coalition, batch.size * m * cols);
      for (const id of background.ids) batch.names.push(what(id));
      batch.size++;
    };
    const finish = async () => {
      const { spectra, names, size } = batch;
      batch = null;
      const predicted = await predict(bare(dataset, spectra, names));
      for (let k = 0; k < size; k++) means[done + k] = mean(predicted, k * m, m);
      done += size;
      if (onProgress) await onProgress({ stage: "coalitions", done, total });
    };
    const coalition = new Float64Array(m * cols);
    for (const [o, order] of orders.entries()) {
      for (let row = 0; row < rows; row++) {
        coalition.set(background.X);
        for (let step = 0; step < count - 1; step++) {
          for (const c of groups[order[step]]) for (let k = 0; k < m; k++) coalition[k * cols + c] = X[row * cols + c];
          place(coalition, (id) => `${ids[row]} in ${id} (permutation ${o + 1}, step ${step + 1})`);
          if (batch.size === most || done + batch.size === total) await finish();
        }
      }
    }

    const sums = summed(() => engine().explainShapley(base, prediction, drawn, count, means));
    const size = rows * count;
    return {
      method: "empirical-interventional-group-permutation",
      conditional: false,
      ...groupFields(columns, dataset),
      baseValue: base,
      prediction,
      values: listsOf(sums.slice(0, size), count),
      meanAbsoluteValue: sums.slice(2 * size),
      standardDeviation: listsOf(sums.slice(size, 2 * size), count),
      variabilityKind: "permutation-path-standard-deviation",
      numPermutations,
      backgroundCount: m,
      queryCount: rows,
      groupOrders: orders,
      ids: ids.slice(),
      backgroundIds: background.ids.slice(),
      seed,
      responseName: gateway.responseName,
      responseUnit: gateway.responseUnit,
      work,
      provenance: gateway.provenance,
    };
  }

  /** The most values of a grid, and the most bins. */
  const MOST = 128;

  /** The one variable of an effect: { feature, values }, its column and what the spectra have there. One of a group is refused. */
  function oneVariable(feature, variableGroups, dataset) {
    const { X, axis, axisUnit, rows, cols } = dataset;
    if (!Number.isInteger(feature) || feature < 0 || feature >= cols) {
      const place = axis[cols >> 1];
      const step = +Math.abs(place - axis[(cols >> 1) - 1]).toPrecision(2); // (NaN: there is one variable, and no place to look for)
      const recipe = step ? ` The column of a place on the axis: dataset.axis.indexOf(${place}), where the axis has exactly that value; else the first within ${`${step} ${axisUnit ?? ""}`.trim()} of it: dataset.axis.findIndex((v) => Math.abs(v - ${place}) <= ${step}).` : "";
      throw fail("INVALID_OPTION", "Feature", `feature must be the column of one variable, a whole number from 0 to ${cols - 1}; got ${shown(feature)}${feature === -1 ? ", which indexOf() gives for a value that is not on the axis" : ""}.${recipe}`);
    }
    if (variableGroups !== null) {
      const { groups } = columnGroups(variableGroups, null, dataset, false);
      const at = groups.findIndex((group) => group.length > 1 && group.includes(feature));
      if (at >= 0) throw fail("INVALID_OPTION", "GroupedFeature", `Column ${feature} (${axis[feature]}) is in group ${at + 1} of variableGroups, ${groups[at].length} variables that belong together, and an effect changes one variable alone. Take a variable of no group, or explain the group with permutationImportance() or permutationShapley().`);
    }
    return { feature, values: Float64Array.from({ length: rows }, (_, i) => X[i * cols + feature]) };
  }

  /** `values` as numbers, each larger than the one before, `least` to `most` of them; refused as `rule` says. */
  function rising(values, least, most, rule) {
    const wrong = (found) => fail("INVALID_OPTION", "Grid", `${rule}; ${found}.`);
    if (!isList(values)) throw wrong(`got ${shown(values)}`);
    if (values.length < least || values.length > most) throw wrong(`got ${values.length}`);
    const at = Array.from(values).findIndex((v, k) => !(Number.isFinite(v) && (k === 0 || v > values[k - 1])));
    if (at >= 0) throw wrong(`number ${at + 1} is ${shown(values[at])}${at ? `, after ${shown(values[at - 1])}` : ""}`);
    return Float64Array.from(values);
  }

  /** What the results of both effects say of the variable and the output. */
  const effectFields = (feature, dataset, gateway, work) => ({
    axisValue: dataset.axis[feature],
    axisName: dataset.axisName,
    axisUnit: dataset.axisUnit,
    ids: dataset.ids.slice(),
    responseName: gateway.responseName,
    responseUnit: gateway.responseUnit,
    work,
    provenance: gateway.provenance,
  });

  /** A copy of the spectra of `dataset` with column `feature` as `value(row)` says. */
  function changed({ X, rows, cols }, feature, value) {
    const out = X.slice();
    for (let i = 0; i < rows; i++) out[i * cols + feature] = value(i);
    return out;
  }

  /** The prediction of every spectrum with one variable at each value of a grid: see partialDependence() in patworks.js. */
  async function partialDependence(model, dataset, options = {}) {
    const f = "partialDependence()";
    onlyOptions(f, options, ["feature", "grid", "numGridPoints", "variableGroups", "response", "classLabel", "maxEvaluations", "onProgress"]);
    checkRows(dataset, `What ${f} is given beside the model`);
    [dataset, options] = stable([dataset, options]);
    const { feature = 0, grid: given = null, numGridPoints = 15, variableGroups = null, maxEvaluations = 100000, onProgress = null } = options;
    wholeAtLeast(f, "numGridPoints", numGridPoints, 2);
    checkProgress(onProgress);
    checkWhole(dataset, f);
    const { values } = oneVariable(feature, variableGroups, dataset);
    let grid;
    if (given === null || (isList(given) && !given.length)) {
      if (numGridPoints > MOST) throw fail("TOO_LARGE", "Limits", `numGridPoints can be at most ${MOST}; got ${numGridPoints}.`);
      grid = engine().explainQuantiles(values, numGridPoints);
    } else {
      grid = rising(given, 1, MOST, `grid must be a list of at most ${MOST} numbers, each larger than the one before`);
    }
    const gateway = gatewayOf(model, dataset, options);
    requireNumber(gateway, "A label has no curve");
    const { rows } = dataset;
    const { predict, work } = evaluator(gateway, maxEvaluations, rows * grid.length, `${rows} spectra with ${grid.length} values of the variable`, "Take fewer numGridPoints or fewer spectra");

    const predicted = new Float64Array(grid.length * rows);
    for (const [k, value] of grid.entries()) {
      predicted.set(await predict(withSpectra(dataset, changed(dataset, feature, () => value), gateway), `the variable at ${value}`, dataset), k * rows);
      if (onProgress) await onProgress({ stage: "grid", done: k + 1, total: grid.length });
    }
    return {
      method: "raw-interventional-pdp-ice",
      feature,
      grid,
      ice: dataset.ids.map((_, i) => Float64Array.from(grid, (_value, k) => predicted[k * rows + i])),
      partialDependence: Float64Array.from(grid, (_value, k) => mean(predicted, k * rows, rows)),
      referenceCount: rows,
      ...effectFields(feature, dataset, gateway, work),
    };
  }

  /** The changes of the prediction within bins of one variable, added up: see accumulatedLocalEffects() in patworks.js. */
  async function accumulatedLocalEffects(model, dataset, options = {}) {
    const f = "accumulatedLocalEffects()";
    onlyOptions(f, options, ["feature", "numBins", "edges", "variableGroups", "response", "classLabel", "maxEvaluations", "onProgress"]);
    checkRows(dataset, `What ${f} is given beside the model`);
    [dataset, options] = stable([dataset, options]);
    const { feature = 0, numBins = 10, edges: given = null, variableGroups = null, maxEvaluations = 100000, onProgress = null } = options;
    wholeAtLeast(f, "numBins", numBins, 1);
    checkProgress(onProgress);
    checkWhole(dataset, f);
    const { values } = oneVariable(feature, variableGroups, dataset);
    const constant = values.every((v) => v === values[0]);
    let edges;
    if (given === null || (isList(given) && !given.length)) {
      if (numBins > MOST) throw fail("TOO_LARGE", "Limits", `numBins can be at most ${MOST}; got ${numBins}.`);
      edges = engine().explainQuantiles(values, numBins + 1);
    } else {
      const rule = `edges must be a list of 2 to ${MOST + 1} numbers, each larger than the one before, that hold every value of the variable between them`;
      edges = rising(given, 2, MOST + 1, rule);
      const [least, most] = values.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
      if (edges[0] > least || edges.at(-1) < most) throw fail("INVALID_OPTION", "Grid", `${rule}; the values go from ${least} to ${most}, the edges from ${edges[0]} to ${edges.at(-1)}.`);
    }
    const gateway = gatewayOf(model, dataset, options);
    requireNumber(gateway, "A label has no curve");
    const { rows } = dataset;
    const { predict, work } = evaluator(gateway, maxEvaluations, constant ? 0 : 2 * rows, `${rows} spectra, each with the variable at both edges of its bin`, "Take fewer spectra");

    // Of every bin the count, the centre, the local difference, the effect and the segment. (One value: one bin without a width, and nothing to ask the model.)
    let table = [[rows], [values[0]], [0], [0], [1]].map((v) => Float64Array.from(v));
    if (constant) edges = values.slice(0, 1);
    else {
      const bins = engine().explainBins(values, edges);
      const ends = [];
      for (const end of [0, 1]) {
        ends.push(await predict(withSpectra(dataset, changed(dataset, feature, (row) => edges[bins[row] + end]), gateway), `the variable at the ${end ? "upper" : "lower"} edge of its bin`, dataset));
        if (onProgress) await onProgress({ stage: "edges", done: end + 1, total: 2 });
      }
      table = listsOf(summed(() => engine().explainLocalEffects(edges, bins, ends[0], ends[1])), edges.length - 1);
    }
    const [binCounts, binCenters, localDifferences, effects, segment] = table;
    return {
      method: "one-dimensional-binned-ale",
      feature,
      edges,
      binCenters,
      binCounts,
      localDifferences,
      effects,
      segment,
      hasGaps: binCounts.includes(0),
      constantFeature: constant,
      ...effectFields(feature, dataset, gateway, work),
    };
  }

  return {
    accumulatedLocalEffects,
    partialDependence,
    permutationImportance,
    permutationShapley,
    predictionGateway: async (model, options = {}) => new PredictionGateway(model, options),
  };
}
