// Support vector machines (pw.svr(), pw.oneClassSvm()): what a fitted one can
// do. patworks.js loads this file with the first fit; the engine
// (crates/patworks-core/src/svm, in the module of the later families) has the
// arithmetic. No DOM.

/** The kernel width as the engine takes it: NaN is "auto". */
const width = (value) => (value === "auto" ? NaN : value);
/** The options that all the machines share, in the order of the bindings. */
const shared = (o) => [o.kernel, width(o.kernelScale), o.degree, o.coef0, o.scale, o.tolerance, o.maxIterations, o.cacheSizeMB];

/** What to say when the solver stopped before it was done, or null. */
function unfinished({ converged, iterations, stopReason, kktResidual }, { tolerance, kernel, boxConstraint }) {
  if (converged) return null;
  const left = `the optimality conditions are still off by ${Number(kktResidual).toPrecision(2)}, and the tolerance is ${tolerance}`;
  if (stopReason === "iteration-limit") return `The solver stopped at its limit of ${iterations} steps before it was done: ${left}. Raise maxIterations${boxConstraint ? "; a smaller boxConstraint also needs fewer steps" : ""}.`;
  return `The solver found no step that helps after ${iterations} of them: ${left}. ${kernel === "sigmoid" ? 'The sigmoid kernel allows that; try kernel: "rbf".' : "Raise the tolerance."}`;
}

export function functions({ Dataset, FittedRegressor, PatworksError, engine, engineCall, errorOption, onlyOptions, regressorRows, rowsApart, scoreResponse }) {
  class FittedSvr extends FittedRegressor {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      const { convergence, coefficients, fittedEpsilon } = this.details;
      const stopped = unfinished(convergence, steps[steps.length - 1]);
      if (stopped) this.warnings.push(stopped);
      else if (!coefficients.length) this.warnings.push(`All samples fit in a tube of ± ${Number(fittedEpsilon).toPrecision(3)} around one value, so the model predicts that value for every spectrum. Choose a smaller epsilon.`);
    }

    /**
     * PATworks' diagnostics(X, Y): the predictions of `dataset` with their
     * residuals (reference - prediction), squares and metrics (as evaluate();
     * null where a reference is missing), and the solution: the support
     * samples with their dual coefficients, bias (in standard deviations of
     * the response), epsilon (half-width of the tube, in its unit) and how the
     * solver ended.
     */
    async diagnostics(dataset) {
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "diagnostics() of an svr() pipeline needs the samples to look at: diagnostics(dataset).");
      const reference = Float64Array.from(dataset.y); // before the await
      const { ids, values: predictions } = await this.predict(dataset);
      const residuals = reference.map((v, i) => v - predictions[i]);
      const { supportIndices, coefficients, bias, fittedEpsilon, converged, convergence } = this.details;
      return {
        ids,
        predictions,
        residuals,
        squaredResiduals: residuals.map((e) => e * e),
        metrics: ids.length && reference.every(Number.isFinite) ? scoreResponse(reference, predictions) : null,
        supportIds: supportIndices.map((i) => this.trainIds[i]),
        dualCoefficients: Float64Array.from(coefficients),
        bias,
        epsilon: fittedEpsilon,
        converged,
        convergence: { ...convergence },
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
      this.keptColumns = prepared.kept;
      this.outputAxis = prepared.axis;
      this.details = Object.freeze(JSON.parse(model.details()));
      /** PATworks' CriticalValue and Limit: a sample with a score above it is outside. */
      this.criticalValue = 0;
      this.warnings = prepared.handle?.laterWarnings?.slice() ?? [];
      const stopped = unfinished(this.details.convergence, last);
      if (stopped) this.warnings.push(stopped);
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
      return { ids: dataset.ids.slice(), labels: Array.from(scores, (score) => (score > this.criticalValue ? -1 : 1)), scores };
    }

    /** f of every sample: { ids, values }, above 0 inside and below 0 outside. */
    async decisionFunction(dataset) {
      const values = this.#decision(dataset);
      return { ids: dataset.ids.slice(), values };
    }

    /** Release the engine's copy of the model. */
    dispose() {
      this.model?.free();
      this.preprocessor?.free();
      this.model = null;
      this.preprocessor = null;
    }
  }

  return {
    codes: { "patworks:outliers:TooFewSamples": "TOO_FEW_ROWS" },
    models: {
      OneClassSVM: {
        fit: (step, { X, rows, cols }) => engine().OneClassModel.fit(X, rows, cols, step.nu, ...shared(step)),
        Fitted: FittedOneClassSvm,
      },
      SVR: {
        fit: (step, { X, y, rows, cols }) => engine().SvrModel.fit(X, y, rows, cols, step.type, step.boxConstraint, step.epsilon, step.nu, ...shared(step)),
        Fitted: FittedSvr,
      },
    },
  };
}
