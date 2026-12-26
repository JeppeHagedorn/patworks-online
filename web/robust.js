// Robust PCA (pw.robustPca()): the step of a pipeline and the model of its own.
// patworks.js loads this file with the first fit; the engine (robust/ in the
// core, in the module of the later families) has the arithmetic. No DOM.

export function functions({ Dataset, PatworksError, checkDataset, engine, regressorError, regressorFailure, requireFiniteSpectra, sameAxis, shown }) {
  const codes = {
    "patworks:robust:TooManyComponents": "COMPONENTS_UNAVAILABLE",
    "patworks:robust:TooFewSamples": "TOO_FEW_ROWS",
  };
  const call = (code, dataset, run) => {
    try {
      return run();
    } catch (error) {
      throw regressorError(error, code, dataset, codes);
    }
  };

  const fitted = ({ numComponents, alpha, confidence, numTrials, seed, useMCD }, { X, rows, cols }) => engine().RobustPcaModel.fit(X, rows, cols, numComponents, alpha, confidence, numTrials, seed, useMCD);
  const namesOf = (count) => Array.from({ length: count }, (_, a) => `robpca${a}`);
  /** What a fit learned, its rows by their ids: the details of the step, and what the model's own properties are made of. */
  const learned = (model, ids) => {
    const { inliers, initial, refined, reweighted, ...rest } = JSON.parse(model.details());
    const said = (rows) => rows.map((i) => ids[i]);
    const inside = new Set(inliers);
    return { ...rest, outliers: ids.filter((_, i) => !inside.has(i)), hSubsets: { initial: said(initial), refined: said(refined), reweighted: said(reweighted) } };
  };

  class FittedRobustPca {
    #model;
    constructor(step, model, dataset) {
      this.#model = model;
      this.steps = [step];
      const { loadings, mean, explainedVariance, scoreDistance, orthogonalDistance, ...rest } = learned(model, dataset.ids);
      this.numSamples = dataset.rows;
      this.numComponents = loadings[0].length;
      this.trainIds = dataset.ids.slice();
      this.axis = dataset.axis.slice();
      this.axisUnit = dataset.axisUnit;
      this.mean = Float64Array.from(mean);
      /** Variables x components, row-major. */
      this.loadings = Float64Array.from(loadings.flat());
      this.explainedVariance = Float64Array.from(explainedVariance);
      /** Of the calibration rows: rows x components (row-major), and their distances. */
      this.scores = Float64Array.from(model.scores);
      this.scoreDistance = Float64Array.from(scoreDistance);
      this.orthogonalDistance = Float64Array.from(orthogonalDistance);
      const outside = new Set(rest.outliers);
      this.inliers = dataset.ids.map((id) => !outside.has(id));
      Object.assign(this, rest);
    }

    #live() {
      if (!this.#model) throw new PatworksError("STALE_HANDLE", "This fitted robust PCA was disposed.");
      return this.#model;
    }

    #rows(dataset, what) {
      this.#live();
      checkDataset(dataset, what);
      if (!sameAxis(dataset.axis, this.axis)) throw new PatworksError("AXIS_MISMATCH", "These data are not on the model's axis.");
      requireFiniteSpectra(dataset, what);
      return dataset.X;
    }

    /** The scores of the rows of `dataset`: { ids, scores (rows x columns, row-major), columns, names }. */
    async transform(dataset) {
      const X = this.#rows(dataset, "transform()");
      const scores = Float64Array.from(call("PREDICT_FAILED", dataset, () => this.#live().transform(X, dataset.rows)));
      return { ids: dataset.ids.slice(), scores, columns: this.numComponents, names: namesOf(this.numComponents) };
    }

    /** Spectra from scores, { X, rows, cols, axis }: a list of rows, or the numbers row by row with their `columns` (all components when left out). Fewer columns than components: from the first ones. */
    async inverseTransform(scores, columns) {
      const nested = Array.isArray(scores) && typeof scores[0] === "object";
      const width = columns ?? (nested ? scores[0].length : this.numComponents);
      const flat = Float64Array.from(nested ? scores.flatMap((row) => Array.from(row)) : (scores ?? []));
      if (!(Number.isInteger(width) && width > 0 && width <= this.numComponents) || flat.length % width || (nested && scores.some((row) => row.length !== width))) {
        throw regressorFailure("patworks:decomposition:ScoreSize", `inverseTransform() needs rows of equally many scores, at most ${this.numComponents} each; got ${flat.length} numbers in rows of ${shown(width)}.`, "SHAPE_MISMATCH");
      }
      if (flat.some((v) => !Number.isFinite(v))) throw new PatworksError("NON_FINITE", "inverseTransform() needs scores that are finite numbers.");
      const X = Float64Array.from(call("PREDICT_FAILED", null, () => this.#live().inverseTransform(flat, width)));
      return { X, rows: flat.length / width, cols: this.axis.length, axis: this.axis.slice() };
    }

    /** The rows of `dataset` as the model describes them: a dataset. */
    async reconstruct(dataset) {
      const X = this.#rows(dataset, "reconstruct()");
      const model = this.#live();
      return new Dataset({ ...dataset, X: Float64Array.from(call("PREDICT_FAILED", dataset, () => model.inverseTransform(model.transform(X, dataset.rows), this.numComponents))) });
    }

    /**
     * How far rows are from the model: { ids, scoreDistance, orthogonalDistance,
     * scoreCutoff, orthogonalCutoff, inliers, scores, reconstruction,
     * residuals, columns } (matrices row-major). A row is an inlier within
     * both limits; each is judged by itself.
     */
    async diagnostics(dataset) {
      const X = this.#rows(dataset, "diagnostics()");
      const all = call("DIAGNOSTICS_FAILED", dataset, () => this.#live().diagnostics(X, dataset.rows));
      const [n, k, p] = [dataset.rows, this.numComponents, this.axis.length];
      let at = 0;
      const take = (count) => Float64Array.from(all.subarray(at, (at += count)));
      const [scores, reconstruction, residuals, scoreDistance, orthogonalDistance, within] = [n * k, n * p, n * p, n, n, n].map(take);
      const { scoreCutoff, orthogonalCutoff } = this;
      return { ids: dataset.ids.slice(), scoreDistance, orthogonalDistance, scoreCutoff, orthogonalCutoff, inliers: Array.from(within, Boolean), scores, reconstruction, residuals, columns: k };
    }

    describe() {
      return { ...this.steps[0] };
    }

    /** Release the engine's copy of the model. */
    dispose() {
      this.#model?.free();
      this.#model = null;
    }
  }

  return {
    codes,
    steps: {
      RobustPCA: {
        fit: (step, input) => {
          const model = fitted(step, input);
          try {
            const { scoreDistance, orthogonalDistance, ...details } = learned(model, input.dataset.ids);
            return { transform: (X, rows) => model.transform(X, rows), transformed: model.scores, names: namesOf(step.numComponents), details, free: () => model.free() };
          } catch (error) {
            model.free();
            throw error;
          }
        },
      },
    },

    /** robustPca().fit(dataset). */
    async fitRobustPca(step, dataset) {
      checkDataset(dataset, "The data of robustPca().fit()");
      requireFiniteSpectra(dataset, "robustPca().fit()");
      const model = call("FIT_FAILED", dataset, () => fitted(step, dataset));
      return new FittedRobustPca(step, model, dataset);
    },
  };
}
