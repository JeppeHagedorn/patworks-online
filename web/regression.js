// The regressors made in wave 12: a Gaussian process (pw.gaussianProcess())
// and two linear models of two views of every sample
// (pw.consistencyRegressor(), pw.pairedBarlowRegressor()). patworks.js loads
// this file with the first fit; the engine (gaussian_process.rs,
// consistency.rs and paired_barlow.rs, in the module of the later families)
// has the arithmetic. No DOM.

export function functions({ Dataset, FittedRegressor, FittedStandalone, PatworksError, Predictions, checkDataset, engine, engineCall, onlyOptions, regressorError, regressorFailure, regressorRows, requireFinite, requireFiniteSpectra, sameAxis, scoreResponse, shown }) {
  /** "auto" as the engine takes it. */
  const start = (value) => (value === "auto" ? NaN : value);

  class FittedGaussianProcess extends FittedRegressor {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      const { ard, maxIterations, minNoiseSD, optimize } = steps[steps.length - 1];
      const { converged, jitter, lengthScale, noiseSD, optimization, logMarginalLikelihood, yScale } = this.details;
      if (!converged) {
        const best = optimization.reduce((a, b) => (b.value < a.value ? b : a));
        this.warnings.push(
          best.stopReason === "iteration-limit"
            ? `The search for the kernel settings still improved after ${maxIterations} steps; the last ones are kept. A larger maxIterations lets it go on.`
            : `The search for the kernel settings found no better ones after ${best.iterations} steps although the slope of the likelihood is still ${Number(best.projectedGradientNorm).toPrecision(2)}. They are kept (log marginal likelihood ${logMarginalLikelihood.toPrecision(6)}); another seed or more numRestarts may find better ones.`,
        );
      }
      if (ard && optimize && lengthScale.length + 2 >= dataset.rows) this.warnings.push(`ard: true gives each of the ${lengthScale.length} variables a length scale of its own, which ${dataset.rows} samples cannot settle: the model may fit chance. Put pca() with a few components in front, or use ard: false.`);
      if (optimize && noiseSD <= minNoiseSD * yScale * (1 + 1e-9)) this.warnings.push(`The search took the reference values as free of error (the noise SD is at its lower limit, minNoiseSD ${minNoiseSD} of the response's SD): the model passes through all of them, and the SDs of predictions may be too small. Repeat analyses tell what the noise is; give it as minNoiseSD, or as noiseSD with optimize: false.`);
      if (jitter) this.warnings.push(`Two or more calibration spectra are the same to rounding for this kernel, so ${jitter.toPrecision(2)} (in squared SDs of the response) was added to the noise variance to solve for the model. A larger noiseSD or minNoiseSD avoids it.`);
    }

    /**
     * The predictions of `dataset` with their standard deviations and the
     * limits that hold a new measurement with probability `coverage` (0.95) if
     * the model is right: { ids, values, sd, lower, upper, coverage, quantile,
     * includeNoise }. includeNoise: false is for the mean of many repeated
     * reference values instead of a single one.
     */
    async predictInterval(dataset, options = {}) {
      onlyOptions("predictInterval()", options, ["coverage", "includeNoise"], ["includeNoise"]);
      const { coverage = 0.95, includeNoise = true } = options;
      if (!(typeof coverage === "number" && coverage > 0 && coverage < 1)) throw new PatworksError("INVALID_OPTION", `coverage must lie between 0 and 1, 0.95 for 95 %; got ${shown(coverage)}.`);
      const X = regressorRows(this, dataset);
      const n = dataset.rows;
      const out = Float64Array.from(engineCall("PREDICT_FAILED", () => this.model.predictInterval(X, n, coverage, includeNoise)));
      const [values, sd, lower, upper] = [0, 1, 2, 3].map((k) => out.slice(k * n, (k + 1) * n));
      return { ids: dataset.ids.slice(), values, sd, lower, upper, coverage, quantile: out[4 * n], includeNoise };
    }

    /**
     * PATworks' diagnostics(X, Y): the predictions of `dataset` with their SDs,
     * residuals (reference - prediction), the squares of these, the residuals
     * over the SDs (beyond 2 or 3 the sample does not fit the model) and the
     * metrics (as evaluate() gives them), with the kernel settings.
     */
    async diagnostics(dataset) {
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "diagnostics() of a gaussianProcess() pipeline needs samples with reference values: diagnostics(dataset).");
      requireFinite(dataset, { response: true });
      const reference = Float64Array.from(dataset.y); // before the await
      const { ids, values: predictions, sd: predictionSD } = await this.predictInterval(dataset);
      const residuals = reference.map((v, i) => v - predictions[i]);
      const { lengthScale, signalSD, noiseSD, logMarginalLikelihood, converged } = this.details;
      return {
        ids,
        predictions,
        predictionSD,
        residuals,
        squaredResiduals: residuals.map((e) => e * e),
        standardizedResiduals: residuals.map((e, i) => e / predictionSD[i]),
        metrics: scoreResponse(reference, predictions),
        lengthScale: lengthScale.slice(),
        signalSD,
        noiseSD,
        logMarginalLikelihood,
        converged,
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
      checkDataset(dataset, "predict()");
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
    const reference = Float64Array.from(y, (v) => (v === null || v === undefined ? NaN : v));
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

  return {
    fitPaired,
    codes: {
      "patworks:regression:InvalidHyperparameter": "INVALID_OPTION",
      "patworks:regression:NotPositiveDefinite": "FIT_FAILED",
      "patworks:regression:NumericalRange": "PREDICT_FAILED",
    },
    models: {
      GaussianProcess: {
        fit: (o, { X, y, rows, cols }) =>
          engine().GaussianProcessModel.fit(
            X, y, rows, cols, o.kernel, o.ard, Float64Array.from(o.lengthScale === "auto" ? [] : [o.lengthScale].flat()), start(o.signalSD), start(o.noiseSD),
            o.optimize, o.minNoiseSD, o.numRestarts, o.seed, o.scale, o.maxIterations, o.tolerance,
          ),
        Fitted: FittedGaussianProcess,
      },
    },
  };
}
