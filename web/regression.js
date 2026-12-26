// The regressors made in wave 12: a Gaussian process (pw.gaussianProcess()).
// patworks.js loads this file with the first fit; the engine
// (gaussian_process.rs, in the module of the later families) has the
// arithmetic. No DOM.

export function functions({ Dataset, FittedRegressor, PatworksError, engine, engineCall, onlyOptions, regressorRows, requireFinite, scoreResponse, shown }) {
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

  return {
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
