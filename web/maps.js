// Maps of the samples: t-SNE (pw.tsne()), UMAP (pw.umap(), a step and a model
// of its own) and how well a map keeps the neighbours of the data
// (pw.trustworthiness()). patworks.js loads this file with the first call; the
// engine (tsne.rs, umap.rs and embedding.rs, in the module of the later
// families) has the arithmetic, and goes in portions, so that a caller can show
// how far it is. No DOM.

export function functions({
  Dataset, PatworksError,
  callback, checkDataset, choice, engine, finiteNumber, matrixInput, number, onlyOptions, regressorError, regressorFailure, report, requireFiniteSpectra, sameAxis, seedRule, shown, wave7Options, whole, yesNo,
}) {
  const codes = {
    "patworks:decomposition:EmbeddingDiverged": "FIT_FAILED",
    "patworks:decomposition:EmbeddingMemoryLimit": "TOO_LARGE",
    "patworks:decomposition:EmbeddingScale": "FIT_FAILED",
    "patworks:decomposition:EmbeddingSize": "SHAPE_MISMATCH",
    "patworks:decomposition:InvalidMinDist": "INVALID_OPTION",
    "patworks:decomposition:InvalidPerplexity": "INVALID_OPTION",
    "patworks:decomposition:LocalConnectivity": "INVALID_OPTION",
    "patworks:decomposition:TooFewSamples": "TOO_FEW_ROWS",
    "patworks:metrics:TrustworthinessNeighbors": "INVALID_OPTION",
    "patworks:metrics:TrustworthinessRows": "SHAPE_MISMATCH",
    "patworks:metrics:TrustworthinessWidth": "SHAPE_MISMATCH",
  };
  /** What `run` gives; an engine error gets the code of its id above, or else `code`. */
  const call = (code, dataset, run) => {
    try {
      return run();
    } catch (error) {
      const id = /\((patworks:[\w:]+)\)$/.exec(error?.message)?.[1];
      throw codes[id] ? new PatworksError(codes[id], error.message, { id }) : regressorError(error, code, dataset);
    }
  };
  const named = (prefix, count) => Array.from({ length: count }, (_, a) => `${prefix}${a}`);
  /** Takes blocks of numbers off a flat list, one after the other. */
  const reader = (flat) => {
    let at = 0;
    return (count) => flat.slice(at, (at += count));
  };
  const listed = (ids) => `${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", ..." : ""}`;

  /** Multiplications, about, between two calls of onProgress: some tenths of a second at most. */
  const WORK = 1e8;
  /** Take an engine object to its end; what onProgress throws ends it before. */
  async function toItsEnd(run, onProgress, dataset) {
    try {
      for (let done = false; !done; ) {
        done = call("FIT_FAILED", dataset, () => run.step(WORK));
        await report(onProgress, JSON.parse(run.progress()));
      }
      return run;
    } catch (error) {
      run.free();
      throw error;
    }
  }

  /** What the two fitted maps share: where the samples lie, and what the spectra were before. */
  class FittedMap {
    #model;
    constructor(model, step, prefix, { ids, axis, axisUnit }) {
      this.#model = model;
      this.steps = [step];
      this.numComponents = step.numComponents;
      this.numSamples = ids.length;
      this.names = named(prefix, step.numComponents);
      this.axis = axis.slice();
      this.axisUnit = axisUnit;
      this.trainIds = ids.slice();
    }

    /** The engine's object, while there is one. */
    _live() {
      if (!this.#model) throw new PatworksError("STALE_HANDLE", "This fitted map was disposed.");
      return this.#model;
    }

    _rows(dataset) {
      this._live();
      checkDataset(dataset, "The data of transform()");
      if (!sameAxis(dataset.axis, this.axis)) throw new PatworksError("AXIS_MISMATCH", "These data are not on the axis of the map's spectra.");
      requireFiniteSpectra(dataset, "transform()");
      return dataset;
    }

    _places(dataset, scores) {
      return { ids: dataset.ids.slice(), scores, columns: this.numComponents, names: this.names.slice() };
    }

    /** The step that it was fitted from: pipeline() takes it. */
    describe() {
      return { ...this.steps[0] };
    }

    /** Release the engine's copy; the numbers that stand here stay. */
    dispose() {
      this.#model?.free();
      this.#model = null;
    }
  }

  // ------------------------------------------------------------ t-SNE

  const above = (least, orEqual) => (f, name, value) => {
    finiteNumber(f, name, value);
    if (!(value > least || (orEqual && value === least))) throw new PatworksError("INVALID_OPTION", `${name} of ${f} must be ${orEqual ? "at least" : "above"} ${least}; got ${shown(value)}.`);
  };
  const tsneRules = {
    numComponents: [2, whole(1)],
    perplexity: [30, above(1)],
    maxIterations: [1000, whole(1)],
    learningRate: [200, number({ positive: true })],
    earlyExaggeration: [12, above(1, true)],
    exaggerationIterations: [250, whole(0)],
    minGradientNorm: [1e-7, number({ nonNegative: true })],
    seed: [0, seedRule],
    initialization: ["pca", choice("pca", "random")],
    standardize: [false, yesNo],
    maxMemoryMB: [512, number({ positive: true })],
  };

  class FittedTsne extends FittedMap {
    #training;
    constructor(model, step, dataset, training) {
      super(model, step, "tsne", dataset);
      this.#training = training;
      const n = this.numSamples;
      const said = JSON.parse(model.details());
      const take = reader(model.numbers());
      this.mean = take(this.axis.length);
      this.scale = take(this.axis.length);
      this.bandwidths = take(n);
      this.conditionalEntropy = take(n);
      /** Rows x numComponents, row-major. */
      this.embedding = take(n * this.numComponents);
      this.costHistory = take(said.numIterations);
      Object.assign(this, said);
      this.achievedPerplexity = this.conditionalEntropy.map(Math.exp);
      const { perplexity } = step;
      const missed = (why, those) => {
        const far = this.trainIds.filter((_, i) => !said.entropyConverged[i] && those(this.achievedPerplexity[i]));
        return far.length ? [`The perplexity ${perplexity} was not reached for ${far.length} of ${n} samples (${listed(far)}): ${why}. achievedPerplexity says what they have.`] : [];
      };
      this.warnings =
        perplexity > n - 1
          ? missed(`it counts neighbours, and a sample has only ${n - 1} others here. Take fewer, about a third of the samples`, () => true)
          : [...missed("as many or more others are equally near to them", (reached) => reached > perplexity), ...missed("too few others are near enough to them to count at all", (reached) => reached < perplexity)];
    }

    /** The options, as tsne() takes them. */
    describe() {
      const { op, version, ...options } = this.steps[0];
      return options;
    }

    /** The map, for the training spectra as they were; t-SNE has no place for others. */
    async transform(dataset, options = {}) {
      onlyOptions("transform()", options, []);
      const { X } = this._rows(dataset);
      if (X.length !== this.#training.length || !X.every((v, i) => v === this.#training[i])) {
        throw regressorFailure("patworks:decomposition:TransductiveEmbedding", "t-SNE cannot place new samples on a map: it moves the training samples only. Take umap() or a PCA, which can, or fit t-SNE on all samples together.", "UNSUPPORTED_MODEL");
      }
      return this._places(dataset, this.embedding.slice());
    }

    /** The Kullback-Leibler divergence of other coordinates of the same samples (rows, or { X, rows }), and its gradient (row-major): { cost, gradient }. */
    objective(coordinates) {
      const model = this._live();
      const { X, rows } = matrixInput(coordinates, "The coordinates of objective()");
      if (!X.every(Number.isFinite)) throw new PatworksError("NON_FINITE", "The coordinates of objective() must be finite numbers.");
      const found = call("INVALID_OPTION", null, () => model.objective(X, rows));
      return { cost: found[0], gradient: found.slice(1) };
    }

    /** The joint probabilities of the samples (n x n, row-major), which the map is to follow. */
    probabilityMatrix() {
      return this._live().probabilities();
    }
  }

  // ------------------------------------------------------------ UMAP

  const umapRun = (o, { X, rows, cols }) =>
    engine().UmapModel.start(X, rows, cols, o.numComponents, o.numNeighbors, o.minDist, o.spread, o.localConnectivity, o.maxIterations, o.transformEpochs, o.learningRate, o.negativeSampleRate, o.repulsionStrength, o.initialization === "random", o.standardize, o.seed, o.maxMemoryMB);
  /** What a fitted one says of itself, in a pipeline and alone. */
  const umapDetails = (model) => {
    const { curve, ...said } = JSON.parse(model.details());
    return { curveA: curve[0], curveB: curve[1], ...said, terminationReason: "fixed-epochs-completed" };
  };

  /**
   * Whose neighbours' weights do not add up as they should, and why: with
   * localConnectivity 1, the default, only others that are equally near (or
   * nearly so: a width is at least a thousandth of the mean distance) keep the
   * sum above log2(numNeighbors); larger, it gives so many of them full weight.
   */
  function unevenWeights({ numNeighbors: k, localConnectivity }, distances, converged, ids) {
    const byTies = (i) => {
      const own = distances.subarray(k * i, k * (i + 1));
      const nearest = own.find((d) => d > 0) ?? 0;
      const least = Math.max((1e-3 * own.reduce((sum, d) => sum + d, 0)) / k, Number.MIN_VALUE);
      return own.reduce((sum, d) => sum + Math.exp(-Math.max(d - nearest, 0) / least), 0) > Math.log2(k) + 1e-4;
    };
    const tied = [];
    const joined = [];
    ids.forEach((id, i) => {
      if (!converged[i]) (localConnectivity <= 1 || byTies(i) ? tied : joined).push(id);
    });
    const said = (list, why) => (list.length ? [`The weights of the neighbours of ${list.length} of ${ids.length} samples (${listed(list)}) do not add up to log2(numNeighbors): ${why}`] : []);
    return [
      ...said(tied, "too many of their neighbours are equally near."),
      ...said(joined, `localConnectivity ${localConnectivity} gives too many of the ${k} neighbours full weight. Take a smaller one, or more neighbours.`),
    ];
  }

  class FittedUmap extends FittedMap {
    constructor(model, step, dataset) {
      super(model, step, "umap", dataset);
      const n = this.numSamples;
      const take = reader(model.numbers());
      this.mean = take(this.axis.length);
      this.scale = take(this.axis.length);
      this.rho = take(n);
      this.sigma = take(n);
      /** Rows x numComponents, row-major. */
      this.embedding = take(n * this.numComponents);
      /** Rows x numNeighbors, row-major: the nearest first; places of rows count from 0. */
      this.neighborDistances = take(n * step.numNeighbors);
      this.neighborIndices = model.neighbors();
      const places = model.graphPlaces();
      /** The entries of the symmetric graph that are not zero. */
      this.graph = { rows: places.slice(0, places.length / 2), columns: places.slice(places.length / 2), weights: model.graphWeights() };
      Object.assign(this, umapDetails(model));
      this.warnings = unevenWeights(step, this.neighborDistances, this.membershipConverged, this.trainIds);
    }

    /** The places of the rows of `dataset` on the map: { ids, scores (rows x columns, row-major), columns, names }. */
    async transform(dataset, options = {}) {
      onlyOptions("transform()", options, []);
      const { X, rows } = this._rows(dataset);
      return this._places(dataset, call("PREDICT_FAILED", dataset, () => this._live().transform(X, rows)));
    }
  }

  // ------------------------------------------------------------ trustworthiness

  const what = "trustworthiness()";
  /** Refuse a promise, and a model in the place of the scores that it gives. */
  function refuseModels(given, name) {
    if (typeof given?.then === "function") throw new PatworksError("INVALID_OPTION", `${name} is a promise: write await before the call that makes it.`);
    if (typeof given?.transform === "function") throw new PatworksError("INVALID_OPTION", `${name} is a fitted model, not what it gives: write await model.transform(data) in its place.`);
    if (typeof given?.fit === "function") throw regressorFailure("patworks:metrics:TrustworthinessUnfitted", `${name} is a model that is not fitted: fit it, and give what it makes of the data, as in const model = await pw.pca({ numComponents: 2 }).fit(data) and then await model.transform(data).`, "NOT_FITTED");
  }
  /** A matrix of rows with their names, where it has some. */
  function rowsOf(given, name) {
    if (given instanceof Dataset) {
      requireFiniteSpectra(given, what);
      return given;
    }
    refuseModels(given, name);
    // (what transform() of a map, a pca() or the like gives)
    const scores = given?.scores !== undefined && Number.isInteger(given.columns);
    const { X, rows } = matrixInput(scores ? { X: given.scores, rows: given.scores.length / given.columns } : given, name);
    if (!X.every(Number.isFinite)) throw new PatworksError("NON_FINITE", `${name} must be finite numbers.`);
    return { X, rows, ids: scores ? given.ids : null };
  }

  /** The coordinates of a map: of a fitted one with the mean and scale that it saw the data through. */
  function mapOf(given) {
    if (given instanceof FittedMap) return { X: given.embedding, rows: given.numSamples, ids: given.trainIds, mean: given.mean, scale: given.scale };
    if (given?.op === "UMAP") throw regressorFailure("patworks:metrics:TrustworthinessUnfitted", `The map of ${what} is a umap() that is not fitted: give await umap(...).fit(dataset).`, "NOT_FITTED");
    return rowsOf(given, `The map of ${what}`);
  }

  return {
    codes,
    steps: {
      UMAP: {
        fit: (step, input) => {
          const model = call("FIT_FAILED", input.dataset, () => umapRun(step, input));
          try {
            while (!call("FIT_FAILED", input.dataset, () => model.step(Infinity)));
          } catch (error) {
            model.free();
            throw error;
          }
          const embedding = model.embedding();
          const said = umapDetails(model);
          return {
            transformed: embedding,
            transform: (X, rows, data) => call("TRANSFORM_FAILED", data, () => model.transform(X, rows)),
            names: named("umap", step.numComponents),
            details: { ...said, embedding, trainIds: input.dataset.ids.slice() },
            warnings: said.membershipConverged.every(Boolean) ? [] : unevenWeights(step, model.numbers().slice(-input.rows * step.numNeighbors), said.membershipConverged, input.dataset.ids),
            free: () => model.free(),
          };
        },
      },
    },

    async tsne(dataset, options = {}) {
      checkDataset(dataset, "The data of tsne()");
      const { onProgress: given, ...o } = wave7Options("tsne()", options, { ...Object.fromEntries(Object.entries(tsneRules).map(([key, [value]]) => [key, value])), onProgress: undefined });
      const onProgress = callback(given, "onProgress of tsne()");
      for (const [key, [, rule]] of Object.entries(tsneRules)) o[key] = rule("tsne()", key, o[key]) ?? o[key];
      requireFiniteSpectra(dataset, "tsne()");
      const { X, rows, cols, ids, axis, axisUnit } = dataset;
      const run = call("FIT_FAILED", dataset, () =>
        engine().TsneModel.start(X, rows, cols, o.numComponents, o.perplexity, o.maxIterations, o.learningRate, o.earlyExaggeration, o.exaggerationIterations, o.minGradientNorm, o.seed, o.initialization === "random", o.standardize, o.maxMemoryMB));
      // (as they are now: the caller may change its own while this runs)
      const held = { ids: ids.slice(), axis: axis.slice(), axisUnit };
      const training = Float64Array.from(X);
      return new FittedTsne(await toItsEnd(run, onProgress), Object.freeze({ op: "TSNE", version: 1, ...o }), held, training);
    },

    async fitUmap(step, dataset, options = {}) {
      checkDataset(dataset, "The data of umap().fit()");
      onlyOptions("umap().fit()", options, ["onProgress"]);
      const onProgress = callback(options.onProgress, "onProgress of umap().fit()");
      requireFiniteSpectra(dataset, "umap().fit()");
      const run = call("FIT_FAILED", dataset, () => umapRun(step, dataset));
      const held = { ids: dataset.ids.slice(), axis: dataset.axis.slice(), axisUnit: dataset.axisUnit };
      return new FittedUmap(await toItsEnd(run, onProgress), step, held);
    },

    async trustworthiness(data, map, options = {}) {
      onlyOptions(what, options, ["numNeighbors", "onProgress"]);
      const { numNeighbors = 5 } = options;
      const onProgress = callback(options.onProgress, `onProgress of ${what}`);
      const one = typeof numNeighbors === "number";
      const list = one ? [numNeighbors] : Array.isArray(numNeighbors) || ArrayBuffer.isView(numNeighbors) ? Array.from(numNeighbors) : [];
      if (!list.length || !list.every((k) => Number.isInteger(k) && k > 0)) throw regressorFailure("patworks:metrics:TrustworthinessNeighbors", `numNeighbors of ${what} must be a whole number of at least 1, or a list of them; got ${list.length || !Array.isArray(numNeighbors) ? shown(numNeighbors) : "an empty list"}.`, "INVALID_OPTION");
      const places = mapOf(map);
      const { X, rows, ids } = rowsOf(data, `The data of ${what}`);
      if (ids && places.ids && ids.length === places.ids.length) {
        const at = ids.findIndex((id, i) => id !== places.ids[i]);
        if (at >= 0) throw regressorFailure("patworks:metrics:TrustworthinessRows", `The data and the map of ${what} are not the same samples in the same order: row ${at + 1} is ${ids[at]} in the data and ${places.ids[at]} in the map.`, "SHAPE_MISMATCH");
      }
      const run = await toItsEnd(call("INVALID_OPTION", null, () => engine().TrustRun.start(X, rows, places.X, places.rows, Uint32Array.from(list), places.mean ?? [], places.scale ?? [])), onProgress);
      const scores = run.scores();
      run.free();
      const half = list.length;
      const [value, continuity] = [scores.slice(0, half), scores.slice(half)].map((found) => (one ? found[0] : Array.from(found)));
      return { value, continuity, numNeighbors: one ? numNeighbors : list, numSamples: rows };
    },
  };
}
