// Support vector machines (pw.svr(), pw.svmda(), pw.oneClassSvm()): what a
// fitted one can do. patworks.js loads this file with the first fit; the engine
// (crates/patworks-core/src/svm, in the module of the later families) has the
// arithmetic. No DOM.

/** The kernel width as the engine takes it: NaN is "auto". */
const width = (value) => (value === "auto" ? NaN : value);
/** The options that all the machines share, in the order of the bindings. */
const shared = (o) => [o.kernel, width(o.kernelScale), o.degree, o.coef0, o.scale, o.tolerance, o.maxIterations, o.cacheSizeMB];

/**
 * What helps a machine whose solver found no step any more. Platt's stalls on
 * some classes that overlap, far from done (off by 0.2 to 0.4 on beer), where
 * only a useless tolerance would accept it; the other solver ends there.
 */
function wayOut({ stopReason }, { kernel }) {
  if (kernel === "sigmoid") return 'The sigmoid kernel allows that; try kernel: "rbf".';
  return stopReason === "pair-updates-stalled" ? 'Choose solver: "wss2".' : "Raise the tolerance.";
}

/** What to say when the solver stopped before it was done, or null. */
function unfinished(convergence, options) {
  const { converged, iterations, stopReason, kktResidual } = convergence;
  const { tolerance, boxConstraint } = options;
  if (converged) return null;
  const left = `the optimality conditions are still off by ${Number(kktResidual).toPrecision(2)}, and the tolerance is ${tolerance}`;
  if (stopReason === "iteration-limit") return `The solver stopped at its limit of ${iterations} steps before it was done: ${left}. Raise maxIterations${boxConstraint ? "; a smaller boxConstraint also needs fewer steps" : ""}.`;
  return `The solver found no step that helps after ${iterations} of them: ${left}. ${wayOut(convergence, options)}`;
}

/**
 * The same for a fit that nobody looks at, as in the fold of a
 * cross-validation: a list for the `doubts` of the fitted model, which the
 * routes of patworks.js put after the place ("In cross-validation folds 1 and
 * 3 of 5 ..."), so it names no number of one fit alone.
 */
function unfinishedDoubt(convergence, options) {
  const { converged, stopReason } = convergence;
  const { maxIterations, boxConstraint } = options;
  if (converged) return [];
  if (stopReason === "iteration-limit") return [`the solver stopped at its limit of ${maxIterations} steps before it was done, and what an unfinished model says can be far off. Raise maxIterations${boxConstraint ? "; a smaller boxConstraint also needs fewer steps" : ""}.`];
  return [`the solver stopped before it was done, as no step helped any more, and what an unfinished model says can be far off. ${wayOut(convergence, options)}`];
}

/**
 * Whether a number of the solution that divides all the others is 0 as far as
 * the solver can tell: it is known to about the tolerance. (Where the optimum
 * is 0, up to twice the tolerance was found in 400 drawn cases.)
 */
const isNothing = (found, tolerance) => !(Math.abs(found) > 3 * tolerance);
/** Such a number for a message. */
const small = (found) => (found > 0 ? found.toPrecision(2) : "0");

export function functions({ Dataset, FittedRegressor, PatworksError, engine, engineCall, errorOption, families, keepEngine, onlyOptions, preparedRows, regressorError, regressorRows, rowsApart, scoreResponse, setLayout, shown }) {
  const codes = {
    "patworks:outliers:TooFewSamples": "TOO_FEW_ROWS",
    "patworks:classification:ClassWeights": "INVALID_OPTION",
    "patworks:classification:InfeasibleNu": "INVALID_OPTION",
    "patworks:classification:KernelRange": "NUMERICAL_RANGE",
    "patworks:classification:NumericalRange": "NUMERICAL_RANGE",
  };

  /** What the steps before `fitted` said of the rows it has just been given: { warnings }, or nothing. */
  const ofTheRows = ({ preprocessor }) => (preprocessor?.rowWarnings?.length ? { warnings: preprocessor.rowWarnings.slice() } : {});

  /**
   * A machine for each response. Of several `details` has what they share,
   * whether all converged, and perResponse: an entry for each with what is its
   * own, as `details` of one response has it.
   */
  class FittedSvr extends FittedRegressor {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      const last = steps[steps.length - 1];
      this.doubts = [];
      families.everyResponse(this, dataset, (own, y, name) => this.#learned(own, y, name, last));
      keepEngine(this, dataset); // for exportModel()
    }

    /** What to say of a machine: `name` begins it. */
    #learned({ response, convergence, coefficients, fittedEpsilon }, y, name, last) {
      const stopped = unfinished(convergence, last);
      for (const text of unfinishedDoubt(convergence, last)) this.doubts.push(name ? text.replace("the solver", `the solver for ${JSON.stringify(response)}`) : text);
      if (stopped) this.warnings.push(`${name}${stopped}`);
      else if (y.every((v) => v === y[0])) this.warnings.push(`${name}Every calibration sample has the reference value ${y[0]}, so the model predicts that value for every spectrum. It takes samples that differ to learn from.`);
      else if (!coefficients.length) this.warnings.push(`${name}All samples fit in a tube of ± ${Number(fittedEpsilon).toPrecision(3)} around one value, so the model predicts that value for every spectrum. Choose a smaller ${last.type === "nu" ? "tolerance or a larger nu" : "epsilon"}.`);
    }

    /**
     * PATworks' diagnostics(X, Y): the predictions of `dataset` with their
     * residuals (reference - prediction), squares and metrics (as evaluate();
     * null where a reference is missing), and the solution: the support
     * samples with their dual coefficients, bias (in standard deviations of
     * the response), epsilon (half-width of the tube, in its unit) and how the
     * solver ended. Of several responses predictions and residuals are row by
     * row (rows x cols), the squares are summed over a row, and from `metrics`
     * on it is in perResponse, an entry for each.
     */
    async diagnostics(dataset) {
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "diagnostics() of an svr() pipeline needs the samples to look at: diagnostics(dataset).");
      const reference = families.referencesOf(this, dataset, "diagnostics()"); // before the await
      const { ids, values: predictions, warnings } = await this.predict(dataset);
      const residuals = reference.map((v, i) => v - predictions[i]);
      const { perResponse, converged: all } = this.details;
      const cols = perResponse?.length ?? 1;
      const own = ({ supportIndices, coefficients, bias, fittedEpsilon, converged, convergence }, j) => {
        const [truth, predicted] = [reference, predictions].map((values) => families.columnOf(values, cols, j));
        return {
          metrics: ids.length && truth.every(Number.isFinite) ? scoreResponse(truth, predicted) : null,
          supportIds: supportIndices.map((i) => this.trainIds[i]),
          dualCoefficients: Float64Array.from(coefficients),
          bias,
          epsilon: fittedEpsilon,
          converged,
          convergence: { ...convergence },
        };
      };
      return {
        ids,
        predictions,
        residuals,
        squaredResiduals: families.squaredRows(residuals, cols),
        ...families.shapeOf(this, ids.length),
        ...(perResponse ? { converged: all, perResponse: perResponse.map((details, j) => ({ response: details.response, ...own(details, j) })) } : own(this.details, 0)),
        ...(warnings && { warnings }),
      };
    }
  }

  /** A machine for each pair of classes. `details.classPairs` names them, in the order of `details.binaryModels` and of the columns of `pairwiseMargins`. */
  class FittedSvmda extends families.FittedLaterClassifier {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      const { classPairs, binaryModels } = this.details;
      const last = steps[steps.length - 1];
      const pairs = binaryModels.map(({ convergence }, t) => ({ ...convergence, pair: classPairs[t].map(shown).join(" and ") }));
      const between = ({ pair }, { length }) => `Between ${pair}${length > 1 ? ` (and ${length - 1} other ${length === 2 ? "pair" : "pairs"} of classes)` : ""}`;
      const options = { ...last, boxConstraint: last.type === "c" && last.boxConstraint };
      this.doubts = [];
      const unsettled = pairs.filter(({ converged }) => !converged);
      if (unsettled.length) {
        const worst = unsettled.reduce((a, b) => (b.kktResidual > a.kktResidual ? b : a));
        this.warnings.push(`${classPairs.length === 1 ? "" : `${between(worst, unsettled)}: `}${unfinished(worst, options)}`);
        this.doubts.push(...unfinishedDoubt(worst, options));
      }
      const merged = last.type === "nu" ? pairs.filter(({ converged, marginFound }) => converged && isNothing(marginFound, last.tolerance)) : [];
      if (merged.length) {
        const worst = merged.reduce((a, b) => (b.marginFound < a.marginFound ? b : a));
        const remedy = `Raise nu, or use type: "c"; if the classes lie apart, lower the tolerance.`;
        this.warnings.push(`${between(worst, merged)} no margin was found (${small(worst.marginFound)}, and the tolerance of the solver is ${last.tolerance}), so the labels it gives there mean nothing: the classes overlap more than nu: ${last.nu} allows, or nearly. ${remedy}`);
        this.doubts.push(`no margin was found between some of the classes, so the labels given there mean nothing: they overlap more than nu: ${last.nu} allows, or nearly. ${remedy}`);
      }
      const single = last.probability ? this.classes.filter((name) => dataset.classes.filter((c) => c === name).length === 1) : [];
      if (single.length) this.warnings.push(`The probabilities of ${single.map(shown).join(", ")} mean nothing: with one calibration sample of a class, none is left to learn it from while that one is judged. The labels do not depend on them.`);
      keepEngine(this, dataset); // for exportModel()
    }

    /** What the machines say of rows as they see them. */
    #said(X, rows) {
      const count = this.classes.length;
      let flat;
      try {
        flat = rows ? this.model.classify(X, rows) : new Float64Array(0);
      } catch (error) {
        throw regressorError(error, "PREDICT_FAILED", undefined, codes);
      }
      let at = 0;
      const next = (width) => flat.slice(at, (at += width * rows));
      const [labels, scores, votes, pairwiseMargins] = [1, count, count, (count * (count - 1)) / 2].map(next);
      return { labels, scores, votes, pairwiseMargins, probabilities: this.details.probabilityA ? next(count) : null };
    }

    /**
     * For predict(): beside `labels` the `decision` (PATworks'
     * decisionFunction: the votes of a class, with a part below 1/3 that
     * decides between equal ones; rows x classes, row-major), and of a model
     * made with probability: true `probabilities` (its predictProba, as wide).
     */
    classify(X, rows) {
      const { labels, scores, probabilities } = this.#said(X, rows);
      return { labels, decision: scores, decisionColumns: this.classes.length, ...(probabilities && { probabilities }) };
    }

    /**
     * PATworks' diagnostics(X): for each row of `dataset` the `votes` and
     * `scores` (rows x classes), `pairwiseMargins` (rows x pairs of classes,
     * above 0 for the first of the pair, between -1 and 1 inside its margin)
     * and `probabilities` (null without probability: true), all row-major.
     */
    async diagnostics(dataset) {
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "diagnostics() of an svmda() pipeline needs the samples to look at: diagnostics(dataset).");
      const { labels, ...said } = this.#said(preparedRows(this, dataset), dataset.rows);
      const { classPairs, converged } = this.details;
      return {
        ids: dataset.ids.slice(),
        classes: this.classes.slice(),
        classPairs: classPairs.map((pair) => pair.slice()),
        labels: Array.from(labels, (k) => this.classes[k]),
        ...said,
        scoreDefinition: "pair votes plus bounded margin tie-break; not probabilities",
        converged,
        ...ofTheRows(this),
      };
    }
  }

  /** A fitted boundary. It predicts no value, so it is no FittedRegressor: what works on predicted values does not take it. */
  class FittedOneClassSvm {
    constructor(steps, model, dataset, prepared) {
      const last = steps[steps.length - 1];
      this.steps = steps;
      this.modelType = last.op;
      this.axis = dataset.axis.slice();
      this.axisUnit = dataset.axisUnit;
      this.trainIds = dataset.ids.slice();
      setLayout(this, prepared);
      this.details = Object.freeze(JSON.parse(model.details()));
      /** PATworks' CriticalValue and Limit: a sample with a score above it is outside. */
      this.criticalValue = 0;
      this.warnings = prepared.handle?.laterWarnings?.slice() ?? [];
      const stopped = unfinished(this.details.convergence, last);
      if (stopped) this.warnings.push(stopped);
      else if (isNothing(this.details.rho, last.tolerance)) {
        const { kernel, tolerance } = last;
        const remedy = kernel === "rbf" || (kernel === "polynomial" && last.coef0 > 0) ? "Lower the tolerance, or raise nu." : kernel === "sigmoid" ? 'Use kernel: "rbf".' : `The ${kernel} kernel needs data that lie to one side of zero, and scale: true and pca() centre them: use kernel: "rbf", or scale: false on spectra as they are.`;
        this.warnings.push(`No boundary was found: its distance rho is ${this.details.rho.toPrecision(2)}, and the tolerance of the solver is ${tolerance}, so labels and scores mean nothing. ${remedy}`);
      }
      this.model = model;
      this.preprocessor = prepared.handle;
    }

    #decision(dataset) {
      const X = regressorRows(this, dataset);
      return Float64Array.from(dataset.rows ? engineCall("PREDICT_FAILED", () => this.model.decision(X, dataset.rows)) : []);
    }

    /** Every sample of `dataset`: { ids, labels (1 inside, -1 outside), scores (PATworks' predictResiduals and scoreSamples, -f / |rho|: above 0 outside) }. */
    async predict(dataset, options = {}) {
      const [apart, others] = errorOption("predict()", options);
      onlyOptions("predict()", others, []);
      if (apart) return rowsApart(this, dataset, "predict()", (data) => this.predict(data));
      const decision = this.#decision(dataset);
      const scores = this.model.anomaly(decision);
      return { ids: dataset.ids.slice(), labels: Array.from(scores, (score) => (score > this.criticalValue ? -1 : 1)), scores, ...ofTheRows(this) };
    }

    /** f of every sample: { ids, values }, above 0 inside and below 0 outside. */
    async decisionFunction(dataset) {
      const values = this.#decision(dataset);
      return { ids: dataset.ids.slice(), values, ...ofTheRows(this) };
    }

    /** Release the engine's copy of the model. */
    dispose() {
      this.model?.free();
      this.preprocessor?.free();
      this.model = null;
      this.preprocessor = null;
    }
  }
  // It tells of its features and of what its steps learned as every fitted pipeline does.
  for (const name of ["selectors", "filters", "features", "stepDetails", "preprocessed"]) Object.defineProperty(FittedOneClassSvm.prototype, name, Object.getOwnPropertyDescriptor(FittedRegressor.prototype, name));

  return {
    codes,
    models: {
      OneClassSVM: {
        fit: (step, { X, rows, cols }) => engine().OneClassModel.fit(X, rows, cols, step.nu, ...shared(step)),
        Fitted: FittedOneClassSvm,
      },
      SVMDA: {
        fit: (step, { X, rows, cols, labels }) => engine().SvmdaModel.fit(X, rows, cols, labels, step.type, step.boxConstraint, step.nu, JSON.stringify(step.classWeights), step.probability ? step.seed : NaN, step.solver, ...shared(step)),
        Fitted: FittedSvmda,
      },
      SVR: {
        fit: (step, { X, y, rows, cols }) => engine().SvrModel.fit(X, y, rows, cols, step.type, step.boxConstraint, step.epsilon, step.nu, ...shared(step)),
        Fitted: FittedSvr,
        each: ["xMean", "xScale", "fittedKernelScale"],
      },
    },
  };
}
