// The regressors made in wave 12: a Gaussian process (pw.gaussianProcess()),
// two linear models of two views of every sample (pw.consistencyRegressor(),
// pw.pairedBarlowRegressor()) and the amounts of pure spectra with intervals
// (pw.bayesianCLS()). patworks.js loads this file with the first of them; the
// engine (gaussian_process.rs, consistency.rs, paired_barlow.rs and
// bayesian_cls.rs, in the module of the later families) has the arithmetic.
// No DOM.

export function functions({ Dataset, FittedRegressor, FittedStandalone, PatworksError, Predictions, checkDataset, engine, engineCall, families, finiteNumber, matrixOf, member, mixtureMatrix, onlyOptions, regressorError, regressorFailure, regressorFlag, regressorRows, requireFiniteSpectra, sameAxis, scoreResponse, severalPart, shown, wave7Options, wholeAtLeast, wholeNumber }) {
  /** "auto" as the engine takes it. */
  const start = (value) => (value === "auto" ? NaN : value);

  /** The noise SD, over the SD of the response, below which a Gaussian process passes through its calibration samples. */
  const ALMOST_NONE = 1e-3;

  /**
   * A process for each response, with kernel settings of its own. Of several
   * `details` has what they share, whether all converged, and perResponse: an
   * entry for each with what is its own, as `details` of one response has it.
   */
  class FittedGaussianProcess extends FittedRegressor {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      let { rows } = dataset;
      families.everyResponse(this, dataset, (own, _, name) => {
        this.#learned(own, name, steps[steps.length - 1], rows);
        rows = Infinity;
      });
    }

    /** What to say of the settings that were found: `name` begins it. What ard: true asks of the `rows` is said once, not of every response. */
    #learned({ converged, jitter, lengthScale, noiseSD, optimization, logMarginalLikelihood, yScale }, name, { ard, maxIterations, optimize }, rows) {
      if (!converged) {
        const best = optimization.reduce((a, b) => (b.value < a.value ? b : a));
        this.warnings.push(
          best.stopReason === "iteration-limit"
            ? `${name}The search for the kernel settings still improved after ${maxIterations} steps; the last ones are kept. A larger maxIterations lets it go on.`
            : `${name}The search for the kernel settings found no better ones after ${best.iterations} steps although the slope of the likelihood is still ${Number(best.projectedGradientNorm).toPrecision(2)}. They are kept (log marginal likelihood ${logMarginalLikelihood.toPrecision(6)}); another seed or more numRestarts may find better ones.`,
        );
      }
      if (ard && optimize && lengthScale.length + 2 >= rows) this.warnings.push(`ard: true gives each of the ${lengthScale.length} variables a length scale of its own, which ${rows} samples cannot settle: the model may fit chance. Put pca() with a few components in front, or use ard: false.`);
      // (Not whether it ended at minNoiseSD: that may be the error that repeat analyses gave, and the slope vanishes a little above it.)
      if (optimize && noiseSD < ALMOST_NONE * yScale) this.warnings.push(`${name}The search took the reference values as almost free of error (a noise SD of ${noiseSD.toPrecision(2)}, ${(noiseSD / yScale).toPrecision(2)} of the response's SD): the model passes through practically all of them, and the SDs of predictions may be too small. If repeat analyses show a larger error, give that as minNoiseSD, or as noiseSD with optimize: false.`);
      if (jitter) this.warnings.push(`${name}Two or more calibration spectra are the same to rounding for this kernel, so ${jitter.toPrecision(2)} (in squared SDs of the response) was added to the noise variance to solve for the model. A larger noiseSD or minNoiseSD avoids it.`);
    }

    /**
     * The predictions of `dataset` with their standard deviations and the
     * limits that hold a new measurement with probability `coverage` (0.95) if
     * the model is right: { ids, values, sd, lower, upper, coverage, quantile,
     * includeNoise }, and the warnings of the steps before it where they have
     * some. Of several responses the numbers are row by row (rows x cols), and
     * .response("Fat") gives those of one. includeNoise: false is for the mean of many repeated
     * reference values instead of a single one.
     */
    async predictInterval(dataset, options = {}) {
      onlyOptions("predictInterval()", options, ["coverage", "includeNoise"], ["includeNoise"]);
      const { coverage = 0.95, includeNoise = true } = options;
      if (!(typeof coverage === "number" && coverage > 0 && coverage < 1)) throw new PatworksError("INVALID_OPTION", `coverage must lie between 0 and 1, 0.95 for 95 %; got ${shown(coverage)}.`);
      checkDataset(dataset, "the data of predictInterval()");
      const X = regressorRows(this, dataset);
      const n = dataset.rows;
      const each = (this.model.each ?? [this.model]).map((model) => engineCall("PREDICT_FAILED", () => model.predictInterval(X, n, coverage, includeNoise)));
      const q = each.length;
      const [values, sd, lower, upper] = [0, 1, 2, 3].map((k) => Float64Array.from({ length: n * q }, (_, at) => each[at % q][k * n + Math.floor(at / q)]));
      const warnings = this.preprocessor?.rowWarnings ?? [];
      const found = { ids: dataset.ids.slice(), values, sd, lower, upper, ...families.shapeOf(this, n), coverage, quantile: each[0][4 * n], includeNoise, ...(warnings.length ? { warnings: warnings.slice() } : {}) };
      return this.responseNames ? severalPart.now.withLimits(found) : found;
    }

    /**
     * PATworks' diagnostics(X, Y): the predictions of `dataset` with their SDs,
     * residuals (reference - prediction), the squares of these, the residuals
     * over the SDs (beyond 2 or 3 the sample does not fit the model) and the
     * metrics (as evaluate() gives them; null without samples), with the
     * kernel settings. Of several responses the numbers of the rows are row by
     * row (rows x cols), the squares summed over a row, and metrics (null where
     * a reference is missing) and settings in perResponse, an entry for each.
     */
    async diagnostics(dataset) {
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "diagnostics() of a gaussianProcess() pipeline needs samples with reference values: diagnostics(dataset).");
      const reference = families.referencesOf(this, dataset, "diagnostics()", !this.responseNames); // before the await
      const { ids, values: predictions, sd: predictionSD } = await this.predictInterval(dataset);
      const residuals = reference.map((v, i) => v - predictions[i]);
      const { perResponse, converged: all } = this.details;
      const cols = perResponse?.length ?? 1;
      const own = ({ lengthScale, signalSD, noiseSD, logMarginalLikelihood, converged }, j) => {
        const [truth, predicted] = [reference, predictions].map((values) => families.columnOf(values, cols, j));
        return {
          metrics: ids.length && truth.every(Number.isFinite) ? scoreResponse(truth, predicted) : null, // (none of no samples, as those of svr())
          lengthScale: lengthScale.slice(),
          signalSD,
          noiseSD,
          logMarginalLikelihood,
          converged,
        };
      };
      return {
        ids,
        predictions,
        predictionSD,
        residuals,
        squaredResiduals: families.squaredRows(residuals, cols),
        standardizedResiduals: residuals.map((e, i) => e / predictionSD[i]),
        ...families.shapeOf(this, ids.length),
        ...(perResponse ? { converged: all, perResponse: perResponse.map((details, j) => ({ response: details.response, ...own(details, j) })) } : own(this.details, 0)),
      };
    }
  }

  /** A fitted model of two views of every sample: details, warnings, predict(dataset), dispose(). */
  class FittedPairs extends FittedStandalone {
    warnings = [];

    /** Predict every row of `dataset`, spectra of either view. */
    async predict(dataset, options = {}) {
      onlyOptions("predict()", options, []);
      return this.predictions(dataset, 0);
    }

    predictions(dataset, offset) {
      checkDataset(dataset, "the data of predict()");
      const X = regressorRows(this, dataset);
      const values = Float64Array.from(dataset.rows ? engineCall("PREDICT_FAILED", () => this.model.predict(X, dataset.rows)) : []);
      return new Predictions(dataset.ids.slice(), offset ? values.map((v) => v + offset) : values, this.responseName, this.responseUnit);
    }
  }

  /** A fitted consistencyRegressor(): what the views agreed on, and predict(dataset, { view }). */
  class FittedConsistency extends FittedPairs {
    constructor(model, dataset, { method, consistencyWeight, maxDisagreement }) {
      super("ConsistencyRegressor", model, dataset, null);
      const { labeledCount, pairCount, pseudoLabelCounts } = this.details;
      if (pairCount === labeledCount && method === "teacher") this.warnings.push(`Every pair has a reference value, so the "teacher" has nothing to add${pseudoLabelCounts[0] ? " but the made-up pairs" : ": this is the ridge regression on the first view alone"}.`);
      else if (method === "teacher" && consistencyWeight > 0 && pseudoLabelCounts.includes(0)) {
        const first = pseudoLabelCounts.indexOf(0);
        this.warnings.push(`In round ${first + 1} the predictions of the two views agreed within maxDisagreement (${maxDisagreement}) for no pair, so ${first ? "it ended there" : "the pairs without a reference value were not used: this is the ridge regression on the first view alone. The first round counts a constant difference between the views in full; choose maxDisagreement larger than that"}.`);
      }
    }

    /**
     * Predict every row of `dataset`. `view` says which of the two views its
     * spectra are: "first" (default), or "second", whose offset
     * (details.viewOffset, 0 with method "paired") is then added.
     */
    async predict(dataset, options = {}) {
      onlyOptions("predict()", options, ["view"]);
      const { view = "first" } = options;
      if (view !== "first" && view !== "second") throw new PatworksError("INVALID_OPTION", `view must be "first" or "second", the view that these spectra are of; got ${shown(view)}.`);
      return this.predictions(dataset, view === "second" ? this.details.viewOffset : 0);
    }
  }

  /** The models of two views: what fits each. */
  const PAIRED = {
    ConsistencyRegressor: (o, X, V, y, rows, cols) =>
      engine().ConsistencyModel.fit(X, V, y, rows, cols, o.method === "teacher", o.regularization, o.consistencyWeight, o.teacherUpdates, o.maxDisagreement === "Infinity" ? Infinity : o.maxDisagreement, o.syntheticCount, o.ganEpochs, o.seed),
    PairedBarlowRegressor: (o, X, V, y, rows, cols) => engine().PairedBarlowModel.fit(X, V, y, rows, cols, o.dimension, o.numBasis, o.epochs, o.redundancy, o.supervisedWeight),
  };

  /** consistencyRegressor(o) or pairedBarlowRegressor(o), and its fitPaired(first, second, y). */
  async function fitPaired(op, o, first, second, y = first?.y) {
    const f = `${op[0].toLowerCase()}${op.slice(1)}().fitPaired(first, second, y)`;
    checkDataset(first, `the first view of ${f}`);
    checkDataset(second, `the second view of ${f}`);
    const pairs = (message) => regressorFailure("patworks:regression:Pairs", message, "SHAPE_MISMATCH");
    if (first.rows !== second.rows) throw pairs(`The first view has ${first.rows} spectra and the second ${second.rows}: both need the same samples, row for row.`);
    if (!sameAxis(first.axis, second.axis)) throw new PatworksError("AXIS_MISMATCH", "The two views are on different axes: resample one onto the other's axis with pw.interpolateAxis first.");
    // An id in both views in different rows would pair the wrong spectra; ids that differ entirely (two naming schemes) are trusted.
    const rowOf = new Map(first.ids.map((id, i) => [id, i]));
    const crossed = second.ids.filter((id, i) => rowOf.has(id) && rowOf.get(id) !== i);
    if (crossed.length) throw new PatworksError("PAIRING_MISMATCH", `The views are paired row for row, but ${crossed.slice(0, 5).join(", ")}${crossed.length > 5 ? ", ..." : ""} sit in different rows of the two; put them in the same order (second.select(first.ids)).`, { ids: crossed });
    requireFiniteSpectra(first, "the first view");
    requireFiniteSpectra(second, "the second view");
    const labels = (message) => regressorFailure("patworks:regression:Labels", message, "NON_FINITE");
    if (typeof y !== "object" || y === null || y.length !== first.rows) throw labels(`y needs one reference value for each of the ${first.rows} pairs, NaN where there is none.`);
    // (A blank cell of a table is "", which would count as 0.)
    const reference = Float64Array.from(y, (v, i) => {
      if (typeof v === "number") return v;
      if (v === null || v === undefined) return NaN;
      throw regressorFailure("patworks:regression:Labels", `y[${i}], of ${first.ids[i]}, is ${typeof v === "string" ? shown(v) : `${typeof v === "object" ? "an" : "a"} ${typeof v}`}, not a number (use NaN or null for a pair without a reference value).`, "INVALID_OPTION");
    });
    const infinite = first.ids.filter((_, i) => Math.abs(reference[i]) === Infinity);
    if (infinite.length) throw labels(`The reference value of ${infinite.slice(0, 5).join(", ")} is infinite; write NaN for a pair without one.`);
    const known = new Set(reference.filter(Number.isFinite));
    if (known.size < 2) throw labels(`Two pairs or more need reference values that differ, NaN for the others; got ${known.size ? "one value only" : "none"}.`);
    let model;
    try {
      model = PAIRED[op](o, first.X, second.X, reference, first.rows, first.cols);
    } catch (error) {
      throw regressorError(error, "FIT_FAILED", undefined, { "patworks:regression:Rank": "COMPONENTS_UNAVAILABLE" });
    }
    return op === "ConsistencyRegressor" ? new FittedConsistency(model, first, o) : new FittedPairs(op, model, first, null);
  }

  const BAYESIAN_CLS = { constraint: "simplex", baselineOrder: -1, confidence: 0.95, numDraws: 1000, numWarmup: 400, numChains: 4, priorAlpha: 1, priorPrecision: 0, keepDraws: false, seed: 2300 };

  /** The options of bayesianCLS() checked, defaults filled in. */
  function bayesianOptions(f, options) {
    const o = wave7Options(f, options, BAYESIAN_CLS);
    o.constraint = member(f, "constraint", o.constraint, ["simplex", "nonnegative", "unconstrained"]);
    if (![-1, 0, 1, 2, 3, 4].includes(o.baselineOrder)) throw new PatworksError("INVALID_OPTION", `baselineOrder of ${f} must be a whole number from -1 (no baseline) to 4; got ${shown(o.baselineOrder)}.`);
    if (!(typeof o.confidence === "number" && o.confidence > 0 && o.confidence < 1)) throw new PatworksError("INVALID_OPTION", `confidence of ${f} must lie between 0 and 1, 0.95 for 95 %; got ${shown(o.confidence)}.`);
    for (const [name, least] of [["numDraws", 50], ["numWarmup", 0], ["numChains", 1]]) wholeAtLeast(f, name, o[name], least);
    const alphas = [o.priorAlpha].flat();
    if (!alphas.length || !alphas.every((v) => Number.isFinite(v) && v > 0)) throw new PatworksError("INVALID_OPTION", `priorAlpha of ${f} must be a positive number, or a list of one for each component; got ${shown(o.priorAlpha)}.`);
    finiteNumber(f, "priorPrecision", o.priorPrecision, { nonNegative: true });
    if (typeof o.priorAlpha !== "number") o.priorAlpha = Object.freeze(alphas); // a copy: the list is the caller's
    regressorFlag(f, "keepDraws", o.keepDraws);
    wholeNumber(o.seed, "seed", 0, 4294967295);
    return o;
  }

  /** pw.bayesianCLS(spectra, pureSpectra, options), described in patworks.js. */
  async function bayesianCLS(spectra, pureSpectra, options = {}) {
    const f = "bayesianCLS()";
    const o = bayesianOptions(f, options);
    const [x, pure] = [mixtureMatrix(spectra, `the spectra of ${f}`), mixtureMatrix(pureSpectra, `the pure spectra of ${f}`)];
    if (!x || !pure) throw new PatworksError("INVALID_OPTION", `${f} needs spectra and pure spectra, bayesianCLS(spectra, pureSpectra): datasets, { X, rows, cols } or arrays of rows.`);
    if (spectra instanceof Dataset && pureSpectra instanceof Dataset && !sameAxis(spectra.axis, pureSpectra.axis)) throw new PatworksError("AXIS_MISMATCH", "The spectra and the pure spectra are on different axes: resample one onto the other's axis with pw.interpolateAxis first.");
    const [n, k] = [x.rows, pure.rows];
    const ids = spectra instanceof Dataset ? { ids: spectra.ids.slice() } : {};
    let found;
    try {
      found = engine().MixturePosteriors.sample(x.X, n, x.cols, pure.X, k, pure.cols, o.constraint, o.baselineOrder, o.confidence, o.numDraws, o.numWarmup, o.numChains, Float64Array.from([o.priorAlpha].flat()), o.priorPrecision, o.keepDraws, o.seed);
    } catch (error) {
      throw regressorError(error, "FIT_FAILED", undefined, { "patworks:regression:FeatureMismatch": "AXIS_MISMATCH", "patworks:regression:InsufficientChannels": "SHAPE_MISMATCH", "patworks:regression:PriorDimension": "INVALID_OPTION", "patworks:regression:TooManyDraws": "INVALID_OPTION" });
    }
    try {
      const each = Array.from({ length: n }, (_, i) => JSON.parse(found.details(i)));
      const table = (name) => matrixOf(each.flatMap((d) => d[name]), n, k);
      const list = (name) => Float64Array.from(each, (d) => d[name]);
      const result = { ...ids, options: Object.freeze(o) };
      for (const name of ["posteriorMean", "posteriorMedian", "posteriorSD", "credibleLower", "credibleUpper", "map"]) result[name] = table(name);
      result.posteriorCorrelation = each.map((d) => matrixOf(d.posteriorCorrelation, k, k));
      result.noiseSigmaMean = list("noiseSigmaMean");
      // (JSON has no infinity: chains that never moved, each somewhere else.)
      each.forEach((d) => (d.splitRHat = d.splitRHat.map((v) => v ?? Infinity)));
      result.diagnostics = { ess: table("ess"), splitRHat: table("splitRHat"), mcse: table("mcse"), acceptanceRate: list("acceptanceRate"), numDrawsPerChain: o.numDraws, numChains: o.numChains };
      if (o.keepDraws) result.draws = each.map((_, i) => ({ X: found.draws(i), rows: o.numDraws * o.numChains, cols: k }));
      result.warnings = bayesianWarnings(o, each, ids.ids);
      return result;
    } finally {
      found.free();
    }
  }

  /** What the reader of these posteriors must know, the spectra it is about named. */
  function bayesianWarnings(o, each, ids) {
    const said = [];
    const about = (holds, words) => {
      const rows = each.flatMap((d, i) => (holds(d) ? [ids ? ids[i] : `row ${i + 1}`] : []));
      if (rows.length) said.push(words(rows.length === each.length ? (rows.length > 1 ? `all ${rows.length} spectra` : "the spectrum") : `${rows.slice(0, 5).join(", ")}${rows.length > 5 ? ` and ${rows.length - 5} more` : ""}`));
    };
    const { dependent } = each[0]; // (of the pure spectra, so the same for all)
    if (dependent) said.push(`The pure spectra depend on each other: one is a mixture of the others to rounding. Only some sums of the amounts are known, not the single ones${o.constraint === "unconstrained" ? ", whose limits run into the thousands" : ", and the chains hardly move along what is not known: means and limits can be far off, with more draws too"}. Leave one of them out.`);
    about((d) => d.noResidual, (rows) => `The pure spectra reproduce ${rows} to the last digits, as made-up spectra without noise: the intervals say how the computer rounds, not how good a measurement is.`);
    about((d) => d.splitRHat.some((v) => v > 1.05) || d.ess.some((v) => v < 100), (rows) => `The chains have not settled for ${rows} (split R-hat above 1.05, or fewer than 100 effective draws): the limits may shift with another seed. ${dependent ? "That follows from the pure spectra, see above" : `Use more numDraws and numWarmup${o.constraint === "unconstrained" ? "" : ", or fewer or less similar pure spectra"}`}.`);
    return said;
  }

  return {
    bayesianCLS,
    fitPaired,
    codes: {
      "patworks:regression:InvalidHyperparameter": "INVALID_OPTION",
      "patworks:regression:NotPositiveDefinite": "FIT_FAILED",
      "patworks:regression:NumericalRange": "PREDICT_FAILED",
    },
    models: {
      GaussianProcess: {
        fit: (o, { X, y, rows, cols, response = 0 }) =>
          engine().GaussianProcessModel.fit(
            X, y, rows, cols, o.kernel, o.ard, Float64Array.from(o.lengthScale === "auto" ? [] : [o.lengthScale].flat()), start(o.signalSD), start(o.noiseSD),
            o.optimize, o.minNoiseSD, o.numRestarts, o.seed, o.scale, o.maxIterations, o.tolerance, response,
          ),
        Fitted: FittedGaussianProcess,
        each: ["xMean", "xScale"],
      },
    },
  };
}
