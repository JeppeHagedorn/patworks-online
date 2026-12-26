// Maps of the samples: how well a map keeps the neighbours of the data
// (pw.trustworthiness()). patworks.js loads this file with the first call; the
// engine (embedding.rs, in the module of the later families) has the
// arithmetic, and goes in portions, so that a caller can show how far it is. No
// DOM.

export function functions({
  Dataset, PatworksError,
  callback, engine, matrixInput, onlyOptions, regressorError, regressorFailure, report, requireFiniteSpectra, shown,
}) {
  const codes = {
    "patworks:decomposition:EmbeddingScale": "FIT_FAILED",
    "patworks:metrics:TrustworthinessNeighbors": "INVALID_OPTION",
    "patworks:metrics:TrustworthinessRows": "SHAPE_MISMATCH",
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

  // ------------------------------------------------------------ trustworthiness

  const what = "trustworthiness()";
  /** A matrix of rows with their names, where it has some. */
  function rowsOf(given, name) {
    if (given instanceof Dataset) {
      requireFiniteSpectra(given, what);
      return given;
    }
    // (what transform() of a map, a pca() or the like gives)
    const scores = given?.scores !== undefined && Number.isInteger(given.columns);
    const { X, rows } = matrixInput(scores ? { X: given.scores, rows: given.scores.length / given.columns } : given, name);
    if (!X.every(Number.isFinite)) throw new PatworksError("NON_FINITE", `${name} must be finite numbers.`);
    return { X, rows, ids: scores ? given.ids : null };
  }

  /** The coordinates of a map. */
  function mapOf(given) {
    if (typeof given?.then === "function") throw new PatworksError("INVALID_OPTION", `The map of ${what} is a promise: write await before the call that makes it.`);
    return rowsOf(given, `The map of ${what}`);
  }

  return {
    codes,
    async trustworthiness(data, map, options = {}) {
      onlyOptions(what, options, ["numNeighbors", "onProgress"]);
      const { numNeighbors = 5 } = options;
      const onProgress = callback(options.onProgress, `onProgress of ${what}`);
      const one = typeof numNeighbors === "number";
      const list = one ? [numNeighbors] : Array.isArray(numNeighbors) || ArrayBuffer.isView(numNeighbors) ? Array.from(numNeighbors) : [];
      if (!list.length || !list.every((k) => Number.isInteger(k) && k > 0)) throw regressorFailure("patworks:metrics:TrustworthinessNeighbors", `numNeighbors of ${what} must be a whole number of at least 1, or a list of them; got ${shown(numNeighbors)}.`, "INVALID_OPTION");
      const places = mapOf(map);
      const { X, rows, ids } = rowsOf(data, `The data of ${what}`);
      if (ids && places.ids && ids.length === places.ids.length) {
        const at = ids.findIndex((id, i) => id !== places.ids[i]);
        if (at >= 0) throw regressorFailure("patworks:metrics:TrustworthinessRows", `The data and the map of ${what} are not the same samples in the same order: row ${at + 1} is ${ids[at]} in the data and ${places.ids[at]} in the map.`, "SHAPE_MISMATCH");
      }
      const run = await toItsEnd(call("INVALID_OPTION", null, () => engine().TrustRun.start(X, rows, places.X, places.rows, Uint32Array.from(list), [], [])), onProgress);
      const scores = run.scores();
      run.free();
      const half = list.length;
      const [value, continuity] = [scores.slice(0, half), scores.slice(half)].map((found) => (one ? found[0] : Array.from(found)));
      return { value, continuity, numNeighbors: one ? numNeighbors : list, numSamples: rows };
    },
  };
}
