// Spectra against a library of target spectra (pw.spectralSimilarity()), and
// the pure pixels of an image (pw.unmixSuccessiveProjection()). patworks.js
// loads this file with the first call; the engine (spectral_similarity.rs and
// unmixing.rs, in the module of the later families) has the arithmetic. No DOM.
//
// An image is given as rows of spectra, one per pixel, in the order in which
// PATworks (MATLAB) unfolds a height x width x bands cube: down the first
// column of the image, then down the second, and so on. Results per pixel are
// in that order too, and rows are counted from 0.

export function functions({ Dataset, PatworksError, choice, engine, matrixInput, number, regressorError, regressorFailure, requireFiniteSpectra, sameAxis, shown, wave7Options, whole }) {
  const codes = {
    "patworks:detection:SimilarityWidth": "SHAPE_MISMATCH",
    "patworks:detection:SimilarityClutter": "INVALID_OPTION",
    "patworks:detection:SingularClutter": "SINGULAR",
    "patworks:detection:Cube": "SHAPE_MISMATCH",
    "patworks:detection:Mask": "SHAPE_MISMATCH",
    "patworks:detection:Rank": "COMPONENTS_UNAVAILABLE",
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

  /** Spectra given as a dataset, { X, rows, cols } or an array of rows; `ids` and `axis` of a dataset. Rows that `used` (one flag per row) leaves out may hold anything. */
  function spectraOf(value, what, used = null) {
    if (value instanceof Dataset && !used) requireFiniteSpectra(value, what);
    const m = value instanceof Dataset ? { X: value.X, rows: value.rows, cols: value.cols, ids: value.ids.slice(), axis: value.axis } : { ...matrixInput(value, what), ids: null, axis: null };
    if (!m.rows || !m.cols) throw new PatworksError("EMPTY", `${what} has no spectra.`);
    const bad = m.X.findIndex((v, k) => !Number.isFinite(v) && (used?.[Math.floor(k / m.cols)] ?? true));
    if (bad >= 0) {
      const row = Math.floor(bad / m.cols);
      throw regressorFailure("MATLAB:validators:mustBeFinite", `${what} must hold finite numbers; ${m.ids ? `the row ${m.ids[row]}` : `row ${row} (from 0)`} does not`);
    }
    return m;
  }

  /** A mask as one byte per row, 1 where it is used; empty for none. */
  function maskOf(given, what) {
    if (given === null) return new Uint8Array(0);
    const mask = ArrayBuffer.isView(given) ? Array.from(given) : given;
    if (!Array.isArray(mask)) throw new PatworksError("INVALID_OPTION", `mask of ${what} must be a list of true and false, one per pixel; got ${shown(mask)}.`);
    const odd = mask.findIndex((v) => typeof v !== "boolean" && v !== 0 && v !== 1);
    if (odd >= 0) throw new PatworksError("INVALID_OPTION", `mask of ${what} must hold true and false (or 1 and 0) only; entry ${odd} (from 0) is ${shown(mask[odd])}.`);
    return Uint8Array.from(mask, Number);
  }

  /** [height, width] of an image of `rows` pixels, or null. */
  function imageSizeOf(size, rows, what) {
    if (size === null) return null;
    if (!Array.isArray(size) || size.length !== 2 || !size.every((v) => Number.isInteger(v) && v > 0) || size[0] * size[1] !== rows) {
      throw regressorFailure("patworks:detection:Cube", `imageSize of ${what} must be [height, width], whose product is the number of spectra, ${rows}; got ${shown(JSON.stringify(size))}`, codes["patworks:detection:Cube"]);
    }
    return size.slice();
  }

  const SIMILARITY = { method: ["sam", choice("sam", "gsam", "ace")], clutter: [null], regularization: [0.01, number({ nonNegative: true })] };
  const UNMIXING = { imageSize: [null], mask: [null], maxIterations: [500, whole(1)], tolerance: [1e-8, number({ positive: true })], tileSize: [8192, whole(1)] };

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

    async unmixSuccessiveProjection(spectra, count, options = {}) {
      const name = "unmixSuccessiveProjection()";
      const o = checked(name, options, UNMIXING);
      whole(1)(name, "count", count);
      const used = maskOf(o.mask, name);
      const { X, rows, cols, ids } = spectraOf(spectra, `The spectra of ${name}`, used.length ? used : null);
      const imageSize = imageSizeOf(o.imageSize, rows, name);
      // (An image of one band is no cube in PATworks.)
      if (cols < 2) throw regressorFailure("patworks:detection:Cube", `${name} needs spectra of at least 2 variables; they have ${cols}`, codes["patworks:detection:Cube"]);
      if (o.mask && !used.length) throw regressorFailure("patworks:detection:Mask", `mask of ${name} must have one entry per pixel, ${rows}; it is empty`, codes["patworks:detection:Mask"]);
      const found = call(() => engine().UnmixingResult.of(X, rows, cols, count, used, o.maxIterations, o.tolerance, o.tileSize));
      try {
        const { pixelIndices, converged, iterations } = JSON.parse(found.details());
        return {
          endmembers: { X: Float64Array.from(found.endmembers()), rows: count, cols },
          pixelIndices,
          pixelIds: ids && pixelIndices.map((row) => ids[row]),
          abundances: { X: Float64Array.from(found.abundances()), rows, cols: count },
          residual: Float64Array.from(found.residual()),
          converged,
          iterations,
          ids,
          imageSize,
        };
      } finally {
        found.free();
      }
    },
  };
}
