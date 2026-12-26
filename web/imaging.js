// Spectra against a library of target spectra (pw.spectralSimilarity()), the
// pure pixels of an image (pw.unmixSuccessiveProjection()), and the pixels that
// hold a known material (pw.iterativeTargetDetection(), and with its model
// pw.applyTargetDetection() and pw.scoreTargetTiles()), and what stands out in
// the lines of a line-scan camera (pw.streamingRx()). patworks.js loads this
// file with the first call; the engine (spectral_similarity.rs, unmixing.rs,
// target_detection.rs and streaming_rx.rs, in the module of the later families) has the arithmetic.
// No DOM.
//
// An image is given as rows of spectra, one per pixel, in the order in which
// PATworks (MATLAB) unfolds a height x width x bands cube: down the first
// column of the image, then down the second, and so on. Results per pixel are
// in that order too, and rows are counted from 0.

import { unitKey } from "./csv.js";

export function functions({ Dataset, PatworksError, choice, engine, fromInfinity, matrixInput, number, regressorError, regressorFailure, requireFiniteSpectra, sameAxis, shown, wave7Options, whole }) {
  const codes = {
    "patworks:detection:SimilarityWidth": "SHAPE_MISMATCH",
    "patworks:detection:SimilarityClutter": "INVALID_OPTION",
    "patworks:detection:SingularClutter": "SINGULAR",
    "patworks:detection:Cube": "SHAPE_MISMATCH",
    "patworks:detection:Mask": "SHAPE_MISMATCH",
    "patworks:detection:Rank": "COMPONENTS_UNAVAILABLE",
    "patworks:detection:ZeroSpectrum": "ZERO_SPECTRUM",
    "patworks:detection:Sink": "INVALID_OPTION",
    "patworks:detection:Line": "SHAPE_MISMATCH",
    "patworks:detection:Bands": "SHAPE_MISMATCH",
    "MATLAB:posdef": "SINGULAR",
    "patworks:detection:InvalidThresholds": "INVALID_OPTION",
    "patworks:detection:InvalidMask": "SHAPE_MISMATCH",
    "patworks:detection:InvalidNames": "INVALID_OPTION",
    "patworks:detection:BandMismatch": "SHAPE_MISMATCH",
    "patworks:detection:InsufficientData": "TOO_FEW_ROWS",
    "patworks:detection:SpectralAxis": "INVALID_OPTION",
    "patworks:detection:SpectralAxisMismatch": "AXIS_MISMATCH",
    "patworks:detection:InvalidModel": "INVALID_MODEL",
    "patworks:detection:ModelVersion": "INVALID_MODEL",
    "patworks:detection:ClutterRank": "COMPONENTS_UNAVAILABLE",
    "patworks:detection:UnidentifiableTargets": "UNIDENTIFIABLE",
  };
  const refuse = (id, message) => regressorFailure(`patworks:detection:${id}`, message, codes[`patworks:detection:${id}`]);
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

  /** Spectra given as a dataset, { X, rows, cols } or an array of rows; `ids`, `axis` and `axisUnit` of a dataset. Rows that `used` (one flag per row) leaves out may hold anything. */
  function spectraOf(value, what, used = null) {
    if (value instanceof Dataset && !used) requireFiniteSpectra(value, what);
    const m = value instanceof Dataset ? { X: value.X, rows: value.rows, cols: value.cols, ids: value.ids.slice(), axis: value.axis, axisUnit: value.axisUnit ?? "" } : { ...matrixInput(value, what), ids: null, axis: null };
    if (!m.rows || !m.cols) throw new PatworksError("EMPTY", `${what}: none were given.`);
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

  /** [height, width] of an image of `rows` pixels (`sides`: what a function calls them), or null. */
  function imageSizeOf(size, rows, what, sides = "[height, width]") {
    if (size === null) return null;
    if (!Array.isArray(size) || size.length !== 2 || !size.every((v) => Number.isInteger(v) && v > 0) || size[0] * size[1] !== rows) {
      throw regressorFailure("patworks:detection:Cube", `imageSize of ${what} must be ${sides}, whose product is the number of spectra, ${rows}; got ${shown(JSON.stringify(size))}`, codes["patworks:detection:Cube"]);
    }
    return size.slice();
  }

  /** What two axes, { axis, axisUnit }, differ in: "positions", "unit" (where both have one, however it is spelled), or null. */
  function apart(a, b) {
    if (!sameAxis(a.axis, b.axis)) return "positions";
    const [one, other] = [unitKey(a.axisUnit), unitKey(b.axisUnit)];
    return one && other && one !== other ? "unit" : null;
  }

  /** Refuses spectra (`what`: "The targets of ...") that are on another axis than those of `x`, where both have one. */
  function onOneAxis(x, other, what) {
    if (!other?.axis || !x.axis || other.cols !== x.cols) return;
    const difference = apart(other, x);
    if (difference === "positions") throw new PatworksError("AXIS_MISMATCH", `${what} are at other positions of the axis than the spectra: interpolate them to one axis first (pw.interpolateAxis()).`);
    if (difference === "unit") throw new PatworksError("AXIS_MISMATCH", `${what} have their axis in ${shown(other.axisUnit.trim())}, the spectra in ${shown(x.axisUnit.trim())}: give both in one unit.`);
  }

  /** Spectra whose shape counts: as spectraOf(), and none that is used may be 0 throughout; `advice` for one that is. */
  function shapesOf(value, what, used = null, advice = "leave it out") {
    const m = spectraOf(value, what, used);
    for (let i = 0; i < m.rows; i++) {
      if ((used?.[i] ?? true) && m.X.subarray(i * m.cols, (i + 1) * m.cols).every((v) => v === 0)) {
        throw refuse("ZeroSpectrum", `${what}: ${m.ids ? `the row ${m.ids[i]}` : `row ${i} (from 0)`} is 0 throughout, so it has no shape to compare; ${advice}`);
      }
    }
    return m;
  }

  /** The pixels of an image and which of them to use, by the options imageSize and mask; `id` of a mask that does not fit. */
  function pixelsOf(spectra, o, name, id = "InvalidMask") {
    const used = maskOf(o.mask, name);
    const m = shapesOf(spectra, `The spectra of ${name}`, o.mask === null ? null : used, "leave it out (mask)");
    if (o.mask !== null && used.length !== m.rows) throw refuse(id, `mask of ${name} must have one entry per pixel, ${m.rows}; it has ${used.length}`);
    return { ...m, used, imageSize: imageSizeOf(o.imageSize, m.rows, name) };
  }

  /** The positions of the variables and their unit: those of a dataset, or the options axis and axisUnits; null and "" for none. `unitless`: axis may come alone. */
  function axisOf(m, o, name, unitless = false) {
    if (m.axis) {
      if (o.axis !== null || o.axisUnits !== "") throw refuse("SpectralAxis", `${name} takes the axis from the dataset; axis and axisUnits are for spectra given as rows`);
      return { axis: Array.from(m.axis), axisUnits: m.axisUnit.trim() };
    }
    const axisUnits = typeof o.axisUnits === "string" ? o.axisUnits.trim() : null;
    if (axisUnits === null || (o.axis === null ? axisUnits !== "" : axisUnits === "" && !unitless)) throw refuse("SpectralAxis", `${name} needs axis and axisUnits together: a number per variable, and their unit as text`);
    if (o.axis === null) return { axis: null, axisUnits };
    const axis = ArrayBuffer.isView(o.axis) || Array.isArray(o.axis) ? Array.from(o.axis) : [];
    const rises = axis[1] > axis[0];
    if (axis.length !== m.cols || !axis.every((v, j) => Number.isFinite(v) && (j === 0 || (v !== axis[j - 1] && v > axis[j - 1] === rises)))) {
      throw refuse("SpectralAxis", `axis of ${name} must hold ${m.cols} numbers, one per variable, that only rise or only fall`);
    }
    return { axis, axisUnits };
  }

  /** What is called what: the numbers of target_detection.rs. */
  const CALLS = ["clutter", "possible", "detected", "no-call", "excluded"];

  /** What a TargetResult says of its pixels; frees it. */
  function callsOf(found, rows, targets) {
    try {
      const classes = Array.from(found.classes(), (k) => CALLS[k]);
      const pixelClass = Array.from(found.pixel_class(), (k) => CALLS[k]);
      return {
        pixelClass,
        classifications: pixelClass.map((_, i) => classes.slice(i * targets, (i + 1) * targets)),
        contributions: { X: Float64Array.from(found.contributions()), rows, cols: targets },
        scores: { X: Float64Array.from(found.scores()), rows, cols: targets },
        qResiduals: Float64Array.from(found.q()),
        clutterMask: pixelClass.map((call) => call === "clutter"),
      };
    } finally {
      found.free();
    }
  }

  /** A list of rows of `cols` finite numbers as one array; null when it is none. (A model read from a file may hold anything.) */
  const flatRows = (rows, cols) => {
    const list = Array.isArray(rows) && rows.every((row) => Array.isArray(row) && row.length === cols) ? rows.flat() : [NaN];
    return list.every(Number.isFinite) ? Float64Array.from(list) : null;
  };

  /** The model of a fit, or of its whole result, checked: what the engine takes of it. */
  function modelOf(given, name) {
    const m = given?.model ?? given;
    const wrong = (what) => refuse("InvalidModel", `The model of ${name} ${what}; give the model of an iterativeTargetDetection() result`);
    if (m?.kind !== "TargetDetection" || !Object.hasOwn(m, "version")) throw wrong(`is no target detector (got ${shown(m?.kind ?? m)})`);
    if (m.version !== 1) throw refuse("ModelVersion", `${name} reads version 1 of a target detector; this one has version ${shown(m.version)}`);
    const { targets, clutterBasis, whiteningDirections, whiteningFactors, clutterMeanContribution, scoreScale, coefficientResolution, lowThreshold, highThreshold, qLimit, targetNames, axis, axisUnits } = m;
    const [count, cols] = [targets?.length, targets?.[0]?.length];
    const matrices = [targets, clutterBasis, whiteningDirections].map((rows) => flatRows(rows, cols));
    if (!(cols > 0) || matrices.includes(null) || !clutterBasis.length) throw wrong("needs targets, clutterBasis and whiteningDirections as rows of finite numbers, one per variable");
    const vectors = [[whiteningFactors, whiteningDirections.length], [clutterMeanContribution, count], [scoreScale, count]].map(([list, length]) => (Array.isArray(list) ? flatRows([list], length) : null));
    const positive = (list) => list.every((v) => v > 0);
    if (vectors.includes(null) || !positive(vectors[0]) || !positive(vectors[2])) throw wrong("needs a factor above 0 per whitening direction, and a mean and a scale above 0 per target");
    const limits = [coefficientResolution, lowThreshold, highThreshold, qLimit];
    if (!limits.every((v) => Number.isFinite(v) && v >= 0) || lowThreshold === 0 || highThreshold <= lowThreshold) throw wrong("needs a resolution and a limit of Q of at least 0, and a high threshold above a low one above 0");
    if (!namesFit(targetNames, count)) throw wrong("needs a name for each target");
    if (typeof axisUnits !== "string" || (axis !== null && !flatRows([axis], cols))) throw wrong("needs one position per variable and their unit, or null and an empty text");
    return { cols, targetNames, qLimit, axis, axisUnits, engine: [...matrices, ...vectors, Float64Array.from(limits)] };
  }

  /** Whether a list has a text for each of `count` targets, no two alike. */
  const namesFit = (names, count) => Array.isArray(names) && names.length === count && names.every((v) => typeof v === "string" && v.trim()) && new Set(names).size === count;

  /** Refuses spectra (pixelsOf()) that are not on the axis of a model. A model without one, as one of plain rows is, counts variables only. */
  function sameVariables(model, x, o, name) {
    if (x.cols !== model.cols) throw refuse("BandMismatch", `The spectra of ${name} have ${x.cols} variables, the model ${model.cols}`);
    // (A dataset may have an axis without a unit, and so its model: rows then need none either.)
    const { axis, axisUnits } = axisOf(x, o, name, model.axis !== null && !model.axisUnits);
    if (model.axis === null) {
      if (axis && !x.axis) throw refuse("SpectralAxisMismatch", `The model of ${name} was fitted on rows without an axis, so it cannot compare one: leave axis and axisUnits out`);
      return;
    }
    const [range, order, options] = model.axisUnits ? [` ${model.axisUnits}`, "unit and order", "axis and axisUnits"] : [", without a unit", "order", "axis"];
    const needs = `${name} needs spectra on the axis of the model (${model.axis[0]} to ${model.axis.at(-1)}${range}), in its ${order}`;
    if (!axis) throw refuse("SpectralAxisMismatch", `${needs}: give ${options}, or a dataset`);
    const difference = apart({ axis, axisUnit: axisUnits }, { axis: model.axis, axisUnit: model.axisUnits });
    if (difference === "positions") throw refuse("SpectralAxisMismatch", `${needs}. These are at other positions, or in another order: interpolate them to it (pw.interpolateAxis()), or fit a model on theirs`);
    if (difference === "unit") throw refuse("SpectralAxisMismatch", `${needs}. The axis of these is in ${shown(axisUnits)}: give both in one unit`);
  }

  const SCENE = { imageSize: [null], mask: [null], axis: [null], axisUnits: [""] };
  const DETECTION = {
    ...SCENE,
    targetNames: [null],
    clutterComponents: [1, whole(1)],
    method: ["els-gls", choice("els", "els-gls")],
    maxCondition: [10, number()],
    lowThreshold: [2.5, number({ positive: true })],
    highThreshold: [5, number({ positive: true })],
    confidence: [0.999],
    maxIterations: [10, whole(1)],
  };
  const STREAM = { numProjections: [8, whole(1)], momentum: [0.1, number({ positive: true })], warmupLines: [10, whole(1)], regularization: [1e-6, number({ positive: true })], seed: [380, whole(0)], updateLimit: [Infinity] };
  const SIMILARITY = { method: ["sam", choice("sam", "gsam", "ace")], clutter: [null], regularization: [0.01, number({ nonNegative: true })] };
  const UNMIXING = { imageSize: [null], mask: [null], maxIterations: [500, whole(1)], tolerance: [1e-8, number({ positive: true })], tileSize: [8192, whole(1)] };

  /** The state of a streamingRx(): what the lines so far have left. Never changed: score() gives the next one. */
  class StreamingRxDetector {
    constructor(options, { projection = null, mean = null, covariance = null, linesSeen = 0, axis = null, axisUnit = "" } = {}) {
      Object.assign(this, { options, projection, mean, covariance, linesSeen, axis, axisUnit });
      Object.freeze(this);
    }

    /** The distances of the pixels of some lines (a list of rows is one line; imageSize [lines, pixels] for more, down each column) and the detector after them. */
    score(lines, given = {}) {
      const name = "score() of streamingRx()";
      const { imageSize } = checked(name, given, { imageSize: [null] });
      const { X, rows, cols, ids, axis, axisUnit: unit = "" } = spectraOf(lines, `The lines of ${name}`);
      const axisUnit = unit.trim();
      const size = imageSizeOf(imageSize, rows, name, "[lines, pixels]") ?? [1, rows];
      if (size[1] < 2) throw refuse("Line", `${name} needs at least two pixels in a line; got ${size[1]}${imageSize === null ? " (for more lines at once give imageSize)" : ""}`);
      const { options: o, projection, mean, covariance, linesSeen } = this;
      if (projection && projection.rows !== cols) throw refuse("Bands", `The lines before had ${projection.rows} variables, these have ${cols}: another camera or range needs a new streamingRx()`);
      const difference = this.axis && axis && apart(this, { axis, axisUnit });
      if (difference === "positions") throw new PatworksError("AXIS_MISMATCH", `The lines of ${name} are at other positions of the axis than those before: another camera or range needs a new streamingRx().`);
      if (difference === "unit") throw new PatworksError("AXIS_MISMATCH", `The lines of ${name} have their axis in ${shown(axisUnit)}, those before in ${shown(this.axisUnit)}: give all in one unit.`);
      const none = new Float64Array(0);
      const found = call(() => engine().StreamingResult.of(X, rows, cols, size[0], o.numProjections, o.momentum, o.warmupLines, o.regularization, o.seed, o.updateLimit, projection?.X ?? none, mean ?? none, covariance?.X ?? none, linesSeen));
      try {
        const next = found.mean();
        const square = (list, rows) => ({ X: Float64Array.from(list), rows, cols: next.length });
        return {
          distances: Float64Array.from(found.distances()),
          ids,
          imageSize: size,
          detector: new StreamingRxDetector(o, { projection: square(found.projection(), cols), mean: Float64Array.from(next), covariance: square(found.covariance(), next.length), linesSeen: found.lines_seen(), axis: this.axis ?? (axis && Float64Array.from(axis)), axisUnit: this.axisUnit || axisUnit }),
        };
      } finally {
        found.free();
      }
    }
  }

  return {
    codes,

    async spectralSimilarity(spectra, targets, options = {}) {
      const { method, clutter, regularization } = checked("spectralSimilarity()", options, SIMILARITY);
      const x = spectraOf(spectra, "The spectra of spectralSimilarity()");
      const t = spectraOf(targets, "The targets of spectralSimilarity()");
      // (As in PATworks, "sam" does not look at the background spectra.)
      const c = method === "sam" || clutter === null ? null : spectraOf(clutter, "clutter of spectralSimilarity()");
      onOneAxis(x, t, "The targets of spectralSimilarity()");
      onOneAxis(x, c, "The background spectra (clutter) of spectralSimilarity()");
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

    async iterativeTargetDetection(spectra, targets, options = {}) {
      const name = "iterativeTargetDetection()";
      const o = checked(name, options, DETECTION);
      const { clutterComponents, method, maxCondition, lowThreshold, highThreshold, confidence, maxIterations } = o;
      if (!(typeof confidence === "number" && confidence > 0.5 && confidence < 1)) throw new PatworksError("INVALID_OPTION", `confidence of ${name} must be a number between 0.5 and 1; got ${shown(confidence)}.`);
      if (maxCondition < 1) throw new PatworksError("INVALID_OPTION", `maxCondition of ${name} must be at least 1; got ${maxCondition}.`);
      if (highThreshold <= lowThreshold) throw refuse("InvalidThresholds", `highThreshold of ${name} must be above lowThreshold; got ${highThreshold} and ${lowThreshold}`);
      const x = pixelsOf(spectra, o, name);
      const t = shapesOf(targets, `The targets of ${name}`);
      if (t.cols !== x.cols) throw refuse("BandMismatch", `The spectra of ${name} have ${x.cols} variables and the targets ${t.cols}: they must be on the same axis`);
      const where = axisOf(x, o, name);
      onOneAxis({ cols: x.cols, axis: where.axis, axisUnit: where.axisUnits }, t, `The targets of ${name}`);
      const targetNames = o.targetNames === null ? (t.ids ?? Array.from({ length: t.rows }, (_, j) => `Target ${j + 1}`)) : Array.isArray(o.targetNames) ? o.targetNames.slice() : [o.targetNames];
      if (!namesFit(targetNames, t.rows)) {
        throw refuse("InvalidNames", `targetNames of ${name} must be ${t.rows === 1 ? "one text, as there is one target" : `${t.rows} different texts, one per target`}; got ${targetNames.map(shown).join(", ")}`);
      }
      const found = call(() => engine().TargetResult.of(x.X, x.rows, x.cols, t.X, t.rows, t.cols, x.used, clutterComponents, method === "els-gls", maxCondition, lowThreshold, highThreshold, confidence, maxIterations));
      const { model, modelClutterMask, history, ...end } = JSON.parse(found.fitted());
      return {
        decisionMode: "iterative-scene",
        imageSize: x.imageSize,
        ids: x.ids,
        targetNames,
        ...callsOf(found, x.rows, t.rows),
        qLimit: model.qLimit,
        model: Object.freeze({ kind: "TargetDetection", version: 1, targetNames: targetNames.slice(), ...where, ...model, nullEstimator: "signed-joint-ls" }),
        modelClutterMask,
        history: history.map(([fittedClutter, retainedClutter, noCalls, qLimit]) => ({ fittedClutter, retainedClutter, noCalls, qLimit })),
        ...end,
        settings: { clutterComponents, method, maxCondition, lowThreshold, highThreshold, confidence, maxIterations },
      };
    },

    async applyTargetDetection(model, spectra, options = {}) {
      const name = "applyTargetDetection()";
      const o = checked(name, options, SCENE);
      const m = modelOf(model, name);
      const x = pixelsOf(spectra, o, name);
      sameVariables(m, x, o, name);
      const found = call(() => engine().TargetResult.apply(x.X, x.rows, x.cols, x.used, ...m.engine));
      return { decisionMode: "calibrated", imageSize: x.imageSize, ids: x.ids, targetNames: m.targetNames.slice(), ...callsOf(found, x.rows, m.targetNames.length), qLimit: m.qLimit };
    },

    async scoreTargetTiles(model, spectra, options = {}) {
      const name = "scoreTargetTiles()";
      const o = checked(name, options, { ...SCENE, tileHeight: [32, whole(1)], sink: [null] });
      const { tileHeight, sink } = o;
      if (sink !== null && typeof sink !== "function") throw refuse("Sink", `sink of ${name} must be a function of the rows of a strip and what was found in it; got ${shown(sink)}`);
      const m = modelOf(model, name);
      const x = pixelsOf(spectra, o, name, "Mask");
      if (!x.imageSize) throw refuse("Cube", `${name} needs imageSize, [height, width] of the image`);
      sameVariables(m, x, o, name);
      const { rows, cols, used, imageSize: [height, width] } = x;
      let { X } = x;
      const targets = m.targetNames.length;
      const all = sink ? null : { pixelClass: Array(rows), classifications: Array(rows), contributions: { X: new Float64Array(rows * targets), rows, cols: targets }, scores: { X: new Float64Array(rows * targets), rows, cols: targets }, qResiduals: new Float64Array(rows), clutterMask: Array(rows) };
      for (let first = 0; first < height; first += tileHeight) {
        const lines = Array.from({ length: Math.min(tileHeight, height - first) }, (_, k) => first + k);
        // The pixels of the strip, down its first column, then down the second.
        const pixels = Array.from({ length: lines.length * width }, (_, k) => first + (k % lines.length) + height * Math.floor(k / lines.length));
        const strip = new Float64Array(pixels.length * cols);
        pixels.forEach((pixel, k) => strip.set(X.subarray(pixel * cols, (pixel + 1) * cols), k * cols));
        const found = callsOf(call(() => engine().TargetResult.apply(strip, pixels.length, cols, used.length ? Uint8Array.from(pixels, (pixel) => used[pixel]) : used, ...m.engine)), pixels.length, targets);
        if (sink) {
          const waits = sink(lines, { imageSize: [lines.length, width], pixelIndices: pixels, ...found });
          if (typeof waits?.then === "function") {
            // The caller may change a dataset during a wait: the first one takes a copy (rows were copied when they were read).
            if (X === spectra.X && first + tileHeight < height) X = X.slice();
            await waits;
          }
        } else {
          pixels.forEach((pixel, k) => {
            for (const field of ["pixelClass", "classifications", "qResiduals", "clutterMask"]) all[field][pixel] = found[field][k];
            for (const field of ["contributions", "scores"]) all[field].X.set(found[field].X.subarray(k * targets, (k + 1) * targets), pixel * targets);
          });
        }
      }
      if (sink) return {};
      return { imageSize: x.imageSize, ids: x.ids, targetNames: m.targetNames.slice(), ...all, qLimit: m.qLimit };
    },

    async streamingRx(options = {}) {
      const name = "streamingRx()";
      const o = checked(name, options, STREAM);
      o.updateLimit = fromInfinity(o.updateLimit);
      if (!(typeof o.updateLimit === "number" && o.updateLimit > 0)) throw new PatworksError("INVALID_OPTION", `updateLimit of ${name} must be a number above 0, or Infinity for none; got ${shown(o.updateLimit)}.`);
      if (o.momentum > 1) throw new PatworksError("INVALID_OPTION", `momentum of ${name} must be at most 1; got ${o.momentum}.`);
      if (o.seed > 4294967295) throw new PatworksError("INVALID_OPTION", `seed of ${name} must be below 2^32; got ${o.seed}.`);
      return new StreamingRxDetector(Object.freeze(o));
    },
  };
}
