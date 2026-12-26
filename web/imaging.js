// Spectra against a library of target spectra (pw.spectralSimilarity()).
// patworks.js loads this file with the first call; the engine
// (spectral_similarity.rs, in the module of the later families) has the
// arithmetic. No DOM.

export function functions({ Dataset, PatworksError, choice, engine, matrixInput, number, regressorError, regressorFailure, requireFiniteSpectra, sameAxis, wave7Options }) {
  const codes = {
    "patworks:detection:SimilarityWidth": "SHAPE_MISMATCH",
    "patworks:detection:SimilarityClutter": "INVALID_OPTION",
    "patworks:detection:SingularClutter": "SINGULAR",
  };
  const call = (run) => {
    try {
      return run();
    } catch (error) {
      throw regressorError(error, "DETECTION_FAILED", null, codes);
    }
  };

  /** The options of a function: `rules` is { option: [default, check] }, as later() of patworks.js has them. */
  function checked(name, given, rules) {
    const o = wave7Options(name, given, Object.fromEntries(Object.entries(rules).map(([key, [value]]) => [key, value])));
    for (const [key, [, rule]] of Object.entries(rules)) o[key] = rule?.(name, key, o[key]) ?? o[key];
    return o;
  }

  /** Spectra given as a dataset, { X, rows, cols } or an array of rows; `ids` and `axis` of a dataset. */
  function spectraOf(value, what) {
    if (value instanceof Dataset) {
      requireFiniteSpectra(value, what);
      return { X: value.X, rows: value.rows, cols: value.cols, ids: value.ids.slice(), axis: value.axis };
    }
    const m = matrixInput(value, what);
    if (!m.rows || !m.cols) throw new PatworksError("EMPTY", `${what} has no spectra.`);
    const bad = m.X.findIndex((v) => !Number.isFinite(v));
    if (bad >= 0) throw regressorFailure("MATLAB:validators:mustBeFinite", `${what} must hold finite numbers; row ${Math.floor(bad / m.cols)} (from 0) does not`);
    return { ...m, ids: null, axis: null };
  }

  const SIMILARITY = { method: ["sam", choice("sam", "gsam", "ace")], clutter: [null], regularization: [0.01, number({ nonNegative: true })] };

  return {
    codes,

    async spectralSimilarity(spectra, targets, options = {}) {
      const { method, clutter, regularization } = checked("spectralSimilarity()", options, SIMILARITY);
      const x = spectraOf(spectra, "The spectra of spectralSimilarity()");
      const t = spectraOf(targets, "The targets of spectralSimilarity()");
      // (As in PATworks, "sam" does not look at the background spectra.)
      const c = method === "sam" || clutter === null ? null : spectraOf(clutter, "clutter of spectralSimilarity()");
      for (const [other, what] of [[t, "The targets"], [c, "The clutter"]]) {
        if (other?.axis && x.axis && other.cols === x.cols && !sameAxis(other.axis, x.axis)) throw new PatworksError("AXIS_MISMATCH", `${what} of spectralSimilarity() are at other positions of the axis than the spectra: interpolate them to one axis first (pw.interpolateAxis()).`);
      }
      const none = new Float64Array(0);
      const found = call(() => engine().SimilarityResult.of(x.X, x.rows, x.cols, t.X, t.rows, t.cols, method, c?.X ?? none, c?.rows ?? 0, c?.cols ?? 0, regularization));
      try {
        const { center, undefinedSamples, undefinedTargets } = JSON.parse(found.details());
        return { method, scores: { X: Float64Array.from(found.scores()), rows: x.rows, cols: t.rows }, ids: x.ids, targetIds: t.ids, center: Float64Array.from(center), undefinedSamples, undefinedTargets };
      } finally {
        found.free();
      }
    },
  };
}
