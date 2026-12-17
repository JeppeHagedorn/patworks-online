// PATworks public JavaScript API, first cut.
//
// One way to run an analysis from code, in a browser or in Node, with the
// same WebAssembly engine the page uses:
//
//   const pw = await import("./patworks.js");
//   await pw.load();
//   const beer = await pw.datasets.load("beer");
//   const cal = beer.role("calibration"), test = beer.role("test");
//   const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
//   const fitted = await template.fit(cal);
//   const evaluation = await pw.evaluate(test, await fitted.predict(test));
//
// A pipeline ends with one model: pls() (PLS1), pcr() (principal component
// regression) or mlr() (multiple linear regression); all three fit, predict
// and cross-validate the same way. A fitted PLS pipeline also gives VIP and
// selectivity ratios (fitted.vip(), fitted.selectivityRatio()).
//
// Conventions: rows are observations; matrices are Float64Array, row-major.
// Every row has a stable id ("C1".."C40", "T1".."T20" for beer: role letter
// and one-based source row, since the source file carries no sample names).
// A fitted pipeline remembers the exact wavelength axis it was trained on and
// refuses data on any other axis. Calls return promises so that the engine
// can move to a Web Worker without changing scripts; today the work runs on
// the calling thread. Errors are PatworksError with a stable `code`.

import init, * as engine from "./pkg/patworks_wasm.js";
import { readSpectraCsv } from "./csv.js";

export const API_VERSION = 1;

export class PatworksError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PatworksError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

// ------------------------------------------------------------------ engine

let loading = null;
let wasmBytes = null;

/**
 * Start the WebAssembly engine once. In a browser call it with no argument;
 * in Node pass the bytes of pkg/patworks_wasm_bg.wasm as `module`.
 */
export function load({ module } = {}) {
  if (!loading) {
    if (module) {
      wasmBytes = module;
      engine.initSync({ module });
      loading = Promise.resolve();
    } else {
      loading = init().then(() => undefined);
    }
  }
  return loading.then(() => ({ api: API_VERSION, engine: engine.version() }));
}

/** First 12 hex digits of the SHA-256 of the WebAssembly file in use. */
export async function buildId() {
  let bytes = wasmBytes;
  if (!bytes) {
    const response = await fetch(new URL("./pkg/patworks_wasm_bg.wasm", import.meta.url));
    bytes = await response.arrayBuffer();
  }
  if (!globalThis.crypto?.subtle) return "unavailable";
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
}

function engineCall(code, run) {
  try {
    return run();
  } catch (error) {
    if (error instanceof PatworksError) throw error;
    throw new PatworksError(code, error?.message ?? String(error));
  }
}

// ------------------------------------------------------------------ data

const STUDIES = { beer: "./data/beer.json" };
const ROLE_PREFIX = { calibration: "C", test: "T" };

export class Dataset {
  /**
   * fields: name, axis (Float64Array), axisName, axisUnit, responseName,
   * responseUnit, X (Float64Array, rows x axis.length), y (Float64Array),
   * ids, roles, sourceRows (arrays, one entry per row), source (provenance);
   * optionally groups (one string per row: batch, run, lot) and groupName.
   */
  constructor(fields) {
    Object.assign(this, fields);
    this.groups ??= null;
    this.groupName ??= null;
    const rows = this.ids.length;
    if (this.groups !== null && (!Array.isArray(this.groups) || this.groups.length !== rows || !this.groups.every((g) => typeof g === "string" && g !== ""))) {
      throw new PatworksError("SHAPE_MISMATCH", "groups must hold one non-empty name per row.");
    }
    if (this.X.length !== rows * this.axis.length || this.y.length !== rows) {
      throw new PatworksError("SHAPE_MISMATCH", `X has ${this.X.length} values for ${rows} rows of ${this.axis.length} variables.`);
    }
    if (new Set(this.ids).size !== rows) throw new PatworksError("DUPLICATE_ID", "Row ids must be unique.");
    Object.freeze(this);
  }

  get rows() {
    return this.ids.length;
  }

  get cols() {
    return this.axis.length;
  }

  /** Build a dataset from the JSON written by tools/convert_beer.py. */
  static fromStudy(json) {
    const parts = [
      ["calibration", json.calibration],
      ["test", json.test],
    ];
    const axis = Float64Array.from(json.axis);
    const rows = parts.reduce((total, [, part]) => total + part.X.length, 0);
    const X = new Float64Array(rows * axis.length);
    const y = new Float64Array(rows);
    const ids = [];
    const roles = [];
    const sourceRows = [];
    let r = 0;
    for (const [role, part] of parts) {
      part.X.forEach((spectrum, i) => {
        if (spectrum.length !== axis.length) {
          throw new PatworksError("AXIS_MISMATCH", `${role} row ${i + 1} has ${spectrum.length} values for ${axis.length} wavelengths.`);
        }
        X.set(spectrum, r * axis.length);
        y[r] = part.y[i];
        ids.push(`${ROLE_PREFIX[role]}${i + 1}`);
        roles.push(role);
        sourceRows.push(i);
        r++;
      });
    }
    return new Dataset({
      name: json.name,
      axis,
      axisName: json.axisName,
      axisUnit: json.axisUnit,
      responseName: json.responseName,
      responseUnit: json.responseUnit,
      X,
      y,
      ids,
      roles,
      sourceRows,
      source: { file: json.source, sha256: json.sourceSha256, credit: json.credit, citation: json.citation },
    });
  }

  /** Rows by position, keeping their ids, roles and source rows. */
  take(positions) {
    for (const row of positions) {
      if (!Number.isInteger(row) || row < 0 || row >= this.rows) {
        throw new PatworksError("UNKNOWN_ROW", `Row position ${row} is outside 0-${this.rows - 1}.`);
      }
    }
    const p = this.cols;
    const X = new Float64Array(positions.length * p);
    positions.forEach((row, k) => X.set(this.X.subarray(row * p, (row + 1) * p), k * p));
    return new Dataset({
      ...this,
      X,
      y: Float64Array.from(positions, (row) => this.y[row]),
      ids: positions.map((row) => this.ids[row]),
      roles: positions.map((row) => this.roles[row]),
      groups: this.groups ? positions.map((row) => this.groups[row]) : null,
      sourceRows: positions.map((row) => this.sourceRows[row]),
    });
  }

  /** The distinct groups in a stable order (natural sort), or [] without groups. */
  groupNames() {
    if (!this.groups) return [];
    // Natural order, then code units, so the order is the same whatever the row order.
    return [...new Set(this.groups)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }) || (a < b ? -1 : a > b ? 1 : 0));
  }

  /** The rows of one role, e.g. "calibration" or "test". */
  role(name) {
    const positions = [];
    this.roles.forEach((role, i) => role === name && positions.push(i));
    if (!positions.length) throw new PatworksError("UNKNOWN_ROLE", `No rows have the role "${name}".`);
    return this.take(positions);
  }

  /** Rows with the given ids, in that order. */
  select(ids) {
    const index = new Map(this.ids.map((id, i) => [id, i]));
    return this.take(
      ids.map((id) => {
        if (!index.has(id)) throw new PatworksError("UNKNOWN_ID", `No row has the id "${id}".`);
        return index.get(id);
      }),
    );
  }

  /** Variables from `from` to `to` (axis units, inclusive, nearest points). */
  window(from, to) {
    const nearest = (value) => {
      let best = 0;
      for (let j = 1; j < this.axis.length; j++) {
        if (Math.abs(this.axis[j] - value) < Math.abs(this.axis[best] - value)) best = j;
      }
      return best;
    };
    const a = nearest(Math.min(from, to));
    const b = nearest(Math.max(from, to));
    const first = Math.min(a, b);
    const last = Math.max(a, b) + 1;
    const p = this.cols;
    const width = last - first;
    const X = new Float64Array(this.rows * width);
    for (let i = 0; i < this.rows; i++) X.set(this.X.subarray(i * p + first, i * p + last), i * width);
    return new Dataset({ ...this, axis: this.axis.slice(first, last), X });
  }

  /** One row: id, role, source row, reference value and spectrum. */
  row(id) {
    const i = this.ids.indexOf(id);
    if (i < 0) throw new PatworksError("UNKNOWN_ID", `No row has the id "${id}".`);
    return {
      id,
      role: this.roles[i],
      sourceRow: this.sourceRows[i],
      reference: this.y[i],
      spectrum: this.X.slice(i * this.cols, (i + 1) * this.cols),
    };
  }

  /**
   * A copy with roles set from a selection (the result of selectSamples, or
   * { ids, testIds }): its selected rows get the role `selected`
   * ("calibration" by default), its test rows `rest` ("test"); other rows
   * keep theirs. Ids do not change, so a beer "T3" may become calibration.
   */
  assignRoles(selection, { selected = "calibration", rest = "test" } = {}) {
    for (const role of [selected, rest]) {
      if (typeof role !== "string" || !Object.hasOwn(ROLE_PREFIX, role)) throw new PatworksError("INVALID_OPTION", `Roles must be "calibration" or "test"; got "${role}".`);
    }
    if (!Array.isArray(selection?.ids) || !Array.isArray(selection?.testIds)) {
      throw new PatworksError("INVALID_OPTION", "assignRoles needs a selection with ids and testIds (the result of selectSamples).");
    }
    const position = new Map(this.ids.map((id, i) => [id, i]));
    const roles = this.roles.slice();
    for (const [ids, role] of [[selection.ids, selected], [selection.testIds, rest]]) {
      for (const id of ids) {
        if (!position.has(id)) throw new PatworksError("UNKNOWN_ID", `No row has the id "${id}".`);
        roles[position.get(id)] = role;
      }
    }
    return new Dataset({ ...this, roles });
  }
}

export const datasets = {
  /** Load a bundled study by name ("beer"). */
  async load(name, { fetch: get = globalThis.fetch } = {}) {
    if (!STUDIES[name]) throw new PatworksError("UNKNOWN_STUDY", `No bundled study is called "${name}".`);
    const response = await get(new URL(STUDIES[name], import.meta.url));
    if (!response.ok) throw new PatworksError("LOAD_FAILED", `${STUDIES[name]} answered HTTP ${response.status}.`);
    return Dataset.fromStudy(await response.json());
  },
  /** The same, from JSON already read (Node, tests). */
  fromJSON(json) {
    return Dataset.fromStudy(json);
  },
  /**
   * Spectra from CSV text: one row per spectrum, columns "id", "role"
   * (calibration/test) and one response column (all optional), then one
   * column per wavelength with the wavelength as its header. Comma, semicolon
   * (with decimal comma) or tab. Missing values (empty, NA) are kept as NaN;
   * fitting refuses them by row id. See csv.js for every rule.
   * options: { name, response, axisName, axisUnit, delimiter }
   */
  fromCSV(text, options = {}) {
    if (typeof text !== "string") {
      throw new PatworksError("NO_TEXT", `fromCSV needs the text of a file; it was given ${text === undefined ? "undefined (is the file attached, under that exact name?)" : typeof text}.`);
    }
    try {
      return new Dataset(readSpectraCsv(text, options));
    } catch (error) {
      if (error instanceof PatworksError || error?.code) throw new PatworksError(error.code ?? "INVALID_CSV", error.message, error.details);
      throw new PatworksError("INVALID_CSV", error?.message ?? String(error));
    }
  },
  /** CSV text of a dataset in the layout fromCSV reads (numbers at full precision). */
  toCSV(dataset) {
    const quote = (text) => (/[",;\t\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
    // A unit goes in brackets; a name that itself ends in brackets gets an
    // empty unit, so that it reads back unchanged.
    const unit = dataset.responseUnit;
    const response = !dataset.responseName
      ? ""
      : unit
        ? `${dataset.responseName} ${/[()]/.test(unit) ? `[${unit}]` : `(${unit})`}`
        : /[)\]]\s*$/.test(dataset.responseName) || /^(group|batch|run|lot)$/i.test(dataset.responseName.trim())
          ? `${dataset.responseName} ()` // read back as this name, not as a group column
          : dataset.responseName;
    const groupHeader = dataset.groups ? [dataset.groupName && /^(group|batch|run|lot)$/i.test(dataset.groupName) ? dataset.groupName : "group"] : [];
    const header = ["id", "role", ...groupHeader, ...(response ? [response] : []), ...Array.from(dataset.axis, String)].map(quote).join(",");
    const lines = [header];
    for (let i = 0; i < dataset.rows; i++) {
      const cell = (v) => (Number.isNaN(v) ? "" : String(v)); // Infinity and -Infinity are written as such
      const values = Array.from(dataset.X.subarray(i * dataset.cols, (i + 1) * dataset.cols), cell);
      const y = cell(dataset.y[i]);
      lines.push([quote(dataset.ids[i]), dataset.roles[i], ...(dataset.groups ? [quote(dataset.groups[i])] : []), ...(response ? [y] : []), ...values].join(","));
    }
    return lines.join("\n") + "\n";
  },
};

// ------------------------------------------------------------------ steps

/** Standard normal variate: per row, population standard deviation. */
export function snv() {
  return Object.freeze({ op: "snv", version: 1, ddof: 0 });
}

/** PLS1 by Improved Kernel PLS, algorithm 1; mean-centred, scaling optional. */
export function pls(options = {}) {
  // center: true is accepted (it is what pls() records), so that a step
  // from describe() or a recipe round-trips through pls().
  onlyOptions("pls()", options, ["components", "scale", "center"], ["scale", "center"]);
  const { components, scale = false, center = true } = options;
  if (center !== true) throw new PatworksError("INVALID_OPTION", "PLS is always mean-centred: center must be true.");
  if (!Number.isInteger(components) || components < 1) {
    throw new PatworksError("INVALID_OPTION", "pls() needs a whole number of components, at least 1.");
  }
  return Object.freeze({ op: "pls1", version: 1, components, center: true, scale });
}

/** A value as an error message shows it: strings quoted, so "1" is not 1. */
const shown = (value) => (typeof value === "string" ? JSON.stringify(value) : String(value));

/**
 * Refuse options other than `allowed` (a misspelt option is an error, not
 * a silent default) and non-boolean values of the `booleans` among them.
 */
function onlyOptions(name, options, allowed, booleans = []) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `Options of ${name} must be an object.`);
  }
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) {
      const hint =
        name === "mlr()" && key === "components"
          ? " MLR has no components; use pcr() or pls() for a component model."
          : name === "pls()" && key === "fitIntercept"
            ? " PLS is always mean-centred."
            : "";
      throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${name} (${allowed.join(", ")}).${hint}`);
    }
  }
  for (const key of booleans) {
    if (options[key] !== undefined && typeof options[key] !== "boolean") {
      throw new PatworksError("INVALID_OPTION", `${key} of ${name} must be true or false; got ${shown(options[key])}.`);
    }
  }
}

/**
 * Principal component regression (patworks.regression.PCR, one response):
 * the leading `components` principal components of the calibration spectra
 * (centred, and with `scale` also divided by each variable's standard
 * deviation), then least squares of the response on their scores.
 * `fitIntercept: false` neither centres X nor y (a model through the origin).
 * More components than the numerical rank of the calibration rows are
 * refused (COMPONENTS_UNAVAILABLE). Components are nested, so
 * crossValidate gives the RMSECV of 1..components from one fit per fold.
 */
export function pcr(options = {}) {
  onlyOptions("pcr()", options, ["components", "scale", "fitIntercept"], ["scale", "fitIntercept"]);
  const { components, scale = false, fitIntercept = true } = options;
  if (!Number.isInteger(components) || components < 1) {
    throw new PatworksError("INVALID_OPTION", "pcr() needs a whole number of components, at least 1.");
  }
  return Object.freeze({ op: "pcr", version: 1, components, fitIntercept, scale });
}

/**
 * Multiple linear regression (patworks.regression.MLR, one response):
 * least squares on every variable that reaches it, the minimum-norm solution
 * on the numerical rank of the centred (optionally autoscaled) calibration
 * rows. With more variables than calibration rows it fits them exactly (a
 * warning says so): select a few variables first, e.g. with
 * selectFeatures(). No components, no diagnostics(), no VIP.
 */
export function mlr(options = {}) {
  onlyOptions("mlr()", options, ["scale", "fitIntercept"], ["scale", "fitIntercept"]);
  const { scale = false, fitIntercept = true } = options;
  return Object.freeze({ op: "mlr", version: 1, fitIntercept, scale });
}

/**
 * Check a model step however it was made (by pls(), pcr(), mlr(), or rebuilt
 * from a recipe's JSON): the same rules as the factories, so a step without
 * its component count is an error, not a one-component model.
 */
function checkModelStep(step) {
  const { op, version, ...options } = step;
  if (version !== undefined && version !== 1) {
    throw new PatworksError("INVALID_OPTION", `This engine reads version 1 model steps; got version ${shown(version)}.`);
  }
  if (op === "pls1") {
    pls(options);
  } else if (op === "pcr") {
    pcr(options);
  } else {
    mlr(options);
  }
}

/**
 * The models a pipeline can end with: how each is fitted and named, and
 * the engine name crossValidateModel takes.
 */
const MODELS = {
  pls1: {
    name: "pls()",
    engine: "pls",
    fit: (m, X, y, rows, cols) => engine.PlsModel.fit(X, y, rows, cols, m.components, m.scale),
  },
  pcr: {
    name: "pcr()",
    engine: "pcr",
    fit: (m, X, y, rows, cols) => engine.PcrModel.fit(X, y, rows, cols, m.components, m.fitIntercept, m.scale),
  },
  mlr: {
    name: "mlr()",
    engine: "mlr",
    fit: (m, X, y, rows, cols) => engine.MlrModel.fit(X, y, rows, cols, m.fitIntercept, m.scale),
  },
};
const isModel = (step) => Object.hasOwn(MODELS, step?.op ?? "");

/** An engine error from fitting a model or cross-validating it, typed. */
function modelError(error, fallback) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  if (/patworks:regression:TooManyComponents/.test(message)) return new PatworksError("COMPONENTS_UNAVAILABLE", message);
  return new PatworksError(fallback, message);
}

/**
 * Any ported PATworks preprocessing step by its class name, with PATworks'
 * option names (camelCase or as in MATLAB: `polyOrder` or `PolyOrder`).
 * Options are checked when the pipeline is fitted; see resolveSteps().
 */
export function step(name, options = {}) {
  if (typeof name !== "string" || !name) throw new PatworksError("INVALID_OPTION", "step() needs a step name such as \"SavGol\".");
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `Options of ${name} must be an object.`);
  }
  for (const key of ["op", "version", "step", "kind"]) {
    if (key in options) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${name}.`);
  }
  // Typed arrays (an axis, a reference spectrum) as plain lists, nested too.
  const plain = (value) => (ArrayBuffer.isView(value) ? Array.from(value) : Array.isArray(value) ? value.map(plain) : value);
  return Object.freeze({ op: name, version: 1, ...Object.fromEntries(Object.entries(options).map(([k, v]) => [k, plain(v)])) });
}

const named = (name) => (options) => step(name, options);
/** Multiplicative scatter correction: { method: "mean" | "median", reference, weights }. Learns its reference from the calibration rows. */
export const msc = named("MSC");
/** Savitzky-Golay filter: { window, polyOrder, derivative, paddingMode: "nearest" | "mirror" | "constant" | "wrap" | "interp" }. */
export const savgol = named("SavGol");
/** Norris-Williams gap derivative: { window, gapSize, derivative: 1 | 2, paddingMode }. */
export const norrisWilliams = named("NorrisWilliamsDerivative");
/** Polynomial baseline (detrend) over linspace(-1, 1, p): { order, indices } (indices 0-based anchor points). */
export const detrend = named("PolynomialBaseline");
/** Subtract the straight line through the first and last points. */
export const linearBaseline = named("LinearBaseline");
/** Divide each spectrum by its L-norm: { lNorm }. */
export const vectorNormalize = named("VectorNormalizer");
/** Scale each spectrum to [0, 1] (or by its maximum with { useMin: false }). */
export const rangeNormalize = named("RangeNormalizer");
/** Column standardisation: { withMean, withStd }. Learns from the calibration rows. */
export const standardScale = named("StandardScaler");
/** Pareto scaling: { p, withMean }. Learns from the calibration rows. */
export const paretoScale = named("ParetoScaler");
/** Subtract the calibration column means. */
export const meanCenter = named("MeanCenter");
/** Clip negative values: { mode: "zero" | "abs" }. */
export const nonNegative = named("NonNegativeClip");
/** Moving-average smoothing: { window, paddingMode }. */
export const meanFilter = named("MeanFilter");
/** Moving-median smoothing: { window (odd), paddingMode }. */
export const medianFilter = named("MedianFilter");
/** Unit conversion: { inputUnit, outputUnit } (absorbance, transmittance, reflectance, kubelka_munk, pseudoabsorbance). */
export const convertIntensity = named("IntensityConverter");
/** Keep a wavelength window: { start, end } in axis units, or { ranges: [[lo, hi], ...] }. */
export const selectRange = named("RangeSelector");
/** Keep given variables: { features } (0-based indices, a mask, or axis values with { axis }). */
export const selectFeatures = named("IndexSelector");

/** The steps (without the final model) as the engine reads them. */
function engineSteps(steps) {
  // snv() records ddof: 0 for the recipe; the engine's SNV takes no options.
  return JSON.stringify(steps.map(({ op, version, ...options }) => {
    if (op === "snv" && options.ddof === 0) delete options.ddof;
    return { step: op, ...options };
  }));
}

/** Every option of `steps` resolved (defaults filled in), as a recipe records them. */
export function resolveSteps(steps) {
  const resolved = JSON.parse(engineCall("INVALID_STEP", () => engine.resolveSteps(engineSteps(steps))));
  return resolved.map(({ step: op, ...options }, k) =>
    steps[k].op === "snv" ? { ...steps[k] } : Object.freeze({ op, version: 1, ...options }),
  );
}

/** A preprocessing error from the engine, with the offending rows' ids. */
function preprocessError(error, dataset) {
  const message = error?.message ?? String(error);
  const row = /row (\d+) \(0-based\)/.exec(message);
  const ids = row ? [dataset.ids[Number(row[1])]] : undefined;
  const text = row ? message.replace(/row \d+ \(0-based\)/, `row ${ids[0]}`) : message;
  if (/patworks:preprocessing:FlatSpectrum/.test(message)) {
    const step = /^(\w+) is undefined/.exec(message)?.[1] ?? "SNV";
    return new PatworksError("FLAT_SPECTRUM", `${step} is undefined for flat spectra: ${ids?.join(", ")}.`, { ids });
  }
  if (/patworks:preprocessing:NonFiniteOutput/.test(message)) return new PatworksError("NON_FINITE_OUTPUT", text, { ids });
  return new PatworksError("INVALID_STEP", text);
}

/** A feature-selection threshold: a number of at least 0. */
function checkThreshold(threshold) {
  if (typeof threshold !== "number" || !(threshold >= 0)) {
    throw new PatworksError("INVALID_OPTION", `threshold must be a number of at least 0; got ${shown(threshold)}.`);
  }
}

/**
 * SNV or MSC first: list every flat spectrum at once (the engine stops at
 * the first; it also checks before an SNV or MSC later in the chain).
 */
function checkFlat(steps, dataset) {
  const first = steps[0]?.op;
  const name = first === "snv" || /^snv$/i.test(first ?? "") ? "SNV" : /^msc$/i.test(first ?? "") ? "MSC" : null;
  if (!name) return;
  const flat = Array.from(engine.flatRows(dataset.X, dataset.rows, dataset.cols), (i) => dataset.ids[i]);
  if (flat.length) throw new PatworksError("FLAT_SPECTRUM", `${name} is undefined for flat spectra: ${flat.join(", ")}.`, { ids: flat });
}

/**
 * Fit the preprocessing `steps` on `dataset` and return its transformed
 * spectra; with no steps, the spectra themselves. SNV first keeps its
 * check that lists every flat spectrum at once.
 */
function fitPreprocessing(steps, dataset) {
  if (!steps.length) return { X: dataset.X, cols: dataset.cols, handle: null, kept: null, axis: dataset.axis.slice() };
  checkFlat(steps, dataset);
  let handle;
  try {
    handle = engine.Preprocessor.fit(engineSteps(steps), dataset.X, dataset.rows, dataset.cols, Float64Array.from(dataset.axis));
  } catch (error) {
    throw preprocessError(error, dataset);
  }
  const kept = Array.from(handle.kept);
  return { X: handle.transformed, cols: handle.outputColumns, handle, kept, axis: kept.map((j) => dataset.axis[j]) };
}


/** Refuse rows with NaN or infinite values, naming them. */
function requireFinite(dataset, { response = false } = {}) {
  const bad = [];
  for (let i = 0; i < dataset.rows; i++) {
    let finite = !response || Number.isFinite(dataset.y[i]);
    for (let j = 0; finite && j < dataset.cols; j++) finite = Number.isFinite(dataset.X[i * dataset.cols + j]);
    if (!finite) bad.push(dataset.ids[i]);
  }
  if (bad.length) {
    const what = response ? "spectra or reference values" : "spectra";
    throw new PatworksError("NON_FINITE", `These rows have missing or infinite ${what}: ${bad.join(", ")}.`, { ids: bad });
  }
}

function sameAxis(a, b) {
  if (a.length !== b.length) return false;
  for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) return false;
  return true;
}

class Predictions {
  constructor(ids, values, responseName, responseUnit) {
    this.ids = ids;
    this.values = values;
    this.responseName = responseName;
    this.responseUnit = responseUnit;
    Object.freeze(this);
  }
}

class FittedPipeline {
  constructor(steps, model, dataset, prepared) {
    const last = steps[steps.length - 1];
    // Components of the model: null for mlr(), which has none.
    const components = last.components ?? null;
    this.steps = steps;
    this.modelType = last.op;
    this.components = components;
    this.axis = dataset.axis.slice();
    this.axisUnit = dataset.axisUnit;
    this.responseName = dataset.responseName;
    this.responseUnit = dataset.responseUnit;
    this.trainIds = dataset.ids.slice();
    // coef, intercept and xMean apply to the output of the preprocessing
    // steps (SNV-transformed spectra for an SNV pipeline), not to raw spectra:
    // prediction = transformed row . coef + intercept.
    if (last.op === "mlr") {
      this.coef = Float64Array.from(model.coef);
      this.intercept = model.intercept;
    } else {
      this.coef = Float64Array.from(model.coef(components));
      this.intercept = model.intercept(components);
    }
    this.xMean = Float64Array.from(model.xMean);
    this.warnings = [];
    if (last.op === "pls1") {
      // PATworks keeps the requested count when the data support fewer
      // components and repeats the last stable coefficients; say so.
      this.maxStableComponents = model.maxStableComponents;
      if (this.maxStableComponents === 0) {
        this.warnings.push("No component could be extracted (for example a constant response); the model predicts the training mean.");
      } else if (this.maxStableComponents < components) {
        this.warnings.push(`Only ${this.maxStableComponents} of ${components} components are numerically stable; later ones repeat the coefficients.`);
      }
    } else if (last.op === "pcr") {
      // PCR refuses components above the rank, so all of them are stable.
      this.maxStableComponents = components;
      this.explainedVarianceRatio = Float64Array.from(model.explainedVarianceRatio);
    } else {
      // Numerical rank of the centred (scaled) calibration rows.
      this.maxStableComponents = null;
      this.rank = model.rank;
      // Rank plus intercept reaching the row count: the fit interpolates.
      const exact = this.rank + (last.fitIntercept ? 1 : 0) >= dataset.rows;
      if (this.rank < prepared.cols) {
        this.warnings.push(
          `The ${prepared.cols} variables have rank ${this.rank} in the ${dataset.rows} calibration rows: MLR returns the minimum-norm least-squares coefficients.`,
        );
      }
      if (exact) {
        this.warnings.push(
          `MLR with rank ${this.rank}${last.fitIntercept ? " plus an intercept" : ""} on ${dataset.rows} calibration rows reproduces the calibration references exactly (an overfit: select fewer variables, or use pcr() or pls()).`,
        );
      }
    }
    this.model = model;
    this.preprocessor = prepared.handle;
    // Columns of the training spectra that reach the model (0-based) and
    // their axis values: coef has one value per kept column.
    this.keptColumns = prepared.kept ?? dataset.axis.map((_, j) => j);
    this.outputAxis = prepared.axis;
    // The preprocessed calibration rows: the outlier limits come from them.
    this.calibration = { X: Float64Array.from(prepared.X), rows: dataset.rows, ids: dataset.ids.slice() };
  }

  /**
   * Outlier statistics against this model (patworks.outliers: Hotelling T²
   * with N-1 score variances, Q residual, DModX), with limits at
   * `confidence` set by the calibration rows: T² for a new row (Tracy, Young &
   * Mason) and for a calibration row, Q by Jackson-Mudholkar, Box's
   * chi-square and the percentile, DModX by its F limit.
   *
   * Every row of `dataset` is scored as a new sample. Rows are never
   * recognised as calibration rows by their ids (two files can share ids
   * such as R1): call diagnostics() with no dataset, or pass
   * { cohort: "calibration" } with the calibration rows themselves, to score
   * the model's own rows (T² against the calibration-row limit, DModX with
   * the workset correction, as PATworks' sampleDiagnostics).
   *
   * For pcr() the model space is the PCA of the (preprocessed) calibration
   * spectra the regression uses: its scores, score variances s²/(N-1) and
   * residuals in the units of the spectra; it needs fitIntercept: true (an
   * uncentred PCR is refused). For mlr() diagnostics are refused
   * (UNSUPPORTED_MODEL).
   */
  async diagnostics(dataset, { confidence = 0.95, cohort = "new" } = {}) {
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (this.modelType === "mlr") {
      throw new PatworksError(
        "UNSUPPORTED_MODEL",
        "diagnostics() needs a latent-variable model, pls() or pcr(): mlr() regresses on the variables themselves, so it has no scores for Hotelling T² and no X residual for Q or DModX.",
      );
    }
    if (this.modelType === "pcr" && !this.steps[this.steps.length - 1].fitIntercept) {
      throw new PatworksError(
        "UNSUPPORTED_MODEL",
        "diagnostics() of pcr() needs fitIntercept: true. Without an intercept the scores are not centred, so the T² limits (which assume zero-mean scores) and DModX do not hold, and a spectrum far out along the mean spectrum would not be flagged.",
      );
    }
    if (!(confidence > 0 && confidence < 1)) throw new PatworksError("INVALID_OPTION", `confidence must lie between 0 and 1; got ${confidence}.`);
    if (cohort !== "new" && cohort !== "calibration") throw new PatworksError("INVALID_OPTION", `cohort must be "new" or "calibration"; got "${cohort}".`);
    const cal = this.calibration;
    const own = dataset === undefined || dataset === null || cohort === "calibration";
    let X = cal.X;
    let rows = cal.rows;
    let ids = cal.ids;
    if (dataset !== undefined && dataset !== null) {
      if (!sameAxis(dataset.axis, this.axis)) throw new PatworksError("AXIS_MISMATCH", "These data are not on the model's axis.");
      requireFinite(dataset);
      X = dataset.X;
      if (this.preprocessor) {
        checkFlat(this.steps.slice(0, -1), dataset);
        try {
          X = this.preprocessor.transform(X, dataset.rows);
        } catch (error) {
          throw preprocessError(error, dataset);
        }
      }
      rows = dataset.rows;
      ids = dataset.ids;
      if (own) {
        // The calibration rows themselves: same ids in the same order and the same spectra.
        const same = rows === cal.rows && ids.every((id, i) => id === cal.ids[i]) && X.every((v, i) => v === cal.X[i]);
        if (!same) {
          throw new PatworksError("NOT_CALIBRATION", "cohort \"calibration\" needs the exact rows the model was fitted on (same ids, order and spectra).");
        }
      }
    }
    const out = engineCall("DIAGNOSTICS_FAILED", () =>
      this.model.outliers(cal.X, cal.rows, own ? new Float64Array(0) : X, own ? 0 : rows, confidence),
    );
    try {
      const [t2, t2Calibration, q, qChiSquare, qPercentile, dmodx] = out.limits;
      const limits = { t2, t2Calibration, q, qChiSquare, qPercentile, dmodx };
      const T2 = own ? out.t2 : out.t2Other;
      const Q = own ? out.q : out.qOther;
      const D = own ? out.dmodx : out.dmodxOther;
      const t2Limit = own ? t2Calibration : t2;
      const result = ids.map((id, i) => {
        const row = { id, cohort: own ? "calibration" : "new", t2: T2[i], q: Q[i], dmodx: D[i] };
        row.t2Ratio = row.t2 / t2Limit;
        row.qRatio = row.q / q;
        row.dmodxRatio = row.dmodx / dmodx;
        // NaN when a limit is undefined (too few rows, an exact fit): not "beyond".
        row.beyond = row.t2Ratio > 1 || row.qRatio > 1;
        return row;
      });
      return { confidence, components: this.components, cohort: own ? "calibration" : "new", limits, rows: result };
    } finally {
      out.free();
    }
  }

  /** Predict every row of `dataset`; it must be on the training axis. */
  async predict(dataset) {
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (!sameAxis(dataset.axis, this.axis)) {
      throw new PatworksError(
        "AXIS_MISMATCH",
        `The model was fitted on ${this.axis.length} variables, ${this.axis[0]}–${this.axis[this.axis.length - 1]} ${this.axisUnit}; ` +
          `these data have ${dataset.cols}, ${dataset.axis[0]}–${dataset.axis[dataset.cols - 1]} ${dataset.axisUnit}.`,
      );
    }
    requireFinite(dataset);
    let X = dataset.X;
    if (this.preprocessor) {
      checkFlat(this.steps.slice(0, -1), dataset);
      try {
        X = this.preprocessor.transform(X, dataset.rows);
      } catch (error) {
        throw preprocessError(error, dataset);
      }
    }
    const values = engineCall("PREDICT_FAILED", () =>
      this.modelType === "mlr" ? this.model.predict(X, dataset.rows) : this.model.predict(X, dataset.rows, this.components),
    );
    return new Predictions(dataset.ids.slice(), Float64Array.from(values), this.responseName, this.responseUnit);
  }

  /**
   * Variable importance in projection (patworks.featureSelection.VIPSelector;
   * Wold, Johansson & Cocchi 1993) of a fitted pls() pipeline, over all its
   * components: one score per variable reaching the model (per wavelength
   * after selectRange and the like). The mean of VIP² is 1; variables with
   * a score strictly above `threshold` (default 1, "above average") are
   * selected.
   *
   * Returns { method: "vip", threshold, scores, axis, columns, selected }:
   * `axis` the axis value of each score, `columns` the input column
   * (0-based, of the training spectra) of each score, and `selected` the
   * kept variables as { positions (0-based, into scores), columns, axis }.
   * Other models are refused (UNSUPPORTED_MODEL).
   */
  async vip(options = {}) {
    onlyOptions("vip()", options, ["threshold"]);
    const { threshold = 1 } = options;
    this.#requirePls("vip()");
    checkThreshold(threshold);
    const out = engineCall("SELECTION_FAILED", () => this.model.vip(threshold));
    return this.#featureScores("vip", out, { threshold });
  }

  /**
   * Selectivity ratio (patworks.featureSelection.SRSelector; Rajalahti et
   * al. 2009) of a fitted pls() pipeline: target projection of the
   * preprocessed calibration rows on the regression vector, explained over
   * residual variance per variable. `center` (default true) centres the
   * rows on their column means first. Variables above `threshold` (default
   * 1) are selected. Same result as vip(), with method "sr" and `center`.
   */
  async selectivityRatio(options = {}) {
    onlyOptions("selectivityRatio()", options, ["threshold", "center"], ["center"]);
    const { threshold = 1, center = true } = options;
    this.#requirePls("selectivityRatio()");
    checkThreshold(threshold);
    const cal = this.calibration;
    const out = engineCall("SELECTION_FAILED", () => this.model.selectivityRatio(cal.X, cal.rows, threshold, center));
    return this.#featureScores("sr", out, { threshold, center });
  }

  #requirePls(what) {
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (this.modelType !== "pls1") {
      throw new PatworksError("UNSUPPORTED_MODEL", `${what} needs a pipeline ending with pls(); this one ends with ${MODELS[this.modelType].name}.`);
    }
  }

  #featureScores(method, out, options) {
    try {
      const scores = Float64Array.from(out.scores);
      const support = out.support;
      const positions = [];
      support.forEach((keep, j) => keep && positions.push(j));
      const axis = Float64Array.from(this.outputAxis);
      return {
        method,
        ...options,
        components: this.components,
        scores,
        axis,
        columns: this.keptColumns.slice(),
        selected: { positions, columns: positions.map((j) => this.keptColumns[j]), axis: Float64Array.from(positions, (j) => axis[j]) },
      };
    } finally {
      out.free();
    }
  }

  /** Release the engine's copy of the model. */
  dispose() {
    this.model?.free();
    this.preprocessor?.free();
    this.model = null;
    this.preprocessor = null;
  }
}

class Pipeline {
  constructor(steps) {
    if (!steps.length || !isModel(steps[steps.length - 1])) {
      throw new PatworksError("UNSUPPORTED_PIPELINE", "A pipeline must end with a model: pls(), pcr() or mlr().");
    }
    checkModelStep(steps[steps.length - 1]);
    for (const step of steps.slice(0, -1)) {
      if (!step || typeof step.op !== "string" || isModel(step)) {
        throw new PatworksError("UNSUPPORTED_PIPELINE", "Only the last step of a pipeline may be a model (pls(), pcr() or mlr()); the others must be preprocessing steps.");
      }
    }
    this.steps = Object.freeze(steps.slice());
    Object.freeze(this);
  }

  /** Fit on the rows of `dataset` alone and return a new fitted pipeline. */
  async fit(dataset) {
    const last = this.steps[this.steps.length - 1];
    requireFinite(dataset, { response: true });
    const prepared = fitPreprocessing(this.steps.slice(0, -1), dataset);
    let model;
    try {
      const limit = Math.min(dataset.rows, prepared.cols);
      // PlsModel takes the count as an unsigned integer (2^32 + 2 would wrap
      // to 2); PCR's engine refuses a count above the rank and names it.
      if (last.op === "pls1" && last.components > limit) {
        throw new PatworksError(
          "COMPONENTS_UNAVAILABLE",
          `${MODELS[last.op].name} with ${last.components} components needs at least that many calibration rows and variables; these give min(${dataset.rows}, ${prepared.cols}) = ${limit}.`,
        );
      }
      model = MODELS[last.op].fit(last, prepared.X, dataset.y, dataset.rows, prepared.cols);
    } catch (error) {
      prepared.handle?.free();
      throw modelError(error, "FIT_FAILED");
    }
    return new FittedPipeline(this.steps, model, dataset, prepared);
  }

  /** The steps with every parameter resolved, for a recipe. */
  describe() {
    const pre = this.steps.slice(0, -1);
    return [...(pre.length ? resolveSteps(pre) : []), { ...this.steps[this.steps.length - 1] }];
  }
}

/** A pipeline template: preprocessing steps, then a model: pls(), pcr() or mlr(). */
export function pipeline(...steps) {
  return new Pipeline(steps);
}

// ------------------------------------------------------------------ validation

const SPLIT_METHODS = ["venetian", "contiguous", "kfold", "loo", "groups"];

/**
 * Validate split options and fill every default, so that a recipe can record
 * exactly what ran. method: "venetian" (row i in fold floor(i / blockSize)
 * mod folds), "contiguous", "kfold" (shuffled with `seed`) or "loo".
 */
export function resolveSplit(rows, { method = "venetian", folds = 5, blockSize = 1, seed = 0 } = {}, groupCount = 0) {
  if (!SPLIT_METHODS.includes(method)) throw new PatworksError("INVALID_SPLIT", `Unknown split method "${method}".`);
  if (method === "loo") return { method, folds: rows, blockSize: 1, seed: 0 };
  if (method === "groups") {
    if (groupCount < 2) throw new PatworksError("INVALID_SPLIT", "Holding out one group at a time needs a dataset with at least two groups.");
    return { method, folds: groupCount, blockSize: 1, seed: 0 };
  }
  if (!Number.isInteger(folds) || folds < 2 || folds > rows) {
    throw new PatworksError("INVALID_SPLIT", `folds must be a whole number from 2 to ${rows}; got ${folds}.`);
  }
  if (!Number.isInteger(blockSize) || blockSize < 1) throw new PatworksError("INVALID_SPLIT", `blockSize must be a whole number of at least 1; got ${blockSize}.`);
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
    throw new PatworksError("INVALID_SPLIT", `seed must be a whole number from 0 to 4294967295; got ${seed}.`);
  }
  return {
    method,
    folds,
    blockSize: method === "venetian" ? blockSize : 1,
    seed: method === "kfold" ? seed : 0,
  };
}

/**
 * Out-of-fold predictions for every row of `dataset` (see resolveSplit for
 * the options). Centring, the model and every preprocessing step that learns
 * from the data are fitted inside every training fold; row-wise steps (SNV,
 * derivatives, selection) learn nothing from other rows, so applying them
 * once first is identical. Returns the resolved options with the predictions
 * of the template's model and its RMSECV (`rmse`), and the curve over
 * component counts 1..components (`rmsecv`, `rmsec`, `bestComponents`, the
 * count with the lowest RMSECV); mlr() has no components, so its curve is
 * one value and bestComponents is null.
 */
export async function crossValidate(template, dataset, options = {}) {
  const last = template.steps[template.steps.length - 1];
  const names = dataset.groupNames();
  const split = resolveSplit(dataset.rows, options, names.length);
  requireFinite(dataset, { response: true });
  const steps = template.steps.slice(0, -1);
  checkFlat(steps, dataset);
  // Leave one group out: the fold of a row is its group's place in groupNames().
  const foldIds =
    split.method === "groups"
      ? Uint32Array.from(dataset.groups, (group) => names.indexOf(group))
      : engineCall("INVALID_SPLIT", () => engine.makeFoldIds(dataset.rows, split.method, split.folds, split.blockSize, split.seed));
  // Leading row-wise steps run once on all rows; steps that learn from the
  // data (MSC, scaling) are fitted inside every training fold.
  // mlr() has no components: one "component" in the engine's curve.
  const components = last.components ?? 1;
  let out;
  try {
    out = engine.crossValidateModel(
      engineSteps(steps),
      MODELS[last.op].engine,
      dataset.X,
      dataset.y,
      dataset.rows,
      dataset.cols,
      Float64Array.from(dataset.axis),
      foldIds,
      components,
      last.fitIntercept ?? true,
      last.scale,
    );
  } catch (error) {
    const message = error?.message ?? String(error);
    if (/patworks:preprocessing:/.test(message)) throw preprocessError(error, dataset);
    // The engine names a fold by its 0-based index; name what it holds out:
    // the group, the one row (leave-one-out), or fold k of K with its rows.
    const numFolds = Math.max(...foldIds) + 1;
    const named = message.replace(/(t)raining rows of fold (\d+) \(0-based\)/gi, (_, t, index) => {
      const k = Number(index);
      const held = dataset.ids.filter((_, i) => foldIds[i] === k);
      const what =
        split.method === "groups"
          ? `without ${dataset.groupName ?? "group"} "${names[k]}"`
          : held.length === 1
            ? `without ${held[0]}`
            : `of fold ${k + 1} of ${numFolds} (without ${held.slice(0, 3).join(", ")}${held.length > 3 ? `, … ${held.length} rows` : ""})`;
      return `${t}raining rows ${what}`;
    });
    throw modelError(named === message ? error : new Error(named), "CV_FAILED");
  }
  try {
    if (out.maxComponents < components) {
      throw new PatworksError("COMPONENTS_UNAVAILABLE", `The training folds support at most ${out.maxComponents} components.`);
    }
    const all = out.outOfFoldPredictions;
    const values = Float64Array.from(all.subarray((components - 1) * dataset.rows, components * dataset.rows));
    const predictions = new Predictions(dataset.ids.slice(), values, dataset.responseName, dataset.responseUnit);
    // Warnings: a row-wise split of grouped data puts rows of one group in
    // several folds (optimistic for new groups); groups whose names differ
    // only in case or leading zeros may be one batch written two ways.
    const warnings = [];
    if (names.length && split.method !== "groups") {
      const foldsOf = new Map();
      dataset.groups.forEach((group, i) => foldsOf.set(group, (foldsOf.get(group) ?? new Set()).add(foldIds[i])));
      const spread = [...foldsOf.values()].filter((folds) => folds.size > 1).length;
      if (spread) {
        warnings.push(
          `${spread} of ${names.length} groups (${dataset.groupName ?? "group"}) have rows in more than one fold, so this estimate is optimistic for new groups. Use { method: "groups" } to hold out whole groups.`,
        );
      }
    }
    // MLR with as many variables as rows interpolates: RMSEC is zero.
    if (last.op === "mlr") {
      const mean = dataset.y.reduce((t, v) => t + v, 0) / dataset.rows;
      const spread = Math.sqrt(dataset.y.reduce((t, v) => t + (v - mean) ** 2, 0) / dataset.rows);
      if (out.rmsec[0] <= 1e-8 * spread) {
        warnings.push("MLR reproduces the calibration references exactly (RMSEC is zero): with this many variables it interpolates. Trust the RMSECV, and select fewer variables or use pcr() or pls().");
      }
    }
    const key = (name) => name.toLowerCase().replace(/\d+/g, (digits) => String(Number(digits)));
    const byKey = new Map();
    for (const name of names) byKey.set(key(name), [...(byKey.get(key(name)) ?? []), name]);
    const alike = [...byKey.values()].filter((list) => list.length > 1);
    if (alike.length) {
      warnings.push(`Groups that differ only in case or leading zeros: ${alike.map((list) => list.join(" / ")).join("; ")}. Are they the same ${dataset.groupName ?? "group"}?`);
    }
    return {
      ...split,
      ...(split.method === "groups" ? { foldNames: names } : {}),
      warnings,
      numFolds: out.numFolds,
      foldIds: Array.from(foldIds),
      predictions,
      rmse: out.rmsecv[components - 1],
      components: last.components ?? null,
      rmsecv: Float64Array.from(out.rmsecv),
      rmsec: Float64Array.from(out.rmsec),
      bestComponents: last.components === undefined ? null : out.bestNumComponents,
    };
  } finally {
    out.free();
  }
}

/**
 * Score predictions against the reference values of `dataset`, matched by
 * row id. Error is prediction minus reference; R² is 1 - SSE/SST (not the
 * squared correlation). Each row reports its share of the squared error.
 */
export async function evaluate(dataset, predictions, { by } = {}) {
  if (!predictions.ids.length) throw new PatworksError("EMPTY", "There are no predictions to score.");
  if (by !== undefined && by !== "group") throw new PatworksError("INVALID_OPTION", `evaluate can score by "group" only, not "${by}".`);
  if (by === "group" && !dataset.groups) throw new PatworksError("NO_GROUPS", "Scoring by group needs a dataset with groups.");
  const position = new Map(dataset.ids.map((id, i) => [id, i]));
  const reference = new Float64Array(predictions.ids.length);
  predictions.ids.forEach((id, k) => {
    if (!position.has(id)) throw new PatworksError("UNKNOWN_ID", `Prediction for "${id}" has no reference row.`);
    reference[k] = dataset.y[position.get(id)];
  });
  const [rmse, r2, bias] = engineCall("EVALUATE_FAILED", () => engine.regressionMetrics(reference, predictions.values));
  const residual = Float64Array.from(predictions.values, (p, k) => p - reference[k]);
  const sse = residual.reduce((total, e) => total + e * e, 0);
  const scored = {
    n: residual.length,
    unit: dataset.responseUnit,
    rmse,
    bias,
    r2,
    rows: predictions.ids.map((id, k) => ({
      id,
      reference: reference[k],
      predicted: predictions.values[k],
      residual: residual[k],
      squaredErrorShare: sse > 0 ? (residual[k] * residual[k]) / sse : 0,
    })),
  };
  if (by !== "group") return scored;
  // The physical unit is often the batch, not the row. Three summaries,
  // which can rank models differently:
  //   pooled       sqrt(mean of all squared errors): rows weigh equally
  //   equalGroup   sqrt(mean of the groups' mean squared errors)
  //   meanGroup    mean of the groups' RMSEs
  const byGroup = new Map();
  predictions.ids.forEach((id, k) => {
    const group = dataset.groups[position.get(id)];
    const entry = byGroup.get(group) ?? { group, n: 0, sse: 0, sum: 0 };
    entry.n++;
    entry.sse += residual[k] * residual[k];
    entry.sum += residual[k];
    byGroup.set(group, entry);
  });
  const groups = [...byGroup.values()]
    .sort((a, b) => a.group.localeCompare(b.group, undefined, { numeric: true }))
    .map(({ group, n, sse: groupSse, sum }) => ({ group, n, rmse: Math.sqrt(groupSse / n), bias: sum / n }));
  scored.byGroup = groups;
  scored.rmseByGroup = {
    pooled: rmse,
    equalGroup: Math.sqrt(groups.reduce((total, g) => total + g.rmse * g.rmse, 0) / groups.length),
    meanGroup: groups.reduce((total, g) => total + g.rmse, 0) / groups.length,
    groups: groups.length,
  };
  return scored;
}

// ------------------------------------------------------------------ sample selection

const SELECTION_METHODS = ["kennard-stone", "duplex"];
const SELECTION_SPACES = ["x", "scores", "y"];
const SELECTION_OPTIONS = ["count", "method", "on", "steps", "components", "scale", "by", "included"];

/**
 * Pick `count` rows of `dataset` that cover it evenly. Port of
 * patworks.modelSelection.selectSamples. Kennard-Stone (Kennard and Stone
 * 1969) starts with the two most distant rows and repeatedly adds the row
 * farthest from those already chosen; DUPLEX (Snee 1977) picks calibration
 * and test rows in turn, so that both sets span the data. Distances are
 * Euclidean after centring (and, with `scale`, dividing each variable by its
 * standard deviation); ties go to the earlier row.
 *
 * options:
 *   count       rows to select (groups, with by: "group"); required
 *   method      "kennard-stone" (default) or "duplex"
 *   on          "x" (default): the spectra, after `steps`;
 *               "scores": PCA scores of `components` components;
 *               "y": the reference values
 *   steps       preprocessing before the distances, e.g. [pw.snv()]
 *   components  PCA components for on: "scores"
 *   scale       divide each variable by its standard deviation (default false)
 *   by          "group": select whole groups (dataset.groups) by their mean
 *   included    ids of the candidate rows (default every row); a group must
 *               be included or left out whole
 * Steps, the PCA and the checks for missing values and flat spectra apply
 * to the candidate rows only; rows outside `included` play no part (PATworks
 * requires every row of X to be finite).
 *
 * Returns ids (selected, in dataset order), order (selected ids in the order
 * they were picked), testIds (candidates not selected: DUPLEX's test set),
 * excludedIds, positions (0-based rows, ascending), groups (selected groups
 * in pick order, with by: "group") and warnings. Kennard-Stone selects the
 * extreme rows, so the rows left over are interior and a test error on them
 * is optimistic (a warning says so). dataset.assignRoles(selection) makes
 * the selected rows calibration and the rest test.
 */
export async function selectSamples(dataset, options = {}) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", "selectSamples options must be an object, e.g. { count: 20 }.");
  }
  for (const key of Object.keys(options)) {
    if (!SELECTION_OPTIONS.includes(key)) {
      throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of selectSamples (${SELECTION_OPTIONS.join(", ")}).`);
    }
  }
  const { count, method = "kennard-stone", on = "x", steps = [], components, scale = false, by, included } = options;
  if (!SELECTION_METHODS.includes(method)) throw new PatworksError("INVALID_OPTION", `method must be "kennard-stone" or "duplex"; got "${method}".`);
  if (!SELECTION_SPACES.includes(on)) throw new PatworksError("INVALID_OPTION", `on must be "x", "scores" or "y"; got "${on}".`);
  if (!Number.isInteger(count) || count < 0) throw new PatworksError("INVALID_OPTION", `count must be a whole number of at least 0; got ${count}.`);
  if (typeof scale !== "boolean") throw new PatworksError("INVALID_OPTION", `scale must be true or false; got ${scale}.`);
  if (on === "scores" ? !Number.isInteger(components) || components < 1 : components !== undefined) {
    throw new PatworksError("INVALID_OPTION", on === "scores" ? `on: "scores" needs a whole number of components, at least 1; got ${components}.` : `components applies to on: "scores" only.`);
  }
  if (!Array.isArray(steps) || steps.some((s) => !s || typeof s.op !== "string" || isModel(s))) {
    throw new PatworksError("INVALID_OPTION", "steps must be a list of preprocessing steps, such as [pw.snv()].");
  }
  if (on === "y" && steps.length) throw new PatworksError("INVALID_OPTION", `steps apply to the spectra, not to on: "y".`);
  if (by !== undefined && by !== "group") throw new PatworksError("INVALID_OPTION", `selectSamples can select by "group" only, not "${by}".`);
  if (by === "group" && !dataset.groups) throw new PatworksError("NO_GROUPS", "Selecting by group needs a dataset with groups.");

  // Candidate rows (positions, ascending).
  let candidates = dataset.ids.map((_, i) => i);
  if (included !== undefined) {
    if (!Array.isArray(included) || !included.length) {
      throw new PatworksError("INVALID_OPTION", "included must list the ids of at least one row; leave it out for every row.");
    }
    const position = new Map(dataset.ids.map((id, i) => [id, i]));
    candidates = included.map((id) => {
      if (!position.has(id)) throw new PatworksError("UNKNOWN_ID", `No row has the id "${id}".`);
      return position.get(id);
    });
    if (new Set(candidates).size !== candidates.length) throw new PatworksError("INVALID_OPTION", "included lists a row more than once.");
    candidates.sort((a, b) => a - b);
  }
  const codeOf = new Map();
  const groupCodes = by === "group" ? Uint32Array.from(dataset.groups, (g) => (codeOf.has(g) ? codeOf.get(g) : (codeOf.set(g, codeOf.size), codeOf.size - 1))) : new Uint32Array(0);
  // Count against the candidate units. With groups, a group that `included`
  // cuts is refused first (by the engine), in PATworks' order.
  if (by === "group") {
    const isCandidate = new Uint8Array(dataset.rows);
    candidates.forEach((i) => (isCandidate[i] = 1));
    const inside = new Set(candidates.map((i) => dataset.groups[i]));
    const cut = dataset.groups.some((g, i) => inside.has(g) && !isCandidate[i]);
    if (!cut && count > inside.size) {
      throw new PatworksError("SELECTION_COUNT", `count (${count}) exceeds the ${inside.size} candidate groups.`);
    }
  } else if (count > candidates.length) {
    throw new PatworksError("SELECTION_COUNT", `count (${count}) exceeds the ${candidates.length} candidate rows.`);
  }

  // The coordinates the distances are measured in, computed for the
  // candidate rows only: rows outside `included` are never checked,
  // preprocessed or projected (a flat or missing spectrum there is no error).
  const fitRows = candidates.length === dataset.rows ? dataset : dataset.take(candidates);
  let Xc;
  let cols;
  if (on === "y") {
    const bad = fitRows.ids.filter((_, i) => !Number.isFinite(fitRows.y[i]));
    if (bad.length) throw new PatworksError("NON_FINITE", `These rows have missing or infinite reference values: ${bad.join(", ")}.`, { ids: bad });
    Xc = Float64Array.from(fitRows.y);
    cols = 1;
  } else {
    requireFinite(fitRows);
    Xc = fitRows.X;
    cols = fitRows.cols;
    if (steps.length) {
      const prepared = fitPreprocessing(steps, fitRows);
      prepared.handle?.free();
      Xc = prepared.X;
      cols = prepared.cols;
    }
    if (on === "scores") {
      const limit = Math.min(fitRows.rows, cols);
      if (components > limit) {
        throw new PatworksError("COMPONENTS_UNAVAILABLE", `components (${components}) exceeds min(candidate rows, variables) = ${limit}.`);
      }
      const pca = engineCall("COMPONENTS_UNAVAILABLE", () => engine.PcaModel.fit(Xc, fitRows.rows, cols, components));
      try {
        Xc = pca.scores;
        cols = components;
      } finally {
        pca.free();
      }
    }
  }
  // Every row for the engine; rows outside `included` are zeros, which it
  // never uses (the centre and distances come from the candidates alone).
  let X = Xc;
  if (fitRows !== dataset) {
    X = new Float64Array(dataset.rows * cols);
    candidates.forEach((row, k) => X.set(Xc.subarray(k * cols, (k + 1) * cols), row * cols));
  }

  let out;
  try {
    out = engine.selectSamples(X, dataset.rows, cols, count, method, groupCodes, Uint32Array.from(candidates), scale);
  } catch (error) {
    const message = error?.message ?? String(error);
    const code = /SelectionCount/.test(message)
      ? "SELECTION_COUNT"
      : /PartialSelectionGroup/.test(message)
        ? "PARTIAL_GROUP"
        : /SelectionNumerics/.test(message)
          ? "SELECTION_NUMERICS"
          : "SELECTION_FAILED";
    throw new PatworksError(code, message);
  }
  try {
    const positions = Array.from(out.indices);
    const order = Array.from(out.selectionOrder, (i) => dataset.ids[i]);
    const testIds = Array.from(out.testIndices, (i) => dataset.ids[i]);
    const names = [...codeOf.keys()];
    const labels = out.unitLabels;
    const warnings =
      method === "kennard-stone" && count > 0 && testIds.length
        ? ["Kennard-Stone selects the most extreme rows, so the rows left over are interior: a test error on them is optimistic."]
        : [];
    return {
      method,
      on,
      count,
      scale,
      ...(on === "scores" ? { components } : {}),
      ...(steps.length ? { steps: steps.slice() } : {}),
      ...(by === "group" ? { by, groups: Array.from(out.unitSelectionOrder, (u) => names[labels[u]]) } : {}),
      ids: positions.map((i) => dataset.ids[i]),
      order,
      testIds,
      excludedIds: Array.from(out.excludedIndices, (i) => dataset.ids[i]),
      positions,
      warnings,
    };
  } finally {
    out.free();
  }
}

// ------------------------------------------------------------------ monitoring

const MBSD_STATISTICS = ["mean", "pooled", "max"];

function mbsdArguments({ blockSize = 10, statistic = "mean", relative = false, threshold, consecutive = 1, maxGap } = {}) {
  if (!Number.isInteger(blockSize) || blockSize < 2) throw new PatworksError("INVALID_OPTION", `blockSize must be a whole number of at least 2; got ${blockSize}.`);
  if (!MBSD_STATISTICS.includes(statistic)) throw new PatworksError("INVALID_OPTION", `statistic must be "mean", "pooled" or "max"; got "${statistic}".`);
  if (!Number.isInteger(consecutive) || consecutive < 1) throw new PatworksError("INVALID_OPTION", `consecutive must be a whole number of at least 1; got ${consecutive}.`);
  for (const [name, value] of [["threshold", threshold], ["maxGap", maxGap]]) {
    if (value !== undefined && !(Number.isFinite(value) && value > 0)) throw new PatworksError("INVALID_OPTION", `${name} must be a positive number; got ${value}.`);
  }
  return { blockSize, statistic, relative: Boolean(relative), threshold: threshold ?? NaN, consecutive, maxGap: maxGap ?? NaN };
}

/**
 * Moving-block standard deviation of scans in time order, for blend
 * uniformity (patworks.monitoring.movingBlockSD, Sekulic et al. 1996): per
 * block of `blockSize` scans, each variable's sample SD; one value per block
 * (statistic "mean", "pooled" or "max"; `relative` gives % RSD). With a
 * `threshold`, the end point is the last scan of the first run of
 * `consecutive` blocks strictly below it. `time` (one number per scan, e.g.
 * seconds) with `maxGap` makes a block spanning a longer step invalid (NaN,
 * never below) so a run restarts after a gap: this goes beyond PATworks.
 *
 * `scans` is a dataset (its rows in time order) or { X, rows, cols }.
 */
export async function movingBlockSD(scans, { time, ...options } = {}) {
  const args = mbsdArguments(options);
  const X = scans.X;
  const rows = scans.rows;
  const cols = scans.cols ?? X.length / rows;
  const stamps = time === undefined ? new Float64Array(0) : Float64Array.from(time);
  if (time !== undefined && stamps.length !== rows) throw new PatworksError("INVALID_OPTION", `time needs one value per scan (${rows}); got ${stamps.length}.`);
  const out = engineCall("MONITORING_FAILED", () =>
    engine.movingBlockSD(X, rows, cols, stamps, args.blockSize, args.statistic, args.relative, args.threshold, args.consecutive, args.maxGap),
  );
  try {
    const value = Float64Array.from(out.value);
    const last = Array.from(out.last);
    const times = Array.from(out.time);
    const below = Array.from(out.below, Boolean);
    const gap = Array.from(out.gap, Boolean);
    const ids = scans.ids;
    const endScan = out.endPoint;
    return {
      options: { ...options, blockSize: args.blockSize, statistic: args.statistic, relative: args.relative, consecutive: args.consecutive },
      value,
      variableSd: Float64Array.from(out.variableSd),
      blocks: last.map((scan, k) => ({ first: scan - args.blockSize + 1, last: scan, time: times[k], value: value[k], below: args.threshold === args.threshold ? below[k] : null, gap: gap[k] })),
      endPoint: endScan < 0 ? null : { scan: endScan, id: ids?.[endScan], block: out.endPointBlock, time: out.endPointTime },
    };
  } finally {
    out.free();
  }
}

/** The same rule for scans as they arrive: `push(scan, time)` returns the block it completes, or null. */
export function movingBlockStream({ ...options } = {}) {
  const args = mbsdArguments(options);
  const stream = engineCall("MONITORING_FAILED", () => new engine.MbsdStream(args.blockSize, args.statistic, args.relative, args.threshold, args.consecutive, args.maxGap));
  return {
    push(scan, time) {
      const out = engineCall("MONITORING_FAILED", () => stream.push(Float64Array.from(scan), time ?? NaN));
      if (!out.length) return null;
      const [block, last, stamp, value, below, gap, reached] = out;
      return { block, last, time: stamp, value, below: Boolean(below), gap: Boolean(gap), endPoint: Boolean(reached) };
    },
    get endPoint() {
      const scan = stream.endPoint;
      return scan < 0 ? null : scan;
    },
    dispose() {
      stream.free();
    },
  };
}

/**
 * A versioned recipe: every parameter resolved, so a later change of default
 * cannot silently change an old analysis. It names the study and its source
 * digest but is not itself the data.
 */
export function recipe({ study, window, template, validation = {}, evaluation = { metrics: ["rmse", "bias", "r2"], weighting: "equal-row" } }) {
  const fitting = study.role("calibration");
  const fitRows = fitting.rows;
  return {
    schema: "patworks.recipe",
    version: 1,
    api: API_VERSION,
    engine: engine.version(),
    study: { name: study.name, sha256: study.source?.sha256 },
    input: {
      orientation: "samples_by_variables",
      axisUnit: study.axisUnit,
      window: { from: window[0], to: window[1] },
      channels: study.cols,
      response: study.responseName,
      responseUnit: study.responseUnit,
    },
    selection: { fitRole: "calibration", externalRole: "test" },
    steps: template.describe(),
    // Split options with every default filled in (see resolveSplit).
    validation: {
      role: "calibration",
      rows: fitRows,
      ...validation,
      ...resolveSplit(fitRows, validation, fitting.groupNames().length),
      ...(validation.method === "groups" ? { groupColumn: fitting.groupName, groups: fitting.groupNames() } : {}),
    },
    evaluation,
  };
}
