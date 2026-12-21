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
import { readSpectraCsv, readReferenceTable } from "./csv.js";
import { readJcamp, LIMITS as JCAMP_LIMITS } from "./jcamp.js";
import { readSpc, viewOf, LIMITS as SPC_LIMITS } from "./spc.js";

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
let ready = false;
let wasmBytes = null;

/**
 * Start the WebAssembly engine once. In a browser call it with no argument;
 * in Node pass the bytes of pkg/patworks_wasm_bg.wasm as `module` (and, if
 * you like, those of pkg/patworks_extra_bg.wasm as `extra`; otherwise they
 * are read from next to this file). The extras module downloads alongside
 * the start module unless `prefetch` is false (the page passes false, so
 * that its first result does not share the connection).
 */
export function load({ module, extra, prefetch = true } = {}) {
  if (extra && !extraBytes) extraBytes = extra;
  if (!loading) {
    if (module) {
      wasmBytes = module;
      engine.initSync({ module });
      ready = true;
      loading = Promise.resolve();
    } else {
      loading = init().then(() => {
        ready = true;
      });
    }
  }
  // The extras module downloads alongside (at low priority, not compiled
  // until first needed), so that a script's first call that needs it does
  // not wait for a second download after the first.
  if (prefetch) downloadExtras().catch(() => {});
  return loading.then(() => ({ api: API_VERSION, engine: engine.version() }));
}

// The engine comes as two WebAssembly modules (crates/patworks-wasm): the
// start module, loaded by load(), with what the page and every synchronous
// function need; and the extras module (diagnostics, workflows, PLS-DA, the
// PLS family's searches, transfer, the monitoring models, sample selection,
// regression statistics), downloaded by load() and compiled the first time
// an async function needs it. Both come from one build (sourceId), and the
// offline copy keeps both (sw.js checks them against pkg/build.json).
let extraBytes = null;
let extraDownload = null;
let extraModule = null;
let extraLoading = null;

const inNode = () => typeof process !== "undefined" && Boolean(process.versions?.node) && !globalThis.window;

/** The extras module's bindings and its WebAssembly (bytes, or a response), fetched once. */
function downloadExtras() {
  extraDownload ??= (async () => {
    const url = new URL("./pkg/patworks_extra_bg.wasm", import.meta.url);
    let source = extraBytes;
    if (!source && inNode()) {
      const { readFile } = await import("node:fs/promises");
      source = readFile(url);
    } else if (!source) {
      source = fetch(url, { priority: "low" }).then((response) => {
        if (!response.ok) throw new Error(`${url.pathname} answered HTTP ${response.status}`);
        return response;
      });
    }
    // Settled here so that a download nobody waits for is not reported.
    const settled = Promise.resolve(source).then((value) => ({ value }), (error) => ({ error }));
    const glue = await import("./pkg/patworks_extra.js");
    return { glue, settled };
  })();
  extraDownload.catch(() => (extraDownload = null));
  return extraDownload;
}

/** The extras module, loaded once (async functions await it before use). */
function extras() {
  requireEngine();
  extraLoading ??= (async () => {
    const { glue, settled } = await downloadExtras();
    const { value, error } = await settled;
    if (error) throw error;
    if (typeof Response === "function" && value instanceof Response) await glue.default({ module_or_path: value });
    else glue.initSync({ module: value });
    if (glue.sourceId() !== engine.sourceId()) {
      throw new PatworksError(
        "ENGINE_FAILED",
        "The engine's extras module comes from another build than its start module (the site was updated while this page was open, or a download mixed two versions). Reload the page while online.",
      );
    }
    extraModule = glue;
    return glue;
  })().catch((error) => {
    extraLoading = null;
    extraDownload = null;
    if (error instanceof PatworksError) throw error;
    if (globalThis.navigator?.onLine === false) {
      throw new PatworksError(
        "ENGINE_FAILED",
        `The engine's extras module is not available offline here: this browser's offline copy does not hold it (a copy saved by an earlier version of the page). Open the page once with a network to update the copy; until then diagnostics, workflows, PLS-DA, interval searches, bias correction, transfer, the monitoring models, sample selection, regression statistics and mixture analysis do not work offline (${error?.message ?? error}).`,
      );
    }
    throw new PatworksError("ENGINE_FAILED", `The engine's extras module did not load (${error?.message ?? error}).`);
  });
  return extraLoading;
}

/**
 * Run `run` (an API function that calls the extras module through
 * xengine()) at once when the extras module is loaded, so that it reads its
 * arguments when called, as functions of the start module do; otherwise
 * once it has loaded, on copies of the arguments as they are now.
 */
function viaExtras(run, self, args) {
  if (extraModule) return run.apply(self, args);
  // `self` too: a pipeline's fit() reads its own steps.
  const copies = args.map((value) => stable(value));
  const owner = stable(self);
  return extras().then(() => run.apply(owner, copies));
}

/** crossValidate() needs the extras module for PLS-DA and selector steps. */
function crossValidateUsesExtras(template) {
  try {
    // Wave-7 regressors and ensembles refit in the extras module.
    if (template instanceof RegressorPipeline || template instanceof EnsembleTemplate) return true;
    return template instanceof ClassifierPipeline || template instanceof MixturePipeline || template instanceof NeighborRegressionPipeline || runsInExtras(template.steps.slice(0, -1));
  } catch {
    return false;
  }
}

/**
 * A copy of an argument with everything a caller could still change copied:
 * datasets (their arrays), pipelines (their steps), predictions and transfer
 * templates, typed arrays, arrays, plain objects and dates. Functions,
 * fitted models (engine handles) and other objects are kept as they are.
 */
function stable(value, seen = new Map()) {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);
  let copy = value;
  if (ArrayBuffer.isView(value)) copy = value.slice();
  else if (value instanceof Date) copy = new Date(value.getTime());
  else if (Array.isArray(value)) {
    copy = [];
    seen.set(value, copy);
    for (const item of value) copy.push(stable(item, seen));
    if (Object.isFrozen(value)) Object.freeze(copy);
  } else if (value instanceof Dataset) {
    const fields = {};
    for (const key of Object.keys(value)) fields[key] = stable(value[key], seen);
    try {
      copy = new Dataset(fields);
    } catch {
      copy = value;
    }
  } else if (value instanceof Pipeline || value instanceof ClassifierPipeline || value instanceof MixturePipeline || value instanceof NeighborRegressionPipeline || value instanceof RegressorPipeline) {
    try {
      copy = pipeline(...value.steps.map((step) => stable(step, seen)));
    } catch {
      copy = value;
    }
  } else if (
    Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null ||
    value instanceof Predictions ||
    value instanceof ClassPredictions ||
    value instanceof TransferTemplate
  ) {
    // Plain data (the three classes hold no engine handle).
    copy = Object.create(Object.getPrototypeOf(value));
    seen.set(value, copy);
    for (const key of Reflect.ownKeys(value)) {
      const d = Object.getOwnPropertyDescriptor(value, key);
      if ("value" in d) d.value = stable(d.value, seen);
      Object.defineProperty(copy, key, d);
    }
    if (Object.isFrozen(value)) Object.freeze(copy);
  }
  seen.set(value, copy);
  return copy;
}

/** `value` while the extras module is loaded; a stable() copy until then. */
function stableUntilLoaded(value) {
  return extraModule ? value : stable(value);
}

/** The extras module, once an async caller has awaited extras(). */
function xengine() {
  if (!extraModule) throw new PatworksError("NOT_LOADED", "The engine's extras module is not loaded yet (internal: await extras() first).");
  return extraModule;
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
    this.classes ??= null;
    this.className ??= null;
    const rows = this.ids.length;
    if (this.classes !== null) checkClasses(this.classes, rows);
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
      classes: this.classes ? positions.map((row) => this.classes[row]) : null,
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
  /** A copy with class labels (a list, or a function of each row; see datasetWithClasses). */
  withClasses(dataset, labels, options) {
    return datasetWithClasses(dataset, labels, options);
  },
  /**
   * Spectra from CSV text: one row per spectrum, columns "id", "role"
   * (calibration/test), one response column and one class column (headed
   * class, classe, category or label, or named with { classes }; see
   * csv.js for when it is one: dataset.classes, dataset.className), all
   * optional, then one
   * column per wavelength with the wavelength as its header. Comma, semicolon
   * (with decimal comma) or tab. Missing values (empty, NA) are kept as NaN;
   * fitting refuses them by row id. See csv.js for every rule.
   * options: { name, response, classes, axisName, axisUnit, delimiter }
   */
  fromCSV(text, options = {}) {
    if (typeof text !== "string") {
      if (ArrayBuffer.isView(text) || text instanceof ArrayBuffer) {
        throw new PatworksError(
          "NO_TEXT",
          "fromCSV needs the text of a file; it was given bytes. The script cell hands a file over as bytes when it is an SPC file or is not text (not UTF-8, and with NUL bytes); is it a CSV file? Save it as 'CSV UTF-8' and attach it again.",
        );
      }
      throw new PatworksError("NO_TEXT", `fromCSV needs the text of a file; it was given ${text === undefined ? "undefined (is the file attached, under that exact name?)" : text === null ? "null" : typeof text}.`);
    }
    try {
      return new Dataset(readSpectraCsv(text, options));
    } catch (error) {
      if (error instanceof PatworksError || error?.code) throw new PatworksError(error.code ?? "INVALID_CSV", error.message, error.details);
      throw new PatworksError("INVALID_CSV", error?.message ?? String(error));
    }
  },
  /**
   * Spectra from JCAMP-DX files (.jdx, .dx, .jcamp): IR, NIR, Raman, UV-Vis.
   * `input` is the text of one file, its bytes, { name, text } (or
   * { name, bytes }), or an array of these: every spectral block of every
   * file becomes a row, in order. All must share one axis exactly (no
   * resampling: AXIS_MISMATCH otherwise). Ids are the block titles when they
   * are all present and different, else "<file name>" (one spectrum in the
   * file) or "<file name>#<k>". No response unless given. See jcamp.js.
   * options: { name, peakTables: "error" | "skip", ids, y, responseName,
   *            responseUnit, roles, groups, groupName, axisName, axisUnit }
   */
  fromJCAMP(input, options = {}) {
    return importSpectra("jcamp", input, options);
  },
  /**
   * Spectra from Galactic/Thermo SPC files (new format 0x4B). `input` is the
   * bytes of one file (ArrayBuffer, Uint8Array or DataView), { name, bytes },
   * or an array of these: every subfile of every file becomes a row. Ids are
   * "<file name>" or "<file name>#<k>"; otherwise as fromJCAMP. See spc.js.
   * options: { name, ids, y, responseName, responseUnit, roles, groups,
   *            groupName, axisName, axisUnit }
   */
  fromSPC(input, options = {}) {
    return importSpectra("spc", input, options);
  },
  /**
   * The rows of several datasets on one axis, in order: e.g. spectra read
   * from JCAMP-DX files and from SPC files, stacked into one dataset. The
   * axes must be identical, value for value and in the same unit
   * (AXIS_MISMATCH otherwise: spectra are never resampled); responses (name
   * and unit) must agree, and either all or none must have groups, under one
   * group name (GROUP_MISMATCH unless options.groupName names them). Axis
   * names may differ: the first is kept unless options.axisName is given,
   * and all are in source.axisNames. Ids must stay unique (DUPLICATE_ID).
   * Every row keeps its record of the file it came from (source.spectra,
   * through sourceRows). options: { name, axisName, groupName }
   */
  stack(list, options = {}) {
    return stackDatasets(list, options);
  },
  /**
   * Spectra with their reference values from a table (CSV, TSV or TXT text):
   * one row per spectrum, an id column (id, sample, sample id, name, file,
   * filename or spectrum), one response column ("moisture (%)"), and
   * optionally role (calibration/test), group (group, batch, run or lot)
   * and class (class, classe, category or label: the class labels, which
   * may replace the response) columns; headers in any case. Delimiter and decimal mark as fromCSV.
   * A spectrum matches the row whose id equals its id (after Unicode NFC
   * normalisation, case and all); failing that, a spectrum that is the only
   * one in its file matches the row named after that file, with or without
   * its extension ("sample1.jdx" or "sample1"), if no other spectrum claims
   * that row and no spectrum matches it exactly. The file is the row's own
   * record (source.spectra[sourceRows[i]], kept by select, take and stack);
   * rows without one match by id only. A spectrum without a row is an error
   * (MISSING_REFERENCE, details.ids, details.note naming a repeated title);
   * so are two spectra whose ids are equal after NFC when the table has a
   * row with that id (DUPLICATE_ID; keyed by file name they match). Rows
   * without a spectrum are ignored and listed in source.references.ignored.
   * Without a role column the spectra keep their roles, without a group
   * column their groups. Missing response cells (empty, NA) become NaN. A
   * response column that counts the rows is refused (AMBIGUOUS_RESPONSE),
   * and so is a spectra file (SPECTRA_NOT_TABLE). See csv.js.
   * options: { name (the table's file name, for messages), response, classes, group,
   *            delimiter }
   */
  withReferences(dataset, text, options = {}) {
    return joinReferences(dataset, text, options);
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
        : /[)\]]\s*$/.test(dataset.responseName) || /^(group|batch|run|lot|class|classe|category|label)$/i.test(dataset.responseName.trim())
          ? `${dataset.responseName} ()` // read back as this name, not as a group or class column
          : dataset.responseName;
    const groupHeader = dataset.groups ? [dataset.groupName && /^(group|batch|run|lot)$/i.test(dataset.groupName) ? dataset.groupName : "group"] : [];
    // Class labels go in a column fromCSV reads as such (its name if it is one of class, classe, category, label).
    const classHeader = dataset.classes ? [dataset.className && /^(class|classe|category|label)$/i.test(dataset.className.trim()) ? dataset.className.trim() : "class"] : [];
    const header = ["id", "role", ...groupHeader, ...classHeader, ...(response ? [response] : []), ...Array.from(dataset.axis, String)].map(quote).join(",");
    const lines = [header];
    for (let i = 0; i < dataset.rows; i++) {
      const cell = (v) => (Number.isNaN(v) ? "" : String(v)); // Infinity and -Infinity are written as such
      const values = Array.from(dataset.X.subarray(i * dataset.cols, (i + 1) * dataset.cols), cell);
      const y = cell(dataset.y[i]);
      lines.push([quote(dataset.ids[i]), dataset.roles[i], ...(dataset.groups ? [quote(dataset.groups[i])] : []), ...(dataset.classes ? [quote(String(dataset.classes[i]))] : []), ...(response ? [y] : []), ...values].join(","));
    }
    return lines.join("\n") + "\n";
  },
};

// ------------------------------------------------------- instrument files

const IMPORT_OPTIONS = ["name", "ids", "y", "responseName", "responseUnit", "roles", "groups", "groupName", "axisName", "axisUnit"];
const FORMATS = {
  jcamp: { noun: "text", options: [...IMPORT_OPTIONS, "peakTables"], limit: JCAMP_LIMITS.characters, unit: "characters" },
  spc: { noun: "bytes", options: IMPORT_OPTIONS, limit: SPC_LIMITS.bytes, unit: "bytes" },
};

/**
 * Text of JCAMP-DX bytes. One rule, which the text and bytes paths share: a
 * UTF-8 byte-order mark is dropped (from text, U+FEFF), and the rest is
 * UTF-8 when it is valid UTF-8 after such a mark; otherwise every byte is
 * the character of that code (ISO-8859-1, as PATworks' char(bytes)). JCAMP-DX
 * is ASCII, which reads the same either way.
 */
function jcampText(view) {
  let bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    bytes = bytes.subarray(3);
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      // not UTF-8 after all: ISO-8859-1 below
    }
  }
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
  return chunks.join("");
}

const isPlainObject = (value) => value !== null && typeof value === "object" && !ArrayBuffer.isView(value) && !(value instanceof ArrayBuffer) && !Array.isArray(value);

/** [{ name, label, data }] from what fromJCAMP / fromSPC were given; the total size is checked before any file is decoded. */
function importInputs(format, input, options) {
  const spec = FORMATS[format];
  const method = format === "jcamp" ? "fromJCAMP" : "fromSPC";
  const refuse = (given) => {
    const what = given === undefined ? "undefined (is the file attached, under that exact name?)" : given === null ? "null" : Array.isArray(given) ? "an empty array" : typeof given;
    return new PatworksError(
      format === "jcamp" ? "NO_TEXT" : "NO_BYTES",
      `${method} needs the ${spec.noun} of a file${format === "jcamp" ? " (or its bytes)" : " (ArrayBuffer or Uint8Array)"}, { name, ${format === "jcamp" ? "text" : "bytes"} } or an array of these; it was given ${what}.`,
    );
  };
  // First what each input is (a string or a byte view) and its size ...
  const one = (item, single) => {
    let name = single ? (options.name ?? null) : null;
    let data = item;
    if (isPlainObject(item)) {
      if (item.name !== undefined && (typeof item.name !== "string" || item.name.trim() === "")) throw new PatworksError("INVALID_OPTION", "A file's name must be a non-empty string.");
      name = item.name ?? name;
      data = format === "jcamp" ? (item.text ?? item.bytes) : item.bytes;
    }
    if (format === "jcamp" && typeof data === "string") return { name, data, size: data.length };
    const view = data !== undefined && data !== null ? viewOf(data) : null;
    if (!view) throw refuse(data);
    return { name, data: view, size: view.byteLength };
  };
  const list = Array.isArray(input) ? input : [input];
  if (!list.length) throw refuse(input);
  const files = list.map((item) => one(item, !Array.isArray(input)));
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > spec.limit) {
    throw new PatworksError("TOO_LARGE", `The file${files.length > 1 ? "s hold" : " holds"} ${total} ${format === "jcamp" ? "characters or bytes" : "bytes"}${files.length > 1 ? " in all" : ""}; the limit is ${spec.limit}.`);
  }
  // ... then decode.
  files.forEach((file, f) => {
    file.label = file.name ?? `file${f + 1}`;
    if (format === "jcamp" && typeof file.data !== "string") file.data = jcampText(file.data);
  });
  return files;
}

/** Refuse option values of the wrong type with INVALID_OPTION. */
function checkImportOptions(options) {
  for (const key of ["name", "groupName"]) {
    if (options[key] !== undefined && (typeof options[key] !== "string" || options[key].trim() === "")) {
      throw new PatworksError("INVALID_OPTION", `${key} must be a non-empty string.`);
    }
  }
  for (const key of ["responseName", "responseUnit", "axisName", "axisUnit"]) {
    if (options[key] !== undefined && typeof options[key] !== "string") throw new PatworksError("INVALID_OPTION", `${key} must be a string.`);
  }
}

const describeAxis = (axis, unit) => `${axis.length} points, ${axis[0]} to ${axis[axis.length - 1]}${unit ? ` ${unit}` : ""}`;

/** Read instrument files into a Dataset: rows are spectra, the axis is the files'. */
function importSpectra(format, input, options) {
  if (options === null || typeof options !== "object") throw new PatworksError("INVALID_OPTION", "options must be an object.");
  for (const key of Object.keys(options)) {
    if (!FORMATS[format].options.includes(key)) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${format === "jcamp" ? "fromJCAMP" : "fromSPC"}; the options are ${FORMATS[format].options.join(", ")}.`);
  }
  checkImportOptions(options);
  try {
    const files = importInputs(format, input, options);
    let cells = format === "jcamp" ? JCAMP_LIMITS.cells : SPC_LIMITS.cells;
    let rowsLeft = format === "jcamp" ? JCAMP_LIMITS.rows : SPC_LIMITS.rows;
    const parts = files.map((file) => {
      const settings = { file: file.name, cells, rows: rowsLeft };
      if (format === "jcamp") {
        const read = readJcamp(file.data, { ...settings, peakTables: options.peakTables });
        cells -= read.spectra.length * read.axis.length;
        rowsLeft -= read.spectra.length;
        return {
          label: file.label,
          axis: read.axis,
          axisLabel: read.axisLabel,
          axisUnit: read.axisUnit,
          spectra: read.spectra.map(({ y, ...meta }) => ({ y, title: meta.title.replace(/\s+/g, " ").trim(), meta })),
          meta: { name: file.name, characters: file.data.length, title: read.title, version: read.version, skippedPeakTables: read.skippedPeakTables },
        };
      }
      const read = readSpc(file.data, settings);
      cells -= read.rows.length * read.axis.length;
      rowsLeft -= read.rows.length;
      return {
        label: file.label,
        axis: read.axis,
        axisLabel: read.axisLabel,
        axisUnit: read.axisUnit,
        spectra: read.rows.map((y, k) => ({ y, title: "", meta: read.subfiles[k] })),
        meta: { name: file.name, bytes: file.data.byteLength, ...read.header },
      };
    });
    return spectraDataset(format, parts, options);
  } catch (error) {
    if (error instanceof PatworksError) throw error;
    if (error?.code) throw new PatworksError(error.code, error.message, error.details);
    throw new PatworksError(format === "jcamp" ? "INVALID_JCAMP" : "INVALID_SPC", error?.message ?? String(error));
  }
}

function spectraDataset(format, parts, options) {
  const first = parts[0];
  for (const part of parts.slice(1)) {
    if (!sameAxis(part.axis, first.axis) || part.axisUnit !== first.axisUnit) {
      throw new PatworksError(
        "AXIS_MISMATCH",
        `${part.label} has a different axis (${describeAxis(part.axis, part.axisUnit)}) from ${first.label} (${describeAxis(first.axis, first.axisUnit)}). Spectra are not resampled: open files measured on one axis together, and the others on their own.`,
        { file: part.label },
      );
    }
  }
  const axis = first.axis;
  if (axis.length < 2) throw new PatworksError("NO_AXIS", `${first.label}: the spectra have ${axis.length} point; at least two are needed.`);
  const step = Math.sign(axis[1] - axis[0]);
  for (let k = 1; k < axis.length; k++) {
    if (step === 0 || Math.sign(axis[k] - axis[k - 1]) !== step) {
      throw new PatworksError("AXIS_NOT_MONOTONIC", `${first.label}: the axis must be strictly increasing or decreasing; it is not at point ${k + 1} (${axis[k - 1]}, ${axis[k]}).`);
    }
  }
  const spectra = parts.flatMap((part) => part.spectra.map((spectrum, k) => ({ ...spectrum, label: part.label, index: k + 1, inFile: part.spectra.length })));
  const n = spectra.length;
  const p = axis.length;
  // One spectrum: its array (the reader's own) is the matrix, not a copy.
  let X = spectra[0].y;
  if (n > 1) {
    X = new Float64Array(n * p);
    spectra.forEach((spectrum, i) => X.set(spectrum.y, i * p));
  }

  const array = (name, value) => {
    if (!Array.isArray(value) && !ArrayBuffer.isView(value)) throw new PatworksError("INVALID_OPTION", `${name} must be an array with one entry per spectrum (${n}).`);
    if (value.length !== n) throw new PatworksError("SHAPE_MISMATCH", `${name} has ${value.length} entries for ${n} spectra.`);
    return Array.from(value);
  };
  let ids;
  if (options.ids !== undefined) {
    ids = array("ids", options.ids);
    if (!ids.every((id) => typeof id === "string" && id.trim() !== "")) throw new PatworksError("INVALID_OPTION", "ids must be non-empty strings.");
  } else {
    const titles = spectra.map((s) => s.title);
    const titled = titles.every((t) => t !== "") && new Set(titles).size === n;
    ids = titled ? titles : spectra.map((s) => (s.inFile === 1 ? s.label : `${s.label}#${s.index}`));
  }
  const seen = new Map();
  ids.forEach((id, i) => {
    if (seen.has(id)) {
      throw new PatworksError("DUPLICATE_ID", `The id "${id}" is given to spectrum ${seen.get(id) + 1} and spectrum ${i + 1} (are two files called the same?). Pass { ids: [...] } or give the files different names.`, { id });
    }
    seen.set(id, i);
  });
  let y = new Float64Array(n).fill(NaN);
  if (options.y !== undefined) {
    y = Float64Array.from(array("y", options.y), (v, i) => {
      if (v === null || v === undefined) return NaN;
      if (typeof v !== "number") throw new PatworksError("INVALID_OPTION", `y[${i}] is ${typeof v === "string" ? JSON.stringify(v) : `a ${typeof v}`}, not a number (use NaN or null for a missing value).`);
      return v;
    });
  }
  const roles = typeof options.roles === "string" || options.roles === undefined ? new Array(n).fill(options.roles ?? "calibration") : array("roles", options.roles);
  roles.forEach((role, i) => {
    if (role !== "calibration" && role !== "test") throw new PatworksError("UNKNOWN_ROLE", `The role of spectrum ${i + 1} ("${role}") is not calibration or test.`);
  });
  // Groups name batches, runs or lots: strings, or numbers (batch 1, 2, ...),
  // which become their text, as a CSV group column reads them.
  const groups =
    options.groups === undefined
      ? null
      : array("groups", options.groups).map((g, i) => {
          if (typeof g === "number" && Number.isFinite(g)) return String(g);
          if (typeof g === "string" && g.trim() !== "") return g;
          throw new PatworksError("INVALID_OPTION", `groups[${i}] is ${typeof g === "string" ? "empty" : `a ${typeof g === "number" ? "non-finite number" : typeof g}`}: a group is a non-empty name or a finite number.`);
        });
  return new Dataset({
    name: options.name ?? (parts.length > 1 ? `${parts.length} ${format === "jcamp" ? "JCAMP-DX" : "SPC"} files` : (first.meta.name ?? "imported")),
    axis,
    axisName: options.axisName ?? first.axisLabel,
    axisUnit: options.axisUnit ?? first.axisUnit,
    responseName: options.responseName ?? (options.y !== undefined ? "response" : ""),
    responseUnit: options.responseUnit ?? "",
    X,
    y,
    ids,
    roles,
    groups,
    groupName: groups ? (options.groupName ?? "group") : null,
    sourceRows: spectra.map((_, i) => i),
    source: {
      format,
      file: parts[0].meta.name,
      files: parts.map((part) => part.meta),
      // Provenance of every row (rows index it through sourceRows): its file, its
      // position there, and how many spectra that file holds.
      spectra: spectra.map((s) => ({ file: s.label, index: s.index, ...s.meta, inFile: s.inFile })),
    },
  });
}

// ------------------------------------------------- stacking and references

function stackDatasets(list, options) {
  if (!Array.isArray(list) || !list.length || !list.every((d) => d instanceof Dataset)) {
    throw new PatworksError("INVALID_OPTION", "stack needs an array of one or more datasets.");
  }
  if (options === null || typeof options !== "object") throw new PatworksError("INVALID_OPTION", "options must be an object.");
  for (const key of Object.keys(options)) {
    if (!["name", "axisName", "groupName"].includes(key)) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of stack; the options are name, axisName, groupName.`);
  }
  checkImportOptions(options);
  const first = list[0];
  for (const other of list.slice(1)) {
    if (!sameAxis(other.axis, first.axis) || other.axisUnit !== first.axisUnit) {
      throw new PatworksError(
        "AXIS_MISMATCH",
        `The spectra of ${other.name} have a different axis (${describeAxis(other.axis, other.axisUnit)}) from those of ${first.name} (${describeAxis(first.axis, first.axisUnit)}). Spectra are not resampled: open files measured on one axis together, and the others on their own.`,
        { dataset: other.name },
      );
    }
    if (other.responseName !== first.responseName || other.responseUnit !== first.responseUnit) {
      throw new PatworksError("RESPONSE_MISMATCH", `${other.name} has the response "${other.responseName}" (${other.responseUnit || "no unit"}), ${first.name} "${first.responseName}" (${first.responseUnit || "no unit"}): stack datasets of one response, or join the reference values afterwards.`);
    }
    if (Boolean(other.groups) !== Boolean(first.groups)) {
      throw new PatworksError("INVALID_OPTION", `${first.groups ? first.name : other.name} has groups and ${first.groups ? other.name : first.name} has none: give all or none of them groups.`);
    }
    if (first.groups && other.groupName !== first.groupName && options.groupName === undefined) {
      throw new PatworksError("GROUP_MISMATCH", `The groups of ${first.name} are called "${first.groupName}", those of ${other.name} "${other.groupName}": are they the same kind of group? Pass { groupName: "..." } to stack them under one name.`);
    }
  }
  const ids = list.flatMap((d) => d.ids);
  const seen = new Map();
  ids.forEach((id, i) => {
    if (seen.has(id)) throw new PatworksError("DUPLICATE_ID", `The id "${id}" is given to two spectra (rows ${seen.get(id) + 1} and ${i + 1} of the stack); give the files different names, or set ids when reading them.`, { id });
    seen.set(id, i);
  });
  const p = first.cols;
  const X = new Float64Array(ids.length * p);
  let offset = 0;
  for (const d of list) {
    X.set(d.X, offset);
    offset += d.X.length;
  }
  // Provenance: each part's records, whole, one after the other; every row
  // points at its own record (its source row moved by the part's offset). A
  // part without records contributes empty ones, so its rows have none.
  const sources = list.map((d) => d.source ?? null);
  const spectra = [];
  const sourceRows = [];
  for (const d of list) {
    const records = Array.isArray(d.source?.spectra) ? d.source.spectra : null;
    const base = spectra.length;
    if (records && d.sourceRows.every((r) => Number.isInteger(r) && r >= 0 && r < records.length)) {
      spectra.push(...records);
      sourceRows.push(...d.sourceRows.map((r) => base + r));
    } else {
      for (let i = 0; i < d.rows; i++) spectra.push(null);
      sourceRows.push(...d.ids.map((_, i) => base + i));
    }
  }
  // Axis names are labels of one axis (the values and unit agree): the first
  // part's is kept unless { axisName } is given; all of them are recorded.
  const axisNames = [...new Set(list.map((d) => d.axisName))];
  return new Dataset({
    name: options.name ?? list.map((d) => d.name).join(" + "),
    axis: first.axis,
    axisName: options.axisName ?? first.axisName,
    axisUnit: first.axisUnit,
    responseName: first.responseName,
    responseUnit: first.responseUnit,
    X,
    y: Float64Array.from(list.flatMap((d) => Array.from(d.y))),
    ids,
    roles: list.flatMap((d) => d.roles),
    groups: first.groups ? list.flatMap((d) => d.groups) : null,
    groupName: first.groups ? (options.groupName ?? first.groupName) : null,
    sourceRows,
    source: {
      format: [...new Set(sources.map((s) => s?.format ?? "dataset"))].join("+"),
      parts: sources,
      files: sources.flatMap((s) => s?.files ?? []),
      axisNames,
      spectra,
    },
  });
}

/** "sample1.jdx" -> "sample1"; a name without an extension stays as it is. */
const fileStem = (name) => name.replace(/(.)\.[^./\\]*$/, "$1");

/** Up to five items, then how many more. */
const someOf = (items, quote = (x) => x) => items.slice(0, 5).map(quote).join(", ") + (items.length > 5 ? `, and ${items.length - 5} more` : "");

function joinReferences(dataset, text, options) {
  if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "withReferences needs a dataset (from fromJCAMP, fromSPC, stack or fromCSV) first.");
  if (typeof text !== "string") {
    throw new PatworksError("NO_TEXT", `withReferences needs the text of a reference table; it was given ${text === undefined ? "undefined (is the file attached, under that exact name?)" : text === null ? "null" : ArrayBuffer.isView(text) || text instanceof ArrayBuffer ? "bytes (is it a table?)" : typeof text}.`);
  }
  if (options === null || typeof options !== "object") throw new PatworksError("INVALID_OPTION", "options must be an object.");
  for (const key of Object.keys(options)) {
    if (!["name", "response", "classes", "group", "delimiter"].includes(key)) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of withReferences; the options are name, response, classes, group, delimiter.`);
  }
  checkImportOptions({ name: options.name });
  for (const key of ["response", "classes", "group"]) {
    if (options[key] !== undefined && (typeof options[key] !== "string" || options[key].trim() === "")) throw new PatworksError("INVALID_OPTION", `${key} must be a column name (a non-empty string).`);
  }
  if (options.delimiter !== undefined && ![",", ";", "\t"].includes(options.delimiter)) throw new PatworksError("INVALID_OPTION", 'delimiter must be ",", ";" or "\\t".');
  const tableName = options.name ?? "the reference table";
  let table;
  try {
    table = readReferenceTable(text, options);
  } catch (error) {
    if (error?.code) throw new PatworksError(error.code, `${options.name ? `${options.name}: ` : ""}${error.message}`, error.details);
    throw new PatworksError("INVALID_CSV", error?.message ?? String(error));
  }
  const rowOf = new Map(table.ids.map((id, r) => [id.normalize("NFC"), r]));
  const n = dataset.rows;
  // Spectra whose ids differ only in Unicode normalisation (NFC and NFD)
  // cannot be told apart by a row with that id: refuse where the table has
  // one. Without such a row they may still match by file name.
  const byKey = new Map();
  for (const id of dataset.ids) {
    const key = String(id).normalize("NFC");
    byKey.set(key, [...(byKey.get(key) ?? []), id]);
  }
  const ambiguous = [...byKey].filter(([key, ids]) => ids.length > 1 && rowOf.has(key));
  if (ambiguous.length) {
    throw new PatworksError(
      "DUPLICATE_ID",
      `${someOf(ambiguous.map(([key, ids]) => `${ids.map((id) => `"${id}"`).join(" and ")} (row "${table.ids[rowOf.get(key)]}")`))}: these spectra have ids that differ only in how their accents are encoded (Unicode normalisation), so a row of ${tableName} with that id could be any of them. Key those rows by file name instead, or give the spectra different titles.`,
      { ids: ambiguous.flatMap(([, ids]) => ids) },
    );
  }
  const match = new Array(n).fill(-1);
  const used = new Set();
  dataset.ids.forEach((id, i) => {
    const r = rowOf.get(String(id).normalize("NFC"));
    if (r !== undefined) {
      match[i] = r;
      used.add(r);
    }
  });
  // By file name: each row's own provenance record (through sourceRows),
  // never its position. Rows without one are not matched by file name.
  const records = Array.isArray(dataset.source?.spectra) ? dataset.source.spectra : null;
  const recordOf = (i) => {
    const r = dataset.sourceRows?.[i];
    const record = records && Number.isInteger(r) && r >= 0 && r < records.length ? records[r] : null;
    return record && typeof record.file === "string" && Number.isInteger(record.inFile) ? record : null;
  };
  const byFileName = [];
  // Each unmatched spectrum alone in its file names the free rows called
  // like its file; a row named by exactly one such spectrum, the only row
  // that spectrum names, is its row.
  const claims = new Map();
  match.forEach((r, i) => {
    const record = recordOf(i);
    if (r >= 0 || !record || record.inFile !== 1) return;
    const rows = new Set([record.file, fileStem(record.file)].map((key) => rowOf.get(key.normalize("NFC"))).filter((row) => row !== undefined && !used.has(row)));
    if (rows.size === 1) {
      const [row] = rows;
      claims.set(row, [...(claims.get(row) ?? []), i]);
    }
  });
  for (const [row, claimants] of claims) {
    if (claimants.length !== 1) continue;
    match[claimants[0]] = row;
    byFileName.push({ spectrum: dataset.ids[claimants[0]], row: table.ids[row] });
  }
  const missingAt = dataset.ids.map((_, i) => i).filter((i) => match[i] < 0);
  if (missingAt.length) {
    const missing = missingAt.map((i) => dataset.ids[i]);
    const notes = [];
    // Ids are titles only when every spectrum read together has a different
    // one: say so when a repeated title turned them into file names, i.e.
    // only for spectra whose id really is their file name (or name#k).
    const titleOf = (i) => (typeof recordOf(i)?.title === "string" ? recordOf(i).title.replace(/\s+/g, " ").trim() : "");
    const fromFileName = (i) => {
      const record = recordOf(i);
      const id = String(dataset.ids[i]);
      return Boolean(record) && (id === record.file || (record.inFile > 1 && id.startsWith(`${record.file}#`)));
    };
    const titles = new Map();
    for (let i = 0; i < n; i++) if (titleOf(i)) titles.set(titleOf(i), [...(titles.get(titleOf(i)) ?? []), i]);
    const repeated = [...titles].filter(([, rows]) => rows.length > 1 && rows.some(fromFileName));
    if (repeated.length && missingAt.some((i) => titleOf(i) && fromFileName(i))) {
      const files = (rows) => {
        const names = rows.map((i) => recordOf(i).file);
        return names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
      };
      notes.push(
        `The ids are file names, not titles, because ${repeated.length > 1 ? "titles repeat" : "a title repeats"}: ${someOf(repeated.map(([title, rows]) => `"${title.length > 60 ? `${title.slice(0, 60)}…` : title}" (${files(rows)})`))}; titles become ids only when every spectrum read together has a different one.`,
      );
    }
    const without = missingAt.filter((i) => !recordOf(i));
    const hint = without.length
      ? `A row's id must be the spectrum's id. Matching by file name is not available for ${without.length === missing.length ? "them" : someOf(without.map((i) => dataset.ids[i]))}: the dataset does not record which file ${without.length > 1 ? "they" : "it"} came from.`
      : "A row's id must be the spectrum's id (its title, or its file name, with #k for the k-th spectrum of a file), or, for a file with one spectrum, the file name with or without its extension.";
    throw new PatworksError(
      "MISSING_REFERENCE",
      `${missing.length} spectr${missing.length > 1 ? "a have" : "um has"} no row in ${tableName}: ${someOf(missing)}. ${[...notes, hint].join(" ")}`,
      { ids: missing, note: notes.join(" "), byFileName: without.length === 0 },
    );
  }
  const matched = new Set(match);
  if (matched.size !== n) throw new PatworksError("INTERNAL", "withReferences gave one reference row to two spectra; please report this.");
  const ignored = table.ids.filter((_, r) => !matched.has(r));
  return new Dataset({
    ...dataset,
    responseName: table.responseName,
    responseUnit: table.responseUnit,
    y: Float64Array.from(match, (r) => table.y[r]),
    roles: table.roles ? match.map((r) => table.roles[r]) : dataset.roles,
    groups: table.groups ? match.map((r) => table.groups[r]) : dataset.groups,
    groupName: table.groups ? table.groupName : dataset.groupName,
    // A class column of the table gives the class labels (as fromCSV reads them), or says why it cannot.
    ...(table.className !== undefined
      ? { classes: table.classes ? match.map((r) => table.classes[r]) : null, className: table.className, classProblem: table.classProblem ?? null }
      : {}),
    source: {
      ...dataset.source,
      references: {
        file: options.name ?? null,
        delimiter: table.delimiter,
        decimalMark: table.decimalMark,
        rows: table.ids.length,
        lines: match.map((r) => table.lines[r]),
        byFileName,
        ignored,
      },
    },
  });
}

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
      throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${name} (${allowed.length ? allowed.join(", ") : "it takes none"}).${hint}`);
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
  // Steps reach the engine as JSON, where NaN and ±Infinity become null,
  // which the engine reads as "not given": refuse them rather than let an
  // option silently take its default.
  const nonFinite = (value, path) => {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new PatworksError("INVALID_OPTION", `Option ${path} of ${name} is ${value}; step options must be finite numbers (JSON cannot carry ${value}, so it would silently become the default).`);
    }
    if (Array.isArray(value)) value.forEach((v, i) => nonFinite(v, `${path}[${i}]`));
    else if (ArrayBuffer.isView(value)) Array.from(value).forEach((v, i) => nonFinite(v, `${path}[${i}]`));
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) nonFinite(v, `${path}.${k}`);
  };
  for (const [key, value] of Object.entries(options)) nonFinite(value, key);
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
/** Asymmetric least squares baseline (Eilers & Boelens 2005): { lambda = 1e4, asymmetry = 0.01, maxIterations = 100 }. Each spectrum on its own. */
export const asls = named("AsLS");
/** Asymmetrically reweighted penalised least squares baseline (Baek et al. 2015): { lambda = 1e4, tolerance = 0.01, maxIterations = 100 }. */
export const arpls = named("ArPLS");
/** Adaptive iteratively reweighted penalised least squares baseline (Zhang et al. 2010): { lambda = 1e4, maxIterations = 100 }. */
export const airpls = named("AirPLS");
/** Whittaker smoother (Eilers 2003): { lambda = 1e4 | "gcv" | "cv", lambdaGrid, lambdaScope: "spectrum" | "calibration", weights }. A calibration-scope lambda is learned from the training rows. */
export const whittaker = named("WhittakerFilter");
/** Extended multiplicative scatter correction: { order = 2, method: "mean" | "median", reference, interferences, weights, interferentSamples, numInterferentComponents }. Learns its reference from the calibration rows. */
export const emsc = named("EMSC");
/** Robust normal variate: { percentile = 25, epsilon = 1e-10 }. */
export const rnv = named("RNV");
/** Subtract each spectrum's lower convex hull (rubber band). */
export const rubberband = named("RubberbandBaseline");
/** Hampel spike filter: { window = 7 (odd), threshold = 3, minDeviation = 0 }. */
export const hampel = named("HampelFilter");
/** Divide each spectrum by its mean or area over a band: { start, end } (axis units, inclusive; or 0-based indices, end exclusive, with positionUnits: "index"), aggregation: "mean" | "area", baselineCorrection. */
export const bandNormalize = named("BandNormalizer");
/** Divide each spectrum by its value at one point: { point } (axis value, or 0-based index with positionUnits: "index"). */
export const peakNormalize = named("PeakNormalizer");

// ================================================== scalers, row normalisers, fixed baselines (wave 7)
//
// patworks.preprocessing: MinMaxScaler, VastScaler, PoissonScaler,
// BlockScaler, FeatureModeScaler, PQN, SubsetSNV, CenteredVectorNormalizer,
// ConstantBaseline and ReferenceBaseline as pipeline steps (the scalers that
// learn column statistics, and PQN without a given reference, are refitted
// inside every training fold of crossValidate); normalizationReport;
// GroupCenter and FittedImputer as fitted objects of their own (they need
// each row's group, or accept missing values). Variable indices are 0-based.

/** Each variable to [low, high] from its calibration minimum and maximum: { featureRange: [0, 1], clip: false }. Learns from the calibration rows. */
export const minMaxScale = named("MinMaxScaler");
/**
 * Column centring and scaling by a declared statistic: { center: "median" | "mean" | "none",
 * scaling: "none" | "sample-std" | "mad" | "iqr" | "range" | "maxabs" | "rms" | "level" | "vast" | "log-decay",
 * decayConstant: 0.3 }. Learns from the calibration rows; a zero scale divides by 1.
 */
export const vastScale = named("VastScaler");
/** Poisson scaling, divide by sqrt(|mean| + offset): { offsetPercent: 3, dimension: "variables" | "samples" }. Learns from the calibration rows. */
export const poissonScale = named("PoissonScaler");
/** Equal total variance per block of variables: { variableGroups: one label per variable (default one block), withMean: true }. Learns from the calibration rows. */
export const blockScale = named("BlockScaler");
/**
 * Scale and centre unfolded multiway data along one mode: { featureShape (default [variables]),
 * mode: 1 (1-based dimension of featureShape), center: "mean" | "median" | "none", scaling: "none" | "rms" | "sample-std" | "poisson" }.
 * A row is unfolded column-major (MATLAB's reshape). Learns from the calibration rows unless scaling is "none".
 */
export const featureModeScale = named("FeatureModeScaler");
/**
 * Probabilistic quotient normalisation: { initialNormalization: "l1" | "none", variables (0-based indices or a mask),
 * reference (a spectrum; default the median of the calibration rows), relativeTolerance }. Learns from the calibration rows unless given a reference.
 */
export const pqn = named("PQN");
/** SNV on selected variables (sample standard deviation): { variables, zeroScale: "error" | "zero" }. Each spectrum on its own. */
export const subsetSNV = named("SubsetSNV");
/** Centre on the selected variables' mean, then unit length on them: { variables, zeroScale: "error" | "zero" }. */
export const centeredVectorNormalize = named("CenteredVectorNormalizer");
/** Subtract each spectrum's mean over an interval: { start, end } (axis values, inclusive; or 0-based indices, inclusive, with positionUnits: "index"; default the first two variables). */
export const constantBaseline = named("ConstantBaseline");
/**
 * Subtract a reference spectrum: { reference, scaleReference: false, start, end, positionUnits, axis }; with scaleReference
 * the reference is first scaled to each spectrum by least squares over start..end (axis values inclusive, or 0-based index start and exclusive end, -1 = to the end).
 */
export const referenceBaseline = named("ReferenceBaseline");

// The fitting code of these steps is in the extras module only (it would
// grow the start module by about 35 kB): a pipeline or crossValidate with
// one of them loads the extras module first, as with the selector steps.
const SCALER_OPS = ["MinMaxScaler", "VastScaler", "PoissonScaler", "BlockScaler", "FeatureModeScaler", "PQN", "SubsetSNV", "CenteredVectorNormalizer", "ConstantBaseline", "ReferenceBaseline"];

/** Whether a list of steps holds one of the scaler steps above. */
function hasScalerSteps(steps) {
  return steps.some((s) => SCALER_OPS.some((name) => name.toLowerCase() === String(s?.op ?? "").replace(/^patworks\.preprocessing\./, "").toLowerCase()));
}

/** Whether fitting `steps` needs the extras module (selector or scaler steps). */
function runsInExtras(steps) {
  return hasSelectorSteps(steps) || hasScalerSteps(steps);
}

const SCALER_CODES = {
  "patworks:preprocessing:NormalizationMethod": "INVALID_STEP",
  "patworks:preprocessing:NormalizationAxis": "AXIS_MISMATCH",
  "patworks:preprocessing:NormalizationLimits": "INVALID_OPTION",
  "patworks:preprocessing:NormalizationIDs": "INVALID_OPTION",
  "patworks:preprocessing:NormalizationStep": "INVALID_OPTION",
  "patworks:preprocessing:InvalidOption": "INVALID_OPTION",
  "patworks:preprocessing:MissingGroupLabels": "MISSING_GROUPS",
  "patworks:preprocessing:UnseenGroup": "UNSEEN_GROUP",
  "patworks:preprocessing:GroupLabelType": "INVALID_LABELS",
  "patworks:classification:InvalidLabels": "INVALID_LABELS",
  "patworks:preprocessing:InvalidMissingData": "NON_FINITE",
  "patworks:preprocessing:AllMissingColumn": "ALL_MISSING",
  "patworks:preprocessing:AllMissingRow": "ALL_MISSING",
  "patworks:preprocessing:InvalidAxis": "INVALID_AXIS",
  "patworks:estimator:FeatureMismatch": "AXIS_MISMATCH",
  "patworks:arguments:Size": "SHAPE_MISMATCH",
};

/** An engine error of this section, typed by its PATworks id (kept in details.id). */
function scalerError(error, fallback, dataset) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) {
    const trapped = typeof WebAssembly !== "undefined" && error instanceof WebAssembly.RuntimeError;
    return new PatworksError(trapped ? "ENGINE_FAILED" : fallback, trapped ? `The WebAssembly engine failed (${message}); reload to start it afresh.` : message);
  }
  if (!SCALER_CODES[id] && dataset && /patworks:preprocessing:/.test(id)) return preprocessError(error, dataset);
  return new PatworksError(SCALER_CODES[id] ?? (id.startsWith("MATLAB:validators:") ? "INVALID_OPTION" : fallback), message, { id });
}

/**
 * Options of a fitted-object factory, resolved: camelCase names (MATLAB's
 * capitalisation works too), each a value of `choices[name]` (text) or of
 * the type of its default; every default filled in.
 */
function scalerOptions(factory, options, defaults, choices) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `Options of ${factory} must be an object.`);
  }
  const resolved = { ...defaults };
  for (const [key, value] of Object.entries(options)) {
    const name = Object.keys(defaults).find((k) => k.toLowerCase() === key.toLowerCase());
    if (!name) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${factory} (${Object.keys(defaults).join(", ")}).`);
    if (value !== undefined) resolved[name] = value;
  }
  for (const [name, value] of Object.entries(resolved)) {
    if (choices[name] && !choices[name].includes(value)) {
      throw new PatworksError("INVALID_OPTION", `${name} of ${factory} must be ${choices[name].map((c) => JSON.stringify(c)).join(" or ")}; got ${shown(value)}.`);
    }
    if (typeof defaults[name] === "boolean" && typeof value !== "boolean") {
      throw new PatworksError("INVALID_OPTION", `${name} of ${factory} must be true or false; got ${shown(value)}.`);
    }
    if (typeof defaults[name] === "number" && !(typeof value === "number" && Number.isFinite(value))) {
      throw new PatworksError("INVALID_OPTION", `${name} of ${factory} must be a finite number; got ${shown(value)}.`);
    }
  }
  return Object.freeze(resolved);
}

/** The preprocessing steps of a list, a single step, a pipeline template or a fitted pipeline. */
function normalizerSteps(source) {
  // Fitted objects other than the fitted sources below (ensembles, SBC and
  // di-PLS, multi-block, conformal, bias-corrected and transfer models, a
  // pw.fitStep step) carry no calibration digest: refused, typed.
  const name = source?.constructor?.name ?? "";
  if (!Array.isArray(source) && /^Fitted/.test(name) && !fittedSource(source)) {
    throw new PatworksError(
      "UNSUPPORTED_MODEL",
      `normalizationReport takes steps, a pipeline template, or a fitted pipeline (regression, classifier, mixture, neighbour or wave-7 regressor) or fitSteps; not ${source.modelType ?? name}.`,
    );
  }
  const steps = Array.isArray(source) ? source : source?.steps ? Array.from(source.steps) : source?.op ? [source] : null;
  if (!steps) throw new PatworksError("INVALID_OPTION", "normalizationReport needs preprocessing steps: a step (pw.pqn()), a list of steps, or a pipeline.");
  const pre = steps.length && isAnyModel(steps[steps.length - 1]) ? steps.slice(0, -1) : steps;
  if (!pre.length || pre.some((s) => !s || typeof s.op !== "string" || isAnyModel(s))) {
    throw new PatworksError("INVALID_OPTION", "normalizationReport needs at least one preprocessing step, and no model before the last step.");
  }
  // Selectors, orthogonal filters and the smoothers section's steps are chain items the report does not run.
  const chained = pre.find((s) => hasSelectorSteps([s]));
  if (chained) {
    throw new PatworksError(
      "INVALID_OPTION",
      `normalizationReport takes plain preprocessing steps; ${smootherOp(chained) ?? chained.op} (a selector, orthogonal filter or a baseline/smoother of pw.fitStep) is not one: report the steps before it.`,
    );
  }
  return pre;
}

/** A fitted source of a report (its steps were fitted on its calibration rows), or null. */
function fittedSource(source) {
  // Every fitted class below records the digest of its raw calibration spectra (calibrationDigests).
  return source instanceof FittedPipeline ||
    source instanceof FittedClassifier ||
    source instanceof FittedNativeClassifier ||
    source instanceof FittedMixturePipeline ||
    source instanceof FittedNeighborRegression ||
    source instanceof FittedRegressor ||
    source instanceof FittedSteps
    ? source
    : null;
}

/**
 * Data reported through a fitted source must be on the axis it was fitted on,
 * as its own predict/transform require: even row-wise steps depend on that
 * axis (selectRange's kept columns, bandNormalize in axis units).
 */
function requireFittedAxis(fitted, dataset, what) {
  if (dataset.cols !== fitted.axis.length) {
    throw new PatworksError("AXIS_MISMATCH", `The steps were fitted on ${fitted.axis.length} variables; ${what} have ${dataset.cols}.`, { id: "patworks:estimator:FeatureMismatch" });
  }
  if (!sameAxis(dataset.axis, fitted.axis)) {
    throw new PatworksError("AXIS_MISMATCH", `The steps were fitted on ${describeAxis(fitted.axis, fitted.axisUnit)}; ${what} have ${describeAxis(dataset.axis, dataset.axisUnit)}.`);
  }
}

/**
 * A 128-bit digest of a matrix's numbers (MurmurHash3 x86_128 over the
 * 32-bit words of their float64 bits), kept by every fitted source for its
 * raw calibration spectra so that a later `fitOn` can be compared with them
 * without a second copy. Any array of numbers (a Float64Array, a
 * Float32Array, a plain Array) gives the digest of the same numbers as
 * float64, and -0 counts as 0 (a JSON round trip writes it as 0). NaN does
 * not reach it (fitOn's finiteness is checked first). Not cryptographic: it
 * guards against passing other rows by mistake.
 */
function spectraDigest(X) {
  let values = X instanceof Float64Array ? X : Float64Array.from(X);
  for (let k = 0; k < values.length; k++) {
    if (values[k] === 0 && Object.is(values[k], -0)) {
      values = Float64Array.from(values, (v) => (v === 0 ? 0 : v));
      break;
    }
  }
  const words = new Uint32Array(values.buffer, values.byteOffset, values.length * 2);
  const [c1, c2, c3, c4] = [0x239b961b, 0xab0e9789, 0x38b34ae5, 0xa1e38b93];
  const rotl = (x, r) => (x << r) | (x >>> (32 - r));
  const fmix = (h) => {
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
  };
  let [h1, h2, h3, h4] = [0, 0, 0, 0];
  const blocks = words.length - (words.length % 4);
  for (let k = 0; k < blocks; k += 4) {
    h1 ^= Math.imul(rotl(Math.imul(words[k], c1), 15), c2);
    h1 = (Math.imul(rotl(h1, 19) + h2, 5) + 0x561ccd1b) | 0;
    h2 ^= Math.imul(rotl(Math.imul(words[k + 1], c2), 16), c3);
    h2 = (Math.imul(rotl(h2, 17) + h3, 5) + 0x0bcaa747) | 0;
    h3 ^= Math.imul(rotl(Math.imul(words[k + 2], c3), 17), c4);
    h3 = (Math.imul(rotl(h3, 15) + h4, 5) + 0x96cd1c35) | 0;
    h4 ^= Math.imul(rotl(Math.imul(words[k + 3], c4), 18), c1);
    h4 = (Math.imul(rotl(h4, 13) + h1, 5) + 0x32ac3b17) | 0;
  }
  // A tail of one double (two words).
  if (blocks < words.length) {
    h2 ^= Math.imul(rotl(Math.imul(words[blocks + 1], c2), 16), c3);
    h1 ^= Math.imul(rotl(Math.imul(words[blocks], c1), 15), c2);
  }
  const bytes = (words.length * 4) | 0;
  [h1, h2, h3, h4] = [h1 ^ bytes, h2 ^ bytes, h3 ^ bytes, h4 ^ bytes];
  h1 = (h1 + h2 + h3 + h4) | 0;
  [h2, h3, h4] = [(h2 + h1) | 0, (h3 + h1) | 0, (h4 + h1) | 0];
  [h1, h2, h3, h4] = [fmix(h1), fmix(h2), fmix(h3), fmix(h4)];
  h1 = (h1 + h2 + h3 + h4) | 0;
  [h2, h3, h4] = [(h2 + h1) | 0, (h3 + h1) | 0, (h4 + h1) | 0];
  return [h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, "0")).join("");
}

/** The digest of the raw calibration spectra of each fitted source (spectraDigest). */
const calibrationDigests = new WeakMap();

/** A disposed fitted source is refused, as its own predict and transform refuse it. */
function requireLiveSource(fitted) {
  if (fitted instanceof FittedSteps ? fitted.disposed : !fitted.model) {
    throw new PatworksError("STALE_HANDLE", fitted instanceof FittedSteps ? "These fitted steps were disposed." : "This fitted pipeline was disposed.");
  }
}

/**
 * A fitted pipeline, classifier or fitSteps reported through steps that
 * learn from the calibration rows: the report refits them, so `fitOn` must
 * be those rows, unchanged. Checked by their ids and axis, their finiteness,
 * and their raw spectra: the digest of `fitOn.X` must equal the one the
 * fitted source took of its calibration spectra (any changed bit changes
 * it). Comparing transformed values would not do: MSC and EMSC map a row
 * scaled by -1 or a power of two to the same output. Refitting on the same
 * spectra gives the fitted state, as fitting is deterministic.
 */
async function requireCalibrationRows(fitted, fitOn, learned) {
  const what = fitted instanceof FittedSteps ? "These fitted steps were" : "This pipeline was";
  const rows = `${fitted.trainIds.length} rows: ${fitted.trainIds.slice(0, 3).join(", ")}${fitted.trainIds.length > 3 ? ", ..." : ""}`;
  if (!fitOn) {
    throw new PatworksError(
      "INVALID_OPTION",
      `${what} fitted on its calibration rows (${rows}), and ${learned} learns from them: pass those rows as options.fitOn (without it the steps would be refitted on the scans).`,
    );
  }
  checkDataset(fitOn, "fitOn");
  const same = fitOn.rows === fitted.trainIds.length && fitOn.ids.every((id, i) => id === fitted.trainIds[i]) && sameAxis(fitOn.axis, fitted.axis);
  if (!same) {
    throw new PatworksError("INVALID_OPTION", `options.fitOn must be the rows the steps were fitted on (${rows}, in that order, on the same axis).`);
  }
  requireFiniteSpectra(fitOn, "fitOn");
  if (spectraDigest(fitOn.X) !== calibrationDigests.get(fitted)) {
    throw new PatworksError("INVALID_OPTION", `options.fitOn has the ids of the rows the steps were fitted on (${rows}) but other values.`);
  }
}

/**
 * patworks.preprocessing.normalizationReport: what a row normaliser did to
 * each scan, without stopping at the first bad one.
 *
 *   const report = await pw.normalizationReport([pw.snv()], newScans, { fitOn: calibration });
 *   report.scans;  // [{ originalRow, scanId, bandSet, rawDivisor, divisor, action, needsReview, reason }]
 *
 * `source`: a step, a list of steps, a pipeline template, or a fitted
 * pipeline or fitSteps (their preprocessing steps); `options.step`: the
 * 0-based position of the normaliser among them (PATworks' 1-based `Step`),
 * needed when there are several; the steps are fitted on `options.fitOn`
 * and the scans carried through the steps before it. Unfitted steps default
 * to the scans' finite rows. A fitted source whose steps up to `step` learn
 * from the calibration rows (pqn, msc, the column scalers) needs `fitOn`:
 * those rows, unchanged (ids, order, axis and raw spectra checked), so that
 * the report uses the fitted state; with row-wise steps only, it is not
 * needed. A disposed fitted source is refused (STALE_HANDLE). The scans (and `fitOn`) of a
 * fitted source must be on its axis (AXIS_MISMATCH otherwise). Normalisers: vectorNormalize,
 * rangeNormalize, snv, rnv, msc, emsc, bandNormalize, peakNormalize, subsetSNV,
 * centeredVectorNormalize, pqn and poissonScale({ dimension: "samples" }).
 * `scanIds` (default the dataset's ids), `absDivisorLimits: [low, high]`
 * (|divisor| outside is flagged; default [0, Infinity]). Scans with NaN or
 * infinite values are rejected and the others reported. Returns { method,
 * step, scans, bandSets: [{ bandSet, indices, columns, coordinates, weights }],
 * xAxisUnits, absDivisorLimits, transformed (a dataset: the normalised scans,
 * NaN where rejected) }.
 */
export function normalizationReport(...args) {
  const run = async (source, dataset, options = {}) => {
    const steps = normalizerSteps(source);
    checkDataset(dataset, "normalizationReport");
    onlyOptions("normalizationReport()", options ?? {}, ["step", "fitOn", "scanIds", "absDivisorLimits"]);
    const { step = steps.length === 1 ? 0 : undefined, scanIds = dataset.ids, absDivisorLimits = [0, Infinity] } = options;
    // Default: fitted on the scans' own finite rows (row-wise steps learn nothing from them).
    if (!Number.isInteger(step) || step < 0 || step >= steps.length) {
      throw new PatworksError("INVALID_OPTION", `step must name the normaliser by its 0-based position among the ${steps.length} steps (0 to ${steps.length - 1}); got ${shown(step)}.`, {
        id: "patworks:preprocessing:NormalizationStep",
      });
    }
    // A fitted source: the steps up to `step` that learn from the
    // calibration rows are refitted on fitOn, which must be those rows.
    const fitted = fittedSource(source);
    if (fitted) {
      requireLiveSource(fitted);
      requireFittedAxis(fitted, dataset, "these scans");
      let rowwise;
      try {
        rowwise = Array.from(engine.rowwiseSteps(engineSteps(steps.slice(0, step + 1))));
      } catch (error) {
        throw scalerError(error, "INVALID_STEP", dataset);
      }
      const k = rowwise.findIndex((r) => !r);
      if (k >= 0) await requireCalibrationRows(fitted, options.fitOn, `step ${k} (${steps[k].op})`);
      else if (options.fitOn !== undefined) {
        checkDataset(options.fitOn, "fitOn");
        requireFittedAxis(fitted, options.fitOn, "the rows of options.fitOn");
      }
    }
    const finiteRows = [];
    for (let i = 0; i < dataset.rows; i++) if (dataset.X.subarray(i * dataset.cols, (i + 1) * dataset.cols).every(Number.isFinite)) finiteRows.push(i);
    const fitOn = options.fitOn ?? (finiteRows.length ? dataset.take(finiteRows) : dataset);
    checkDataset(fitOn, "fitOn");
    if (fitOn.cols !== dataset.cols) {
      throw new PatworksError("AXIS_MISMATCH", `The steps are fitted on ${fitOn.cols} variables; these scans have ${dataset.cols}.`, { id: "patworks:estimator:FeatureMismatch" });
    }
    requireFiniteSpectra(fitOn, "fitOn");
    const ids = typeof scanIds === "string" ? [scanIds] : Array.from(scanIds ?? []);
    if (ids.length !== dataset.rows) {
      throw new PatworksError("INVALID_OPTION", `Provide one scan identifier per input row: ${ids.length} for ${dataset.rows} rows.`, { id: "patworks:preprocessing:NormalizationIDs" });
    }
    const limits = Array.from(absDivisorLimits ?? []);
    if (limits.length !== 2 || limits.some((v) => typeof v !== "number") || !Number.isFinite(limits[0]) || Number.isNaN(limits[1]) || limits[0] < 0 || limits[0] > limits[1]) {
      throw new PatworksError("INVALID_OPTION", "Use increasing absolute divisor limits [low, high] (low finite, at least 0; high may be Infinity).", {
        id: "patworks:preprocessing:NormalizationLimits",
      });
    }
    let handle;
    try {
      handle = xengine().NormalizationReport.compute(
        engineSteps(steps),
        fitOn.X,
        fitOn.rows,
        Float64Array.from(fitOn.axis),
        dataset.X,
        dataset.rows,
        dataset.cols,
        Float64Array.from(dataset.axis),
        step,
        limits[0],
        limits[1],
      );
    } catch (error) {
      throw scalerError(error, "REPORT_FAILED", dataset);
    }
    try {
      const details = JSON.parse(handle.details());
      const raw = Float64Array.from(handle.rawDivisor);
      const divisor = Float64Array.from(handle.divisor);
      const sets = Array.from(handle.bandSet);
      const amplitude = Float64Array.from(handle.amplitude);
      const spread = Float64Array.from(handle.scaledSpread);
      const engineAxis = Float64Array.from(handle.axis);
      const columns = details.inputColumns;
      const axis = engineAxis.length === columns.length ? engineAxis : Float64Array.from(columns, (j) => dataset.axis[j]);
      const scans = ids.map((scanId, i) => ({
        originalRow: i,
        scanId,
        bandSet: sets[i],
        rawDivisor: raw[i],
        divisor: divisor[i],
        action: details.action[i],
        needsReview: details.reason[i] !== "",
        reason: details.reason[i],
        ...(amplitude.length ? { amplitude: amplitude[i], scaledSpread: spread[i] } : {}),
      }));
      const bandSets = details.bandSets.map((set, k) => ({
        bandSet: k + 1,
        indices: set.indices,
        columns: set.indices.map((j) => columns[j]),
        coordinates: Float64Array.from(set.indices, (j) => axis[j]),
        weights: set.weights ? Float64Array.from(set.weights) : null,
      }));
      const transformed = new Dataset({ ...dataset, axis: Float64Array.from(axis), X: Float64Array.from(handle.transformed) });
      return {
        method: details.method,
        step,
        scans,
        bandSets,
        xAxisUnits: dataset.axisUnit ?? "",
        absDivisorLimits: limits,
        transformed,
      };
    } finally {
      handle.free();
    }
  };
  return viaExtras(run, null, args);
}

// ---- fitted preprocessing steps

class FittedSteps {
  #handle;

  constructor(steps, handle, dataset, prepared) {
    this.#handle = handle;
    this.steps = Object.freeze(steps.slice());
    this.axis = Float64Array.from(dataset.axis);
    this.axisUnit = dataset.axisUnit;
    this.trainIds = dataset.ids.slice();
    this.outputAxis = Float64Array.from(prepared.axis);
    this.kept = prepared.kept ? prepared.kept.slice() : null;
    this.transformed = new Dataset({ ...dataset, axis: Float64Array.from(prepared.axis), X: Float64Array.from(prepared.X) });
    calibrationDigests.set(this, spectraDigest(dataset.X));
  }

  /** Whether dispose() was called (transform then refuses, STALE_HANDLE). */
  get disposed() {
    return !this.#handle;
  }

  /** Apply the fitted steps to other spectra on the same axis: a dataset on the steps' output axis. */
  async transform(dataset) {
    if (!this.#handle) throw new PatworksError("STALE_HANDLE", "These fitted steps were disposed.");
    checkDataset(dataset, "transform()");
    if (!sameAxis(dataset.axis, this.axis)) {
      throw new PatworksError("AXIS_MISMATCH", `The steps were fitted on ${describeAxis(this.axis, this.axisUnit)}; these data have ${describeAxis(dataset.axis, dataset.axisUnit)}.`);
    }
    requireFinite(dataset);
    try {
      return new Dataset({ ...dataset, axis: Float64Array.from(this.outputAxis), X: Float64Array.from(this.#handle.transform(dataset.X, dataset.rows)) });
    } catch (error) {
      throw preprocessError(error, dataset);
    }
  }

  /** The steps with every option resolved and the calibration rows' ids, for a recipe. */
  describe() {
    return { steps: resolveSteps(this.steps), trainIds: this.trainIds.slice() };
  }

  dispose() {
    this.#handle?.free();
    this.#handle = null;
  }
}

/**
 * Fit preprocessing steps (any, the scalers above included) on the rows of
 * `dataset` and keep them, to apply to other spectra later, as PATworks'
 * fit and transform of a transformer:
 *
 *   const scaler = await pw.fitSteps([pw.minMaxScale()], calibration);
 *   const scaled = await scaler.transform(newSpectra);   // calibration minima and maxima
 *
 * `fitted.transformed` holds the calibration rows transformed. Steps that
 * need reference values (the PLS selectors) belong in a pipeline.
 */
export function fitSteps(...args) {
  const run = async (steps, dataset) => {
    if (!Array.isArray(steps) || !steps.length || steps.some((s) => !s || typeof s.op !== "string" || isAnyModel(s))) {
      throw new PatworksError("INVALID_OPTION", "fitSteps needs a list of preprocessing steps (pw.snv(), pw.minMaxScale(), ...), without a model.");
    }
    refuseAugmenters(steps, "fitSteps()");
    // Selectors and orthogonal filters learn from reference values (pipelines); the smoothers have pw.fitStep.
    const chained = steps.find((s) => hasSelectorSteps([s]));
    if (chained) {
      const op = smootherOp(chained);
      throw new PatworksError(
        "INVALID_OPTION",
        op ? `fitSteps takes plain preprocessing steps; fit ${op} with await pw.fitStep(step, dataset), or use it in a pipeline.` : `fitSteps takes steps that do not need reference values; ${chained.op} does (or needs the extras module's chain): use a pipeline.`,
      );
    }
    checkDataset(dataset, "fitSteps");
    requireFinite(dataset);
    const prepared = fitPreprocessing(steps, dataset);
    return new FittedSteps(steps, prepared.handle, dataset, prepared);
  };
  return Array.isArray(args[0]) && runsInExtras(args[0]) ? viaExtras(run, null, args) : run(...args);
}

// ---- GroupCenter

const GROUP_CENTER_DEFAULTS = { mode: "within", pooledScale: false, unseenGroup: "error" };
const GROUP_CENTER_CHOICES = { mode: ["within", "centroid"], unseenGroup: ["error", "centroid"] };

/** The group labels of a call: `groups` given, else the dataset's own. */
function groupLabels(dataset, groups, what) {
  const labels = groups ?? dataset.groups;
  if (labels === null || labels === undefined) return null;
  const list = Array.from(labels);
  if (list.length !== dataset.rows || !(list.every((g) => typeof g === "string" && g !== "") || list.every((g) => typeof g === "number" && Number.isFinite(g)))) {
    throw new PatworksError("INVALID_LABELS", `${what}: groups must hold one finite number or nonempty name per row (${dataset.rows}), all of one kind.`, {
      id: "patworks:classification:InvalidLabels",
    });
  }
  return list;
}

class GroupCenterTemplate {
  constructor(options) {
    this.options = scalerOptions("groupCenter()", options, GROUP_CENTER_DEFAULTS, GROUP_CENTER_CHOICES);
    Object.freeze(this);
  }

  /** The method and its resolved options, as a recipe records them. */
  describe() {
    return { op: "GroupCenter", version: 1, ...this.options };
  }

  /**
   * Learn each group's mean (and the pooled scale) from the rows of
   * `dataset`; `groups`: one label per row (default dataset.groups).
   */
  fit(...args) {
    const run = async function (dataset, { groups } = {}) {
      checkDataset(dataset, "groupCenter().fit");
      const labels = groupLabels(dataset, groups, "groupCenter().fit");
      if (!labels) {
        throw new PatworksError("MISSING_GROUPS", "groupCenter().fit needs one group per row: a dataset with groups, or { groups }.", { id: "patworks:preprocessing:MissingGroupLabels" });
      }
      requireFiniteSpectra(dataset, "groupCenter().fit");
      let handle;
      try {
        handle = xengine().GroupCenterModel.fit(JSON.stringify(this.options), dataset.X, dataset.rows, dataset.cols, JSON.stringify(labels));
      } catch (error) {
        throw scalerError(error, "FIT_FAILED");
      }
      return new FittedGroupCenter(this, handle, dataset);
    };
    return viaExtras(run, this, args);
  }
}

class FittedGroupCenter {
  #handle;

  constructor(template, handle, dataset) {
    this.#handle = handle;
    this.options = template.options;
    this.axis = Float64Array.from(dataset.axis);
    this.axisUnit = dataset.axisUnit;
    this.trainIds = dataset.ids.slice();
    this.groupNames = JSON.parse(handle.groupNames);
    this.groupCounts = Array.from(handle.groupCounts);
    this.groupMeans = Float64Array.from(handle.groupMeans);
    this.centroid = Float64Array.from(handle.centroid);
    this.scale = Float64Array.from(handle.scale);
  }

  #live() {
    if (!this.#handle) throw new PatworksError("STALE_HANDLE", "This fitted GroupCenter was disposed.");
    return this.#handle;
  }

  #apply(dataset, groups, inverse) {
    const handle = this.#live();
    const what = inverse ? "inverseTransform()" : "transform()";
    checkDataset(dataset, what);
    if (!sameAxis(dataset.axis, this.axis)) {
      throw new PatworksError("AXIS_MISMATCH", `GroupCenter was fitted on ${describeAxis(this.axis, this.axisUnit)}; these data have ${describeAxis(dataset.axis, dataset.axisUnit)}.`);
    }
    requireFiniteSpectra(dataset, what);
    const labels = this.options.mode === "within" ? groupLabels(dataset, groups, what) : null;
    try {
      const run = inverse ? handle.inverseTransform.bind(handle) : handle.transform.bind(handle);
      return new Dataset({ ...dataset, X: Float64Array.from(run(dataset.X, dataset.rows, labels ? JSON.stringify(labels) : "")) });
    } catch (error) {
      throw scalerError(error, "TRANSFORM_FAILED");
    }
  }

  /** Each row minus its group's calibration mean (or the centroid), divided by the scale: a dataset. `groups` default dataset.groups. */
  async transform(dataset, { groups } = {}) {
    return this.#apply(dataset, groups, false);
  }

  /** Undo transform(). */
  async inverseTransform(dataset, { groups } = {}) {
    return this.#apply(dataset, groups, true);
  }

  /** For a recipe: the options and the calibration rows' ids and groups. */
  describe() {
    return { op: "GroupCenter", version: 1, ...this.options, trainIds: this.trainIds.slice(), groupNames: this.groupNames.slice() };
  }

  dispose() {
    this.#handle?.free();
    this.#handle = null;
  }
}

/**
 * GroupCenter (patworks.preprocessing.GroupCenter): each sample minus the
 * calibration mean of its group (batch, instrument), or with mode
 * "centroid" minus the centroid of the group means; pooledScale divides by
 * the pooled within-group standard deviation; unseenGroup "centroid" lets a
 * group absent from calibration use the centroid. Groups are given
 * explicitly, as dataset.groups or { groups }, at fit and at transform.
 */
export const groupCenter = (options = {}) => new GroupCenterTemplate(options);

// ---- FittedImputer

const IMPUTER_DEFAULTS = { strategy: "mean", allMissing: "error", fillValue: 0 };
const IMPUTER_CHOICES = { strategy: ["mean", "median", "constant", "interpolate"], allMissing: ["error", "constant"] };

class ImputerTemplate {
  constructor(options) {
    this.options = scalerOptions("fittedImputer()", options, IMPUTER_DEFAULTS, IMPUTER_CHOICES);
    Object.freeze(this);
  }

  describe() {
    return { op: "FittedImputer", version: 1, ...this.options };
  }

  /** Learn the fill values from the rows of `dataset` (NaN = missing; infinite values are refused). */
  fit(...args) {
    const run = async function (dataset) {
      checkDataset(dataset, "fittedImputer().fit");
      let handle;
      try {
        handle = xengine().ImputerModel.fit(JSON.stringify(this.options), dataset.X, dataset.rows, dataset.cols, Float64Array.from(dataset.axis));
      } catch (error) {
        throw scalerError(error, "FIT_FAILED");
      }
      return new FittedImputerModel(this, handle, dataset);
    };
    return viaExtras(run, this, args);
  }
}

class FittedImputerModel {
  #handle;

  constructor(template, handle, dataset) {
    this.#handle = handle;
    this.options = template.options;
    this.axis = Float64Array.from(dataset.axis);
    this.axisUnit = dataset.axisUnit;
    this.trainIds = dataset.ids.slice();
    this.statistics = Float64Array.from(handle.statistics);
    this.missingCounts = Array.from(handle.missingCounts);
  }

  /** The dataset with its NaN values filled (interpolation along its own axis). */
  async transform(dataset) {
    if (!this.#handle) throw new PatworksError("STALE_HANDLE", "This fitted imputer was disposed.");
    checkDataset(dataset, "transform()");
    if (dataset.cols !== this.axis.length) {
      throw new PatworksError("AXIS_MISMATCH", `The imputer was fitted on ${describeAxis(this.axis, this.axisUnit)}; these data have ${describeAxis(dataset.axis, dataset.axisUnit)}.`);
    }
    try {
      return new Dataset({ ...dataset, X: Float64Array.from(this.#handle.transform(dataset.X, dataset.rows, Float64Array.from(dataset.axis))) });
    } catch (error) {
      throw scalerError(error, "TRANSFORM_FAILED");
    }
  }

  describe() {
    return { op: "FittedImputer", version: 1, ...this.options, trainIds: this.trainIds.slice() };
  }

  dispose() {
    this.#handle?.free();
    this.#handle = null;
  }
}

/**
 * FittedImputer (patworks.preprocessing.FittedImputer): NaN values filled
 * with the calibration column means (strategy "mean"), medians ("median"),
 * fillValue ("constant"), or by linear interpolation along the axis within
 * each spectrum ("interpolate", the nearest observed value at the ends). An
 * entirely missing calibration column (or, for "interpolate", row) is an
 * error unless allMissing is "constant" (then fillValue).
 */
export const fittedImputer = (options = {}) => new ImputerTemplate(options);

// ================================================== end of scalers (wave 7)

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
  // Chains with FoldPLSSelector or IntervalPLSSelector steps: see the PLS family section.
  const resolve = hasSelectorSteps(steps) ? engine.resolveChainSteps : engine.resolveSteps;
  // Orthogonal filters: their nuisance matrices stay here (see resolveFilterSteps).
  const { light, attach } = resolveFilterSteps(steps);
  let text;
  try {
    text = resolve(engineSteps(light));
  } catch (error) {
    throw filterError(error?.message ?? String(error)) ?? (error instanceof PatworksError ? error : new PatworksError("INVALID_STEP", error?.message ?? String(error)));
  }
  return JSON.parse(text).map(({ step: op, ...options }, k) =>
    steps[k].op === "snv" ? { ...steps[k] } : Object.freeze({ op, version: 1, ...options, ...attach[k] }),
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
  // An orthogonal filter's error: its typed code, the PATworks id in details.id.
  return filterError(text) ?? new PatworksError("INVALID_STEP", text);
}

/** A feature-selection threshold: a number of at least 0. */
function checkThreshold(threshold) {
  if (typeof threshold !== "number" || !(threshold >= 0)) {
    throw new PatworksError("INVALID_OPTION", `threshold must be a number of at least 0; got ${shown(threshold)}.`);
  }
}

/**
 * SNV, MSC or EMSC first: list every flat spectrum at once (the engine stops
 * at the first; it also checks before an SNV, MSC or EMSC later in the chain).
 */
function checkFlat(steps, dataset) {
  const first = steps[0]?.op;
  const name = first === "snv" || /^snv$/i.test(first ?? "") ? "SNV" : /^(msc|emsc)$/i.test(first ?? "") ? first.toUpperCase() : null;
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
  // Groups of selector steps first (the same typed error as crossValidate's),
  // then the chain's request (nuisance matrices checked here: their typed errors stand).
  // Selector, filter, smoother and scaler steps run in the extras module's chain.
  const payload = runsInExtras(steps) ? chainPayloadWithGroups(steps, dataset) : null;
  let handle;
  try {
    handle = payload
      ? fitChain(payload, dataset)
      : engine.Preprocessor.fit(engineSteps(steps), dataset.X, dataset.rows, dataset.cols, Float64Array.from(dataset.axis));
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

// The diagnostics run in the extras module, on the fitted model rebuilt
// there from its state (PlsModel.state() / fromState(): every field copied,
// so the same model bit for bit, and no refit). The state is read when the
// call is made; the copy is freed after it. Once the extras module is
// loaded the whole call runs at once, as before the split.
const STATE_CLASSES = { pls1: "PlsModel", pcr: "PcrModel", mlr: "MlrModel" };

function withExtrasModel(fitted, use) {
  if (!fitted.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
  const kind = STATE_CLASSES[fitted.modelType];
  const state = fitted.model.state();
  const run = (x) => {
    const model = x[kind].fromState(state);
    try {
      return use(model);
    } finally {
      model.free();
    }
  };
  return extraModule ? run(extraModule) : extras().then(run);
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
    // Warnings of the orthogonal filters (convergence, singleton groups).
    this.warnings = filterWarnings(prepared.handle);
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
    calibrationDigests.set(this, spectraDigest(dataset.X));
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
      throw new PatworksError("UNSUPPORTED_PIPELINE", "A pipeline must end with a model: pls(), pcr(), mlr(), knnRegression(), plsda(), simca(), knn(), discriminantAnalysis(), cls() or pacls().");
    }
    checkModelStep(steps[steps.length - 1]);
    for (const step of steps.slice(0, -1)) {
      if (!step || typeof step.op !== "string" || isAnyModel(step)) {
        throw new PatworksError("UNSUPPORTED_PIPELINE", "Only the last step of a pipeline may be a model (pls(), pcr(), mlr(), knnRegression(), huberPls(), kernelPls(), locallyWeightedPls(), lssvm(), sport(), plsda(), simca(), knn(), discriminantAnalysis(), cls() or pacls()); the others must be preprocessing steps.");
      }
    }
    this.steps = Object.freeze(steps.slice());
    Object.freeze(this);
  }

  /** Fit on the rows of `dataset` alone and return a new fitted pipeline. */
  fit(...args) {
    const run = async function (dataset) {
      const last = this.steps[this.steps.length - 1];
      requireFinite(dataset, { response: true });
      const prepared = fitPreprocessing(this.steps.slice(0, -1), dataset);
      let model;
      try {
        const limit = Math.min(dataset.rows, prepared.cols);
        // Refused here so that the message names the count asked for (the
        // engine's PLS names only the limit); PCR's engine refuses a count
        // above the rank and names it.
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
    };
    return runsInExtras(this.steps.slice(0, -1)) ? viaExtras(run, this, args) : run.apply(this, args);
  }

  /** The steps with every parameter resolved, for a recipe. */
  describe() {
    const pre = this.steps.slice(0, -1);
    return [...(pre.length ? resolveSteps(pre) : []), { ...this.steps[this.steps.length - 1] }];
  }
}

/** The warning of crossValidate about group names that differ only in case or leading zeros. */
function groupSpellingWarnings(dataset, names) {
  const key = (name) => name.toLowerCase().replace(/\d+/g, (digits) => String(Number(digits)));
  const byKey = new Map();
  for (const name of names) byKey.set(key(name), [...(byKey.get(key(name)) ?? []), name]);
  const alike = [...byKey.values()].filter((list) => list.length > 1);
  return alike.length ? [`Groups that differ only in case or leading zeros: ${alike.map((list) => list.join(" / ")).join("; ")}. Are they the same ${dataset.groupName ?? "group"}?`] : [];
}

/** A pipeline template: preprocessing steps, then a model: pls(), pcr(), mlr(), knnRegression(), a classifier: plsda(), simca(), knn(), discriminantAnalysis(), or a mixture model: cls(), pacls(). */
export function pipeline(...steps) {
  refuseAugmenters(steps, "a pipeline");
  const last = steps[steps.length - 1];
  if (isMixtureModel(last)) return new MixturePipeline(steps);
  if (last?.op === "knnRegression") return new NeighborRegressionPipeline(steps);
  // Wave-7 regressors (HuberPLS, KernelPLS, LocallyWeightedPLS, LSSVM, SPORT): see their section.
  if (isRegressorStep(last)) return new RegressorPipeline(steps);
  return isClassifier(last) ? new ClassifierPipeline(steps) : new Pipeline(steps);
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
 * one value and bestComponents is null. A fitted pipeline (or any object
 * with a list of steps) is cross-validated as the template of its steps,
 * refitted in every fold; the fitted model itself is not used.
 */
/** A pipeline template of any kind (regression, classifier, mixture, neighbours). */
const isPipelineTemplate = (t) =>
  t instanceof Pipeline || t instanceof ClassifierPipeline || t instanceof MixturePipeline || t instanceof NeighborRegressionPipeline || t instanceof RegressorPipeline || t instanceof EnsembleTemplate;

export function crossValidate(...args) {
  // A fitted pipeline, or { steps }: the template of its steps (as this
  // function has always read template.steps).
  const given = args[0];
  if (given instanceof ConformalTemplate || given instanceof FittedConformal) {
    return Promise.reject(
      new PatworksError("INVALID_OPTION", "crossValidate needs a pipeline template; a splitConformal template is fitted with .fit(dataset) (cross-validate its pipeline, template.template, instead)."),
    );
  }
  // A fitted predictionEnsemble: its template (members refitted per fold).
  if (given instanceof FittedEnsemble) args = [given.template, ...args.slice(1)];
  else if (!isPipelineTemplate(given) && given && typeof given === "object" && Array.isArray(given.steps) && given.steps.length) {
    try {
      args = [pipeline(...given.steps), ...args.slice(1)];
    } catch (error) {
      return Promise.reject(error);
    }
  }
  const run = async (template, dataset, options = {}) => {
    if (!isPipelineTemplate(template)) {
      const conformal = template instanceof ConformalTemplate || template instanceof FittedConformal;
      throw new PatworksError(
        "INVALID_OPTION",
        conformal
          ? "crossValidate needs a pipeline template; a splitConformal template is fitted with .fit(dataset) (cross-validate its pipeline, template.template, instead)."
          : `crossValidate needs a pipeline template (pw.pipeline(...)), or a fitted pipeline (its template is cross-validated); got ${template === null ? "null" : typeof template === "object" ? (template.constructor?.name ?? "an object") : typeof template}.`,
      );
    }
    if (template instanceof ClassifierPipeline) {
      return template.steps[template.steps.length - 1].op === "plsda" ? crossValidateClasses(template, dataset, options) : crossValidateNative(template, dataset, options);
    }
    if (template instanceof MixturePipeline) return crossValidateMixture(template, dataset, options);
    if (template instanceof NeighborRegressionPipeline) return crossValidateNeighbors(template, dataset, options);
    // Wave-7 regressors and ensembles: refitted on every training fold (see their section).
    if (template instanceof RegressorPipeline || template instanceof EnsembleTemplate) return refitCrossValidate(template, dataset, options);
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
      out = (runsInExtras(steps) ? chainCrossValidation(dataset, steps) : engine.crossValidateModel)(
        runsInExtras(steps) ? null : engineSteps(steps),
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
      warnings.push(...groupSpellingWarnings(dataset, names));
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
  };
  return crossValidateUsesExtras(args[0]) ? viaExtras(run, this, args) : run.apply(this, args);
}

// ------------------------------------------------------------------ metrics

const SCORE_KEYS = ["mse", "rmse", "mae", "r2", "sep", "slope", "syx", "bias", "sampleCount", "positiveWeightCount", "totalWeight"];

// PATworks option names, as the JavaScript API spells them.
const JS_OPTION_NAMES = {
  NumBootstraps: "numBootstraps",
  Confidence: "confidence",
  Seed: "seed",
  Cohorts: "cohorts",
  Batches: "batches",
  SpecimenIDs: "specimenIds",
  ScanIDs: "scanIds",
  Conditions: "conditions",
  ResponseNames: "responseNames",
  SampleWeights: "weights",
};
const OPTION_NAME = Object.keys(JS_OPTION_NAMES).join("|");

// The engine's message for an error id, in the JavaScript API's words. Only
// the engine's own fixed wording is rewritten (option names at known places);
// messages that quote the user's labels, such as SpecimenReference's, pass
// through unchanged.
function jsMessage(id, message) {
  const rename = (name) => JS_OPTION_NAMES[name];
  const templates = {
    "patworks:metrics:ValidationLabels": [
      [new RegExp(`^(${OPTION_NAME}) requires one valid label per entry\\.`), (_, name) => `${rename(name)} requires one valid label per entry.`],
      [new RegExp(`^Use nonempty, distinguishable labels for (${OPTION_NAME})\\.`), (_, name) => `Use nonempty, distinguishable labels for ${rename(name)}.`],
    ],
    "patworks:metrics:ValidationSpecimens": [[/^Conditions require SpecimenIDs\./, () => "conditions require specimenIds."]],
    "patworks:metrics:DuplicateScans": [[/^Each cohort must contain at most one prediction per physical ScanID\./, () => "Each cohort must contain at most one prediction per physical scan id (scanIds)."]],
    "patworks:metrics:InvalidWeights": [[/^SampleWeights /, () => "weights "]],
  };
  const generic = [[new RegExp(`^(${OPTION_NAME}) must `), (_, name) => `${rename(name)} must `]];
  for (const [pattern, replace] of templates[id] ?? (id.startsWith("MATLAB:validators:") ? generic : [])) {
    if (pattern.test(message)) return message.replace(pattern, replace);
  }
  return message;
}

// Whether the WebAssembly module is instantiated, by pw.load() or by
// initSync on web/pkg directly: the bindings throw before that.
function requireEngine() {
  if (ready) return;
  try {
    engine.version();
    ready = true;
  } catch {
    throw new PatworksError("NOT_LOADED", "The engine is not loaded: await pw.load() first.");
  }
}

// An engine error as a PatworksError: the PATworks identifier at the end of
// the message chooses the code (and is kept in details.id); an error without
// one (a trap in the WebAssembly module) is ENGINE_FAILED.
function metricsError(error, fallback) {
  if (error instanceof PatworksError) return error;
  let message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) {
    const trapped = typeof WebAssembly !== "undefined" && error instanceof WebAssembly.RuntimeError;
    return new PatworksError("ENGINE_FAILED", trapped ? `The WebAssembly engine failed (${message}); reload to start it afresh.` : message);
  }
  message = jsMessage(id, message);
  const code =
    {
      "patworks:metrics:InvalidResponses": "NON_FINITE",
      "patworks:metrics:ValidationMatrices": "NON_FINITE",
      "patworks:metrics:InvalidWeights": "INVALID_OPTION",
      "patworks:metrics:ValidationLabels": "INVALID_LABELS",
      "patworks:metrics:DuplicateScans": "DUPLICATE_SCAN",
      "patworks:metrics:SpecimenReference": "INCONSISTENT_REFERENCE",
      "patworks:metrics:ValidationSpecimens": "INVALID_OPTION",
      "patworks:metrics:ValidationBootstrap": "INVALID_OPTION",
      "patworks:metrics:BootstrapSize": "INVALID_OPTION",
      "patworks:metrics:InvalidOption": "INVALID_OPTION",
      "patworks:metrics:UnknownMetric": "UNKNOWN_METRIC",
    }[id] ?? (id.startsWith("MATLAB:validators:") ? "INVALID_OPTION" : fallback);
  return new PatworksError(code, message, { id });
}

// Every regression metric of one response (Rust: metrics::regression_scores;
// `unchecked`: without the finiteness check, so NaN and infinities propagate).
function scoreResponse(reference, predicted, weights, unchecked = false) {
  try {
    const out = engine.regressionScores(reference, predicted, weights ?? new Float64Array(0), unchecked);
    return Object.fromEntries(SCORE_KEYS.map((key, k) => [key, out[k]]));
  } catch (error) {
    throw metricsError(error, "EVALUATE_FAILED");
  }
}

/**
 * What a metric is: `{ name, task, direction }` from
 * patworks.metrics.definition. Names in any case, with "-", "_" and spaces
 * ignored: "rmse", "mse", "mae", "r2", "sep", "syx", "slope" (regression)
 * and "accuracy", "balancedAccuracy", "mcc" (classification: see
 * classificationScore). direction is "minimize", "maximize" or "none" (the slope,
 * whose target is 1). An unknown name is UNKNOWN_METRIC.
 */
export function metricDefinition(name) {
  if (typeof name !== "string") throw new PatworksError("UNKNOWN_METRIC", "A metric name must be a string.");
  requireEngine();
  try {
    return JSON.parse(engine.metricDefinition(name));
  } catch (error) {
    throw metricsError(error, "ENGINE_FAILED");
  }
}

/**
 * Score predictions against the reference values of `dataset`, matched by
 * row id, with every regression metric of patworks.metrics.evaluate:
 *
 *   rmse, mse, mae   error is prediction minus reference
 *   bias             mean error
 *   r2               1 - SSE/SST (not the squared correlation); NaN below
 *                    two rows; a constant reference gives 1 (exact) or 0
 *   sep              SD of the errors about the bias (divides by n - 1)
 *   slope            of predicted on reference (target 1); NaN below two
 *                    rows or for a constant reference
 *   syx              SD about the predicted-vs-reference line (n - 2);
 *                    NaN below three rows
 *
 * Each row reports its share of the squared error. A missing (NaN) or
 * infinite reference or prediction is not refused: the metrics then come
 * out NaN (or infinite) and every row is still listed, as before these
 * metrics were added; a group without such values keeps finite metrics.
 * (PATworks' evaluate refuses them; regressionStatistics skips them.)
 * options (other keys are ignored):
 *   by       "group": also score each group of the dataset (byGroup) and
 *            summarise them (rmseByGroup)
 *   weights  one nonnegative weight per prediction, in predictions.ids
 *            order (PATworks' SampleWeights, also accepted as
 *            sampleWeights): every metric, the bias and the shares are
 *            weighted, the n - 1 of SEP and n - 2 of Syx use the effective
 *            sample size 1/sum(w_i^2) of the normalised weights, and rows of
 *            weight 0 take no part. Adds totalWeight, positiveWeightCount and
 *            each row's weight. With weights, missing or infinite values are
 *            refused (NON_FINITE, naming the rows), as in PATworks.
 */
export async function evaluate(dataset, predictions, options = {}) {
  // Class predictions by type or, after a structured clone or JSON (a
  // worker message), by shape: labels and no values.
  const object = predictions !== null && typeof predictions === "object";
  if (predictions instanceof ClassPredictions || (object && "labels" in predictions && !("values" in predictions))) {
    return evaluateClasses(dataset, predictions, options);
  }
  if (!object || !Array.isArray(predictions.ids) || !predictions.values || typeof predictions.values.length !== "number") {
    throw new PatworksError("INVALID_OPTION", "evaluate needs predictions as predict() returns them: { ids, values }, or { ids, labels } for class predictions.");
  }
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", 'evaluate options must be an object, e.g. { by: "group" }.');
  }
  const weightKeys = Object.keys(options).filter((key) => ["weights", "sampleweights"].includes(key.toLowerCase()) && options[key] !== undefined);
  if (weightKeys.length > 1) throw new PatworksError("INVALID_OPTION", `Give the weights once, not as ${weightKeys.join(" and ")}.`);
  const { by } = options;
  const weights = weightKeys.length ? options[weightKeys[0]] : undefined;
  if (!predictions.ids.length) throw new PatworksError("EMPTY", "There are no predictions to score.");
  if (by !== undefined && by !== "group") throw new PatworksError("INVALID_OPTION", `evaluate can score by "group" only, not "${by}".`);
  if (by === "group" && !dataset.groups) throw new PatworksError("NO_GROUPS", "Scoring by group needs a dataset with groups.");
  requireEngine();
  const count = predictions.ids.length;
  let w = null;
  if (weights !== undefined) {
    if (typeof weights !== "object" || weights === null || weights.length !== count || !Array.from(weights).every((v) => typeof v === "number")) {
      throw new PatworksError("INVALID_OPTION", `weights must hold one number per prediction (${count}), in the order of predictions.ids.`);
    }
    w = Float64Array.from(weights);
    if (w.some((v) => !Number.isFinite(v) || v < 0)) throw new PatworksError("INVALID_OPTION", "weights must be finite and nonnegative. (patworks:metrics:InvalidWeights)", { id: "patworks:metrics:InvalidWeights" });
    const total = w.reduce((a, b) => a + b, 0);
    if (!(total > 0) || !Number.isFinite(total)) throw new PatworksError("INVALID_OPTION", "weights must have a finite positive sum. (patworks:metrics:InvalidWeights)", { id: "patworks:metrics:InvalidWeights" });
  }
  const position = new Map(dataset.ids.map((id, i) => [id, i]));
  const reference = new Float64Array(count);
  predictions.ids.forEach((id, k) => {
    if (!position.has(id)) throw new PatworksError("UNKNOWN_ID", `Prediction for "${id}" has no reference row.`);
    reference[k] = dataset.y[position.get(id)];
  });
  const values = predictions.values;
  const isFinitePair = (k) => Number.isFinite(reference[k]) && Number.isFinite(values[k]);
  const missing = predictions.ids.filter((_, k) => !isFinitePair(k));
  if (missing.length && w) {
    throw new PatworksError(
      "NON_FINITE",
      `Weighted scoring needs finite reference values and predictions; these rows have a missing or infinite value: ${missing.slice(0, 20).join(", ")}${missing.length > 20 ? ", …" : ""}.`,
      { ids: missing },
    );
  }
  // Scores of the rows `rows` (positions), in that order. Without missing
  // values, PATworks' formulas; with them, the same formulas unchecked, and
  // RMSE, bias and R² by the plain formulas used before (NaN or infinite).
  const score = (rows) => {
    const pick = (array) => (rows ? Float64Array.from(rows, (k) => array[k]) : array);
    const [t, p, gw] = [pick(reference), pick(values), w && pick(w)];
    if (!(rows ?? t).every((_, i) => Number.isFinite(t[i]) && Number.isFinite(p[i]))) {
      const s = scoreResponse(t, p, null, true);
      let sse = 0;
      let sum = 0;
      for (let i = 0; i < t.length; i++) {
        sse += (p[i] - t[i]) * (p[i] - t[i]);
        sum += p[i] - t[i];
      }
      return { ...s, rmse: Math.sqrt(sse / t.length), bias: sum / t.length };
    }
    return scoreResponse(t, p, gw);
  };
  const s = score(null);
  if (missing.length) [s.rmse, s.r2, s.bias] = engineCall("EVALUATE_FAILED", () => engine.regressionMetrics(reference, values));
  const residual = Float64Array.from(values, (p, k) => p - reference[k]);
  // Shares of the squared error, with normalised weights (scale-free).
  const total = w ? w.reduce((a, b) => a + b, 0) : 1;
  const weightOf = (k) => (w ? w[k] / total : 1);
  const sse = residual.reduce((sum, e, k) => sum + weightOf(k) * e * e, 0);
  const scored = {
    n: residual.length,
    unit: dataset.responseUnit,
    rmse: s.rmse,
    bias: s.bias,
    r2: s.r2,
    mse: s.mse,
    mae: s.mae,
    sep: s.sep,
    slope: s.slope,
    syx: s.syx,
    ...(w ? { totalWeight: s.totalWeight, positiveWeightCount: s.positiveWeightCount } : {}),
    rows: predictions.ids.map((id, k) => ({
      id,
      reference: reference[k],
      predicted: values[k],
      residual: residual[k],
      ...(w ? { weight: w[k] } : {}),
      squaredErrorShare: sse > 0 ? (weightOf(k) * residual[k] * residual[k]) / sse : 0,
    })),
  };
  if (by !== "group") return scored;
  // The physical unit is often the batch, not the row. Three summaries,
  // which can rank models differently:
  //   pooled       sqrt(mean of all squared errors): rows weigh equally
  //   equalGroup   sqrt(mean of the groups' mean squared errors)
  //   meanGroup    mean of the groups' RMSEs
  // With weights, each group's metrics are weighted within the group; a
  // group whose weights are all 0 has NaN metrics and is left out of the
  // summaries (rmseByGroup.groups counts the groups that take part).
  const rowsOf = new Map();
  predictions.ids.forEach((id, k) => {
    const group = dataset.groups[position.get(id)];
    let rows = rowsOf.get(group);
    if (!rows) rowsOf.set(group, (rows = []));
    rows.push(k);
  });
  const groups = [...rowsOf.keys()]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((group) => {
      const rows = rowsOf.get(group);
      const weight = w ? rows.reduce((sum, k) => sum + w[k], 0) : rows.length;
      const g = weight > 0 ? score(rows) : Object.fromEntries(SCORE_KEYS.map((key) => [key, NaN]));
      return { group, n: rows.length, rmse: g.rmse, bias: g.bias, mse: g.mse, mae: g.mae, r2: g.r2, sep: g.sep, slope: g.slope, syx: g.syx, ...(w ? { weight } : {}) };
    });
  const counted = groups.filter((g) => !w || g.weight > 0);
  scored.byGroup = groups;
  scored.rmseByGroup = {
    pooled: s.rmse,
    equalGroup: Math.sqrt(counted.reduce((sum, g) => sum + g.mse, 0) / counted.length),
    meanGroup: counted.reduce((sum, g) => sum + g.rmse, 0) / counted.length,
    groups: counted.length,
  };
  return scored;
}

// Reference or predicted values as a row-major matrix (rows x cols).
function responseMatrix(input, what) {
  const numbers = (values) =>
    Float64Array.from(values, (v) => {
      if (v === null || v === undefined) return NaN;
      if (typeof v !== "number") throw new PatworksError("INVALID_OPTION", `${what} must hold numbers (NaN or null for a missing value).`);
      return v;
    });
  const withIds = (matrix, ids) => {
    if (ids === undefined) return matrix;
    if (!Array.isArray(ids) || ids.length !== matrix.rows) {
      throw new PatworksError("SHAPE_MISMATCH", `${what} carries ${Array.isArray(ids) ? ids.length : "no list of"} ids for ${matrix.rows} rows.`);
    }
    return { ...matrix, ids };
  };
  if (input instanceof Dataset) return withIds({ values: Float64Array.from(input.y), rows: input.rows, cols: 1 }, input.ids);
  if (input && typeof input === "object" && !Array.isArray(input) && !ArrayBuffer.isView(input) && "values" in input) {
    const values = numbers(input.values);
    const cols = input.cols ?? 1;
    const rows = input.rows ?? values.length / cols;
    if (!Number.isInteger(cols) || cols < 1 || !Number.isInteger(rows) || rows * cols !== values.length) {
      throw new PatworksError("SHAPE_MISMATCH", `${what}: ${values.length} values do not fill ${rows} rows of ${cols} responses.`);
    }
    return withIds({ values, rows, cols }, input.ids);
  }
  if (!input || typeof input.length !== "number") throw new PatworksError("INVALID_OPTION", `${what} must be numbers, rows of numbers, or { values, rows, cols }.`);
  const list = Array.from(input);
  if (list.length && list.every((row) => Array.isArray(row) || ArrayBuffer.isView(row))) {
    const cols = list[0].length;
    if (!cols || list.some((row) => row.length !== cols)) throw new PatworksError("SHAPE_MISMATCH", `${what}: every row must have the same, non-zero number of responses.`);
    return { values: numbers(list.flatMap((row) => Array.from(row))), rows: list.length, cols };
  }
  const values = numbers(list);
  return { values, rows: values.length, cols: 1 };
}

const STATISTICS_OPTIONS = ["cohorts", "batches", "specimenIds", "scanIds", "conditions", "responseNames", "numBootstraps", "confidence", "seed"];
const LABEL_OPTIONS = ["cohorts", "batches", "specimenIds", "scanIds", "conditions", "responseNames"];

// The exact decimal value of a finite double: digits (no leading zeros)
// and the power of ten of the last one, |x| = digits x 10^last.
function exactDecimal(x) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(x));
  const bits = view.getBigUint64(0);
  const biased = Number(bits >> 52n);
  const fraction = bits & ((1n << 52n) - 1n);
  const mantissa = biased ? fraction | (1n << 52n) : fraction;
  const power = (biased || 1) - 1075; // |x| = mantissa x 2^power
  if (power >= 0) return { digits: (mantissa << BigInt(power)).toString(), last: 0 };
  // mantissa / 2^k = mantissa x 5^k / 10^k
  const digits = (mantissa * 5n ** BigInt(-power)).toString();
  return { digits, last: power };
}

// C's printf("%.<precision>g", x) as glibc writes it: rounded half to even on
// the exact binary value, trailing zeros removed, exponent of two digits at
// least.
function formatG(x, precision) {
  const { digits, last } = exactDecimal(x);
  let exponent = digits.length - 1 + last; // of the leading digit
  let head = digits.slice(0, precision).padEnd(precision, "0");
  const rest = digits.slice(precision);
  const above = rest.length > 0 && (rest[0] > "5" || (rest[0] === "5" && /[1-9]/.test(rest.slice(1))));
  const tie = rest.length > 0 && rest[0] === "5" && !/[1-9]/.test(rest.slice(1));
  if (above || (tie && Number(head[head.length - 1]) % 2 === 1)) {
    const up = (BigInt(head) + 1n).toString();
    if (up.length > precision) {
      exponent += 1;
      head = up.slice(0, precision);
    } else {
      head = up;
    }
  }
  const sign = x < 0 ? "-" : "";
  const strip = (text) => (text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text);
  if (exponent < -4 || exponent >= precision) {
    const mantissa = strip(`${head[0]}.${head.slice(1)}`);
    return `${sign}${mantissa}e${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(2, "0")}`;
  }
  if (exponent >= 0) return sign + strip(`${head.slice(0, exponent + 1)}.${head.slice(exponent + 1)}`);
  return sign + strip(`0.${"0".repeat(-exponent - 1)}${head}`);
}

/**
 * MATLAB's string() of a double label, as regressionStatistics names its
 * groups: integers (below 1e15) in full; other values to num2str's number of
 * significant digits, max(1, floor(log10|x|) + 1) + 4 (5 below 10), as C's
 * %g writes them (rounded half to even on the exact binary value), so 1/3
 * is "0.33333", 1.00001 is "1" and 0.828125 is "0.82812"; Inf, -Inf, NaN.
 */
export function matlabNumberLabel(x) {
  if (Number.isNaN(x)) return "NaN";
  if (!Number.isFinite(x)) return x > 0 ? "Inf" : "-Inf";
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x === 0 ? 0 : x);
  const { digits, last } = exactDecimal(x);
  const magnitude = digits.length - 1 + last; // floor(log10|x|), exactly
  return formatG(x, Math.min(16, Math.max(1, magnitude + 1) + 4));
}

const wellFormed = (text) => (typeof text.isWellFormed === "function" ? text.isWellFormed() : !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text));

// Labels as strings, as PATworks' labels(): all strings, all finite numbers
// (written as MATLAB's string() does) or all booleans; `count` per entry.
function labelList(value, name, count) {
  if (typeof value === "string") value = [value];
  if (!value || typeof value.length !== "number") throw new PatworksError("INVALID_LABELS", `${name} must be a list of labels.`);
  const list = Array.from(value);
  if (!list.length) return null; // empty: the option is left out, as in PATworks
  const kinds = new Set(list.map((v) => typeof v));
  if (kinds.size > 1 || !["string", "number", "boolean"].includes([...kinds][0]) || list.some((v) => typeof v === "number" && !Number.isFinite(v))) {
    throw new PatworksError("INVALID_LABELS", `${name} requires one valid label per entry: all strings, all finite numbers or all true/false.`);
  }
  const id = "patworks:metrics:ValidationLabels";
  if (list.length !== count) {
    throw new PatworksError("INVALID_LABELS", `${name} requires one label per ${name === "responseNames" ? "response" : "row"} (${count}); got ${list.length}. (${id})`, { id });
  }
  if (list.some((v) => typeof v === "string" && !wellFormed(v))) {
    throw new PatworksError("INVALID_LABELS", `${name} contains text that is not well-formed (a lone surrogate), which would merge with other labels.`);
  }
  const text = list.map((v) => (typeof v === "number" ? matlabNumberLabel(v) : String(v)));
  if (new Set(text).size !== new Set(list).size) {
    throw new PatworksError("INVALID_LABELS", `Use nonempty, distinguishable labels for ${name}: numbers that MATLAB writes alike (to about 5 significant digits) would merge. (${id})`, { id });
  }
  return text;
}

/**
 * Port of patworks.metrics.regressionStatistics: the validation table of
 * predictions against reference values, per response, cohort and batch.
 * `reference` and `predicted` are numbers (one response), rows of numbers
 * (rows = samples, columns = responses), { values, rows, cols } (row-major),
 * a Dataset (its y) or a Predictions object; NaN or null marks a missing
 * value, and a pair with a missing value is skipped and counted in
 * missingPairs. options (PATworks' names, any case):
 *   cohorts        label per row (default: one cohort, "all")
 *   batches        batch label per row: adds byBatch and numBatches
 *   numBootstraps  whole-batch bootstrap replicates for intervals (default
 *                  0; needs batches; MATLAB's mt19937ar stream, so a seed
 *                  gives PATworks' intervals). Every replicate is kept to
 *                  take percentiles, so replicates x responses x 8 may not
 *                  exceed 2^24 (2 million replicates of one response)
 *   confidence     interval level (default 0.95)
 *   seed           seed of the bootstrap stream (default 2300)
 *   specimenIds    physical specimen of each row: adds specimenMeans,
 *                  specimenSummary (equally weighted specimen means) and
 *                  repeatability (pooled within-specimen SD)
 *   scanIds        scan id per row, unique within a cohort
 *   conditions     acquisition condition per row (needs specimenIds)
 *   responseNames  one name per response (default "Response 1", ...)
 * Labels are strings, numbers (named as MATLAB's string() writes them:
 * 1/3 is "0.33333") or true/false.
 * Returns summary, byBatch, intervals, specimenSummary, specimenMeans and
 * repeatability (arrays of row objects with rmse, mae, bias, sep, syx, r2,
 * slope, intercept), residuals (predicted - reference, row-major), observed,
 * predicted, rows, responses, responseNames, cohorts, batches and the
 * resolved numBootstraps, confidence and seed. Bias is prediction minus
 * reference; SEP divides by n - 1 and Syx by n - 2; slope and intercept are
 * of predicted on reference; a constant reference gives NaN R², slope,
 * intercept and Syx (patworks.metrics.evaluate's R² gives 1 or 0 there).
 */
export function regressionStatistics(...args) {
  const run = async (reference, predicted, options = {}) => {
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      throw new PatworksError("INVALID_OPTION", "regressionStatistics options must be an object, e.g. { batches }.");
    }
    const observed = responseMatrix(reference, "reference");
    const estimate = responseMatrix(predicted, "predicted");
    if (!observed.values.length) throw new PatworksError("EMPTY", "There are no reference values.");
    if (observed.rows !== estimate.rows || observed.cols !== estimate.cols) {
      throw new PatworksError("SHAPE_MISMATCH", `reference is ${observed.rows} x ${observed.cols} but predicted is ${estimate.rows} x ${estimate.cols}.`);
    }
    if (observed.ids && estimate.ids && observed.ids.some((id, i) => id !== estimate.ids[i])) {
      throw new PatworksError("SHAPE_MISMATCH", "reference and predicted carry the same ids in a different order, or different ids; score the same rows in the same order.");
    }
    const resolved = {};
    for (const [key, value] of Object.entries(options)) {
      const name = STATISTICS_OPTIONS.find((option) => option.toLowerCase() === key.toLowerCase());
      if (!name) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of regressionStatistics (${STATISTICS_OPTIONS.join(", ")}).`);
      if (value === undefined || value === null) continue;
      if (LABEL_OPTIONS.includes(name)) {
        const labels = labelList(value, name, name === "responseNames" ? observed.cols : observed.rows);
        if (labels) resolved[name] = labels;
      } else if (name === "confidence") {
        if (typeof value !== "number" || !(value > 0 && value < 1)) throw new PatworksError("INVALID_OPTION", `confidence must be a number between 0 and 1 (exclusive); got ${value}.`);
        resolved[name] = value;
      } else {
        const max = name === "seed" ? 4294967295 : 1e9;
        if (!Number.isInteger(value) || value < 0 || value > max) throw new PatworksError("INVALID_OPTION", `${name} must be a whole number from 0 to ${max}; got ${value}.`);
        resolved[name] = value;
      }
    }
    let text;
    try {
      text = xengine().regressionStatistics(observed.values, estimate.values, observed.rows, observed.cols, JSON.stringify(resolved));
    } catch (error) {
      throw metricsError(error, "STATISTICS_FAILED");
    }
    const result = JSON.parse(text, (key, value) => (value === null && key !== "batches" ? NaN : value));
    return {
      ...result,
      rows: observed.rows,
      responses: observed.cols,
      observed: observed.values,
      predicted: estimate.values,
      residuals: Float64Array.from(estimate.values, (p, k) => p - observed.values[k]),
    };
  };
  return viaExtras(run, this, args);
}

// ------------------------------------------------------------------ sample selection

const SELECTION_METHODS = ["kennard-stone", "duplex"];
const SELECTION_SPACES = ["x", "scores", "y"];
const SELECTION_OPTIONS = ["count", "method", "on", "steps", "components", "solver", "scale", "by", "included"];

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
 *   steps       preprocessing before the distances, e.g. [pw.snv()]; steps
 *               that learn from the reference values are refused (OSC,
 *               OPLSFilter, DirectOrthogonalization, every selector but
 *               spaSelector); EPO and GLSW may stay
 *   components  PCA components for on: "scores"
 *   solver      PCA's Solver for on: "scores": "auto" (default, the fastest
 *               route whose error bound holds) or "full" (the exact SVD only,
 *               PATworks' default, for certified results)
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
export function selectSamples(...args) {
  const run = async (dataset, options = {}) => {
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      throw new PatworksError("INVALID_OPTION", "selectSamples options must be an object, e.g. { count: 20 }.");
    }
    for (const key of Object.keys(options)) {
      if (!SELECTION_OPTIONS.includes(key)) {
        throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of selectSamples (${SELECTION_OPTIONS.join(", ")}).`);
      }
    }
    const { count, method = "kennard-stone", on = "x", steps = [], components, solver, scale = false, by, included } = options;
    if (!SELECTION_METHODS.includes(method)) throw new PatworksError("INVALID_OPTION", `method must be "kennard-stone" or "duplex"; got "${method}".`);
    if (!SELECTION_SPACES.includes(on)) throw new PatworksError("INVALID_OPTION", `on must be "x", "scores" or "y"; got "${on}".`);
    if (!Number.isInteger(count) || count < 0) throw new PatworksError("INVALID_OPTION", `count must be a whole number of at least 0; got ${count}.`);
    if (typeof scale !== "boolean") throw new PatworksError("INVALID_OPTION", `scale must be true or false; got ${scale}.`);
    if (on === "scores" ? !Number.isInteger(components) || components < 1 : components !== undefined) {
      throw new PatworksError("INVALID_OPTION", on === "scores" ? `on: "scores" needs a whole number of components, at least 1; got ${components}.` : `components applies to on: "scores" only.`);
    }
    if (solver !== undefined && (on !== "scores" || !["auto", "full"].includes(solver))) {
      throw new PatworksError("INVALID_OPTION", on === "scores" ? `solver must be "auto" or "full"; got "${solver}".` : `solver applies to on: "scores" only.`);
    }
    if (!Array.isArray(steps) || steps.some((s) => !s || typeof s.op !== "string" || isModel(s))) {
      throw new PatworksError("INVALID_OPTION", "steps must be a list of preprocessing steps, such as [pw.snv()].");
    }
    if (on === "y" && steps.length) throw new PatworksError("INVALID_OPTION", `steps apply to the spectra, not to on: "y".`);
    refuseReferenceSteps(steps, "selectSamples");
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
        const pca = engineCall("COMPONENTS_UNAVAILABLE", () => engine.PcaModel.fit(Xc, fitRows.rows, cols, components, solver ?? "auto"));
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
      out = xengine().selectSamples(X, dataset.rows, cols, count, method, groupCodes, Uint32Array.from(candidates), scale);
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
  };
  return viaExtras(run, this, args);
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
export function movingBlockSD(...args) {
  const run = async (scans, { time, ...options } = {}) => {
    const args = mbsdArguments(options);
    const X = scans.X;
    const rows = scans.rows;
    const cols = scans.cols ?? X.length / rows;
    const stamps = time === undefined ? new Float64Array(0) : Float64Array.from(time);
    if (time !== undefined && stamps.length !== rows) throw new PatworksError("INVALID_OPTION", `time needs one value per scan (${rows}); got ${stamps.length}.`);
    const out = engineCall("MONITORING_FAILED", () =>
      xengine().movingBlockSD(X, rows, cols, stamps, args.blockSize, args.statistic, args.relative, args.threshold, args.consecutive, args.maxGap),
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
  };
  return viaExtras(run, this, args);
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
 * The spectra of `dataset` through preprocessing `steps` (pw.snv(),
 * pw.savgol(...), ...): a dataset of the same rows on the axis the steps
 * keep. The steps are fitted on these rows, so a step that learns from the
 * data (MSC, EMSC, the scalers) learns from them; row-wise steps (SNV, RNV,
 * the baselines, the derivatives) treat each spectrum alone, so one scan
 * gives the same numbers alone as in a run. For movingBlockSD and
 * movingBlockStream, which take the scans as they are. With one of the
 * wave-7 scaler steps (pw.pqn(), pw.minMaxScale(), ...) it returns a promise
 * until the engine's extras module is loaded: await it.
 */
/** Augmenters (pw.augmentation.*) are not steps: a typed refusal naming the augmenter and the place. */
function refuseAugmenters(steps, where) {
  const found = Array.isArray(steps) ? steps.find((s) => s instanceof AugmenterTemplate) : null;
  if (found) {
    throw new PatworksError("UNSUPPORTED_PIPELINE", `${found.op} is an augmenter, not a step of ${where}: augment the calibration data first with await pw.augmentation.augment(dataset, augmenters), then fit or cross-validate on it.`);
  }
}

export function preprocess(dataset, steps) {
  refuseAugmenters(steps, "preprocess()");
  if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "preprocess needs a dataset (pw.datasets.load, fromCSV, new pw.Dataset(...)).");
  if (!Array.isArray(steps) || steps.some((s) => !s || typeof s.op !== "string" || isAnyModel(s))) {
    throw new PatworksError("INVALID_OPTION", "steps must be a list of preprocessing steps (pw.snv(), pw.savgol(...), ...), without a model.");
  }
  if (steps.some((s) => isOrthogonalStep(s))) {
    throw new PatworksError("INVALID_OPTION", "preprocess takes steps that do not need reference values or the extras module; an orthogonal filter (OSC, OPLSFilter, DirectOrthogonalization, EPO, GLSW) does: use it in a pipeline.");
  }
  if (steps.some(isSelectorStep)) {
    const needsY = steps.some((s) => isSelectorStep(s) && !/^(patworks\.featureSelection\.)?SPASelector$/i.test(String(s.op)));
    throw new PatworksError(
      "INVALID_OPTION",
      needsY
        ? "preprocess takes steps that do not need reference values; FoldPLSSelector, IntervalPLSSelector, CARSSelector, MCUVESelector, CovSelSelector and RecursivePLSSelector do: put them in a pipeline, or run carsSelect / mcuveSelect / covSel / recursivePLS on their own."
        : "preprocess does not take selector steps: SPASelector needs no reference values, but runs in the extras module, which preprocess does not wait for. Use pw.spaSelect(dataset, options) (then selectFeatures({ features: result.selected.columns })), or spaSelector() in a pipeline.",
    );
  }
  if (hasSmootherSteps(steps)) throw new PatworksError("INVALID_OPTION", "preprocess takes the steps of the start module; fit SNIPBaseline, EISC and the other steps of their section with await pw.fitStep(step, dataset).");
  const run = (data, chain) => {
    requireFinite(data);
    const prepared = fitPreprocessing(chain, data);
    try {
      return new Dataset({ ...data, axis: Float64Array.from(prepared.axis), X: Float64Array.from(prepared.X) });
    } finally {
      prepared.handle?.free();
    }
  };
  // The wave-7 scaler steps run in the extras module: with one of them,
  // always a promise (whether or not that module is loaded yet).
  return hasScalerSteps(steps) ? new Promise((resolve) => resolve(viaExtras(run, null, [dataset, steps]))) : run(dataset, steps);
}

/**
 * A versioned recipe: every parameter resolved, so a later change of default
 * cannot silently change an old analysis. It names the study and its source
 * digest but is not itself the data.
 */
export function recipe({ study, window, template, validation = {}, evaluation }) {
  const fitting = study.role("calibration");
  const fitRows = fitting.rows;
  // A classifier records its classes and is scored by class metrics: the
  // scoring its crossValidate uses (balanced accuracy for plsda(), as
  // plsdaPathSearch; accuracy for simca(), knn() and discriminantAnalysis(),
  // as PATworks' crossValidate) unless validation.scoring says otherwise.
  if (template instanceof EnsembleTemplate) {
    throw new PatworksError("INVALID_OPTION", "recipe() records a pipeline template; a predictionEnsemble() is recorded by its describe().");
  }
  const classifier = template instanceof ClassifierPipeline;
  const model = template.steps[template.steps.length - 1].op;
  const scoring = classifier ? classScoring(validation.scoring ?? (model === "plsda" ? "balancedAccuracy" : "accuracy")) : null;
  evaluation ??= classifier ? { metrics: [scoring, ...SCORINGS.filter((m) => m !== scoring)], weighting: "equal-row" } : { metrics: ["rmse", "bias", "r2"], weighting: "equal-row" };
  const classes = classifier
    ? { response: null, responseUnit: null, classes: { name: fitting.className, order: classMetric(requireClasses(fitting, `A ${model}() recipe`), fitting.classes, "accuracy").classOrder } }
    : null;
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
      ...classes,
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
      ...(classifier ? { scoring } : {}),
    },
    evaluation,
  };
}

// ================================================== baselines, smoothers, SIMCA derivative, EISC, OPLEC, band features
//
// Ports of patworks.preprocessing SplineBaseline, IModPolyBaseline,
// SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother,
// PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative,
// EISC, OPLEC and SpectralBandFeatures (crate::smoothers, extras module).
//
//   const fit = await pw.pipeline(pw.snipBaseline({ maxHalfWidth: 40 }), pw.pls({ components: 4 })).fit(cal);
//   const cv = await pw.crossValidate(pw.pipeline(pw.eisc({ order: 1 }), pw.pls({ components: 4 })), cal);
//   const snip = await pw.fitStep(pw.snipBaseline({ maxHalfWidth: 40 }), cal);
//   const corrected = await snip.transform(test);        // a dataset
//   const { baseline } = await snip.details(test);       // PATworks' decompose
//
// Options take PATworks' names in camelCase (MATLAB's capitalisation works
// too); widths in axis units follow the dataset's axis unless
// positionUnits: "index" (an index axis 0..p-1 counts as none). Indices are
// 0-based. In a pipeline every step is fitted inside each training fold of
// crossValidate (EISC and OPLEC with that fold's reference values), so
// fitting and validation run in the extras module, as for the selector
// steps. SpectralBandFeatures turns spectra into band measures: fit it with
// pw.fitStep (its transform is a dataset of features); it is not a pipeline
// step here. They are chain items (hasSelectorSteps), so gridSearch,
// permutationTest, nestedValidate and splitConformal refit them per fold
// through the chain, with selectors and orthogonal filters before or after
// them. The interval searches, crossValidate of plsda() pipelines and the
// PLS-DA searches do not take them yet (plsda() pipelines with them fit and
// predict); the bootstraps, batchMonitor and the deletion refit run plain
// steps and refuse them (refuseSmootherSteps); selectSamples refuses EISC
// without constituentSpectra and OPLEC (refuseReferenceSteps).

const SMOOTHER_STEPS = {
  SplineBaseline: { factory: "splineBaseline", options: ["indices"] },
  IModPolyBaseline: { factory: "imodpolyBaseline", options: ["order", "tolerance", "maxIterations"] },
  SNIPBaseline: { factory: "snipBaseline", options: ["maxHalfWidth", "decreasing", "transform", "positionUnits", "axis"] },
  TopHatBaseline: { factory: "topHatBaseline", options: ["halfWidth", "smoothBaseline", "positionUnits", "axis"] },
  GaussianSmoother: { factory: "gaussianSmoother", options: ["sigma", "truncate", "positionUnits", "axis"] },
  LOWESSSmoother: { factory: "lowessSmoother", options: ["span", "robustIterations", "positionUnits", "axis"] },
  PSplineSmoother: {
    factory: "psplineSmoother",
    options: ["numKnots", "degree", "order", "lambda", "lambdaGrid", "lambdaScope", "positionUnits", "axis"],
  },
  ModifiedSincFilter: { factory: "modifiedSincFilter", options: ["window", "n", "alpha", "useCorrections", "paddingMode", "dimension"] },
  WaveletDenoiser: { factory: "waveletDenoiser", options: ["wavelet", "level", "threshold", "thresholdRule", "extension", "noiseEstimate"] },
  SIMCADerivative: { factory: "simcaDerivative", options: ["window", "paddingMode"] },
  EISC: { factory: "eisc", options: ["order", "method", "reference", "constituentSpectra"] },
  OPLEC: { factory: "oplec", options: ["numComponents"] },
  SpectralBandFeatures: { factory: "spectralBandFeatures", options: ["bands", "bandNames", "measures", "baselineCorrection"] },
};

/** The class name of a step of this section, or null. */
function smootherOp(step) {
  const raw = String(step?.op ?? "").replace(/^patworks\.preprocessing\./, "").toLowerCase();
  return Object.keys(SMOOTHER_STEPS).find((name) => name.toLowerCase() === raw) ?? null;
}

/** Whether a list of steps holds a step of this section (they run in the extras module). */
function hasSmootherSteps(steps) {
  return steps.some((s) => smootherOp(s) !== null);
}

/** EISC (without constituentSpectra) or OPLEC: the steps of this section that learn from the reference values, or null. */
function supervisedSmootherOp(step) {
  const op = smootherOp(step);
  const learns = op === "OPLEC" || (op === "EISC" && !Object.keys(step).some((k) => k.toLowerCase() === "constituentspectra" && step[k]?.length));
  return learns ? op : null;
}

/**
 * Refuse the steps of this section where only the start module's plain
 * preprocessing runs (batchMonitor, the deletion refit, the bootstraps): a
 * typed error naming the step and the place.
 */
function refuseSmootherSteps(steps, where) {
  const found = steps.find((s) => smootherOp(s) !== null);
  if (found) {
    throw new PatworksError(
      "UNSUPPORTED_PIPELINE",
      `${smootherOp(found)} is not available in ${where}, which runs plain preprocessing steps only: the baselines and smoothers of pw.fitStep work in pipelines with fit, predict and crossValidate (gridSearch and permutationTest too), or apply a fitted pw.fitStep(...) to the data first.`,
    );
  }
}

function smootherStep(name, options = {}) {
  const { factory, options: allowed } = SMOOTHER_STEPS[name];
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `Options of ${factory}() must be an object.`);
  }
  for (const key of Object.keys(options)) {
    if (!allowed.some((a) => a.toLowerCase() === key.toLowerCase())) {
      throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${factory}(); the options are ${allowed.join(", ")}.`);
    }
  }
  return step(name, options);
}

/** Spline baseline (SplineBaseline): a not-a-knot cubic spline through the values at { indices } (0-based; default the first and last variable) subtracted from each spectrum. */
export const splineBaseline = (options) => smootherStep("SplineBaseline", options);
/** I-ModPoly fluorescence baseline (Zhao et al. 2007): { order = 5, tolerance = 0.05, maxIterations = 100 }. */
export const imodpolyBaseline = (options) => smootherStep("IModPolyBaseline", options);
/** SNIP peak-clipping baseline (Ryan et al. 1988): { maxHalfWidth = 20 (axis units or variables), decreasing = false, transform: "none" | "lls", positionUnits, axis }. */
export const snipBaseline = (options) => smootherStep("SNIPBaseline", options);
/** Morphological top-hat baseline: { halfWidth = 25, smoothBaseline = false, positionUnits, axis }. */
export const topHatBaseline = (options) => smootherStep("TopHatBaseline", options);
/** Gaussian kernel smoother: { sigma = 2 (axis units or variables), truncate = 4, positionUnits, axis }. */
export const gaussianSmoother = (options) => smootherStep("GaussianSmoother", options);
/** LOWESS (Cleveland 1979): { span = 0.05, robustIterations = 0, positionUnits, axis }. */
export const lowessSmoother = (options) => smootherStep("LOWESSSmoother", options);
/** P-spline smoother (Eilers & Marx 1996): { numKnots = 101, degree = 3, order = 2, lambda = 1 | "gcv" | "cv", lambdaGrid, lambdaScope: "spectrum" | "calibration", positionUnits, axis }. */
export const psplineSmoother = (options) => smootherStep("PSplineSmoother", options);
/** Modified sinc smoother (Schmid et al. 2022): { window = 21 (odd), n = 6 (even), alpha = 4, useCorrections = true, paddingMode: "interp" | "nearest" | "mirror" | "constant" | "wrap", dimension = 2 }. */
export const modifiedSincFilter = (options) => smootherStep("ModifiedSincFilter", options);
/** Wavelet shrinkage (Donoho & Johnstone): { wavelet = "sym8" (haar, db1..db8, sym2..sym8), level = 0 (auto), threshold: "sure" | "visu", thresholdRule: "soft" | "hard", extension: "symmetric" | "periodic", noiseEstimate: "finest" | "level" }. */
export const waveletDenoiser = (options) => smootherStep("WaveletDenoiser", options);
/** SIMCA's quadratic first derivative: { window = 17 (an even width is rounded up), paddingMode: "crop" | "nan" }. "crop" drops (window-1)/2 variables at each end. */
export const simcaDerivative = (options) => smootherStep("SIMCADerivative", options);
/** Extended inverted signal correction (Pedersen et al. 2002): { order = 2, method: "mean" | "median", reference, constituentSpectra }. Learns its reference and, without constituentSpectra, the constituent spectrum from the calibration rows and their reference values. */
export const eisc = (options) => smootherStep("EISC", options);
/** Optical path-length estimation and correction (Chen et al. 2006): { numComponents = 3 }. Learns from the calibration rows and their reference values. */
export const oplec = (options) => smootherStep("OPLEC", options);
/** Area, height and peak position of bands: { bands: [[low, high], ...] (axis units), bandNames, measures: ["area", "height", "position"], baselineCorrection = true }. Fit it with pw.fitStep. */
export const spectralBandFeatures = (options) => smootherStep("SpectralBandFeatures", options);

function smootherError(error, fallback) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) {
    const trapped = typeof WebAssembly !== "undefined" && error instanceof WebAssembly.RuntimeError;
    return new PatworksError(trapped ? "ENGINE_FAILED" : fallback, trapped ? `The WebAssembly engine failed (${message}); reload to start it afresh.` : message);
  }
  const option =
    /:(InvalidOption|InvalidLambda|InvalidSincOrder|InvalidWindowLength|UnknownWavelet|BandWindows|BandNames|BandMeasures|ExpectedVector)$/.test(id) || id.startsWith("MATLAB:validators:mustBeMember");
  return new PatworksError(option ? "INVALID_OPTION" : id === "patworks:preprocessing:MissingResponse" ? "MISSING_RESPONSE" : fallback, message, { id });
}

/** Details JSON as JS values: per-row matrices as arrays of Float64Array, per-row numbers as a Float64Array. */
function smootherDetails(json) {
  const out = {};
  for (const [key, value] of Object.entries(JSON.parse(json))) {
    const name = key[0].toLowerCase() + key.slice(1);
    if (!Array.isArray(value)) out[name] = value;
    else if (value.some((v) => Array.isArray(v))) {
      out[name] = value.map((row) => (row.some((v) => typeof v === "boolean") ? row.slice() : Float64Array.from(row, (v) => v ?? NaN)));
    } else out[name] = Float64Array.from(value, (v) => v ?? NaN);
  }
  return out;
}

class FittedStep {
  #handle;

  constructor(handle, op, dataset) {
    this.#handle = handle;
    this.op = op;
    this.step = Object.freeze({ op, version: 1, ...Object.fromEntries(Object.entries(JSON.parse(handle.step)).filter(([k]) => k !== "step")) });
    const properties = JSON.parse(handle.properties);
    delete properties.step;
    this.properties = Object.freeze(properties);
    this.warnings = JSON.parse(handle.warnings);
    this.axis = dataset.axis.slice();
    this.axisUnit = dataset.axisUnit;
    this.trainIds = dataset.ids.slice();
    if (op === "SpectralBandFeatures") {
      this.featureNames = properties.OutputNames.slice();
      const measures = this.step.Measures;
      this.featureUnits = this.featureNames.map((_, k) => (measures[k % measures.length] === "position" ? dataset.axisUnit : ""));
      this.keptColumns = null;
      this.outputAxis = Float64Array.from(this.featureNames, (_, k) => k);
    } else {
      this.keptColumns = Array.from(handle.kept);
      this.outputAxis = Float64Array.from(this.keptColumns, (j) => dataset.axis[j]);
    }
  }

  #live() {
    if (!this.#handle) throw new PatworksError("STALE_HANDLE", "This fitted step was disposed.");
    return this.#handle;
  }

  #input(dataset, what) {
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", `${what} needs a dataset.`);
    if (!sameAxis(dataset.axis, this.axis)) {
      throw new PatworksError("AXIS_MISMATCH", `The step was fitted on ${describeAxis(this.axis, this.axisUnit)}; these data have ${describeAxis(dataset.axis, dataset.axisUnit)}.`);
    }
    requireFinite(dataset);
  }

  /**
   * The step applied to `dataset` (same axis as at fit): a dataset with the
   * same rows; its axis is the kept part of the axis (SIMCADerivative with
   * "crop" drops the ends), or for SpectralBandFeatures 0..k-1 with the
   * feature names in fitted.featureNames. fitted.warnings holds the fit's
   * warnings, then this transform's (OPLEC's non-positive path lengths:
   * rows returned as NaN).
   */
  async transform(dataset) {
    const handle = this.#live();
    this.#input(dataset, "transform()");
    let X;
    try {
      X = Float64Array.from(handle.transform(dataset.X, dataset.rows));
    } catch (error) {
      throw smootherError(error, "TRANSFORM_FAILED");
    }
    this.warnings = JSON.parse(handle.warnings);
    const bands = this.op === "SpectralBandFeatures";
    return new Dataset({
      ...dataset,
      axis: Float64Array.from(this.outputAxis),
      ...(bands ? { axisName: "band feature", axisUnit: "" } : {}),
      X,
    });
  }

  /**
   * What PATworks returns beside the result, for the rows of `dataset`:
   * { baseline } of the four baselines (decompose), { sigma, thresholds }
   * of WaveletDenoiser (denoise), { multiplicative, polynomial, constituent }
   * of EISC (decompose), { pathLengths } of OPLEC, { lambdas, criteria } of
   * PSplineSmoother (selectLambda), { features, peakDefined, atEdge } of
   * SpectralBandFeatures (extract: undefined positions are NaN, not an
   * error). Matrices are arrays of rows; `ids` names the rows.
   */
  async details(dataset) {
    const handle = this.#live();
    this.#input(dataset, "details()");
    try {
      return { ids: dataset.ids.slice(), ...smootherDetails(handle.details(dataset.X, dataset.rows)) };
    } catch (error) {
      throw smootherError(error, "TRANSFORM_FAILED");
    }
  }

  /** The step with every option resolved, as a recipe records it. */
  describe() {
    return { ...this.step };
  }

  /** Release the engine's copy of the fitted step. */
  dispose() {
    this.#handle?.free();
    this.#handle = null;
  }
}

/**
 * Fit one step of this section on `dataset` (PATworks' fit of one
 * transformer) and return it fitted: transform(dataset), details(dataset)
 * (decompose, denoise, pathLengths, selectLambda, extract), properties (what
 * it learned, PATworks' names: FittedHalfWidth, Kernel, FittedLambda,
 * NumBasis, FittedLevel, ActualWindow, OutputIndices, ReferenceSpectrum,
 * FittedConstituents, Loadings, Alpha, Beta, PathLengths, OutputNames, ...),
 * warnings, describe() and dispose(). EISC (without constituentSpectra) and
 * OPLEC use the dataset's reference values.
 */
export function fitStep(...args) {
  const run = async (stepValue, dataset) => {
    const op = smootherOp(stepValue);
    if (!op) {
      throw new PatworksError(
        "INVALID_OPTION",
        `fitStep takes a step of ${Object.values(SMOOTHER_STEPS).map((s) => `${s.factory}()`).join(", ")}; for the other preprocessing steps use pw.preprocess.`,
      );
    }
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "fitStep needs a dataset.");
    const supervised = supervisedSmootherOp(stepValue) !== null;
    if (supervised && dataset.y.every((v) => Number.isNaN(v))) {
      throw new PatworksError("MISSING_RESPONSE", `${op} learns from the reference values, and this dataset has none (patworks:preprocessing:MissingResponse).`, {
        id: "patworks:preprocessing:MissingResponse",
      });
    }
    requireFinite(dataset, { response: supervised });
    const { op: _op, version: _version, ...options } = stepValue;
    let handle;
    try {
      handle = xengine().SmootherFit.fit(
        JSON.stringify({ step: op, ...options }),
        dataset.X,
        supervised ? dataset.y : new Float64Array(0),
        dataset.rows,
        dataset.cols,
        Float64Array.from(dataset.axis),
      );
    } catch (error) {
      throw smootherError(error, "FIT_FAILED");
    }
    return new FittedStep(handle, op, dataset);
  };
  return viaExtras(run, this, args);
}

// ================================================== calibration transfer
//
// patworks.adaptation: DirectStandardization, PiecewiseDirectStandardization,
// SpectralSpaceTransform (paired transfer standards), XAxisInterpolator
// (resampling onto a common axis) and the reference helpers
// subtractReference, divideByReference, scaleByFactor and addOffset.
//
//   const pds = pw.piecewiseDirectStandardization({ windowLength: 7, numComponents: 2 });
//   const transfer = await pds.fit({ primary: std1, secondary: std2 });   // same samples, row for row
//   const mapped = await transfer.transform(secondaryTest);               // into the primary space
//   const predictions = await primaryModel.predict(mapped);              // or transfer.withModel(primaryModel)
//
// A fitted transfer is recorded in a recipe by transfer.describe(): the
// method, every option resolved, and the ids of the standards on each
// instrument (with their datasets' names and source digests), not the
// fitted map. pw.refitTransfer(description, { primary, secondary }) picks
// those rows by id and refits; the fit is deterministic, so the map is the
// same bit for bit. transfer.map() gives the map itself (X T + bias).

const TRANSFER_METHODS = {
  DirectStandardization: { factory: "directStandardization()", defaults: { backgroundCorrection: false } },
  PiecewiseDirectStandardization: {
    factory: "piecewiseDirectStandardization()",
    defaults: { windowLength: 25, numComponents: 2, scale: false, poolingWindow: 1, backgroundCorrection: true, storage: "dense" },
  },
  SpectralSpaceTransform: { factory: "spectralSpaceTransform()", defaults: { numComponents: 2, withMean: true, withStd: false } },
};

const TRANSFER_CODES = {
  "patworks:adaptation:SourceSize": "SHAPE_MISMATCH",
  "patworks:adaptation:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "patworks:regression:TooFewSamples": "COMPONENTS_UNAVAILABLE",
  "patworks:regression:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "patworks:adaptation:EvenSecondWindow": "INVALID_OPTION",
  "patworks:adaptation:InvalidAxis": "INVALID_AXIS",
  "patworks:adaptation:AxisSize": "INVALID_AXIS",
  "patworks:adaptation:MissingAxis": "INVALID_AXIS",
  "MATLAB:chckxy:NotEnoughPts": "INVALID_AXIS",
  "patworks:estimator:FeatureMismatch": "AXIS_MISMATCH",
  "MATLAB:validators:mustBeFinite": "NON_FINITE",
  "MATLAB:validators:mustBeNonempty": "SHAPE_MISMATCH",
  "patworks:arguments:Size": "SHAPE_MISMATCH",
  "patworks:adaptation:TooLarge": "TOO_LARGE",
};

/** An engine error of the transfer bindings, typed by its PATworks id (kept in details.id). */
function transferError(error, fallback) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) {
    // A trap (no PATworks id) can leave the module's memory unusable.
    const trapped = typeof WebAssembly !== "undefined" && error instanceof WebAssembly.RuntimeError;
    return new PatworksError(trapped ? "ENGINE_FAILED" : fallback, trapped ? `The WebAssembly engine failed (${message}); reload to start it afresh.` : message);
  }
  return new PatworksError(TRANSFER_CODES[id] ?? (id.startsWith("MATLAB:validators:") ? "INVALID_OPTION" : fallback), message, { id });
}

/**
 * Options of a transfer method, checked as PATworks' constructor checks them
 * and resolved: camelCase names (MATLAB's capitalisation works too), every
 * default filled in.
 */
function transferOptions(method, options) {
  const { factory, defaults } = TRANSFER_METHODS[method];
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `Options of ${factory} must be an object.`);
  }
  const resolved = { ...defaults };
  const seen = new Set();
  for (const [key, value] of Object.entries(options)) {
    const name = Object.keys(defaults).find((k) => k.toLowerCase() === key.toLowerCase());
    if (!name) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${factory} (${Object.keys(defaults).join(", ")}).`);
    if (seen.has(name)) throw new PatworksError("INVALID_OPTION", `${factory} got ${name} twice.`);
    seen.add(name);
    if (value !== undefined) resolved[name] = value;
  }
  for (const [name, value] of Object.entries(resolved)) {
    const fallback = defaults[name];
    if (typeof fallback === "boolean" && typeof value !== "boolean") {
      throw new PatworksError("INVALID_OPTION", `${name} of ${factory} must be true or false; got ${shown(value)}.`);
    }
    if (typeof fallback === "number" && !(Number.isInteger(value) && value >= 1)) {
      throw new PatworksError("INVALID_OPTION", `${name} of ${factory} must be a whole number of at least 1; got ${shown(value)}.`);
    }
  }
  if (method === "PiecewiseDirectStandardization") {
    if (resolved.storage !== "dense" && resolved.storage !== "band") {
      throw new PatworksError("INVALID_OPTION", `storage of ${factory} must be "dense" or "band"; got ${shown(resolved.storage)}.`);
    }
    if (resolved.poolingWindow % 2 === 0) {
      throw new PatworksError("INVALID_OPTION", "poolingWindow must be an odd full window width (patworks:adaptation:EvenSecondWindow).", {
        id: "patworks:adaptation:EvenSecondWindow",
      });
    }
  }
  // Methods registered by the wave-7 adaptation section check their own options.
  Object.assign(resolved, TRANSFER_METHODS[method].check?.(resolved, factory));
  return Object.freeze(resolved);
}

const datasetName = (dataset) => (typeof dataset.name === "string" ? dataset.name : null);

/** The rows of a dataset with NaN or infinite spectra, refused (the reference values may be missing). */
function requireFiniteSpectra(dataset, what) {
  try {
    requireFinite(dataset);
  } catch (error) {
    throw new PatworksError(error.code, `${what}: ${error.message}`, error.details);
  }
}

function checkDataset(dataset, what) {
  if (!(dataset instanceof Dataset)) {
    throw new PatworksError("INVALID_OPTION", `${what} must be a dataset (pw.datasets.load, fromCSV, new pw.Dataset(...)).`);
  }
}

class TransferTemplate {
  constructor(method, options) {
    this.method = method;
    this.options = transferOptions(method, options);
    Object.freeze(this);
  }

  /** The method and its resolved options, as a recipe records them. */
  describe() {
    return { op: this.method, version: 1, ...this.options };
  }

  /**
   * Fit on transfer standards measured on both instruments, row for row:
   * `primary` (the instrument the model was calibrated on; PATworks'
   * Metadata.XSource) and `secondary` (PATworks' X). Both must have the same
   * rows and the same axis (resample one with pw.interpolateAxis first).
   */
  fit(...args) {
    const run = async function (standards) {
      if (!standards || typeof standards !== "object" || !("primary" in standards) || !("secondary" in standards)) {
        throw new PatworksError(
          "INVALID_OPTION",
          "fit() needs { primary, secondary }: the transfer standards measured on the primary instrument and the same samples, row for row, on the secondary.",
        );
      }
      const { primary, secondary } = standards;
      checkDataset(primary, "primary");
      checkDataset(secondary, "secondary");
      if (primary.rows !== secondary.rows) {
        throw new PatworksError(
          "SHAPE_MISMATCH",
          `The primary standards have ${primary.rows} rows and the secondary ${secondary.rows}: the same samples are needed on both instruments, row for row (patworks:adaptation:SourceSize).`,
          { id: "patworks:adaptation:SourceSize" },
        );
      }
      if (!sameAxis(primary.axis, secondary.axis)) {
        throw new PatworksError(
          "AXIS_MISMATCH",
          `The two instruments' standards are on different axes (${describeAxis(primary.axis, primary.axisUnit)}; ${describeAxis(secondary.axis, secondary.axisUnit)}): resample one onto the other's axis with pw.interpolateAxis first.`,
        );
      }
      // An id on both instruments in different rows would pair the wrong
      // spectra; ids that differ entirely (two naming schemes) are trusted.
      const primaryRow = new Map(primary.ids.map((id, i) => [id, i]));
      const crossed = secondary.ids.filter((id, i) => primaryRow.has(id) && primaryRow.get(id) !== i);
      if (crossed.length) {
        throw new PatworksError(
          "PAIRING_MISMATCH",
          `Standards are paired row for row, but ${crossed.slice(0, 5).join(", ")}${crossed.length > 5 ? ", ..." : ""} sit in different rows on the two instruments; put them in the same order (secondary.select(primary.ids)).`,
          { ids: crossed },
        );
      }
      requireFiniteSpectra(primary, "primary standards");
      requireFiniteSpectra(secondary, "secondary standards");
      const o = this.options;
      const fit = {
        DirectStandardization: () => xengine().TransferModel.fitDirect(secondary.X, primary.X, primary.rows, primary.cols, o.backgroundCorrection),
        PiecewiseDirectStandardization: () =>
          xengine().TransferModel.fitPiecewise(secondary.X, primary.X, primary.rows, primary.cols, o.windowLength, o.numComponents, o.scale, o.poolingWindow, o.backgroundCorrection),
        SpectralSpaceTransform: () => xengine().TransferModel.fitSpectralSpace(secondary.X, primary.X, primary.rows, primary.cols, o.numComponents, o.withMean, o.withStd),
      }[this.method] ?? (() => TRANSFER_METHODS[this.method].fit(o, primary, secondary));
      let handle;
      try {
        handle = fit();
      } catch (error) {
        throw transferError(error, "FIT_FAILED");
      }
      return new FittedTransfer(this, handle, primary, secondary);
    };
    return viaExtras(run, this, args);
  }
}

class FittedTransfer {
  #handle;

  constructor(template, handle, primary, secondary) {
    this.#handle = handle;
    this.method = template.method;
    this.options = template.options;
    this.axis = Float64Array.from(primary.axis);
    this.axisUnit = primary.axisUnit;
    const part = (d) => ({ name: datasetName(d), ids: d.ids.slice(), ...(d.source?.sha256 ? { sha256: d.source.sha256 } : {}) });
    this.standards = { count: primary.rows, primary: part(primary), secondary: part(secondary) };
    // PATworks' warnings (PDS windows with fewer stable components, SST constant variables).
    this.warnings = handle.warnings;
    this.unstableWindows = handle.unstableWindows;
    // TOP, DOP and CCA (wave-7 adaptation section): their fitted properties.
    if (handle.details !== undefined) this.details = JSON.parse(handle.details);
  }

  #live() {
    if (!this.#handle) throw new PatworksError("STALE_HANDLE", "This fitted transfer was disposed.");
    return this.#handle;
  }

  /** Map secondary spectra into the primary space: a dataset with the same rows, ids, roles and references. */
  async transform(dataset) {
    const handle = this.#live();
    checkDataset(dataset, "transform()");
    if (!sameAxis(dataset.axis, this.axis)) {
      throw new PatworksError(
        "AXIS_MISMATCH",
        `The transfer was fitted on ${describeAxis(this.axis, this.axisUnit)}; these data have ${describeAxis(dataset.axis, dataset.axisUnit)}.`,
      );
    }
    requireFiniteSpectra(dataset, "transform()");
    let X;
    try {
      X = Float64Array.from(handle.transform(dataset.X, dataset.rows));
    } catch (error) {
      throw transferError(error, "TRANSFORM_FAILED");
    }
    return new Dataset({ ...dataset, X });
  }

  /** The map as a dense matrix: transform(X) = X T + bias, T row-major (cols x cols). */
  map() {
    const handle = this.#live();
    let T;
    try {
      T = Float64Array.from(handle.denseMap());
    } catch (error) {
      throw transferError(error, "MAP_FAILED");
    }
    return { T, bias: Float64Array.from(handle.bias), size: handle.columns };
  }

  /** For a recipe: method, resolved options and the standards' ids (see pw.refitTransfer). */
  describe() {
    const axis = this.axis;
    return {
      op: this.method,
      version: 1,
      ...this.options,
      standards: {
        count: this.standards.count,
        primary: { ...this.standards.primary, ids: this.standards.primary.ids.slice() },
        secondary: { ...this.standards.secondary, ids: this.standards.secondary.ids.slice() },
        axis: { count: axis.length, first: axis[0], last: axis[axis.length - 1], unit: this.axisUnit, values: Array.from(axis) },
      },
    };
  }

  /**
   * A model of the primary instrument applied to secondary spectra:
   * predict(dataset) and diagnostics(dataset, options) map first, then call
   * the fitted pipeline's own.
   */
  withModel(fitted) {
    if (!fitted || typeof fitted.predict !== "function" || !fitted.axis) {
      throw new PatworksError("INVALID_OPTION", "withModel() needs a fitted pipeline (await template.fit(primaryCalibration)).");
    }
    if (!sameAxis(fitted.axis, this.axis)) {
      throw new PatworksError("AXIS_MISMATCH", "The model and the transfer are on different axes.");
    }
    return Object.freeze({
      transfer: this,
      model: fitted,
      predict: async (dataset) => fitted.predict(await this.transform(dataset)),
      diagnostics: async (dataset, options) => fitted.diagnostics(await this.transform(dataset), options),
    });
  }

  /** Release the engine's copy of the map. */
  dispose() {
    this.#handle?.free();
    this.#handle = null;
  }
}

/** Direct standardization (Wang, Veltkamp & Kowalski 1991): one global least-squares map; { backgroundCorrection }. */
export const directStandardization = (options = {}) => new TransferTemplate("DirectStandardization", options);
/**
 * Piecewise direct standardization: a local PLS map per variable from the
 * secondary variables within windowLength (a half-width) of it;
 * { windowLength: 25, numComponents: 2, scale: false, poolingWindow: 1, backgroundCorrection: true, storage: "dense" }.
 */
export const piecewiseDirectStandardization = (options = {}) => new TransferTemplate("PiecewiseDirectStandardization", options);
/** Spectral space transformation (Du et al. 2011): { numComponents: 2, withMean: true, withStd: false }. */
export const spectralSpaceTransform = (options = {}) => new TransferTemplate("SpectralSpaceTransform", options);

/** A transfer template from describe() output (its standards are ignored). */
export function transferTemplate(description) {
  const { op, version, standards, ...options } = description ?? {};
  if (!Object.hasOwn(TRANSFER_METHODS, op ?? "")) {
    throw new PatworksError("INVALID_OPTION", `Unknown transfer method ${shown(op)}; known: ${Object.keys(TRANSFER_METHODS).join(", ")}.`);
  }
  if (version !== undefined && version !== 1) throw new PatworksError("INVALID_OPTION", `This engine reads version 1 transfers; got version ${shown(version)}.`);
  return new (TRANSFER_METHODS[op].Template ?? TransferTemplate)(op, options);
}

/**
 * Refit a transfer recorded by describe(): its standards are taken from
 * `primary` and `secondary` by their recorded ids, in the recorded order.
 */
export async function refitTransfer(description, { primary, secondary } = {}) {
  const template = transferTemplate(description);
  const recorded = description.standards;
  const idList = (ids) => Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string");
  if (!idList(recorded?.primary?.ids) || !idList(recorded?.secondary?.ids)) {
    throw new PatworksError("INVALID_OPTION", "refitTransfer() needs the standards' ids that describe() records (lists of id strings).");
  }
  const values = recorded.axis?.values;
  if (!Array.isArray(values) || !values.every((v) => typeof v === "number")) {
    throw new PatworksError("INVALID_OPTION", "refitTransfer() needs the axis values that describe() records.");
  }
  checkDataset(primary, "primary");
  checkDataset(secondary, "secondary");
  if (!sameAxis(primary.axis, values)) {
    throw new PatworksError("AXIS_MISMATCH", "These data are not on the axis the transfer was fitted on.");
  }
  return template.fit({ primary: primary.select(recorded.primary.ids), secondary: secondary.select(recorded.secondary.ids) });
}

const INTERPOLATION_METHODS = ["linear", "cubic", "pchip"];

/**
 * Resample spectra onto a common axis (patworks.adaptation.XAxisInterpolator):
 * { commonXAxis (required: at least two strictly monotonic values; the output
 * columns follow its order), method: "cubic" (not-a-knot spline, MATLAB
 * spline) | "pchip" | "linear", left, right }. Grid points below / above the
 * input axis get `left` / `right`: NaN by default, a number, or null for the
 * spectrum's own end value (MATLAB []). Nothing is extrapolated.
 *
 * `input` is a dataset (returns a dataset on commonXAxis, same rows) or
 * { X, rows, cols, axis } with `axis` one value per column or one axis per
 * row (rows x cols, row-major), returning { X, rows, cols, axis }. Each
 * input axis must be strictly monotonic; a descending (wavenumber) axis is
 * fine.
 */
export function interpolateAxis(input, options = {}) {
  onlyOptions("interpolateAxis()", options, ["commonXAxis", "method", "left", "right"]);
  const { commonXAxis, method = "cubic", left = NaN, right = NaN } = options;
  if (!(Array.isArray(commonXAxis) || ArrayBuffer.isView(commonXAxis)) || !Array.from(commonXAxis).every((v) => typeof v === "number" && Number.isFinite(v))) {
    throw new PatworksError("INVALID_OPTION", "commonXAxis must be a list of finite numbers.");
  }
  if (!INTERPOLATION_METHODS.includes(method)) throw new PatworksError("INVALID_OPTION", `method must be "linear", "cubic" or "pchip"; got ${shown(method)}.`);
  for (const [name, value] of [["left", left], ["right", right]]) {
    if (value !== null && typeof value !== "number") {
      throw new PatworksError("INVALID_OPTION", `${name} must be a number (NaN by default) or null for the end value (patworks:adaptation:InvalidFill).`, {
        id: "patworks:adaptation:InvalidFill",
      });
    }
  }
  const isDataset = input instanceof Dataset;
  const { X, rows, cols } = plainMatrix(input, "interpolateAxis()", ", axis");
  const given = input.axis ?? [];
  if (!(Array.isArray(given) || ArrayBuffer.isView(given)) || !Array.from(given).every((v) => typeof v === "number")) {
    throw new PatworksError("INVALID_OPTION", "The axis must be a list of numbers: one per column, or one per value of X (an axis per row).");
  }
  const axis = Float64Array.from(given);
  const grid = Float64Array.from(commonXAxis);
  let out;
  try {
    out = Float64Array.from(engine.interpolateAxis(X, rows, cols, axis, grid, method, left ?? undefined, right ?? undefined));
  } catch (error) {
    throw transferError(error, "INTERPOLATION_FAILED");
  }
  if (!isDataset) return { X: out, rows, cols: grid.length, axis: grid };
  return new Dataset({ ...input, axis: grid, X: out });
}

/** { X, rows, cols } of a dataset or a plain matrix object, checked: X.length must be rows * cols. */
function plainMatrix(input, name, extra = "") {
  if (input instanceof Dataset) return { X: input.X, rows: input.rows, cols: input.cols };
  const { X, rows, cols } = input ?? {};
  const count = (v) => Number.isSafeInteger(v) && v >= 0;
  if (!(X instanceof Float64Array) || !count(rows) || !count(cols)) {
    throw new PatworksError("INVALID_OPTION", `${name} needs a dataset or { X: Float64Array, rows, cols${extra} } with whole-number rows and cols.`);
  }
  if (X.length !== rows * cols) {
    throw new PatworksError("SHAPE_MISMATCH", `${name}: X has ${X.length} values, not rows x cols = ${rows} x ${cols}.`, { id: "patworks:arguments:Size" });
  }
  return { X, rows, cols };
}

/**
 * A reference value, MATLAB-shaped: a number; a flat list (one value per
 * variable, e.g. a reference spectrum); or nested lists [[...]] read as a
 * MATLAB matrix: 1 x cols, rows x 1 (one value per spectrum) or rows x cols.
 * Returns { at(i, j) }, checked against the spectra's shape (implicit
 * expansion) as PATworks' metadataArray does.
 */
function referenceArray(value, name, rows, cols) {
  const fail = (message, id = "patworks:adaptation:InvalidMetadataValue") => new PatworksError("INVALID_OPTION", `${message} (${id})`, { id });
  // MATLAB's metadataArray takes logical values as 0 and 1.
  const numeric = (v) => typeof v === "number" || typeof v === "boolean";
  let shape;
  let data;
  if (numeric(value)) {
    shape = [1, 1];
    data = [Number(value)];
  } else if ((ArrayBuffer.isView(value) && !(value instanceof DataView)) || (Array.isArray(value) && value.every(numeric))) {
    data = Array.from(value, Number);
    shape = [1, data.length];
  } else if (Array.isArray(value) && value.length && value.every((r) => (Array.isArray(r) || ArrayBuffer.isView(r)) && Array.from(r).every(numeric))) {
    const width = value[0].length;
    if (!value.every((r) => r.length === width)) throw fail(`${name} rows must have equal lengths.`);
    shape = [value.length, width];
    data = value.flatMap((r) => Array.from(r, Number));
  } else {
    throw fail(`${name} must be a real numeric scalar or nonempty two-dimensional array.`);
  }
  if (!data.length) throw fail(`${name} must be a real numeric scalar or nonempty two-dimensional array.`);
  if (data.length > 1 && !data.every(Number.isFinite)) throw fail(`Array-valued ${name} must contain only finite values.`);
  const [r, c] = shape;
  if ((r !== 1 && r !== rows) || (c !== 1 && c !== cols)) {
    throw new PatworksError("SHAPE_MISMATCH", `${name} is ${r} x ${c}; the spectra are ${rows} x ${cols} (it must be a scalar, 1 x ${cols}, ${rows} x 1 or ${rows} x ${cols}).`, {
      id: "MATLAB:sizeDimensionsMustMatch",
    });
  }
  return { data, at: (i, j) => data[(r === 1 ? 0 : i) * c + (c === 1 ? 0 : j)] };
}

function referenceHelper(name, key, operation, check) {
  return (input, value) => {
    const { X, rows, cols } = plainMatrix(input, `${name}()`);
    const reference = referenceArray(value, key, rows, cols);
    check?.(reference);
    const out = new Float64Array(rows * cols);
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) out[i * cols + j] = operation(X[i * cols + j], reference.at(i, j));
    return input instanceof Dataset ? new Dataset({ ...input, X: out }) : { ...input, X: out };
  };
}

/** X - reference (patworks.adaptation.subtractReference): a blank or background spectrum, one value per spectrum, or a matrix. */
export const subtractReference = referenceHelper("subtractReference", "reference", (x, r) => x - r);
/** X ./ reference (divideByReference), e.g. single-beam intensities to transmittance; zeros are refused. */
export const divideByReference = referenceHelper("divideByReference", "reference", (x, r) => x / r, (reference) => {
  if (reference.data.some((v) => v === 0)) {
    throw new PatworksError("INVALID_OPTION", "Reference values must be nonzero (patworks:adaptation:ZeroReference).", { id: "patworks:adaptation:ZeroReference" });
  }
});
/** X .* factor (scaleByFactor), e.g. a dilution or path-length factor per spectrum. */
export const scaleByFactor = referenceHelper("scaleByFactor", "factor", (x, f) => x * f);
/** X + offset (addOffset). */
export const addOffset = referenceHelper("addOffset", "offset", (x, o) => x + o);

// ============================== wave 7: adaptation, registration, variogram, kernel test, NAS
//
// Ports of patworks.adaptation's TransferOrthogonalProjection,
// DynamicOrthogonalProjection, CanonicalCorrelationTransfer,
// LoadingSpaceStandardization, SpectralRegistration,
// PiecewiseSpectralRegistration, MetadataFunctionTransformer and
// checkMetadataFunction; patworks.monitoring's variogram,
// kernelTwoSampleTest and replayReferenceRun; patworks.detection's
// fitNetAnalyteSignal and applyNetAnalyteSignal (Rust: transfer_projection,
// lss, registration, variogram, kernel_two_sample, net_analyte,
// reference_run; JavaScript only for the metadata functions).
//
// TOP, DOP and CCA are transfer methods of the section above: templates with
// fit({ primary, secondary }), and fitted transfers with transform, map,
// withModel, describe (pw.refitTransfer reads them) and dispose; their fitted
// properties are in `details`. TOP and DOP remove directions from any
// spectrum, of either instrument: refit the model on transformed calibration
// spectra (as PATworks' tests do) before transfer.withModel(model).
//
//   const top = await pw.transferOrthogonalProjection({ basis: "differences", numComponents: 5 }).fit({ primary: std1, secondary: std2 });
//   const model = await pw.pipeline(pw.pls({ components: 4 })).fit(await top.transform(calibration));
//   const predictions = await top.withModel(model).predict(secondaryTest);

const ADAPTATION_CODES = {
  "patworks:adaptation:InvalidComponents": "INVALID_OPTION",
  "patworks:adaptation:InvalidKernelWidth": "INVALID_OPTION",
  "patworks:adaptation:SourceWidth": "SHAPE_MISMATCH",
  "patworks:adaptation:MissingResponses": "MISSING_RESPONSES",
  "patworks:adaptation:MissingSourceResponses": "MISSING_RESPONSES",
  "patworks:adaptation:InvalidResponses": "NON_FINITE",
  "patworks:adaptation:MissingTemperature": "MISSING_TEMPERATURE",
  "patworks:adaptation:InvalidTemperature": "INVALID_TEMPERATURE",
  "patworks:adaptation:TemperatureSize": "SHAPE_MISMATCH",
  "patworks:adaptation:TemperatureOutOfRange": "OUT_OF_RANGE",
  "patworks:adaptation:ReferenceOutOfRange": "INVALID_OPTION",
  "patworks:adaptation:MissingSampleIDs": "INVALID_LABELS",
  "patworks:adaptation:InvalidSampleIDs": "INVALID_LABELS",
  "patworks:adaptation:SampleIDsSize": "SHAPE_MISMATCH",
  "patworks:adaptation:TooFewLevels": "INVALID_DESIGN",
  "patworks:adaptation:IncompleteDesign": "INVALID_DESIGN",
  "patworks:adaptation:RegistrationAxis": "AXIS_MISMATCH",
  "patworks:adaptation:RegistrationUnits": "AXIS_MISMATCH",
  "patworks:adaptation:RegistrationSupport": "INVALID_OPTION",
  "patworks:adaptation:RegistrationReference": "SHAPE_MISMATCH",
  "patworks:adaptation:NoSpectralStructure": "FLAT_SPECTRUM",
  "patworks:adaptation:AnchorWindows": "INVALID_OPTION",
  "patworks:adaptation:AnchorSettings": "INVALID_OPTION",
  "patworks:adaptation:AnchorNames": "INVALID_OPTION",
  "patworks:adaptation:ReferenceAnchor": "UNRESOLVED_ANCHOR",
  "patworks:adaptation:UnresolvedAnchor": "UNRESOLVED_ANCHOR",
  "patworks:adaptation:InvalidFunction": "INVALID_OPTION",
  "patworks:adaptation:FunctionSignature": "INVALID_OPTION",
  "patworks:adaptation:MetadataNames": "INVALID_OPTION",
  "patworks:adaptation:MissingMetadata": "NO_METADATA",
  "patworks:adaptation:OutputContract": "OUTPUT_CONTRACT",
  "patworks:monitoring:VariogramLength": "TOO_FEW_ROWS",
  "patworks:monitoring:VariogramMaxLag": "INVALID_OPTION",
  "patworks:monitoring:VariogramMass": "SHAPE_MISMATCH",
  "patworks:monitoring:VariogramInput": "INVALID_INPUT",
  "patworks:monitoring:VariogramZeroMean": "ZERO_MEAN",
  "patworks:monitoring:KernelWidth": "SHAPE_MISMATCH",
  "patworks:monitoring:KernelBandwidth": "INVALID_OPTION",
  "patworks:monitoring:KernelSpecimens": "INVALID_LABELS",
  "patworks:monitoring:KernelUnits": "TOO_FEW_ROWS",
  "patworks:monitoring:KernelMemory": "TOO_LARGE",
  "patworks:monitoring:KernelScale": "NON_FINITE",
  "patworks:detection:NASWidth": "SHAPE_MISMATCH",
  "patworks:detection:NASRank": "COMPONENTS_UNAVAILABLE",
  "patworks:detection:UnresolvedNAS": "UNRESOLVED_NAS",
  "patworks:detection:NASRange": "NON_FINITE",
  "patworks:detection:NASModel": "INVALID_MODEL",
  "patworks:io:FeatureAxis": "AXIS_MISMATCH",
  "patworks:estimator:NotFitted": "NOT_FITTED",
};
// TOP, DOP and CCA errors come through transferError.
Object.assign(TRANSFER_CODES, ADAPTATION_CODES);

/** An engine (or JavaScript-side) error of this section, typed by its PATworks id. */
function adaptationError(error, fallback = "ADAPTATION_FAILED") {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) {
    const trapped = typeof WebAssembly !== "undefined" && error instanceof WebAssembly.RuntimeError;
    return new PatworksError(trapped ? "ENGINE_FAILED" : fallback, trapped ? `The WebAssembly engine failed (${message}); reload to start it afresh.` : message);
  }
  const code = ADAPTATION_CODES[id] ?? TRANSFER_CODES[id] ?? (id === "MATLAB:validators:mustBeFinite" ? "NON_FINITE" : id.startsWith("MATLAB:validators:") ? "INVALID_OPTION" : fallback);
  return new PatworksError(code, message, { id });
}

/** A PatworksError with a PATworks id appended to its message. */
const adaptationFail = (id, message) => adaptationError(new Error(`${message} (${id})`));

function adaptationCall(run, fallback) {
  try {
    return run();
  } catch (error) {
    throw adaptationError(error, fallback);
  }
}

/** Options by camelCase name (PATworks' capitalisation accepted), unknown names refused, defaults filled in. */
function adaptationOptions(what, options, defaults) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `Options of ${what} must be an object.`);
  }
  const out = { ...defaults };
  const seen = new Map();
  for (const [key, value] of Object.entries(options)) {
    const name = Object.keys(defaults).find((k) => k.toLowerCase() === key.toLowerCase());
    if (!name) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${what} (${Object.keys(defaults).join(", ")}).`);
    if (seen.has(name)) throw new PatworksError("INVALID_OPTION", `${what} got ${name} twice ("${seen.get(name)}" and "${key}"): names ignore case.`);
    seen.set(name, key);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

const adaptationWhole = (value, minimum) => typeof value === "number" && Number.isInteger(value) && value >= minimum;
const positiveFinite = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;

function requireWhole(what, name, value, minimum) {
  if (!adaptationWhole(value, minimum)) {
    throw adaptationFail(minimum > 0 ? "MATLAB:validators:mustBePositive" : "MATLAB:validators:mustBeNonnegative", `${name} of ${what} must be a whole number of at least ${minimum}; got ${shown(value)}.`);
  }
}

function requireBoolean(what, name, value) {
  if (typeof value !== "boolean") throw adaptationFail("MATLAB:validators:mustBeA", `${name} of ${what} must be true or false; got ${shown(value)}.`);
}

/**
 * Spectra as { X (row-major copy), rows, cols, axis, axisUnit, ids, dataset }:
 * a Dataset, { X, rows, cols } or a list of rows (a flat list of numbers is
 * one column, as MATLAB's [a; b; c]).
 */
function spectraOf(input, what) {
  if (input instanceof Dataset) {
    return { X: Float64Array.from(input.X), rows: input.rows, cols: input.cols, axis: Float64Array.from(input.axis), axisUnit: input.axisUnit, ids: input.ids, dataset: input };
  }
  if (Array.isArray(input) || (ArrayBuffer.isView(input) && !(input instanceof DataView))) {
    const list = Array.from(input);
    if (list.length && list.every((v) => typeof v === "number")) return { X: Float64Array.from(list), rows: list.length, cols: 1, axis: null, axisUnit: null, ids: null, dataset: null };
    if (!list.length || !list.every((row) => Array.isArray(row) || ArrayBuffer.isView(row))) {
      throw new PatworksError("INVALID_INPUT", `${what} must be a dataset, { X, rows, cols }, a list of rows or a list of numbers.`);
    }
    const cols = list[0].length;
    if (!list.every((row) => row.length === cols)) throw adaptationFail("patworks:arguments:Size", `${what}: every row must have the same length.`);
    const X = new Float64Array(list.length * cols);
    list.forEach((row, i) => {
      Array.from(row).forEach((v, j) => {
        if (typeof v !== "number" && v !== null) throw new PatworksError("INVALID_INPUT", `${what} must hold numbers.`);
        X[i * cols + j] = v === null ? NaN : v;
      });
    });
    return { X, rows: list.length, cols, axis: null, axisUnit: null, ids: null, dataset: null };
  }
  const { X, rows, cols } = plainMatrix(input, what);
  return { X: Float64Array.from(X), rows, cols, axis: input.axis ? Float64Array.from(input.axis) : null, axisUnit: input.axisUnit ?? null, ids: input.ids ?? null, dataset: null };
}

/** A list of rows of a row-major block (a typed array or a list). */
const rowList = (X, rows, cols) => Array.from({ length: rows }, (_, i) => Array.from(X.slice(i * cols, (i + 1) * cols)));

/** A result like its input: a Dataset (same rows, `axis`) or { X, rows, cols }. */
function likeInput(source, X, cols, axis) {
  if (source.dataset) return new Dataset({ ...source.dataset, X, axis: axis ?? source.dataset.axis });
  return { X, rows: source.rows, cols, ...(axis ? { axis } : {}) };
}

/** Labels (strings or numbers, one per row) as 0-based codes in order of first appearance, or sorted (`sorted`). */
function adaptationLabelCodes(labels, rows, what, id, sorted = false) {
  if (!Array.isArray(labels) && !ArrayBuffer.isView(labels)) throw adaptationFail(id, `${what} must be a list of labels (strings or numbers), one per row.`);
  const list = Array.from(labels);
  const numbers = list.every((v) => typeof v === "number");
  const strings = list.every((v) => typeof v === "string");
  if (!(numbers || strings) || list.some((v) => (numbers ? Number.isNaN(v) : v === ""))) {
    throw adaptationFail(id, `${what} must be strings or numbers (not mixed), with no missing labels.`);
  }
  if (list.length !== rows) return { size: list.length };
  let distinct = [...new Set(list)];
  if (sorted) distinct = numbers ? distinct.sort((a, b) => a - b) : distinct.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const code = new Map(distinct.map((v, k) => [v, k]));
  return { codes: Uint32Array.from(list, (v) => code.get(v)), distinct, counts: distinct.map((d) => list.filter((v) => v === d).length) };
}

// ------------------------------------------------- TOP, CCA and DOP

function checkTopOptions(o, factory) {
  if (o.basis !== "means" && o.basis !== "differences") throw adaptationFail("MATLAB:validators:mustBeMember", `basis of ${factory} must be "means" or "differences"; got ${shown(o.basis)}.`);
  if (o.numComponents !== null && !adaptationWhole(o.numComponents, 1)) {
    throw adaptationFail("patworks:adaptation:InvalidComponents", `numComponents of ${factory} must be a positive whole number or null (PATworks' []); got ${shown(o.numComponents)}.`);
  }
}

function checkCcaOptions(o, factory) {
  const count = o.numCanonical;
  if (count === Infinity) return { numCanonical: null };
  if (count !== null && !adaptationWhole(count, 1)) {
    throw adaptationFail("patworks:adaptation:InvalidComponents", `numCanonical of ${factory} must be a positive whole number, Infinity or null (all pairs); got ${shown(count)}.`);
  }
}

function checkDopOptions(o, factory) {
  if (o.kernelScale !== null && !positiveFinite(o.kernelScale)) {
    throw adaptationFail("patworks:adaptation:InvalidKernelWidth", `kernelScale of ${factory} must be null (Silverman's rule) or a positive finite number; got ${shown(o.kernelScale)}.`);
  }
}

/**
 * DOP fits on unpaired data: `primary` holds the calibration spectra with
 * their reference values (PATworks' Metadata.XSource and YSource), and
 * `secondary` a few samples measured under the new conditions, with
 * reference values (X and y). The two may have different rows.
 */
class DopTemplate extends TransferTemplate {
  fit(...args) {
    const run = async function (data) {
      if (!data || typeof data !== "object" || !("primary" in data) || !("secondary" in data)) {
        throw new PatworksError(
          "INVALID_OPTION",
          "fit() needs { primary, secondary }: the calibration spectra with reference values (primary instrument) and new-condition samples with reference values (secondary).",
        );
      }
      const { primary, secondary } = data;
      checkDataset(primary, "primary");
      checkDataset(secondary, "secondary");
      if (!sameAxis(primary.axis, secondary.axis)) {
        throw adaptationFail("patworks:adaptation:SourceWidth", `The calibration and new-condition spectra are on different axes (${describeAxis(primary.axis, primary.axisUnit)}; ${describeAxis(secondary.axis, secondary.axisUnit)}).`);
      }
      requireFiniteSpectra(primary, "calibration spectra");
      requireFiniteSpectra(secondary, "new-condition spectra");
      // No reference values at all is PATworks' missing y / YSource.
      if (secondary.y.every(Number.isNaN)) throw adaptationFail("patworks:adaptation:MissingResponses", "The new-condition samples (secondary) need reference values.");
      if (primary.y.every(Number.isNaN)) throw adaptationFail("patworks:adaptation:MissingSourceResponses", "The calibration spectra (primary) need reference values (PATworks' Metadata.YSource).");
      const o = this.options;
      let handle;
      try {
        handle = xengine().ProjectionTransfer.fitDop(secondary.X, secondary.rows, secondary.cols, secondary.y, primary.X, primary.rows, primary.y, o.numComponents, o.kernelScale ?? NaN);
      } catch (error) {
        throw transferError(error, "FIT_FAILED");
      }
      const fitted = new FittedTransfer(this, handle, primary, secondary);
      fitted.standards.count = secondary.rows;
      return fitted;
    };
    return viaExtras(run, this, args);
  }
}

Object.assign(TRANSFER_METHODS, {
  TransferOrthogonalProjection: {
    factory: "transferOrthogonalProjection()",
    defaults: { basis: "means", numComponents: null },
    check: checkTopOptions,
    fit: (o, primary, secondary) => xengine().ProjectionTransfer.fitTop(secondary.X, primary.X, primary.rows, primary.cols, o.basis, o.numComponents ?? NaN),
  },
  CanonicalCorrelationTransfer: {
    factory: "canonicalCorrelationTransfer()",
    defaults: { numComponents: 3, numCanonical: null },
    check: checkCcaOptions,
    fit: (o, primary, secondary) => xengine().ProjectionTransfer.fitCca(secondary.X, primary.X, primary.rows, primary.cols, o.numComponents, o.numCanonical ?? NaN),
  },
  DynamicOrthogonalProjection: {
    factory: "dynamicOrthogonalProjection()",
    defaults: { numComponents: 2, kernelScale: null },
    check: checkDopOptions,
    Template: DopTemplate,
  },
});

/**
 * Transfer by orthogonal projection (TOP, Andrew and Fearn 2004): the
 * directions in which the instruments differ, from paired standards,
 * removed from every spectrum (X (I - P P')); { basis: "means" (the mean
 * instrument difference, one direction) | "differences" (SVD of the paired
 * differences primary - secondary), numComponents: null (1 for "means", 2
 * for "differences") }. details: { xLoadings, singularValues }.
 */
export const transferOrthogonalProjection = (options = {}) => new TransferTemplate("TransferOrthogonalProjection", options);
/**
 * Dynamic orthogonal projection (DOP, Zeaiter, Roger and Bellon-Maurel
 * 2006): fit({ primary: calibration (with reference values), secondary:
 * new-condition samples (with reference values) }); each new sample's
 * virtual standard is the Gaussian-kernel average (in the response) of the
 * calibration spectra, and the leading numComponents directions of the
 * new-minus-virtual differences are removed; { numComponents: 2,
 * kernelScale: null (Silverman's rule 1.06 sd(y) m^(-1/5); 1 for a constant
 * response) }. details: { xLoadings, singularValues, virtualStandards,
 * effectiveKernelScale }.
 */
export const dynamicOrthogonalProjection = (options = {}) => new DopTemplate("DynamicOrthogonalProjection", options);
/**
 * Canonical correlation transfer (Fan et al. 2008): A principal components
 * of each instrument's centred standards, correlated; secondary spectra map
 * to SourceMean + (x - TargetMean) Weights Loadings; { numComponents: 3 (at
 * most the standards minus one), numCanonical: null (all pairs; Infinity
 * too) }. details: { canonicalCorrelations, weights, loadings, sourceMean,
 * targetMean }.
 */
export const canonicalCorrelationTransfer = (options = {}) => new TransferTemplate("CanonicalCorrelationTransfer", options);

// --------------------------------------- loading space standardization

const LSS_DEFAULTS = { numComponents: 2, polynomialOrder: 2, referenceTemperature: null, extrapolation: "error", levelTolerance: 0 };

/** One temperature per row (or one number for all, at transform), checked as PATworks' temperatureVector. */
function temperatureList(value, what) {
  if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) {
    throw adaptationFail("patworks:adaptation:MissingTemperature", `${what} needs the temperature of every spectrum: { temperature: [...] } (one per row).`);
  }
  const list = typeof value === "number" ? [value] : Array.isArray(value) || ArrayBuffer.isView(value) ? Array.from(value) : null;
  if (!list || !list.every((v) => typeof v === "number" && Number.isFinite(v))) {
    throw adaptationFail("patworks:adaptation:InvalidTemperature", `${what}: the temperature must be a finite real numeric vector.`);
  }
  return Float64Array.from(list);
}

class LssTemplate {
  constructor(options) {
    const o = adaptationOptions("loadingSpaceStandardization()", options, LSS_DEFAULTS);
    const what = "loadingSpaceStandardization()";
    requireWhole(what, "numComponents", o.numComponents, 1);
    requireWhole(what, "polynomialOrder", o.polynomialOrder, 1);
    if (o.referenceTemperature !== null && !(typeof o.referenceTemperature === "number" && Number.isFinite(o.referenceTemperature))) {
      throw adaptationFail("MATLAB:validators:mustBeFinite", `referenceTemperature of ${what} must be null (the median level) or a finite number; got ${shown(o.referenceTemperature)}.`);
    }
    if (!["error", "warn", "allow"].includes(o.extrapolation)) throw adaptationFail("MATLAB:validators:mustBeMember", `extrapolation of ${what} must be "error", "warn" or "allow"; got ${shown(o.extrapolation)}.`);
    if (!(typeof o.levelTolerance === "number" && Number.isFinite(o.levelTolerance) && o.levelTolerance >= 0)) {
      throw adaptationFail("MATLAB:validators:mustBeNonnegative", `levelTolerance of ${what} must be a finite number of at least 0; got ${shown(o.levelTolerance)}.`);
    }
    this.options = Object.freeze(o);
    Object.freeze(this);
  }

  describe() {
    return { op: "LoadingSpaceStandardization", version: 1, ...this.options };
  }

  /**
   * Fit on a designed set: `design` (a dataset: the same samples measured at
   * several temperatures), `sampleIds` (one label per row, strings or
   * numbers; default design.groups) and `temperature` (one per row). Every
   * sample must be measured at every level; replicates are averaged.
   */
  fit(...args) {
    const run = async (design, { sampleIds, temperature } = {}) => {
      checkDataset(design, "fit()");
      requireFiniteSpectra(design, "designed spectra");
      const t = temperatureList(temperature, "fit()");
      if (t.length !== design.rows) throw adaptationFail("patworks:adaptation:TemperatureSize", `The temperature must hold one value per designed spectrum (${design.rows}), not ${t.length}.`);
      const labels = sampleIds ?? design.groups;
      if (labels === undefined || labels === null || (Array.isArray(labels) && labels.length === 0)) {
        throw adaptationFail("patworks:adaptation:MissingSampleIDs", "fit() needs sampleIds (or design.groups): rows with the same label are one sample at several temperatures.");
      }
      const coded = adaptationLabelCodes(labels, design.rows, "sampleIds", "patworks:adaptation:InvalidSampleIDs", true);
      if (!coded.codes) throw adaptationFail("patworks:adaptation:SampleIDsSize", `sampleIds must hold one label per designed spectrum (${design.rows}), not ${coded.size}.`);
      const o = this.options;
      const handle = adaptationCall(
        () => xengine().LssModel.fit(design.X, design.rows, design.cols, coded.codes, t, o.numComponents, o.polynomialOrder, o.referenceTemperature ?? NaN, o.extrapolation, o.levelTolerance),
        "FIT_FAILED",
      );
      return new FittedLss(this, handle, design, Array.from(labels), Array.from(t));
    };
    return viaExtras(run, this, args);
  }
}

class FittedLss {
  #handle;

  constructor(template, handle, design, sampleIds, temperature) {
    this.#handle = handle;
    this.options = template.options;
    this.axis = Float64Array.from(design.axis);
    this.axisUnit = design.axisUnit;
    const d = JSON.parse(handle.details);
    Object.assign(this, d);
    this.design = { name: datasetName(design), ids: design.ids.slice(), sampleIds, temperature, ...(design.source?.sha256 ? { sha256: design.source.sha256 } : {}) };
  }

  #live() {
    if (!this.#handle) throw new PatworksError("STALE_HANDLE", "This fitted loading space standardization was disposed.");
    return this.#handle;
  }

  /** The p x A loadings at a temperature, as a list of rows. */
  loadingsAt(temperature) {
    const handle = this.#live();
    return rowList(Float64Array.from(handle.loadings(temperature)), this.axis.length, this.options.numComponents);
  }

  /** { data (spectra at the reference temperature, same rows), warnings }. */
  async standardize(input, { temperature } = {}) {
    const handle = this.#live();
    const s = spectraOf(input, "transform()");
    if (s.dataset && !sameAxis(s.axis, this.axis)) {
      throw adaptationFail("patworks:estimator:FeatureMismatch", `The standardization was fitted on ${describeAxis(this.axis, this.axisUnit)}; these data have ${describeAxis(s.axis, s.axisUnit)}.`);
    }
    if (s.cols !== this.axis.length) throw adaptationFail("patworks:estimator:FeatureMismatch", `Expected ${this.axis.length} variables, received ${s.cols}.`);
    const t = temperatureList(temperature, "transform()");
    if (!s.X.every(Number.isFinite)) throw adaptationFail("MATLAB:validators:mustBeFinite", "transform(): the spectra must be finite.");
    const out = adaptationCall(() => handle.transform(s.X, s.rows, t), "TRANSFORM_FAILED");
    try {
      return { data: likeInput(s, Float64Array.from(out.X), s.cols), warnings: Array.from(out.warnings) };
    } finally {
      out.free();
    }
  }

  /** Spectra measured at `temperature` (one per row, or one number) converted to the reference temperature. */
  async transform(input, options = {}) {
    return (await this.standardize(input, options)).data;
  }

  /** Options, the designed set (ids, sample labels, temperatures) and the axis, for a recipe. */
  describe() {
    const axis = this.axis;
    return {
      op: "LoadingSpaceStandardization",
      version: 1,
      ...this.options,
      design: { ...this.design, ids: this.design.ids.slice(), sampleIds: this.design.sampleIds.slice(), temperature: this.design.temperature.slice() },
      axis: { count: axis.length, first: axis[0], last: axis[axis.length - 1], unit: this.axisUnit, values: Array.from(axis) },
    };
  }

  dispose() {
    this.#handle?.free();
    this.#handle = null;
  }
}

/**
 * Loading space standardization (LSS; Chen, Morris and Martin 2005):
 * spectra measured at any temperature in a designed range converted to the
 * spectrum at a reference temperature. fit(design, { sampleIds, temperature
 * }); fitted.transform(data, { temperature }); options { numComponents: 2,
 * polynomialOrder: 2, referenceTemperature: null (median designed level),
 * extrapolation: "error" | "warn" | "allow", levelTolerance: 0 }. The
 * temperature may be any measured continuous variable.
 */
export const loadingSpaceStandardization = (options = {}) => new LssTemplate(options);

// ------------------------------------------------------ registration

/** The dataset's axis and units as registration needs them (PATworks: XAxis and XAxisUnits). */
function registrationContext(dataset, what) {
  checkDataset(dataset, what);
  if (typeof dataset.axisUnit !== "string" || dataset.axisUnit.trim() === "") {
    throw adaptationFail("patworks:adaptation:RegistrationUnits", `${what}: registration needs the axis units (dataset.axisUnit), e.g. "nm".`);
  }
  requireFiniteSpectra(dataset, what);
}

function checkRegisteredAxis(fitted, dataset, what) {
  registrationContext(dataset, what);
  if (!sameAxis(dataset.axis, fitted.axis)) throw adaptationFail("patworks:adaptation:RegistrationAxis", "Prediction coordinates must equal the fitted axis.");
  if (dataset.axisUnit !== fitted.axisUnit) throw adaptationFail("patworks:adaptation:RegistrationUnits", `Prediction axis units changed (${shown(fitted.axisUnit)} at fit, ${shown(dataset.axisUnit)} here).`);
}

function referenceOption(value, what) {
  if (value === null) return new Float64Array(0);
  if (!(Array.isArray(value) || ArrayBuffer.isView(value)) || !Array.from(value).every((v) => typeof v === "number" && Number.isFinite(v)) || value.length === 0) {
    throw adaptationFail("MATLAB:validators:mustBeFinite", `reference of ${what} must be null (the mean calibration spectrum) or a list of finite numbers, one per variable.`);
  }
  return Float64Array.from(value);
}

const REGISTRATION_DEFAULTS = { maxShift: 1, reference: null, searchPoints: 21, shiftTolerance: 1e-5 };

class RegistrationTemplate {
  constructor(options) {
    const what = "spectralRegistration()";
    const o = adaptationOptions(what, options, REGISTRATION_DEFAULTS);
    if (!positiveFinite(o.maxShift)) throw adaptationFail("MATLAB:validators:mustBePositive", `maxShift of ${what} must be a positive finite number; got ${shown(o.maxShift)}.`);
    if (!adaptationWhole(o.searchPoints, 3)) throw adaptationFail("MATLAB:validators:mustBeGreaterThanOrEqual", `searchPoints of ${what} must be a whole number of at least 3; got ${shown(o.searchPoints)}.`);
    if (!positiveFinite(o.shiftTolerance)) throw adaptationFail("MATLAB:validators:mustBePositive", `shiftTolerance of ${what} must be a positive finite number; got ${shown(o.shiftTolerance)}.`);
    referenceOption(o.reference, what);
    this.options = Object.freeze({ ...o, reference: o.reference === null ? null : Object.freeze(Array.from(o.reference)) });
    Object.freeze(this);
  }

  describe() {
    return { op: "SpectralRegistration", version: 1, ...this.options, reference: this.options.reference?.slice() ?? null };
  }

  /** Fit on calibration spectra (a dataset with axis units): the reference is their mean unless given. */
  fit(...args) {
    const run = async (dataset) => {
      registrationContext(dataset, "fit()");
      const o = this.options;
      const handle = adaptationCall(
        () => xengine().RegistrationModel.fit(dataset.X, dataset.rows, dataset.cols, dataset.axis, o.maxShift, referenceOption(o.reference, "spectralRegistration()"), o.searchPoints, o.shiftTolerance),
        "FIT_FAILED",
      );
      return new FittedRegistration(this, handle, dataset, "SpectralRegistration");
    };
    return viaExtras(run, this, args);
  }
}

class FittedRegistration {
  #handle;

  constructor(template, handle, dataset, op, names) {
    this.#handle = handle;
    this.op = op;
    this.options = template.options;
    this.axis = Float64Array.from(dataset.axis);
    this.axisUnit = dataset.axisUnit;
    this.outputAxis = Float64Array.from(handle.outputAxis);
    this.referenceSpectrum = Float64Array.from(handle.referenceSpectrum);
    if (names) {
      this.anchorNames = names;
      this.referencePositions = Array.from(handle.referencePositions);
    }
  }

  #live() {
    if (!this.#handle) throw new PatworksError("STALE_HANDLE", "This fitted registration was disposed.");
    return this.#handle;
  }

  #run(dataset, strict) {
    const handle = this.#live();
    checkRegisteredAxis(this, dataset, strict ? "transform()" : "register()");
    const out = adaptationCall(() => (this.anchorNames ? handle.register(dataset.X, dataset.rows, strict) : handle.register(dataset.X, dataset.rows)), "TRANSFORM_FAILED");
    try {
      return { data: new Dataset({ ...dataset, axis: Float64Array.from(this.outputAxis), X: Float64Array.from(out.X) }), details: JSON.parse(out.json) };
    } finally {
      out.free();
    }
  }

  /** Aligned spectra on outputAxis (MaxShift cropped at each end). */
  async transform(dataset) {
    return this.#run(dataset, true).data;
  }

  /**
   * Aligned spectra and per-spectrum diagnostics: SpectralRegistration gives
   * { data, shifts, objective, atBoundary, outputAxis, axisUnit };
   * PiecewiseSpectralRegistration gives { data (NaN rows for unresolved
   * anchors), anchorNames, referencePositions, observedPositions,
   * displacements, anchorStatus, candidatePositions, validRows, outputAxis,
   * axisUnit }, rows as lists in the dataset's row order.
   */
  async register(dataset) {
    const { data, details } = this.#run(dataset, false);
    const common = { ids: dataset.ids.slice(), outputAxis: Float64Array.from(this.outputAxis), axisUnit: this.axisUnit };
    if (!this.anchorNames) return { data, shifts: details.shifts, objective: details.objective, atBoundary: details.atBoundary, ...common };
    const na = this.anchorNames.length;
    const observed = details.positions.map((row) => row.map(nanOf));
    const status = rowList(details.status, dataset.rows, na);
    return {
      data,
      anchorNames: this.anchorNames.slice(),
      referencePositions: this.referencePositions.slice(),
      observedPositions: observed,
      displacements: observed.map((row) => row.map((v, k) => v - this.referencePositions[k])),
      anchorStatus: status,
      candidatePositions: rowList(details.candidates, dataset.rows, na),
      validRows: status.map((row) => row.every((s) => s === "matched")),
      ...common,
    };
  }

  describe() {
    const axis = this.axis;
    return {
      op: this.op,
      version: 1,
      ...this.options,
      reference: this.options.reference?.slice() ?? null,
      axis: { count: axis.length, first: axis[0], last: axis[axis.length - 1], unit: this.axisUnit, values: Array.from(axis) },
    };
  }

  dispose() {
    this.#handle?.free();
    this.#handle = null;
  }
}

/**
 * Constant axis shift of each spectrum against a reference
 * (patworks.adaptation.SpectralRegistration): fit(calibration) takes the mean
 * spectrum as reference; transform(data) finds the shift within ±maxShift
 * axis units that best matches it (grid of searchPoints shifts, then
 * fminbnd) and resamples, dropping maxShift at each end of the axis;
 * register(data) adds the shifts. { maxShift: 1, reference: null,
 * searchPoints: 21, shiftTolerance: 1e-5 }. Needs dataset.axisUnit.
 */
export const spectralRegistration = (options = {}) => new RegistrationTemplate(options);

const PIECEWISE_DEFAULTS = { anchorWindows: null, maxShift: 1, polarity: "max", minProminence: 0, anchorNames: null, reference: null };

/** A scalar or one value per anchor (PATworks' perAnchor). */
function perAnchor(value, count, check, what) {
  const list = Array.isArray(value) ? value.slice() : [value];
  if (list.length === 1) return Array(count).fill(list[0]).map((v) => check(v));
  if (list.length !== count) throw adaptationFail("patworks:adaptation:AnchorSettings", `${what}: supply a scalar or one value per anchor (${count}).`);
  return list.map((v) => check(v));
}

class PiecewiseRegistrationTemplate {
  constructor(options) {
    const what = "piecewiseSpectralRegistration()";
    const o = adaptationOptions(what, options, PIECEWISE_DEFAULTS);
    const windows = o.anchorWindows;
    const pairs = Array.isArray(windows) && windows.every((w) => Array.isArray(w) && w.length === 2 && w.every((v) => typeof v === "number" && Number.isFinite(v)));
    if (!pairs || windows.length < 2 || windows.some((w) => w[0] >= w[1]) || windows.some((w, k) => k > 0 && w[0] <= windows[k - 1][1])) {
      throw adaptationFail("patworks:adaptation:AnchorWindows", "anchorWindows: supply at least two disjoint [low, high] anchor windows in increasing physical order.");
    }
    const n = windows.length;
    const names = o.anchorNames ?? Array.from({ length: n }, (_, k) => `Anchor ${k + 1}`);
    if (!Array.isArray(names) || names.length !== n || !names.every((s) => typeof s === "string" && s.trim() !== "") || new Set(names).size !== n) {
      throw adaptationFail("patworks:adaptation:AnchorNames", "anchorNames: supply one distinct name per anchor window.");
    }
    if (!positiveFinite(o.maxShift)) throw adaptationFail("MATLAB:validators:mustBePositive", `maxShift of ${what} must be a positive finite number; got ${shown(o.maxShift)}.`);
    const polarity = perAnchor(o.polarity, n, (v) => {
      if (v !== "max" && v !== "min") throw adaptationFail("MATLAB:validators:mustBeMember", `polarity must be "max" or "min"; got ${shown(v)}.`);
      return v;
    }, "polarity");
    const minProminence = perAnchor(o.minProminence, n, (v) => {
      if (!(typeof v === "number" && Number.isFinite(v) && v >= 0)) throw adaptationFail("MATLAB:validators:mustBeNonnegative", `minProminence must be a finite number of at least 0; got ${shown(v)}.`);
      return v;
    }, "minProminence");
    referenceOption(o.reference, what);
    this.options = Object.freeze({
      anchorWindows: Object.freeze(windows.map((w) => Object.freeze(w.slice()))),
      maxShift: o.maxShift,
      polarity: Object.freeze(polarity),
      minProminence: Object.freeze(minProminence),
      anchorNames: Object.freeze(names.slice()),
      reference: o.reference === null ? null : Object.freeze(Array.from(o.reference)),
    });
    Object.freeze(this);
  }

  describe() {
    const o = this.options;
    return { op: "PiecewiseSpectralRegistration", version: 1, ...o, anchorWindows: o.anchorWindows.map((w) => w.slice()), polarity: o.polarity.slice(), minProminence: o.minProminence.slice(), anchorNames: o.anchorNames.slice(), reference: o.reference?.slice() ?? null };
  }

  /** Fit on calibration spectra: locate the anchor peaks of their mean (or of `reference`). */
  fit(...args) {
    const run = async (dataset) => {
      registrationContext(dataset, "fit()");
      const o = this.options;
      const handle = adaptationCall(
        () =>
          xengine().PiecewiseRegistrationModel.fit(
            dataset.X, dataset.rows, dataset.cols, dataset.axis, Float64Array.from(o.anchorWindows.flat()), o.maxShift,
            JSON.stringify(o.polarity), Float64Array.from(o.minProminence), referenceOption(o.reference, "piecewiseSpectralRegistration()"), JSON.stringify(o.anchorNames),
          ),
        "FIT_FAILED",
      );
      return new FittedRegistration(this, handle, dataset, "PiecewiseSpectralRegistration", o.anchorNames.slice());
    };
    return viaExtras(run, this, args);
  }
}

/**
 * Peak-anchored registration whose shift varies along the axis
 * (patworks.adaptation.PiecewiseSpectralRegistration): one peak (or dip)
 * per anchor window, found within ±maxShift of its reference position; the
 * displacement is interpolated linearly between anchors (constant beyond the
 * outer ones). transform(data) refuses a spectrum with a missing or
 * ambiguous anchor (UNRESOLVED_ANCHOR); register(data) gives NaN rows and the
 * anchor statuses instead. { anchorWindows: [[low, high], ...] (required, at
 * least two, disjoint, increasing), maxShift: 1, polarity: "max" | "min" (or
 * one per window), minProminence: 0 (or one per window), anchorNames,
 * reference: null }.
 */
export const piecewiseSpectralRegistration = (options = {}) => new PiecewiseRegistrationTemplate(options);

// ----------------------------------- metadata functions (JavaScript only)

const METADATA_HELPERS = { subtractReference: "reference", divideByReference: "reference", scaleByFactor: "factor", addOffset: "offset" };
const helperFunction = (name) => ({ subtractReference, divideByReference, scaleByFactor, addOffset })[name];

/** PATworks' metadataNames: a name or a list of unique MATLAB field names, not X or y. */
function metadataNameList(value) {
  const fail = (message) => adaptationFail("patworks:adaptation:MetadataNames", message);
  const list = value === undefined || value === null ? [] : typeof value === "string" ? [value] : Array.isArray(value) ? value.slice() : null;
  if (!list || !list.every((v) => typeof v === "string")) throw fail("metadataFields must be a name or a list of names.");
  if (!list.every((v) => /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(v))) throw fail("Metadata names must be valid nonempty MATLAB structure field names.");
  if (new Set(list).size !== list.length) throw fail("Metadata names must be unique.");
  if (list.some((v) => v === "X" || v === "y")) throw fail("X and y are reserved and cannot be requested as metadata.");
  return list;
}

/** PATworks' resolveFunction: the call convention, checked without calling the function. */
function resolveMetadataFunction(func, names) {
  let helper = null;
  if (typeof func === "string") {
    const short = func.replace(/^patworks\.adaptation\./, "");
    if (!Object.hasOwn(METADATA_HELPERS, short)) throw adaptationFail("patworks:adaptation:InvalidFunction", `func must be a JavaScript function or a helper name (${Object.keys(METADATA_HELPERS).join(", ")}); got ${shown(func)}.`);
    helper = short;
  } else if (typeof func === "function") {
    helper = Object.keys(METADATA_HELPERS).find((name) => helperFunction(name) === func) ?? null;
  } else {
    throw adaptationFail("patworks:adaptation:InvalidFunction", "func must be a JavaScript function (matrix, metadata) => matrix, or a helper name.");
  }
  if (helper) {
    const key = METADATA_HELPERS[helper];
    if (names.length !== 1 || names[0] !== key) throw adaptationFail("patworks:adaptation:FunctionSignature", `${helper} requires exactly the declared metadata name ${key}.`);
    return { style: "builtin", key, call: helperFunction(helper), name: helper };
  }
  // fn.length counts the parameters before a default or rest one: 0 is
  // taken as variadic (PATworks' varargin), 1 as (X), 2 as (X, metadata).
  const count = func.length;
  if (count === 1 && names.length === 0) return { style: "one", call: func };
  if (count === 2) return { style: "struct", call: func };
  if (count === 0) return { style: names.length === 0 ? "one" : "struct", call: func };
  throw adaptationFail("patworks:adaptation:FunctionSignature", "A custom func must accept (matrix, metadata), or only the matrix when metadataFields is empty.");
}

/** PATworks' applyFunction: only the declared fields of `metadata` reach the function. */
function applyMetadataFunction(config, names, X, metadata) {
  const selected = {};
  for (const name of names) if (metadata && Object.hasOwn(metadata, name)) selected[name] = metadata[name];
  if (config.style === "builtin") {
    if (!Object.hasOwn(selected, config.key)) throw adaptationFail("patworks:adaptation:MissingMetadata", `The requested metadata field ${config.key} was not supplied.`);
    return config.call(X, selected[config.key]);
  }
  return config.style === "one" ? config.call(X) : config.call(X, selected);
}

/** The value a metadata function received: a copy of the dataset, or { X, rows, cols }. */
function metadataInput(s) {
  return s.dataset ? new Dataset({ ...s.dataset, X: Float64Array.from(s.X) }) : { X: Float64Array.from(s.X), rows: s.rows, cols: s.cols };
}

/** A function's result as { X, rows, cols } (a Dataset, { X, rows, cols } or a list of rows), or null when it is not a numeric matrix. */
function metadataOutput(value) {
  try {
    if (value instanceof Dataset) return { X: value.X, rows: value.rows, cols: value.cols, dataset: value };
    if (value && typeof value === "object" && !Array.isArray(value) && "X" in value) {
      const { X, rows, cols } = plainMatrix(value, "the function's result");
      return { X, rows, cols };
    }
    if (Array.isArray(value)) {
      const s = spectraOf(value, "the function's result");
      return { X: s.X, rows: s.rows, cols: s.cols };
    }
  } catch {
    return null;
  }
  return null;
}

class MetadataFunctionTemplate {
  constructor({ func, metadataFields = [], validate = true, ...rest } = {}) {
    if (Object.keys(rest).length) throw new PatworksError("INVALID_OPTION", `"${Object.keys(rest)[0]}" is not an option of metadataFunction() (func, metadataFields, validate).`);
    if (typeof validate !== "boolean") throw adaptationFail("MATLAB:validators:mustBeA", "validate must be true or false.");
    this.func = func;
    this.metadataFields = metadataFields;
    this.validate = validate;
    Object.freeze(this);
  }

  /** Nothing is learned and func is not called: checks the names and the call convention (and with validate, the input). */
  fit(input) {
    const names = metadataNameList(this.metadataFields);
    const config = resolveMetadataFunction(this.func, names);
    let width = 0;
    if (this.validate) {
      const s = spectraOf(input, "fit()");
      if (!s.X.every(Number.isFinite)) throw adaptationFail("MATLAB:validators:mustBeFinite", "fit(): the spectra must be finite.");
      width = s.cols;
    }
    return new FittedMetadataFunction(this, names, config, width);
  }

  /** fit(input) then transform(input, { metadata }). */
  fitTransform(input, options = {}) {
    return this.fit(input).transform(input, options);
  }

  describe() {
    return { op: "MetadataFunctionTransformer", version: 1, func: typeof this.func === "string" ? this.func : (this.func?.name ?? "anonymous"), metadataFields: metadataNameList(this.metadataFields), validate: this.validate };
  }
}

class FittedMetadataFunction {
  #config;

  constructor(template, names, config, width) {
    this.#config = config;
    this.func = template.func;
    this.metadataFields = Object.freeze(names.slice());
    this.validate = template.validate;
    this.numFeaturesIn = width;
    Object.freeze(this);
  }

  /**
   * Call the function on `input` with the declared fields of `metadata`;
   * returns its result as a dataset when the input was one and the columns
   * are kept, else { X, rows, cols }. With validate false the input reaches
   * the function unchanged and its result is returned as it is.
   */
  transform(input, { metadata = {} } = {}) {
    if (metadata === null || typeof metadata !== "object") throw new PatworksError("INVALID_OPTION", "metadata must be an object of named values.");
    if (!this.validate) return applyMetadataFunction(this.#config, this.metadataFields, input, metadata);
    const s = spectraOf(input, "transform()");
    if (s.cols !== this.numFeaturesIn) throw adaptationFail("patworks:estimator:FeatureMismatch", `Expected ${this.numFeaturesIn} variables, received ${s.cols}.`);
    if (!s.X.every(Number.isFinite)) throw adaptationFail("MATLAB:validators:mustBeFinite", "transform(): the spectra must be finite.");
    const result = applyMetadataFunction(this.#config, this.metadataFields, metadataInput(s), metadata);
    const out = metadataOutput(result);
    if (!out) return result;
    if (s.dataset && out.rows === s.rows && out.cols === s.cols) return new Dataset({ ...s.dataset, X: Float64Array.from(out.X) });
    return { X: Float64Array.from(out.X), rows: out.rows, cols: out.cols };
  }

  describe() {
    return { op: "MetadataFunctionTransformer", version: 1, func: typeof this.func === "string" ? this.func : (this.func?.name ?? "anonymous"), metadataFields: this.metadataFields.slice(), validate: this.validate };
  }
}

/**
 * Your own function as a step whose values are passed per call
 * (patworks.adaptation.MetadataFunctionTransformer): { func: (matrix,
 * metadata) => matrix, or (matrix) => matrix without metadataFields, or a
 * helper name "subtractReference" | "divideByReference" (field "reference"),
 * "scaleByFactor" ("factor"), "addOffset" ("offset") or the pw function
 * itself; metadataFields: names of the fields of transform's `metadata`
 * passed to func (no others, X and y reserved); validate: true }. The
 * function gets a dataset (or { X, rows, cols }) copy and returns a dataset,
 * { X, rows, cols } or a list of rows. Nothing is evaluated from text.
 */
export const metadataFunction = (options = {}) => new MetadataFunctionTemplate(options);

/**
 * Run a metadata function once as metadataFunction() would, every field of
 * `metadata` passed, and check its result: a finite numeric matrix with the
 * rows of `input` (and its columns, unless preserveFeatures is false);
 * OUTPUT_CONTRACT otherwise (patworks.adaptation.checkMetadataFunction).
 * Returns the result as transform() does.
 */
export function checkMetadataFunction(func, input, { metadata = {}, preserveFeatures = true, ...rest } = {}) {
  if (Object.keys(rest).length) throw new PatworksError("INVALID_OPTION", `"${Object.keys(rest)[0]}" is not an option of checkMetadataFunction() (metadata, preserveFeatures).`);
  if (typeof preserveFeatures !== "boolean") throw adaptationFail("MATLAB:validators:mustBeA", "preserveFeatures must be true or false.");
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) throw new PatworksError("INVALID_OPTION", "metadata must be an object of named values.");
  const s = spectraOf(input, "checkMetadataFunction()");
  const template = new MetadataFunctionTemplate({ func, metadataFields: Object.keys(metadata) });
  const fitted = template.fit(input);
  const result = applyMetadataFunction(resolveMetadataFunction(func, fitted.metadataFields), fitted.metadataFields, metadataInput(s), metadata);
  const out = metadataOutput(result);
  if (!out || out.rows === 0 || out.cols === 0 || !Array.from(out.X).every((v) => typeof v === "number" && Number.isFinite(v))) {
    throw adaptationFail("patworks:adaptation:OutputContract", "The function must return a finite real numeric two-dimensional array.");
  }
  if (out.rows !== s.rows) throw adaptationFail("patworks:adaptation:OutputContract", "The function must preserve the input sample count.");
  if (preserveFeatures && out.cols !== s.cols) throw adaptationFail("patworks:adaptation:OutputContract", "The function must preserve the input feature count.");
  if (s.dataset && out.cols === s.cols) return new Dataset({ ...s.dataset, X: Float64Array.from(out.X) });
  return { X: Float64Array.from(out.X), rows: out.rows, cols: out.cols };
}

// ------------------------------------------------------------ variogram

const VARIOGRAM_DEFAULTS = { maxLag: null, relative: true, mass: null, nuggetLags: 5, spacing: 1, numIncrements: 1 };

/**
 * The process variogram of a series measured at equal intervals and Gy's
 * sampling-error variances (patworks.monitoring.variogram): `series` is a
 * list of numbers (one series) or a list of rows (one series per column,
 * rows in process order). Options { maxLag: null (floor(N/2)), relative:
 * true, mass: null (equal), nuggetLags: 5, spacing: 1, numIncrements: 1 }.
 * Returns { lag, distance, V, numPairs, nugget, nuggetTruncated, sill,
 * range, systematic, stratified, random, lotMean, heterogeneity, ... }: one
 * series gives lists and numbers, several give lists of rows and one value
 * per series.
 */
export function variogram(...args) {
  const run = async (series, options = {}) => {
    const o = adaptationOptions("variogram()", options, VARIOGRAM_DEFAULTS);
    const what = "variogram()";
    let rows;
    let cols;
    let data;
    let vector = false;
    if (Array.isArray(series) || ArrayBuffer.isView(series)) {
      const list = Array.from(series);
      if (list.every((v) => typeof v === "number")) {
        vector = true;
        rows = list.length;
        cols = 1;
        data = Float64Array.from(list);
      } else if (list.every((r) => Array.isArray(r) || ArrayBuffer.isView(r)) && list.every((r) => Array.from(r).every((v) => typeof v === "number"))) {
        rows = list.length;
        cols = list[0]?.length ?? 0;
        if (list.some((r) => r.length !== cols) || list.some((r) => Array.from(r).some((v) => Array.isArray(v)))) throw adaptationFail("patworks:monitoring:VariogramInput", "The series must be a vector or a matrix with one series per column.");
        data = Float64Array.from(list.flatMap((r) => Array.from(r)));
        // A single row is a series, as in MATLAB.
        if (rows === 1) {
          vector = true;
          rows = cols;
          cols = 1;
        }
      } else {
        throw adaptationFail("patworks:monitoring:VariogramInput", "The series must be a list of numbers or a list of rows of numbers (one series per column).");
      }
    } else {
      throw adaptationFail("patworks:monitoring:VariogramInput", "The series must be a list of numbers or a list of rows of numbers (one series per column).");
    }
    if (!data.length) throw adaptationFail("MATLAB:validators:mustBeNonempty", "The series must not be empty.");
    if (!data.every(Number.isFinite)) throw adaptationFail("MATLAB:validators:mustBeFinite", "The series must be finite.");
    if (o.maxLag !== null) requireWhole(what, "maxLag", o.maxLag, 1);
    requireBoolean(what, "relative", o.relative);
    requireWhole(what, "nuggetLags", o.nuggetLags, 2);
    if (!positiveFinite(o.spacing)) throw adaptationFail("MATLAB:validators:mustBePositive", `spacing of ${what} must be a positive finite number.`);
    requireWhole(what, "numIncrements", o.numIncrements, 1);
    let mass = new Float64Array(0);
    if (o.mass !== null) {
      const list = Array.isArray(o.mass) || ArrayBuffer.isView(o.mass) ? Array.from(o.mass) : [o.mass];
      if (!list.every((v) => positiveFinite(v))) throw adaptationFail("MATLAB:validators:mustBePositive", "mass must hold positive finite numbers.");
      if (list.length !== rows) throw adaptationFail("patworks:monitoring:VariogramMass", `Mass must hold one positive value per increment (${rows}).`);
      mass = Float64Array.from(list);
    }
    const json = adaptationCall(() => xengine().variogram(data, rows, cols, o.maxLag ?? NaN, o.relative, mass, o.nuggetLags, o.spacing, o.numIncrements), "MONITORING_FAILED");
    const r = JSON.parse(json);
    const column = (m) => (vector ? m.map((row) => row[0]) : m);
    const scalar = (list) => (vector ? nanOf(list[0]) : list.map(nanOf));
    return {
      lag: r.lag,
      distance: r.lag.map((j) => j * o.spacing),
      V: column(r.V),
      numPairs: r.numPairs,
      nugget: scalar(r.nugget),
      nuggetTruncated: vector ? r.nuggetTruncated[0] : r.nuggetTruncated,
      sill: scalar(r.sill),
      range: scalar(r.range),
      systematic: column(r.systematic),
      stratified: column(r.stratified),
      random: scalar(r.random),
      lotMean: scalar(r.lotMean),
      heterogeneity: column(r.heterogeneity),
      relative: o.relative,
      nuggetLags: r.nuggetLags,
      spacing: o.spacing,
      numIncrements: o.numIncrements,
    };
  };
  return viaExtras(run, this, args);
}

// ------------------------------------------------------- kernel two-sample

const KERNEL_TEST_DEFAULTS = { referenceSpecimenIds: null, newSpecimenIds: null, kernelScale: null, numPermutations: 0, seed: 2300, maxKernelBytes: 256 * 1024 * 1024 };

/**
 * Do two sets of spectra come from the same distribution
 * (patworks.monitoring.kernelTwoSampleTest)? The unbiased squared maximum
 * mean discrepancy with a Gaussian kernel, and with numPermutations a
 * permutation p-value. `reference` and `incoming`: datasets, { X, rows,
 * cols }, lists of rows, or lists of numbers (one variable). Options {
 * referenceSpecimenIds, newSpecimenIds (both or neither: replicate scans are
 * averaged per specimen), kernelScale: null (pooled median distance),
 * numPermutations: 0, seed: 2300, maxKernelBytes: 256 MiB }. The subsets of
 * the permutations are drawn from MATLAB's mt19937ar stream, but not by
 * MATLAB's randperm: p-values match PATworks' in distribution, not draw for
 * draw.
 */
export function kernelTwoSampleTest(...args) {
  const run = async (reference, incoming, options = {}) => {
    const o = adaptationOptions("kernelTwoSampleTest()", options, KERNEL_TEST_DEFAULTS);
    const what = "kernelTwoSampleTest()";
    const a = spectraOf(reference, "reference");
    const b = spectraOf(incoming, "incoming");
    if (a.cols !== b.cols) throw adaptationFail("patworks:monitoring:KernelWidth", "Both matrices must contain the same features.");
    let scale = o.kernelScale;
    if (Array.isArray(scale) || ArrayBuffer.isView(scale)) {
      if (scale.length !== 1) throw adaptationFail("patworks:monitoring:KernelBandwidth", "Supply one positive kernel bandwidth.");
      scale = scale[0];
    }
    if (scale !== null && !positiveFinite(scale)) throw adaptationFail("MATLAB:validators:mustBePositive", `kernelScale of ${what} must be null or a positive finite number; got ${shown(scale)}.`);
    requireWhole(what, "numPermutations", o.numPermutations, 0);
    if (!adaptationWhole(o.seed, 0) || o.seed > 4294967295) throw adaptationFail("MATLAB:validators:mustBeLessThanOrEqual", `seed of ${what} must be a whole number from 0 to 4294967295; got ${shown(o.seed)}.`);
    requireWhole(what, "maxKernelBytes", o.maxKernelBytes, 1);
    const useIds = o.referenceSpecimenIds !== null;
    if (useIds !== (o.newSpecimenIds !== null)) throw adaptationFail("patworks:monitoring:KernelSpecimens", "Supply specimen identifiers for both populations.");
    let groups = [new Uint32Array(0), new Uint32Array(0)];
    let ids = [[], []];
    let counts = [Array(a.rows).fill(1), Array(b.rows).fill(1)];
    if (useIds) {
      const coded = [
        [o.referenceSpecimenIds, a.rows],
        [o.newSpecimenIds, b.rows],
      ].map(([labels, rows]) => {
        const c = adaptationLabelCodes(labels, rows, "specimen IDs", "patworks:monitoring:KernelSpecimens");
        if (!c.codes) throw adaptationFail("patworks:monitoring:KernelSpecimens", `Supply one specimen ID per row (${rows} rows, ${c.size} IDs).`);
        return c;
      });
      const shared = coded[0].distinct.map(String).filter((id) => coded[1].distinct.map(String).includes(id));
      if (shared.length) throw adaptationFail("patworks:monitoring:KernelSpecimens", `A specimen occurs in both populations (${shared.slice(0, 5).join(", ")}).`);
      groups = coded.map((c) => c.codes);
      ids = coded.map((c) => c.distinct.map(String));
      counts = coded.map((c) => c.counts);
    }
    if (!a.X.every(Number.isFinite) || !b.X.every(Number.isFinite)) throw adaptationFail("MATLAB:validators:mustBeFinite", "The spectra must be finite.");
    const json = adaptationCall(
      () => xengine().kernelTwoSampleTest(a.X, a.rows, b.X, b.rows, a.cols, useIds, groups[0], groups[1], o.numPermutations, scale ?? NaN, o.seed, o.maxKernelBytes),
      "MONITORING_FAILED",
    );
    const r = JSON.parse(json);
    const permuted = o.numPermutations > 0;
    return {
      mmd2: r.mmd2,
      pValue: permuted ? r.pValue : null,
      extremeCount: permuted ? r.extremeCount : null,
      kernel: "Gaussian",
      bandwidth: r.bandwidth,
      kernelScale: r.bandwidth,
      bandwidthMethod: r.bandwidthMethod,
      bandwidthUnits: "Euclidean distance in input feature units",
      unit: useIds ? "specimen" : "row",
      referenceUnits: r.referenceUnits,
      newUnits: r.newUnits,
      referenceScans: a.rows,
      newScans: b.rows,
      referenceSpecimenIds: ids[0],
      newSpecimenIds: ids[1],
      referenceScanCounts: counts[0],
      newScanCounts: counts[1],
      nullStatistics: r.nullStatistics,
      numPermutations: o.numPermutations,
      seed: o.seed,
      estimatedPairwiseBytes: r.estimatedPairwiseBytes,
    };
  };
  return viaExtras(run, this, args);
}

// ------------------------------------------------------ net analyte signal

/**
 * A net analyte signal detector (patworks.detection.fitNetAnalyteSignal):
 * the mean of the `reference` spectra (containing the analyte) with
 * everything the uncentred `background` (blank) spectra can explain
 * removed; signal 1 for the mean reference. Options { evaluationBlanks
 * (blanks kept apart, for the blank RMS and SignalToError),
 * numBackgroundComponents: null (the numerical rank of the blanks) }.
 * Inputs: datasets (their axis is recorded and checked when applying),
 * { X, rows, cols } or lists of rows. Returns the model as plain data
 * (kind "NetAnalyteSignal", version 1), to keep in a recipe.
 */
export function fitNetAnalyteSignal(...args) {
  const run = async (reference, background, options = {}) => {
    const o = adaptationOptions("fitNetAnalyteSignal()", options, { evaluationBlanks: null, numBackgroundComponents: null });
    const r = spectraOf(reference, "reference");
    const b = spectraOf(background, "background");
    if (b.cols !== r.cols) throw adaptationFail("patworks:detection:NASWidth", "Reference and background spectra must share a spectral grid.");
    if (r.axis && b.axis && !sameAxis(r.axis, b.axis)) throw adaptationFail("patworks:io:FeatureAxis", "The reference and background spectra are on different axes.");
    let blanks = { X: new Float64Array(0), rows: 0 };
    if (o.evaluationBlanks !== null) {
      blanks = spectraOf(o.evaluationBlanks, "evaluationBlanks");
      if (blanks.cols !== r.cols) throw adaptationFail("patworks:detection:NASWidth", "Evaluation blanks must have the same channels as the reference.");
    }
    if (o.numBackgroundComponents !== null) requireWhole("fitNetAnalyteSignal()", "numBackgroundComponents", o.numBackgroundComponents, 0);
    const json = adaptationCall(
      () => xengine().fitNetAnalyteSignal(r.X, r.rows, b.X, b.rows, r.cols, blanks.X, blanks.rows, o.numBackgroundComponents ?? NaN),
      "FIT_FAILED",
    );
    const m = JSON.parse(json);
    return Object.freeze({
      kind: "NetAnalyteSignal",
      version: 1,
      numFeatures: r.cols,
      axis: r.axis ? Array.from(r.axis) : null,
      axisUnit: r.axis ? r.axisUnit : null,
      ...m,
      blankRMS: nanOf(m.blankRMS),
    });
  };
  return viaExtras(run, this, args);
}

/**
 * Score spectra with a fitted net analyte signal model
 * (applyNetAnalyteSignal): { signal (1 = the mean reference), signalToError
 * (NaN unless the blank noise was resolved), blankRMS, signalToErrorStatus,
 * netSpectra (lists of rows, with returnNetSpectra: true; else null), ids }.
 */
export function applyNetAnalyteSignal(...args) {
  const run = async (model, input, options = {}) => {
    const o = adaptationOptions("applyNetAnalyteSignal()", options, { returnNetSpectra: false });
    requireBoolean("applyNetAnalyteSignal()", "returnNetSpectra", o.returnNetSpectra);
    const fields = ["kind", "version", "numFeatures", "backgroundBasis", "coefficients", "blankRMS", "signalToErrorStatus"];
    if (!model || typeof model !== "object" || !fields.every((f) => Object.hasOwn(model, f)) || model.kind !== "NetAnalyteSignal" || model.version !== 1) {
      throw adaptationFail("patworks:detection:NASModel", "Supply a model returned by fitNetAnalyteSignal.");
    }
    const s = spectraOf(input, "applyNetAnalyteSignal()");
    if (s.cols !== model.numFeatures) throw adaptationFail("patworks:detection:NASWidth", "The number of channels must match the fitted model.");
    if (model.axis && s.axis && !sameAxis(s.axis, model.axis)) throw adaptationFail("patworks:io:FeatureAxis", "These spectra are not on the axis the model was fitted on.");
    const basis = model.backgroundBasis;
    const k = basis.length ? basis[0].length : 0;
    const json = adaptationCall(
      () =>
        xengine().applyNetAnalyteSignal(s.X, s.rows, s.cols, Float64Array.from(model.coefficients), Float64Array.from(basis.flat()), k, nanOf(model.blankRMS), model.signalToErrorStatus === "available", o.returnNetSpectra),
      "APPLY_FAILED",
    );
    const r = JSON.parse(json);
    return {
      signal: r.signal,
      signalToError: r.signalToError.map(nanOf),
      blankRMS: nanOf(model.blankRMS),
      signalToErrorStatus: model.signalToErrorStatus,
      netSpectra: r.netSpectra ?? null,
      ids: s.ids ? s.ids.slice() : null,
    };
  };
  return viaExtras(run, this, args);
}

// ------------------------------------------------------- replayReferenceRun

Object.assign(ADAPTATION_CODES, {
  "patworks:monitoring:RunScans": "SHAPE_MISMATCH",
  "patworks:monitoring:RunWindow": "INVALID_OPTION",
  "patworks:monitoring:RunColumns": "INVALID_OPTION",
  "patworks:monitoring:RunID": "INVALID_LABELS",
  "patworks:monitoring:RunClock": "INVALID_TIME",
  "patworks:monitoring:RunReference": "INVALID_REFERENCE",
  "patworks:monitoring:RunGrid": "AXIS_MISMATCH",
  "patworks:monitoring:RunPreprocessing": "INVALID_OPTION",
  "patworks:monitoring:RunAssays": "INVALID_OPTION",
  "patworks:regression:RankDeficientSpectra": "RANK_DEFICIENT",
  "patworks:online:LoessSmoothing": "UNSUPPORTED_OPTION",
  "MATLAB:svd:matrixWithNaNInf": "NON_FINITE",
  "MATLAB:notLessEqual": "INVALID_OPTION",
  "MATLAB:expectedFinite": "NON_FINITE",
  "MATLAB:expectedNonempty": "INVALID_OPTION",
  "MATLAB:invalidType": "INVALID_OPTION",
  "MATLAB:incorrectNumel": "SHAPE_MISMATCH",
});

const REFERENCE_RUN_DEFAULTS = { referenceScanId: null, minAssays: 4, predictionWindow: 1, libraryVariables: null, scanAxis: null, libraryAxis: null, spectralMethod: "direct", spectralWindow: 1 };

/** A table as named columns (a list of row objects or an object of columns); names ignore case. */
function runTable(table, label) {
  const shape = () => adaptationFail("patworks:monitoring:RunColumns", `The ${label} table must be a list of row objects or an object of columns (arrays).`);
  let columns;
  let rows;
  if (Array.isArray(table)) {
    const names = [];
    for (const row of table) {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw shape();
      for (const key of Object.keys(row)) if (!names.includes(key)) names.push(key);
    }
    columns = Object.fromEntries(names.map((name) => [name, table.map((row) => row[name])]));
    rows = table.length;
  } else if (table && typeof table === "object" && !ArrayBuffer.isView(table) && !(table instanceof Dataset)) {
    columns = { ...table };
    const values = Object.values(columns);
    if (values.some((v) => !Array.isArray(v) && !ArrayBuffer.isView(v))) throw shape();
    if (new Set(values.map((v) => v.length)).size > 1) throw adaptationFail("patworks:monitoring:RunColumns", `Every column of the ${label} table needs one value per row.`);
    rows = values[0]?.length ?? 0;
  } else {
    throw shape();
  }
  const names = Object.keys(columns);
  const twice = names.find((n, k) => names.findIndex((m) => m.toLowerCase() === n.toLowerCase()) !== k);
  if (twice !== undefined) throw adaptationFail("patworks:monitoring:RunColumns", `The ${label} table has two columns named ${shown(twice)} (column names ignore case).`);
  const find = (name) => names.find((key) => key.toLowerCase() === name.toLowerCase());
  const record = (i) => Object.fromEntries(names.map((k) => [k, columns[k][i]]));
  return { rows, width: names.length, find, record, get: (name) => Array.from(columns[find(name)] ?? []) };
}

function requireRunColumns(t, names, label) {
  const absent = names.filter((name) => !t.find(name));
  if (absent.length) throw adaptationFail("patworks:monitoring:RunColumns", `Missing table columns: ${absent.join(", ")} (the ${label} table).`);
}

/** Identifiers as text (strings, or finite numbers as %.17g), present and, with `unique`, distinct. */
function runIds(values, name, unique = true) {
  const text = values.map((v) => {
    if (typeof v === "string") return v;
    if (typeof v === "number" && Number.isFinite(v)) return formatG(v, 17);
    throw adaptationFail("patworks:monitoring:RunID", `${name} must hold text or finite numbers, one per row; got ${shown(v)}.`);
  });
  if (text.some((t) => t.trim() === "") || (unique && new Set(text).size !== text.length)) throw adaptationFail("patworks:monitoring:RunID", `${name} must be present and unique.`);
  return text;
}

/**
 * Replay what a reference-scan calibration could have predicted during one
 * run (patworks.monitoring.replayReferenceRun). Each scan of `intensity`
 * (a dataset, { X, rows, cols } or a list of rows; one row per scan)
 * becomes differential absorbance -log10(X / reference) on the library
 * channels, the `library` (one row per component, or a list of numbers for
 * one; a CLS library fitted by unconstrained least squares) gives its
 * component scores, and each analyte's prediction is slope * score +
 * intercept. Calibration assays
 * refit slope and intercept from the first scan after both their matched
 * scan and their availability; evaluation assays never do.
 *
 * Tables are lists of row objects or objects of columns (names ignore
 * case): `scans` { scanId, scanTime } (times strictly increasing: numbers on
 * one clock, or Dates), `initial` { analyte, component (0-based library
 * row), slope, intercept }, `assays` { assayId, analyte, sampleTime,
 * availableTime, value, role ("calibration" or "evaluation"), optional
 * anchorScanId } ([] for none; null times or values are missing). Options
 * { referenceScanId: null (the first scan), minAssays: 4, predictionWindow:
 * 1 (odd), libraryVariables: null (0-based input columns; null = all),
 * scanAxis, libraryAxis (both or neither), spectralMethod: "direct" or
 * "centered-gradient", spectralWindow: 1 (PATworks' LOESS smoothing above 1
 * is not ported) }.
 *
 * Returns { predictions, calibrations, updates, assays, scans (lists of row
 * objects; rows and channels 0-based, null where PATworks has NaN), reference,
 * referenceIntensity, componentScores, grid, initial, minAssays,
 * endpointWeights }.
 */
export function replayReferenceRun(...args) {
  const run = async (intensity, scans, library, initial, assays, options = {}) => {
    const what = "replayReferenceRun()";
    const o = adaptationOptions(what, options, REFERENCE_RUN_DEFAULTS);
    const x = spectraOf(intensity, "intensity");
    const st = runTable(scans, "scans");
    if (x.rows !== st.rows) throw adaptationFail("patworks:monitoring:RunScans", `Provide one full intensity row per scan (${x.rows} rows, ${st.rows} scans).`);
    requireWhole(what, "predictionWindow", o.predictionWindow, 1);
    if (o.predictionWindow % 2 !== 1) throw adaptationFail("patworks:monitoring:RunWindow", "PredictionWindow must be an odd number of scans.");
    requireWhole(what, "minAssays", o.minAssays, 2);
    requireWhole(what, "spectralWindow", o.spectralWindow, 1);
    if (!["direct", "centered-gradient"].includes(o.spectralMethod)) throw adaptationFail("MATLAB:validators:mustBeMember", `spectralMethod of ${what} must be "direct" or "centered-gradient"; got ${shown(o.spectralMethod)}.`);
    // A flat list of numbers is one library row (MATLAB's S = exp(...) row vector).
    const flatLibrary = (Array.isArray(library) || (ArrayBuffer.isView(library) && !(library instanceof DataView))) && Array.from(library).every((v) => typeof v === "number");
    const lib = spectraOf(flatLibrary ? [Array.from(library)] : library, "library");
    requireRunColumns(st, ["ScanID", "ScanTime"], "scans");
    const scanIds = runIds(st.get("ScanID"), "ScanID");
    // The clock: numbers, or Dates (seconds from the first scan).
    const scanTimes = st.get("ScanTime");
    const dates = scanTimes[0] instanceof Date;
    if (!scanTimes.length || scanTimes[0] === null || scanTimes[0] === undefined || (!dates && typeof scanTimes[0] !== "number") || Number.isNaN(dates ? scanTimes[0].getTime() : scanTimes[0])) {
      throw adaptationFail("patworks:monitoring:RunClock", "Supply a nonempty column of scan times.");
    }
    const origin = dates ? scanTimes[0].getTime() : scanTimes[0];
    const onClock = (values, name) =>
      values.map((t) => {
        if (t === null || t === undefined) return NaN;
        if (dates ? !(t instanceof Date) : typeof t !== "number") throw adaptationFail("patworks:monitoring:RunClock", `Use compatible numeric or Date clocks throughout (${name}).`);
        const v = dates ? (t.getTime() - origin) / 1000 : t - origin;
        if (v === Infinity || v === -Infinity) throw adaptationFail("patworks:monitoring:RunClock", "Times must be finite or missing.");
        return v;
      });
    const clock = onClock(scanTimes, "ScanTime");
    if (clock.some((v, i) => !Number.isFinite(v) || (i > 0 && !(v > clock[i - 1])))) throw adaptationFail("patworks:monitoring:RunClock", "Scan times must be finite and strictly increasing within a run.");
    let ref = 0;
    if (o.referenceScanId !== null) {
      const [id] = runIds([o.referenceScanId], "ReferenceScanID");
      ref = scanIds.indexOf(id);
      if (ref < 0) throw adaptationFail("patworks:monitoring:RunReference", "Unknown reference scan ID.");
    }
    // initial: one row per analyte.
    const it = runTable(initial, "initial");
    requireRunColumns(it, ["Analyte", "Component", "Slope", "Intercept"], "initial");
    const analytes = runIds(it.get("Analyte"), "Analyte");
    const component = it.get("Component");
    if (!component.every((c) => Number.isInteger(c) && c >= 0 && c < lib.rows)) throw adaptationFail("MATLAB:notLessEqual", `Component must name a library row (0-based, below ${lib.rows}); got ${shown(component)}.`);
    const slope = it.get("Slope");
    const intercept = it.get("Intercept");
    if (![...slope, ...intercept].every((v) => typeof v === "number" && Number.isFinite(v))) throw adaptationFail("MATLAB:expectedFinite", "Slope and Intercept must be finite numbers.");
    const list = (v, name) => {
      if (v === null) return new Float64Array(0);
      if ((!Array.isArray(v) && !ArrayBuffer.isView(v)) || !Array.from(v).every((e) => typeof e === "number")) throw adaptationFail("MATLAB:invalidType", `${name} of ${what} must be null or a list of numbers.`);
      return Float64Array.from(v);
    };
    const variables = list(o.libraryVariables, "libraryVariables");
    if (!variables.every((v) => Number.isInteger(v) && v >= 0 && v < x.cols)) throw adaptationFail("MATLAB:notLessEqual", `libraryVariables must be 0-based input columns below ${x.cols}.`);
    const scanAxis = list(o.scanAxis, "scanAxis");
    const libraryAxis = list(o.libraryAxis, "libraryAxis");
    if (o.libraryVariables !== null && !variables.length) throw adaptationFail("MATLAB:expectedNonempty", "libraryVariables must not be empty (null for all input columns).");
    const scored = JSON.parse(
      adaptationCall(() => xengine().referenceRunScores(x.X, x.rows, x.cols, lib.X, lib.rows, lib.cols, ref, variables, scanAxis, libraryAxis, o.spectralMethod === "centered-gradient", o.spectralWindow), "MONITORING_FAILED"),
    );
    // Assays ([] or {} for none).
    const at = runTable(assays, "assays");
    const none = at.width === 0;
    if (!none) requireRunColumns(at, ["AssayID", "Analyte", "SampleTime", "AvailableTime", "Value", "Role"], "assays");
    const m = none ? 0 : at.rows;
    const assayIds = m ? runIds(at.get("AssayID"), "AssayID", false) : [];
    const assayAnalyte = m ? at.get("Analyte").map((v) => (typeof v === "number" && Number.isFinite(v) ? formatG(v, 17) : v)) : [];
    const roles = m ? at.get("Role") : [];
    if (assayAnalyte.some((v) => !analytes.includes(v)) || roles.some((r) => r !== "calibration" && r !== "evaluation")) {
      throw adaptationFail("patworks:monitoring:RunAssays", "Assays require a configured analyte and calibration or evaluation role.");
    }
    if (new Set(assayIds.map((id, i) => JSON.stringify([assayAnalyte[i], id]))).size !== m) throw adaptationFail("patworks:monitoring:RunID", "AssayID must be present and unique within its analyte.");
    const values = m ? at.get("Value") : [];
    if (!values.every((v) => v === null || typeof v === "number")) throw adaptationFail("MATLAB:invalidType", "Value must be a column of numbers (null for a missing result).");
    const sample = m ? onClock(at.get("SampleTime"), "SampleTime") : [];
    const available = m ? onClock(at.get("AvailableTime"), "AvailableTime") : [];
    const anchors = m && at.find("AnchorScanID")
      ? at.get("AnchorScanID").map((v) => {
          if (v === null || v === undefined || (typeof v === "number" && Number.isNaN(v)) || (typeof v === "string" && v.trim() === "")) return -1;
          const [id] = runIds([v], "AnchorScanID");
          const row = scanIds.indexOf(id);
          return row < 0 ? -2 : row;
        })
      : Array(m).fill(-1);
    const order = assayIds.map((_, i) => i).sort((a, b) => (assayIds[a] < assayIds[b] ? -1 : assayIds[a] > assayIds[b] ? 1 : 0));
    const rank = new Float64Array(m);
    order.forEach((i, r) => {
      rank[i] = r > 0 && assayIds[order[r - 1]] === assayIds[i] ? rank[order[r - 1]] : r;
    });
    const k = lib.rows;
    const scores = Float64Array.from(scored.scores.flat(), nanOf);
    const replay = JSON.parse(
      adaptationCall(
        () =>
          xengine().referenceRunReplay(
            Float64Array.from(scored.status),
            scores,
            k,
            Float64Array.from(clock),
            Float64Array.from(component),
            Float64Array.from(slope),
            Float64Array.from(intercept),
            Float64Array.from(assayAnalyte, (a) => analytes.indexOf(a)),
            Float64Array.from(sample),
            Float64Array.from(available),
            Float64Array.from(values, nanOf),
            Uint8Array.from(roles, (r) => (r === "evaluation" ? 1 : 0)),
            Float64Array.from(anchors),
            rank,
            o.minAssays,
            o.predictionWindow,
          ),
        "MONITORING_FAILED",
      ),
    );
    const before = (i) => i < ref;
    const scanRows = scanIds.map((id, i) => ({
      scanId: id,
      scanTime: scanTimes[i],
      invalidChannels: scored.invalidChannels[i],
      status: scored.statusLabel[i],
      referenceScanId: before(i) ? null : scanIds[ref],
      referenceTime: before(i) ? null : scanTimes[ref],
    }));
    const predictions = [];
    const calibrations = [];
    const updates = [];
    replay.analytes.forEach((r, j) => {
      for (let i = 0; i < x.rows; i++) {
        predictions.push({
          scanRow: i,
          scanId: scanIds[i],
          scanTime: scanTimes[i],
          analyte: analytes[j],
          referenceScanId: scanRows[i].referenceScanId,
          referenceTime: scanRows[i].referenceTime,
          version: r.version[i],
          componentScore: scores[i * k + component[j]],
          rawPrediction: nanOf(r.raw[i]),
          prediction: nanOf(r.prediction[i]),
          windowStartRow: r.windowStart[i],
          status: r.status[i],
        });
      }
      r.calibrations.forEach((c, v) =>
        calibrations.push({ analyte: analytes[j], version: v, firstScanRow: c.firstRow, firstScanTime: scanTimes[c.firstRow], component: component[j], slope: c.slope, intercept: c.intercept, assayIds: c.assays.map((a) => assayIds[a]) }),
      );
      r.updates.forEach((u) => updates.push({ analyte: analytes[j], scanRow: u.row, scanTime: scanTimes[u.row], eligibleCount: u.eligible, status: u.status, activeVersion: u.activeVersion }));
    });
    const assayRows = replay.assays.map((a, i) => ({
      ...at.record(i),
      matchRule: a.explicit ? "explicit" : "at or before sample",
      matchedScanRow: a.matchedRow,
      matchedScanId: a.matchedRow === null ? null : scanIds[a.matchedRow],
      matchedScanTime: a.matchedRow === null ? null : scanTimes[a.matchedRow],
      firstEligibleRow: a.firstEligibleRow,
      status: a.status,
    }));
    return {
      predictions,
      calibrations,
      updates,
      assays: assayRows,
      scans: scanRows,
      reference: { scanId: scanIds[ref], scanTime: scanTimes[ref] },
      referenceIntensity: Array.from(x.X.subarray(ref * x.cols, (ref + 1) * x.cols)),
      componentScores: rowList(scores, x.rows, k),
      grid: {
        libraryVariables: scored.variables,
        scanAxis: o.scanAxis === null ? null : Array.from(scanAxis),
        libraryAxis: o.libraryAxis === null ? null : Array.from(libraryAxis),
        basis: scored.basis,
        spectralMethod: o.spectralMethod,
        spectralWindow: o.spectralWindow,
      },
      initial: analytes.map((a, j) => ({ analyte: a, component: component[j], slope: slope[j], intercept: intercept[j] })),
      minAssays: o.minAssays,
      endpointWeights: replay.weights,
    };
  };
  return viaExtras(run, this, args);
}

// ========================== end of wave 7: adaptation, registration, variogram, kernel test, NAS

// ============================================================ augmentation, MultiwayPCA, design of experiments, FeatureSchema
//
// patworks.augmentation (AddNoise, BaselineShift, SpectrumScale,
// ScatterShift, IndexShift, FractionalShift, GaussianBroadening, their
// random stream and seedGlobalRandomState), patworks.multiway.MultiwayPCA,
// patworks.doe (FactorSchema, modelMatrix, diagnostics, fitResponseSurface,
// desirability, optimizeCandidates, asca, joinSpectra) and
// patworks.io.FeatureSchema.
//
//   const noisy = pw.augmentation.addNoise({ scale: 0.005, seed: 1 });
//   const bigger = await pw.augmentation.augment(cal, [noisy], { copies: 2 });   // originals + 2 noisy copies
//   const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(bigger);
//
// Augmenters are not pipeline steps here (in PATworks a step in a pipeline
// perturbs every prediction too): augment the calibration rows, then fit.
// Copies keep their row's reference value, role and group; their ids are
// "<id>~aug<k>", and without groups each copy is grouped with its original
// (groupName "origin"), so that a grouped cross-validation never puts a
// copy and its original in different folds.

const W7_CODES = {
  "patworks:estimator:FeatureMismatch": "SHAPE_MISMATCH",
  "patworks:arguments:Size": "SHAPE_MISMATCH",
  "MATLAB:validators:mustBeFinite": "NON_FINITE",
  "MATLAB:validators:mustBeNonempty": "EMPTY",
  "patworks:augmentation:TooFewFeatures": "SHAPE_MISMATCH",
  "patworks:augmentation:TooLarge": "TOO_LARGE",
  "patworks:multiway:TensorShapeMismatch": "SHAPE_MISMATCH",
  "patworks:multiway:InvalidTensor": "NON_FINITE",
  "patworks:multiway:TooFewSamples": "COMPONENTS_UNAVAILABLE",
  "patworks:multiway:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "patworks:doe:RankDeficient": "RANK_DEFICIENT",
  "patworks:doe:ResponseSize": "SHAPE_MISMATCH",
  "patworks:doe:ASCABalance": "UNBALANCED_DESIGN",
  "patworks:doe:NoFeasibleRuns": "EMPTY",
  "patworks:io:MissingFeatureMetadata": "NO_METADATA",
  "patworks:io:FeatureIdentity": "AXIS_MISMATCH",
  "patworks:io:FeatureOrder": "AXIS_MISMATCH",
  "patworks:io:FeatureAxis": "AXIS_MISMATCH",
  "patworks:io:FeatureUnits": "AXIS_MISMATCH",
  "patworks:io:DuplicateFeatures": "DUPLICATE_ID",
};

/** An error with a PATworks id (in details.id and the message), typed by W7_CODES. */
const w7Fail = (id, message) => new PatworksError(W7_CODES[id] ?? "INVALID_OPTION", `${message} (${id})`, { id });

/** An engine error of these bindings, typed by its PATworks id. */
function w7Error(error, fallback) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) {
    const trapped = typeof WebAssembly !== "undefined" && error instanceof WebAssembly.RuntimeError;
    return new PatworksError(trapped ? "ENGINE_FAILED" : fallback, trapped ? `The WebAssembly engine failed (${message}); reload to start it afresh.` : message);
  }
  return new PatworksError(W7_CODES[id] ?? (id.startsWith("MATLAB:validators:") || id.startsWith("patworks:doe:") || id.startsWith("patworks:augmentation:") ? "INVALID_OPTION" : fallback), message, { id });
}

function w7Call(fallback, run) {
  try {
    return run();
  } catch (error) {
    throw w7Error(error, fallback);
  }
}

/** Options with camelCase names (MATLAB's capitalisation works too), every default filled in. */
function w7Options(factory, options, defaults) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `Options of ${factory} must be an object.`);
  }
  const resolved = { ...defaults };
  const seen = new Set();
  for (const [key, value] of Object.entries(options)) {
    const name = Object.keys(defaults).find((k) => k.toLowerCase() === key.toLowerCase());
    if (!name) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${factory} (${Object.keys(defaults).join(", ")}).`);
    if (seen.has(name)) throw new PatworksError("INVALID_OPTION", `${factory} got ${name} twice.`);
    seen.add(name);
    if (value !== undefined) resolved[name] = value;
  }
  return resolved;
}

const w7Number = (value, name, { min = -Infinity, integer = false, nonnegative = false } = {}) => {
  if (typeof value !== "number") throw w7Fail("MATLAB:validators:mustBeNumeric", `${name} must be a number; got ${shown(value)}.`);
  if (!Number.isFinite(value)) throw w7Fail("MATLAB:validators:mustBeFinite", `${name} must be finite; got ${shown(value)}.`);
  if (nonnegative && value < 0) throw w7Fail("MATLAB:validators:mustBeNonnegative", `${name} must be nonnegative; got ${shown(value)}.`);
  if (integer && !Number.isInteger(value)) throw w7Fail("MATLAB:validators:mustBeInteger", `${name} must be a whole number; got ${shown(value)}.`);
  if (value < min) throw w7Fail("MATLAB:validators:mustBePositive", `${name} must be at least ${min}; got ${shown(value)}.`);
  return value;
};

const w7Member = (value, name, allowed) => {
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw w7Fail("MATLAB:validators:mustBeMember", `${name} must be one of ${allowed.map((a) => `"${a}"`).join(", ")}; got ${shown(value)}.`);
  }
  return value;
};

/** { X, rows, cols } of a dataset, { X, rows, cols } or an array of rows. */
function w7Matrix(value, name) {
  if (value instanceof Dataset) return { X: value.X, rows: value.rows, cols: value.cols };
  return matrixInput(value, name);
}

// ---------------------------------------------------- the random stream

const MT_WORDS = 625; // 624 state words and the position
const STREAM_WORDS = MT_WORDS + 3; // and the polar method's spare normal (flag, low, high)

/** MATLAB's RandStream("mt19937ar", "Seed", seed) words (init_genrand; seed 0 is 5489). */
function seedWords(seed) {
  const words = new Uint32Array(STREAM_WORDS);
  words[0] = seed === 0 ? 5489 : seed;
  for (let i = 1; i < 624; i++) {
    const prev = words[i - 1];
    words[i] = (Math.imul(1812433253, (prev ^ (prev >>> 30)) >>> 0) + i) >>> 0;
  }
  words[624] = 624;
  return words;
}

function checkSeed(seed, name = "seed") {
  if (!(typeof seed === "number" && Number.isInteger(seed) && seed >= 0 && seed <= 4294967295)) {
    throw w7Fail("patworks:augmentation:InvalidRandomState", `${name} must be empty (null), a uint32-range integer seed or a random state (pw.augmentation.randomState); got ${shown(seed)}.`);
  }
  return seed;
}

/**
 * patworks.augmentation.internal.RandomState: MATLAB's mt19937ar stream,
 * shared by every augmenter given it (an object: copies share it). Draws
 * are async (the engine's extras module) and come in MATLAB's order: a
 * draw of n values is MATLAB's draw of any shape with n elements, column by
 * column. Uniform draws (and so uniforms, integers, choices, exponential and
 * Poisson draws) are MATLAB's numbers for the seed; normal draws are not
 * (see README: NumPy's legacy polar method on the same stream).
 */
class RandomState {
  #words;

  constructor(words) {
    this.#words = words;
    Object.freeze(this);
  }

  /** The state: { generator: "mt19937ar", state (Uint32Array, 624 words and the position), spare (the pending normal, or null) }. */
  getState() {
    const w = this.#words;
    const spare = w[MT_WORDS] === 1 ? new Float64Array(new Uint32Array([w[MT_WORDS + 1], w[MT_WORDS + 2]]).buffer)[0] : null;
    return { generator: "mt19937ar", state: w.slice(0, MT_WORDS), spare };
  }

  /** Restore a state from getState (patworks:augmentation:InvalidRandomState otherwise). */
  setState(state) {
    const bad = () => w7Fail("patworks:augmentation:InvalidRandomState", "State must come from getState of an mt19937ar RandomState.");
    if (!state || typeof state !== "object" || state.generator !== "mt19937ar") throw bad();
    const words = state.state;
    if (!(words instanceof Uint32Array || Array.isArray(words)) || words.length !== MT_WORDS) throw bad();
    if (!Array.from(words).every((v) => Number.isInteger(v) && v >= 0 && v <= 4294967295) || words[624] > 624) throw bad();
    const spare = state.spare ?? null;
    if (spare !== null && !(typeof spare === "number" && Number.isFinite(spare))) throw bad();
    const next = new Uint32Array(STREAM_WORDS);
    next.set(words);
    if (spare !== null) {
      const bits = new Uint32Array(new Float64Array([spare]).buffer);
      next[MT_WORDS] = 1;
      next[MT_WORDS + 1] = bits[0];
      next[MT_WORDS + 2] = bits[1];
    }
    this.#words.set(next);
  }

  /**
   * The engine call `run(words)`. The words advance by every draw made, also
   * when the call then fails (as PATworks' handle stream: an augmenter that
   * fails at a row has drawn for the rows before it and for that row).
   */
  _draw(run) {
    return w7Call("AUGMENT_FAILED", () => run(this.#words));
  }

  #drawAsync(kind, a, b, count, values = new Float64Array(0)) {
    const run = async () => {
      w7Number(count, "count", { integer: true, nonnegative: true });
      return Float64Array.from(this._draw((words) => xengine().augmentDraw(kind, a, b, count, values, words)));
    };
    return viaExtras(run, this, []);
  }

  /** `count` values low + (high - low) * rand. */
  uniform(low, high, count = 1) {
    return this.#drawAsync("uniform", low, high, count);
  }

  /** `count` values location + scale * N(0, 1). */
  normal(location, scale, count = 1) {
    return this.#drawAsync("normal", location, scale, count);
  }

  /** `count` values -scale * log(rand). */
  exponential(scale, count = 1) {
    return this.#drawAsync("exponential", scale, 0, count);
  }

  /** One Poisson count per rate (rate 0 draws nothing). */
  poisson(rates) {
    return this.#drawAsync("poisson", 0, 0, rates?.length ?? 0, Float64Array.from(rates ?? []));
  }

  /** `count` integers in low..exclusiveHigh-1 (a single possible value draws nothing). */
  randint(low, exclusiveHigh, count = 1) {
    return this.#drawAsync("randint", low, exclusiveHigh, count);
  }

  /** `count` values drawn from `values` with replacement. */
  choice(values, count = 1) {
    return this.#drawAsync("choice", 0, 0, count, Float64Array.from(values ?? []));
  }
}

let globalStream = null;

/** The stream shared by augmenters with seed null: seeded once from the platform's random source, until seedGlobalRandomState. */
function globalRandomState() {
  if (!globalStream) {
    const seed = globalThis.crypto?.getRandomValues ? globalThis.crypto.getRandomValues(new Uint32Array(1))[0] : Math.floor(Math.random() * 4294967296);
    globalStream = new RandomState(seedWords(seed));
  }
  return globalStream;
}

// ---------------------------------------------------- augmenters

const AUGMENTERS = {
  AddNoise: { factory: "addNoise", defaults: { distribution: "gaussian", scale: 0 } },
  BaselineShift: { factory: "baselineShift", defaults: { scale: 0 } },
  SpectrumScale: { factory: "spectrumScale", defaults: { scale: 0 } },
  ScatterShift: { factory: "scatterShift", defaults: { order: 2, multiplicativeScale: 0, additiveScale: 0 } },
  IndexShift: { factory: "indexShift", defaults: { shift: 0, paddingMode: "linear", padValue: 0 } },
  FractionalShift: { factory: "fractionalShift", defaults: { shift: 0, minShift: null, paddingMode: "linear", padValue: 0 } },
  GaussianBroadening: { factory: "gaussianBroadening", defaults: { sigma: 1, mode: "reflect", padValue: 0, truncate: 4 } },
};

/** The constructor's checks, as PATworks' arguments blocks. */
function augmenterOptions(op, options) {
  const { factory, defaults } = AUGMENTERS[op];
  const name = `augmentation.${factory}()`;
  const o = w7Options(name, options, { ...defaults, seed: null });
  const nonneg = (key) => w7Number(o[key], `${key} of ${name}`, { nonnegative: true });
  if ("scale" in defaults) nonneg("scale");
  if (op === "AddNoise") w7Member(o.distribution, `distribution of ${name}`, ["gaussian", "poisson", "exponential"]);
  if (op === "ScatterShift") {
    w7Number(o.order, `order of ${name}`, { nonnegative: true, integer: true });
    if (o.order > 64) throw w7Fail("patworks:augmentation:InvalidOrder", `order of ${name} above 64 is refused (a polynomial basis of that degree is numerically meaningless).`);
    nonneg("multiplicativeScale");
    nonneg("additiveScale");
  }
  if (op === "IndexShift" || op === "FractionalShift") {
    w7Number(o.shift, `shift of ${name}`, { nonnegative: true, integer: op === "IndexShift" });
    w7Member(o.paddingMode, `paddingMode of ${name}`, op === "IndexShift" ? ["linear", "zeros", "constant", "wrap", "extend", "mirror"] : ["linear", "zeros", "constant", "extend", "mirror"]);
    w7Number(o.padValue, `padValue of ${name}`);
  }
  if (op === "FractionalShift" && o.minShift !== null) {
    if (Array.isArray(o.minShift) && o.minShift.length === 0) o.minShift = null;
    else {
      nonneg("minShift");
      if (o.minShift > o.shift) throw w7Fail("patworks:augmentation:InvalidMinimumShift", "MinShift must be empty or a scalar no greater than Shift.");
    }
  }
  if (op === "GaussianBroadening") {
    nonneg("sigma");
    w7Member(o.mode, `mode of ${name}`, ["reflect", "constant", "nearest", "mirror", "wrap"]);
    w7Number(o.padValue, `padValue of ${name}`);
    nonneg("truncate");
  }
  if (o.seed !== null && !(o.seed instanceof RandomState)) checkSeed(o.seed);
  return o;
}

/**
 * The input of an augmenter or FeatureSchema: a dataset, or { X, rows, cols },
 * or rows (array of arrays); finite and nonempty (patworks.internal.matrix).
 */
function augmentInput(data, what) {
  const m = w7Matrix(data, what);
  if (m.rows === 0 || m.cols === 0) throw w7Fail("MATLAB:validators:mustBeNonempty", `${what}: the spectra are empty.`);
  for (let k = 0; k < m.X.length; k++) {
    if (!Number.isFinite(m.X[k])) {
      if (data instanceof Dataset) requireFinite(data);
      throw w7Fail("MATLAB:validators:mustBeFinite", `${what}: the spectra must be finite (no NaN or Inf).`);
    }
  }
  return m;
}

class AugmenterTemplate {
  #options;

  constructor(op, options) {
    this.op = op;
    const o = augmenterOptions(op, options);
    this.seed = o.seed;
    delete o.seed;
    this.#options = Object.freeze(o);
    Object.freeze(this);
  }

  get options() {
    return this.#options;
  }

  /** The augmenter and its options, as a recipe records them (seed: the number, null, or "randomState" for a shared stream). */
  describe() {
    return { op: this.op, version: 1, ...this.#options, seed: this.seed instanceof RandomState ? "randomState" : this.seed };
  }

  /** The engine's JSON of this augmenter (PATworks' option names). */
  engineJSON() {
    const o = this.#options;
    const upper = (key) => key[0].toUpperCase() + key.slice(1);
    return JSON.stringify({ op: this.op, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null).map(([k, v]) => [upper(k), v])) });
  }

  /**
   * Set up the stream: an integer seed starts a new stream (refitting
   * restarts it), null uses the shared stream (seedGlobalRandomState), a
   * random state is used as it is. Fitting draws nothing.
   */
  fit(...args) {
    const run = async (data) => {
      const m = augmentInput(data, `${AUGMENTERS[this.op].factory}().fit()`);
      w7Call("FIT_FAILED", () => xengine().augmentCheck(this.engineJSON()));
      const stream = this.seed === null ? globalRandomState() : this.seed instanceof RandomState ? this.seed : new RandomState(seedWords(this.seed));
      const basis = this.op === "ScatterShift" ? Float64Array.from(w7Call("FIT_FAILED", () => xengine().augmentScatterBasis(m.cols, this.#options.order))) : null;
      return new FittedAugmenter(this, stream, m.cols, basis);
    };
    return viaExtras(run, this, args);
  }

  /** fit, then transform the same data. */
  async fitTransform(data) {
    const fitted = await this.fit(data);
    return fitted.transform(data);
  }
}

class FittedAugmenter {
  #stream;

  constructor(template, stream, cols, basis) {
    this.op = template.op;
    this.options = template.options;
    this.seed = template.seed;
    this.#stream = stream;
    this.numFeaturesIn = cols;
    if (basis) this.polynomialBasis = { X: basis, rows: cols, cols: this.options.order + 1 };
    this.#json = template.engineJSON();
    Object.freeze(this);
  }

  #json;

  /** The stream's state now (getState of its random state). */
  getRandomState() {
    return this.#stream.getState();
  }

  /**
   * A perturbed copy with new random values (the stream advances): a
   * dataset gives a dataset with the same rows, ids and references (its
   * source.augmentation.steps records the augmenter); a matrix a matrix.
   */
  transform(...args) {
    const run = async (data) => {
      const m = augmentInput(data, `${AUGMENTERS[this.op].factory}().transform()`);
      if (m.cols !== this.numFeaturesIn) throw w7Fail("patworks:estimator:FeatureMismatch", `Expected ${this.numFeaturesIn} variables, received ${m.cols}.`);
      const X = Float64Array.from(this.#stream._draw((words) => xengine().augmentTransform(this.#json, m.X, m.rows, m.cols, words)));
      if (!(data instanceof Dataset)) return { X, rows: m.rows, cols: m.cols };
      const step = { op: this.op, ...this.options, seed: this.seed instanceof RandomState ? "randomState" : this.seed };
      const before = data.source?.augmentation;
      return new Dataset({ ...data, X, source: { ...(data.source ?? {}), augmentation: { ...(before ?? {}), steps: [...(before?.steps ?? []), step] } } });
    };
    return viaExtras(run, this, args);
  }

  describe() {
    return { op: this.op, version: 1, ...this.options, seed: this.seed instanceof RandomState ? "randomState" : this.seed, numFeaturesIn: this.numFeaturesIn };
  }

  /** Nothing to release (the stream is a JavaScript value). */
  dispose() {}
}

const augmenter = (op) => (options = {}) => new AugmenterTemplate(op, options);

/**
 * Enlarge a calibration set: `dataset`'s rows (with keepOriginal, the
 * default) followed by `copies` perturbed copies of every row, each copy
 * made by the augmenters in order (one template or a list; each fitted
 * once on `dataset`). Copy k of row "C1" is "C1~aug<k>" (idSuffix "~aug"),
 * with C1's reference value, role, class and group; without groups, rows
 * are grouped by their original (groupName "origin") unless groupByOrigin
 * is false. source.augmentation records the augmenters (steps), the copies
 * and each row's original id (origins); an earlier record is kept in
 * previous. Augmenting an augmented dataset again needs another idSuffix
 * (copy ids that clash with existing rows are refused, DUPLICATE_ID).
 */
async function augmentDataset(dataset, augmenters, options = {}) {
  checkDataset(dataset, "augment()");
  const list = Array.isArray(augmenters) ? augmenters : [augmenters];
  if (!list.length || !list.every((a) => a instanceof AugmenterTemplate)) {
    throw new PatworksError("INVALID_OPTION", "augment() needs an augmenter or a list of them (pw.augmentation.addNoise(...), ...).");
  }
  const o = w7Options("augment()", options, { copies: 1, keepOriginal: true, idSuffix: "~aug", groupByOrigin: true });
  w7Number(o.copies, "copies of augment()", { integer: true, nonnegative: true, min: 1 });
  if (typeof o.keepOriginal !== "boolean" || typeof o.groupByOrigin !== "boolean") throw new PatworksError("INVALID_OPTION", "keepOriginal and groupByOrigin of augment() must be true or false.");
  if (typeof o.idSuffix !== "string" || o.idSuffix === "") throw new PatworksError("INVALID_OPTION", "idSuffix of augment() must be a non-empty string.");
  const suffixes = [...(o.keepOriginal ? [""] : []), ...Array.from({ length: o.copies }, (_, k) => `${o.idSuffix}${k + 1}`)];
  const ids = suffixes.flatMap((suffix) => dataset.ids.map((id) => id + suffix));
  // A copy named like an existing row (re-augmenting with the same idSuffix:
  // the copy of "C1" is "C1~aug1" again) is refused before anything is drawn.
  const seen = new Set();
  const clashes = new Set();
  for (const id of ids) (seen.has(id) ? clashes : seen).add(id);
  if (clashes.size) {
    const shownIds = [...clashes];
    throw new PatworksError(
      "DUPLICATE_ID",
      `augment() would name copies like existing rows (${shownIds.slice(0, 5).join(", ")}${shownIds.length > 5 ? ", ..." : ""}); choose another idSuffix (it is "${o.idSuffix}"), e.g. when augmenting an augmented dataset again.`,
      { ids: shownIds, option: "idSuffix" },
    );
  }
  const fitted = [];
  for (const a of list) fitted.push(await a.fit(dataset));
  const parts = o.keepOriginal ? [{ X: dataset.X }] : [];
  for (let k = 1; k <= o.copies; k++) {
    let X = { X: dataset.X, rows: dataset.rows, cols: dataset.cols };
    for (const f of fitted) X = await f.transform(X);
    parts.push({ X: X.X });
  }
  const n = dataset.rows;
  const X = new Float64Array(parts.length * n * dataset.cols);
  parts.forEach((part, k) => X.set(part.X, k * n * dataset.cols));
  const repeat = (values) => (values ? parts.flatMap(() => values) : null);
  const origins = parts.flatMap(() => dataset.ids);
  const groups = dataset.groups ? repeat(dataset.groups) : o.groupByOrigin ? origins.slice() : null;
  return new Dataset({
    ...dataset,
    X,
    y: Float64Array.from(repeat(Array.from(dataset.y))),
    ids,
    roles: repeat(dataset.roles),
    sourceRows: repeat(dataset.sourceRows),
    groups,
    groupName: dataset.groups ? dataset.groupName : o.groupByOrigin ? "origin" : null,
    classes: repeat(dataset.classes),
    source: {
      ...(dataset.source ?? {}),
      augmentation: {
        steps: fitted.map((f) => f.describe()),
        copies: o.copies,
        keepOriginal: o.keepOriginal,
        idSuffix: o.idSuffix,
        origins,
        ...(dataset.source?.augmentation ? { previous: dataset.source.augmentation } : {}),
      },
    },
  });
}

export const augmentation = Object.freeze({
  /** Independent noise on every value: { scale: 0, distribution: "gaussian" | "poisson" (zero-mean shot noise, nonnegative spectra) | "exponential" (zero-mean), seed }. */
  addNoise: augmenter("AddNoise"),
  /** A random offset per spectrum, uniform in [0, scale): { scale: 0, seed }. */
  baselineShift: augmenter("BaselineShift"),
  /** A random multiplier per spectrum, uniform in [1 - scale, 1 + scale): { scale: 0, seed }. */
  spectrumScale: augmenter("SpectrumScale"),
  /** A random multiplier and polynomial baseline per spectrum: { order: 2, multiplicativeScale: 0, additiveScale: 0, seed }. */
  scatterShift: augmenter("ScatterShift"),
  /** A random whole-variable shift in -shift..shift per spectrum: { shift: 0, paddingMode: "linear" | "zeros" | "constant" | "wrap" | "extend" | "mirror", padValue: 0, seed }. */
  indexShift: augmenter("IndexShift"),
  /** A random fractional shift (spline) per spectrum: { shift: 0, minShift: null, paddingMode: "linear" | "zeros" | "constant" | "extend" | "mirror", padValue: 0, seed }. */
  fractionalShift: augmenter("FractionalShift"),
  /** Gaussian blur of random width uniform in [0, sigma) per spectrum: { sigma: 1, mode: "reflect" | "constant" | "nearest" | "mirror" | "wrap", padValue: 0, truncate: 4, seed }. */
  gaussianBroadening: augmenter("GaussianBroadening"),
  /** A random stream (MATLAB's mt19937ar, seed 0..2^32-1, default 0) to share between augmenters (their seed option). */
  randomState(seed = 0) {
    return new RandomState(seedWords(checkSeed(seed)));
  },
  /** Restart the stream shared by augmenters with seed null, also those already fitted. */
  seedGlobalRandomState(seed) {
    globalRandomState().setState({ generator: "mt19937ar", state: seedWords(checkSeed(seed)).subarray(0, MT_WORDS), spare: null });
  },
  augment: augmentDataset,
});

// ---------------------------------------------------- MultiwayPCA

/** { data (Float64Array, C order: the last index fastest), shape } of { data, shape } or nested arrays. */
function tensorInput(value, name) {
  if (value && typeof value === "object" && !Array.isArray(value) && "shape" in value) {
    const shape = Array.from(value.shape ?? []);
    if (!shape.length || !shape.every((d) => Number.isSafeInteger(d) && d >= 0)) throw w7Fail("patworks:arguments:Size", `${name}: shape must be a list of whole numbers.`);
    const count = shape.reduce((a, b) => a * b, 1);
    const data = Float64Array.from(value.data ?? []);
    if (data.length !== count) throw w7Fail("patworks:arguments:Size", `${name}: an array of shape [${shape.join(", ")}] needs ${count} values; it has ${data.length}.`);
    return { data, shape };
  }
  if (Array.isArray(value)) {
    const shape = [];
    for (let level = value; Array.isArray(level) || ArrayBuffer.isView(level); level = level[0]) shape.push(level.length);
    const data = [];
    const walk = (node, depth) => {
      if (depth === shape.length) {
        data.push(node);
        return;
      }
      if (!(Array.isArray(node) || ArrayBuffer.isView(node)) || node.length !== shape[depth]) throw w7Fail("patworks:arguments:Size", `${name}: nested arrays must be rectangular.`);
      for (const item of node) walk(item, depth + 1);
    };
    walk(value, 0);
    if (!data.every((v) => typeof v === "number")) throw w7Fail("patworks:multiway:InvalidTensor", "Supply a finite dense real numeric array.");
    return { data: Float64Array.from(data), shape };
  }
  throw new PatworksError("INVALID_OPTION", `${name} must be { data, shape } (C order) or nested arrays.`);
}

class MultiwayPCATemplate {
  constructor(options) {
    const o = w7Options("multiwayPCA()", options, { numComponents: 2, sampleMode: 1 });
    w7Number(o.numComponents, "numComponents of multiwayPCA()", { integer: true, min: 1 });
    w7Number(o.sampleMode, "sampleMode of multiwayPCA()", { integer: true, min: 1 });
    this.numComponents = o.numComponents;
    this.sampleMode = o.sampleMode;
    Object.freeze(this);
  }

  describe() {
    return { op: "MultiwayPCA", version: 1, numComponents: this.numComponents, sampleMode: this.sampleMode };
  }

  /** Unfold each sample into one row and fit a centred PCA (Solver "full"). */
  fit(...args) {
    const run = async (tensor) => {
      const t = tensorInput(tensor, "multiwayPCA().fit()");
      const handle = w7Call("FIT_FAILED", () => xengine().MultiwayPcaModel.fit(t.data, Float64Array.from(t.shape), this.numComponents, this.sampleMode));
      return new FittedMultiwayPCA(this, handle);
    };
    return viaExtras(run, this, args);
  }
}

class FittedMultiwayPCA {
  #handle;

  constructor(template, handle) {
    this.#handle = handle;
    this.numComponents = template.numComponents;
    this.sampleMode = template.sampleMode;
    this.numModes = handle.numModes;
    this.numSamples = handle.numSamples;
    this.featureShape = Array.from(handle.featureShape);
    this.modeOrder = Array.from(handle.modeOrder);
    this.mean = Float64Array.from(handle.mean);
    const p = this.mean.length;
    const components = handle.components; // A x p
    const loadings = new Float64Array(p * this.numComponents);
    for (let a = 0; a < this.numComponents; a++) for (let j = 0; j < p; j++) loadings[j * this.numComponents + a] = components[a * p + j];
    /** (unfolded variables) x A, rows in MATLAB's unfolding order (the first non-sample mode fastest). */
    this.loadings = { X: loadings, rows: p, cols: this.numComponents };
    this.explainedVariance = Float64Array.from(handle.explainedVariance);
    this.explainedVarianceRatio = Float64Array.from(handle.explainedVarianceRatio);
    this.trainingScores = { X: Float64Array.from(handle.trainingScores), rows: this.numSamples, cols: this.numComponents };
    this.numFeaturesIn = p;
  }

  #live() {
    if (!this.#handle) throw new PatworksError("STALE_HANDLE", "This fitted MultiwayPCA was disposed.");
    return this.#handle;
  }

  #shapeOf(rows) {
    const shape = Array(this.numModes).fill(0);
    shape[this.sampleMode - 1] = rows;
    this.modeOrder.slice(1).forEach((m, k) => (shape[m - 1] = this.featureShape[k]));
    return shape;
  }

  /** Scores { X, rows: samples, cols: A } of new samples (every non-sample mode as at fit). */
  async transform(tensor) {
    const t = tensorInput(tensor, "transform()");
    const h = this.#live();
    const X = Float64Array.from(w7Call("TRANSFORM_FAILED", () => h.transform(t.data, Float64Array.from(t.shape))));
    return { X, rows: X.length / this.numComponents, cols: this.numComponents };
  }

  /** The array { data, shape } rebuilt from scores ({ X, rows, cols } or rows). */
  async inverseTransform(scores) {
    const s = w7Matrix(scores, "inverseTransform()");
    const h = this.#live();
    const data = Float64Array.from(w7Call("TRANSFORM_FAILED", () => h.inverseTransform(s.X, s.rows)));
    return { data, shape: this.#shapeOf(s.rows) };
  }

  /** { scores, qResiduals, hotellingT2, reconstruction, sampleMode, featureShape } of new samples. */
  async diagnostics(tensor) {
    const t = tensorInput(tensor, "diagnostics()");
    const h = this.#live();
    const both = w7Call("TRANSFORM_FAILED", () => h.diagnostics(t.data, Float64Array.from(t.shape)));
    const n = both.length / 2;
    const scores = await this.transform(t);
    return {
      scores,
      qResiduals: Float64Array.from(both.subarray(n)),
      hotellingT2: Float64Array.from(both.subarray(0, n)),
      reconstruction: await this.inverseTransform(scores),
      sampleMode: this.sampleMode,
      featureShape: this.featureShape.slice(),
    };
  }

  describe() {
    return { op: "MultiwayPCA", version: 1, numComponents: this.numComponents, sampleMode: this.sampleMode, featureShape: this.featureShape.slice() };
  }

  dispose() {
    this.#handle?.free();
    this.#handle = null;
  }
}

/** patworks.multiway.MultiwayPCA: { numComponents: 2, sampleMode: 1 } (1-based mode of the samples). */
export const multiwayPCA = (options = {}) => new MultiwayPCATemplate(options);

// ---------------------------------------------------- FeatureSchema

const FEATURE_FIELDS = ["featureNames", "xAxis", "xAxisUnits", "featureUnits"];

/** The identity fields of metadata (camelCase, or PATworks' names); empty ones are absent, as MATLAB's isempty. */
function featureMetadata(metadata, what) {
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) throw new PatworksError("INVALID_OPTION", `${what}: metadata must be an object.`);
  const out = {};
  for (const [key, value] of Object.entries(metadata)) {
    const name = FEATURE_FIELDS.find((f) => f.toLowerCase() === key.toLowerCase());
    if (!name) continue;
    const empty = value === null || value === undefined || value === "" || ((Array.isArray(value) || ArrayBuffer.isView(value)) && value.length === 0);
    if (!empty) out[name] = value;
  }
  return out;
}

/** readSchema: the checked identity of `width` columns. */
function readFeatureSchema(metadata, width, tolerance) {
  const schema = {};
  if (metadata.featureNames !== undefined) {
    const names = Array.isArray(metadata.featureNames) ? metadata.featureNames : [metadata.featureNames];
    if (names.length !== width || !names.every((n) => typeof n === "string" && n !== "")) throw w7Fail("patworks:io:FeatureIdentity", "Supply one nonempty feature label per column.");
    if (new Set(names).size !== width) throw w7Fail("patworks:io:DuplicateFeatures", "Feature labels must be unique.");
    schema.featureNames = names.slice();
  }
  if (metadata.xAxis !== undefined) {
    const values = Array.from(ArrayBuffer.isView(metadata.xAxis) || Array.isArray(metadata.xAxis) ? metadata.xAxis : [metadata.xAxis]);
    if (values.length !== width || !values.every((v) => typeof v === "number" && Number.isFinite(v))) throw w7Fail("patworks:io:FeatureAxis", "Supply one finite numeric axis coordinate per column.");
    const sorted = values.slice().sort((a, b) => a - b);
    for (let k = 1; k < sorted.length; k++) {
      if (sorted[k] - sorted[k - 1] <= 2 * tolerance) throw w7Fail("patworks:io:FeatureAxis", "Axis coordinates are duplicate or ambiguous at this tolerance.");
    }
    schema.xAxis = values;
  }
  if (metadata.xAxisUnits !== undefined) {
    if (typeof metadata.xAxisUnits !== "string") throw w7Fail("patworks:io:FeatureUnits", "XAxisUnits must be one nonempty unit name.");
    schema.xAxisUnits = metadata.xAxisUnits;
  }
  if (metadata.featureUnits !== undefined) {
    let units = Array.isArray(metadata.featureUnits) ? metadata.featureUnits.slice() : [metadata.featureUnits];
    if (!units.every((u) => typeof u === "string")) throw w7Fail("patworks:io:FeatureUnits", "FeatureUnits must contain text unit names.");
    if (units.length === 1) units = Array(width).fill(units[0]);
    if (units.length !== width || units.some((u) => u === "")) throw w7Fail("patworks:io:FeatureUnits", "FeatureUnits needs a scalar or one unit per column.");
    schema.featureUnits = units;
  }
  return schema;
}

/** A dataset's metadata (its axis and axis unit), then `metadata` over it. */
function inputMetadata(input, metadata, what) {
  const base = input instanceof Dataset ? { xAxis: input.axis, ...(input.axisUnit ? { xAxisUnits: input.axisUnit } : {}) } : {};
  return featureMetadata({ ...base, ...(metadata ?? {}) }, what);
}

class FeatureSchemaTemplate {
  constructor(options) {
    const o = w7Options("featureSchema()", options, { alignment: "strict", axisTolerance: 0 });
    this.alignment = w7Member(o.alignment, "alignment of featureSchema()", ["strict", "reorder"]);
    this.axisTolerance = w7Number(o.axisTolerance, "axisTolerance of featureSchema()", { nonnegative: true });
    Object.freeze(this);
  }

  describe() {
    return { op: "FeatureSchema", version: 1, alignment: this.alignment, axisTolerance: this.axisTolerance };
  }

  /**
   * Learn the variable identities of calibration spectra: a dataset
   * (its axis and axisUnit) or { X, rows, cols }, finite and nonempty, with
   * options.metadata ({ featureNames, xAxis, xAxisUnits, featureUnits })
   * over them.
   */
  async fit(input, { metadata } = {}) {
    const m = augmentInput(input, "featureSchema().fit()");
    const schema = readFeatureSchema(inputMetadata(input, metadata, "fit()"), m.cols, this.axisTolerance);
    if (!schema.featureNames && !schema.xAxis) throw w7Fail("patworks:io:MissingFeatureMetadata", "Calibration needs Metadata.FeatureNames or Metadata.XAxis.");
    return new FittedFeatureSchema(this, schema, m.cols);
  }
}

class FittedFeatureSchema {
  constructor(template, schema, cols) {
    this.alignment = template.alignment;
    this.axisTolerance = template.axisTolerance;
    this.schema = schema;
    this.numFeaturesIn = cols;
    Object.freeze(this);
  }

  /** resolveOrder: the incoming column of each calibration variable (0-based), or the PATworks error. */
  order(metadata) {
    for (const key of Object.keys(this.schema)) {
      if (metadata[key] === undefined) throw w7Fail("patworks:io:MissingFeatureMetadata", `Prediction metadata must contain ${key[0].toUpperCase() + key.slice(1)}.`);
    }
    const p = this.numFeaturesIn;
    const incoming = readFeatureSchema(metadata, p, this.axisTolerance);
    let order = Array.from({ length: p }, (_, k) => k);
    if (this.schema.featureNames) {
      const position = new Map(incoming.featureNames.map((n, k) => [n, k]));
      order = this.schema.featureNames.map((n) => position.get(n));
      if (order.some((k) => k === undefined)) throw w7Fail("patworks:io:FeatureIdentity", "Prediction feature names must match the calibration set.");
    } else if (this.alignment === "reorder" && this.schema.xAxis) {
      const sortIndex = (values) => values.map((v, k) => [v, k]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, k]) => k);
      const reference = sortIndex(this.schema.xAxis);
      const input = sortIndex(incoming.xAxis);
      reference.forEach((r, k) => (order[r] = input[k]));
    }
    if (this.alignment === "strict" && order.some((k, j) => k !== j)) throw w7Fail("patworks:io:FeatureOrder", "Prediction variables are reordered; request Alignment=\"reorder\" explicitly.");
    if (this.schema.xAxis && order.some((k, j) => Math.abs(incoming.xAxis[k] - this.schema.xAxis[j]) > this.axisTolerance)) {
      throw w7Fail("patworks:io:FeatureAxis", "Prediction coordinates do not match the fitted physical axis.");
    }
    if (this.schema.xAxisUnits !== undefined && incoming.xAxisUnits !== this.schema.xAxisUnits) throw w7Fail("patworks:io:FeatureUnits", "Prediction axis units changed.");
    if (this.schema.featureUnits && order.some((k, j) => incoming.featureUnits[k] !== this.schema.featureUnits[j])) throw w7Fail("patworks:io:FeatureUnits", "Prediction variable units changed.");
    return order;
  }

  /**
   * Check new spectra (finite and nonempty; and put their columns back in
   * calibration order with alignment "reorder"): a dataset gives a dataset
   * on the calibration axis (and axis unit), a matrix a matrix. Values are
   * never changed.
   */
  async transform(input, { metadata } = {}) {
    const m = augmentInput(input, "featureSchema().transform()");
    if (m.cols !== this.numFeaturesIn) throw w7Fail("patworks:estimator:FeatureMismatch", `Expected ${this.numFeaturesIn} variables, received ${m.cols}.`);
    const order = this.order(inputMetadata(input, metadata, "transform()"));
    const X = new Float64Array(m.X.length);
    for (let i = 0; i < m.rows; i++) for (let j = 0; j < m.cols; j++) X[i * m.cols + j] = m.X[i * m.cols + order[j]];
    if (!(input instanceof Dataset)) return { X, rows: m.rows, cols: m.cols };
    const axis = this.schema.xAxis ? Float64Array.from(this.schema.xAxis) : Float64Array.from(order, (k) => input.axis[k]);
    return new Dataset({ ...input, X, axis, axisUnit: this.schema.xAxisUnits ?? input.axisUnit });
  }

  /** transformMetadata: incoming metadata in calibration order (fields learned at fit are the schema's). */
  transformMetadata(metadata) {
    const fields = featureMetadata(metadata, "transformMetadata()");
    const order = this.order(fields);
    const out = { ...metadata };
    for (const key of ["featureNames", "xAxis", "featureUnits"]) {
      const value = fields[key];
      if (value !== undefined && value.length === this.numFeaturesIn) out[key] = order.map((k) => value[k]);
      if (this.schema[key] !== undefined) out[key] = this.schema[key].slice();
    }
    if (this.schema.xAxisUnits !== undefined) out.xAxisUnits = this.schema.xAxisUnits;
    return out;
  }

  /** The calibration feature names, or "x_<axis value>" (%g) from the axis. */
  featureNamesOut() {
    return this.schema.featureNames ? this.schema.featureNames.slice() : this.schema.xAxis.map((v) => `x_${formatG(v, 6)}`);
  }

  describe() {
    return { op: "FeatureSchema", version: 1, alignment: this.alignment, axisTolerance: this.axisTolerance, schema: JSON.parse(JSON.stringify(this.schema)) };
  }

  dispose() {}
}

/** patworks.io.FeatureSchema: check new spectra against the calibration axis, order and units; { alignment: "strict" | "reorder", axisTolerance: 0 }. */
export const featureSchema = (options = {}) => new FeatureSchemaTemplate(options);

// ---------------------------------------------------- design of experiments

const RUN_SHEET_NAMES = ["RunID", "Block", "StandardOrder", "RunOrder", "RunType", "ReplicateGroup", "ReplicateIndex"];
const MATLAB_KEYWORDS = ["break", "case", "catch", "classdef", "continue", "else", "elseif", "end", "for", "function", "global", "if", "otherwise", "parfor", "persistent", "return", "spmd", "switch", "try", "while"];
const isVarName = (name) => /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(name) && !MATLAB_KEYWORDS.includes(name);

/** MATLAB eps(x): the spacing of doubles at |x|. */
function epsOf(x) {
  const a = Math.abs(x);
  if (!Number.isFinite(a)) return NaN;
  if (a < 2.2250738585072014e-308) return 5e-324;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, a);
  return 2 ** (((view.getUint16(0) >> 4) & 0x7ff) - 1023 - 52);
}

function textVector(value, id, allowEmpty = false) {
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : null;
  if (!list || !list.every((v) => typeof v === "string")) throw w7Fail(`patworks:doe:${id}`, "Supply a text vector.");
  if (!allowEmpty && list.some((v) => v === "")) throw w7Fail(`patworks:doe:${id}`, "Text values must be nonmissing and nonempty.");
  return list.slice();
}

/** A table (rows of objects or an object of columns) as columns, by exact name (case matters, as MATLAB). */
function doeTable(table, what) {
  const bad = () => new PatworksError("INVALID_OPTION", `${what} must be a list of row objects or an object of columns.`);
  if (Array.isArray(table)) {
    const names = [];
    for (const row of table) {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw bad();
      for (const key of Object.keys(row)) if (!names.includes(key)) names.push(key);
    }
    return { names, rows: table.length, column: (name) => table.map((row) => row[name]) };
  }
  if (table && typeof table === "object" && !ArrayBuffer.isView(table)) {
    const names = Object.keys(table);
    const columns = names.map((n) => table[n]);
    if (columns.some((c) => !Array.isArray(c) && !ArrayBuffer.isView(c))) throw bad();
    const rows = columns[0]?.length ?? 0;
    if (columns.some((c) => c.length !== rows)) throw new PatworksError("SHAPE_MISMATCH", `Every column of ${what} needs one value per row.`);
    return { names, rows, column: (name) => Array.from(table[name]) };
  }
  throw bad();
}

const rowsOfColumns = (names, columns, n) => Array.from({ length: n }, (_, i) => Object.fromEntries(names.map((name, k) => [name, columns[k][i]])));

/**
 * patworks.doe.FactorSchema: names (unique MATLAB names, not run-sheet
 * names) and { types ("continuous" (default), "categorical", "mixture"),
 * bounds ([[low, high], ...]; default [-1, 1], [0, 1] for mixture, NaN for
 * categorical), levels (per factor: null, numeric candidate levels, or the
 * labels of a categorical factor), units, mixtureGroups }.
 */
class FactorSchema {
  constructor(names, options = {}) {
    const o = w7Options("doe.factorSchema()", options, { types: null, bounds: null, levels: null, units: null, mixtureGroups: null });
    names = textVector(names, "FactorNames");
    const p = names.length;
    if (p === 0 || new Set(names).size !== p || !names.every(isVarName) || names.some((n) => RUN_SHEET_NAMES.includes(n))) {
      throw w7Fail("patworks:doe:FactorNames", "Use unique valid factor names without run-sheet names.");
    }
    const types = o.types === null ? Array(p).fill("continuous") : textVector(o.types, "FactorTypes");
    if (types.length !== p || types.some((t) => !["continuous", "categorical", "mixture"].includes(t))) throw w7Fail("patworks:doe:FactorTypes", "Declare one supported type per factor.");
    let bounds = o.bounds;
    if (bounds === null || (Array.isArray(bounds) && bounds.length === 0)) bounds = types.map((t) => (t === "mixture" ? [0, 1] : t === "categorical" ? [NaN, NaN] : [-1, 1]));
    const isNum = (v) => typeof v === "number" || v === null;
    if (!Array.isArray(bounds) || bounds.length !== p || !bounds.every((b) => Array.isArray(b) && b.length === 2 && b.every(isNum))) {
      throw w7Fail("patworks:doe:FactorBounds", "Bounds must be a real P-by-2 numeric matrix.");
    }
    bounds = bounds.map((b) => b.map((v) => (v === null ? NaN : v)));
    types.forEach((t, k) => {
      if (t !== "categorical" && (!bounds[k].every(Number.isFinite) || bounds[k][0] >= bounds[k][1])) throw w7Fail("patworks:doe:FactorBounds", "Numeric factors need finite increasing bounds.");
      if (t === "mixture" && bounds[k].some((v) => v < 0 || v > 1)) throw w7Fail("patworks:doe:MixtureBounds", "Mixture bounds must lie between zero and one.");
    });
    let levels = o.levels ?? Array(p).fill(null);
    if (!Array.isArray(levels) || levels.length !== p) throw w7Fail("patworks:doe:FactorLevel", "Levels must be a list with one entry per factor.");
    levels = levels.map((entry, k) => {
      if (types[k] === "categorical") {
        const labels = textVector(entry ?? [], "FactorLevel");
        if (!labels.length || new Set(labels).size !== labels.length) throw w7Fail("patworks:doe:FactorLevel", "Categories need unique nonempty text labels.");
        return labels;
      }
      if (entry === null || entry === undefined || (Array.isArray(entry) && entry.length === 0)) return null;
      const values = Array.from(Array.isArray(entry) || ArrayBuffer.isView(entry) ? entry : [entry]);
      if (!values.every((v) => typeof v === "number" && Number.isFinite(v)) || new Set(values).size !== values.length || values.some((v) => v < bounds[k][0] || v > bounds[k][1])) {
        throw w7Fail("patworks:doe:FactorLevel", "Numeric candidate levels must be unique and in bounds.");
      }
      return values;
    });
    const units = o.units === null ? Array(p).fill("") : textVector(o.units, "FactorUnits", true);
    if (units.length !== p) throw w7Fail("patworks:doe:FactorUnits", "Supply one unit label per factor.");
    const groups = o.mixtureGroups === null ? types.map((t) => (t === "mixture" ? "mixture" : "")) : textVector(o.mixtureGroups, "MixtureGroups", true);
    if (groups.length !== p || groups.some((g, k) => (types[k] === "mixture") !== (g !== ""))) throw w7Fail("patworks:doe:MixtureGroups", "Only mixture factors have nonempty group labels.");
    for (const group of new Set(groups.filter((g, k) => types[k] === "mixture"))) {
      const members = groups.map((g, k) => (g === group ? k : -1)).filter((k) => k >= 0);
      const low = members.reduce((s, k) => s + bounds[k][0], 0);
      const high = members.reduce((s, k) => s + bounds[k][1], 0);
      if (low > 1 + 1e-12 || high < 1 - 1e-12) throw w7Fail("patworks:doe:MixtureBounds", "Each mixture group must have a feasible unit sum.");
    }
    this.names = Object.freeze(names);
    this.types = Object.freeze(types);
    this.bounds = Object.freeze(bounds.map((b) => Object.freeze(b)));
    this.levels = Object.freeze(levels.map((l) => (l ? Object.freeze(l) : null)));
    this.units = Object.freeze(units);
    this.mixtureGroups = Object.freeze(groups);
    Object.freeze(this);
  }

  #columns(runs, what) {
    const t = doeTable(runs, what);
    if (t.names.length !== this.names.length || !this.names.every((n) => t.names.includes(n))) throw w7Fail("patworks:doe:FactorNames", "Run columns must match the declared factor names.");
    return { n: t.rows, columns: this.names.map((name) => t.column(name)) };
  }

  /** The coded matrix (runs x factors, row-major) of physical runs, checked. */
  codedMatrix(runs) {
    const { n, columns } = this.#columns(runs, "runs");
    const p = this.names.length;
    const X = new Float64Array(n * p);
    columns.forEach((value, k) => {
      if (this.types[k] === "categorical") {
        if (!value.every((v) => typeof v === "string")) throw w7Fail("patworks:doe:FactorLevel", "Categorical settings must be text labels.");
        value.forEach((v, i) => {
          const index = this.levels[k].indexOf(v);
          if (index < 0) throw w7Fail("patworks:doe:FactorLevel", "An unknown category was supplied.");
          X[i * p + k] = index + 1;
        });
        return;
      }
      const [low, high] = this.bounds[k];
      let tolerance = 1e-12;
      if (this.types[k] === "continuous") {
        let precision = Math.max(epsOf(low), epsOf(high));
        if (Number.isFinite(high - low)) precision = Math.min(precision, epsOf(high - low));
        tolerance = 8 * precision;
      }
      if (!value.every((v) => typeof v === "number" && Number.isFinite(v)) || value.some((v) => v < low - tolerance || v > high + tolerance)) {
        throw w7Fail("patworks:doe:FactorBounds", "Numeric settings must be finite columns in physical bounds.");
      }
      value.forEach((v, i) => (X[i * p + k] = this.types[k] === "mixture" ? v : (2 * (v - low)) / (high - low) - 1));
    });
    for (const group of new Set(this.mixtureGroups.filter((g, k) => this.types[k] === "mixture"))) {
      for (let i = 0; i < n; i++) {
        let sum = 0;
        this.mixtureGroups.forEach((g, k) => g === group && (sum += X[i * p + k]));
        if (Math.abs(sum - 1) > 1e-10) throw w7Fail("patworks:doe:MixtureSum", "Mixture fractions in each group must sum to one.");
      }
    }
    return { X, rows: n, cols: p };
  }

  /** encode: physical runs (rows of objects or columns; columns in any order) to coded rows. */
  encode(runs) {
    const m = this.codedMatrix(runs);
    return rowsOfColumns(this.names, this.names.map((_, k) => Array.from({ length: m.rows }, (_, i) => m.X[i * m.cols + k])), m.rows);
  }

  /** decode: coded rows back to physical rows, checked again (nothing is clipped). */
  decode(coded) {
    const { n, columns } = this.#columns(coded, "coded runs");
    const physical = columns.map((value, k) => {
      if (!value.every((v) => typeof v === "number" && Number.isFinite(v))) throw w7Fail("patworks:doe:FactorLevel", "Coded settings must be finite numeric columns.");
      if (this.types[k] === "categorical") {
        if (value.some((v) => v < 1 || v > this.levels[k].length || !Number.isInteger(v))) throw w7Fail("patworks:doe:FactorLevel", "Categorical codes must identify declared levels.");
        return value.map((v) => this.levels[k][v - 1]);
      }
      if (this.types[k] === "mixture") return value.slice();
      const [low, high] = this.bounds[k];
      return value.map((v) => low + ((v + 1) * (high - low)) / 2);
    });
    const runs = rowsOfColumns(this.names, physical, n);
    this.codedMatrix(runs);
    return runs;
  }

  /** toStruct: the portable declaration. */
  toStruct() {
    return { names: this.names.slice(), types: this.types.slice(), bounds: this.bounds.map((b) => b.slice()), levels: this.levels.map((l) => (l ? l.slice() : null)), units: this.units.slice(), mixtureGroups: this.mixtureGroups.slice() };
  }

  describe() {
    return { op: "FactorSchema", version: 1, ...this.toStruct() };
  }

  /** The factors as the engine needs them. */
  engineJSON() {
    return JSON.stringify(this.names.map((name, k) => ({ name, type: this.types[k], levels: this.levels[k] ?? [], group: this.mixtureGroups[k] })));
  }
}

function checkSchema(schema, what) {
  if (!(schema instanceof FactorSchema)) throw new PatworksError("INVALID_OPTION", `${what} needs a factor schema (pw.doe.factorSchema(...)).`);
}

function modelOptions(what, options, extra = {}) {
  const o = w7Options(what, options, { model: "linear", terms: null, ...extra });
  w7Member(o.model, `model of ${what}`, ["linear", "interactions", "quadratic"]);
  if (o.terms !== null && !(Array.isArray(o.terms) && o.terms.every((r) => Array.isArray(r) || ArrayBuffer.isView(r)))) {
    throw w7Fail("patworks:doe:ModelTerms", "Terms must be unique nonnegative integer exponent rows over the reported basis.");
  }
  if (Array.isArray(o.terms) && o.terms.length === 0) o.terms = null;
  return o;
}

function engineModelMatrix(schema, runs, model, terms) {
  const coded = schema.codedMatrix(runs);
  const json = JSON.parse(
    w7Call("MODEL_MATRIX_FAILED", () => xengine().doeModelMatrix(coded.X, coded.rows, coded.cols, schema.engineJSON(), model, terms ? JSON.stringify(terms.map((r) => Array.from(r))) : "")),
  );
  return {
    matrix: { X: Float64Array.from(json.matrix), rows: json.rows, cols: json.cols },
    info: { terms: json.terms, termNames: json.termNames, basisNames: json.basisNames, basisFactorIndices: json.basisFactorIndices, droppedMixtureFactors: json.droppedMixtureFactors, model },
  };
}

/** A response matrix: numbers (one response) or rows / { X, rows, cols }. */
function responseInput(y, rows) {
  if ((Array.isArray(y) || ArrayBuffer.isView(y)) && Array.from(y).every((v) => typeof v === "number") && y.length === rows) return { X: Float64Array.from(y), rows, cols: 1 };
  const m = w7Matrix(y, "responses");
  if (m.rows !== rows || m.cols === 0) throw w7Fail("patworks:doe:ResponseSize", "Supply one finite response row per design run.");
  return m;
}

class ResponseSurfaceModel {
  #fit;

  constructor(schema, info, fit, ycols) {
    this.#fit = fit;
    this.schema = schema;
    this.model = info.model;
    this.terms = info.terms;
    this.termNames = info.termNames;
    this.modelInfo = info;
    const q = info.terms.length;
    this.coefficients = { X: Float64Array.from(fit.coefficients), rows: q, cols: ycols };
    this.dfe = fit.dfe;
    this.residualVariance = Float64Array.from(fit.residualVariance, (v) => (v === null ? NaN : v));
    const n = fit.residuals.length / ycols;
    this.residuals = { X: Float64Array.from(fit.residuals), rows: n, cols: ycols };
    this.fittedResponse = { X: Float64Array.from(fit.fitted), rows: n, cols: ycols };
    this.rank = fit.rank;
    this.conditionNumber = fit.conditionNumber;
    Object.freeze(this);
  }

  /**
   * predict(runs, { confidence: 0.95, interval: "mean" | "prediction" }):
   * { prediction, lower, upper, details } (matrices runs x responses;
   * NaN limits without residual degrees of freedom).
   */
  predict(...args) {
    const run = async (runs, options = {}) => {
      const o = w7Options("predict()", options, { confidence: 0.95, interval: "mean" });
      w7Number(o.confidence, "confidence of predict()");
      if (!(o.confidence > 0 && o.confidence < 1)) throw w7Fail("MATLAB:validators:mustBeGreaterThan", "confidence must be between 0 and 1 (exclusive).");
      w7Member(o.interval, "interval of predict()", ["mean", "prediction"]);
      const { matrix } = engineModelMatrix(this.schema, runs, this.model, this.terms);
      const r = this.coefficients.cols;
      const out = JSON.parse(
        w7Call("PREDICT_FAILED", () =>
          xengine().doePredictSurface(matrix.X, matrix.rows, matrix.cols, this.coefficients.X, r, Float64Array.from(this.#fit.rFactor), this.dfe, this.residualVariance, o.confidence, o.interval === "prediction"),
        ),
      );
      const m = (values) => ({ X: Float64Array.from(values, (v) => (v === null ? NaN : v)), rows: matrix.rows, cols: r });
      return {
        prediction: m(out.prediction),
        lower: m(out.lower),
        upper: m(out.upper),
        details: {
          leverage: Float64Array.from(out.leverage),
          dfe: this.dfe,
          uncertaintyDefined: out.uncertaintyDefined,
          alpha: out.alpha,
          confidence: 1 - out.alpha,
          interval: o.interval,
          criticalValue: out.criticalValue ?? NaN,
          assumptions: "Independent homoscedastic Gaussian errors; marginal intervals",
        },
      };
    };
    return viaExtras(run, this, args);
  }

  describe() {
    return { op: "ResponseSurfaceModel", version: 1, schema: this.schema.toStruct(), model: this.model, terms: this.terms, termNames: this.termNames, coefficients: Array.from(this.coefficients.X) };
  }

  dispose() {}
}

/**
 * patworks.doe.desirability: overall desirability (weighted geometric
 * mean) of predictions (runs x responses); { goals ("maximize" (default),
 * "minimize", "target"; one or one per response), bounds ([[low, high],
 * ...]), targets, weights, importance }.
 */
function desirabilityOf(prediction, options) {
  const p = w7Matrix(prediction, "desirability()");
  const o = w7Options("desirability()", options, { goals: "maximize", bounds: null, targets: null, weights: null, importance: null });
  const q = p.cols;
  const fail = (message) => w7Fail("patworks:doe:DesirabilitySettings", message);
  if (!(typeof o.goals === "string" || (Array.isArray(o.goals) && o.goals.every((g) => typeof g === "string")))) throw fail("Goals must be text labels.");
  let goals = typeof o.goals === "string" ? [o.goals] : o.goals.slice();
  if (goals.length === 1) goals = Array(q).fill(goals[0]);
  const bounds = o.bounds === null ? null : Array.isArray(o.bounds) && o.bounds.length === 2 && o.bounds.every((v) => typeof v === "number") ? [o.bounds] : o.bounds;
  if (goals.length !== q || goals.some((g) => !["maximize", "minimize", "target"].includes(g)) || !Array.isArray(bounds) || bounds.length !== q || !bounds.every((b) => Array.isArray(b) && b.length === 2 && b.every((v) => typeof v === "number" && Number.isFinite(v)) && b[0] < b[1])) {
    throw fail("Declare supported goals and finite increasing bounds per response.");
  }
  const positive = (values) => {
    if (values === null) return Array(q).fill(1);
    const list = typeof values === "number" ? [values] : Array.from(values);
    if (!list.every((v) => typeof v === "number" && Number.isFinite(v) && v > 0)) throw fail("Weights and importance must be finite positive numeric values.");
    const out = list.length === 1 ? Array(q).fill(list[0]) : list;
    if (out.length !== q) throw fail("Supply a scalar or one positive value per response.");
    return out;
  };
  const weights = positive(o.weights);
  const importance = positive(o.importance);
  const targets = o.targets === null ? Array(q).fill(NaN) : (typeof o.targets === "number" ? [o.targets] : Array.from(o.targets)).map((v) => (v === null ? NaN : v));
  if (targets.length !== q || !targets.every((v) => typeof v === "number")) throw fail("Targets require one numeric value per response.");
  goals.forEach((g, k) => {
    if (g === "target" && !(Number.isFinite(targets[k]) && targets[k] > bounds[k][0] && targets[k] < bounds[k][1])) throw fail("Every target must lie strictly inside its response bounds.");
  });
  const out = JSON.parse(w7Call("DESIRABILITY_FAILED", () => xengine().doeDesirability(p.X, p.rows, p.cols, JSON.stringify({ goals, bounds, targets: targets.map((t) => (Number.isFinite(t) ? t : null)), weights, importance }))));
  return {
    overall: Float64Array.from(out.overall),
    info: {
      individual: { X: Float64Array.from(out.individual), rows: p.rows, cols: q },
      goals,
      bounds: bounds.map((b) => b.slice()),
      targets: Float64Array.from(targets),
      weights,
      importance,
      meaning: "Declared bounded utility of predictions; not a probability or validation metric",
    },
  };
}

/** asca: the level codes of one design column (levels in order of first appearance). */
function ascaLevels(values, name) {
  const valid = values.every((v) => (typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean" || (typeof v === "string" && v !== ""));
  const types = new Set(values.map((v) => typeof v));
  if (!valid || types.size > 1) throw w7Fail("patworks:doe:ASCAFactor", "Each factor must contain one valid discrete level per row.");
  const levels = [];
  const index = new Map();
  const codes = values.map((v) => {
    if (!index.has(v)) {
      index.set(v, levels.length);
      levels.push(v);
    }
    return index.get(v);
  });
  if (levels.length < 2) throw w7Fail("patworks:doe:ASCAFactor", `Factor ${name} needs at least two levels.`);
  return { levels, codes };
}

export const doe = Object.freeze({
  /** A factor schema (patworks.doe.FactorSchema); see FactorSchema above. */
  factorSchema: (names, options) => new FactorSchema(names, options),

  /**
   * modelMatrix(schema, runs, { model: "linear" | "interactions" |
   * "quadratic", terms }): { matrix ({ X, rows, cols }, coded scale), info
   * ({ terms, termNames, basisNames, basisFactorIndices (1-based),
   * droppedMixtureFactors, model }) }.
   */
  modelMatrix(...args) {
    const run = async (schema, runs, options = {}) => {
      checkSchema(schema, "modelMatrix()");
      const o = modelOptions("modelMatrix()", options);
      return engineModelMatrix(schema, runs, o.model, o.terms);
    };
    return viaExtras(run, this, args);
  },

  /**
   * diagnostics(plan, { predictionRuns }) of a plan { schema, physicalRuns,
   * model, terms }: rank, condition number, singular values, alias
   * directions (an orthonormal basis of the null space, terms x count),
   * normalized term Gram matrix, leverage, log det of the information and
   * the prediction variance (in units of the error variance) of
   * predictionRuns (none when null or a table without rows).
   */
  diagnostics(...args) {
    const run = async (plan, options = {}) => {
      if (!plan || typeof plan !== "object") throw new PatworksError("INVALID_OPTION", "diagnostics() needs a plan { schema, physicalRuns, model, terms }.");
      checkSchema(plan.schema, "diagnostics()");
      const o = w7Options("diagnostics()", options, { predictionRuns: null });
      const { model, terms } = modelOptions("diagnostics()", { model: plan.model ?? "linear", terms: plan.terms ?? null });
      const { matrix, info } = engineModelMatrix(plan.schema, plan.physicalRuns, model, terms);
      // PATworks skips an empty PredictionRuns table (its default), whatever its columns.
      const none = o.predictionRuns === null || doeTable(o.predictionRuns, "predictionRuns").rows === 0;
      const prediction = none ? null : engineModelMatrix(plan.schema, o.predictionRuns, model, info.terms).matrix;
      const d = JSON.parse(
        w7Call("DIAGNOSTICS_FAILED", () => xengine().doeDiagnostics(matrix.X, matrix.rows, matrix.cols, prediction ? prediction.X : new Float64Array(0), prediction ? prediction.rows : -1)),
      );
      const nan = (values) => Float64Array.from(values, (v) => (v === null ? NaN : v));
      return {
        rank: d.rank,
        numTerms: d.numTerms,
        numRuns: d.numRuns,
        residualDegreesOfFreedom: d.residualDegreesOfFreedom,
        isFullRank: d.isFullRank,
        conditionNumber: d.isFullRank ? d.conditionNumber : Infinity,
        singularValues: Float64Array.from(d.singularValues),
        aliasDirections: { X: Float64Array.from(d.aliasDirections), rows: d.numTerms, cols: d.aliasCount },
        normalizedTermGram: { X: Float64Array.from(d.normalizedTermGram), rows: d.numTerms, cols: d.numTerms },
        predictionVariance: prediction ? nan(d.predictionVariance) : new Float64Array(0),
        leverage: nan(d.leverage),
        logDetInformation: d.isFullRank ? d.logDetInformation : -Infinity,
        termNames: info.termNames,
        droppedMixtureFactors: info.droppedMixtureFactors,
        scope: "Conditional on the stated model; blocks and correlated errors are not fitted effects",
      };
    };
    return viaExtras(run, this, args);
  },

  /**
   * fitResponseSurface(schema, runs, y, { model, terms }): an ordinary
   * least-squares response surface (y: one number per run, or runs x
   * responses); aliased terms are refused (RANK_DEFICIENT).
   */
  fitResponseSurface(...args) {
    const run = async (schema, runs, y, options = {}) => {
      checkSchema(schema, "fitResponseSurface()");
      const o = modelOptions("fitResponseSurface()", options);
      const { matrix, info } = engineModelMatrix(schema, runs, o.model, o.terms);
      const r = responseInput(y, matrix.rows);
      const fit = JSON.parse(w7Call("FIT_FAILED", () => xengine().doeFitSurface(matrix.X, matrix.rows, matrix.cols, r.X, r.cols)));
      return new ResponseSurfaceModel(schema, info, fit, r.cols);
    };
    return viaExtras(run, this, args);
  },

  desirability(...args) {
    const run = async (prediction, options = {}) => desirabilityOf(prediction, options);
    return viaExtras(run, this, args);
  },

  /**
   * optimizeCandidates(model, candidates, { goals, bounds, targets,
   * weights, importance, constraint (runs => one boolean per run), topK: 1,
   * maxCandidates: 50000 }): the candidates ranked by desirability of the
   * model's predictions (ties by candidate order); indices are 1-based, as
   * PATworks'. Not a certified optimum: only the candidates are evaluated.
   */
  optimizeCandidates(...args) {
    const run = async (model, candidates, options = {}) => {
      if (!(model instanceof ResponseSurfaceModel)) throw new PatworksError("INVALID_OPTION", "optimizeCandidates() needs a response surface (await pw.doe.fitResponseSurface(...)).");
      const o = w7Options("optimizeCandidates()", options, { goals: "maximize", bounds: null, targets: null, weights: null, importance: null, constraint: null, topK: 1, maxCandidates: 50000 });
      w7Number(o.topK, "topK of optimizeCandidates()", { integer: true, min: 1 });
      w7Number(o.maxCandidates, "maxCandidates of optimizeCandidates()", { integer: true, min: 1 });
      const t = doeTable(candidates, "candidates");
      if (t.rows > o.maxCandidates) throw w7Fail("patworks:doe:CandidateBudget", "Candidate optimization exceeds MaxCandidates before prediction.");
      model.schema.codedMatrix(candidates);
      const rows = rowsOfColumns(t.names, t.names.map((n) => t.column(n)), t.rows);
      let mask = rows.map(() => true);
      if (o.constraint !== null) {
        if (typeof o.constraint !== "function") throw w7Fail("patworks:doe:Constraint", "constraint must be a function.");
        mask = o.constraint(rows.map((r) => ({ ...r })));
        if (!Array.isArray(mask) || mask.length !== rows.length || !mask.every((v) => typeof v === "boolean")) throw w7Fail("patworks:doe:Constraint", "constraint must return one boolean per candidate.");
      }
      const original = mask.flatMap((keep, i) => (keep ? [i + 1] : []));
      if (!original.length) throw w7Fail("patworks:doe:NoFeasibleRuns", "No feasible candidates remain for optimization.");
      if (o.topK > original.length) throw w7Fail("patworks:doe:CandidateCount", "TopK exceeds the number of feasible candidate settings.");
      const feasible = original.map((i) => rows[i - 1]);
      const { prediction } = await model.predict(feasible);
      const { overall, info } = desirabilityOf(prediction, { goals: o.goals, bounds: o.bounds, targets: o.targets, weights: o.weights, importance: o.importance });
      const ranking = original.map((_, k) => k).sort((a, b) => overall[b] - overall[a] || original[a] - original[b]);
      const chosen = ranking.slice(0, o.topK);
      const r = prediction.cols;
      const pick = (m, k) => Array.from(m.X.subarray(k * m.cols, (k + 1) * m.cols));
      return {
        selectedIndices: chosen.map((k) => original[k]),
        physicalRuns: chosen.map((k) => ({ ...feasible[k] })),
        prediction: { X: Float64Array.from(chosen.flatMap((k) => pick(prediction, k))), rows: chosen.length, cols: r },
        desirability: Float64Array.from(chosen, (k) => overall[k]),
        individualDesirability: { X: Float64Array.from(chosen.flatMap((k) => pick(info.individual, k))), rows: chosen.length, cols: r },
        rankedCandidateIndices: ranking.map((k) => original[k]),
        allScores: overall,
        feasibleCandidateIndices: original,
        objective: info,
        evaluatedCount: feasible.length,
        candidateCount: rows.length,
        globalOptimumCertified: false,
        scope: "Model predictions over the supplied feasible candidate set",
      };
    };
    return viaExtras(run, this, args);
  },

  /**
   * asca(X, design, { numComponents: 2, scale: false }): ANOVA-simultaneous
   * component analysis of spectra (a dataset, { X, rows, cols } or rows)
   * for one or two crossed factors (design: a table of one or two columns,
   * one row per spectrum), equal replication per cell. Returns { summary
   * (name, term, df, sumSquares, fractionOfTotal, numComponents per
   * effect), effects (with matrix, scores, loadings, singularValues),
   * grandMean, scale, factorNames, levels, cellIndex (1-based),
   * replicatesPerCell, totalSumSquares }.
   */
  asca(...args) {
    const run = async (data, design, options = {}) => {
      const x = w7Matrix(data, "asca()");
      const o = w7Options("asca()", options, { numComponents: 2, scale: false });
      w7Number(o.numComponents, "numComponents of asca()", { integer: true, min: 1 });
      if (typeof o.scale !== "boolean") throw new PatworksError("INVALID_OPTION", "scale of asca() must be true or false.");
      const t = doeTable(design, "design");
      if (t.rows !== x.rows || ![1, 2].includes(t.names.length)) throw w7Fail("patworks:doe:ASCADesign", "Supply one or two factor columns and one design row per spectrum.");
      const factors = t.names.map((name) => ({ name, ...ascaLevels(t.column(name), name) }));
      const nf = factors.length;
      const codes = new Uint32Array(x.rows * nf);
      factors.forEach((f, k) => f.codes.forEach((c, i) => (codes[i * nf + k] = c)));
      const levels = Uint32Array.from(factors, (f) => f.levels.length);
      const out = JSON.parse(w7Call("ASCA_FAILED", () => xengine().doeAsca(x.X, x.rows, x.cols, codes, levels, o.numComponents, o.scale)));
      const nan = (v) => (v === null ? NaN : v);
      const effects = out.effects.map((e) => ({
        name: e.term === "main" ? factors[e.factor].name : e.term === "interaction" ? factors.map((f) => f.name).join(" × ") : "Residual",
        term: e.term,
        df: e.df,
        matrix: { X: Float64Array.from(e.matrix), rows: x.rows, cols: x.cols },
        sumSquares: e.sumSquares,
        fractionOfTotal: nan(e.fractionOfTotal),
        numComponents: e.numComponents,
        scores: { X: Float64Array.from(e.scores), rows: x.rows, cols: e.numComponents },
        loadings: { X: Float64Array.from(e.loadings), rows: x.cols, cols: e.numComponents },
        singularValues: Float64Array.from(e.singularValues),
      }));
      return {
        summary: effects.map(({ name, term, df, sumSquares, fractionOfTotal, numComponents }) => ({ name, term, df, sumSquares, fractionOfTotal, numComponents })),
        effects,
        grandMean: Float64Array.from(out.grandMean),
        scale: Float64Array.from(out.scale),
        factorNames: factors.map((f) => f.name),
        levels: factors.map((f) => f.levels),
        cellIndex: Uint32Array.from(out.cellIndex, (c) => c + 1),
        replicatesPerCell: out.replicatesPerCell,
        totalSumSquares: out.totalSumSquares,
      };
    };
    return viaExtras(run, this, args);
  },

  /**
   * joinSpectra(plan, runIds, X, { replicates: "error" | "mean" }): spectra
   * measured in any order put in the plan's order (plan.runIds), by run id,
   * never by position; duplicates are averaged only with replicates "mean".
   * X: a dataset, { X, rows, cols } or rows. Returns { X, rows, cols, info
   * ({ runIds, replicateCounts, observedRows (1-based rows of X, as
   * PATworks' find()), replicatePolicy }) }.
   */
  async joinSpectra(plan, runIds, data, options = {}) {
    const o = w7Options("joinSpectra()", options, { replicates: "error" });
    w7Member(o.replicates, "replicates of joinSpectra()", ["error", "mean"]);
    const planned = plan?.runIds ?? plan?.RunIDs;
    if (!Array.isArray(planned) || !planned.every((id) => typeof id === "string")) throw new PatworksError("INVALID_OPTION", "joinSpectra() needs a plan with runIds (a list of text ids).");
    const ids = typeof runIds === "string" ? [runIds] : runIds;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) throw w7Fail("patworks:doe:RunIdentity", "Measured run IDs must be explicit text labels.");
    const x = w7Matrix(data, "joinSpectra()");
    if (x.rows === 0 || x.cols === 0) throw w7Fail("MATLAB:validators:mustBeNonempty", "Spectra must not be empty.");
    if (!x.X.every(Number.isFinite)) throw w7Fail("MATLAB:validators:mustBeFinite", "Spectra must be finite.");
    if (ids.length !== x.rows || ids.some((id) => id === "")) throw w7Fail("patworks:doe:RunIdentity", "Each spectrum needs one nonempty measured run ID.");
    if (new Set(planned).size !== planned.length) throw w7Fail("patworks:doe:RunIdentity", "Planned run IDs must be unique.");
    const position = new Map(planned.map((id, k) => [id, k]));
    if (ids.some((id) => !position.has(id))) throw w7Fail("patworks:doe:ExtraRunID", "Measured run IDs contain unplanned experiments.");
    const observed = planned.map(() => []);
    ids.forEach((id, i) => observed[position.get(id)].push(i));
    if (observed.some((rows) => rows.length === 0)) throw w7Fail("patworks:doe:MissingRunID", "Measured spectra are missing planned experiments.");
    if (observed.some((rows) => rows.length > 1) && o.replicates === "error") throw w7Fail("patworks:doe:DuplicateRunID", "Choose an explicit measurement replicate policy for duplicate IDs.");
    const X = new Float64Array(planned.length * x.cols);
    observed.forEach((rows, run) => {
      for (let j = 0; j < x.cols; j++) X[run * x.cols + j] = rows.reduce((s, i) => s + x.X[i * x.cols + j], 0) / rows.length;
    });
    return { X, rows: planned.length, cols: x.cols, info: { runIds: planned.slice(), replicateCounts: observed.map((r) => r.length), observedRows: observed.map((rows) => rows.map((i) => i + 1)), replicatePolicy: o.replicates, order: "StandardOrder" } };
  },

  /**
   * planRunSheet(plan): the runs in execution order, { runs (row objects:
   * RunID, Block, StandardOrder, RunOrder, RunType, ReplicateGroup,
   * ReplicateIndex, then one physical value per factor), variableNames,
   * variableUnits }. plan: { schema, physicalRuns, runIds, runOrder
   * (1-based standard-order row of each execution position), blocks,
   * runTypes, replicateGroup, replicateIndex }; what is left out is filled
   * in as design() does without randomisation (see planRecord).
   */
  planRunSheet(plan) {
    return runSheetOf(planRecord(plan, "planRunSheet()"));
  },

  /**
   * exportPlan(plan, format: "csv" | "json"): the text PATworks' exportPlan
   * writes to a .csv or .json file: the run sheet as CSV, or the plan record
   * (FormatVersion "1.0", Factors, Model, Terms, ModelInfo, Provenance,
   * Diagnostics, Runs, CodedRuns, CodedRunOrder) as pretty-printed JSON,
   * nonfinite numbers as null. Nothing is written: save the text yourself.
   */
  exportPlan(...args) {
    const run = async (plan, format) => {
      if (typeof format !== "string") throw w7Fail("patworks:doe:ExportFormat", "Use a .csv or .json destination (format \"csv\" or \"json\").");
      const kind = format.toLowerCase().replace(/^.*\./, "");
      if (kind !== "csv" && kind !== "json") throw w7Fail("patworks:doe:ExportFormat", "Use a .csv or .json destination (format \"csv\" or \"json\").");
      const record = planRecord(plan, "exportPlan()");
      const sheet = runSheetOf(record);
      if (kind === "csv") return planCSV(sheet);
      return planJSON(record, sheet);
    };
    return viaExtras(run, this, args);
  },
});

// ---------------------------------------------------- run sheets and plan exports

/** A field of a caller's plan by its camelCase or MATLAB name. */
const planField = (plan, camel, matlab) => (plan[camel] !== undefined ? plan[camel] : plan[matlab]);

/**
 * A caller's plan, checked and completed: the fields design() would have
 * set, for runs in standard order without randomisation, when left out:
 * runIds "RUN-000001", ..., runOrder 1..n, blocks 1, runTypes "design",
 * replicateGroup the index of each run's coded settings among the sorted
 * distinct settings (MATLAB's unique(codes, 'rows')), replicateIndex its
 * occurrence within the group.
 */
function planRecord(plan, what) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) throw new PatworksError("INVALID_OPTION", `${what} needs a plan { schema, physicalRuns, runIds, runOrder, ... }.`);
  const schema = planField(plan, "schema", "Schema");
  checkSchema(schema, what);
  const physical = planField(plan, "physicalRuns", "PhysicalRuns");
  const coded = schema.codedMatrix(physical);
  const table = doeTable(physical, "physicalRuns");
  const n = coded.rows;
  const p = coded.cols;
  const list = (camel, matlab, fallback, check) => {
    const value = planField(plan, camel, matlab);
    if (value === undefined || value === null) return fallback();
    const values = Array.from(ArrayBuffer.isView(value) ? value : Array.isArray(value) ? value : [value]);
    if (values.length !== n || !values.every(check)) throw w7Fail("patworks:doe:RunIdentity", `${camel} of ${what} needs one valid entry per standard-order run.`);
    return values;
  };
  const positiveInteger = (v) => Number.isInteger(v) && v >= 1;
  const runIds = list("runIds", "RunIDs", () => Array.from({ length: n }, (_, i) => `RUN-${String(i + 1).padStart(6, "0")}`), (v) => typeof v === "string" && v !== "");
  const runOrder = list("runOrder", "RunOrder", () => Array.from({ length: n }, (_, i) => i + 1), positiveInteger);
  if (runOrder.slice().sort((a, b) => a - b).some((v, i) => v !== i + 1) || new Set(runIds).size !== n) {
    throw w7Fail("patworks:doe:RunIdentity", "Plan IDs and execution order must identify every run exactly once.");
  }
  const blocks = list("blocks", "Blocks", () => Array(n).fill(1), (v) => (typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean" || (typeof v === "string" && v !== ""));
  const runTypes = list("runTypes", "RunTypes", () => Array(n).fill("design"), (v) => typeof v === "string" && v !== "");
  let defaultGroups = null;
  const groups = () => {
    if (defaultGroups) return defaultGroups;
    const row = (i) => Array.from(coded.X.subarray(i * p, (i + 1) * p));
    const compare = (a, b) => {
      for (let k = 0; k < p; k++) if (a[k] !== b[k]) return a[k] - b[k];
      return 0;
    };
    const distinct = [];
    for (const r of Array.from({ length: n }, (_, i) => row(i)).sort(compare)) if (!distinct.length || compare(distinct[distinct.length - 1], r) !== 0) distinct.push(r);
    const group = Array.from({ length: n }, (_, i) => distinct.findIndex((d) => compare(d, row(i)) === 0) + 1);
    const seen = new Map();
    const index = group.map((g) => {
      seen.set(g, (seen.get(g) ?? 0) + 1);
      return seen.get(g);
    });
    defaultGroups = { group, index };
    return defaultGroups;
  };
  const replicateGroup = list("replicateGroup", "ReplicateGroup", () => groups().group, positiveInteger);
  const replicateIndex = list("replicateIndex", "ReplicateIndex", () => groups().index, positiveInteger);
  const { model, terms } = modelOptions(what, { model: planField(plan, "model", "Model") ?? "linear", terms: planField(plan, "terms", "Terms") ?? null });
  const provenance = planField(plan, "provenance", "Provenance") ?? {};
  return {
    schema,
    physicalRuns: rowsOfColumns(schema.names, schema.names.map((name) => table.column(name)), n),
    n,
    runIds,
    runOrder,
    blocks,
    runTypes,
    replicateGroup,
    replicateIndex,
    model,
    terms,
    provenance,
  };
}

function runSheetOf(record) {
  const { schema, runOrder } = record;
  const runs = runOrder.map((standard, position) => {
    const i = standard - 1;
    const row = {
      RunID: record.runIds[i],
      Block: record.blocks[i],
      StandardOrder: standard,
      RunOrder: position + 1,
      RunType: record.runTypes[i],
      ReplicateGroup: record.replicateGroup[i],
      ReplicateIndex: record.replicateIndex[i],
    };
    for (const name of schema.names) row[name] = record.physicalRuns[i][name];
    return row;
  });
  return { runs, variableNames: [...RUN_SHEET_NAMES, ...schema.names], variableUnits: [...Array(RUN_SHEET_NAMES.length).fill(""), ...schema.units] };
}

/** C's %.15g (writetable's numbers). */
function formatG15(x) {
  if (!Number.isFinite(x)) return Number.isNaN(x) ? "NaN" : x > 0 ? "Inf" : "-Inf";
  if (x === 0) return Object.is(x, -0) ? "-0" : "0";
  const exponent = Math.floor(Math.log10(Math.abs(Number(x.toPrecision(15)))));
  if (exponent < -4 || exponent >= 15) {
    const [mantissa, e] = x.toExponential(14).split("e");
    const trimmed = mantissa.includes(".") ? mantissa.replace(/0+$/, "").replace(/\.$/, "") : mantissa;
    const power = Number(e);
    return `${trimmed}e${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`;
  }
  const fixed = x.toFixed(Math.max(0, 14 - exponent));
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

function planCSV(sheet) {
  const cell = (v) => {
    if (typeof v === "number") return formatG15(v);
    if (typeof v === "boolean") return v ? "1" : "0";
    const text = String(v);
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [sheet.variableNames.join(","), ...sheet.runs.map((row) => sheet.variableNames.map((name) => cell(row[name])).join(","))];
  return lines.join("\n") + "\n";
}

/** A row-major { X, rows, cols } as nested rows (jsonencode of a matrix; an empty one is []). */
const nestedRows = (m) => (m.rows === 0 || m.cols === 0 ? [] : Array.from({ length: m.rows }, (_, i) => Array.from(m.X.subarray(i * m.cols, (i + 1) * m.cols))));

async function planJSON(record, sheet) {
  const { schema } = record;
  const plan = { schema, physicalRuns: record.physicalRuns, model: record.model, terms: record.terms };
  const [{ info }, d] = await Promise.all([doe.modelMatrix(schema, record.physicalRuns, { model: record.model, terms: record.terms }), doe.diagnostics(plan)]);
  const s = schema.toStruct();
  const value = {
    FormatVersion: "1.0",
    Factors: { Names: s.names, Types: s.types, Bounds: s.bounds, Levels: s.levels.map((l) => l ?? []), Units: s.units, MixtureGroups: s.mixtureGroups },
    Model: record.model,
    Terms: info.terms,
    ModelInfo: { Terms: info.terms, TermNames: info.termNames, BasisNames: info.basisNames, BasisFactorIndices: info.basisFactorIndices, DroppedMixtureFactors: info.droppedMixtureFactors, Model: record.model },
    Provenance: record.provenance,
    Diagnostics: {
      Rank: d.rank,
      NumTerms: d.numTerms,
      NumRuns: d.numRuns,
      ResidualDegreesOfFreedom: d.residualDegreesOfFreedom,
      IsFullRank: d.isFullRank,
      ConditionNumber: d.conditionNumber,
      SingularValues: Array.from(d.singularValues),
      AliasDirections: nestedRows(d.aliasDirections),
      NormalizedTermGram: nestedRows(d.normalizedTermGram),
      PredictionVariance: [],
      Leverage: Array.from(d.leverage),
      LogDetInformation: d.logDetInformation,
      TermNames: d.termNames,
      DroppedMixtureFactors: d.droppedMixtureFactors,
      Scope: d.scope,
    },
    Runs: sheet.runs,
    CodedRuns: schema.encode(record.physicalRuns),
    CodedRunOrder: "StandardOrder",
  };
  // JSON.stringify writes NaN and ±Infinity as null, as jsonencode does.
  return JSON.stringify(value, null, 2) + "\n";
}
// ============================================================ end of augmentation, MultiwayPCA, design of experiments, FeatureSchema

// ================================================= model-selection workflows
//
// PATworks' model-selection workflows (porting batch 4): parameterGrid,
// stepGrid, gridSearch, nestedValidate and permutationTest
// (patworks.modelSelection) and randomizationTest (patworks.metrics). The
// cross-validations, scores, ranks, row orders and sign patterns are
// computed by the engine (crates/patworks-core/src/search.rs and
// permutation.rs); the loops, factories and callbacks are here. Results are
// plain objects (rows for tables, arrays for plots). Long runs take
// `onProgress`, called with { stage, done, total } after each unit of work
// and awaited; the work runs on the calling thread, which in the page is the
// script cell's Web Worker.

/** The most candidates parameterGrid, stepGrid and gridSearch accept. */
export const MAX_GRID_CANDIDATES = 1000;
/** The most shuffles permutationTest runs. */
export const MAX_PERMUTATIONS = 100000;

// PATworks identifiers of these workflows and the codes they get here.
const WORKFLOW_CODES = {
  "patworks:modelSelection:InvalidGrid": "INVALID_GRID",
  "patworks:modelSelection:GridTooLarge": "GRID_TOO_LARGE",
  "patworks:modelSelection:InvalidStepConstructor": "INVALID_OPTION",
  "patworks:modelSelection:InvalidStepFilter": "INVALID_OPTION",
  "patworks:modelSelection:NoSuccessfulCandidates": "NO_SUCCESSFUL_CANDIDATES",
  "patworks:modelSelection:MissingDirection": "MISSING_DIRECTION",
  "patworks:modelSelection:DirectionConflict": "DIRECTION_CONFLICT",
  "patworks:modelSelection:InvalidScore": "INVALID_SCORE",
  "patworks:modelSelection:InvalidWeights": "INVALID_OPTION",
  "patworks:modelSelection:InvalidSplits": "INVALID_SPLIT",
  "patworks:modelSelection:PredictionSize": "SHAPE_MISMATCH",
  "patworks:modelSelection:ResponseSize": "NON_FINITE",
  "patworks:modelSelection:NestedSearchResult": "NESTED_SEARCH_RESULT",
  "patworks:modelSelection:NestedGroupLeakage": "NESTED_GROUP_LEAKAGE",
  "patworks:modelSelection:NestedInnerSamples": "NESTED_INNER_SAMPLES",
  "patworks:modelSelection:NestedInnerDesign": "NESTED_INNER_DESIGN",
  "patworks:modelSelection:PermutationIndices": "PERMUTATION_INDICES",
  "patworks:modelSelection:PermutationExchangeability": "PERMUTATION_EXCHANGEABILITY",
  "patworks:metrics:RandomizationSize": "SHAPE_MISMATCH",
  "patworks:metrics:RandomizationGroups": "INVALID_LABELS",
  "patworks:metrics:RandomizationUnits": "TOO_FEW_UNITS",
  "patworks:regression:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "MATLAB:validators:mustBeFinite": "NON_FINITE",
};

/** A workflow error with its PATworks identifier, as the engine's read. */
const workflowError = (id, message) => new PatworksError(WORKFLOW_CODES[id] ?? "INVALID_OPTION", `${message} (${id})`, { id });

/** Options by their canonical names (any case, as PATworks'); unknown names refused. */
function workflowOptions(name, options, allowed) {
  if (options === undefined) return {};
  if (!isPlainObject(options)) throw new PatworksError("INVALID_OPTION", `Options of ${name} must be an object.`);
  const out = {};
  for (const [key, value] of Object.entries(options)) {
    const canonical = allowed.find((option) => option.toLowerCase() === key.toLowerCase());
    if (!canonical) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${name} (${allowed.join(", ")}).`);
    if (Object.hasOwn(out, canonical)) throw new PatworksError("INVALID_OPTION", `Give ${canonical} once.`);
    if (value !== undefined) out[canonical] = value;
  }
  return out;
}

const SPLIT_KEYS = ["method", "folds", "blockSize", "seed"];
const wholeNumber = (value, name, min, max) => {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new PatworksError("INVALID_OPTION", `${name} must be a whole number from ${min} to ${max}; got ${shown(value)}.`);
  }
  return value;
};
const oneOf = (value, name, allowed) => {
  if (!allowed.includes(value)) throw new PatworksError("INVALID_OPTION", `${name} must be ${allowed.map((a) => JSON.stringify(a)).join(" or ")}; got ${shown(value)}.`);
  return value;
};
const callback = (value, name) => {
  if (value !== undefined && typeof value !== "function") throw new PatworksError("INVALID_OPTION", `${name} must be a function.`);
  return value ?? null;
};
const report = async (onProgress, event) => {
  if (onProgress) await onProgress(event);
};

/**
 * The folds of a cross-validation of `dataset` (as crossValidate makes them,
 * with its warning for grouped data split row-wise).
 */
function workflowFolds(dataset, options) {
  requireEngine();
  const names = dataset.groupNames();
  const { method, folds, blockSize, seed } = options;
  const split = resolveSplit(dataset.rows, { method, folds, blockSize, seed }, names.length);
  const foldIds =
    split.method === "groups"
      ? Uint32Array.from(dataset.groups, (group) => names.indexOf(group))
      : engineCall("INVALID_SPLIT", () => engine.makeFoldIds(dataset.rows, split.method, split.folds, split.blockSize, split.seed));
  const warnings = [];
  if (names.length && split.method !== "groups") {
    const foldsOf = new Map();
    dataset.groups.forEach((group, i) => foldsOf.set(group, (foldsOf.get(group) ?? new Set()).add(foldIds[i])));
    const spread = [...foldsOf.values()].filter((set) => set.size > 1).length;
    if (spread) {
      warnings.push(
        `${spread} of ${names.length} groups (${dataset.groupName ?? "group"}) have rows in more than one fold, so this estimate is optimistic for new groups. Use { method: "groups" } to hold out whole groups.`,
      );
    }
  }
  const numFolds = Math.max(...foldIds) + 1;
  return { split, foldIds, names, warnings, numFolds };
}

/** Whether a fold puts rows of one group in training and test. */
const splitsGroups = (dataset, foldIds) => {
  if (!dataset.groups) return false;
  const folds = new Map();
  dataset.groups.forEach((group, i) => folds.set(group, (folds.get(group) ?? new Set()).add(foldIds[i])));
  return [...folds.values()].some((set) => set.size > 1);
};

/** The split record of a result: resolved options, fold ids, group names. */
const splitRecord = (plan) => ({
  ...plan.split,
  ...(plan.split.method === "groups" ? { foldNames: plan.names } : {}),
  numFolds: plan.numFolds,
  foldIds: Array.from(plan.foldIds),
});

/** An engine error, typed; a fold named as crossValidate names it. */
function engineFailure(error, fallback, dataset, plan) {
  if (error instanceof PatworksError) return error;
  let message = error?.message ?? String(error);
  if (/patworks:preprocessing:/.test(message)) return preprocessError(error, dataset);
  if (plan) {
    message = message.replace(/(t)raining rows of fold (\d+) \(0-based\)/gi, (_, t, index) => {
      const k = Number(index);
      const held = dataset.ids.filter((_, i) => plan.foldIds[i] === k);
      const what =
        plan.split.method === "groups"
          ? `without ${dataset.groupName ?? "group"} "${plan.names[k]}"`
          : held.length === 1
            ? `without ${held[0]}`
            : `of fold ${k + 1} of ${plan.numFolds} (without ${held.slice(0, 3).join(", ")}${held.length > 3 ? `, … ${held.length} rows` : ""})`;
      return `${t}raining rows ${what}`;
    });
  }
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (id && WORKFLOW_CODES[id]) return new PatworksError(WORKFLOW_CODES[id], message, { id });
  return metricsError(new Error(message), fallback);
}

/** Any thrown value as a PatworksError (a factory's own errors too). */
const asPatworksError = (error, code) =>
  error instanceof PatworksError ? error : new PatworksError(error?.code ?? code, error?.message ?? String(error));

/**
 * A copy of settings: plain objects and arrays copied all the way down,
 * typed arrays sliced, anything else (functions, class instances) shared.
 * MATLAB passes a settings struct by value; this is the nearest JavaScript.
 */
function plainCopy(value) {
  if (Array.isArray(value)) return value.map(plainCopy);
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return value.slice();
  if (value !== null && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainCopy(v)]));
  }
  return value;
}

/** plainCopy, with its plain objects and arrays frozen (as results keep it). */
function frozenCopy(value) {
  const copy = plainCopy(value);
  const freeze = (v) => {
    if (Array.isArray(v) || (v !== null && typeof v === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(v)))) {
      Object.values(v).forEach(freeze);
      Object.freeze(v);
    }
  };
  freeze(copy);
  return copy;
}

/** Row weights (PATworks' SampleWeights), checked as runCVFolds checks them. */
function rowWeights(weights, rows, id = "patworks:modelSelection:InvalidWeights") {
  if (weights === undefined || weights === null) return null;
  if (typeof weights !== "object" || weights.length !== rows || !Array.from(weights).every((v) => typeof v === "number")) {
    throw workflowError(id, `weights must hold one number per row (${rows}).`);
  }
  const w = Float64Array.from(weights);
  if (w.some((v) => !Number.isFinite(v) || v < 0) || !w.some((v) => v > 0) || !Number.isFinite(w.reduce((t, v) => t + v, 0))) {
    throw workflowError(id, "SampleWeights must be finite nonnegative row weights with positive sum.");
  }
  return w;
}

/** One label per row coded by first appearance (unique(labels, 'stable')); empty for none. */
function labelCodes(values, rows, name, id, message) {
  if (values === undefined || values === null) return new Uint32Array(0);
  if (typeof values !== "object" || typeof values.length !== "number") throw workflowError(id, message);
  const list = Array.from(values);
  if (!list.length) return new Uint32Array(0);
  const kinds = new Set(list.map((v) => typeof v));
  const kind = [...kinds][0];
  if (list.length !== rows || kinds.size > 1 || !["string", "number", "boolean"].includes(kind) || list.some((v) => typeof v === "number" && !Number.isFinite(v))) {
    throw workflowError(id, message);
  }
  const codes = new Map();
  return Uint32Array.from(list, (v) => {
    if (!codes.has(v)) codes.set(v, codes.size);
    return codes.get(v);
  });
}

/**
 * Scoring, direction and aggregation of a search (gridSearch's
 * resolveSearchDirection and resolveAggregation): "auto" scores by the
 * pooled RMSE, a metric name ranks in its own direction, a function needs
 * an explicit direction. Checked before any candidate is built.
 */
function searchScoring(name, { scoring = "auto", direction = "auto", aggregation = "auto" }) {
  oneOf(direction, `direction of ${name}`, ["auto", "minimize", "maximize"]);
  oneOf(aggregation, `aggregation of ${name}`, ["auto", "pooled", "mean-fold"]);
  const resolvedAggregation = aggregation === "auto" ? "pooled" : aggregation;
  if (typeof scoring === "function") {
    if (direction === "auto") {
      throw workflowError("patworks:modelSelection:MissingDirection", 'A scoring function needs an explicit direction: "minimize" (errors such as RMSE) or "maximize" (R²).');
    }
    return { metric: null, fn: scoring, label: "custom", maximize: direction === "maximize", direction, aggregation: resolvedAggregation };
  }
  if (typeof scoring !== "string") throw new PatworksError("INVALID_OPTION", `scoring of ${name} must be a metric name or a function (truth, predictions[, weights]) => number.`);
  if (/^model$/i.test(scoring)) throw new PatworksError("INVALID_OPTION", 'Scoring "model" (the estimator\'s own score) is not ported; use "r2".');
  const auto = /^auto$/i.test(scoring);
  const metric = auto ? "rmse" : metricDefinition(scoring).name;
  let resolved = direction;
  if (direction === "auto" || auto) {
    const natural = metricDefinition(metric).direction;
    if (natural === "none") {
      throw workflowError(
        "patworks:modelSelection:MissingDirection",
        `Scoring "${metric}" has no better direction (it has a target value), so a search cannot rank by it. Rank by a function with an explicit direction, e.g. (y, p) => |1 - slope|, "minimize".`,
      );
    }
    if (auto && direction !== "auto" && direction !== natural) {
      throw workflowError(
        "patworks:modelSelection:DirectionConflict",
        `Scoring="auto" chose "${metric}", which should be ${natural}d, but direction "${direction}" was given. Remove direction, or set scoring explicitly.`,
      );
    }
    resolved = natural;
  }
  return { metric, fn: null, label: metric, maximize: resolved === "maximize", direction: resolved, aggregation: resolvedAggregation };
}

/** A scoring function's value, checked as runCVFolds checks it. */
async function callScore(fn, truth, predicted, weights, allowNaN) {
  const value = weights ? await fn(truth, predicted, weights) : await fn(truth, predicted);
  if (typeof value !== "number" || !(Number.isFinite(value) || (allowNaN && Number.isNaN(value)))) {
    throw workflowError("patworks:modelSelection:InvalidScore", "Scoring must return a finite real numeric scalar.");
  }
  return value;
}

/**
 * A cross-validation's scores from its out-of-fold predictions: each fold's,
 * their mean, the pooled score (fold order) and the selected one.
 */
async function cvScores(scoring, y, predicted, foldIds, weights) {
  if (scoring.metric) {
    let out;
    try {
      out = xengine().cvScore(scoring.metric, scoring.aggregation, y, predicted, foldIds, weights ?? new Float64Array(0));
    } catch (error) {
      throw engineFailure(error, "INVALID_SCORE");
    }
    return { score: out[0], pooledScore: out[1], meanScore: out[2], foldScores: Array.from(out.subarray(3)) };
  }
  const pooled = scoring.aggregation === "pooled";
  const numFolds = Math.max(...foldIds) + 1;
  const order = [];
  const foldScores = [];
  for (let k = 0; k < numFolds; k++) {
    const rows = [];
    foldIds.forEach((f, i) => f === k && rows.push(i));
    order.push(...rows);
    const w = weights && Float64Array.from(rows, (i) => weights[i]);
    if (w && !w.some((v) => v > 0)) {
      if (!pooled) throw workflowError("patworks:modelSelection:InvalidWeights", "Every test split needs positive total weight.");
      foldScores.push(NaN);
      continue;
    }
    foldScores.push(await callScore(scoring.fn, Float64Array.from(rows, (i) => y[i]), Float64Array.from(rows, (i) => predicted[i]), w, pooled));
  }
  const meanScore = foldScores.reduce((t, v) => t + v, 0) / numFolds;
  let pooledScore = NaN;
  if (pooled) {
    pooledScore = await callScore(scoring.fn, Float64Array.from(order, (i) => y[i]), Float64Array.from(order, (i) => predicted[i]), weights && Float64Array.from(order, (i) => weights[i]), false);
  }
  return { score: pooled ? pooledScore : meanScore, pooledScore, meanScore, foldScores };
}

/** A pipeline template as the engine's grid candidate. */
function candidateSpec(template) {
  const last = template.steps[template.steps.length - 1];
  return {
    steps: JSON.parse(engineSteps(template.steps.slice(0, -1))),
    model: MODELS[last.op].engine,
    components: last.components ?? 1,
    fitIntercept: last.fitIntercept ?? true,
    scale: last.scale,
  };
}

/**
 * Port of patworks.modelSelection.parameterGrid: every combination of the
 * values of `grid`, one plain object per combination, the first key varying
 * fastest. A value that is not an array is one value; to try array-valued
 * settings, list them: { reference: [spectrumA, spectrumB] }. An empty
 * object gives one candidate without settings; an empty list is refused
 * (INVALID_GRID), and so are more than MAX_GRID_CANDIDATES combinations
 * (GRID_TOO_LARGE).
 */
export function parameterGrid(grid) {
  if (!isPlainObject(grid)) {
    throw workflowError("patworks:modelSelection:InvalidGrid", "parameterGrid needs an object whose keys hold the values to try, e.g. { window: [7, 11], components: [2, 4] }.");
  }
  const names = Object.keys(grid);
  const lists = names.map((name) => {
    const value = grid[name];
    const list = Array.isArray(value) ? value : ArrayBuffer.isView(value) ? Array.from(value) : [value];
    if (!list.length || value === undefined) throw workflowError("patworks:modelSelection:InvalidGrid", `Each grid field must be a nonempty list; "${name}" is not.`);
    return list;
  });
  checkGridSize(lists.map((list) => list.length), "parameterGrid");
  let candidates = [{}];
  names.forEach((name, k) => {
    const expanded = [];
    for (const value of lists[k]) for (const candidate of candidates) expanded.push({ ...candidate, [name]: value });
    candidates = expanded;
  });
  return candidates;
}

function checkGridSize(counts, name) {
  const total = counts.reduce((t, c) => t * c, 1);
  if (total > MAX_GRID_CANDIDATES) {
    throw workflowError("patworks:modelSelection:GridTooLarge", `${name}: ${counts.join(" x ")} = ${total} combinations is more than the ${MAX_GRID_CANDIDATES} a grid may hold; search a coarser grid, or in stages.`);
  }
}

/**
 * Port of patworks.modelSelection.stepGrid: one preprocessing step for every
 * combination of the option values in `grid`, e.g.
 *   pw.stepGrid(pw.savgol, { window: [7, 11, 15], polyOrder: 2, derivative: [1, 2] })
 * `factory` is a step factory (pw.savgol, pw.msc, ...) or a step name
 * ("SavGol"). A value that is not an array is used as is; the first option
 * varies fastest. `filter: (settings) => boolean` keeps a combination.
 * As in PATworks, combinations with derivative > polyOrder and those the
 * step refuses are dropped silently (check the length), and so is a
 * Savitzky-Golay step whose filter equals one of polyOrder - 1 in the grid
 * (polyOrder - 1 - derivative even; "interp" padding excepted).
 */
export function stepGrid(factory, grid = {}) {
  const make = typeof factory === "string" ? (options) => step(factory, options) : factory;
  if (typeof make !== "function") {
    throw workflowError("patworks:modelSelection:InvalidStepConstructor", 'Supply a step factory such as pw.savgol, or a step name such as "SavGol".');
  }
  if (!isPlainObject(grid)) throw new PatworksError("INVALID_OPTION", "stepGrid options must be an object of option values, e.g. { window: [7, 11] }.");
  let filter = null;
  const names = [];
  const lists = [];
  for (const [key, value] of Object.entries(grid)) {
    if (key.toLowerCase() === "filter") {
      if (value !== undefined && value !== null && typeof value !== "function") {
        throw workflowError("patworks:modelSelection:InvalidStepFilter", "filter must be a function (settings) => true or false.");
      }
      filter = value ?? null;
      continue;
    }
    names.push(key);
    lists.push(Array.isArray(value) ? value : ArrayBuffer.isView(value) ? Array.from(value) : [value]);
  }
  // A preprocessing step whose options the engine accepts (PATworks:
  // validateUnfittedStep and the constructor's own checks).
  const resolved = (spec) => {
    if (!spec || typeof spec.op !== "string" || isModel(spec)) {
      throw new PatworksError("INVALID_STEP", "stepGrid makes preprocessing steps; tune model settings with parameterGrid and gridSearch.");
    }
    return resolveSteps([spec])[0];
  };
  if (!names.length) {
    const spec = make();
    resolved(spec);
    return [spec];
  }
  if (lists.some((list) => !list.length)) return [];
  checkGridSize(lists.map((list) => list.length), "stepGrid");
  const lookup = (name) => names.find((n) => n.toLowerCase() === name.toLowerCase());
  const kept = [];
  const index = names.map(() => 0);
  const total = lists.reduce((t, list) => t * list.length, 1);
  for (let row = 0; row < total; row++) {
    const settings = Object.fromEntries(names.map((name, p) => [name, lists[p][index[p]]]));
    for (let p = 0; p < names.length && ++index[p] === lists[p].length; p++) index[p] = 0;
    const d = settings[lookup("derivative")];
    const order = settings[lookup("polyOrder")];
    if (typeof d === "number" && typeof order === "number" && d > order) continue;
    if (filter && !filter({ ...settings })) continue;
    try {
      const spec = make({ ...settings });
      kept.push({ spec, options: resolved(spec) });
    } catch {
      // Combinations the step refuses are dropped, as PATworks drops them.
    }
  }
  const sg = kept.filter((k) => k.options.op === "SavGol").map((k) => k.options);
  const same = (a, b) => a.Window === b.Window && a.Derivative === b.Derivative && a.PaddingMode === b.PaddingMode && a.Dimension === b.Dimension;
  return kept
    .filter(({ options: o }) => {
      if (o.op !== "SavGol" || sg.length < 2) return true;
      const lower = o.PolyOrder - 1;
      if (o.PaddingMode === "interp" || lower < o.Derivative || (lower - o.Derivative) % 2 !== 0) return true;
      return !sg.some((other) => same(other, o) && other.PolyOrder === lower);
    })
    .map((k) => k.spec);
}

const GRID_SEARCH_OPTIONS = [...SPLIT_KEYS, "scoring", "direction", "aggregation", "refit", "errorAction", "weights", "onProgress"];

/**
 * Port of patworks.modelSelection.gridSearch: cross-validate a pipeline for
 * every candidate on the same folds, rank them and refit the best on all
 * rows.
 *   const grid = pw.parameterGrid({ window: [7, 11, 15], components: [2, 3, 4, 5] });
 *   const factory = (p) => pw.pipeline(pw.savgol({ window: p.window, polyOrder: 2, derivative: 1 }), pw.pls({ components: p.components }));
 *   const search = await pw.gridSearch(factory, grid, cal, { method: "venetian", folds: 5 });
 * `factory(settings)` returns a pipeline template; `candidates` is a list of
 * settings (parameterGrid) or a grid object. options:
 *   method, folds, blockSize, seed   the folds, as crossValidate's
 *   scoring      "auto" (the RMSE), a metric name ("rmse", "r2", "sep",
 *                ...) or (truth, predictions[, weights]) => number
 *   direction    "auto" (the metric's), "minimize" or "maximize"; required
 *                with a scoring function
 *   aggregation  "auto" or "pooled" (one score of all held-out predictions)
 *                or "mean-fold" (the mean of the fold scores)
 *   weights      one nonnegative weight per row, used in scoring
 *   refit        refit the best on all rows (default true): bestEstimator
 *   errorAction  "record" (default: a failing candidate is marked failed)
 *                or "error" (the first failing candidate's error is thrown)
 *   onProgress   ({ stage, done, total }) after each cross-validation
 * Candidates that share their leading row-wise steps (SNV, derivatives,
 * selectors) compute them once, and candidates that differ only in the
 * component count share one fit per fold; everything that learns from the
 * data is fitted in each training fold. Templates with selector steps
 * (foldPLSSelector, carsSelector, covSelSelector, ... ; e.g. a grid over carsSelector's
 * stopIteration or spaSelector's numVariables) run crossValidate's chain
 * cross-validation, one per candidate, which refits the selectors on every
 * training fold with the dataset's groups. A pipeline ending with
 * huberPls(), kernelPls(), locallyWeightedPls(), lssvm() or sport(), or a
 * predictionEnsemble(), is cross-validated by refitting it on every
 * training fold (as crossValidate does), whatever its steps. Ties keep the
 * earlier candidate.
 * More than MAX_GRID_CANDIDATES candidates are refused (GRID_TOO_LARGE).
 * bestScore is optimistic, since it was used to choose: validate the whole
 * search with nestedValidate.
 */
/**
 * Out-of-fold predictions (the template's component count) of a template
 * whose steps hold selectors, by the chain cross-validation on `plan`'s
 * folds with responses `y`: every step from the first that learns from the
 * data, each selector included, is refitted on every training fold, with the
 * dataset's groups for selectors with a groupField. As crossValidate.
 */
function chainPredictions(template, dataset, plan, y) {
  const last = template.steps[template.steps.length - 1];
  const steps = template.steps.slice(0, -1);
  const components = last.components ?? 1;
  const groupCodes = selectorGroupCodes(steps, dataset) ?? new Uint32Array(0);
  const out = xengine().crossValidateChainGrouped(
    engineSteps(steps), MODELS[last.op].engine, dataset.X, y, dataset.rows, dataset.cols, Float64Array.from(dataset.axis),
    groupCodes, new Float64Array(0), new Uint32Array(0), plan.foldIds, components, last.fitIntercept ?? true, last.scale,
  );
  try {
    if (out.maxComponents < components) {
      throw new PatworksError("COMPONENTS_UNAVAILABLE", `The training folds support at most ${out.maxComponents} components.`);
    }
    return Float64Array.from(out.outOfFoldPredictions.subarray((components - 1) * dataset.rows, components * dataset.rows));
  } finally {
    out.free();
  }
}

export function gridSearch(...args) {
  const run = async (factory, candidates, dataset, options = {}) => {
    const o = workflowOptions("gridSearch", options, GRID_SEARCH_OPTIONS);
    if (typeof factory !== "function") throw new PatworksError("INVALID_OPTION", "gridSearch needs a factory: (settings) => pw.pipeline(...).");
    const grid = isPlainObject(candidates) ? parameterGrid(candidates) : candidates;
    if (!Array.isArray(grid) || !grid.length) {
      throw workflowError("patworks:modelSelection:InvalidGrid", "candidates must be a nonempty list of settings (parameterGrid's) or a grid object.");
    }
    if (grid.length > MAX_GRID_CANDIDATES) {
      throw workflowError("patworks:modelSelection:GridTooLarge", `${grid.length} candidates are more than the ${MAX_GRID_CANDIDATES} a grid search may hold.`);
    }
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "gridSearch needs a dataset.");
    const errorAction = oneOf(o.errorAction ?? "record", "errorAction", ["record", "error"]);
    const refit = o.refit ?? true;
    if (typeof refit !== "boolean") throw new PatworksError("INVALID_OPTION", `refit must be true or false; got ${shown(refit)}.`);
    const onProgress = callback(o.onProgress, "onProgress");
    const scoring = searchScoring("gridSearch", o);
    requireFinite(dataset, { response: true });
    const plan = workflowFolds(dataset, o);
    const weights = rowWeights(o.weights, dataset.rows);
    const total = grid.length;

    // Build every candidate and check its options, as PATworks' constructors
    // do inside the factory: a candidate that fails fails alone. The factory
    // gets a copy of its settings, and the results keep another, so a
    // factory that changes its argument cannot rewrite what is reported.
    const parameters = grid.map((settings) => frozenCopy(settings));
    const outcomes = grid.map(() => ({}));
    const templates = [];
    const specs = [];
    const built = [];
    const chained = [];
    // Wave-7 regressors and ensembles: cross-validated by refitting every fold (their section).
    const refitted = [];
    for (let k = 0; k < total; k++) {
      try {
        const template = await factory(plainCopy(grid[k]));
        if (template instanceof MixturePipeline) {
          throw new PatworksError("INVALID_ESTIMATOR", `gridSearch takes regression pipelines (pls(), pcr(), mlr(), huberPls(), kernelPls(), locallyWeightedPls(), lssvm(), sport()) and predictionEnsemble(); for cls() or pacls(), cross-validate each candidate with pw.crossValidate (candidate ${k}).`);
        }
        if (!(template instanceof Pipeline) && !isRefitTemplate(template)) {
          throw new PatworksError("INVALID_ESTIMATOR", `The factory must return a regression pipeline template (pw.pipeline(...) ending with a regression model) or pw.predictionEnsemble(...); for candidate ${k} it returned ${template instanceof FittedPipeline ? "a fitted pipeline" : template instanceof ClassifierPipeline ? "a classification pipeline" : shown(template)}.`);
        }
        const pre = template.steps?.slice(0, -1) ?? [];
        if (pre.length) resolveSteps(pre);
        if (isRefitTemplate(template)) {
          // Refitted per fold through template.fit: selectors, filters and
          // smoothers are fitted on each training fold with its groups and
          // nuisance matrices.
          templates[k] = template;
          refitted.push(k);
          continue;
        }
        // Orthogonal filters are refused here, before the chain route below
        // (which would otherwise take them as selectors): marked failed and named in result.warnings.
        refuseOrthogonalSteps(pre, "gridSearch");
        templates[k] = template;
        // Templates with selector steps run the chain cross-validation, which
        // refits every selector on each training fold.
        if (hasSelectorSteps(pre)) {
          chained.push(k);
        } else {
          specs.push(candidateSpec(template));
          built.push(k);
        }
      } catch (error) {
        outcomes[k].error = asPatworksError(error, "FACTORY_FAILED");
      }
    }
    let numCrossValidations = 0;
    if (built.length) {
      let run;
      try {
        run = new (xengine().GridSearchRun)(JSON.stringify(specs), dataset.X, dataset.y, dataset.rows, dataset.cols, Float64Array.from(dataset.axis), plan.foldIds);
      } catch (error) {
        run?.free();
        throw engineFailure(error, "GRID_SEARCH_FAILED", dataset, plan);
      }
      try {
        numCrossValidations = run.numUnits;
        const failed = total - built.length - chained.length - refitted.length;
        while (run.step()) await report(onProgress, { stage: "cross-validation", done: failed + run.numEvaluated, total });
        built.forEach((k, j) => {
          const message = run.error(j);
          if (message) outcomes[k].error = engineFailure(new Error(message), "CV_FAILED", dataset, plan);
          else outcomes[k].predictions = run.predictions(j);
        });
      } finally {
        run.free();
      }
    }
    for (const [j, k] of chained.entries()) {
      try {
        outcomes[k].predictions = chainPredictions(templates[k], dataset, plan, dataset.y);
      } catch (error) {
        outcomes[k].error = engineFailure(error, "CV_FAILED", dataset, plan);
      }
      numCrossValidations++;
      await report(onProgress, { stage: "cross-validation", done: total - chained.length - refitted.length + j + 1, total });
    }
    for (const [j, k] of refitted.entries()) {
      try {
        outcomes[k].predictions = await refitOutOfFold(templates[k], dataset, plan);
      } catch (error) {
        outcomes[k].error = asPatworksError(error, "CV_FAILED");
      }
      numCrossValidations += 1;
      await report(onProgress, { stage: "cross-validation", done: total - refitted.length + j + 1, total });
    }

    const scores = new Float64Array(total).fill(NaN);
    const results = [];
    for (let k = 0; k < total; k++) {
      const outcome = outcomes[k];
      let s = null;
      if (outcome.predictions) {
        try {
          s = await cvScores(scoring, dataset.y, outcome.predictions, plan.foldIds, weights);
          if (!Number.isFinite(s.score)) throw workflowError("patworks:modelSelection:InvalidScore", "Candidate selection score is undefined or nonfinite and cannot be ranked.");
          scores[k] = s.score;
        } catch (error) {
          outcome.error = asPatworksError(error, "INVALID_SCORE");
          s = null;
        }
      }
      results.push({
        candidate: k,
        parameters: parameters[k],
        score: s ? s.score : NaN,
        meanScore: s ? s.meanScore : NaN,
        pooledScore: s ? s.pooledScore : NaN,
        foldScores: s ? s.foldScores : [],
        rank: null,
        status: s ? "passed" : "failed",
        errorCode: s ? null : outcome.error.code,
        errorMessage: s ? null : outcome.error.message,
      });
    }
    if (errorAction === "error") {
      const first = outcomes.find((outcome) => outcome.error);
      if (first) throw first.error;
    }
    const ranked = xengine().rankScores(scores, scoring.maximize);
    if (!ranked.length) {
      throw workflowError("patworks:modelSelection:NoSuccessfulCandidates", `All ${total} candidates failed. First failure [${results[0].errorCode}]: ${results[0].errorMessage}`);
    }
    results.forEach((row, k) => (row.rank = ranked[k] || null));
    const best = ranked[total];
    const bestRow = results[best];
    let bestEstimator = null;
    if (refit) {
      await report(onProgress, { stage: "refit", done: total, total });
      bestEstimator = await templates[best].fit(dataset);
    }
    return {
      results,
      bestIndex: best,
      bestParameters: parameters[best],
      bestScore: bestRow.score,
      bestCV: {
        predictions: new Predictions(dataset.ids.slice(), Float64Array.from(outcomes[best].predictions), dataset.responseName, dataset.responseUnit),
        score: bestRow.score,
        pooledScore: bestRow.pooledScore,
        meanScore: bestRow.meanScore,
        foldScores: bestRow.foldScores,
      },
      bestEstimator,
      scoring: scoring.label,
      direction: scoring.direction,
      aggregation: scoring.aggregation,
      ...splitRecord(plan),
      numCandidates: total,
      numCrossValidations,
      warnings: [...plan.warnings, ...refusedFilterCandidates(outcomes)],
    };
  };
  return viaExtras(run, this, args);
}

const NESTED_OPTIONS = [...SPLIT_KEYS, "inner", "numInnerFolds", "innerSeed", "scoring", "aggregation", "weights", "onProgress"];

/**
 * Port of patworks.modelSelection.nestedValidate: run a whole model search
 * again inside every outer training set, with its own inner folds, and
 * predict the outer test rows with the model that search chose. Rows of an
 * outer test set never reach the search that predicts them (not its
 * preprocessing, its choice nor its refit), so the score is an honest
 * estimate of the complete procedure.
 *   const nested = await pw.nestedValidate(
 *     (train, inner) => pw.gridSearch(factory, grid, train, inner),
 *     cal, { method: "venetian", folds: 5 });
 * search(train, inner, context): `train` is the outer training rows (a
 * dataset), `inner` the inner fold options to pass on, `context` { fold,
 * trainIds, seed, weights }; it returns an object whose bestEstimator is a
 * fitted pipeline (gridSearch with refit). options:
 *   method, folds, blockSize, seed   the outer folds, as crossValidate's
 *   inner          inner fold options { method, folds, blockSize } (default
 *                  "kfold" with min(numInnerFolds, rows) folds; with groups,
 *                  "groups")
 *   numInnerFolds  default 3
 *   innerSeed      inner fold seed of outer fold k is innerSeed + k (2300)
 *   scoring        outer metric: "auto" (the search's named scoring, else
 *                  "rmse"), a metric name or (truth, predictions[, weights])
 *   aggregation    "pooled" (default) or "mean-fold": which score is score
 *   weights        one nonnegative weight per row (scoring and context)
 *   onProgress     ({ stage: "outer", done, total }) after each outer fold
 * A dataset with groups keeps them together at both levels
 * (NESTED_GROUP_LEAKAGE otherwise). Returns score, pooledScore, meanScore,
 * foldScores, predictions (every row once), outerFolds (per outer fold:
 * ids, inner fold ids, the choice and the search result) and the split.
 */
export async function nestedValidate(search, dataset, options = {}) {
  const o = workflowOptions("nestedValidate", options, NESTED_OPTIONS);
  if (typeof search !== "function") {
    throw new PatworksError("INVALID_OPTION", "nestedValidate needs a search: (train, inner, context) => pw.gridSearch(factory, grid, train, inner).");
  }
  if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "nestedValidate needs a dataset.");
  const numInnerFolds = wholeNumber(o.numInnerFolds ?? 3, "numInnerFolds", 2, 1e9);
  const innerSeed = wholeNumber(o.innerSeed ?? 2300, "innerSeed", 0, 4294967295);
  const aggregation = oneOf(o.aggregation ?? "pooled", "aggregation of nestedValidate", ["pooled", "mean-fold"]);
  const onProgress = callback(o.onProgress, "onProgress");
  const requested = o.scoring ?? "auto";
  if (typeof requested === "string" && /^model$/i.test(requested)) throw new PatworksError("INVALID_OPTION", 'Scoring "model" is not ported; use "r2".');
  if (typeof requested === "string" && !/^auto$/i.test(requested) && metricDefinition(requested).task !== "regression") {
    throw new PatworksError("INVALID_OPTION", `The classification metric ${requested} is not ported yet.`);
  }
  else if (typeof requested !== "string" && typeof requested !== "function") throw new PatworksError("INVALID_OPTION", "scoring of nestedValidate must be a metric name or a function.");
  const inner = workflowOptions("the inner folds", o.inner, [...SPLIT_KEYS]);
  if (inner.seed !== undefined) {
    throw workflowError("patworks:modelSelection:NestedInnerDesign", "Set innerSeed on nestedValidate (outer fold k uses innerSeed + k), not inner.seed.");
  }
  requireFinite(dataset, { response: true });
  // nestedValidate checks its weights as the metrics do (metrics.internal.weights).
  const weights = rowWeights(o.weights, dataset.rows, "patworks:metrics:InvalidWeights");
  const plan = workflowFolds(dataset, o);
  const leak = () => workflowError("patworks:modelSelection:NestedGroupLeakage", 'Training and validation rows must not share a group at either level. Hold out whole groups with { method: "groups" }.');
  if (splitsGroups(dataset, plan.foldIds)) throw leak();

  // A metric's value for one set of rows (allowNaN: an undefined fold
  // score is accepted when pooled, as PATworks' scoreOuter does).
  const scoreRows = async (scoring, truth, predicted, w, allowNaN) => {
    const value = typeof scoring === "function" ? await (w ? scoring(truth, predicted, w) : scoring(truth, predicted)) : scoreResponse(truth, predicted, w)[scoring];
    if (typeof value !== "number" || !(Number.isFinite(value) || (allowNaN && Number.isNaN(value)))) {
      throw workflowError("patworks:modelSelection:InvalidScore", "Outer scoring must return one finite real numeric scalar.");
    }
    return value;
  };
  const folds = [];
  const oof = new Float64Array(dataset.rows);
  const order = [];
  let scoring = null;
  for (let k = 0; k < plan.numFolds; k++) {
    const trainRows = [];
    const testRows = [];
    plan.foldIds.forEach((f, i) => (f === k ? testRows : trainRows).push(i));
    const train = dataset.take(trainRows);
    const test = dataset.take(testRows);
    const units = train.groups ? train.groupNames().length : train.rows;
    if (units < 2) throw workflowError("patworks:modelSelection:NestedInnerSamples", "Every outer training set needs at least two samples/groups.");
    const method = inner.method ?? (dataset.groups ? "groups" : "kfold");
    const seed = (innerSeed + k) % 4294967296;
    const innerFolds = inner.folds ?? (["loo", "groups"].includes(method) ? undefined : Math.min(numInnerFolds, units));
    const innerPlan = workflowFolds(train, { method, folds: innerFolds, blockSize: inner.blockSize, seed });
    if (splitsGroups(train, innerPlan.foldIds)) throw leak();
    const innerOptions = { method: innerPlan.split.method, folds: innerPlan.split.folds, blockSize: innerPlan.split.blockSize, seed: innerPlan.split.seed };
    const context = { fold: k, trainIds: train.ids.slice(), seed, weights: weights ? Float64Array.from(trainRows, (i) => weights[i]) : null };
    const result = await search(train, { ...innerOptions }, context);
    if (!result || typeof result !== "object" || !(result.bestEstimator instanceof FittedPipeline || isRefitFitted(result.bestEstimator))) {
      throw workflowError("patworks:modelSelection:NestedSearchResult", "The search must return an object whose bestEstimator is a fitted pipeline (gridSearch with refit: true).");
    }
    const predicted = (await result.bestEstimator.predict(test)).values;
    // "auto": the metric the search optimised, when it names one.
    let foldScoring = requested;
    if (typeof requested === "string") {
      let name = /^auto$/i.test(requested) ? "rmse" : requested;
      if (/^auto$/i.test(requested) && typeof result.scoring === "string" && !/^(auto|model|)$/i.test(result.scoring)) {
        try {
          name = metricDefinition(result.scoring).name;
        } catch {
          // not a registered metric: keep the RMSE
        }
      }
      foldScoring = metricDefinition(name).name;
    }
    scoring ??= foldScoring;
    const w = weights && Float64Array.from(testRows, (i) => weights[i]);
    const truth = Float64Array.from(testRows, (i) => dataset.y[i]);
    const score = aggregation === "pooled" && w && !w.some((v) => v > 0) ? NaN : await scoreRows(foldScoring, truth, predicted, w, aggregation === "pooled");
    testRows.forEach((i, j) => (oof[i] = predicted[j]));
    order.push(...testRows);
    folds.push({
      fold: k,
      trainIds: train.ids.slice(),
      testIds: test.ids.slice(),
      inner: innerOptions,
      innerFoldIds: Array.from(innerPlan.foldIds),
      bestIndex: result.bestIndex ?? null,
      bestParameters: result.bestParameters ?? null,
      bestScore: result.bestScore ?? null,
      score,
      search: result,
    });
    await report(onProgress, { stage: "outer", done: k + 1, total: plan.numFolds });
  }
  const pooledScore = await scoreRows(
    scoring,
    Float64Array.from(order, (i) => dataset.y[i]),
    Float64Array.from(order, (i) => oof[i]),
    weights && Float64Array.from(order, (i) => weights[i]),
    false,
  );
  const foldScores = folds.map((f) => f.score);
  const meanScore = foldScores.reduce((t, v) => t + v, 0) / foldScores.length;
  return {
    score: aggregation === "pooled" ? pooledScore : meanScore,
    pooledScore,
    meanScore,
    foldScores,
    scoring: typeof scoring === "function" ? "custom" : scoring,
    aggregation,
    predictions: new Predictions(dataset.ids.slice(), oof, dataset.responseName, dataset.responseUnit),
    outerFolds: folds,
    ...splitRecord(plan),
    warnings: plan.warnings,
  };
}

const PERMUTATION_OPTIONS = ["numPermutations", "direction", "seed", "exchangeabilityBlocks", "groups", "permutations", "returnPermutations", "cv", "onProgress"];

/**
 * Port of patworks.modelSelection.permutationTest: compute a statistic of
 * the whole workflow on the real responses and on numPermutations shuffles
 * of them, and count how often a shuffle scores at least as well:
 * pValue = (1 + extremeCount) / (1 + numPermutations).
 * `workflow` is either a pipeline template, cross-validated with the
 * options in `cv` ({ method, folds, blockSize, seed, scoring, aggregation,
 * weights }, default: 5 venetian folds, pooled RMSE), or a function
 * (dataset) => number | { score, scoring } that does everything that learns
 * from the data itself (it gets the dataset with its responses shuffled; a
 * gridSearch or nestedValidate result can be returned as it is: its fitted
 * pipelines are disposed once its score is read, since only the score is
 * kept). A scoring function (scoring "custom") names no metric, so
 * direction must then be given. options:
 *   numPermutations        default 199 (at most MAX_PERMUTATIONS)
 *   direction              "auto" (from the returned scoring), "minimize"
 *                          or "maximize" (required for a bare number)
 *   seed                   of the shuffles (MATLAB's mt19937ar; default 2300)
 *   exchangeabilityBlocks  one label per row: shuffle within blocks only
 *   groups                 one label per row, or true for the dataset's
 *                          groups: whole groups move together
 *   permutations           row orders to use instead (0-based, one list of
 *                          all rows each)
 *   returnPermutations     keep the row orders used (default false)
 *   onProgress             ({ stage: "permutations", done, total })
 * With a template, the preprocessing of every fold is computed once (no
 * ported preprocessing step reads the response), so a shuffle costs the
 * model fits; a template with selector steps (foldPLSSelector,
 * intervalPLSSelector, carsSelector, mcuveSelector, spaSelector,
 * covSelSelector, recursivePLSSelector) refits them
 * on every training fold of every shuffle, as crossValidate does. Its
 * cross-validation's warnings (grouped data split row-wise) are returned.
 * A template ending with a wave-7 regressor, or a predictionEnsemble(), is
 * refitted on every fold of every shuffle (preprocessing included).
 */
export function permutationTest(...args) {
  const run = async (workflow, dataset, options = {}) => {
    const o = workflowOptions("permutationTest", options, PERMUTATION_OPTIONS);
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "permutationTest needs a dataset.");
    const n = dataset.rows;
    const drawCount0 = wholeNumber(o.numPermutations ?? 199, "numPermutations", 1, MAX_PERMUTATIONS);
    const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
    const requested = oneOf(o.direction ?? "auto", "direction", ["auto", "minimize", "maximize"]);
    const keep = o.returnPermutations ?? false;
    if (typeof keep !== "boolean") throw new PatworksError("INVALID_OPTION", "returnPermutations must be true or false.");
    const onProgress = callback(o.onProgress, "onProgress");
    if (!dataset.y.every(Number.isFinite)) throw workflowError("patworks:modelSelection:ResponseSize", "Y must contain finite responses or labels in sample rows.");
    const exchangeId = "patworks:modelSelection:PermutationExchangeability";
    const labelMessage = "Group/block labels must contain one finite nonmissing label per row.";
    const blocks = labelCodes(o.exchangeabilityBlocks, n, "exchangeabilityBlocks", exchangeId, labelMessage);
    let groupLabels = o.groups;
    if (groupLabels === true) {
      if (!dataset.groups) throw new PatworksError("NO_GROUPS", "groups: true needs a dataset with groups.");
      groupLabels = dataset.groups;
    } else if (groupLabels === false) {
      groupLabels = undefined;
    }
    const groups = labelCodes(groupLabels, n, "groups", exchangeId, labelMessage);
    requireEngine();

    let supplied = null;
    if (o.permutations !== undefined) {
      // One order may be given alone (a list of row positions).
      const given = o.permutations;
      const single = ArrayBuffer.isView(given) || (Array.isArray(given) && given.length && !Array.isArray(given[0]) && !ArrayBuffer.isView(given[0]));
      const list = single ? [given] : given;
      if (!Array.isArray(list) || !list.length) throw workflowError("patworks:modelSelection:PermutationIndices", "permutations must be a list of row orders, each a list of all row positions (0-based).");
      if (list.length > MAX_PERMUTATIONS) {
        throw new PatworksError("INVALID_OPTION", `permutations holds ${list.length} row orders; at most ${MAX_PERMUTATIONS} (pw.MAX_PERMUTATIONS) are run.`);
      }
      supplied = list.map((rows) => {
        const sorted = rows && typeof rows.length === "number" ? Array.from(rows).sort((a, b) => a - b) : [];
        if (sorted.length !== n || sorted.some((v, i) => v !== i)) {
          throw workflowError("patworks:modelSelection:PermutationIndices", "Each supplied column must permute all original row indices once.");
        }
        return Array.from(rows);
      });
    }
    const drawCount = supplied ? supplied.length : drawCount0;

    let draws;
    let runner = null;
    try {
      try {
        draws = new (xengine().PermutationDraws)(n, blocks, groups, seed);
      } catch (error) {
        throw engineFailure(error, "PERMUTATION_EXCHANGEABILITY");
      }
      if (supplied) {
        for (const rows of supplied) {
          try {
            draws.check(Float64Array.from(rows));
          } catch (error) {
            throw engineFailure(error, "PERMUTATION_EXCHANGEABILITY");
          }
        }
      }
      // The statistic of the workflow for responses `y`: [value, scoring],
      // scoring "" when the workflow names no metric (a number, or a scoring
      // function: "custom").
      let evaluate;
      let warnings = [];
      if (workflow instanceof Pipeline) {
        const cv = workflowOptions("permutationTest's cv", o.cv, [...SPLIT_KEYS, "scoring", "aggregation", "weights"]);
        // A scoring function names no metric: permutationTest's direction
        // must then be given (PATworks: an unnamed Scoring).
        const custom = typeof cv.scoring === "function";
        const scoring = searchScoring("permutationTest", { ...cv, direction: custom ? requested : "auto", scoring: cv.scoring ?? "auto" });
        requireFinite(dataset, { response: true });
        const plan = workflowFolds(dataset, cv);
        warnings = plan.warnings;
        const weights = rowWeights(cv.weights, n);
        const last = workflow.steps[workflow.steps.length - 1];
        const pre = workflow.steps.slice(0, -1);
        refuseOrthogonalSteps(pre, "permutationTest");
        checkFlat(pre, dataset);
        if (hasSelectorSteps(pre)) {
          // Selector steps learn from the responses: each shuffle refits them
          // on every training fold (the chain cross-validation).
          evaluate = async (y) => {
            let predicted;
            try {
              predicted = chainPredictions(workflow, dataset, plan, y);
            } catch (error) {
              throw engineFailure(error, "CV_FAILED", dataset, plan);
            }
            return [(await cvScores(scoring, y, predicted, plan.foldIds, weights)).score, scoring.metric ?? ""];
          };
        } else {
          try {
            runner = new (xengine().PreparedCvRun)(engineSteps(pre), MODELS[last.op].engine, dataset.X, n, dataset.cols, Float64Array.from(dataset.axis), plan.foldIds, last.components ?? 1, last.fitIntercept ?? true, last.scale);
          } catch (error) {
            throw engineFailure(error, "CV_FAILED", dataset, plan);
          }
          evaluate = async (y) => {
            let predicted;
            try {
              predicted = runner.run(y);
            } catch (error) {
              throw engineFailure(error, "CV_FAILED", dataset, plan);
            }
            return [(await cvScores(scoring, y, predicted, plan.foldIds, weights)).score, scoring.metric ?? ""];
          };
        }
      } else if (isRefitTemplate(workflow)) {
        // Wave-7 regressors and ensembles: every fold refitted per shuffle (their section).
        ({ evaluate, warnings } = refitPermutationEvaluator(workflow, dataset, o, requested));
      } else if (typeof workflow === "function") {
        evaluate = async (y) => {
          const result = await workflow(new Dataset({ ...dataset, y }));
          let value = result;
          let scoring = "";
          if (value && typeof value === "object" && "score" in value) {
            // gridSearch and nestedValidate report a scoring function as "custom".
            if (typeof value.scoring === "string" && value.scoring !== "custom") scoring = value.scoring;
            value = value.score;
          }
          // Only the score is kept: free the models a search result holds
          // (each shuffle refits them; WebAssembly memory is not collected).
          releaseFitted(result);
          if (typeof value !== "number" || !Number.isFinite(value)) {
            throw workflowError("patworks:modelSelection:InvalidScore", "The complete workflow must return one finite real statistic (or an object with score).");
          }
          return [value, scoring];
        };
      } else {
        throw new PatworksError("INVALID_OPTION", "permutationTest needs a workflow: a pipeline template, or (dataset) => number | { score, scoring }.");
      }

      const y = Float64Array.from(dataset.y);
      const [observed, scoring] = await evaluate(y);
      // Direction: an explicit one must agree with a named metric; "auto"
      // follows the metric the workflow reports.
      let direction = requested;
      const named = scoring.length > 0 && scoring.toLowerCase() !== "model";
      if (named) {
        const natural = metricDefinition(scoring).direction;
        if (requested !== "auto" && requested !== natural) {
          throw workflowError(
            "patworks:modelSelection:DirectionConflict",
            `The workflow scores by "${scoring}", which should be ${natural === "none" ? "brought to its target" : `${natural}d`}, but direction "${requested}" was given.`,
          );
        }
        if (requested === "auto") direction = natural;
      }
      if (direction !== "minimize" && direction !== "maximize") {
        throw workflowError(
          "patworks:modelSelection:MissingDirection",
          'direction "auto" needs a workflow that returns { score, scoring } with a named metric (a pipeline template does); otherwise set direction "minimize" (errors such as RMSE) or "maximize" (R²).',
        );
      }
      const nullStatistics = new Float64Array(drawCount);
      const permutations = keep ? [] : null;
      for (let d = 0; d < drawCount; d++) {
        const rows = supplied ? supplied[d] : draws.next();
        nullStatistics[d] = (await evaluate(Float64Array.from(rows, (r) => y[r])))[0];
        if (keep) permutations.push(Array.from(rows));
        await report(onProgress, { stage: "permutations", done: d + 1, total: drawCount });
      }
      const maximize = direction === "maximize";
      const extremeCount = nullStatistics.filter((v) => (maximize ? v >= observed : v <= observed)).length;
      return {
        pValue: (1 + extremeCount) / (1 + drawCount),
        observedStatistic: observed,
        nullStatistics,
        extremeCount,
        direction,
        scoring,
        numPermutations: drawCount,
        numEvaluations: drawCount + 1,
        numPermutationUnits: draws.numUnits,
        numExchangeabilityBlocks: draws.numBlocks,
        seed,
        permutations,
        warnings,
      };
    } finally {
      draws?.free();
      runner?.free();
    }
  };
  return viaExtras(run, this, args);
}

/**
 * Dispose the fitted pipelines of a gridSearch or nestedValidate result
 * (bestEstimator, and each outer fold's search), whose score is all a
 * permutation test keeps.
 */
function releaseFitted(result, depth = 0) {
  if (!result || typeof result !== "object" || depth > 4) return;
  if (result.bestEstimator instanceof FittedPipeline || isRefitFitted(result.bestEstimator)) result.bestEstimator.dispose();
  if (Array.isArray(result.outerFolds)) for (const fold of result.outerFolds) releaseFitted(fold?.search, depth + 1);
}

const RANDOMIZATION_OPTIONS = ["groups", "loss", "tail", "numPermutations", "seed"];

/**
 * Port of patworks.metrics.randomizationTest (van der Voet 1994): do two
 * models predict the same held-out samples equally well? The signs of the
 * per-sample loss differences (B minus A) are flipped at random, all 2^m
 * patterns when there are few units (exact), and pValue is the share at
 * least as extreme as the observed mean difference. `reference`,
 * `predictionsA` and `predictionsB` are numbers, a dataset (its y) or
 * predictions, one response. options:
 *   groups           one label per sample naming its independent unit, or
 *                    true for the reference dataset's groups: replicate
 *                    scans flip together
 *   loss             "squared" (default; compares RMSE) or "absolute" (MAE)
 *   tail             "both" (default), "left" (B smaller error) or "right"
 *   numPermutations  random patterns (default 1999, at least 99)
 *   seed             MATLAB's mt19937ar stream (default 2300)
 * Returns pValue, difference (mean loss B - A), scoreA, scoreB (RMSE or
 * MAE), numSamples, numUnits, numPermutations, exact and null (the mean
 * differences of the patterns).
 */
export function randomizationTest(...args) {
  const run = async (reference, predictionsA, predictionsB, options = {}) => {
    const o = workflowOptions("randomizationTest", options, RANDOMIZATION_OPTIONS);
    // A single row of values is a vector, as MATLAB's columnwise reads it.
    const vector = (m) => (m.rows === 1 && m.cols > 1 ? { ...m, rows: m.cols, cols: 1 } : m);
    const inputs = [responseMatrix(reference, "reference"), responseMatrix(predictionsA, "predictionsA"), responseMatrix(predictionsB, "predictionsB")].map(vector);
    if (inputs.some((m) => m.cols !== 1)) {
      throw new PatworksError("INVALID_OPTION", "randomizationTest scores one response in JavaScript; test each response on its own (the Rust randomization_test takes several).");
    }
    const [y, a, b] = inputs;
    if (a.rows !== y.rows || b.rows !== y.rows) {
      throw workflowError("patworks:metrics:RandomizationSize", `Y, PA and PB must be vectors or matrices of the same size; got ${y.rows}, ${a.rows} and ${b.rows} rows.`);
    }
    const withIds = inputs.filter((m) => m.ids);
    if (withIds.some((m) => m.ids.some((id, i) => id !== withIds[0].ids[i]))) {
      throw new PatworksError("SHAPE_MISMATCH", "The reference and the predictions carry different ids, or the same ids in a different order; compare the same rows in the same order.");
    }
    let labels = o.groups;
    if (labels === true) {
      if (!(reference instanceof Dataset) || !reference.groups) throw new PatworksError("NO_GROUPS", "groups: true needs a reference dataset with groups.");
      labels = reference.groups;
    }
    const groups = labelCodes(labels, y.rows, "groups", "patworks:metrics:RandomizationGroups", `Groups must hold one label per sample (${y.rows}).`);
    const loss = o.loss ?? "squared";
    const tail = o.tail ?? "both";
    const numPermutations = wholeNumber(o.numPermutations ?? 1999, "numPermutations", 0, Number.MAX_SAFE_INTEGER);
    const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
    let out;
    try {
      out = xengine().randomizationTest(y.values, a.values, b.values, y.rows, 1, groups, String(loss), String(tail), numPermutations, seed);
    } catch (error) {
      throw engineFailure(error, "RANDOMIZATION_FAILED");
    }
    // [pValue, difference, scoreA, scoreB, numUnits, numPermutations, exact, null...]
    return {
      pValue: out[0],
      difference: out[1],
      scoreA: out[2],
      scoreB: out[3],
      numSamples: y.rows,
      numUnits: out[4],
      numPermutations: out[5],
      exact: out[6] === 1,
      null: out.slice(7),
      loss,
      tail,
      seed,
    };
  };
  return viaExtras(run, this, args);
}

// ============ prediction intervals, limit of detection, bootstrap and paired comparison
//
// Ports of patworks.regression.SplitConformalRegressor (pw.splitConformal),
// patworks.metrics.limitOfDetection and pairedModelComparison, and
// patworks.modelSelection.bootstrapPLS and bootstrapPCA (Rust:
// patworks_core::{conformal, lod, paired_comparison, bootstrap}; bindings:
// crates/patworks-wasm/src/uncertainty.rs, extras module). The random parts
// draw from MATLAB's mt19937ar stream: the conformal hold-out split
// (makeSplits' randperm) and the paired cluster bootstrap (randi) give
// PATworks' draws for a seed; the latent bootstrap does not (PATworks uses
// mrg32k3a substreams there, see bootstrapPLS). Matrices in results are
// { rows, cols, values } with element (i, j) at values[i * cols + j]
// (PATworks' shape: variables by components, or by response); flags are
// such matrices of 0/1 (Uint8Array).

// PATworks identifiers of these tools and the codes they get here.
const UNCERTAINTY_CODES = {
  "patworks:regression:ConformalEstimator": "UNSUPPORTED_MODEL",
  "patworks:regression:ConformalPrediction": "PREDICT_FAILED",
  "patworks:regression:ConformalNumerics": "NON_FINITE_OUTPUT",
  "patworks:regression:ConformalGroupLeakage": "GROUP_LEAKAGE",
  "patworks:regression:WorkflowGroups": "INVALID_OPTION",
  "patworks:modelSelection:InvalidSplitSettings": "INVALID_SPLIT",
  "patworks:estimator:FeatureMismatch": "AXIS_MISMATCH",
  "patworks:metrics:LODModel": "UNSUPPORTED_MODEL",
  "patworks:metrics:LODCenteredModel": "UNSUPPORTED_MODEL",
  "patworks:metrics:LODCalibration": "SHAPE_MISMATCH",
  "patworks:metrics:LODMultiplier": "INVALID_OPTION",
  "patworks:metrics:LODInstrumentVariance": "NEEDS_SPECTRAL_VARIANCE",
  "patworks:metrics:LODResponseVariance": "NEEDS_RESPONSE_VARIANCE",
  "patworks:metrics:LODLegacy": "INVALID_OPTION",
  "patworks:metrics:LODCVPredictions": "SHAPE_MISMATCH",
  "patworks:metrics:LODTestResponses": "SHAPE_MISMATCH",
  "patworks:metrics:PairEvidence": "PAIR_EVIDENCE",
  "patworks:metrics:PairIdentity": "PAIR_IDENTITY",
  "patworks:metrics:PairAlignment": "PAIR_ALIGNMENT",
  "patworks:metrics:PairSplits": "PAIR_SPLITS",
  "patworks:metrics:PairNames": "INVALID_LABELS",
  "patworks:metrics:PairBootstrap": "PAIR_BOOTSTRAP",
  "patworks:modelSelection:Template": "UNSUPPORTED_MODEL",
  "patworks:modelSelection:FittedTemplate": "FITTED_TEMPLATE",
  "patworks:modelSelection:Preprocessing": "UNSUPPORTED_PIPELINE",
  "patworks:modelSelection:FeatureIdentity": "UNSUPPORTED_PIPELINE",
  "patworks:modelSelection:Components": "INVALID_OPTION",
  "patworks:modelSelection:TooFewSamples": "TOO_FEW_SAMPLES",
  "patworks:modelSelection:Responses": "NON_FINITE",
  "patworks:modelSelection:Resample": "INVALID_OPTION",
  "patworks:modelSelection:Groups": "INVALID_LABELS",
  "patworks:modelSelection:BlockLength": "INVALID_OPTION",
  "patworks:modelSelection:QueryX": "AXIS_MISMATCH",
  "patworks:modelSelection:Quantities": "INVALID_OPTION",
  "patworks:modelSelection:MemoryLimit": "MEMORY_LIMIT",
  "patworks:modelSelection:AllReplicatesFailed": "ALL_REPLICATES_FAILED",
  "patworks:modelSelection:RankDeficient": "COMPONENTS_UNAVAILABLE",
  "patworks:modelSelection:DegenerateAlignment": "INVALID_OPTION",
  "patworks:regression:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "patworks:decomposition:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "MATLAB:validators:mustBeFinite": "NON_FINITE",
};

/** An error of these tools with its PATworks identifier. */
const uncertaintyError = (id, message) => new PatworksError(UNCERTAINTY_CODES[id] ?? "INVALID_OPTION", `${message} (${id})`, { id });

/** An engine error of these tools, typed by its identifier. */
function uncertaintyFailure(error, fallback, dataset) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  if (dataset && /patworks:preprocessing:/.test(message)) return preprocessError(error, dataset);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (id && UNCERTAINTY_CODES[id]) return new PatworksError(UNCERTAINTY_CODES[id], message, { id });
  return metricsError(error, fallback);
}

/** A packed engine result (crates/patworks-wasm/src/uncertainty.rs) as plain data; frees the handle. */
function unpackResult(packed) {
  let numbers;
  let text;
  try {
    numbers = packed.numbers;
    text = packed.text;
  } finally {
    packed.free();
  }
  const walk = (value) => {
    if (Array.isArray(value)) return value.map(walk);
    if (value === null || typeof value !== "object") return value;
    if ("#" in value) return numbers[value["#"]];
    if ("v" in value) return numbers.slice(value.v[0], value.v[0] + value.v[1]);
    if ("@" in value) {
      const [offset, rows, cols, pages] = value["@"];
      const length = rows * cols * (pages ?? 1);
      return pages === undefined ? { rows, cols, values: numbers.slice(offset, offset + length) } : { rows, cols, pages, values: numbers.slice(offset, offset + length) };
    }
    if ("?" in value) {
      const [offset, rows, cols] = value["?"];
      return { rows, cols, values: Uint8Array.from(numbers.subarray(offset, offset + rows * cols)) };
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
  };
  return walk(JSON.parse(text));
}

const probability = (value, name) => {
  if (typeof value !== "number" || !(value > 0 && value < 1)) throw new PatworksError("INVALID_OPTION", `${name} must be a number between 0 and 1 (exclusive); got ${shown(value)}.`);
  return value;
};
const atLeastZero = (value, name) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new PatworksError("INVALID_OPTION", `${name} must be a finite number of at least 0; got ${shown(value)}.`);
  return value;
};
const positive = (value, name) => {
  if (typeof value !== "number" || !Number.isFinite(value) || !(value > 0)) throw new PatworksError("INVALID_OPTION", `${name} must be a positive finite number; got ${shown(value)}.`);
  return value;
};
const flag = (value, name) => {
  if (typeof value !== "boolean") throw new PatworksError("INVALID_OPTION", `${name} must be true or false; got ${shown(value)}.`);
  return value;
};

/**
 * Labels as text, one per row (strings, finite numbers or true/false, as
 * PATworks' identifiers: numbers written as "%.17g"); `true` takes the
 * dataset's groups.
 */
function rowLabels(value, dataset, rows, name, id) {
  if (value === true) {
    if (!dataset?.groups) throw new PatworksError("NO_GROUPS", `${name}: true needs a dataset with groups.`);
    return dataset.groups.slice();
  }
  const list = value !== null && typeof value === "object" && typeof value.length === "number" ? Array.from(value) : null;
  const kinds = new Set(list?.map((v) => typeof v));
  if (!list || list.length !== rows || kinds.size !== 1 || !["string", "number", "boolean"].includes([...kinds][0]) || list.some((v) => (typeof v === "number" && !Number.isFinite(v)) || (typeof v === "string" && !v.trim()))) {
    throw uncertaintyError(id, `${name} must hold one finite number, nonempty text or true/false per row (${rows}).`);
  }
  return list.map((v) => (typeof v === "number" ? formatG(v, 17) : String(v)));
}

/** Codes of labels in order of first appearance (unique(labels, 'stable')). */
function stableCodes(labels) {
  const codes = new Map();
  return Uint32Array.from(labels, (label) => {
    if (!codes.has(label)) codes.set(label, codes.size);
    return codes.get(label);
  });
}

/** Codes of labels in sorted order (unique(labels)): numbers by value, text by code units. */
function sortedCodes(list) {
  const numeric = list.every((v) => typeof v === "number");
  const distinct = [...new Set(list)].sort(numeric ? (a, b) => a - b : (a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
  const index = new Map(distinct.map((v, k) => [v, k]));
  return { codes: Uint32Array.from(list, (v) => index.get(v)), count: distinct.length, labels: distinct };
}

// ------------------------------------------------------------ split conformal

const CONFORMAL_OPTIONS = ["coverage", "method", "calibrationFraction", "seed", "groups"];

function conformalOptions(options) {
  const o = workflowOptions("splitConformal", options, CONFORMAL_OPTIONS);
  const groups = o.groups ?? false;
  if (typeof groups !== "boolean") throw new PatworksError("INVALID_OPTION", "groups of splitConformal must be true (keep each group of the dataset on one side of the split) or false.");
  return Object.freeze({
    coverage: probability(o.coverage ?? 0.95, "coverage"),
    method: oneOf(o.method ?? "marginal", "method", ["marginal", "joint"]),
    calibrationFraction: probability(o.calibrationFraction ?? 0.25, "calibrationFraction"),
    seed: wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295),
    groups,
  });
}

/**
 * Port of patworks.regression.SplitConformalRegressor: prediction intervals
 * with finite-sample coverage around any regression pipeline (Papadopoulos
 * et al. 2002; Lei et al. 2018). `template` is an unfitted pipeline
 * (pls(), pcr() or mlr() last). fit(dataset) holds out a random
 * calibrationFraction of the rows (PATworks' makeSplits holdout on MATLAB's
 * mt19937ar stream, so a seed gives PATworks' split), fits the template on
 * the rest and sorts the absolute residuals of the held-out rows;
 * fitCalibration(training, calibration) uses your own split. The fitted
 * model's predict(dataset, { coverage }) returns the point predictions with
 * lower and upper limits: half-width the ceil((m + 1) coverage)-th smallest
 * of the m calibration scores (infinite when that exceeds m, e.g. below 19
 * scores at 0.95). Options: coverage (0.95), method ("marginal"; "joint"
 * scales by the training responses' SD, the same interval for one
 * response), calibrationFraction (0.25), seed (2300), groups (false; true
 * keeps each group of the dataset on one side of the split and scores each
 * calibration group by its largest residual).
 *
 * The coverage holds on average over calibration sets when the calibration
 * rows (or groups) and the new samples are exchangeable: drawn from the same
 * population, in no particular order. It is marginal (over samples), not
 * per sample: every interval has the same width.
 */
export function splitConformal(template, options = {}) {
  // Wave-7 regressors: pipelines ending with huberPls(), kernelPls(), ... fit and predict as pls() pipelines do.
  if (!(template instanceof Pipeline) && !(template instanceof RegressorPipeline)) {
    throw uncertaintyError(
      "patworks:regression:ConformalEstimator",
      template instanceof ClassifierPipeline
        ? "splitConformal needs a regression pipeline (pls(), pcr(), mlr() or a wave-7 regressor such as kernelPls() last), not a classifier."
        : template instanceof MixturePipeline || template instanceof NeighborRegressionPipeline
          ? `splitConformal takes pls(), pcr(), mlr(), huberPls(), kernelPls(), locallyWeightedPls(), lssvm() and sport() pipelines here; ${template.steps[template.steps.length - 1].op}() pipelines are not supported yet (a port limitation: PATworks wraps any regressor).`
          : template instanceof EnsembleTemplate
            ? "splitConformal takes pipeline templates here; a predictionEnsemble() is not supported yet (a port limitation: PATworks wraps any regressor)."
          : "Supply an unfitted value estimator: a pipeline template (pw.pipeline(...)).",
    );
  }
  return new ConformalTemplate(template, conformalOptions(options));
}

class ConformalTemplate {
  constructor(template, options) {
    this.template = template;
    this.options = options;
    Object.freeze(this);
  }

  /** Split `dataset`, fit the template on the proper-training rows and calibrate on the rest. */
  fit(...args) {
    return viaExtras(this.#fit, this, args);
  }

  async #fit(dataset) {
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "fit needs a dataset.");
    requireFinite(dataset, { response: true });
    let codes = new Uint32Array(0);
    if (this.options.groups) {
      if (!dataset.groups) throw new PatworksError("NO_GROUPS", "groups: true needs a dataset with groups.");
      codes = stableCodes(dataset.groups);
    }
    await extras();
    let mask;
    try {
      mask = xengine().conformalHoldout(dataset.rows, this.options.calibrationFraction, this.options.seed, codes);
    } catch (error) {
      throw uncertaintyFailure(error, "INVALID_SPLIT");
    }
    const training = [];
    const calibration = [];
    mask.forEach((m, i) => (m ? calibration : training).push(i));
    const fitted = await this.#fitCalibration(dataset.take(training), dataset.take(calibration));
    fitted.trainingIndices = training;
    fitted.calibrationIndices = calibration;
    return fitted;
  }

  /**
   * Fit the template on `training` and calibrate on `calibration` (rows the
   * point model never sees). calibrationGroups: labels per calibration row
   * (or true for its groups) to score whole groups; with the template's
   * groups: true, both datasets' groups are used and must not overlap.
   */
  fitCalibration(...args) {
    return viaExtras(this.#fitCalibration, this, args);
  }

  async #fitCalibration(training, calibration, options = {}) {
    const o = workflowOptions("fitCalibration", options, ["calibrationGroups"]);
    for (const [what, d] of [["training", training], ["calibration", calibration]]) {
      if (!(d instanceof Dataset)) throw new PatworksError("INVALID_OPTION", `fitCalibration needs ${what} rows as a dataset.`);
      requireFinite(d, { response: true });
    }
    if (!sameAxis(training.axis, calibration.axis)) throw uncertaintyError("patworks:estimator:FeatureMismatch", "Proper training and calibration widths must agree.");
    let calGroups = null;
    if (this.options.groups) {
      if (!training.groups || !calibration.groups) throw new PatworksError("NO_GROUPS", "groups: true needs training and calibration datasets with groups.");
      if (o.calibrationGroups !== undefined) throw uncertaintyError("patworks:regression:WorkflowGroups", "Supply calibration groups directly or through the template's groups option, not both.");
      const trainSet = new Set(training.groups);
      if (calibration.groups.some((g) => trainSet.has(g))) throw uncertaintyError("patworks:regression:ConformalGroupLeakage", "Proper training and calibration groups must be disjoint.");
      calGroups = calibration.groups;
    } else if (o.calibrationGroups !== undefined) {
      calGroups = rowLabels(o.calibrationGroups, calibration, calibration.rows, "calibrationGroups", "patworks:regression:WorkflowGroups");
    }
    await extras();
    const model = await this.template.fit(training);
    let handle;
    try {
      const predicted = await model.predict(calibration);
      handle = new (xengine().ConformalCalibration)(this.options.method, training.y, calibration.y, predicted.values, 1, calGroups ? stableCodes(calGroups) : new Uint32Array(0));
    } catch (error) {
      model.dispose();
      throw uncertaintyFailure(error, "FIT_FAILED");
    }
    return new FittedConformal(this, model, handle, training, calibration);
  }

  /** The template and every option resolved, for a recipe. */
  describe() {
    return { kind: "splitConformal", ...this.options, template: this.template.describe() };
  }
}

class FittedConformal {
  constructor(template, model, handle, training, calibration) {
    this.template = template;
    this.options = template.options;
    this.coverage = template.options.coverage;
    this.method = template.options.method;
    this.model = model;
    this.handle = handle;
    this.axis = model.axis;
    this.responseName = model.responseName;
    this.responseUnit = model.responseUnit;
    this.calibrationScores = Float64Array.from(handle.scores);
    this.calibrationCount = handle.count;
    this.calibrationUnit = handle.grouped ? "groups" : "rows";
    this.responseScale = Float64Array.from(handle.scale);
    this.numTrainingRows = training.rows;
    this.numCalibrationRows = calibration.rows;
    this.trainingIds = training.ids.slice();
    this.calibrationIds = calibration.ids.slice();
    // Positions in the dataset given to fit() (null after fitCalibration).
    this.trainingIndices = null;
    this.calibrationIndices = null;
    // PATworks keeps groups together only when asked (GroupField); without
    // groups: true, rows of one group on both sides make the intervals
    // optimistic for new groups, as row-wise folds make crossValidate's
    // estimate optimistic: say so.
    this.warnings = [];
    if (!template.options.groups && training.groups && calibration.groups) {
      const calibrated = new Set(calibration.groups);
      const shared = [...new Set(training.groups)].filter((g) => calibrated.has(g)).length;
      if (shared) {
        const total = new Set([...training.groups, ...calibration.groups]).size;
        this.warnings.push(
          `${shared} of ${total} groups (${training.groupName ?? calibration.groupName ?? "group"}) have rows in both the proper-training and the calibration part, so these intervals are optimistic for new groups (rows of one group are not exchangeable with new samples). Use { groups: true } to keep whole groups on one side (PATworks' GroupField).`,
        );
      }
    }
    Object.freeze(this.warnings);
  }

  #live() {
    if (!this.handle || !this.model.model) throw new PatworksError("STALE_HANDLE", "This conformal model was disposed.");
  }

  /** The interval half-width at `coverage`: { quantileRank, quantile, width, unbounded }. */
  interval(coverage = this.coverage) {
    this.#live();
    probability(coverage, "coverage");
    let out;
    try {
      out = this.handle.quantile(coverage);
    } catch (error) {
      throw uncertaintyFailure(error, "INVALID_OPTION");
    }
    return { coverage, quantileRank: out[0], unbounded: out[1] === 1, quantile: out[2], width: out[3] };
  }

  /**
   * Point predictions of `dataset` with their interval: { ids, values,
   * lower, upper, coverage, method, quantileRank, quantile, width,
   * unbounded, calibrationCount, calibrationUnit }. evaluate() scores it as
   * any predictions. options: coverage (default: the template's).
   */
  async predict(dataset, options = {}) {
    const o = workflowOptions("predict", options, ["coverage"]);
    this.#live();
    const info = this.interval(o.coverage ?? this.coverage);
    const point = await this.model.predict(dataset);
    return Object.freeze({
      ids: point.ids,
      values: point.values,
      lower: Float64Array.from(point.values, (v) => v - info.width),
      upper: Float64Array.from(point.values, (v) => v + info.width),
      responseName: this.responseName,
      responseUnit: this.responseUnit,
      method: this.method,
      ...info,
      calibrationCount: this.calibrationCount,
      calibrationUnit: this.calibrationUnit,
    });
  }

  /** The same as predict() (PATworks' predictInterval). */
  predictInterval(dataset, options = {}) {
    return this.predict(dataset, options);
  }

  /**
   * R² of the point predictions of `dataset` (PATworks' score);
   * options.weights (or sampleWeights, PATworks' SampleWeights): one
   * nonnegative weight per row, as evaluate() weights them.
   */
  async score(dataset, options = {}) {
    const o = workflowOptions("score", options, ["weights", "sampleWeights"]);
    if (o.weights !== undefined && o.sampleWeights !== undefined) throw new PatworksError("INVALID_OPTION", "Give the weights once, not as weights and sampleWeights.");
    const given = o.weights ?? o.sampleWeights;
    requireFinite(dataset, { response: true });
    let w = null;
    if (given !== undefined) {
      if (!given || typeof given.length !== "number" || given.length !== dataset.rows || !Array.from(given).every((v) => typeof v === "number")) {
        throw new PatworksError("INVALID_OPTION", `weights must hold one number per row (${dataset.rows}).`);
      }
      w = Float64Array.from(given);
    }
    return scoreResponse(dataset.y, (await this.model.predict(dataset)).values, w).r2;
  }

  /** The template, its options, the rows of each part and the warnings, for a recipe. */
  describe() {
    return { ...this.template.describe(), trainingIds: this.trainingIds.slice(), calibrationIds: this.calibrationIds.slice(), warnings: this.warnings.slice() };
  }

  /** Release the engine's copies of the point model and the calibration. */
  dispose() {
    this.handle?.free();
    this.handle = null;
    this.model.dispose();
  }
}

// ------------------------------------------------------------ limit of detection

const LOD_OPTIONS = ["multiplier", "alpha", "beta", "loqFactor", "spectralVariance", "blankSpectra", "responseVariance", "cvPredictions", "test", "legacy", "response"];

/** Spectra of `dataset` as `model`'s final estimator sees them (after its preprocessing). */
function estimatorInput(model, dataset, what) {
  if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", `${what} must be a dataset.`);
  if (!sameAxis(dataset.axis, model.axis)) throw new PatworksError("AXIS_MISMATCH", `${what} is not on the model's axis.`);
  requireFinite(dataset);
  if (!model.preprocessor) return dataset.X;
  checkFlat(model.steps.slice(0, -1), dataset);
  try {
    return model.preprocessor.transform(dataset.X, dataset.rows);
  } catch (error) {
    throw preprocessError(error, dataset);
  }
}

/**
 * Port of patworks.metrics.limitOfDetection (Allegrini and Olivieri 2014):
 * the detection and quantitation limits of a fitted pls(), pcr() or mlr()
 * pipeline, from its calibration rows `dataset`. For the regression vector b
 * (sensitivity 1/||b||), spectral noise variance var_x, reference-error
 * variance var_y and the leverage h0 of a blank,
 *   LOD = multiplier * sqrt(var_x (1 + h0) ||b||^2 + h0 var_y),
 *   LOQ = loqFactor * LOD,
 * with h0 between h0Min and h0Max (a multivariate blank's leverage is not
 * unique), so the result is an interval [lodMin, lodMax]. Limits refer to
 * the spectra after the pipeline's preprocessing. Options (PATworks'):
 *   multiplier        k (default 3.3); null derives it from alpha and beta
 *                     (z_(1-alpha) + z_(1-beta), 3.29 for 0.05 each)
 *   alpha, beta       false-positive and false-negative rates (0.05)
 *   loqFactor         10/3.3
 *   spectralVariance  var_x; default: calibration X residuals' sum of
 *                     squares over (n-1-A)(p-A) (required for mlr())
 *   blankSpectra      a dataset of blanks to estimate var_x from instead
 *   responseVariance  var_y; default: calibration residuals' SSE / (n-A-1)
 *   cvPredictions     cross-validated predictions of the dataset's rows
 *                     (e.g. crossValidate(...).predictions): their MSE is var_y
 *   test              an independent test dataset: adds testPseudounivariateLod
 *   legacy            the older conventions (needs blankSpectra and test)
 * Returns lodMin, lodMax, loqMin, loqMax, pseudounivariateLod/Loq (the
 * univariate limit of the predicted-vs-reference line), sensitivity,
 * analyticalSensitivity, h0Min, h0Max, leverage (per calibration row),
 * spectralVariance, responseVariance and their sources, defined and reason.
 * The default var_y comes from the calibration fit and is optimistic; pass
 * cvPredictions for a realistic one.
 */
export function limitOfDetection(...args) {
  const run = async (model, dataset, options = {}) => {
    const o = workflowOptions("limitOfDetection", options, LOD_OPTIONS);
    if (!(model instanceof FittedPipeline) || !model.model) {
      throw uncertaintyError("patworks:metrics:LODModel", model instanceof FittedPipeline ? "This fitted pipeline was disposed." : "Use a fitted pls(), pcr() or mlr() pipeline (after fit()).");
    }
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "limitOfDetection needs the calibration rows as a dataset.");
    requireFinite(dataset, { response: true });
    const z = estimatorInput(model, dataset, "The calibration dataset");
    if (o.response !== undefined && !(o.response === 1 || (Array.isArray(o.response) && o.response.length === 1 && o.response[0] === 1))) {
      throw new PatworksError("INVALID_OPTION", "These models have one response: response can only be 1.");
    }
    const settings = {
      multiplier: o.multiplier === null ? null : positive(o.multiplier ?? 3.3, "multiplier"),
      alpha: probability(o.alpha ?? 0.05, "alpha"),
      beta: probability(o.beta ?? 0.05, "beta"),
      loqFactor: positive(o.loqFactor ?? 10 / 3.3, "loqFactor"),
      legacy: flag(o.legacy ?? false, "legacy"),
    };
    if (o.spectralVariance !== undefined) settings.spectralVariance = atLeastZero(o.spectralVariance, "spectralVariance");
    if (o.responseVariance !== undefined) settings.responseVariance = atLeastZero(o.responseVariance, "responseVariance");
    let blank = new Float64Array(0);
    let blankRows = 0;
    if (o.blankSpectra !== undefined) {
      blank = estimatorInput(model, o.blankSpectra, "blankSpectra");
      blankRows = o.blankSpectra.rows;
    }
    let cv = new Float64Array(0);
    if (o.cvPredictions !== undefined) {
      const given = o.cvPredictions;
      if (given && Array.isArray(given.ids) && given.values) {
        const position = new Map(given.ids.map((id, k) => [id, k]));
        cv = Float64Array.from(dataset.ids, (id) => {
          if (!position.has(id)) throw uncertaintyError("patworks:metrics:LODCVPredictions", `CVPredictions must match calibration responses: no prediction for "${id}".`);
          return given.values[position.get(id)];
        });
      } else if (given && typeof given.length === "number" && given.length === dataset.rows) {
        cv = Float64Array.from(given);
      } else {
        throw uncertaintyError("patworks:metrics:LODCVPredictions", "CVPredictions must match calibration responses (one per row of the dataset).");
      }
      if (!cv.every(Number.isFinite)) throw new PatworksError("NON_FINITE", "cvPredictions must be finite.");
    }
    let testY = new Float64Array(0);
    let testPred = new Float64Array(0);
    const hasTest = o.test !== undefined;
    if (hasTest) {
      if (!(o.test instanceof Dataset)) throw uncertaintyError("patworks:metrics:LODTestResponses", "test must be a dataset with reference values.");
      requireFinite(o.test, { response: true });
      testY = Float64Array.from(o.test.y);
      testPred = Float64Array.from((await model.predict(o.test)).values);
    }
    let result;
    try {
      result = await withExtrasModel(model, (m) =>
        unpackResult(m.limitOfDetection(z, dataset.rows, model.keptColumns.length, dataset.y, JSON.stringify(settings), blank, blankRows, cv, testY, testPred, hasTest)),
      );
    } catch (error) {
      throw uncertaintyFailure(error, "LOD_FAILED");
    }
    // PATworks takes X and Y and cannot tell; here the ids can: limits from
    // rows other than the model's own calibration rows describe another set.
    // The same rows in any order give the same limits: compare the ids as sets.
    const fittedIds = new Set(model.trainIds);
    const foreign = dataset.ids.filter((id) => !fittedIds.has(id)).length;
    const calibrationMatchesFit = dataset.rows === fittedIds.size && foreign === 0;
    const warnings = calibrationMatchesFit
      ? []
      : [
          `The dataset is not the model's calibration rows (${dataset.rows} rows given, ${fittedIds.size} fitted, ${foreign} of the given ids not among the fitted ones${foreign === 0 ? `, ${fittedIds.size - dataset.rows} fitted rows missing` : ""}): the limits use the leverages and residuals of these rows, not of the calibration.`,
        ];
    return {
      ...result,
      calibrationMatchesFit,
      warnings,
      response: 1,
      responseName: model.responseName,
      responseUnit: model.responseUnit,
      ids: dataset.ids.slice(),
      alpha: settings.alpha,
      beta: settings.beta,
      loqFactor: settings.loqFactor,
      legacy: settings.legacy,
      sensitivityDomain: "estimator-input-after-prefix",
      leverageConvention: settings.legacy ? "legacy-observed-response-approximation" : "exact-fitted-zero-response-plane",
      pseudounivariateConvention: settings.legacy ? "legacy-reference-on-predicted" : "predicted-on-reference",
      assumptions: "Local linear calibration geometry and scalar isotropic spectral noise in the stated estimator-input domain",
      reference: "Allegrini and Olivieri (2014), DOI 10.1021/ac501786u",
    };
  };
  return viaExtras(run, this, args);
}

// ------------------------------------------------------------ paired model comparison

const PAIRED_OPTIONS = ["modelNames", "responseNames", "specimenIds", "batches", "weights", "numBootstraps", "bootstrapUnit", "confidence", "seed"];

/** Distinct nonempty names (PATworks' distinctNames). */
function distinctNames(value, count, kind) {
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : null;
  if (!list || list.length !== count || list.some((v) => typeof v !== "string" || !v.trim()) || new Set(list).size !== count) {
    throw uncertaintyError("patworks:metrics:PairNames", `Supply ${count} distinct nonempty names for the ${kind}.`);
  }
  return list.slice();
}

/**
 * The held-out evidence of one model: a crossValidate or nestedValidate
 * result ({ foldIds, predictions }), or predictions ({ ids, values }).
 */
const isValidationResult = (input) => Boolean(input && typeof input === "object" && Array.isArray(input.foldIds) && input.predictions && Array.isArray(input.predictions.ids));

function pairedEvidence(input, dataset, position, what) {
  const validation = isValidationResult(input);
  const predictions = validation ? input.predictions : input;
  if (!predictions || typeof predictions !== "object" || !Array.isArray(predictions.ids) || !predictions.values || typeof predictions.values.length !== "number" || ("labels" in predictions && !("values" in predictions))) {
    throw uncertaintyError("patworks:metrics:PairEvidence", `${what} must be a crossValidate or nestedValidate result, or predictions { ids, values }.`);
  }
  const ids = predictions.ids;
  if (!ids.length || predictions.values.length !== ids.length || (validation && input.foldIds.length !== ids.length)) {
    throw uncertaintyError("patworks:metrics:PairEvidence", `${what}: every prediction needs an id${validation ? " and a fold" : ""}.`);
  }
  if (new Set(ids).size !== ids.length) throw uncertaintyError("patworks:metrics:PairIdentity", `${what}: SampleID must uniquely identify every original scan.`);
  const rows = ids.map((id) => {
    if (!position.has(id)) throw uncertaintyError("patworks:metrics:PairIdentity", `${what}: "${id}" is not a row of the dataset.`);
    return position.get(id);
  });
  const values = Float64Array.from(predictions.values, (v) => (v === null || v === undefined ? NaN : v));
  if (values.some((v) => v === Infinity || v === -Infinity) || Array.from(predictions.values).some((v) => v !== null && v !== undefined && typeof v !== "number")) {
    throw uncertaintyError("patworks:metrics:PairEvidence", "Use a dense real response matrix with finite values or NaNs.");
  }
  let folds = null;
  if (validation) {
    folds = input.foldIds.map((f) => {
      if (!Number.isInteger(f) || f < 0) throw uncertaintyError("patworks:metrics:PairEvidence", `${what}: fold ids must be whole numbers from 0.`);
      return f;
    });
  }
  return { validation, ids, rows, values, folds };
}

/**
 * Port of patworks.metrics.pairedModelComparison: two models' held-out
 * predictions of the same samples, paired sample by sample and split by
 * split, with both models' RMSE, MAE, bias (prediction minus reference),
 * SEP, Syx and slope and the differences B - A (negative DeltaRMSE and
 * DeltaMAE favour B). Comparing two separately computed RMSECVs ignores
 * that both were measured on the same samples.
 *
 * `dataset` holds the reference values (matched by row id); `a` (baseline)
 * and `b` (candidate) are both crossValidate or nestedValidate results on
 * the same folds (same held-out sets), or both predictions { ids, values }
 * (an independent test set; any row order). options:
 *   modelNames     two names (default ["Baseline", "Candidate"])
 *   responseNames  one name (default ["Response 1"])
 *   specimenIds    the physical specimen of each dataset row (or true: the
 *                  dataset's groups): adds bySpecimen
 *   batches        the batch of each dataset row (or true): adds byBatch
 *   weights        one nonnegative weight per dataset row
 *   numBootstraps  cluster-bootstrap draws for intervals of the
 *                  differences (default 0: none)
 *   bootstrapUnit  "specimen" or "batch": the independent unit resampled
 *                  (required with numBootstraps)
 *   confidence     interval level (0.95)
 *   seed           of MATLAB's mt19937ar stream (2300): PATworks' draws
 * Returns summary (one row), bySpecimen, byBatch, intervals (DeltaRMSE,
 * DeltaMAE, DeltaBias with percentile limits), appearances (every paired
 * prediction) and coverage (every sample with its number of appearances).
 * The intervals are conditional on these two fitted models.
 */
export function pairedModelComparison(...args) {
  const run = async (dataset, a, b, options = {}) => {
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "pairedModelComparison needs the dataset with the reference values first: (dataset, a, b, options).");
    const o = workflowOptions("pairedModelComparison", options, PAIRED_OPTIONS);
    const position = new Map(dataset.ids.map((id, i) => [id, i]));
    if (isValidationResult(a) !== isValidationResult(b)) throw uncertaintyError("patworks:metrics:PairEvidence", "Supply two validation results or two sets of external predictions.");
    const A = pairedEvidence(a, dataset, position, "a");
    const B = pairedEvidence(b, dataset, position, "b");
    const names = distinctNames(o.responseNames ?? ["Response 1"], 1, "responses");
    const models = distinctNames(o.modelNames ?? ["Baseline", "Candidate"], 2, "models");
    const numBootstraps = wholeNumber(o.numBootstraps ?? 0, "numBootstraps", 0, Number.MAX_SAFE_INTEGER);
    const unit = oneOf(o.bootstrapUnit ?? "", "bootstrapUnit", ["", "specimen", "batch"]);
    const confidence = probability(o.confidence ?? 0.95, "confidence");
    const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
    const specimens = o.specimenIds === undefined ? null : rowLabels(o.specimenIds, dataset, dataset.rows, "specimenIds", "patworks:metrics:PairIdentity");
    const batches = o.batches === undefined ? null : rowLabels(o.batches, dataset, dataset.rows, "batches", "patworks:metrics:PairIdentity");
    let weights = null;
    if (o.weights !== undefined) {
      const w = o.weights;
      if (!w || typeof w.length !== "number" || w.length !== dataset.rows || !Array.from(w).every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)) {
        throw uncertaintyError("patworks:metrics:PairAlignment", `Expected one finite nonnegative weight per row of the dataset (${dataset.rows}).`);
      }
      weights = Float64Array.from(w);
    }

    // matchSamples: the same original samples.
    const inA = new Map(A.ids.map((id, k) => [id, k]));
    if (A.ids.length !== B.ids.length || !B.ids.every((id) => inA.has(id))) {
      throw uncertaintyError("patworks:metrics:PairIdentity", "Both runs must identify the same original samples.");
    }
    const bRowOfA = new Map(B.ids.map((id, k) => [id, k]));
    // Appearances: split by split (fold order), samples in A's order.
    const foldsA = A.folds ?? A.ids.map(() => 0);
    const foldsB = B.folds ?? B.ids.map(() => 0);
    // A loop, not Math.max(...folds): spreading 10^5 arguments overflows the stack.
    const numFolds = (folds) => {
      let count = 0;
      for (const f of folds) if (f >= count) count = f + 1;
      return count;
    };
    const sets = (folds, ids) => {
      const out = Array.from({ length: numFolds(folds) }, () => []);
      folds.forEach((f, k) => out[f].push(inA.get(ids[k])));
      return out.map((list) => list.sort((x, y) => x - y).join(","));
    };
    const keysA = sets(foldsA, A.ids);
    const keysB = sets(foldsB, B.ids);
    const splitOfB = new Map();
    if (A.validation) {
      if (keysA.length !== keysB.length || keysA.some((k) => !k)) throw uncertaintyError("patworks:metrics:PairSplits", "The number of splits differs (or a split holds out nothing).");
      keysB.forEach((key, f) => {
        const match = keysA.indexOf(key);
        if (match < 0 || keysA.indexOf(key, match + 1) >= 0) {
          throw uncertaintyError("patworks:metrics:PairSplits", "Outer splits differ or are ambiguous: the two runs held out different samples together.");
        }
        splitOfB.set(f, match);
      });
    }
    // Appearances fold by fold, A's order within a fold (one pass).
    const byFold = Array.from({ length: numFolds(foldsA) }, () => []);
    foldsA.forEach((f, k) => byFold[f].push(k));
    const order = byFold.flat();
    const entries = order.map((k) => {
      const id = A.ids[k];
      const kb = bRowOfA.get(id);
      const row = A.rows[k];
      const weight = weights ? weights[row] : 1;
      const observed = dataset.y[row];
      const predictionA = A.values[k];
      const predictionB = B.values[kb];
      return {
        id,
        ...(specimens ? { specimenId: specimens[row] } : {}),
        ...(batches ? { batch: batches[row] } : {}),
        rowA: k,
        rowB: kb,
        split: foldsA[k] + 1,
        candidateSplit: foldsB[kb] + 1,
        response: names[0],
        observed,
        predictionA,
        predictionB,
        weight,
        included: Number.isFinite(observed) && Number.isFinite(predictionA) && Number.isFinite(predictionB) && weight > 0,
      };
    });
    const coverage = A.ids.map((id, k) => ({
      id,
      ...(specimens ? { specimenId: specimens[A.rows[k]] } : {}),
      ...(batches ? { batch: batches[A.rows[k]] } : {}),
      rowA: k,
      rowB: bRowOfA.get(id),
      testAppearances: 1,
    }));

    await extras();
    const engineArgs = [
      Uint32Array.from(entries, (e) => e.rowA),
      Float64Array.from(entries, (e) => e.observed),
      Float64Array.from(entries, (e) => e.predictionA),
      Float64Array.from(entries, (e) => e.predictionB),
      Float64Array.from(entries, (e) => e.weight),
    ];
    const summarize = (field) => {
      const labels = field ? entries.map((e) => e[field]) : entries.map(() => "");
      const codes = stableCodes(labels);
      const distinct = [...new Set(labels)];
      let out;
      try {
        out = xengine().pairedSummary(...engineArgs, codes, distinct.length);
      } catch (error) {
        throw uncertaintyFailure(error, "COMPARISON_FAILED");
      }
      return distinct.map((label, g) => {
        const v = out.subarray(g * 18, (g + 1) * 18);
        return {
          ...(field ? { [field]: label } : {}),
          response: names[0],
          appearances: v[0],
          uniqueSamples: v[1],
          pairs: v[2],
          missingPairs: v[3],
          zeroWeightPairs: v[4],
          weightSum: v[5],
          rmseA: v[6],
          rmseB: v[7],
          deltaRMSE: v[7] - v[6],
          maeA: v[8],
          maeB: v[9],
          deltaMAE: v[9] - v[8],
          biasA: v[10],
          biasB: v[11],
          deltaBias: v[11] - v[10],
          sepA: v[12],
          sepB: v[13],
          deltaSEP: v[13] - v[12],
          syxA: v[14],
          syxB: v[15],
          deltaSyx: v[15] - v[14],
          slopeA: v[16],
          slopeB: v[17],
        };
      });
    };
    const summary = summarize(null);
    let intervals = [];
    if (numBootstraps > 0 || unit !== "") {
      if (numBootstraps < 2 || unit === "") throw uncertaintyError("patworks:metrics:PairBootstrap", "Specify at least two draws and an independent bootstrapUnit.");
      const field = unit === "batch" ? "batch" : "specimenId";
      if (!(unit === "batch" ? batches : specimens)) throw uncertaintyError("patworks:metrics:PairBootstrap", `Supply ${unit === "batch" ? "batches" : "specimenIds"} for clustered intervals.`);
      const { codes, count } = sortedCodes(entries.map((e) => e[field]));
      if (count < 2) throw uncertaintyError("patworks:metrics:PairBootstrap", "At least two tested independent units are required.");
      const s = summary[0];
      let out;
      try {
        out = xengine().pairedIntervals(...engineArgs, codes, count, numBootstraps, confidence, seed, Float64Array.of(s.deltaRMSE, s.deltaMAE, s.deltaBias));
      } catch (error) {
        throw uncertaintyFailure(error, "COMPARISON_FAILED");
      }
      intervals = ["DeltaRMSE", "DeltaMAE", "DeltaBias"].map((metric, m) => ({
        response: names[0],
        metric,
        estimate: [s.deltaRMSE, s.deltaMAE, s.deltaBias][m],
        lower: out[4 * m],
        upper: out[4 * m + 1],
        clusters: out[4 * m + 2],
        validReplicates: out[4 * m + 3],
      }));
    }
    return {
      modelNames: models,
      responseNames: names,
      source: A.validation ? "cross-validation" : "external predictions",
      identity: "SampleID",
      coverage,
      appearances: entries,
      summary,
      bySpecimen: specimens ? summarize("specimenId") : [],
      byBatch: batches ? summarize("batch") : [],
      intervals,
      numBootstraps,
      bootstrapUnit: unit,
      confidence,
      seed,
    };
  };
  return viaExtras(run, this, args);
}

// ------------------------------------------------------------ bootstrapPLS and bootstrapPCA

const BOOTSTRAP_OPTIONS = ["numBootstraps", "confidence", "method", "resample", "groups", "blockLength", "queryX", "quantities", "alignment", "procrustesMode", "allowReflection", "jackknife", "keepBootstraps", "seed", "maxMemoryMB"];

/**
 * The largest maxMemoryMB: WebAssembly (wasm32) addresses at most 4 GiB,
 * and the engine's code, the data and the result need room beside the
 * replicate arrays, so a run sized past this would trap and leave the
 * engine unusable until reload.
 */
export const MAX_BOOTSTRAP_MEMORY_MB = 3072;

/** maxMemoryMB, clamped to MAX_BOOTSTRAP_MEMORY_MB (PATworks has no upper bound): { value, warning }. */
function bootstrapMemory(value) {
  positive(value, "maxMemoryMB");
  if (value <= MAX_BOOTSTRAP_MEMORY_MB) return { value, warning: null };
  return {
    value: MAX_BOOTSTRAP_MEMORY_MB,
    warning: `maxMemoryMB ${value} was lowered to ${MAX_BOOTSTRAP_MEMORY_MB} MB (pw.MAX_BOOTSTRAP_MEMORY_MB): the WebAssembly engine addresses 4 GiB in all, with room needed for the engine and the data.`,
  };
}

/** Options of bootstrapPLS / bootstrapPCA as the engine reads them. */
function bootstrapSettings(kind, o, dataset) {
  const resamples = kind === "pls" ? ["samples", "groups", "moving-block", "wild-rademacher", "wild-mammen"] : ["samples", "groups", "moving-block"];
  const settings = {
    // PATworks has no upper bound; maxMemoryMB refuses runs too large, and
    // counts cross to the engine as 32-bit (wasm32) sizes.
    numBootstraps: wholeNumber(o.numBootstraps ?? 500, "numBootstraps", 50, 4294967295),
    confidence: probability(o.confidence ?? 0.95, "confidence"),
    method: oneOf(o.method ?? "bca", "method", ["bca", "bc", "percentile", "basic"]),
    resample: oneOf(o.resample ?? "samples", "resample", resamples),
    alignment: oneOf(o.alignment ?? "correlation", "alignment", ["correlation", "procrustes", "none"]),
    procrustesMode: oneOf(o.procrustesMode ?? "both", "procrustesMode", ["scores", "loadings", "both"]),
    allowReflection: flag(o.allowReflection ?? true, "allowReflection"),
    jackknife: oneOf(o.jackknife ?? "auto", "jackknife", ["on", "off", "auto"]),
    keepBootstraps: flag(o.keepBootstraps ?? false, "keepBootstraps"),
    seed: wholeNumber(o.seed ?? 0, "seed", 0, 4294967295),
    maxMemoryMB: 512,
  };
  if (o.blockLength !== undefined && o.blockLength !== null) settings.blockLength = wholeNumber(o.blockLength, "blockLength", 0, Number.MAX_SAFE_INTEGER);
  if (o.extraComponents !== undefined) settings.extraComponents = wholeNumber(o.extraComponents, "extraComponents", 0, Number.MAX_SAFE_INTEGER);
  if (o.quantities !== undefined) {
    const list = typeof o.quantities === "string" ? [o.quantities] : o.quantities;
    if (!Array.isArray(list) || !list.length || list.some((q) => typeof q !== "string")) throw uncertaintyError("patworks:modelSelection:Quantities", "Select at least one supported bootstrap quantity.");
    settings.quantities = list;
  }
  let labels = null;
  if (o.groups !== undefined && o.groups !== null && o.groups !== false) {
    let list = o.groups;
    if (list === true) {
      if (!dataset.groups) throw new PatworksError("NO_GROUPS", "groups: true needs a dataset with groups.");
      list = dataset.groups;
    }
    const values = list && typeof list.length === "number" ? Array.from(list) : null;
    const kinds = new Set(values?.map((v) => typeof v));
    if (!values || values.length !== dataset.rows || kinds.size !== 1 || !["string", "number", "boolean"].includes([...kinds][0]) || values.some((v) => (typeof v === "number" && !Number.isFinite(v)) || v === "")) {
      throw uncertaintyError("patworks:modelSelection:Groups", "Group resampling needs one explicit finite, nonmissing group label per row.");
    }
    const coded = sortedCodes(values.map((v) => (typeof v === "boolean" ? Number(v) : v)));
    settings.groups = Array.from(coded.codes);
    labels = { rows: values.slice(), distinct: coded.labels };
  }
  const memory = bootstrapMemory(o.maxMemoryMB ?? 512);
  settings.maxMemoryMB = memory.value;
  return { settings, labels, notes: memory.warning ? [memory.warning] : [] };
}

/** The template of bootstrapPLS: a component count or a pipeline ending in pls(). */
function plsBootstrapTemplate(template) {
  if (typeof template === "number") {
    if (!Number.isInteger(template) || template < 1) throw uncertaintyError("patworks:modelSelection:Template", "A component-count template must be a positive integer.");
    return pipeline(pls({ components: template, scale: false }));
  }
  if (template instanceof FittedPipeline || isRefitFitted(template)) throw uncertaintyError("patworks:modelSelection:FittedTemplate", "Supply an unfitted template so every bootstrap and reference fit recalibrates.");
  if (!(template instanceof Pipeline) || template.steps[template.steps.length - 1].op !== "pls1") {
    throw uncertaintyError("patworks:modelSelection:Template", "The template must end in the corresponding native PCA or PLS class: a pipeline ending with pls(), or a number of components.");
  }
  return template;
}

/** Steps that learn which variables to keep from the responses select others in each replicate. */
function refuseSelectors(steps, where) {
  // Orthogonal filters select no variables; the bootstrap here does not refit
  // them per replicate (a port limitation, not PATworks').
  refuseOrthogonalSteps(steps, where);
  refuseSmootherSteps(steps, where);
  const selector = steps.find((s) => isSelectorStep(s));
  if (selector) {
    throw uncertaintyError(
      "patworks:modelSelection:FeatureIdentity",
      `${String(selector.op).replace(/^patworks\.featureSelection\./, "")} selects variables from the data, so it chooses different variables in each replicate; the bootstrap needs the same variables in every replicate (fix the variables first, e.g. selectFeatures with the columns it chose).`,
    );
  }
}

/** Run the engine's latent bootstrap and add the axis, ids and timing. */
function runLatentBootstrap(kind, steps, components, scale, dataset, settings, labels, query, notes = []) {
  const started = performance.now();
  let result;
  try {
    result = unpackResult(
      xengine().latentBootstrap(kind, engineSteps(steps), dataset.X, dataset.rows, dataset.cols, kind === "pls" ? dataset.y : new Float64Array(0), Float64Array.from(dataset.axis), components, scale, JSON.stringify(settings), query ? query.X : new Float64Array(0), query ? query.rows : 0),
    );
  } catch (error) {
    const failure = uncertaintyFailure(error, "BOOTSTRAP_FAILED", dataset);
    if (failure.details?.id === "patworks:modelSelection:MemoryLimit") {
      const id = ` (${failure.details.id})`;
      const text = failure.message.endsWith(id) ? failure.message.slice(0, -id.length) : failure.message;
      // The engine's address bound (not PATworks' MaxMemoryMB): maxMemoryMB cannot help.
      const address = /^The bootstrap needs about/.test(text);
      // The jackknife runs for BCa only when on, or "auto" with at most 2000 units (runLatentBootstrap.m).
      const units = (() => {
        if (settings.resample === "moving-block") {
          const n = dataset.rows;
          const length = settings.blockLength ?? Math.max(2, Math.min(n - 1, Math.floor(Math.cbrt(n) + 0.5)));
          return Math.max(2, Math.floor(n / length));
        }
        if (settings.groups && (settings.resample === "groups" || settings.resample.startsWith("wild"))) return new Set(settings.groups).size;
        return dataset.rows;
      })();
      const jackknife = settings.method === "bca" && (settings.jackknife === "on" || (settings.jackknife === "auto" && units <= 2000));
      const advice = address
        ? ` Reduce ${((items) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}` : items[0]))(["numBootstraps", "quantities", ...(settings.keepBootstraps ? ["keepBootstraps"] : []), ...(query ? ["the queryX rows"] : [])])}${jackknife ? ', or use jackknife: "off" or method "percentile"' : ""} (raising maxMemoryMB does not raise this bound).`
        : ` Reduce numBootstraps or quantities (e.g. ["reg", "vip"]: loadings and weights hold variables x components values per draw)${jackknife ? ', use jackknife: "off" or method "percentile" (the BCa jackknife adds one set of arrays per row or group)' : ""}${settings.maxMemoryMB < MAX_BOOTSTRAP_MEMORY_MB ? `, or raise maxMemoryMB if the device has the memory (at most ${MAX_BOOTSTRAP_MEMORY_MB} MB in WebAssembly)` : ""}.`;
      throw new PatworksError(failure.code, `${text}${advice}${id}`, failure.details);
    }
    throw failure;
  }
  const index = (list) => list.map((v) => Array.from(v));
  const kept = Array.from(result.keptColumns);
  result.keptColumns = kept;
  result.featureAxis = Float64Array.from(kept, (j) => dataset.axis[j]);
  result.axisName = dataset.axisName;
  result.axisUnit = dataset.axisUnit;
  result.ids = dataset.ids.slice();
  // PATworks' Groups (one label per row) and the units in their code order.
  result.groups = labels?.rows ?? null;
  result.groupLabels = labels?.distinct ?? null;
  result.resampleIndices = index(result.resampleIndices);
  result.jackknife.indices = index(result.jackknife.indices);
  if (result.oobPrediction) result.outOfBagPredictions = result.oobPrediction;
  if (notes.length) result.warnings = [...notes, ...result.warnings];
  // PATworks resamples rows unless told the unit (Resample="groups", or
  // Groups with a wild bootstrap); replicates of one group drawn row by row
  // make the intervals too narrow for new groups: say so.
  if (dataset.groups && settings.groups === undefined) {
    const sizes = new Map();
    for (const g of dataset.groups) sizes.set(g, (sizes.get(g) ?? 0) + 1);
    // A loop, not Math.max(...sizes): spreading 10^5 arguments overflows the stack.
    let largest = 0;
    for (const size of sizes.values()) if (size > largest) largest = size;
    if (largest > 1) {
      result.warnings = [
        ...result.warnings,
        `The dataset has ${sizes.size} groups (${dataset.groupName ?? "group"}) of up to ${largest} rows, but resample "${settings.resample}" ${settings.resample.startsWith("wild") ? "draws one multiplier per row" : "draws rows, not groups"}: rows of one group stay correlated, so these intervals are too narrow for new groups. Use { ${settings.resample.startsWith("wild") ? "" : 'resample: "groups", '}groups: true } to resample whole groups.`,
      ];
    }
  }
  if (result.queryPrediction) result.queryPrediction.ids = query.ids.slice();
  result.seconds = (performance.now() - started) / 1000;
  return result;
}

/**
 * Port of patworks.modelSelection.bootstrapPLS: refit a PLS pipeline on
 * numBootstraps resampled calibration sets and return confidence intervals
 * for its regression coefficients, VIP, X loadings and X weights (pointwise
 * and simultaneous bands over the variables), plus out-of-bag predictions
 * and, for options.queryX, jackknife+-after-bootstrap prediction intervals.
 * `template` is a pipeline ending with pls() (its preprocessing is refitted
 * in every replicate) or a number of components (pls({ components, scale:
 * false })). options (PATworks' defaults):
 *   numBootstraps   500 (at least 50)
 *   confidence      0.95
 *   method          "bca" (bias-corrected and accelerated: needs the
 *                   jackknife), "bc", "percentile" or "basic"
 *   resample        "samples", "groups" (whole groups), "moving-block"
 *                   (circular blocks of consecutive rows), "wild-rademacher"
 *                   or "wild-mammen" (responses yhat + v e)
 *   groups          one label per row, or true for the dataset's groups
 *   blockLength     rows per block (default round(n^(1/3)), 2..n-1)
 *   queryX          a dataset of new spectra on the same axis
 *   quantities      any of "loadings", "weights", "reg", "vip", "scores"
 *                   (default the first four)
 *   alignment       "correlation" (sign and order), "procrustes" or "none"
 *   procrustesMode  "both", "scores" or "loadings"; allowReflection (true)
 *   jackknife       "auto" (on up to 2000 units), "on" or "off"
 *   keepBootstraps  keep every replicate (false)
 *   seed            0; maxMemoryMB 512
 * Returns regressionCoefficients and vip (variables x 1), loadings and
 * weights (variables x components), each { original, lower, upper,
 * simultaneousLower, simultaneousUpper, mean, standardDeviation, bias, ... }
 * as matrices; oobPrediction (mean, median, lower, upper, residuals,
 * counts per calibration row, rmse); queryPrediction (nominal, lower,
 * upper); method (as used), methodFallback, numValid, numFailed,
 * jackknife, diagnostics, resampleIndices (0-based rows), featureAxis and
 * keptColumns (the variables the model saw).
 *
 * The resamples are drawn from MATLAB's mt19937ar stream seeded with
 * `seed`, replicate after replicate; PATworks draws replicate b from
 * substream b of an mrg32k3a stream, so the same seed gives other
 * resamples (the intervals have the same definition).
 */
export function bootstrapPLS(...args) {
  const run = async (template, dataset, options = {}) => {
    const resolved = plsBootstrapTemplate(template);
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "bootstrapPLS needs a dataset.");
    const o = workflowOptions("bootstrapPLS", options, BOOTSTRAP_OPTIONS);
    const steps = resolved.steps.slice(0, -1);
    refuseSelectors(steps, "bootstrapPLS");
    requireFinite(dataset, { response: true });
    checkFlat(steps, dataset);
    const { settings, labels, notes } = bootstrapSettings("pls", o, dataset);
    let query = null;
    if (o.queryX !== undefined) {
      if (!(o.queryX instanceof Dataset)) throw uncertaintyError("patworks:modelSelection:QueryX", "queryX must be a dataset of new spectra.");
      if (o.queryX.cols !== dataset.cols) throw uncertaintyError("patworks:modelSelection:QueryX", `QueryX width (${o.queryX.cols}) must match training X width (${dataset.cols}).`);
      if (!sameAxis(o.queryX.axis, dataset.axis)) {
        const j = o.queryX.axis.findIndex((v, k) => v !== dataset.axis[k]);
        throw uncertaintyError("patworks:modelSelection:QueryX", `QueryX has the training width (${dataset.cols}) but another axis: variable ${j + 1} is ${o.queryX.axis[j]} ${o.queryX.axisUnit ?? ""}, the training spectra's ${dataset.axis[j]} ${dataset.axisUnit ?? ""}.`.replace(/ +,/g, ","));
      }
      requireFinite(o.queryX);
      query = o.queryX;
    }
    const last = resolved.steps[resolved.steps.length - 1];
    return runLatentBootstrap("pls", steps, last.components, last.scale, dataset, settings, labels, query, notes);
  };
  return viaExtras(run, this, args);
}

/**
 * Port of patworks.modelSelection.bootstrapPCA: confidence intervals for
 * the loadings and scores of a PCA (mean-centred, exact SVD) refitted on
 * resampled rows. `template` is a number of components, or { components,
 * steps } with preprocessing steps (refitted in every replicate). Options
 * as bootstrapPLS (resample "samples", "groups" or "moving-block"; no
 * queryX), plus extraComponents (1: components fitted beyond `components`
 * in each replicate, so that components that swap order can be matched);
 * quantities "loadings" and "scores" (default both). Returns loadings and
 * scores blocks, scoreGlobalLimits and scoreAsymptoticLimits (descriptive
 * score ranges), varianceExplained and the rest as bootstrapPLS.
 */
export function bootstrapPCA(...args) {
  const run = async (template, dataset, options = {}) => {
    let components = template;
    let steps = [];
    if (isPlainObject(template)) {
      const t = workflowOptions("bootstrapPCA's template", template, ["components", "steps"]);
      components = t.components;
      steps = t.steps ?? [];
      if (!Array.isArray(steps) || steps.some((s) => !s || typeof s.op !== "string" || isModel(s) || isClassifier(s))) {
        throw uncertaintyError("patworks:modelSelection:Preprocessing", "steps must be a list of preprocessing steps (no model).");
      }
    }
    if (!Number.isInteger(components) || components < 1) throw uncertaintyError("patworks:modelSelection:Template", "bootstrapPCA needs a number of components (a positive integer), or { components, steps }.");
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "bootstrapPCA needs a dataset.");
    const o = workflowOptions("bootstrapPCA", options, [...BOOTSTRAP_OPTIONS.filter((k) => k !== "queryX"), "extraComponents"]);
    refuseSelectors(steps, "bootstrapPCA");
    requireFinite(dataset);
    checkFlat(steps, dataset);
    const { settings, labels, notes } = bootstrapSettings("pca", o, dataset);
    return runLatentBootstrap("pca", steps, components, false, dataset, settings, labels, null, notes);
  };
  return viaExtras(run, this, args);
}

// ------------------------------------------------------------------ classification (PLS-DA)
//
// patworks.classification.PLSDA, patworks.modelSelection.plsdaPathSearch and
// the classification metrics of patworks.metrics (accuracy,
// balancedAccuracy, matthewsCorrelation, confusionMatrix,
// classificationReport, and evaluate's classification metrics).
//
// Class labels live on the dataset, beside the numeric response y, as
// PATworks' SpectralData keeps a class column apart from Y:
// dataset.classes holds one label per row (all non-empty strings or all
// whole numbers, the labels PLSDA accepts) and dataset.className names them. They are set with
// pw.datasets.withClasses(dataset, labels or (row) => label), follow the
// rows through role(), select(), take(), window() and assignRoles(), and are
// what a pw.plsda() pipeline fits and what evaluate() scores its
// predictions against. fromCSV and withReferences read them from a class
// column; stack() and the instrument-file importers do not carry them.

/** Check a dataset's class labels (the Dataset constructor calls this). */
function checkClasses(classes, rows) {
  if (!Array.isArray(classes) || classes.length !== rows) {
    throw new PatworksError("SHAPE_MISMATCH", `classes must hold one label per row (${rows}).`);
  }
  const text = classes.every((c) => typeof c === "string" && c !== "" && wellFormed(c));
  // Numeric classes are whole numbers, as PLSDA.m's validateLabels requires.
  const numbers = classes.every((c) => Number.isInteger(c));
  if (!text && !numbers) {
    throw new PatworksError("INVALID_LABELS", "Class labels must be all non-empty strings or all whole numbers (finite integers, as PATworks' PLSDA requires).");
  }
}

/**
 * A copy of `dataset` with class labels: `labels` is a list (one label per
 * row, all non-empty strings or all whole numbers) or a function of each
 * row, called with { id, role, reference, group, position } (reference is
 * the numeric response y). null removes them. options: { name } names the
 * labels (a non-empty string, default "class").
 */
function datasetWithClasses(dataset, labels, options = {}) {
  if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "withClasses needs a dataset.");
  onlyOptions("withClasses()", options, ["name"]);
  const { name = "class" } = options;
  if (typeof name !== "string" || name === "") throw new PatworksError("INVALID_OPTION", `name of withClasses() must be a non-empty string; got ${shown(name)}.`);
  if (labels === null) return new Dataset({ ...dataset, classes: null, className: null });
  const list =
    typeof labels === "function"
      ? dataset.ids.map((id, position) =>
          labels({ id, role: dataset.roles[position], reference: dataset.y[position], group: dataset.groups?.[position] ?? null, position }),
        )
      : labels && typeof labels.length === "number" && typeof labels !== "string"
        ? Array.from(labels)
        : null;
  if (!list) throw new PatworksError("INVALID_OPTION", "withClasses needs a list of labels or a function of each row.");
  return new Dataset({ ...dataset, classes: list, className: name });
}

/**
 * Labels as the engine reads them: JSON, with NaN and undefined as null
 * and the infinities as the engine's Infinity / -Infinity tokens (JSON
 * would write them as null, which is "missing").
 */
const labelJSON = (labels) =>
  `[${Array.from(labels, (v) => (v === Infinity ? "Infinity" : v === -Infinity ? "-Infinity" : JSON.stringify(v ?? null))).join(",")}]`;

/** An engine error about labels or a classifier, as a PatworksError. */
function classError(error, fallback) {
  const typed = metricsError(error, fallback);
  const code =
    {
      "patworks:metrics:InvalidLabels": "INVALID_LABELS",
      "patworks:classification:InvalidLabels": "INVALID_LABELS",
      "patworks:modelSelection:InvalidLabels": "INVALID_LABELS",
      "patworks:metrics:UnknownClass": "UNKNOWN_CLASS",
      "patworks:metrics:ClassOrder": "INVALID_OPTION",
      "patworks:regression:TooManyComponents": "COMPONENTS_UNAVAILABLE",
      "patworks:modelSelection:PathScoring": "INVALID_OPTION",
      "patworks:modelSelection:DuplicateComponents": "INVALID_OPTION",
      "patworks:modelSelection:InvalidSplits": "INVALID_SPLIT",
      "patworks:modelSelection:NoSuccessfulCandidates": "CV_FAILED",
      "patworks:metrics:TooManyClasses": "TOO_MANY_CLASSES",
      "patworks:classification:TooManyClasses": "TOO_MANY_CLASSES",
    }[typed.details?.id] ?? typed.code;
  if (/patworks:preprocessing:/.test(typed.details?.id ?? "")) return typed;
  return new PatworksError(code, typed.message, typed.details);
}

/** The dataset's labels, or NO_CLASSES. */
function requireClasses(dataset, what) {
  if (!dataset.classes) {
    throw new PatworksError("NO_CLASSES", `${what} needs a dataset with class labels: set them with pw.datasets.withClasses(dataset, labels).${dataset.classProblem ? ` ${dataset.classProblem}` : ""}`);
  }
  checkClasses(dataset.classes, dataset.rows);
  return dataset.classes;
}

/**
 * PLS discriminant analysis (patworks.classification.PLSDA): the classes
 * coded as 0/1 indicator responses (one column per class, in sorted
 * order), fitted by PLS2 (Improved Kernel PLS, `algorithm` 1 or 2;
 * mean-centred, `scale: true` autoscales X and the indicators); each
 * class's centroid is the mean of its calibration scores, and a row is
 * assigned to the class whose centroid is nearest in plain Euclidean
 * distance over the `components` score columns (not whitened, priors
 * ignored, the first class in sorted order on ties). End a pipeline with
 * it: pw.pipeline(pw.snv(), pw.plsda({ components: 3 })).
 */
export function plsda(options = {}) {
  onlyOptions("plsda()", options, ["components", "scale", "algorithm"], ["scale"]);
  const { components, scale = false, algorithm = 1 } = options;
  if (!Number.isInteger(components) || components < 1) {
    throw new PatworksError("INVALID_OPTION", "plsda() needs a whole number of components, at least 1.");
  }
  if (algorithm !== 1 && algorithm !== 2) throw new PatworksError("INVALID_OPTION", `algorithm of plsda() must be 1 or 2; got ${shown(algorithm)}.`);
  return Object.freeze({ op: "plsda", version: 1, components, scale, algorithm });
}

// SIMCA, k-NN and discriminant analysis: see the section after this one.
const isClassifier = (step) => step?.op === "plsda" || NATIVE_CLASSIFIERS.includes(step?.op);

/** One label per row, with the class pseudo-probabilities and the scores. */
class ClassPredictions {
  constructor(fields) {
    Object.assign(this, fields);
    Object.freeze(this);
  }
}

class FittedClassifier {
  constructor(steps, model, dataset, prepared) {
    const last = steps[steps.length - 1];
    this.steps = steps;
    this.modelType = "plsda";
    this.components = last.components;
    this.classes = JSON.parse(model.classes);
    this.className = dataset.className;
    this.axis = dataset.axis.slice();
    this.axisUnit = dataset.axisUnit;
    this.trainIds = dataset.ids.slice();
    // Centroids and scores are in the score space of the preprocessed rows.
    this.centroids = Float64Array.from(model.centroids);
    this.scores = Float64Array.from(model.scores);
    this.explainedX = Float64Array.from(model.explainedX);
    this.maxStableComponents = model.maxStableComponents;
    this.warnings = [];
    if (this.maxStableComponents < this.components) {
      this.warnings.push(
        this.maxStableComponents === 0
          ? "No component could be extracted (for example a single class): every row is assigned to the nearest centroid of zero scores."
          : `Only ${this.maxStableComponents} of ${this.components} components are numerically stable; the extra score columns are zero and do not change the distances.`,
      );
    }
    this.model = model;
    this.preprocessor = prepared.handle;
    this.keptColumns = prepared.kept ?? dataset.axis.map((_, j) => j);
    this.outputAxis = prepared.axis;
    calibrationDigests.set(this, spectraDigest(dataset.X));
  }

  /**
   * Classify every row of `dataset` (on the training axis): labels, the
   * softmax of minus the centroid distances (`probabilities`, rows x
   * classes, row-major; not calibrated probabilities), the decision values
   * (minus the distances, or with two classes the distance to the first
   * class minus that to the second: one column) and the scores.
   */
  async predict(dataset) {
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (!sameAxis(dataset.axis, this.axis)) {
      throw new PatworksError("AXIS_MISMATCH", `The model was fitted on ${this.axis.length} variables; these data have ${dataset.cols}.`);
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
    const run = (f) => engineCall("PREDICT_FAILED", () => f(X, dataset.rows));
    const indices = run((x, n) => this.model.predict(x, n));
    return new ClassPredictions({
      ids: dataset.ids.slice(),
      labels: Array.from(indices, (k) => this.classes[k]),
      classes: this.classes.slice(),
      className: this.className,
      components: this.components,
      probabilities: Float64Array.from(run((x, n) => this.model.predictProba(x, n))),
      decision: Float64Array.from(run((x, n) => this.model.decisionFunction(x, n))),
      decisionColumns: this.classes.length === 2 ? 1 : this.classes.length,
      scores: Float64Array.from(run((x, n) => this.model.transform(x, n))),
    });
  }

  async diagnostics() {
    throw new PatworksError("UNSUPPORTED_MODEL", "diagnostics() of a plsda() pipeline is not ported; predict() gives the scores.");
  }

  async vip() {
    throw new PatworksError("UNSUPPORTED_MODEL", "vip() needs a pipeline ending with pls(); this one ends with plsda() (VIP of PLS-DA is not ported).");
  }

  async selectivityRatio() {
    throw new PatworksError("UNSUPPORTED_MODEL", "selectivityRatio() needs a pipeline ending with pls(); this one ends with plsda() (the selectivity ratio of PLS-DA is not ported).");
  }

  /** Release the engine's copy of the model. */
  dispose() {
    this.model?.free();
    this.preprocessor?.free();
    this.model = null;
    this.preprocessor = null;
  }
}

class ClassifierPipeline {
  constructor(steps) {
    checkModelOptions(steps[steps.length - 1]);
    refuseOrthogonalSteps(steps.slice(0, -1), `${steps[steps.length - 1]?.op}()`);
    // PLS-DA's cross-validation and searches run the engine's plain chains (no selector refitted per fold).
    if (steps[steps.length - 1]?.op === "plsda") refuseSelectorSteps(steps.slice(0, -1), "plsda()");
    for (const step of steps.slice(0, -1)) {
      if (!step || typeof step.op !== "string" || isAnyModel(step)) {
        throw new PatworksError("UNSUPPORTED_PIPELINE", "Only the last step of a pipeline may be a model; the others must be preprocessing steps.");
      }
    }
    this.steps = Object.freeze(steps.slice());
    Object.freeze(this);
  }

  /** Fit on the rows of `dataset` (its spectra and class labels). */
  fit(...args) {
    const run = async function (dataset) {
      const last = this.steps[this.steps.length - 1];
      // smoothers section: PATworks' Pipeline gives EISC and OPLEC the labels it is fitted on, and refuses text labels (patworks.internal.matrix).
      const learner = this.steps.slice(0, -1).map(supervisedSmootherOp).find((op) => op !== null);
      if (learner) {
        throw new PatworksError(
          "INVALID_STEP",
          `${learner} learns from a numeric response, and a ${last.op}() pipeline is fitted on class labels (PATworks refuses text labels as EISC's and OPLEC's response); use it in a regression pipeline${learner === "EISC" ? ", or give EISC constituentSpectra" : ""}.`,
        );
      }
      if (last.op !== "plsda") return fitNativeClassifier(this.steps, dataset);
      const classes = requireClasses(dataset, "plsda()");
      requireFinite(dataset);
      const prepared = fitPreprocessing(this.steps.slice(0, -1), dataset);
      let model;
      try {
        const limit = Math.min(dataset.rows, prepared.cols);
        if (last.components > limit) {
          throw new PatworksError(
            "COMPONENTS_UNAVAILABLE",
            `plsda() with ${last.components} components needs at least that many calibration rows and variables; these give min(${dataset.rows}, ${prepared.cols}) = ${limit}.`,
          );
        }
        model = xengine().PlsdaModel.fit(prepared.X, dataset.rows, prepared.cols, labelJSON(classes), last.components, last.scale, last.algorithm);
      } catch (error) {
        prepared.handle?.free();
        throw error instanceof PatworksError ? error : classError(error, "FIT_FAILED");
      }
      return new FittedClassifier(this.steps, model, dataset, prepared);
    };
    return viaExtras(run, this, args);
  }

  /** The steps with every parameter resolved, for a recipe. */
  describe() {
    const pre = this.steps.slice(0, -1);
    return [...(pre.length ? resolveSteps(pre) : []), { ...this.steps[this.steps.length - 1] }];
  }
}

/** A plsda() step however it was made (factory or a recipe's JSON). */
function checkModelOptions(step) {
  const { op, version, ...options } = step;
  if (version !== undefined && version !== 1) {
    throw new PatworksError("INVALID_OPTION", `This engine reads version 1 model steps; got version ${shown(version)}.`);
  }
  (NATIVE_FACTORIES[op] ?? plsda)(options);
}

const SCORINGS = ["accuracy", "balancedAccuracy", "mcc"];

/** A classification metric name as PATworks' definition reads it. */
function classScoring(name) {
  const definition = metricDefinition(name === "auto" ? "balancedAccuracy" : name);
  if (definition.task !== "classification") {
    throw new PatworksError("INVALID_OPTION", `scoring must be a classification metric (accuracy, balancedAccuracy or mcc); got "${name}". (patworks:modelSelection:PathScoring)`);
  }
  return definition.name;
}

/** Fold ids of `dataset` for resolved split options (as crossValidate). */
function classFolds(dataset, split, names) {
  return split.method === "groups"
    ? Uint32Array.from(dataset.groups, (group) => names.indexOf(group))
    : engineCall("INVALID_SPLIT", () => engine.makeFoldIds(dataset.rows, split.method, split.folds, split.blockSize, split.seed));
}

/** The groups-across-folds warning of crossValidate, for these fold ids. */
function groupWarnings(dataset, split, foldIds, names) {
  if (!names.length || split.method === "groups") return [];
  const foldsOf = new Map();
  dataset.groups.forEach((group, i) => foldsOf.set(group, (foldsOf.get(group) ?? new Set()).add(foldIds[i])));
  const spread = [...foldsOf.values()].filter((folds) => folds.size > 1).length;
  return spread
    ? [`${spread} of ${names.length} groups (${dataset.groupName ?? "group"}) have rows in more than one fold, so this estimate is optimistic for new groups. Use { method: "groups" } to hold out whole groups.`]
    : [];
}

/** Run the engine's path search; `search.free()` is the caller's. */
function runClassSearch(dataset, candidates, components, foldIds, model, settings) {
  const smoother = candidates.flat().map(smootherOp).find((op) => op !== null); // smoothers section
  if (smoother) throw new PatworksError("INVALID_STEP", `PLS-DA cross-validation (crossValidate of a plsda() pipeline and the PLS-DA searches) does not take ${smoother} yet; a plsda() pipeline with it can be fitted (fit, predict), and regression pipelines with it cross-validated.`);
  const classes = requireClasses(dataset, "PLS-DA cross-validation");
  requireFinite(dataset);
  for (const steps of candidates) checkFlat(steps, dataset);
  try {
    return xengine().plsdaPathSearch(
      JSON.stringify(candidates.map((steps) => JSON.parse(engineSteps(steps)))),
      dataset.X,
      dataset.rows,
      dataset.cols,
      Float64Array.from(dataset.axis),
      labelJSON(classes),
      foldIds,
      Float64Array.from(components),
      model.scale,
      model.algorithm,
      settings.scoring,
      settings.direction ?? "auto",
      settings.aggregation ?? "pooled",
      settings.scoreTolerance ?? NaN,
      settings.weights ?? new Float64Array(0),
      settings.errorAction !== "error",
    );
  } catch (error) {
    const message = error?.message ?? String(error);
    if (/patworks:preprocessing:/.test(message)) throw preprocessError(error, dataset);
    throw classError(error, "CV_FAILED");
  }
}

/** Pooled classification metrics of out-of-fold labels against the truth. */
function classMetric(truth, predicted, metric, weights) {
  try {
    return JSON.parse(engine.classificationMetric(labelJSON(truth), labelJSON(predicted), metric, weights ?? new Float64Array(0), ""));
  } catch (error) {
    throw classError(error, "EVALUATE_FAILED");
  }
}

/**
 * crossValidate for a plsda() pipeline: out-of-fold class labels with
 * 1..components components (one PLS-DA fit per fold, preprocessing that
 * learns from the data refitted in every training fold), scored on all
 * held-out rows together. options: the split options of crossValidate and
 * `scoring` ("balancedAccuracy", the default of plsdaPathSearch, or
 * "accuracy", "mcc"). Returns the resolved split, `predictions` (labels
 * with `components`), `score` (the scoring metric with `components`), the
 * curves `curve.accuracy`, `curve.balancedAccuracy`, `curve.mcc` over
 * 1..components, `scores` (the scoring metric's curve), `bestComponents`
 * (highest score, the fewest on ties) and `outOfFold` (labels per count).
 */
async function crossValidateClasses(template, dataset, options) {
  const last = template.steps[template.steps.length - 1];
  const scoring = classScoring(options.scoring ?? "balancedAccuracy");
  const names = dataset.groupNames();
  const split = resolveSplit(dataset.rows, options, names.length);
  requireClasses(dataset, "crossValidate of plsda()");
  const foldIds = classFolds(dataset, split, names);
  const components = Array.from({ length: last.components }, (_, a) => a + 1);
  const search = runClassSearch(dataset, [template.steps.slice(0, -1)], components, foldIds, last, { scoring, errorAction: "error" });
  try {
    const summary = JSON.parse(search.summary);
    const outOfFold = components.map((_, a) => Array.from(search.predictions(a), (k) => summary.classes[k]));
    // An undefined metric (MCC with a constant prediction) is NaN, as PATworks' matthewsCorrelation and evaluate() give it (the engine writes null).
    const curve = Object.fromEntries(SCORINGS.map((m) => [m, Float64Array.from(outOfFold, (labels) => classMetric(dataset.classes, labels, m).value ?? NaN)]));
    return {
      ...split,
      ...(split.method === "groups" ? { foldNames: names } : {}),
      warnings: groupWarnings(dataset, split, foldIds, names),
      numFolds: summary.numFolds,
      foldIds: Array.from(foldIds),
      scoring,
      components: last.components,
      predictions: new ClassPredictions({ ids: dataset.ids.slice(), labels: outOfFold[last.components - 1], classes: summary.classes, className: dataset.className, components: last.components }),
      score: summary.rows[last.components - 1].selectionScore ?? NaN,
      scores: Float64Array.from(summary.rows, (r) => r.selectionScore ?? NaN),
      curve,
      bestComponents: summary.bestNumComponents,
      outOfFold,
    };
  } finally {
    search.free();
  }
}

/**
 * Port of patworks.modelSelection.plsdaPathSearch: cross-validate every
 * preprocessing candidate (a list of steps; [] for none) with each count of
 * `components` using PLS-DA, rank them by the score (balanced accuracy by
 * default) and refit the best on all rows of `dataset`.
 *
 * options: the split options of crossValidate (method, folds, blockSize,
 * seed), and
 *   scoring          "balancedAccuracy" (default; "auto" too), "accuracy", "mcc"
 *   scoreTolerance   choose the fewest components whose score is within this
 *                    absolute difference of the best (default none)
 *   direction        "auto" (maximize), "maximize" or "minimize"
 *   aggregation      "pooled" (default; "auto" too): one score over all
 *                    held-out rows, or "mean-fold": the mean of fold scores
 *   weights          one nonnegative weight per row, used in scoring
 *   modelOptions     { scale, algorithm } of plsda() (not components)
 *   errorAction      "record" (default: a failing combination is recorded)
 *                    or "error"
 *   refit            fit the best pipeline on all rows (default true)
 *
 * Returns results (one row per candidate and count: candidate, components,
 * status, selectionScore, pooledScore, meanScore, foldScores, rank,
 * errorId, errorMessage), best and optimal (tolerance aside) index,
 * components and score, atUpperComponentLimit, the best row's out-of-fold
 * predictions, and bestEstimator (the refitted pipeline).
 */
export function plsdaPathSearch(...args) {
  const run = async (candidates, components, dataset, options = {}) => {
    if (options === null || typeof options !== "object" || Array.isArray(options)) throw new PatworksError("INVALID_OPTION", "plsdaPathSearch options must be an object.");
    const known = ["method", "folds", "blockSize", "seed", "scoring", "scoreTolerance", "direction", "aggregation", "weights", "modelOptions", "errorAction", "refit"];
    for (const key of Object.keys(options)) {
      if (!known.includes(key)) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of plsdaPathSearch (${known.join(", ")}).`);
    }
    if (!Array.isArray(candidates) || !candidates.length || !candidates.every(Array.isArray)) {
      throw new PatworksError("INVALID_OPTION", "candidates must be a non-empty list of step lists ([] for no preprocessing).");
    }
    for (const steps of candidates) {
      if (steps.some((s) => !s || typeof s.op !== "string" || isAnyModel(s))) {
        throw new PatworksError("INVALID_OPTION", "A candidate holds preprocessing steps only; the model is plsda() with modelOptions.");
      }
      refuseOrthogonalSteps(steps, "plsdaPathSearch");
      refuseSelectorSteps(steps, "plsdaPathSearch");
    }
    if (!Array.isArray(components) || !components.length || !components.every((c) => Number.isInteger(c) && c >= 1)) {
      throw new PatworksError("INVALID_OPTION", "components must be a non-empty list of whole numbers of at least 1.");
    }
    const { scoring = "balancedAccuracy", scoreTolerance, direction = "auto", aggregation = "auto", weights, modelOptions = {}, errorAction = "record", refit = true } = options;
    if (modelOptions && typeof modelOptions === "object" && Object.keys(modelOptions).some((k) => k.toLowerCase() === "components" || k.toLowerCase() === "numcomponents")) {
      throw new PatworksError("INVALID_OPTION", "Set component counts through components, not modelOptions. (patworks:modelSelection:PathModelOptions)");
    }
    const model = plsda({ components: 1, ...modelOptions });
    if (!["auto", "maximize", "minimize"].includes(direction)) throw new PatworksError("INVALID_OPTION", `direction must be "auto", "maximize" or "minimize"; got ${shown(direction)}.`);
    if (!["auto", "pooled", "mean-fold"].includes(aggregation)) throw new PatworksError("INVALID_OPTION", `aggregation must be "auto", "pooled" or "mean-fold"; got ${shown(aggregation)}.`);
    if (!["record", "error"].includes(errorAction)) throw new PatworksError("INVALID_OPTION", `errorAction must be "record" or "error"; got ${shown(errorAction)}.`);
    if (typeof refit !== "boolean") throw new PatworksError("INVALID_OPTION", `refit must be true or false; got ${shown(refit)}.`);
    if (scoreTolerance !== undefined && !(typeof scoreTolerance === "number" && Number.isFinite(scoreTolerance) && scoreTolerance >= 0)) {
      throw new PatworksError("INVALID_OPTION", `scoreTolerance must be a finite number of at least 0; got ${shown(scoreTolerance)}.`);
    }
    let w;
    if (weights !== undefined) {
      if (!weights || weights.length !== dataset.rows || !Array.from(weights).every((v) => typeof v === "number")) {
        throw new PatworksError("INVALID_OPTION", `weights must hold one number per row (${dataset.rows}).`);
      }
      w = Float64Array.from(weights);
    }
    const resolved = classScoring(scoring);
    const names = dataset.groupNames();
    const split = resolveSplit(dataset.rows, options, names.length);
    requireClasses(dataset, "plsdaPathSearch");
    const foldIds = classFolds(dataset, split, names);
    const search = runClassSearch(dataset, candidates, components, foldIds, model, { scoring: resolved, direction, aggregation, scoreTolerance, weights: w, errorAction });
    let summary;
    let bestLabels;
    try {
      summary = JSON.parse(search.summary);
      bestLabels = Array.from(search.predictions(summary.bestIndex), (k) => summary.classes[k]);
    } finally {
      search.free();
    }
    const results = summary.rows.map((r) => ({
      candidate: r.candidate,
      components: r.numComponents,
      status: r.passed ? "passed" : "failed",
      selectionScore: r.selectionScore ?? NaN,
      pooledScore: r.pooledScore ?? NaN,
      meanScore: r.meanScore ?? NaN,
      foldScores: Float64Array.from(r.foldScores, (v) => v ?? NaN),
      rank: r.rank,
      errorId: r.errorId,
      errorMessage: r.errorMessage,
    }));
    const best = results[summary.bestIndex];
    const bestSteps = candidates[best.candidate];
    const bestEstimator = refit ? await pipeline(...bestSteps, plsda({ ...modelOptions, components: best.components })).fit(dataset) : null;
    return {
      ...split,
      ...(split.method === "groups" ? { foldNames: names } : {}),
      warnings: groupWarnings(dataset, split, foldIds, names),
      numFolds: summary.numFolds,
      foldIds: Array.from(foldIds),
      scoring: summary.scoring,
      direction: summary.direction,
      aggregation: summary.aggregation,
      scoreTolerance: summary.scoreTolerance,
      classes: summary.classes,
      results,
      bestIndex: summary.bestIndex,
      bestCandidate: best.candidate,
      bestSteps,
      bestComponents: summary.bestNumComponents,
      bestScore: summary.bestScore,
      optimalIndex: summary.optimalIndex,
      optimalComponents: summary.optimalNumComponents,
      optimalScore: summary.optimalScore,
      atUpperComponentLimit: summary.atUpperComponentLimit,
      optimalAtUpperComponentLimit: summary.optimalAtUpperComponentLimit,
      bestPredictions: new ClassPredictions({ ids: dataset.ids.slice(), labels: bestLabels, classes: summary.classes, className: dataset.className, components: best.components }),
      bestEstimator,
    };
  };
  return viaExtras(run, this, args);
}

/** Weights and class order of the metric functions, checked. */
function metricOptions(options, count, name) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new PatworksError("INVALID_OPTION", `${name} options must be an object.`);
  const { weights, classOrder } = options;
  let w = new Float64Array(0);
  if (weights !== undefined) {
    if (!weights || weights.length !== count || !Array.from(weights).every((v) => typeof v === "number")) {
      throw new PatworksError("INVALID_OPTION", `weights must hold one number per sample (${count}).`);
    }
    w = Float64Array.from(weights);
  }
  return { w, order: classOrder === undefined || classOrder === null ? "" : labelJSON(classOrder) };
}

/** A list of labels from a list, a typed array or a dataset (its classes). */
function classLabelList(value, name) {
  if (value instanceof Dataset) return requireClasses(value, name);
  if (!value || typeof value.length !== "number" || typeof value === "string") throw new PatworksError("INVALID_LABELS", `${name} must be a list of labels.`);
  const list = Array.from(value);
  if (list.some((v) => typeof v === "string" && !wellFormed(v))) {
    throw new PatworksError("INVALID_LABELS", `${name} contains text that is not well-formed (a lone surrogate), which would merge with other labels.`);
  }
  return list;
}

/**
 * patworks.metrics.evaluate for a classification metric, with the details
 * of accuracy / balancedAccuracy / matthewsCorrelation: { name, direction,
 * value, confusionMatrix (true classes in rows), classOrder, classRecall,
 * classMcc (each class against the rest), sampleCount, positiveWeightCount,
 * totalWeight }. truth and predicted are lists of labels (numbers or
 * strings, the same kind). options: metric ("accuracy" default,
 * "balancedAccuracy", "mcc"), weights, classOrder. A recall without members
 * and an undefined MCC are NaN.
 */
export function classificationScore(truth, predicted, options = {}) {
  requireEngine();
  const t = classLabelList(truth, "truth");
  const p = classLabelList(predicted, "predicted");
  const { metric = "accuracy" } = options ?? {};
  const { w, order } = metricOptions(options, t.length, "classificationScore");
  let out;
  try {
    out = JSON.parse(engine.classificationMetric(labelJSON(t), labelJSON(p), String(metric), w, order));
  } catch (error) {
    throw classError(error, "EVALUATE_FAILED");
  }
  const nan = (v) => v ?? NaN;
  return {
    ...out,
    value: nan(out.value),
    classRecall: out.classRecall.map(nan),
    classMcc: out.classMcc.map(nan),
  };
}

/** Share of samples assigned to their true class (patworks.metrics.accuracy). */
export const accuracy = (truth, predicted, options = {}) => classificationScore(truth, predicted, { ...options, metric: "accuracy" }).value;
/** Mean recall over the classes with members (patworks.metrics.balancedAccuracy). */
export const balancedAccuracy = (truth, predicted, options = {}) => classificationScore(truth, predicted, { ...options, metric: "balancedAccuracy" }).value;
/** Matthews correlation, Gorodkin's R_K for several classes; NaN when undefined (patworks.metrics.matthewsCorrelation). */
export const matthewsCorrelation = (truth, predicted, options = {}) => classificationScore(truth, predicted, { ...options, metric: "mcc" }).value;

/** Counts (or summed weights) of predicted against true classes: { counts (rows: true), classes } (patworks.metrics.confusionMatrix). */
export function confusionMatrix(truth, predicted, options = {}) {
  const s = classificationScore(truth, predicted, { ...options, metric: "accuracy" });
  return { counts: s.confusionMatrix, classes: s.classOrder };
}

/** Predictions with "not assigned" (null, undefined, NaN, "") written as the engine reads it: "" among text, null among numbers. */
function notAssigned(labels) {
  const missing = (v) => v === null || v === undefined || (typeof v === "number" && Number.isNaN(v)) || v === "";
  const text = labels.some((v) => typeof v === "string" && v !== "");
  return labels.map((v) => (missing(v) ? (text ? "" : null) : v));
}

/**
 * patworks.metrics.classificationReport: per class support, assigned, TP,
 * FN, FP, TN, sensitivity, specificity, precision, F1 and one-vs-rest MCC,
 * and the accuracy, balanced accuracy, macro F1 and MCC. `predicted` is a
 * list of labels ("", null or NaN: not assigned) or, with `classes`, a
 * membership matrix (one list of true/false per sample, one entry per
 * class). Labels are compared as text, as PATworks does (numbers as
 * MATLAB's string() writes them); classes come back as strings.
 */
export function classificationReport(truth, predicted, options = {}) {
  requireEngine();
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new PatworksError("INVALID_OPTION", "classificationReport options must be an object.");
  const t = classLabelList(truth, "truth");
  const p = Array.isArray(predicted) ? predicted : classLabelList(predicted, "predicted");
  const membership = p.length > 0 && p.every((row) => Array.isArray(row));
  const classes = options.classes === undefined || options.classes === null ? "" : labelJSON(options.classes);
  if (membership) {
    const k = options.classes?.length ?? p[0].length;
    if (p.some((row) => row.length !== k)) {
      throw new PatworksError("INVALID_LABELS", `MEMBERSHIP must be ${p.length}-by-${k}: one row per sample and one entry per class in classes. (patworks:metrics:InvalidLabels)`, { id: "patworks:metrics:InvalidLabels" });
    }
  }
  let out;
  try {
    out = membership
      ? engine.classificationReport(labelJSON(t), "[]", classes, Uint8Array.from(p.flat(), (v) => (v ? 1 : 0)), p[0].length)
      : engine.classificationReport(labelJSON(t), labelJSON(notAssigned(p)), classes, new Uint8Array(0), 0);
  } catch (error) {
    throw classError(error, "EVALUATE_FAILED");
  }
  const report = JSON.parse(out);
  const nan = (v) => v ?? NaN;
  for (const row of report.perClass) for (const key of Object.keys(row)) if (key !== "class") row[key] = nan(row[key]);
  for (const key of ["accuracy", "balancedAccuracy", "macroF1", "mcc"]) report[key] = nan(report[key]);
  return report;
}

/**
 * evaluate() for class predictions (of a classifier pipeline): the labels of
 * `predictions` against dataset.classes, matched by row id. Returns n,
 * accuracy, balancedAccuracy, mcc, the confusion matrix (counts, true
 * classes in rows) with its classes, classRecall, classMcc, the
 * classification report and one row per prediction { id, reference,
 * predicted, correct }. options: weights (one per prediction, in
 * predictions.ids order: every metric but the report is weighted),
 * classOrder. A label null (or "", NaN) is "not assigned" (a strict SIMCA
 * prediction): the metrics then compare the labels as text with "" as one
 * more class, as PATworks scores SIMCA's string labels, and `notAssigned`
 * counts them; predictions with a SIMCA `membership` also get
 * `membershipReport` (every class model judged on its own).
 */
async function evaluateClasses(dataset, predictions, options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) throw new PatworksError("INVALID_OPTION", "evaluate options must be an object.");
  if (options.by !== undefined) throw new PatworksError("INVALID_OPTION", "Scoring by group is for numeric predictions; class predictions are scored as a whole.");
  if (!Array.isArray(predictions.ids) || !predictions.labels || typeof predictions.labels.length !== "number" || predictions.labels.length !== predictions.ids.length) {
    throw new PatworksError("INVALID_OPTION", "Class predictions need ids and one label per id ({ ids, labels }, as predict() returns them).");
  }
  if (!predictions.ids.length) throw new PatworksError("EMPTY", "There are no predictions to score.");
  requireEngine();
  const classes = requireClasses(dataset, "Scoring class predictions");
  const position = new Map(dataset.ids.map((id, i) => [id, i]));
  const truth = predictions.ids.map((id) => {
    if (!position.has(id)) throw new PatworksError("UNKNOWN_ID", `Prediction for "${id}" has no reference row.`);
    return classes[position.get(id)];
  });
  const labels = Array.from(predictions.labels);
  const weightKeys = Object.keys(options).filter((key) => ["weights", "sampleweights"].includes(key.toLowerCase()) && options[key] !== undefined);
  if (weightKeys.length > 1) throw new PatworksError("INVALID_OPTION", `Give the weights once, not as ${weightKeys.join(" and ")}.`);
  const weights = weightKeys.length ? options[weightKeys[0]] : undefined;
  // Not assigned (a strict SIMCA label): scored as PATworks scores SIMCA's
  // string labels, every label as text and "" one more (always wrong) class.
  const unassigned = labels.filter(isUnassigned).length;
  const [t, p, order] = unassigned ? unassignedAsText(truth, labels, options.classOrder) : [truth, labels, options.classOrder];
  const scored = Object.fromEntries(
    SCORINGS.map((metric) => [metric, classificationScore(t, p, { metric, weights, classOrder: order })]),
  );
  const details = scored.accuracy;
  const membership = Array.isArray(predictions.membership) && Array.isArray(predictions.classes) && predictions.membership.length === labels.length;
  return {
    n: truth.length,
    ...(unassigned || membership ? { notAssigned: unassigned } : {}),
    accuracy: details.value,
    balancedAccuracy: scored.balancedAccuracy.value,
    mcc: scored.mcc.value,
    classes: details.classOrder,
    confusion: details.confusionMatrix,
    classRecall: details.classRecall,
    classMcc: details.classMcc,
    ...(weights !== undefined ? { totalWeight: details.totalWeight, positiveWeightCount: details.positiveWeightCount } : {}),
    report: classificationReport(truth, labels),
    // SIMCA: every class model judged on its own (sensitivity = acceptance by the own class).
    ...(membership ? { membershipReport: classificationReport(truth, predictions.membership, { classes: predictions.classes }) } : {}),
    rows: predictions.ids.map((id, k) => ({ id, reference: truth[k], predicted: labels[k], correct: truth[k] === labels[k] })),
  };
}

// ------------------------------------------------------------------ classification: SIMCA, k-NN, discriminant analysis
//
// patworks.classification.SIMCA, KNN and DiscriminantAnalysis, and
// patworks.regression.KNN (Rust: patworks_core::{simca, knn, discriminant};
// bindings: crates/patworks-wasm/src/classifiers.rs, in the extras module).
//
// The three classifiers end a pipeline as plsda() does, fit the class labels
// of dataset.classes, and their predictions are scored by evaluate() and
// the classification metrics above; crossValidate refits the whole pipeline
// (preprocessing that learns included) in every training fold, as PATworks'
// crossValidate does, and scores the held-out rows together (accuracy by
// default, PATworks' default for classifiers). knnRegression() ends a
// regression pipeline of its own kind: predictions, crossValidate and
// evaluate as for pls(), but no coefficients, diagnostics or VIP.
//
// SIMCA can accept a row into no class or into several: its predictions
// keep the membership of every row in every class model, and the strict
// label is null when not exactly one class accepts (PATworks writes ""),
// which evaluate() and the metrics count as wrong.

const NATIVE_CLASSIFIERS = ["simca", "knn", "discriminantAnalysis"];
/** Any model step, regression or classification. */
const isAnyModel = (step) => isModel(step) || isClassifier(step) || isMixtureModel(step) || step?.op === "knnRegression" || isRegressorStep(step);

const SIMCA_RULES = ["both", "q", "t2", "combined"];
const SIMCA_PREDICTION_RULES = ["strict", "mostprobable"];
const KNN_DISTANCES = ["euclidean", "cosine", "mahalanobis"];
const KNN_WEIGHTS = ["equal", "inverse", "squaredinverse"];
const DA_TYPES = ["linear", "quadratic"];

function optionOf(name, key, value, allowed) {
  if (!allowed.includes(value)) throw new PatworksError("INVALID_OPTION", `${key} of ${name} must be ${allowed.map((v) => `"${v}"`).join(", ")}; got ${shown(value)}.`);
  return value;
}

function fromZeroToOne(name, key, value) {
  if (typeof value !== "number" || !(value >= 0 && value <= 1)) {
    throw new PatworksError("INVALID_OPTION", `${key} of ${name} must be a number from 0 to 1; got ${shown(value)}.`);
  }
  return value;
}

/**
 * SIMCA (patworks.classification.SIMCA): one PCA per class (centred, or
 * with `scale: true` autoscaled within the class) with limits on its Q
 * residual (Jackson–Mudholkar) and Hotelling T² (F quantile) at
 * `confidence`. A row is accepted by every class whose limits it meets
 * under `rule`: "both" (default), "q", "t2" or "combined"
 * (hypot(Q/Qlim, T²/T²lim) <= √2), so it can fit one class, several or
 * none. `predictionRule`: "strict" (default; the label is the one
 * accepting class, null when none or several accept) or "mostprobable"
 * (always the nearest class, the smallest hypot of the reduced distances).
 * `components`: one count (default 2) or one per class in sorted order;
 * each is capped at the class's rank, its rows - 2 and the variables - 1.
 * Every class needs at least three calibration rows.
 */
export function simca(options = {}) {
  onlyOptions("simca()", options, ["components", "scale", "confidence", "rule", "predictionRule"], ["scale"]);
  const { components = 2, scale = false, confidence = 0.95, rule = "both", predictionRule = "strict" } = options;
  const counts = Array.isArray(components) ? components : [components];
  if (!counts.length || !counts.every((c) => Number.isInteger(c) && c >= 1)) {
    throw new PatworksError("INVALID_OPTION", `components of simca() must be a whole number of at least 1, or a list of them (one per class); got ${shown(components)}.`);
  }
  if (typeof confidence !== "number" || !(confidence > 0 && confidence < 1)) {
    throw new PatworksError("INVALID_OPTION", `confidence of simca() must be a number between 0 and 1 (exclusive); got ${shown(confidence)}.`);
  }
  optionOf("simca()", "rule", rule, SIMCA_RULES);
  optionOf("simca()", "predictionRule", predictionRule, SIMCA_PREDICTION_RULES);
  return Object.freeze({ op: "simca", version: 1, components: Array.isArray(components) ? Object.freeze(components.slice()) : components, scale, confidence, rule, predictionRule });
}

function knnOptions(name, options) {
  onlyOptions(name, options, ["neighbors", "distance", "distanceWeight", "scale", "regularization"], ["scale"]);
  const { neighbors = 5, distance = "euclidean", distanceWeight = "equal", scale = false, regularization = 0 } = options;
  if (!Number.isInteger(neighbors) || neighbors < 1) throw new PatworksError("INVALID_OPTION", `neighbors of ${name} must be a whole number of at least 1; got ${shown(neighbors)}.`);
  optionOf(name, "distance", distance, KNN_DISTANCES);
  optionOf(name, "distanceWeight", distanceWeight, KNN_WEIGHTS);
  fromZeroToOne(name, "regularization", regularization);
  return { neighbors, distance, distanceWeight, scale, regularization };
}

/**
 * k nearest neighbours (patworks.classification.KNN): the class most
 * common (or most heavily weighted) among the `neighbors` (default 5)
 * nearest calibration rows. `distance`: "euclidean" (default), "cosine" (1 -
 * cosine similarity) or "mahalanobis" (the calibration covariance, shrunk
 * towards trace/p·I by `regularization`, raised along 1e-10, 1e-8, …, 1
 * until well conditioned); `distanceWeight`: "equal" (default), "inverse"
 * (1/d) or "squaredinverse" (1/d²; a neighbour at distance 0 takes all the
 * weight); `scale: true` divides every variable by its calibration SD
 * first. Neighbours at equal distance keep calibration-row order; tied
 * votes go to the class with the nearest neighbour. `probabilities` are the
 * weighted vote shares.
 */
export function knn(options = {}) {
  return Object.freeze({ op: "knn", version: 1, ...knnOptions("knn()", options) });
}

/**
 * k-NN regression (patworks.regression.KNN): the (weighted) mean response
 * of the nearest calibration rows, with the options of knn(). Ends a
 * regression pipeline: pw.pipeline(pw.snv(), pw.knnRegression({ neighbors: 3 })).
 */
export function knnRegression(options = {}) {
  return Object.freeze({ op: "knnRegression", version: 1, ...knnOptions("knnRegression()", options) });
}

/**
 * Discriminant analysis (patworks.classification.DiscriminantAnalysis):
 * every class a normal distribution, with the pooled covariance for `type`
 * "linear" (default, LDA) or its own for "quadratic" (QDA), blended with the
 * pooled one by `pooling` (quadratic only; 1 is LDA) and shrunk towards
 * trace/p·I by `regularization` (Friedman's RDA; raised along 1e-10, …, 1
 * when a covariance is singular). `priors`: "empirical" (default, class
 * shares), "uniform" or one positive number per class in sorted order.
 * Predicts the largest posterior; `probabilities` are the posteriors and
 * `decision` the log posterior up to a common constant. Needs two classes.
 */
export function discriminantAnalysis(options = {}) {
  onlyOptions("discriminantAnalysis()", options, ["type", "pooling", "regularization", "priors"]);
  const { type = "linear", pooling = 0, regularization = 0 } = options;
  const priors = ArrayBuffer.isView(options.priors) ? Array.from(options.priors) : (options.priors ?? "empirical");
  optionOf("discriminantAnalysis()", "type", type, DA_TYPES);
  fromZeroToOne("discriminantAnalysis()", "pooling", pooling);
  fromZeroToOne("discriminantAnalysis()", "regularization", regularization);
  const list = Array.isArray(priors) && priors.length && priors.every((v) => typeof v === "number" && Number.isFinite(v) && v > 0);
  if (!(priors === "empirical" || priors === "uniform" || list)) {
    throw new PatworksError("INVALID_OPTION", `priors of discriminantAnalysis() must be "empirical", "uniform" or positive numbers, one per class; got ${shown(priors)}. (patworks:classification:Priors)`, { id: "patworks:classification:Priors" });
  }
  return Object.freeze({ op: "discriminantAnalysis", version: 1, type, pooling, regularization, priors: list ? Object.freeze(priors.slice()) : priors });
}

const NATIVE_FACTORIES = { simca, knn, discriminantAnalysis };

/** An engine error of these models, typed by its PATworks identifier. */
function nativeError(error, fallback) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  const code = {
    "patworks:classification:ClassSamples": "TOO_FEW_SAMPLES",
    "patworks:regression:TooFewSamples": "TOO_FEW_SAMPLES",
    "patworks:classification:Classes": "TOO_FEW_CLASSES",
    "patworks:classification:Components": "INVALID_OPTION",
    "patworks:classification:Priors": "INVALID_OPTION",
    "patworks:classification:NumericalRange": "NUMERICAL_RANGE",
    "patworks:estimator:FeatureMismatch": "AXIS_MISMATCH",
    "MATLAB:validators:mustBeFinite": "NON_FINITE",
  }[id];
  return code ? new PatworksError(code, message, { id }) : classError(error, fallback);
}

/** A label "not assigned": null, undefined, "" or NaN. */
const isUnassigned = (v) => v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));
const labelText = (v) => (typeof v === "number" ? matlabNumberLabel(v) : String(v));

/** Truth, predictions (not assigned as "") and a class order as text. */
function unassignedAsText(truth, labels, classOrder) {
  const order = classOrder === undefined || classOrder === null ? undefined : [...Array.from(classOrder, labelText).filter((v) => v !== ""), ""];
  return [truth.map(labelText), labels.map((v) => (isUnassigned(v) ? "" : labelText(v))), order];
}

/** The spectra of `dataset` through the fitted preprocessing of a model. */
function preparedRows(fitted, dataset) {
  if (!fitted.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
  if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "Pass a dataset (pw.datasets.load, fromCSV, new pw.Dataset(...)).");
  if (!sameAxis(dataset.axis, fitted.axis)) {
    throw new PatworksError("AXIS_MISMATCH", `The model was fitted on ${fitted.axis.length} variables; these data have ${dataset.cols}.`);
  }
  requireFinite(dataset);
  if (!fitted.preprocessor) return dataset.X;
  checkFlat(fitted.steps.slice(0, -1), dataset);
  try {
    return fitted.preprocessor.transform(dataset.X, dataset.rows);
  } catch (error) {
    throw preprocessError(error, dataset);
  }
}

/** Rows x columns of a flat row-major array, as lists. */
const rowLists = (flat, rows, map = (v) => v) => Array.from({ length: rows }, (_, i) => Array.from(flat.subarray(i * (flat.length / rows), (i + 1) * (flat.length / rows)), map));

/** Fit a simca(), knn() or discriminantAnalysis() pipeline (ClassifierPipeline.fit). */
function fitNativeClassifier(steps, dataset) {
  const last = steps[steps.length - 1];
  const classes = requireClasses(dataset, `${last.op}()`);
  requireFinite(dataset);
  const prepared = fitPreprocessing(steps.slice(0, -1), dataset);
  let model;
  try {
    const [X, n, p, labels] = [prepared.X, dataset.rows, prepared.cols, labelJSON(classes)];
    if (last.op === "simca") {
      model = xengine().SimcaModel.fit(X, n, p, labels, Float64Array.from([last.components].flat()), last.scale, last.confidence, last.rule);
    } else if (last.op === "knn") {
      model = xengine().KnnModel.fit(X, n, p, labels, last.neighbors, last.distance, last.distanceWeight, last.scale, last.regularization);
    } else {
      model = xengine().DiscriminantModel.fit(X, n, p, labels, last.type, last.pooling, last.regularization, JSON.stringify(last.priors));
    }
  } catch (error) {
    prepared.handle?.free();
    throw nativeError(error, "FIT_FAILED");
  }
  return new FittedNativeClassifier(steps, model, dataset, prepared);
}

/** A fitted simca(), knn() or discriminantAnalysis() pipeline. */
class FittedNativeClassifier {
  constructor(steps, model, dataset, prepared) {
    calibrationDigests.set(this, spectraDigest(dataset.X)); // normalizationReport's fitOn check
    const last = steps[steps.length - 1];
    this.steps = steps;
    this.modelType = last.op;
    this.classes = JSON.parse(model.classes);
    this.className = dataset.className;
    this.axis = dataset.axis.slice();
    this.axisUnit = dataset.axisUnit;
    this.trainIds = dataset.ids.slice();
    this.warnings = [];
    const n = dataset.rows;
    const p = prepared.cols;
    if (last.op === "simca") {
      // PATworks' ClassModels, one per class in sorted order.
      this.classModels = JSON.parse(model.models).map((m, k) => ({
        class: this.classes[k],
        numComponents: m.numComponents,
        requestedComponents: m.requestedComponents,
        numericalRank: m.numericalRank,
        numSamples: m.numSamples,
        qLimit: m.qLimit,
        t2Limit: m.t2Limit,
        qLimitMethod: m.qLimitMethod,
        mean: Float64Array.from(m.mean),
        scale: Float64Array.from(m.scale),
        eigenvalues: Float64Array.from(m.eigenvalues),
        loadings: Float64Array.from(m.loadings),
        xScores: Float64Array.from(m.xScores),
        trainingQ: Float64Array.from(m.trainingQ),
      }));
      this.numComponentsFitted = this.classModels.map((m) => m.numComponents);
      for (const m of this.classModels) {
        if (m.numComponents < m.requestedComponents) {
          this.warnings.push(`Class ${shown(m.class)}: ${m.numComponents} of ${m.requestedComponents} components (capped by its rank ${m.numericalRank}, its ${m.numSamples} rows - 2 and the ${p} variables - 1).`);
        }
      }
    } else if (last.op === "knn") {
      this.numNeighbors = Math.min(last.neighbors, n);
      this.appliedRegularization = model.appliedRegularization;
      if (last.neighbors > n) this.warnings.push(`${last.neighbors} neighbours asked for, ${n} calibration rows: every row votes.`);
      if (last.distance === "mahalanobis" && this.appliedRegularization > last.regularization) {
        this.warnings.push(`The covariance of the ${n} calibration rows is singular or ill conditioned: it was shrunk with regularization ${this.appliedRegularization} (asked ${last.regularization}). Prefer fewer variables (PCA or PLS scores).`);
      }
    } else {
      this.priors = Float64Array.from(model.priors);
      this.means = Float64Array.from(model.means);
      this.appliedRegularization = Float64Array.from(model.appliedRegularization);
      this.logDeterminants = Float64Array.from(model.logDeterminants);
      const coefficients = model.coefficients;
      this.coefficients = coefficients.length ? Float64Array.from(coefficients) : null;
      this.constants = coefficients.length ? Float64Array.from(model.constants) : null;
      const raised = this.classes.filter((_, k) => this.appliedRegularization[k] > last.regularization);
      if (raised.length) {
        this.warnings.push(`Singular or ill-conditioned covariance (${p} variables, ${n} rows) for ${raised.map(shown).join(", ")}: shrunk with regularization up to ${Math.max(...this.appliedRegularization)} (asked ${last.regularization}). Prefer fewer variables (PCA or PLS scores).`);
      }
    }
    this.model = model;
    this.preprocessor = prepared.handle;
    this.keptColumns = prepared.kept ?? dataset.axis.map((_, j) => j);
    this.outputAxis = prepared.axis;
  }

  /** SIMCA's distances, limits and membership of the rows of X. */
  #simca(X, rows) {
    const out = engineCall("PREDICT_FAILED", () => this.model.diagnostics(X, rows));
    try {
      const membership = rowLists(out.membership, rows, (v) => v === 1);
      const accepted = membership.map((row) => row.filter(Boolean).length);
      const strict = Array.from(out.strict, (k) => (k < 0 ? null : this.classes[k]));
      const nearest = Array.from(out.nearest, (k) => this.classes[k]);
      return {
        strict,
        nearest,
        membership,
        rejected: accepted.map((c) => c === 0),
        ambiguous: accepted.map((c) => c > 1),
        q: Float64Array.from(out.q),
        t2: Float64Array.from(out.t2),
        reducedQ: Float64Array.from(out.reducedQ),
        reducedT2: Float64Array.from(out.reducedT2),
        qLimits: Float64Array.from(out.qLimits),
        t2Limits: Float64Array.from(out.t2Limits),
        rule: this.steps[this.steps.length - 1].rule,
        confidence: this.steps[this.steps.length - 1].confidence,
      };
    } finally {
      out.free();
    }
  }

  /**
   * Classify every row of `dataset` (on the training axis). Every model:
   * ids, labels, classes, className, model. simca(): the labels of its
   * predictionRule (strict: null when no class or several accept),
   * `strict` and `nearest` labels, `membership` (one list of true/false per
   * row, one entry per class: pw.classificationReport(truth, membership, {
   * classes }) judges every class model), `rejected`, `ambiguous`, `q`,
   * `t2`, `reducedQ`, `reducedT2` (rows x classes, row-major), `qLimits`,
   * `t2Limits`. knn(): `probabilities` (vote shares). discriminantAnalysis():
   * `probabilities` (posteriors), `decision` (log posterior up to a
   * constant) and `squaredMahalanobis` (to every class mean), rows x
   * classes, row-major.
   */
  async predict(dataset) {
    const X = preparedRows(this, dataset);
    const n = dataset.rows;
    const base = { ids: dataset.ids.slice(), classes: this.classes.slice(), className: this.className, model: this.modelType };
    const run = (f) => engineCall("PREDICT_FAILED", () => f(X, n));
    if (this.modelType === "simca") {
      const s = this.#simca(X, n);
      const rule = this.steps[this.steps.length - 1].predictionRule;
      return new ClassPredictions({ ...base, labels: rule === "strict" ? s.strict.slice() : s.nearest.slice(), predictionRule: rule, ...s });
    }
    // One engine pass: one neighbour search, or one set of discriminants.
    const out = run((x, rows) => this.model.classify(x, rows));
    try {
      const labels = Array.from(out.labels, (k) => this.classes[k]);
      const probabilities = Float64Array.from(out.probabilities);
      if (this.modelType === "knn") return new ClassPredictions({ ...base, labels, probabilities });
      return new ClassPredictions({
        ...base,
        labels,
        probabilities,
        decision: Float64Array.from(out.decision),
        decisionColumns: this.classes.length,
        squaredMahalanobis: Float64Array.from(out.distances),
      });
    } finally {
      out.free();
    }
  }

  /**
   * simca() / discriminantAnalysis() diagnostics of the rows of `dataset`
   * (PATworks' diagnostics): for SIMCA the membership, distances and
   * limits of predict(); for discriminant analysis the posteriors, the
   * squared Mahalanobis distances and the scores. Without a dataset, the
   * calibration rows are not kept: pass them.
   */
  async diagnostics(dataset) {
    if (this.modelType === "knn") throw new PatworksError("UNSUPPORTED_MODEL", "diagnostics() of a knn() pipeline: use neighbors(dataset) for the nearest calibration rows.");
    if (!dataset) throw new PatworksError("INVALID_OPTION", "diagnostics() needs the rows to diagnose (a dataset).");
    const p = await this.predict(dataset);
    if (this.modelType === "simca") {
      const { ids, classes, membership, rejected, ambiguous, q, t2, reducedQ, reducedT2, qLimits, t2Limits, nearest, strict, rule, confidence } = p;
      return { ids, classes, membership, rejected, ambiguous, q, t2, reducedQ, reducedT2, qLimits, t2Limits, nearest, strict, rule, confidence };
    }
    return { ids: p.ids, classes: p.classes, labels: p.labels, posteriors: p.probabilities, squaredMahalanobis: p.squaredMahalanobis, scores: p.decision };
  }

  /**
   * knn(): the nearest calibration rows of every row of `dataset` (PATworks'
   * findNeighbors): `neighbors` (calibration ids, nearest first), `index`
   * (0-based calibration rows) and `distance` (rows x k, row-major), `k`.
   */
  async neighbors(dataset) {
    if (this.modelType !== "knn") throw new PatworksError("UNSUPPORTED_MODEL", `neighbors() needs a pipeline ending with knn(); this one ends with ${this.modelType}().`);
    return neighborsOf(this, dataset);
  }

  async vip() {
    throw new PatworksError("UNSUPPORTED_MODEL", `vip() needs a pipeline ending with pls(); this one ends with ${this.modelType}().`);
  }

  async selectivityRatio() {
    throw new PatworksError("UNSUPPORTED_MODEL", `selectivityRatio() needs a pipeline ending with pls(); this one ends with ${this.modelType}().`);
  }

  /** Release the engine's copy of the model. */
  dispose() {
    this.model?.free();
    this.preprocessor?.free();
    this.model = null;
    this.preprocessor = null;
  }
}

/** findNeighbors of a fitted knn() or knnRegression() pipeline. */
function neighborsOf(fitted, dataset) {
  const X = preparedRows(fitted, dataset);
  const out = engineCall("PREDICT_FAILED", () => fitted.model.findNeighbors(X, dataset.rows));
  try {
    const index = Uint32Array.from(out.index);
    const k = out.k;
    return {
      ids: dataset.ids.slice(),
      k,
      neighbors: Array.from({ length: dataset.rows }, (_, i) => Array.from(index.subarray(i * k, (i + 1) * k), (j) => fitted.trainIds[j])),
      index,
      distance: Float64Array.from(out.distance),
    };
  } finally {
    out.free();
  }
}

/** How an error message names the training rows of fold `k` (ids quoted when not plain words). */
function foldWhat(dataset, split, foldIds, names, k) {
  const held = dataset.ids.filter((_, i) => foldIds[i] === k).map((id) => (/^[\w.-]+$/.test(id) ? id : JSON.stringify(id)));
  const numFolds = Math.max(...foldIds) + 1;
  return split.method === "groups"
    ? `without ${dataset.groupName ?? "group"} "${names[k]}"`
    : held.length === 1
      ? `without ${held[0]}`
      : `of fold ${k + 1} of ${numFolds} (without ${held.slice(0, 3).join(", ")}${held.length > 3 ? `, … ${held.length} rows` : ""})`;
}

/**
 * Fit `template` on every training fold and predict the held-out rows:
 * `onFold(predictions, testPositions)` per fold. Errors name the fold.
 */
async function refitFolds(template, dataset, split, foldIds, names, onFold) {
  const numFolds = Math.max(...foldIds) + 1;
  for (let k = 0; k < numFolds; k++) {
    const test = [];
    const train = [];
    foldIds.forEach((f, i) => (f === k ? test : train).push(i));
    if (!test.length) continue;
    let fitted;
    try {
      fitted = await template.fit(dataset.take(train));
      onFold(await fitted.predict(dataset.take(test)), test);
    } catch (error) {
      if (!(error instanceof PatworksError)) throw error;
      throw new PatworksError(error.code, `Training rows ${foldWhat(dataset, split, foldIds, names, k)}: ${error.message}`, error.details);
    } finally {
      fitted?.dispose();
    }
  }
}

/** Accuracy, balanced accuracy and MCC of labels that may be "not assigned". */
function nativeScores(truth, labels) {
  const [t, p] = labels.some(isUnassigned) ? unassignedAsText(truth, labels) : [truth, labels];
  return Object.fromEntries(SCORINGS.map((m) => [m, classMetric(t, p, m).value ?? NaN]));
}

/**
 * crossValidate for a simca(), knn() or discriminantAnalysis() pipeline,
 * as PATworks' crossValidate: the whole pipeline refitted on the training
 * rows of every fold, the held-out rows predicted. options: the split
 * options of crossValidate and `scoring` ("accuracy", PATworks' default for
 * classifiers; "balancedAccuracy", "mcc"). Returns the resolved split,
 * `predictions` (out-of-fold labels; for SIMCA also strict, nearest,
 * membership, rejected and ambiguous, in the classes of all rows), `score`
 * (pooled over all held-out rows), `foldScores` and `meanScore`, and
 * `metrics` (pooled accuracy, balancedAccuracy, mcc), and `scoring` (the
 * metric of `score`). A strict SIMCA label null counts as wrong; for SIMCA
 * the result also counts `notAssigned`, `rejected` (no class model accepts)
 * and `ambiguous` (several do) out of fold, and warns when most rows are
 * not assigned.
 */
async function crossValidateNative(template, dataset, options) {
  const scoring = classScoring(options.scoring ?? "accuracy");
  const names = dataset.groupNames();
  const split = resolveSplit(dataset.rows, options, names.length);
  const truth = requireClasses(dataset, `crossValidate of ${template.steps[template.steps.length - 1].op}()`);
  requireFinite(dataset);
  const foldIds = classFolds(dataset, split, names);
  const classes = classMetric(truth, truth, "accuracy").classOrder;
  const labels = new Array(dataset.rows).fill(null);
  const simcaParts = template.steps[template.steps.length - 1].op === "simca" ? { strict: [], nearest: [], membership: [], rejected: [], ambiguous: [] } : null;
  for (const key of Object.keys(simcaParts ?? {})) simcaParts[key] = new Array(dataset.rows).fill(null);
  const foldScores = [];
  await refitFolds(template, dataset, split, foldIds, names, (p, test) => {
    test.forEach((row, j) => {
      labels[row] = p.labels[j];
      if (simcaParts) {
        simcaParts.strict[row] = p.strict[j];
        simcaParts.nearest[row] = p.nearest[j];
        // In the classes of all rows: a class the fold did not model accepts nothing.
        simcaParts.membership[row] = classes.map((c) => {
          const k = p.classes.indexOf(c);
          return k >= 0 && p.membership[j][k];
        });
        simcaParts.rejected[row] = p.rejected[j];
        simcaParts.ambiguous[row] = p.ambiguous[j];
      }
    });
    foldScores.push(nativeScores(test.map((i) => truth[i]), test.map((i) => labels[i]))[scoring]);
  });
  const metrics = nativeScores(truth, labels);
  const warnings = groupWarnings(dataset, split, foldIds, names);
  let simcaCounts = {};
  if (simcaParts) {
    const notAssigned = labels.filter((l) => l === null).length;
    const rejected = simcaParts.rejected.filter(Boolean).length;
    const ambiguous = simcaParts.ambiguous.filter(Boolean).length;
    simcaCounts = { notAssigned, rejected, ambiguous };
    if (template.steps[template.steps.length - 1].predictionRule === "strict" && notAssigned > dataset.rows / 2) {
      warnings.push(
        `${notAssigned} of ${dataset.rows} rows are not assigned out of fold (${ambiguous} accepted by several class models, ${rejected} by none), and a strict SIMCA label that is not assigned counts as wrong. predictionRule: "mostprobable" gives the nearest class instead; evaluate(...).membershipReport, or pw.classificationReport(truth, predictions.membership, { classes }), judges every class model on its own.`,
      );
    }
  }
  return {
    ...split,
    ...(split.method === "groups" ? { foldNames: names } : {}),
    warnings,
    numFolds: Math.max(...foldIds) + 1,
    foldIds: Array.from(foldIds),
    scoring,
    model: template.steps[template.steps.length - 1].op,
    ...simcaCounts,
    predictions: new ClassPredictions({ ids: dataset.ids.slice(), labels, classes, className: dataset.className, model: template.steps[template.steps.length - 1].op, ...simcaParts }),
    score: metrics[scoring],
    foldScores: Float64Array.from(foldScores),
    meanScore: foldScores.reduce((s, v) => s + v, 0) / foldScores.length,
    metrics,
  };
}

/** A pipeline template ending with knnRegression(). */
class NeighborRegressionPipeline {
  constructor(steps) {
    const { op, version, ...options } = steps[steps.length - 1];
    if (version !== undefined && version !== 1) throw new PatworksError("INVALID_OPTION", `This engine reads version 1 model steps; got version ${shown(version)}.`);
    knnRegression(options);
    refuseOrthogonalSteps(steps.slice(0, -1), "knnRegression()");
    for (const step of steps.slice(0, -1)) {
      if (!step || typeof step.op !== "string" || isAnyModel(step)) {
        throw new PatworksError("UNSUPPORTED_PIPELINE", "Only the last step of a pipeline may be a model; the others must be preprocessing steps.");
      }
    }
    this.steps = Object.freeze(steps.slice());
    Object.freeze(this);
  }

  /** Fit on the rows of `dataset` (its spectra and reference values y). */
  fit(...args) {
    const run = async function (dataset) {
      const last = this.steps[this.steps.length - 1];
      requireFinite(dataset, { response: true });
      const prepared = fitPreprocessing(this.steps.slice(0, -1), dataset);
      let model;
      try {
        model = xengine().KnnRegressorModel.fit(prepared.X, dataset.y, dataset.rows, prepared.cols, 1, last.neighbors, last.distance, last.distanceWeight, last.scale, last.regularization);
      } catch (error) {
        prepared.handle?.free();
        throw nativeError(error, "FIT_FAILED");
      }
      return new FittedNeighborRegression(this.steps, model, dataset, prepared);
    };
    return viaExtras(run, this, args);
  }

  /** The steps with every parameter resolved, for a recipe. */
  describe() {
    const pre = this.steps.slice(0, -1);
    return [...(pre.length ? resolveSteps(pre) : []), { ...this.steps[this.steps.length - 1] }];
  }
}

/** A fitted knnRegression() pipeline. */
class FittedNeighborRegression {
  constructor(steps, model, dataset, prepared) {
    calibrationDigests.set(this, spectraDigest(dataset.X)); // normalizationReport's fitOn check
    const last = steps[steps.length - 1];
    this.steps = steps;
    this.modelType = "knnRegression";
    this.components = null;
    this.axis = dataset.axis.slice();
    this.axisUnit = dataset.axisUnit;
    this.responseName = dataset.responseName;
    this.responseUnit = dataset.responseUnit;
    this.trainIds = dataset.ids.slice();
    this.numNeighbors = Math.min(last.neighbors, dataset.rows);
    this.appliedRegularization = model.appliedRegularization;
    this.warnings = [];
    if (last.neighbors > dataset.rows) this.warnings.push(`${last.neighbors} neighbours asked for, ${dataset.rows} calibration rows: every row is averaged.`);
    if (last.distance === "mahalanobis" && this.appliedRegularization > last.regularization) {
      this.warnings.push(`The covariance of the ${dataset.rows} calibration rows is singular or ill conditioned: it was shrunk with regularization ${this.appliedRegularization} (asked ${last.regularization}).`);
    }
    this.model = model;
    this.preprocessor = prepared.handle;
    this.keptColumns = prepared.kept ?? dataset.axis.map((_, j) => j);
    this.outputAxis = prepared.axis;
  }

  /** Predictions for every row of `dataset`: the weighted mean response of its neighbours. */
  async predict(dataset) {
    const X = preparedRows(this, dataset);
    const values = Float64Array.from(engineCall("PREDICT_FAILED", () => this.model.predict(X, dataset.rows)));
    return new Predictions(dataset.ids.slice(), values, this.responseName, this.responseUnit);
  }

  /** The nearest calibration rows (see the knn() pipeline's neighbors()). */
  async neighbors(dataset) {
    return neighborsOf(this, dataset);
  }

  async diagnostics() {
    throw new PatworksError("UNSUPPORTED_MODEL", "diagnostics() of a knnRegression() pipeline: k-NN has no latent model; neighbors(dataset) gives the nearest calibration rows.");
  }

  async vip() {
    throw new PatworksError("UNSUPPORTED_MODEL", "vip() needs a pipeline ending with pls(); this one ends with knnRegression().");
  }

  async selectivityRatio() {
    throw new PatworksError("UNSUPPORTED_MODEL", "selectivityRatio() needs a pipeline ending with pls(); this one ends with knnRegression().");
  }

  dispose() {
    this.model?.free();
    this.preprocessor?.free();
    this.model = null;
    this.preprocessor = null;
  }
}

/**
 * crossValidate for a knnRegression() pipeline: refitted on every training
 * fold (PATworks' crossValidate); returns the resolved split,
 * `predictions` (out of fold) and `rmse` (the pooled RMSECV).
 */
async function crossValidateNeighbors(template, dataset, options) {
  const names = dataset.groupNames();
  const split = resolveSplit(dataset.rows, options, names.length);
  requireFinite(dataset, { response: true });
  const foldIds = classFolds(dataset, split, names);
  const values = new Float64Array(dataset.rows);
  await refitFolds(template, dataset, split, foldIds, names, (p, test) => test.forEach((row, j) => (values[row] = p.values[j])));
  const rmse = Math.sqrt(values.reduce((s, v, i) => s + (dataset.y[i] - v) ** 2, 0) / dataset.rows);
  return {
    ...split,
    ...(split.method === "groups" ? { foldNames: names } : {}),
    warnings: [...groupWarnings(dataset, split, foldIds, names), ...groupSpellingWarnings(dataset, names)],
    numFolds: Math.max(...foldIds) + 1,
    foldIds: Array.from(foldIds),
    predictions: new Predictions(dataset.ids.slice(), values, dataset.responseName, dataset.responseUnit),
    rmse,
    components: null,
  };
}

// ------------------------------------------------------------------ influence and sample diagnostics
//
// Batch 2 of the porting plan: patworks.diagnostics.regressionInfluence,
// sampleDiagnostics and latentDiagnostics, and patworks.outliers.CooksDistance,
// StudentizedResiduals and scoreEllipse, as methods of a fitted pipeline and
// pw.scoreEllipse (Rust: patworks_core::{influence, sample_diagnostics,
// latent_diagnostics}; bindings: crates/patworks-wasm/src/diagnostics.rs).

const INFLUENCE_METHODS = ["conditional", "refit"];
const REFIT_STATUS = ["", "ok", "failed", "unstable-deleted-components", "deleted-design-not-estimable", "not-requested"];
const ARCHETYPES = ["inlier", "good-leverage", "spectral-residual", "influential-assay-suspect", "not-assessed"];
const SAMPLE_COLUMNS = ["reference", "predicted", "residual", "leverage", "studentizedResidual", "t2", "q", "cooksDistance", "reducedT2", "reducedQ", "normalizedCooksD", "absStudentizedY"];

// An engine error of these diagnostics as a PatworksError, typed by its
// PATworks identifier (kept in details.id).
function diagnosticsError(error, fallback) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) return metricsError(error, fallback);
  const code =
    {
      "patworks:diagnostics:InfluenceCalibrationOnly": "NOT_CALIBRATION",
      "patworks:diagnostics:UnsupportedModel": "UNSUPPORTED_MODEL",
      "patworks:outliers:ContinuousPLSRequired": "UNSUPPORTED_MODEL",
      "patworks:outliers:UncenteredModel": "UNSUPPORTED_MODEL",
      "patworks:outliers:SingularScores": "SINGULAR_SCORES",
      "patworks:outliers:TooFewSamples": "TOO_FEW_ROWS",
      "patworks:outliers:PointsSize": "SHAPE_MISMATCH",
      "patworks:estimator:FeatureMismatch": "SHAPE_MISMATCH",
    }[id] ?? (/InfluenceComponents|InvalidComponent|InfluenceRows|EllipseComponents|outliers:Components|InvalidConfidence|InvalidTarget/.test(id) || id.startsWith("MATLAB:validators:") ? "INVALID_OPTION" : fallback);
  return new PatworksError(code, message, { id });
}

// Run an engine call that returns a Diagnostics handle; return what `read`
// makes of it and free the handle.
function diagnosticsCall(code, run, read) {
  let out;
  try {
    out = run();
  } catch (error) {
    throw diagnosticsError(error, code);
  }
  try {
    return read(out.numbers, out.codes, out.text);
  } finally {
    out.free();
  }
}

function checkConfidence(confidence) {
  if (typeof confidence !== "number" || !(confidence > 0 && confidence < 1)) {
    throw new PatworksError("INVALID_OPTION", `confidence must be a number between 0 and 1; got ${shown(confidence)}.`);
  }
}

// Component counts: undefined (the default), or distinct whole numbers of at least 1.
function componentCounts(name, components) {
  if (components === undefined) return new Float64Array(0);
  if (ArrayBuffer.isView(components)) components = Array.from(components);
  if (!Array.isArray(components) || !components.length || !components.every((c) => Number.isInteger(c) && c >= 1) || new Set(components).size !== components.length) {
    throw new PatworksError("INVALID_OPTION", `${name} must be a list of distinct whole numbers of at least 1; got ${shown(JSON.stringify(components))}.`);
  }
  return Float64Array.from(components);
}

function influenceMethod(method) {
  if (!INFLUENCE_METHODS.includes(method)) throw new PatworksError("INVALID_OPTION", `method must be "conditional" or "refit"; got ${shown(method)}.`);
  return method;
}

// Positions of `ids` in `dataset` (distinct, all present).
function idPositions(dataset, ids, name) {
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length) throw new PatworksError("INVALID_OPTION", `${name} must be a list of distinct row ids.`);
  const position = new Map(dataset.ids.map((id, i) => [id, i]));
  return ids.map((id) => {
    if (!position.has(id)) throw new PatworksError("UNKNOWN_ID", `No row has the id ${shown(id)}.`);
    return position.get(id);
  });
}

// The rows of `dataset` as the model sees them: on its axis, finite (with
// `response`, their references too), through the fitted preprocessing.
function modelInput(fitted, dataset, what, { response = false } = {}) {
  if (!fitted.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
  if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", `${what} needs a dataset.`);
  if (!sameAxis(dataset.axis, fitted.axis)) throw new PatworksError("AXIS_MISMATCH", "These data are not on the model's axis.");
  requireFinite(dataset, { response });
  if (!fitted.preprocessor) return dataset.X;
  checkFlat(fitted.steps.slice(0, -1), dataset);
  try {
    return fitted.preprocessor.transform(dataset.X, dataset.rows);
  } catch (error) {
    throw preprocessError(error, dataset);
  }
}

// The engine's deletion-refit arguments: [refit, steps, raw rows, width, axis].
function refitArguments(fitted, dataset, method) {
  if (method !== "refit") return [false, "[]", new Float64Array(0), 0, new Float64Array(0)];
  refuseOrthogonalSteps(fitted.steps.slice(0, -1), "the deletion refit (method: \"refit\")");
  refuseSelectorSteps(fitted.steps.slice(0, -1), "the deletion refit (method: \"refit\")");
  refuseSmootherSteps(fitted.steps.slice(0, -1), "the deletion refit (method: \"refit\")");
  return [true, engineSteps(fitted.steps.slice(0, -1)), dataset.X, dataset.cols, Float64Array.from(dataset.axis)];
}

function requireLatent(fitted, what) {
  if (!fitted.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
  if (fitted.modelType === "mlr") {
    throw new PatworksError("UNSUPPORTED_MODEL", `${what} needs a latent-variable model, pls() or pcr(): mlr() regresses on the variables themselves and has no scores. For MLR use regressionInfluence() (leverage and Cook's distance).`);
  }
}

// regressionInfluence / CooksDistance output (one response): see
// crates/patworks-wasm/src/diagnostics.rs for the layout.
function readInfluence(ids, detector) {
  return (v, codes, text) => {
    const [n, q, paths, threshold, criticalValue] = v;
    const meta = JSON.parse(text);
    let k = 5;
    const info = [];
    for (let p = 0; p < paths; p++, k += 4) info.push({ components: v[k], designRank: v[k + 1], residualDf: v[k + 2], validComponents: v[k + 3] === 1 });
    const take = (count) => v.subarray(k, (k += count));
    const parts = info.map(() => ({ cook: take(n * q), leverage: take(n), residual: take(n * q), fitted: take(n * q), errorVariance: take(q) }));
    const labels = detector ? info.map(() => take(n * q)) : null;
    const status = (p, i) => REFIT_STATUS[codes[paths * n * q + p * n + i]];
    const result = info.map((path, p) => ({
      ...path,
      errorVariance: parts[p].errorVariance[0],
      perfectFit: Boolean(codes[p * n * q] & 4),
      rows: ids.map((id, i) => {
        const flags = codes[(p * n + i) * q];
        const row = { id, cooksDistance: parts[p].cook[i * q], leverage: parts[p].leverage[i], residual: parts[p].residual[i * q], fitted: parts[p].fitted[i * q], defined: Boolean(flags & 1), highLeverage: Boolean(flags & 2) };
        if (status(p, i)) row.refitStatus = status(p, i);
        if (labels) row.label = labels[p][i * q];
        return row;
      }),
    }));
    return { threshold, criticalValue, definition: meta.definition, paths: result, refitFailures: meta.failures.map(([row, errorId, message]) => ({ id: ids[row], errorId, message })) };
  };
}

function influenceOf(fitted, calibration, options, detector) {
  calibration = stableUntilLoaded(calibration);
  const what = detector ? "cooksDistance()" : "regressionInfluence()";
  onlyOptions(what, options, detector ? ["components", "method", "threshold"] : ["components", "method", "refitRows"]);
  const { components, method = "conditional", threshold, refitRows } = options;
  const counts = componentCounts("components", components);
  influenceMethod(method);
  if (threshold !== undefined && !(typeof threshold === "number" && Number.isFinite(threshold) && threshold >= 0)) {
    throw new PatworksError("INVALID_OPTION", `threshold must be a finite number of at least 0; got ${shown(threshold)}.`);
  }
  if (refitRows !== undefined && method !== "refit") throw new PatworksError("INVALID_OPTION", 'refitRows applies to method "refit" only.');
  const X = modelInput(fitted, calibration, what, { response: true });
  const rows = refitRows === undefined ? new Float64Array(0) : Float64Array.from(idPositions(calibration, refitRows, "refitRows"));
  const [refit, steps, raw, rawCols, axis] = refitArguments(fitted, calibration, method);
  const read = readInfluence(calibration.ids, detector);
  return withExtrasModel(fitted, (model) => ({
    method,
    ...diagnosticsCall(
      "DIAGNOSTICS_FAILED",
      () => model.regressionInfluence(X, calibration.rows, calibration.y, counts, detector, threshold ?? NaN, refit, steps, raw, rawCols, axis, rows),
      read,
    ),
  }));
}

Object.assign(FittedPipeline.prototype, {
  /**
   * Cook's distance, leverage and residual of every calibration row
   * (patworks.diagnostics.regressionInfluence; Cook 1977), for each
   * component count (default 1..A; mlr() has the one full-design path).
   * `calibration` must be the rows the model was fitted on, in order:
   * PATworks checks their means, scores and fit against the model
   * (NOT_CALIBRATION otherwise). method "conditional" (default) keeps the
   * fitted scores and preprocessing fixed; "refit" refits the preprocessing
   * and the model without each row (`refitRows`: ids, default all) and
   * measures how far all predictions move. Cook's distance is NaN where it is
   * undefined (unit leverage, an exact fit, no residual degrees of freedom,
   * a PLS count beyond its stable components). `threshold` is the 4/N
   * screening line, not a confidence limit.
   *
   * Returns { method, definition, threshold, paths: [{ components,
   * designRank, residualDf, validComponents, errorVariance, perfectFit,
   * rows: [{ id, cooksDistance, leverage, residual, fitted, defined,
   * highLeverage, refitStatus? }] }], refitFailures: [{ id, errorId,
   * message }] }.
   */
  async regressionInfluence(calibration, options = {}) {
    const out = await influenceOf(this, calibration, options, false);
    delete out.criticalValue;
    return out;
  },

  /**
   * Cook's distance as a detector (patworks.outliers.CooksDistance): the
   * calibration rows above `threshold` (default 4/N) are labelled -1, the
   * others 1, NaN where it is undefined. Without `components` only the
   * fitted count is evaluated. Same inputs and checks as
   * regressionInfluence(); returns { method, definition, criticalValue,
   * threshold (4/N), paths: [{ components, rows: [{ id, cooksDistance,
   * label, ... }] }], rows (those of the last path) }.
   */
  async cooksDistance(calibration, options = {}) {
    const out = await influenceOf(this, calibration, options, true);
    return { ...out, rows: out.paths[out.paths.length - 1].rows };
  },

  /**
   * Studentized residuals of a pls() pipeline
   * (patworks.outliers.StudentizedResiduals; Cook & Weisberg 1982), set by
   * the `calibration` rows: s = sqrt(SSE/(N-A-1)) and the leverage
   * h = 1/N + (t - tbar) inv(Tc'Tc) (t - tbar)'. Calibration rows get
   * e/(s sqrt(1-h)), the rows of `dataset` (as new samples) e/(s sqrt(1+h)).
   * The limit is the `confidence` percentile of the calibration values; a
   * row is `beyond` when its signed value is above it (one-sided, as in
   * PATworks). Returns { confidence, criticalValue, spread, calibration:
   * [{ id, value, beyond }], rows: [...] or null without `dataset` }.
   */
  async studentizedResiduals(calibration, options = {}) {
    onlyOptions("studentizedResiduals()", options, ["confidence", "dataset"]);
    calibration = stableUntilLoaded(calibration);
    const { confidence = 0.95 } = options;
    const dataset = stableUntilLoaded(options.dataset);
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (this.modelType !== "pls1") throw new PatworksError("UNSUPPORTED_MODEL", `studentizedResiduals() needs a pipeline ending with pls() (PATworks: continuous-response PLS); this one ends with ${MODELS[this.modelType].name}.`);
    checkConfidence(confidence);
    const X = modelInput(this, calibration, "studentizedResiduals()", { response: true });
    const other = dataset === undefined ? null : modelInput(this, dataset, "studentizedResiduals()", { response: true });
    return withExtrasModel(this, (model) =>
      diagnosticsCall(
        "DIAGNOSTICS_FAILED",
        () => model.studentizedResiduals(X, calibration.rows, calibration.y, other ?? new Float64Array(0), dataset?.rows ?? 0, dataset?.y ?? new Float64Array(0), confidence),
        (v) => {
          const [n, m, q, criticalValue] = v;
          const values = v.subarray(4 + q);
          const rows = (ids, start) => ids.map((id, i) => ({ id, value: values[start + i * q], beyond: values[start + i * q] > criticalValue }));
          return { confidence, criticalValue, spread: v[4], calibration: rows(calibration.ids, 0), rows: dataset === undefined ? null : rows(dataset.ids.slice(0, m), n * q) };
        },
      ),
    );
  },

  /**
   * One row per row of `dataset`, in its order (patworks.diagnostics.
   * sampleDiagnostics): reference, prediction, residual, leverage,
   * studentized residual, Hotelling T², Q, Cook's distance (training rows
   * only), each over its limit, and a triage archetype ("inlier",
   * "good-leverage", "spectral-residual", "influential-assay-suspect").
   * Training rows (default: role "calibration"; `trainingRows`: ids) must be
   * the model's own calibration rows in order (NOT_CALIBRATION otherwise)
   * and set every limit; the other rows are projected as new samples, and a
   * missing reference gives NaN in their response columns. T² limits:
   * calibration rows (N-1)²/N Beta⁻¹, other rows the F limit (Tracy, Young &
   * Mason 1992); Q: Jackson & Mudholkar (1979); Cook: 4/N; |studentized|: 2.
   * `method` "refit" computes Cook's distance from deletion refits.
   * pls() and pcr() (with intercept) only.
   *
   * Returns { modelKind, method, confidence, limits: { t2Calibration,
   * t2Prediction, q, cooksDistance, studentized, numTraining, components,
   * stableComponents }, rows: [{ position, id, cohort, training, reference,
   * predicted, residual, leverage, studentizedResidual, t2, q, cooksDistance,
   * reducedT2, reducedQ, normalizedCooksD, absStudentizedY, archetype }] }.
   */
  async sampleDiagnostics(dataset, options = {}) {
    onlyOptions("sampleDiagnostics()", options, ["confidence", "method", "trainingRows"]);
    dataset = stableUntilLoaded(dataset);
    const { confidence = 0.95, method = "conditional", trainingRows } = options;
    requireLatent(this, "sampleDiagnostics()");
    if (this.modelType === "pcr" && !this.steps[this.steps.length - 1].fitIntercept) {
      throw new PatworksError("UNSUPPORTED_MODEL", "sampleDiagnostics() supports pcr() with fitIntercept: true only: without centring the scores are not centred, so Hotelling T² and the 1/N term of the leverage are undefined. Use regressionInfluence() instead.");
    }
    checkConfidence(confidence);
    influenceMethod(method);
    const X = modelInput(this, dataset, "sampleDiagnostics()");
    const training = new Array(dataset.rows).fill(false);
    if (trainingRows === undefined) dataset.roles.forEach((role, i) => (training[i] = role === "calibration"));
    else idPositions(dataset, trainingRows, "trainingRows").forEach((i) => (training[i] = true));
    const order = [...dataset.ids.keys()].filter((i) => training[i]);
    if (!order.length) throw new PatworksError("NO_TRAINING_ROWS", trainingRows === undefined ? 'No row has the role "calibration"; give trainingRows.' : "trainingRows selects no row.");
    const missing = order.filter((i) => !Number.isFinite(dataset.y[i])).map((i) => dataset.ids[i]);
    if (missing.length) throw new PatworksError("NON_FINITE", `Every training row needs a finite reference value: ${missing.join(", ")}.`, { ids: missing });
    order.push(...[...dataset.ids.keys()].filter((i) => !training[i]));
    const p = X.length / dataset.rows;
    const block = (positions) => {
      const out = new Float64Array(positions.length * p);
      positions.forEach((i, k) => out.set(X.subarray(i * p, (i + 1) * p), k * p));
      return out;
    };
    const n = training.filter(Boolean).length;
    const train = order.slice(0, n);
    const others = order.slice(n);
    const yOf = (positions) => Float64Array.from(positions, (i) => (Number.isFinite(dataset.y[i]) ? dataset.y[i] : NaN));
    const [refit, steps, raw, rawCols, axis] = refitArguments(this, method === "refit" ? dataset.take(train) : dataset, method);
    return withExtrasModel(this, (model) =>
      diagnosticsCall(
        "DIAGNOSTICS_FAILED",
        () => model.sampleDiagnostics(block(train), n, yOf(train), block(others), others.length, yOf(others), confidence, 1, refit, steps, raw, rawCols, axis),
        (v, codes, kind) => {
          const [t2Calibration, t2Prediction, q, cooksDistance, studentized, , numTraining, components, stableComponents] = v;
          const rows = new Array(dataset.rows);
          order.forEach((i, k) => {
            const row = { position: i, id: dataset.ids[i], cohort: dataset.roles[i], training: training[i] };
            SAMPLE_COLUMNS.forEach((name, c) => (row[name] = v[9 + k * SAMPLE_COLUMNS.length + c]));
            row.archetype = ARCHETYPES[codes[k]];
            rows[i] = row;
          });
          return { modelKind: kind, method, confidence, limits: { t2Calibration, t2Prediction, q, cooksDistance, studentized, numTraining, components, stableComponents }, rows };
        },
      ),
    );
  },

  /**
   * Q and Hotelling T² of every row with the first 1, 2, ..., A fitted
   * components (patworks.diagnostics.latentDiagnostics; no refitting), with
   * the `confidence` percentile of the `reference` rows (default: the
   * calibration rows) as descriptive limits; `test` and `validation`
   * datasets are scored with the same fixed geometry. T² divides by the
   * fitted score variances (PLS: N-1 training variances; PCR: its
   * eigenvalues). Counts beyond the stable components, or with a zero
   * score variance, are invalid (NaN, with a reason); by default only valid
   * counts are returned. pls() and pcr() (also without intercept).
   *
   * Returns { kind, componentLabel, confidence, components,
   * validComponents, invalidReasons, qLimit, t2Limit, stableComponents,
   * calibration, test, validation }; each cohort is { ids, q, t2,
   * t2Increment, scores }, one Float64Array per row with one value per
   * returned count (scores: per component), or null when not given.
   */
  async latentDiagnostics(reference, options = {}) {
    onlyOptions("latentDiagnostics()", options, ["test", "validation", "components", "confidence"]);
    reference = stableUntilLoaded(reference);
    const { components, confidence = 0.95 } = options;
    const test = stableUntilLoaded(options.test);
    const validation = stableUntilLoaded(options.validation);
    requireLatent(this, "latentDiagnostics()");
    checkConfidence(confidence);
    const counts = componentCounts("components", components);
    const own = reference === undefined || reference === null;
    const X = own ? (extraModule ? this.calibration.X : this.calibration.X.slice()) : modelInput(this, reference, "latentDiagnostics()");
    const rows = own ? this.calibration.rows : reference.rows;
    const ids = own ? this.calibration.ids : reference.ids;
    const cohort = (dataset) => (dataset === undefined ? [new Float64Array(0), 0] : [modelInput(this, dataset, "latentDiagnostics()"), dataset.rows]);
    const [testX, testRows] = cohort(test);
    const [validationX, validationRows] = cohort(validation);
    return withExtrasModel(this, (model) =>
      diagnosticsCall(
        "DIAGNOSTICS_FAILED",
        () => model.latentDiagnostics(X, rows, testX, testRows, validationX, validationRows, counts, confidence),
        (v, codes, text) => {
          const meta = JSON.parse(text);
          const k = v[0];
          let at = 2;
          const take = (count) => v.slice(at, (at += count));
          const returned = Array.from(take(k));
          const qLimit = take(k);
          const t2Limit = take(k);
          const read = (cohortIds) => {
            const m = v[at++];
            const [q, t2, t2Increment, scores] = [0, 1, 2, 3].map(() => {
              const out = Array.from({ length: m }, (_, i) => v.slice(at + i * k, at + (i + 1) * k));
              at += m * k;
              return out;
            });
            return { ids: cohortIds, q, t2, t2Increment, scores };
          };
          const calibration = read(ids.slice());
          const testOut = read(test?.ids.slice() ?? []);
          const validationOut = read(validation?.ids.slice() ?? []);
          return {
            kind: meta.kind,
            componentLabel: meta.label,
            confidence,
            components: returned,
            validComponents: Array.from(codes, Boolean),
            invalidReasons: meta.reasons,
            qLimit,
            t2Limit,
            stableComponents: v[1],
            calibration,
            test: test === undefined ? null : testOut,
            validation: validation === undefined ? null : validationOut,
          };
        },
      ),
    );
  },
});

// A matrix given as { X, rows, cols } or as an array of rows.
function matrixInput(value, name) {
  if (Array.isArray(value)) {
    const cols = value[0]?.length ?? 0;
    if (!value.every((row) => Array.isArray(row) || ArrayBuffer.isView(row)) || !value.every((row) => row.length === cols)) {
      throw new PatworksError("SHAPE_MISMATCH", `${name} must be rows of equal length.`);
    }
    return { X: Float64Array.from(value.flatMap((row) => Array.from(row))), rows: value.length, cols };
  }
  if (value && (ArrayBuffer.isView(value.X) || Array.isArray(value.X)) && Number.isInteger(value.rows)) {
    const cols = value.cols ?? (value.rows ? value.X.length / value.rows : 0);
    if (!Number.isInteger(cols) || value.X.length !== value.rows * cols) throw new PatworksError("SHAPE_MISMATCH", `${name}: X has ${value.X.length} values for ${value.rows} rows.`);
    return { X: Float64Array.from(value.X), rows: value.rows, cols };
  }
  throw new PatworksError("INVALID_OPTION", `${name} must be { X, rows, cols } or an array of rows.`);
}

/**
 * The Hotelling T² confidence ellipse of one or two score columns
 * (patworks.outliers.scoreEllipse; Tracy, Young & Mason 1992): the new-row
 * limit k(n²-1)/(n(n-k)) F⁻¹(confidence; k, n-k) around the mean and
 * covariance (n-1) of the calibration `scores` (n x A, { X, rows, cols } or
 * an array of rows). `components`: one or two 1-based score columns (default
 * [1, 2]); `points`: rows of scores to test; `numVertices` (default 241) on
 * the curve, at most 100000 (PATworks sets no limit). Returns {
 * components, confidence, limit, center, covariance, radii, curve ([x, y]
 * points, or [low, high] for one component), outside (one boolean per
 * point) }.
 */
export function scoreEllipse(...args) {
  const run = async (scores, options = {}) => {
    requireEngine();
    onlyOptions("scoreEllipse()", options, ["components", "confidence", "points", "numVertices"]);
    const { confidence = 0.95, points, numVertices = 241 } = options;
    const components = ArrayBuffer.isView(options.components) ? Array.from(options.components) : options.components ?? [1, 2];
    checkConfidence(confidence);
    if (!Array.isArray(components) || !components.every((c) => Number.isInteger(c) && c >= 1)) {
      throw new PatworksError("INVALID_OPTION", `components must be one or two whole numbers of at least 1; got ${shown(JSON.stringify(components))}.`);
    }
    if (!Number.isInteger(numVertices) || numVertices < 3 || numVertices > 100000) {
      throw new PatworksError("INVALID_OPTION", `numVertices must be a whole number from 3 to 100000; got ${shown(numVertices)}.`);
    }
    const s = matrixInput(scores, "scores");
    const p = points === undefined ? { X: new Float64Array(0), rows: 0, cols: 0 } : matrixInput(points, "points");
    return diagnosticsCall(
      "DIAGNOSTICS_FAILED",
      () => xengine().scoreEllipse(s.X, s.rows, s.cols, Float64Array.from(components), confidence, p.X, p.rows, p.cols, numVertices),
      (v, codes) => {
        const k = v[0];
        let at = 2;
        const take = (count) => Array.from(v.subarray(at, (at += count)));
        const center = take(k);
        const cov = take(k * k);
        const radii = take(k);
        const rest = take(v.length - at);
        const curve = k === 2 ? Array.from({ length: rest.length / 2 }, (_, i) => [rest[2 * i], rest[2 * i + 1]]) : rest;
        return {
          components: components.slice(),
          confidence,
          limit: v[1],
          center,
          covariance: Array.from({ length: k }, (_, r) => cov.slice(r * k, (r + 1) * k)),
          radii,
          curve,
          outside: Array.from(codes, Boolean),
        };
      },
    );
  };
  return viaExtras(run, this, args);
}

// ================================================== validation group: challenges, distances, detection, contributions, MCCV
//
// Wave 7: patworks.validation.challengeModel and compareChallenges,
// patworks.metrics.spectralDistance, detectionPerformance and
// pairedClassifierComparison, patworks.diagnostics.modelContributions and
// plsInnerRelations, patworks.outliers.mccvOutlierMap (Rust:
// patworks_core::{challenge, spectral_distance, detection,
// classifier_comparison, contributions, mccv_outliers}; bindings:
// crates/patworks-wasm/src/validation.rs). All in the extras module.

const VALIDATION_CODES = {
  "patworks:validation:InvalidLimit": "INVALID_OPTION",
  "patworks:validation:UnfittedModel": "NOT_FITTED",
  "patworks:validation:InvalidCombination": "INVALID_OPTION",
  "patworks:validation:InvalidSeverity": "INVALID_OPTION",
  "patworks:validation:InvalidRequiredChannels": "INVALID_OPTION",
  "patworks:validation:InvalidMandatoryRange": "INVALID_OPTION",
  "patworks:validation:InvalidResponse": "INVALID_OPTION",
  "patworks:validation:InvalidNames": "INVALID_OPTION",
  "patworks:validation:InvalidChallengeResult": "INVALID_OPTION",
  "patworks:validation:AxisMismatch": "AXIS_MISMATCH",
  "patworks:validation:UnsupportedAxis": "UNSUPPORTED_AXIS",
  "patworks:validation:RequiredChannelsInfluence": "REQUIRED_CHANNELS_INFLUENCE",
  "patworks:validation:MissingReferences": "MISSING_REFERENCES",
  "patworks:validation:ResponseMismatch": "SHAPE_MISMATCH",
  "patworks:validation:CalibrationMismatch": "NOT_CALIBRATION",
  "patworks:validation:DiagnosticsUnavailable": "UNSUPPORTED_MODEL",
  "patworks:validation:ChallengeMismatch": "CHALLENGE_MISMATCH",
  "patworks:metrics:DistanceWidth": "SHAPE_MISMATCH",
  "patworks:metrics:DistanceCalibration": "INVALID_OPTION",
  "patworks:metrics:DistanceCovariance": "SINGULAR",
  "patworks:metrics:DistanceOptions": "INVALID_OPTION",
  "patworks:metrics:DetectionLabels": "INVALID_LABELS",
  "patworks:metrics:DetectionScores": "NON_FINITE",
  "patworks:metrics:DetectionIdentity": "INVALID_LABELS",
  "patworks:metrics:DetectionLeakage": "SPECIMEN_LEAKAGE",
  "patworks:metrics:DetectionThreshold": "INVALID_OPTION",
  "patworks:metrics:DetectionCalibration": "MISSING_CLASSES",
  "patworks:metrics:PairNames": "INVALID_OPTION",
  "patworks:metrics:PairEvidence": "INVALID_EVIDENCE",
  "patworks:metrics:PairAlignment": "PAIR_MISMATCH",
  "patworks:metrics:PairIdentity": "PAIR_MISMATCH",
  "patworks:metrics:PairSplits": "PAIR_MISMATCH",
  "patworks:metrics:RepeatedAppearances": "REPEATED_APPEARANCES",
  "patworks:metrics:ClassOrder": "INVALID_OPTION",
  "patworks:metrics:UnknownClass": "UNKNOWN_CLASS",
  "patworks:diagnostics:NativeOnly": "INVALID_OPTION",
  "patworks:diagnostics:RankDeficientLoadings": "SINGULAR",
  "patworks:diagnostics:InvalidComponent": "INVALID_OPTION",
  "patworks:diagnostics:NonFiniteScores": "NON_FINITE",
  "patworks:diagnostics:InvalidModel": "UNSUPPORTED_MODEL",
  "patworks:outliers:UncenteredModel": "UNSUPPORTED_MODEL",
  "patworks:outliers:TooFewSamples": "TOO_FEW_ROWS",
  "patworks:outliers:TooFewGroups": "TOO_FEW_UNITS",
  "patworks:outliers:GroupMismatch": "SHAPE_MISMATCH",
  "patworks:regression:ResponseSize": "SHAPE_MISMATCH",
  "patworks:estimator:FeatureMismatch": "SHAPE_MISMATCH",
};

/** A PatworksError of this group, typed by its PATworks id (kept in details.id). */
function vfail(id, message, details = {}) {
  const code = VALIDATION_CODES[id] ?? (id.startsWith("MATLAB:") ? "INVALID_OPTION" : "INVALID_OPTION");
  return new PatworksError(code, message, { id, ...details });
}

function validationError(error, fallback) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id || !(id in VALIDATION_CODES || id.startsWith("MATLAB:validators:"))) return metricsError(error, fallback);
  return vfail(id, message.replace(/ \((patworks:[\w:]+|MATLAB:[\w:]+)\)$/, ""));
}

function validationCall(code, run) {
  try {
    return run();
  } catch (error) {
    throw validationError(error, code);
  }
}

// JSON of this group: a non-finite number is {"$f": "NaN" | "Infinity" | "-Infinity"}.
const validationJSON = (text) => JSON.parse(text, (key, value) => (value !== null && typeof value === "object" && typeof value.$f === "string" ? Number(value.$f) : value));

// JSON for the engine: infinities as the Infinity tokens its reader accepts
// (JSON.stringify would write null, which the engine reads as NaN).
const engineJSON = (value) =>
  JSON.stringify(value, (key, v) => (typeof v === "number" && !Number.isFinite(v) && !Number.isNaN(v) ? (v > 0 ? "\u0000+inf" : "\u0000-inf") : v))
    .replace(/"\\u0000\+inf"/g, "Infinity")
    .replace(/"\\u0000-inf"/g, "-Infinity");

// Read a packed result and free its handle.
function unpack(out, read) {
  try {
    return read(out.numbers, out.codes, out.text);
  } finally {
    out.free();
  }
}

/** n x m values (row-major) as an array of n Float64Array rows. */
const rowsOf2 = (values, n, m, start = 0) => Array.from({ length: n }, (_, i) => values.slice(start + i * m, start + (i + 1) * m));

// A spectra argument: a Dataset, { X, rows, cols } or an array of rows.
function spectraArgument(value, name) {
  if (value instanceof Dataset) {
    requireFinite(value);
    return { X: value.X, rows: value.rows, cols: value.cols, ids: value.ids.slice(), axis: value.axis };
  }
  const m = matrixInput(value, name);
  if (!m.X.every(Number.isFinite)) throw new PatworksError("NON_FINITE", `${name} must hold finite numbers only.`);
  if (!m.rows || !m.cols) throw new PatworksError("EMPTY", `${name} is empty.`);
  return { ...m, ids: null, axis: null };
}

// ---- spectralDistance

const DISTANCE_METHODS = ["euclidean", "manhattan", "cosine", "correlation", "spectral-angle", "mahalanobis"];

/**
 * Distances between every pair of spectra in two sets
 * (patworks.metrics.spectralDistance): distances[i][j] compares row i of
 * `X` with row j of `Y` (Datasets, { X, rows, cols } or arrays of rows, on
 * the same variables). method: "euclidean" (default), "manhattan",
 * "cosine" (1 - cosine similarity), "correlation" (1 - Pearson r across
 * the variables), "spectral-angle" (radians) or "mahalanobis" (the sample
 * covariance of `calibration` spectra, plus `regularization` times its
 * largest eigenvalue on every eigenvalue). An all-zero (for correlation:
 * flat) spectrum has no direction: its row or column is NaN and listed in
 * undefinedSamples / undefinedReferences.
 *
 * Returns { method, distances (n arrays of m), sampleIds, referenceIds
 * (null for plain matrices), undefinedSamples, undefinedReferences,
 * calibrationRows, calibrationRank, regularization }.
 */
export function spectralDistance(...args) {
  const run = async (X, Y, options = {}) => {
    onlyOptions("spectralDistance()", options, ["method", "calibration", "regularization"]);
    const { method = "euclidean", regularization = 0 } = options;
    if (!DISTANCE_METHODS.includes(method)) throw vfail("MATLAB:validators:mustBeMember", `method must be one of ${DISTANCE_METHODS.join(", ")}; got ${shown(method)}.`);
    if (typeof regularization !== "number" || !Number.isFinite(regularization) || regularization < 0) {
      throw vfail("MATLAB:validators:mustBeNonnegative", `regularization must be a finite number of at least 0; got ${shown(regularization)}.`);
    }
    const a = spectraArgument(X, "X");
    const b = spectraArgument(Y, "Y");
    if (a.cols !== b.cols) throw vfail("patworks:metrics:DistanceWidth", "X and Y must contain the same spectral bands in the same order.");
    if (a.axis && b.axis && !sameAxis(a.axis, b.axis)) throw new PatworksError("AXIS_MISMATCH", "X and Y are on different axes: compare spectra on the same variables.");
    const c = options.calibration === undefined || options.calibration === null ? null : spectraArgument(options.calibration, "calibration");
    if (c && a.axis && c.axis && !sameAxis(a.axis, c.axis)) throw new PatworksError("AXIS_MISMATCH", "calibration is on another axis than X and Y.");
    if (c && c.cols !== a.cols) throw vfail("patworks:metrics:DistanceCalibration", "Calibration must have at least two rows and the same spectral width.");
    return unpack(
      validationCall("DISTANCE_FAILED", () => xengine().spectralDistance(a.X, a.rows, b.X, b.rows, a.cols, method, c?.X ?? new Float64Array(0), c?.rows ?? 0, regularization)),
      (v, codes, text) => {
        const meta = JSON.parse(text);
        return {
          method,
          distances: rowsOf2(v, a.rows, b.rows),
          sampleIds: a.ids,
          referenceIds: b.ids,
          undefinedSamples: Array.from(codes.subarray(0, a.rows), Boolean),
          undefinedReferences: Array.from(codes.subarray(a.rows), Boolean),
          calibrationRows: meta.calibrationRows,
          calibrationRank: meta.calibrationRank,
          regularization,
        };
      },
    );
  };
  return viaExtras(run, this, args);
}

// ---- detectionPerformance

// PATworks textColumn: labels as text; numbers as "%.17g".
function detectionLabels(value, name, n) {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") value = [value];
  if (!value || typeof value.length !== "number") throw vfail("patworks:metrics:DetectionIdentity", `${name} must be a vector of labels.`);
  const list = Array.from(value, (v) => {
    if (typeof v === "number") {
      if (!Number.isFinite(v)) throw vfail("patworks:metrics:DetectionIdentity", `${name} contains a missing label.`);
      return sprintfG(v, 17);
    }
    if (typeof v === "boolean") return String(v);
    if (typeof v !== "string" || v.trim() === "") throw vfail("patworks:metrics:DetectionIdentity", `${name} contains a missing label.`);
    return v;
  });
  if (n !== undefined && list.length !== 1 && list.length !== n) throw vfail("patworks:metrics:DetectionIdentity", `Supply one ${name === "cohort" ? "cohort" : "label"} per observation.`);
  return list;
}

function binaryColumn(value, n, name) {
  const list = value && typeof value.length === "number" ? Array.from(value) : null;
  if (!list || list.length !== n || !list.every((v) => v === true || v === false || v === 0 || v === 1)) {
    throw vfail("patworks:metrics:DetectionLabels", `${name} must contain one logical or 0/1 value per row.`);
  }
  return Uint8Array.from(list, (v) => (v ? 1 : 0));
}

/**
 * Choose a detection threshold for a continuous score (larger = more
 * likely positive) and report sensitivity and specificity
 * (patworks.metrics.detectionPerformance). By default the threshold
 * maximises Youden's J on the `calibrationCohort` (ties: the highest
 * threshold); `maxFalsePositiveRate` takes the highest sensitivity whose
 * calibration false-positive rate is at most the cap; `threshold` fixes it.
 * score >= threshold is positive; the rule is applied unchanged to every
 * cohort. Options: cohort (one label per row, or one for all; default
 * "calibration"), calibrationCohort, threshold, maxFalsePositiveRate,
 * specimenIds (adds specimen-level results: a specimen's score is its
 * largest callable score, it is positive if any row is),
 * calibrationUnit ("row" or "specimen"), noCall (rows without a call; their
 * score may be NaN), originalRows (kept in rows; unique within a cohort).
 *
 * Returns { threshold, selectionMethod ("youden",
 * "max-sensitivity-at-fpr", "fixed"), calibrationCohort, calibrationUnit,
 * maxFalsePositiveRate, summary (per unit and cohort: tp, fp, tn, fn,
 * sensitivity, specificity, precision, coverage, detectedPerPositive,
 * falseAlarmsPerBlank, rocArea, averagePrecision, ...), rows, specimens
 * (or null), curves (per unit and cohort: points { threshold, truePositive,
 * falsePositive, recall, falsePositiveRate, precision }, rocArea,
 * averagePrecision) }.
 */
export function detectionPerformance(...args) {
  const run = async (isPositive, scores, options = {}) => {
    onlyOptions("detectionPerformance()", options, ["cohort", "calibrationCohort", "threshold", "maxFalsePositiveRate", "calibrationUnit", "specimenIds", "noCall", "originalRows"]);
    const { calibrationCohort = "calibration", calibrationUnit = "row", threshold, maxFalsePositiveRate } = options;
    if (!scores || typeof scores.length !== "number" || !scores.length || !Array.from(scores).every((s) => typeof s === "number")) {
      throw vfail("patworks:metrics:DetectionScores", "Supply one continuous score per observation.");
    }
    const values = Float64Array.from(scores);
    const n = values.length;
    const truth = binaryColumn(isPositive, n, "isPositive");
    const noCall = options.noCall === undefined ? new Uint8Array(n) : binaryColumn(options.noCall, n, "noCall");
    if (calibrationUnit !== "row" && calibrationUnit !== "specimen") throw vfail("MATLAB:validators:mustBeMember", `calibrationUnit must be "row" or "specimen"; got ${shown(calibrationUnit)}.`);
    if (typeof calibrationCohort !== "string") throw vfail("MATLAB:validators:mustBeText", "calibrationCohort must be a cohort name.");
    if (threshold !== undefined && (typeof threshold !== "number" || Number.isNaN(threshold))) throw vfail("MATLAB:expectedNonNaN", "threshold must be a number (+Infinity calls nothing positive).");
    if (maxFalsePositiveRate !== undefined && !(typeof maxFalsePositiveRate === "number" && maxFalsePositiveRate >= 0 && maxFalsePositiveRate <= 1)) {
      throw vfail("MATLAB:notLessEqual", "maxFalsePositiveRate must be a number from 0 to 1.");
    }
    let cohort = detectionLabels(options.cohort ?? "calibration", "cohort", n);
    if (cohort.length === 1) cohort = Array(n).fill(cohort[0]);
    let originalRows = Array.from({ length: n }, (_, i) => i + 1);
    if (options.originalRows !== undefined) {
      const list = Array.from(options.originalRows ?? []);
      if (list.length !== n || !list.every((r) => Number.isInteger(r) && r > 0)) throw vfail("MATLAB:expectedInteger", "originalRows must be one positive whole number per row.");
      originalRows = list;
    }
    const seen = new Set(cohort.map((c, i) => JSON.stringify([c, originalRows[i]])));
    if (seen.size !== n) throw vfail("patworks:metrics:DetectionIdentity", "OriginalRows must be unique within each cohort.");
    const specimenIds = options.specimenIds === undefined ? null : detectionLabels(options.specimenIds, "specimenIds");
    if (specimenIds && specimenIds.length !== n) throw vfail("patworks:metrics:DetectionIdentity", "Supply one specimen identifier per observation.");
    const request = { cohort, calibrationCohort, calibrationUnit, specimenIds, noCall: Array.from(noCall), threshold: threshold ?? null, maxFalsePositiveRate: maxFalsePositiveRate ?? null };
    const text = validationCall("DETECTION_FAILED", () => xengine().detectionPerformance(truth, values, engineJSON(request)));
    const out = validationJSON(text);
    const rows = Array.from({ length: n }, (_, i) => ({
      cohort: cohort[i],
      originalRow: originalRows[i],
      truth: Boolean(truth[i]),
      score: values[i],
      noCall: Boolean(noCall[i]),
      ...(specimenIds ? { specimenId: specimenIds[i] } : {}),
      outcome: out.outcomes[i],
    }));
    const specimens = out.specimens
      ? out.specimens.specimenId.map((id, k) => ({
          cohort: out.specimens.cohort[k],
          specimenId: id,
          truth: out.specimens.truth[k],
          score: out.specimens.score[k],
          noCall: out.specimens.noCall[k],
          rows: out.specimens.rows[k],
          calledRows: out.specimens.calledRows[k],
          noCallRows: out.specimens.noCallRows[k],
          outcome: out.specimens.outcome[k],
        }))
      : null;
    const curves = out.curves.map(({ cohort: c, unit, rocArea, averagePrecision, ...points }) => ({ cohort: c, unit, points: Object.fromEntries(Object.entries(points).map(([k, v]) => [k, Float64Array.from(v)])), rocArea, averagePrecision }));
    return {
      threshold: out.threshold,
      selectionMethod: out.selectionMethod,
      calibrationCohort,
      calibrationUnit,
      maxFalsePositiveRate: maxFalsePositiveRate ?? null,
      summary: out.summary,
      rows,
      specimens,
      curves,
    };
  };
  return viaExtras(run, this, args);
}

// ---- pairedClassifierComparison

// A class label as text (PATworks labelColumn); "" for a missing prediction.
function pairLabel(value, allowMissing) {
  let label;
  if (value === null || value === undefined || (typeof value === "number" && Number.isNaN(value))) label = "";
  else if (typeof value === "number") label = matlabNumberLabel(value);
  else if (typeof value === "boolean") label = String(value);
  else if (typeof value === "string") label = value;
  else throw vfail("patworks:metrics:PairEvidence", "Use one number, boolean or string class label per held-out sample.");
  if (label === "" && !allowMissing) throw vfail("patworks:metrics:PairEvidence", "Every held-out sample needs a true class.");
  return label;
}

const pairKey = (row, name) => Object.keys(row).find((k) => k.toLowerCase() === name.toLowerCase());

// External predictions: rows { sampleId, observed, predicted, specimenId? }.
function externalEvidence(table) {
  if (!Array.isArray(table) || !table.length || !table.every((r) => r && typeof r === "object")) {
    throw vfail("patworks:metrics:PairEvidence", "An external table needs rows with sampleId, observed and predicted.");
  }
  const keys = ["sampleId", "observed", "predicted"].map((k) => pairKey(table[0], k));
  if (keys.some((k) => !k)) throw vfail("patworks:metrics:PairEvidence", "An external table needs sampleId, observed and predicted.");
  const specimenKey = pairKey(table[0], "specimenId");
  const id = (v, what) => {
    if (typeof v === "number" && Number.isFinite(v)) return matlabNumberLabel(v);
    if (typeof v === "string" && v !== "") return v;
    throw vfail("patworks:metrics:PairIdentity", `Supply a ${what} for each original observation.`);
  };
  const sampleIds = table.map((r) => id(r[keys[0]], "SampleID"));
  if (new Set(sampleIds).size !== sampleIds.length) {
    throw vfail("patworks:metrics:RepeatedAppearances", "Each SampleID may appear once: repeated predictions of one sample are not independent. Aggregate them (e.g. majority vote) first.");
  }
  return {
    sampleIds,
    specimenIds: specimenKey ? table.map((r) => id(r[specimenKey], "SpecimenID")) : null,
    observed: table.map((r) => pairLabel(r[keys[1]], false)),
    predicted: table.map((r) => pairLabel(r[keys[2]], true)),
    splitKey: null,
  };
}

// A crossValidate() result of a classifier pipeline (plsda(), simca(), knn(), discriminantAnalysis()), with the dataset it ran on.
function validationEvidence(cv, dataset, specimenIds) {
  if (!cv?.predictions?.labels || !Array.isArray(cv.foldIds)) {
    throw vfail("patworks:metrics:PairEvidence", cv?.predictions?.values ? "Supply classification results (compare regression models with pairedModelComparison)." : "Supply a completed crossValidate() result of a classifier pipeline, or a table of predictions.");
  }
  if (!(dataset instanceof Dataset) || !dataset.classes) throw vfail("patworks:metrics:PairEvidence", "Comparing crossValidate() results needs the dataset they ran on (options.dataset, with classes).");
  const ids = cv.predictions.ids;
  if (ids.length !== dataset.rows || ids.some((id, i) => id !== dataset.ids[i])) throw vfail("patworks:metrics:PairAlignment", "The cross-validation ran on other rows than options.dataset.");
  return {
    sampleIds: ids.slice(),
    specimenIds,
    observed: dataset.classes.map((c) => pairLabel(c, false)),
    predicted: cv.predictions.labels.map((p) => pairLabel(p, true)),
    // Fold ids as a canonical partition, so relabelled folds still match.
    splitKey: JSON.stringify([...new Set(cv.foldIds)].map((f) => cv.foldIds.flatMap((g, i) => (g === f ? [i] : []))).sort((x, y) => x[0] - y[0])),
  };
}

/**
 * McNemar's test of two classifiers on the same held-out samples
 * (patworks.metrics.pairedClassifierComparison): b = units only the
 * baseline A classifies correctly, c = units only the candidate B does;
 * exact two-sided binomial p-value, the mid-p variant (Fagerland, Lydersen
 * and Laake 2013) and the continuity-corrected chi-square, with both
 * models' accuracy, balanced accuracy and MCC and the differences B - A.
 *
 * `a`, `b`: two crossValidate() results of classifier pipelines (plsda(), simca(),
 * knn(), discriminantAnalysis()) on the same
 * folds (pass options.dataset, the dataset they ran on), or two tables of
 * rows { sampleId, observed, predicted, specimenId? } (one row per sample,
 * any order; a missing prediction, null or "", counts as wrong). With
 * specimen ids the unit is the specimen: its prediction is the class most
 * of its scans get (a tie gives no class). Options: dataset, specimenIds
 * (one per dataset row, with crossValidate results), modelNames (default
 * ["Baseline", "Candidate"]), classOrder.
 *
 * Returns { modelNames, unit, source, identity, summary, test, units,
 * appearances, confusionA, confusionB, classOrder }.
 */
export function pairedClassifierComparison(...args) {
  const run = async (a, b, options = {}) => {
    onlyOptions("pairedClassifierComparison()", options, ["dataset", "specimenIds", "modelNames", "classOrder"]);
    const names = options.modelNames === undefined ? ["Baseline", "Candidate"] : Array.from(options.modelNames);
    if (names.length !== 2 || !names.every((x) => typeof x === "string" && x.trim() !== "") || names[0] === names[1]) {
      throw vfail("patworks:metrics:PairNames", "Supply 2 distinct nonempty names for the models.");
    }
    let baseline;
    let candidate;
    let source;
    let identity = "sampleId";
    if (Array.isArray(a) && Array.isArray(b)) {
      if (options.dataset !== undefined || options.specimenIds !== undefined) throw vfail("patworks:metrics:PairIdentity", "Put the row identities in each external prediction table.");
      baseline = externalEvidence(a);
      candidate = externalEvidence(b);
      source = "external predictions";
    } else if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
      const dataset = options.dataset;
      let specimens = null;
      if (options.specimenIds !== undefined) {
        specimens = Array.from(options.specimenIds ?? [], (s) => (typeof s === "number" ? matlabNumberLabel(s) : String(s)));
        if (specimens.length !== dataset?.rows) throw vfail("patworks:metrics:PairIdentity", "Supply one specimen id per row of options.dataset.");
      }
      baseline = validationEvidence(a, dataset, specimens);
      candidate = validationEvidence(b, dataset, specimens);
      if (baseline.splitKey !== candidate.splitKey) throw vfail("patworks:metrics:PairSplits", "Both runs must use the same splits (the same training and test rows in every fold).");
      source = "cross-validation";
      identity = "row ids";
    } else {
      throw vfail("patworks:metrics:PairEvidence", "Supply two validation results or two external prediction tables.");
    }
    // Pair the scans by sample id.
    const position = new Map(candidate.sampleIds.map((id, i) => [id, i]));
    if (baseline.sampleIds.length !== candidate.sampleIds.length || !baseline.sampleIds.every((id) => position.has(id))) {
      throw vfail("patworks:metrics:PairAlignment", "The runs contain different held-out samples.");
    }
    const order = baseline.sampleIds.map((id) => position.get(id));
    if (Boolean(baseline.specimenIds) !== Boolean(candidate.specimenIds) || (baseline.specimenIds && baseline.specimenIds.some((s, i) => s !== candidate.specimenIds[order[i]]))) {
      throw vfail("patworks:metrics:PairIdentity", "Specimen IDs disagree for a matched sample.");
    }
    if (baseline.observed.some((o, i) => o !== candidate.observed[order[i]])) throw vfail("patworks:metrics:PairAlignment", "Paired true classes must agree.");
    const predictionB = order.map((k) => candidate.predicted[k]);
    let classOrder = null;
    if (options.classOrder !== undefined) {
      if (!options.classOrder || typeof options.classOrder.length !== "number") throw vfail("patworks:metrics:ClassOrder", "ClassOrder must be a vector of class labels.");
      classOrder = Array.from(options.classOrder, (c) => pairLabel(c, true));
    }
    const request = { sampleIds: baseline.sampleIds, specimenIds: baseline.specimenIds, observed: baseline.observed, predictionA: baseline.predicted, predictionB, classOrder };
    const r = validationJSON(validationCall("COMPARISON_FAILED", () => xengine().pairedClassifierComparison(JSON.stringify(request))));
    const t = r.test;
    const [accA, accB] = r.accuracy;
    const [balA, balB] = r.balancedAccuracy;
    const [mccA, mccB] = r.mcc;
    return {
      modelNames: names,
      unit: r.unit,
      source,
      identity,
      summary: {
        unit: r.unit,
        units: r.units.id.length,
        bothCorrect: r.bothCorrect,
        onlyACorrect: t.b,
        onlyBCorrect: t.c,
        bothWrong: r.bothWrong,
        pValueExact: t.pValueExact,
        pValueMidP: t.pValueMidP,
        chiSquareCC: t.chiSquareCC,
        pValueChiSquareCC: t.pValueChiSquareCC,
        accuracyA: accA,
        accuracyB: accB,
        deltaAccuracy: accB - accA,
        balancedAccuracyA: balA,
        balancedAccuracyB: balB,
        deltaBalancedAccuracy: balB - balA,
        mccA,
        mccB,
        deltaMCC: mccB - mccA,
      },
      test: { ...t, method: "McNemar: exact binomial (two-sided), mid-p (Fagerland et al. 2013) and continuity-corrected chi-square" },
      units: r.units.id.map((id, k) => ({ id, scans: r.units.scans[k], observed: r.units.observed[k], predictionA: r.units.predictionA[k], predictionB: r.units.predictionB[k], correctA: r.units.correctA[k], correctB: r.units.correctB[k] })),
      appearances: baseline.sampleIds.map((id, i) => ({ sampleId: id, ...(baseline.specimenIds ? { specimenId: baseline.specimenIds[i] } : {}), observed: baseline.observed[i], predictionA: baseline.predicted[i], predictionB: predictionB[i] })),
      confusionA: r.confusionA,
      confusionB: r.confusionB,
      classOrder: r.classOrder,
    };
  };
  return viaExtras(run, this, args);
}

// ---- modelContributions and plsInnerRelations (methods of a fitted pipeline)

const Y_SCORE_MODES = ["deflated", "unit-direction", "direct-scores", "projection"];

Object.assign(FittedPipeline.prototype, {
  /**
   * Split each row's Q and Hotelling T² over the model-input variables
   * (patworks.diagnostics.modelContributions): the signed residual (Q
   * amplitude, in the units of the preprocessed spectra) and the
   * normalized-score amplitude (T² amplitude, `(t ./ sd(T_cal)) W` with W the
   * orthonormal polar factor of the loadings), and their squares, whose row
   * sums are Q and T² (score variances on an N - 1 divisor, as
   * diagnostics()). One allocation of T², not a unique physical
   * attribution. pls() and pcr() (with intercept; read as the PCA of its X).
   * `convention`: "native" only ("vendor" is retired in PATworks).
   *
   * Returns { ids, axis (model-input axis), columns (0-based input columns),
   * qAmplitude, t2Amplitude, qContributions, t2Contributions (one
   * Float64Array per row), qResiduals, hotellingT2, scores, definedT2,
   * validComponents, convention, units }.
   */
  async modelContributions(dataset, options = {}) {
    onlyOptions("modelContributions()", options, ["convention"]);
    dataset = stableUntilLoaded(dataset);
    const { convention = "native" } = options;
    if (convention !== "native") throw vfail("patworks:diagnostics:NativeOnly", 'External contribution conventions are retired. Use convention "native".');
    requireLatent(this, "modelContributions()");
    if (this.modelType === "pcr" && !this.steps[this.steps.length - 1].fitIntercept) {
      throw vfail("patworks:outliers:UncenteredModel", "modelContributions() of pcr() needs fitIntercept: true: without centring the scores are not centred and T² is undefined.");
    }
    const X = modelInput(this, dataset, "modelContributions()");
    return withExtrasModel(this, (model) =>
      unpack(validationCall("DIAGNOSTICS_FAILED", () => model.modelContributions(X, dataset.rows)), (v, codes) => {
        const [n, p, a, defined] = v;
        let at = 4;
        const block = (count, width) => {
          const out = rowsOf2(v, count, width, at);
          at += count * width;
          return out;
        };
        const qAmplitude = block(n, p);
        const t2Amplitude = block(n, p);
        const qResiduals = v.slice(at, (at += n));
        const hotellingT2 = v.slice(at, (at += n));
        const scores = block(n, a);
        return {
          ids: dataset.ids.slice(),
          axis: Float64Array.from(this.outputAxis),
          columns: this.keptColumns.slice(),
          qAmplitude,
          t2Amplitude,
          qContributions: qAmplitude.map((row) => row.map((x) => x * x)),
          t2Contributions: t2Amplitude.map((row) => row.map((x) => x * x)),
          qResiduals,
          hotellingT2,
          scores,
          definedT2: defined === 1,
          validComponents: Array.from(codes, Boolean),
          convention,
          units: { qAmplitude: "original estimator-input units", t2Amplitude: "dimensionless normalized-score amplitudes" },
        };
      }),
    );
  },

  /**
   * X scores against response scores for each latent variable of a pls()
   * pipeline (patworks.diagnostics.plsInnerRelations), from the observed
   * responses of `dataset` (finite reference values needed). yScoreMode:
   * "deflated" (default; residual responses after the earlier LVs, divided
   * by q'q), "unit-direction" (divided by |q|), "direct-scores"
   * (unit-direction u against t scaled to unit calibration norm) or
   * "projection" (y pinv(q'), no deflation). `components`: 1-based LVs to
   * return (default all; earlier LVs are still deflated). Unstable
   * components, or those with a zero response loading, are invalid (NaN u).
   * With the default scores the calibration slope of u on t is close to 1
   * by construction: it is no evidence of good prediction.
   *
   * Returns { ids, components, xScores, yScores (one Float64Array per row,
   * one value per component), validComponents, invalidReasons, yScoreMode,
   * scoreDefinition, responseLoadings, rawResponseLoadings,
   * residualYSSBefore, residualYSSAfter, regressionMapRelativeResidual,
   * numComponentsTotal, numResponses }.
   */
  async plsInnerRelations(dataset, options = {}) {
    onlyOptions("plsInnerRelations()", options, ["components", "yScoreMode"]);
    dataset = stableUntilLoaded(dataset);
    const { yScoreMode = "deflated" } = options;
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (this.modelType !== "pls1") throw vfail("patworks:diagnostics:InvalidModel", `Inner relations require a continuous-response PLS model; this pipeline ends with ${MODELS[this.modelType].name}.`);
    if (!Y_SCORE_MODES.includes(yScoreMode)) throw vfail("MATLAB:validators:mustBeMember", `yScoreMode must be one of ${Y_SCORE_MODES.join(", ")}; got ${shown(yScoreMode)}.`);
    let components = new Float64Array(0);
    if (options.components !== undefined) {
      const list = Array.from(options.components ?? []);
      if (!list.length || !list.every((c) => Number.isInteger(c) && c >= 1 && c <= this.components) || new Set(list).size !== list.length) {
        throw vfail("patworks:diagnostics:InvalidComponent", "Components must be distinct one-based integers within the fitted model.");
      }
      components = Float64Array.from(list);
    }
    const X = modelInput(this, dataset, "plsInnerRelations()", { response: true });
    return withExtrasModel(this, (model) =>
      unpack(validationCall("DIAGNOSTICS_FAILED", () => model.innerRelations(X, dataset.rows, dataset.y, components, yScoreMode)), (v, codes, definition) => {
        const [n, k, total, mapResidual] = v;
        let at = 4;
        const chosen = Array.from(v.slice(at, (at += k)));
        const block = () => {
          const out = rowsOf2(v, n, k, at);
          at += n * k;
          return out;
        };
        const xScores = block();
        const yScores = block();
        const loadings = v.slice(at, (at += k));
        const before = block();
        const after = block();
        const valid = Array.from(codes, Boolean);
        return {
          ids: dataset.ids.slice(),
          components: chosen,
          xScores,
          yScores,
          validComponents: valid,
          invalidReasons: valid.map((ok) => (ok ? "" : "The fitted component is unstable or has zero response loading.")),
          yScoreMode,
          scoreDefinition: definition,
          responseLoadings: loadings,
          rawResponseLoadings: loadings.slice(),
          residualYSSBefore: before,
          residualYSSAfter: after,
          regressionMapRelativeResidual: mapResidual,
          numComponentsTotal: total,
          numResponses: 1,
        };
      }),
    );
  },
});

// ---- mccvOutlierMap

const MCCV_CATEGORIES = ["inlier", "y-error-suspect", "leverage-sensitive", "joint-outlier"];

/**
 * Find samples that predict badly whichever samples train the model
 * (patworks.outliers.mccvOutlierMap; Cao et al. 2010): `numResamples`
 * random splits (default 250, at least 20) train on `sampleFraction` of the
 * samples (or of whole groups; default 0.8, 0.5 to 0.95), refit `template`
 * and record every left-out sample's error yhat - y. Samples whose mean
 * absolute error or error SD lies above median + thresholdZ (default 3)
 * robust SDs (1.4826 MAD) are flagged: "y-error-suspect" (high mean
 * error), "leverage-sensitive" (high SD) or "joint-outlier" (both); samples
 * left out fewer than twice are never flagged.
 *
 * `template`: a number of components (PLS without scaling) or a pipeline
 * ending with pls(), pcr() or mlr(); a plain PLS fits min(A, n_train - 1,
 * p) components per split, a pipeline refits every step on each training
 * subset; a split that cannot be fitted is skipped (failedSplits).
 * `groups`: true (the dataset's groups) or one label per row (at least 4
 * groups). Splits come from MATLAB's mt19937ar stream (`seed`, default
 * 2300), not PATworks' mrg32k3a substreams: reproducible, but other splits
 * than PATworks draws.
 *
 * Returns { rows: [{ position, id, testCount, meanAbsError,
 * meanSignedError, errorSD, sampleRMSE, category }], flaggedIds, meanCutoff,
 * sdCutoff, thresholdZ, pooledRMSE, numResamples, sampleFraction, seed,
 * failedSplits, numTrainUnits, numUnits, errors (one Float64Array per row,
 * one value per split; NaN where it trained) }.
 */
export function mccvOutlierMap(...args) {
  const run = async (template, dataset, options = {}) => {
    onlyOptions("mccvOutlierMap()", options, ["numResamples", "sampleFraction", "groups", "thresholdZ", "seed"]);
    const { numResamples = 250, sampleFraction = 0.8, thresholdZ = 3, seed = 2300 } = options;
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "mccvOutlierMap() needs a dataset with reference values.");
    requireFinite(dataset, { response: true });
    if (!Number.isInteger(numResamples) || numResamples < 20) throw vfail("MATLAB:validators:mustBeGreaterThanOrEqual", `numResamples must be a whole number of at least 20; got ${shown(numResamples)}.`);
    if (typeof sampleFraction !== "number" || !(sampleFraction >= 0.5 && sampleFraction <= 0.95)) throw vfail("MATLAB:validators:mustBeGreaterThanOrEqual", `sampleFraction must lie from 0.5 to 0.95; got ${shown(sampleFraction)}.`);
    if (typeof thresholdZ !== "number" || !(thresholdZ > 0) || !Number.isFinite(thresholdZ)) throw vfail("MATLAB:validators:mustBePositive", `thresholdZ must be a positive finite number; got ${shown(thresholdZ)}.`);
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw vfail("MATLAB:validators:mustBeInteger", `seed must be a whole number from 0 to 4294967295; got ${shown(seed)}.`);
    let spec;
    if (typeof template === "number") {
      if (!Number.isInteger(template) || template < 1) throw new PatworksError("INVALID_ESTIMATOR", "A numeric template is a number of PLS components: a whole number of at least 1.");
      spec = { kind: "plain", components: template, scale: false };
    } else if (template instanceof Pipeline) {
      const pre = template.steps.slice(0, -1);
      const last = template.steps[template.steps.length - 1];
      // Selectors, orthogonal filters and the smoothers section's steps are chain items, which its engine does not refit.
      const chained = pre.find((s) => hasSelectorSteps([s]));
      if (chained) {
        throw new PatworksError(
          "UNSUPPORTED_PIPELINE",
          `${smootherOp(chained) ?? chained.op} is not available in mccvOutlierMap(), which refits plain preprocessing steps only (no selector, orthogonal filter or baseline/smoother of pw.fitStep); use a pipeline of those steps and pls(), pcr() or mlr().`,
        );
      }
      const model = { pls1: "pls", pcr: "pcr", mlr: "mlr" }[last.op];
      spec = pre.length === 0 && model === "pls"
        ? { kind: "plain", components: last.components, scale: last.scale ?? false }
        : { kind: "pipeline", steps: JSON.parse(engineSteps(pre)), model, components: last.components ?? 1, fitIntercept: last.fitIntercept ?? true, scale: last.scale ?? false };
    } else {
      throw new PatworksError("INVALID_ESTIMATOR", "template must be a number of PLS components or a pipeline ending with pls(), pcr() or mlr().");
    }
    let groups = null;
    if (options.groups !== undefined && options.groups !== null && options.groups !== false) {
      const labels = options.groups === true ? dataset.groups : Array.from(options.groups, (g) => (typeof g === "number" ? matlabNumberLabel(g) : String(g)));
      if (!labels) throw new PatworksError("NO_GROUPS", "groups: true needs a dataset with groups.");
      if (labels.length !== dataset.rows) throw vfail("patworks:outliers:GroupMismatch", `Groups must have one entry per sample (${dataset.rows}).`);
      const codes = new Map();
      groups = labels.map((g) => (codes.has(g) ? codes.get(g) : (codes.set(g, codes.size), codes.size - 1)));
    }
    const request = { numResamples, sampleFraction, groups, thresholdZ, seed };
    return unpack(
      validationCall("MCCV_FAILED", () => xengine().mccvOutlierMap(dataset.X, dataset.rows, dataset.cols, dataset.y, Float64Array.from(dataset.axis), JSON.stringify(spec), JSON.stringify(request))),
      (v, codes) => {
        const [n, B, meanCutoff, sdCutoff, pooledRMSE, failedSplits, numTrainUnits, numUnits] = v;
        let at = 8;
        const column = () => v.slice(at, (at += n));
        const [testCount, meanAbsError, meanSignedError, errorSD, sampleRMSE] = [column(), column(), column(), column(), column()];
        const errors = rowsOf2(v, n, B, at);
        const rows = dataset.ids.map((id, i) => ({ position: i, id, testCount: testCount[i], meanAbsError: meanAbsError[i], meanSignedError: meanSignedError[i], errorSD: errorSD[i], sampleRMSE: sampleRMSE[i], category: MCCV_CATEGORIES[codes[i]] }));
        return {
          rows,
          flaggedIds: rows.filter((r) => r.category !== "inlier").map((r) => r.id),
          meanCutoff,
          sdCutoff,
          thresholdZ,
          pooledRMSE,
          numResamples: B,
          sampleFraction,
          seed,
          failedSplits,
          numTrainUnits,
          numUnits,
          errors,
        };
      },
    );
  };
  return viaExtras(run, this, args);
}

// ---- challengeModel and compareChallenges

const CHALLENGE_KINDS = ["shift", "gain", "offset", "tilt", "broadening", "noise", "combined"];
const CHALLENGE_COMPONENTS = ["broadening", "shift", "gain", "offset", "tilt", "noise"];
const CHALLENGE_OPTIONS = ["limit", "criterion", "y", "response", "axis", "axisUnits", "requiredChannels", "edgePolicy", "mandatoryRange", "minCoverage", "calibration", "confidence", "noiseSD", "seed", "combination", "numRepeats", "repeatQuantile"];

function severityUnits(kind, axisUnits) {
  switch (kind) {
    case "shift":
      return axisUnits || "axis units";
    case "gain":
      return "relative gain (X multiplied by 1 + s)";
    case "offset":
      return "X units";
    case "tilt":
      return "X units at the upper axis end (-s at the lower end)";
    case "broadening":
      return axisUnits ? `FWHM in ${axisUnits}` : "FWHM in axis units";
    case "noise":
      return "noise SD in X units";
    default:
      return "common scale: each component's size is its Combination coefficient times s";
  }
}

// MATLAB's sprintf("%.<precision>g", x).
const sprintfG = (x, precision = 6) => (Number.isNaN(x) ? "NaN" : !Number.isFinite(x) ? (x > 0 ? "Inf" : "-Inf") : x === 0 ? "0" : formatG(x, precision));

// PATworks' Interpretation sentence of a boundary row.
function boundaryText(b) {
  const g = (x) => sprintfG(x, 6);
  switch (b.kind) {
    case "nominal-fails":
      return "nominal does not pass: no passing range";
    case "unresolved":
      return `passes up to the tested extreme ${g(b.testedExtreme)}; the limit is unresolved`;
    case "untested":
      return "not tested on this side";
    default: {
      let text = `passes to ${g(b.lastPassingSeverity)}, ${b.kind === "unevaluated" ? "is unevaluated" : "fails"} at ${g(b.firstFailingSeverity)}`;
      if (b.passesBeyondFailure > 0) text += `; ${b.passesBeyondFailure} later pass(es) do not extend the range`;
      return text;
    }
  }
}

// Predict a block of rows; rows whose preprocessing fails (a flat spectrum
// before SNV, a non-finite step output) give NaN, as a NaN prediction does
// in PATworks.
async function challengePredict(model, dataset) {
  try {
    return Float64Array.from((await model.predict(dataset)).values);
  } catch (error) {
    if (!(error instanceof PatworksError) || !["FLAT_SPECTRUM", "NON_FINITE_OUTPUT"].includes(error.code) || dataset.rows === 1) {
      if (dataset.rows === 1 && error instanceof PatworksError && ["FLAT_SPECTRUM", "NON_FINITE_OUTPUT"].includes(error.code)) return Float64Array.of(NaN);
      throw error;
    }
    const out = new Float64Array(dataset.rows);
    for (let i = 0; i < dataset.rows; i++) out[i] = (await challengePredict(model, dataset.take([i])))[0];
    return out;
  }
}

async function challengeDiagnostics(model, dataset, confidence) {
  try {
    const d = await model.diagnostics(dataset, { confidence });
    return { t2: Float64Array.from(d.rows, (r) => r.t2), q: Float64Array.from(d.rows, (r) => r.q) };
  } catch (error) {
    if (!(error instanceof PatworksError) || !["FLAT_SPECTRUM", "NON_FINITE_OUTPUT"].includes(error.code)) throw error;
    const t2 = new Float64Array(dataset.rows).fill(NaN);
    const q = new Float64Array(dataset.rows).fill(NaN);
    for (let i = 0; i < dataset.rows; i++) {
      try {
        const d = await model.diagnostics(dataset.take([i]), { confidence });
        t2[i] = d.rows[0].t2;
        q[i] = d.rows[0].q;
      } catch (inner) {
        if (!(inner instanceof PatworksError) || !["FLAT_SPECTRUM", "NON_FINITE_OUTPUT"].includes(inner.code)) throw inner;
      }
    }
    return { t2, q };
  }
}

/**
 * Challenge a fitted procedure with one controlled instrument disturbance
 * swept both ways (patworks.validation.challengeModel): every size in
 * `severity` (sorted, duplicates removed, 0 added) is applied to the raw
 * spectra of `dataset`, each copy is predicted by the unchanged `model` and
 * judged against one prespecified `limit` (required). disturbance:
 * "shift" (axis units; linear interpolation, lost channels never
 * extrapolated), "gain" (X (1 + s)), "offset" (X + s), "tilt" (X + s z, z
 * from -1 to +1 along the axis), "broadening" (Gaussian line shape of FWHM
 * s), "noise" (Gaussian noise of SD s) or "combined" (`combination`:
 * { component: size per unit severity }, applied in the order broadening,
 * shift, gain, offset, tilt, noise).
 *
 * Options (PATworks' names in camelCase): criterion "MaxAbsChange"
 * (default) or "MaxRMSEP"; y (references, one per row, NaN = none; default
 * the dataset's reference values, null for none); response (1); axis
 * (default the dataset's axis); axisUnits (default the dataset's);
 * requiredChannels (0-based columns or a boolean mask; checked: changing
 * any other channel must not move a prediction); edgePolicy "abstain"
 * (default) or "error"; mandatoryRange [low, high]; minCoverage (1);
 * calibration (the model's own calibration rows: T² and Q alarms against
 * the model's limits at `confidence`, default 0.95; pls() and pcr() with
 * intercept); noiseSD (detector noise at every size, one seeded draw);
 * seed (2300); numRepeats (1) and repeatQuantile (0.95).
 *
 * The random draws come from MATLAB's mt19937ar stream, not PATworks'
 * mrg32k3a substreams (see the README): the same draws at every severity,
 * repeat 1 equal to the single-repeat study, but other numbers than PATworks.
 *
 * Returns { summary (one row per severity: severity, status "pass" /
 * "fail" / "unevaluated", failureReason, numPredicted, numAbstained,
 * numNonFinite, coverage, lostChannels, bias, rmsep, meanChange,
 * maxAbsChange, worstSample (1-based), criterionValue, numFailedSamples,
 * numAlarms, numSilentFailures, detection, ...), boundaries (lower and
 * upper rows with interpretation), passingRange, qualified,
 * mandatoryFailures, severity, ids, originalPrediction,
 * challengedPrediction, change, failedSample, t2, q, alarm (each
 * [severity][repeat] -> one value per row), abstained (per severity),
 * diagnosticsAvailable, limits, lostChannelIndex, edgeChannelIndex
 * (0-based, per severity), repeatCriterion, nominalIdentityError, design }.
 */
/** A fitted classifier predicts labels, not the numbers these validations perturb: a typed refusal naming the model. */
function refuseClassifierModel(model, where) {
  if (model instanceof FittedClassifier || model instanceof FittedNativeClassifier) {
    throw new PatworksError("UNSUPPORTED_MODEL", `${where} needs a fitted regression model (numeric predictions); a ${model.steps[model.steps.length - 1].op}() pipeline predicts class labels.`);
  }
}

export function challengeModel(...args) {
  const run = async (model, dataset, disturbance, severity, options = {}) => {
    onlyOptions("challengeModel()", options, CHALLENGE_OPTIONS);
    if (options.limit === undefined || typeof options.limit !== "number" || !Number.isFinite(options.limit) || !(options.limit > 0)) {
      throw vfail("patworks:validation:InvalidLimit", "Give the prespecified criterion limit as limit, a positive finite number.");
    }
    if (!model || typeof model.predict !== "function" || ("model" in model && !model.model) || ("handle" in model && !model.handle)) {
      throw vfail("patworks:validation:UnfittedModel", "Supply a fitted pipeline (or bias-corrected model) with a predict method.");
    }
    refuseClassifierModel(model, "challengeModel()");
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "challengeModel() needs a dataset of raw held-out spectra.");
    requireFinite(dataset);
    if (!CHALLENGE_KINDS.includes(disturbance)) throw vfail("MATLAB:validators:mustBeMember", `disturbance must be one of ${CHALLENGE_KINDS.join(", ")}; got ${shown(disturbance)}.`);
    const grid = typeof severity === "number" ? [severity] : Array.from(severity ?? []);
    if (!grid.length || !grid.every((s) => typeof s === "number" && Number.isFinite(s))) throw vfail("MATLAB:validators:mustBeFinite", "severity must be one or more finite numbers.");
    const {
      criterion = "MaxAbsChange",
      response = 1,
      edgePolicy = "abstain",
      minCoverage = 1,
      confidence = 0.95,
      noiseSD = 0,
      seed = 2300,
      numRepeats = 1,
      repeatQuantile = 0.95,
    } = options;
    if (criterion !== "MaxAbsChange" && criterion !== "MaxRMSEP") throw vfail("MATLAB:validators:mustBeMember", `criterion must be "MaxAbsChange" or "MaxRMSEP"; got ${shown(criterion)}.`);
    if (edgePolicy !== "abstain" && edgePolicy !== "error") throw vfail("MATLAB:validators:mustBeMember", `edgePolicy must be "abstain" or "error"; got ${shown(edgePolicy)}.`);
    if (!Number.isInteger(response) || response < 1) throw vfail("MATLAB:validators:mustBePositive", "response must be a whole number of at least 1.");
    checkConfidence(confidence);
    for (const [name, value, ok] of [
      ["minCoverage", minCoverage, typeof minCoverage === "number" && minCoverage >= 0 && minCoverage <= 1],
      ["noiseSD", noiseSD, typeof noiseSD === "number" && Number.isFinite(noiseSD) && noiseSD >= 0],
      ["seed", seed, Number.isInteger(seed) && seed >= 0 && seed <= 4294967295],
      ["numRepeats", numRepeats, Number.isInteger(numRepeats) && numRepeats >= 1],
      ["repeatQuantile", repeatQuantile, typeof repeatQuantile === "number" && repeatQuantile > 0 && repeatQuantile <= 1],
    ]) {
      if (!ok) throw vfail("MATLAB:validators:mustBeInRange", `${name} is out of range; got ${shown(value)}.`);
    }
    const n = dataset.rows;
    const p = dataset.cols;
    const axis = options.axis === undefined ? Float64Array.from(dataset.axis) : Float64Array.from(options.axis ?? []);
    if (axis.length !== p) throw vfail("patworks:validation:AxisMismatch", `Axis length (${axis.length}) must match spectral width (${p}).`);
    const axisUnits = options.axisUnits ?? dataset.axisUnit ?? "";
    let y = null;
    if (options.y === undefined) y = Float64Array.from(dataset.y);
    else if (options.y !== null) {
      y = Float64Array.from(options.y, (v) => (typeof v === "number" ? v : NaN));
      if (y.length !== n) throw vfail("patworks:validation:ResponseMismatch", `y must have one reference per row of X (${n}), got ${y.length} values.`);
    }
    let required = null;
    if (options.requiredChannels !== undefined && options.requiredChannels !== null) {
      const list = Array.from(options.requiredChannels);
      if (list.length === p && list.every((v) => typeof v === "boolean")) required = list.map(Number);
      else if (list.every((v) => Number.isInteger(v) && v >= 0 && v < p)) {
        required = new Array(p).fill(0);
        list.forEach((j) => (required[j] = 1));
      } else {
        throw vfail("patworks:validation:InvalidRequiredChannels", `requiredChannels must be 0-based channel indices in 0..${p - 1} or a boolean mask of ${p} channels.`);
      }
    }
    let mandatoryRange = null;
    if (options.mandatoryRange !== undefined && options.mandatoryRange !== null) {
      mandatoryRange = Array.from(options.mandatoryRange);
      if (mandatoryRange.length !== 2 || mandatoryRange.some((v) => typeof v !== "number" || Number.isNaN(v)) || mandatoryRange[0] > 0 || mandatoryRange[1] < 0) {
        throw vfail("patworks:validation:InvalidMandatoryRange", "mandatoryRange must be [low, high] with low <= 0 <= high.");
      }
    }
    const combination = options.combination ?? {};
    if (typeof combination !== "object" || Array.isArray(combination)) throw vfail("patworks:validation:InvalidCombination", "combination must be an object { component: coefficient }.");
    for (const [key, value] of Object.entries(combination)) {
      if (typeof value !== "number" || !Number.isFinite(value)) throw vfail("patworks:validation:InvalidCombination", `combination.${key} must be a real, finite number (its size per unit severity).`);
    }
    const request = {
      limit: options.limit,
      criterion,
      y: y ? Array.from(y, (v) => (Number.isFinite(v) ? v : null)) : null,
      axis: Array.from(axis),
      required,
      edgePolicy,
      mandatoryRange,
      minCoverage,
      noiseSD,
      seed,
      combination,
      numRepeats,
      repeatQuantile,
    };
    const json = engineJSON(request);
    const plan = validationCall("CHALLENGE_FAILED", () => new (xengine().ChallengePlan)(dataset.X, n, p, disturbance, Float64Array.from(grid), json));
    try {
      const withX = (X) => new Dataset({ ...dataset, X });
      // Original predictions of the undisturbed spectra.
      const original = await challengePredict(model, dataset);
      if (original.length !== n || response > 1) {
        throw vfail("patworks:validation:InvalidResponse", `MODEL returned ${original.length}-by-1 predictions for ${n} rows; response ${response} is not available.`);
      }
      // A channel declared not required must not move any prediction.
      const probe = plan.probe();
      if (probe.length) {
        const probed = await challengePredict(model, withX(probe));
        const tolerance = 1e-9 * Math.max(1, ...Array.from(original, Math.abs).filter(Number.isFinite));
        if (probed.length !== n || probed.some((v, i) => !(Math.abs(v - original[i]) <= tolerance) && !(Number.isNaN(v) && Number.isNaN(original[i])))) {
          throw vfail("patworks:validation:RequiredChannelsInfluence", "The predictions change when channels outside requiredChannels change: the procedure uses them. Declare every channel it uses as required.");
        }
      }
      // T² and Q against the model's own limits.
      let limits = { t2: NaN, q: NaN, confidence };
      let diagnostics = false;
      if (options.calibration !== undefined && options.calibration !== null) {
        const cal = options.calibration;
        if (!(cal instanceof Dataset) || cal.cols !== p) throw vfail("patworks:validation:CalibrationMismatch", `calibration must be a dataset with ${p} channels, the width of X.`);
        if (!(model instanceof FittedPipeline) || model.modelType === "mlr" || (model.modelType === "pcr" && !model.steps[model.steps.length - 1].fitIntercept)) {
          throw vfail("patworks:validation:DiagnosticsUnavailable", "T² and Q limits need a fitted pls() or pcr() pipeline (with intercept) and its calibration rows.");
        }
        let own;
        try {
          own = await model.diagnostics(cal, { confidence, cohort: "calibration" });
        } catch (error) {
          if (error instanceof PatworksError && error.code === "NOT_CALIBRATION") {
            throw vfail("patworks:validation:CalibrationMismatch", "calibration must be the rows the model was fitted on (same ids, order and spectra): the T² and Q limits are the model's own.");
          }
          throw error;
        }
        limits = { t2: own.limits.t2, q: own.limits.q, confidence };
        diagnostics = true;
      }
      const S = plan.grid.length;
      const R = numRepeats;
      const computed = plan.computedRepeats;
      const challenged = new Float64Array(n * S * R).fill(NaN);
      const t2 = diagnostics ? new Float64Array(n * S * R).fill(NaN) : new Float64Array(0);
      const q = diagnostics ? new Float64Array(n * S * R).fill(NaN) : new Float64Array(0);
      for (let r = 1; r <= computed; r++) {
        for (let k = 0; k < S; k++) {
          if (plan.abstains(k)) continue;
          const disturbed = withX(validationCall("CHALLENGE_FAILED", () => plan.disturbed(k, r)));
          challenged.set(await challengePredict(model, disturbed), (k * R + r - 1) * n);
          if (diagnostics) {
            const d = await challengeDiagnostics(model, disturbed, confidence);
            t2.set(d.t2, (k * R + r - 1) * n);
            q.set(d.q, (k * R + r - 1) * n);
          }
        }
      }
      // Without a random element one repeat is computed and copied.
      for (let r = computed; r < R; r++) {
        for (let k = 0; k < S; k++) {
          challenged.copyWithin((k * R + r) * n, k * R * n, k * R * n + n);
          if (diagnostics) {
            t2.copyWithin((k * R + r) * n, k * R * n, k * R * n + n);
            q.copyWithin((k * R + r) * n, k * R * n, k * R * n + n);
          }
        }
      }
      const out = validationCall("CHALLENGE_FAILED", () => plan.summarize(original, challenged, t2, q, limits.t2, limits.q));
      let judged;
      let codes;
      try {
        judged = validationJSON(out.text);
        codes = out.codes;
      } finally {
        out.free();
      }
      const total = n * S * R;
      const cube = (values, map = (x) => x) => Array.from({ length: S }, (_, k) => Array.from({ length: R }, (_, r) => map(values.slice((k * R + r) * n, (k * R + r + 1) * n))));
      const flags = (offset) => cube(codes.subarray(offset, offset + total), (v) => Array.from(v, Boolean));
      const gridValues = Array.from(plan.grid);
      const design = {
        study: "challengeModel",
        disturbance,
        severityUnits: severityUnits(disturbance, axisUnits),
        combination: Object.fromEntries(CHALLENGE_COMPONENTS.map((c, j) => [c, plan.coefficients[j]])),
        order: CHALLENGE_COMPONENTS.join(" -> "),
        severity: gridValues,
        nominalAdded: plan.nominalAdded,
        axis: Array.from(axis),
        axisUnits,
        interpolation: "shift: linear on Axis; broadening: Gaussian kernel on Axis truncated at 8 sigma and renormalised at the axis ends; no extrapolation, no wrapping",
        requiredChannels: Array.from(plan.required, Boolean),
        edgePolicy,
        criterion,
        limit: options.limit,
        mandatoryRange: Array.from(plan.mandatory),
        minCoverage,
        response,
        noiseSD,
        seed,
        numRepeats: R,
        repeatQuantile,
        randomStream: "mt19937ar (Seed); repeat r: NoiseSD from block 2r-1, the noise component from block 2r of n x p standard normals (inverse normal CDF of rand); the same draws at every severity",
        confidence,
        diagnostics: diagnostics ? "Hotelling T² (prediction limit) and Q (Jackson-Mudholkar) of the fitted model" : "none",
        numSamples: n,
        numChannels: p,
        dataFingerprint: Array.from(plan.fingerprint),
        references: y ? Array.from(y) : null,
      };
      return {
        summary: judged.summary,
        boundaries: judged.boundaries.map(({ kind, ...b }) => ({ ...b, interpretation: boundaryText({ kind, ...b }) })),
        passingRange: judged.passingRange,
        qualified: judged.qualified,
        mandatoryFailures: judged.mandatoryFailures,
        severity: gridValues,
        ids: dataset.ids.slice(),
        originalPrediction: original,
        challengedPrediction: cube(challenged),
        change: cube(challenged, (v) => v.map((x, i) => x - original[i])),
        abstained: gridValues.map((_, k) => plan.abstains(k)),
        failedSample: flags(0),
        t2: diagnostics ? cube(t2) : null,
        q: diagnostics ? cube(q) : null,
        alarm: flags(total),
        diagnosticsAvailable: diagnostics,
        limits,
        lostChannelIndex: gridValues.map((_, k) => Array.from(plan.lost(k))),
        edgeChannelIndex: gridValues.map((_, k) => Array.from(plan.edge(k))),
        repeatCriterion: gridValues.map((_, k) => Float64Array.from(judged.repeatCriterion.slice(k * R, (k + 1) * R))),
        nominalIdentityError: judged.nominalIdentityError,
        design: frozenCopy(design),
      };
    } finally {
      plan.free();
    }
  };
  return viaExtras(run, this, args);
}

// Whether two values are equal, NaN equal to NaN (MATLAB isequaln).
function equalN(a, b) {
  if (typeof a === "number" && typeof b === "number") return a === b || (Number.isNaN(a) && Number.isNaN(b));
  if (Array.isArray(a) || ArrayBuffer.isView(a)) return (Array.isArray(b) || ArrayBuffer.isView(b)) && a.length === b.length && Array.from(a).every((v, i) => equalN(v, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => equalN(a[k], b[k]));
  }
  return a === b;
}

const CHALLENGE_DESIGN_FIELDS = ["disturbance", "combination", "severity", "axis", "axisUnits", "edgePolicy", "criterion", "limit", "mandatoryRange", "minCoverage", "noiseSD", "seed", "numRepeats", "repeatQuantile", "confidence", "numSamples", "numChannels", "dataFingerprint", "references"];

/**
 * Compare two procedures challenged with the same disturbances
 * (patworks.validation.compareChallenges): a procedure that does not pass
 * every severity in the mandatory range is disqualified, however low its
 * nominal RMSEP; the qualified ones are ordered by nominal RMSEP. `a`, `b`:
 * results of challengeModel() on the same specimens, disturbance, grid,
 * noise, seed and rules (CHALLENGE_MISMATCH otherwise; their required
 * channels may differ). `names` (default ["A", "B"]).
 *
 * Returns { procedures: [{ procedure, qualified, mandatoryTested,
 * mandatoryPassed, firstMandatoryFailure, nominalRMSEP, nominalCoverage,
 * lowerPassing, upperPassing, rank }], bySeverity, recommended, decision,
 * rule, design }.
 */
export function compareChallenges(...args) {
  const run = async (a, b, options = {}) => {
    onlyOptions("compareChallenges()", options, ["names"]);
    const names = options.names === undefined ? ["A", "B"] : Array.from(options.names);
    if (names.length !== 2 || names[0] === names[1] || !names.every((x) => typeof x === "string" && x.length > 0)) {
      throw vfail("patworks:validation:InvalidNames", "names must be two different, nonempty procedure names.");
    }
    [a, b].forEach((r, k) => {
      if (!r || r.design?.study !== "challengeModel" || !Array.isArray(r.summary) || !Array.isArray(r.passingRange)) {
        throw vfail("patworks:validation:InvalidChallengeResult", `The result for ${names[k]} is not a result of challengeModel().`);
      }
    });
    const different = CHALLENGE_DESIGN_FIELDS.filter((f) => !equalN(a.design[f], b.design[f]));
    if (different.length) {
      throw vfail("patworks:validation:ChallengeMismatch", `The two challenges differ in ${different.join(", ")}. Compare procedures on the same specimens, disturbances, seed and assessment rules.`);
    }
    const grid = a.design.severity;
    const nominal = grid.indexOf(0);
    const finite = (v) => (Number.isFinite(v) ? v : null);
    const request = {
      grid,
      mandatory: a.design.mandatoryRange,
      procedures: [a, b].map((r) => ({ statuses: r.summary.map((s) => s.status), nominalRMSEP: finite(r.summary[nominal].rmsep), nominalCoverage: finite(r.summary[nominal].coverage), passingRange: r.passingRange.map(finite) })),
    };
    const out = validationJSON(validationCall("COMPARISON_FAILED", () => xengine().compareChallenges(engineJSON(request))));
    const rows = out.procedures.map((row, k) => ({ procedure: names[k], ...row }));
    const recommended = out.recommended === null ? "" : names[out.recommended];
    const g = (x) => sprintfG(x, 6);
    const g4 = (x) => sprintfG(x, 4);
    let decision;
    const [qa, qb] = rows.map((r) => r.qualified);
    if (!qa && !qb) {
      decision = `Neither procedure qualifies: ${names[0]} fails at severity ${g(rows[0].firstMandatoryFailure)} and ${names[1]} at ${g(rows[1].firstMandatoryFailure)} inside the mandatory range.`;
    } else if (!qa || !qb) {
      const out_ = qa ? 1 : 0;
      decision = `${names[out_]} is disqualified (fails at severity ${g(rows[out_].firstMandatoryFailure)} inside the mandatory range`;
      const [mine, theirs] = [rows[out_].nominalRMSEP, rows[1 - out_].nominalRMSEP];
      if (Number.isFinite(mine) && Number.isFinite(theirs) && mine < theirs) decision += `, despite its lower nominal RMSEP ${g4(mine)} < ${g4(theirs)}`;
      decision += `); ${recommended} is preferred.`;
    } else if (recommended) {
      decision = `Both procedures qualify; ${recommended} has the lower nominal RMSEP.`;
    } else {
      decision = "Both procedures qualify; nominal RMSEP does not order them.";
    }
    return {
      procedures: rows,
      bySeverity: grid.map((s, k) => ({
        severity: s,
        statusA: a.summary[k].status,
        statusB: b.summary[k].status,
        criterionA: a.summary[k].criterionValue,
        criterionB: b.summary[k].criterionValue,
        coverageA: a.summary[k].coverage,
        coverageB: b.summary[k].coverage,
        silentA: a.summary[k].numSilentFailures,
        silentB: b.summary[k].numSilentFailures,
      })),
      recommended,
      decision,
      rule: "A procedure that does not pass every severity in the mandatory range is disqualified; qualified procedures are ordered by nominal RMSEP. Counts of criteria or severities passed are never used to rank.",
      design: a.design,
    };
  };
  return viaExtras(run, this, args);
}

// ================================================== end of the validation group

// ================================================== validation group, part 2: spectral precision, uncertainty propagation, precision report
//
// Wave 7: patworks.validation.assessSpectralPrecision,
// writeSpectralPrecisionReport (as content: no files) and
// propagateSpectralUncertainty (Rust: patworks_core::{spectral_precision,
// uncertainty_propagation}; bindings: crates/patworks-wasm/src/precision.rs).
// All in the extras module. Uses the helpers of the validation group above
// (vfail, validationJSON, engineJSON).

const PRECISION_CODES = {
  "patworks:validation:Simulations": "INVALID_OPTION",
  "patworks:validation:Limit": "INVALID_OPTION",
  "patworks:validation:Cost": "INVALID_OPTION",
  "patworks:validation:Input": "INVALID_INPUT",
  "patworks:validation:AxisMismatch": "AXIS_MISMATCH",
  "patworks:validation:ScanAlignment": "SCAN_ALIGNMENT",
  "patworks:validation:ScanID": "DUPLICATE_ID",
  "patworks:validation:Material": "INVALID_STUDY",
  "patworks:validation:Identity": "INVALID_STUDY",
  "patworks:validation:AcquisitionOrder": "INVALID_STUDY",
  "patworks:validation:Mapping": "INVALID_STUDY",
  "patworks:validation:NestedIdentity": "NESTED_IDENTITY",
  "patworks:validation:NoScans": "NO_SCANS",
  "patworks:validation:Condition": "UNKNOWN_CONDITION",
  "patworks:validation:Model": "INVALID_MODEL",
  "patworks:validation:PrecisionResult": "INVALID_OPTION",
  "patworks:validation:UnfittedModel": "NOT_FITTED",
  "patworks:validation:NoiseDimension": "SHAPE_MISMATCH",
  "patworks:validation:DrawOrder": "ENGINE_FAILED",
};

/** A PatworksError of this section, typed by its PATworks id (kept in details.id). */
function pfail(id, message, details = {}) {
  return new PatworksError(PRECISION_CODES[id] ?? VALIDATION_CODES[id] ?? "INVALID_OPTION", message, { id, ...details });
}

function precisionCall(code, run) {
  try {
    return run();
  } catch (error) {
    if (error instanceof PatworksError) throw error;
    const message = error?.message ?? String(error);
    const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
    if (!id) throw new PatworksError(code, message);
    throw pfail(id, message.replace(/ \((patworks:[\w:]+|MATLAB:[\w:]+)\)$/, ""));
  }
}

// ---- assessSpectralPrecision

const PRECISION_FACTORS = ["Preparation", "Day", "Analyst", "Instrument", "Lab"];
const STUDY_FIELDS = ["Material", "Level", "ScanID", "Condition", ...PRECISION_FACTORS, "AcquisitionOrder", "ExclusionReason"];
const PRECISION_OPTIONS = [
  "model", "responseNames", "responseUnits", "units", "axis", "axisName", "axisUnits", "scansPerResult", "preparationsPerResult", "scope",
  "targetSD", "cost", "baselineCondition", "numSimulations", "seed", "confidence", "columnMap", "spectralIntervals", "maxMemoryMB", "byMaterial",
];

/** A study as columns: an object of arrays, or an array of row objects. */
function studyColumns(study) {
  if (Array.isArray(study)) {
    if (!study.every((row) => row && typeof row === "object" && !Array.isArray(row))) throw pfail("patworks:validation:Input", "Supply the study as an object of columns or an array of row objects.");
    const names = [...new Set(study.flatMap((row) => Object.keys(row)))];
    return { columns: Object.fromEntries(names.map((name) => [name, study.map((row) => row[name])])), rows: study.length };
  }
  if (study && typeof study === "object" && !ArrayBuffer.isView(study)) {
    const entries = Object.entries(study);
    for (const [name, values] of entries) {
      if (!values || typeof values === "string" || typeof values.length !== "number") throw pfail("patworks:validation:Input", `Study column ${name} must be an array with one entry per scan.`);
    }
    const heights = new Set(entries.map(([, v]) => v.length));
    if (heights.size > 1) throw pfail("patworks:validation:Input", "Every study column must have the same number of rows.");
    return { columns: Object.fromEntries(entries.map(([k, v]) => [k, Array.from(v)])), rows: entries.length ? entries[0][1].length : 0 };
  }
  throw pfail("patworks:validation:Input", "Supply the study as an object of columns or an array of row objects.");
}

// PATworks identifiers(): numbers as "%.17g" text, empty text and NaN missing (null).
function studyIdentifiers(values, name, allowMissing) {
  const labels = values.map((v) => {
    if (typeof v === "number") return Number.isFinite(v) ? sprintfG(v, 17) : null;
    if (typeof v === "boolean") return v ? "1" : "0";
    if (typeof v === "bigint") return String(v);
    if (typeof v === "string") return v.trim() === "" ? null : v;
    if (v === null || v === undefined) return null;
    throw pfail("patworks:validation:Identity", `${name} requires one ID (text or number) per row.`);
  });
  if (!allowMissing && labels.some((l) => l === null)) throw pfail("patworks:validation:Identity", `${name} requires a nonmissing ID per row.`);
  return labels;
}

function acquisitionOrder(values) {
  if (values.every((v) => v instanceof Date || v === null || v === undefined) && values.some((v) => v instanceof Date)) {
    const times = values.map((v) => (v instanceof Date ? v.getTime() / 1000 : NaN));
    const first = Math.min(...times.filter(Number.isFinite));
    return times.map((t) => (Number.isFinite(t) ? t - first : NaN));
  }
  if (!values.every((v) => typeof v === "number" || v === null || v === undefined)) {
    throw pfail("patworks:validation:AcquisitionOrder", "AcquisitionOrder must be numeric or Date values.");
  }
  return values.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : NaN));
}

function positiveWholeList(value, name) {
  const list = typeof value === "number" ? [value] : Array.from(value ?? []);
  if (!list.length || !list.every((v) => Number.isInteger(v) && v >= 1)) throw pfail("MATLAB:validators:mustBePositive", `${name} must be one or more positive whole numbers.`);
  return list;
}

/**
 * Repeatability and reproducibility of spectra, and of the results a fixed
 * model predicts from them (patworks.validation.assessSpectralPrecision):
 * at every wavelength, how much of the variation between replicate scans of
 * one material comes from rescanning, fresh preparations, days, analysts,
 * instruments and laboratories (method of moments on pairs of scans of one
 * material, signed and nonnegative components), the precision of a result
 * that averages m scans on k preparations at each scope, an averaging check
 * of consecutive rescans, contrasts between conditions, a planning grid and
 * a recommendation.
 *
 * `X`: a Dataset or a matrix ({ X, rows, cols } or rows; non-finite rows
 * are excluded, with a reason). `study`: one row per scan, as an object of
 * columns or an array of row objects, with PATworks' column names Material
 * (or Level), ScanID, Preparation, Day, Analyst, Instrument, Lab,
 * Condition, AcquisitionOrder (numbers or Dates), ExclusionReason (rename
 * yours with `columnMap`, e.g. { Material: "Blend" }). With a Dataset and a
 * ScanID column the study is joined on the dataset's ids. Options (PATworks'
 * defaults): model (a fitted pipeline, or p x q coefficients as rows, one
 * column as a plain array; never refitted), responseNames, responseUnits,
 * units, axis, axisName, axisUnits, scansPerResult ([1, 2, 4, 8]),
 * preparationsPerResult ([1]), scope ("repeatability"), targetSD (NaN),
 * cost ([NaN, NaN]: [preparation, scan]), baselineCondition,
 * numSimulations (200; 0 = point estimates), seed (150), confidence
 * (0.95), spectralIntervals (false), maxMemoryMB (accepted; the port works
 * channel by channel), byMaterial (false).
 *
 * Returns PATworks' result with camelCase names: { design, exclusions,
 * observations, components, precision, averagingCheck, contrasts, response
 * { components, precision, averagingCheck, contrasts }, planning,
 * recommendation, byMaterial, options, axis, axisName, axisUnits, units,
 * responseNames, responseUnits }; tables are arrays of row objects, spectra
 * arrays of p numbers, row indices 0-based.
 */
export function assessSpectralPrecision(...args) {
  const run = async (X, study, options = {}) => {
    onlyOptions("assessSpectralPrecision()", options, PRECISION_OPTIONS, ["spectralIntervals", "byMaterial"]);
    const {
      responseUnits = "result units",
      units = "signal units",
      scope = "repeatability",
      targetSD = NaN,
      cost = [NaN, NaN],
      numSimulations = 200,
      seed = 150,
      confidence = 0.95,
      spectralIntervals = false,
      maxMemoryMB = 256,
      byMaterial = false,
      baselineCondition = "",
    } = options;
    if (!["scan", "repeatability", "intermediate", "reproducibility"].includes(scope)) throw pfail("MATLAB:validators:mustBeMember", `scope must be "scan", "repeatability", "intermediate" or "reproducibility"; got ${shown(scope)}.`);
    if (!Number.isInteger(numSimulations) || numSimulations < 0) throw pfail("MATLAB:validators:mustBeNonnegative", "numSimulations must be a whole number of at least 0.");
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw pfail("MATLAB:validators:mustBeLessThanOrEqual", "seed must be a whole number from 0 to 4294967295.");
    if (typeof targetSD !== "number") throw pfail("patworks:validation:Limit", "TargetSD must be NaN (none) or a positive finite SD.");
    const costs = Array.from(cost ?? []);
    if (costs.length !== 2 || !costs.every((c) => typeof c === "number")) throw pfail("patworks:validation:Cost", "Cost must be [NaN NaN] or two positive finite costs [preparation scan].");
    if (typeof maxMemoryMB !== "number" || !Number.isFinite(maxMemoryMB) || maxMemoryMB <= 0) throw pfail("MATLAB:validators:mustBePositive", "maxMemoryMB must be a positive number.");
    if (typeof baselineCondition !== "string") throw pfail("MATLAB:validators:mustBeText", "baselineCondition must be a condition name.");
    checkConfidence(confidence);
    const scans = positiveWholeList(options.scansPerResult ?? [1, 2, 4, 8], "scansPerResult");
    const preps = positiveWholeList(options.preparationsPerResult ?? [1], "preparationsPerResult");
    // Spectra (as alignStudy).
    let spectra;
    let dataset = null;
    if (X instanceof Dataset) {
      dataset = X;
      spectra = { X: X.X, rows: X.rows, cols: X.cols, axis: Float64Array.from(X.axis), axisName: X.axisName ?? "Variable", axisUnits: X.axisUnit ?? "" };
    } else {
      let m;
      try {
        m = matrixInput(X, "X");
      } catch {
        throw pfail("patworks:validation:Input", "X must be a real numeric matrix (scans in rows) or a Dataset.");
      }
      spectra = { ...m, axis: Float64Array.from({ length: m.cols }, (_, j) => j + 1), axisName: "Variable", axisUnits: "" };
    }
    const n = spectra.rows;
    const p = spectra.cols;
    if (n < 2 || p < 1) throw pfail("patworks:validation:Input", "Supply at least two scans and one spectral variable.");
    if (options.axis !== undefined && options.axis !== null) {
      const axis = Array.from(options.axis ?? []);
      if (axis.length !== p || !axis.every((v) => typeof v === "number" && Number.isFinite(v))) throw pfail("patworks:validation:AxisMismatch", `Axis must hold one finite value per spectral variable (${p}).`);
      spectra.axis = Float64Array.from(axis);
    }
    if (options.axisName) spectra.axisName = options.axisName;
    if (options.axisUnits) spectra.axisUnits = options.axisUnits;
    if (study === undefined || study === null) throw pfail("patworks:validation:Input", "Supply a study table with one row per scan.");
    let { columns, rows: height } = studyColumns(study);
    // ColumnMap.
    const mapping = options.columnMap ?? {};
    if (typeof mapping !== "object" || Array.isArray(mapping)) throw pfail("patworks:validation:Mapping", `Use canonical study field names in ColumnMap (${STUDY_FIELDS.join(", ")}).`);
    const canonical = Object.keys(mapping);
    if (canonical.length) {
      if (!canonical.every((c) => STUDY_FIELDS.includes(c))) throw pfail("patworks:validation:Mapping", `Use canonical study field names in ColumnMap (${STUDY_FIELDS.join(", ")}).`);
      const original = Object.values(mapping);
      if (new Set(original).size !== original.length || !original.every((o) => typeof o === "string" && o in columns)) throw pfail("patworks:validation:Mapping", "Each mapped source column must exist and be unique.");
      const renamed = { ...columns };
      original.forEach((o) => delete renamed[o]);
      canonical.forEach((c, k) => (renamed[c] = columns[original[k]]));
      columns = renamed;
    }
    let alignment = "row order";
    if (dataset && "ScanID" in columns) {
      const keys = studyIdentifiers(columns.ScanID, "ScanID", false);
      const ids = dataset.ids.map(String);
      const where = new Map(keys.map((k, i) => [k, i]));
      const found = ids.filter((id) => where.has(id)).length;
      if (where.size !== keys.length || height !== n || found !== n) {
        throw pfail("patworks:validation:ScanAlignment", `Each SampleID of X must match exactly one study ScanID (${n} scans, ${height} study rows, ${found} matched).`);
      }
      const order = ids.map((id) => where.get(id));
      columns = Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, order.map((i) => v[i])]));
      alignment = "joined on ScanID = SampleID";
    }
    if (height !== n) throw pfail("patworks:validation:ScanAlignment", `The study has ${height} rows for ${n} scans; supply one row per scan.`);
    if (!("Material" in columns)) {
      if ("Level" in columns) columns.Material = columns.Level;
      else throw pfail("patworks:validation:Material", "Supply a Material column: only scans of a common material are contrasted.");
    }
    const factors = {};
    for (const f of PRECISION_FACTORS) if (f in columns) factors[f] = studyIdentifiers(columns[f], f, true);
    const scanId = "ScanID" in columns ? studyIdentifiers(columns.ScanID, "ScanID", false) : Array.from({ length: n }, (_, i) => String(i + 1));
    if (new Set(scanId).size !== n) throw pfail("patworks:validation:ScanID", "Each physical observation requires a unique ScanID.");
    const condition = "Condition" in columns ? studyIdentifiers(columns.Condition, "Condition", false) : new Array(n).fill("all");
    const material = studyIdentifiers(columns.Material, "Material", true);
    const order = "AcquisitionOrder" in columns ? acquisitionOrder(columns.AcquisitionOrder) : Array.from({ length: n }, (_, i) => i + 1);
    const exclusion = "ExclusionReason" in columns ? columns.ExclusionReason.map((r) => (r === null || r === undefined ? "" : String(r).trim())) : new Array(n).fill("");
    const studyJSON = engineJSON({
      material,
      scanId,
      condition,
      factors,
      order: order.map((v) => (Number.isFinite(v) ? v : null)),
      exclusion,
      alignment,
      orderBasis: "AcquisitionOrder" in columns ? "AcquisitionOrder" : "row order",
    });
    // Option checks first, as PATworks (NumSimulations, TargetSD, Cost), then the model.
    if (numSimulations === 1) throw pfail("patworks:validation:Simulations", "Use zero for point estimates or at least two bootstrap draws.");
    if (!Number.isNaN(targetSD) && !(Number.isFinite(targetSD) && targetSD > 0)) throw pfail("patworks:validation:Limit", "TargetSD must be NaN (none) or a positive finite SD.");
    if (!(costs.every(Number.isNaN) || costs.every((c) => Number.isFinite(c) && c > 0))) throw pfail("patworks:validation:Cost", "Cost must be [NaN NaN] or two positive finite costs [preparation scan].");
    const model = options.model ?? null;
    let kind = "none";
    let values = new Float64Array(0);
    let q = 0;
    let modelText = "";
    if (model !== null) {
      if (typeof model.predict === "function") {
        if (("model" in model && !model.model) || ("handle" in model && !model.handle)) throw pfail("patworks:validation:Model", "Model must be a fitted model or Pipeline with predict, or a coefficient matrix.");
        const used = Array.from(precisionCall("PRECISION_FAILED", () => xengine().spectralPrecisionUsed(spectra.X, n, p, studyJSON)));
        const keep = used.flatMap((u, i) => (u ? [i] : []));
        if (keep.length) {
          const input = dataset
            ? dataset.take(keep)
            : new Dataset({
                name: "scans",
                axis: Float64Array.from(options.axis ?? model.axis ?? spectra.axis),
                axisName: spectra.axisName,
                axisUnit: model.axisUnit ?? spectra.axisUnits,
                responseName: "",
                responseUnit: "",
                X: Float64Array.from(keep.flatMap((i) => Array.from(spectra.X.subarray(i * p, (i + 1) * p)))),
                y: new Float64Array(keep.length).fill(NaN),
                ids: keep.map((i) => String(i + 1)),
                roles: new Array(keep.length).fill("test"),
                sourceRows: keep,
                source: {},
              });
          let out;
          try {
            out = await model.predict(input);
          } catch (error) {
            throw pfail("patworks:validation:Model", `The model could not predict the study scans: ${error?.message ?? error}`);
          }
          values = Float64Array.from(out?.values ?? out ?? []);
          q = values.length / keep.length;
          if (!Number.isInteger(q) || q < 1 || !values.every(Number.isFinite)) throw pfail("patworks:validation:Model", "The model must return one finite prediction row per scan.");
        } else {
          q = 1;
        }
        kind = "predictions";
        modelText = model.constructor?.name ?? "model";
      } else {
        let m;
        if (ArrayBuffer.isView(model) || (Array.isArray(model) && model.every((v) => typeof v === "number"))) m = { X: Float64Array.from(model), rows: model.length, cols: 1 };
        else {
          try {
            m = matrixInput(model, "model");
          } catch {
            throw pfail("patworks:validation:Model", "Model must be a fitted model or Pipeline with predict, or a coefficient matrix.");
          }
        }
        if (m.rows !== p || m.cols < 1 || !m.X.every(Number.isFinite)) throw pfail("patworks:validation:Model", `Coefficients must be a finite p-by-q matrix (p = ${p}).`);
        kind = "coefficients";
        values = m.X;
        q = m.cols;
      }
    }
    const responseNames = options.responseNames === undefined ? [] : typeof options.responseNames === "string" ? [options.responseNames] : Array.from(options.responseNames);
    const request = engineJSON({
      scansPerResult: scans,
      preparationsPerResult: preps,
      scope,
      targetSD: Number.isNaN(targetSD) ? null : targetSD,
      cost: costs.map((c) => (Number.isNaN(c) ? null : c)),
      baselineCondition,
      numSimulations,
      seed,
      confidence,
      spectralIntervals,
      byMaterial,
      responseNames,
      responseUnits,
      units,
      axis: Array.from(spectra.axis),
      axisName: spectra.axisName,
      axisUnits: spectra.axisUnits,
    });
    const text = precisionCall("PRECISION_FAILED", () => xengine().assessSpectralPrecision(spectra.X, n, p, studyJSON, kind, values, q, request));
    const result = validationJSON(text);
    if (modelText) result.options.model = modelText;
    result.options.maxMemoryMB = maxMemoryMB;
    result.options.columnMap = { ...mapping };
    if (dataset) result.observations.forEach((o) => (o.sampleId = dataset.ids[o.originalRow]));
    return result;
  };
  return viaExtras(run, this, args);
}

// ---- writeSpectralPrecisionReport (content, no files)

const REPORT_HEADINGS = { sd: "SD", rmsSD: "RMSSD", df: "DF", scanId: "ScanID", targetSD: "TargetSD", floorSD: "FloorSD", singleScanSD: "SingleScanSD", maxScansSD: "MaxScansSD", sampleId: "SampleID" };
const reportHeading = (key) => REPORT_HEADINGS[key] ?? key[0].toUpperCase() + key.slice(1);

/** HTML-escaped text (PATworks escapeHTML). */
const escapeHTML = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// One CSV cell: numbers as %.15g (NaN, Inf as MATLAB writes them), booleans 1/0, text quoted when needed.
function csvCell(value) {
  if (typeof value === "number") return sprintfG(value, 15);
  if (typeof value === "boolean") return value ? "1" : "0";
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvTable(table) {
  const lines = [table.columns.map(reportHeading).join(",")];
  for (const row of table.rows) lines.push(table.columns.map((c) => csvCell(row[c])).join(","));
  return lines.join("\n") + "\n";
}

function htmlTable(table) {
  const lines = [`<div class="scroll"><table><thead><tr>${table.columns.map((c) => `<th>${escapeHTML(reportHeading(c))}</th>`).join("")}</tr></thead><tbody>`];
  for (const row of table.rows) {
    const cells = table.columns.map((c) => {
      const v = row[c];
      if (typeof v === "number") return Number.isNaN(v) ? "N/E" : sprintfG(v, 5);
      return escapeHTML(v === null || v === undefined ? "" : v);
    });
    lines.push(`<tr>${cells.map((v) => `<td>${v}</td>`).join("")}</tr>`);
  }
  lines.push("</tbody></table></div>");
  return lines;
}

const REPORT_STYLE = [
  "<style>",
  ":root{--pw-blue:#4e79a7;--pw-orange:#f28e2b;--pw-green:#59a14f;--pw-red:#e15759;--pw-viridis-dark:#440154;--pw-viridis-teal:#21918c;--pw-ink:#16222d;--pw-muted:#546575;--pw-border:#d5dee7;--pw-bg:#f8fafc;--pw-card:#ffffff}",
  "*{box-sizing:border-box}",
  "body{font:15.5px/1.55 'Helvetica Neue',Helvetica,system-ui,-apple-system,sans-serif;color:var(--pw-ink);background:var(--pw-bg);max-width:74rem;margin:0 auto;padding:2rem 1.25rem 3rem}",
  "h1{font-size:1.75rem;margin:0 0 .65rem;padding-bottom:.55rem;border-bottom:3px solid var(--pw-blue);letter-spacing:-.01em}",
  "h2{font-size:1.25rem;margin:1.75rem 0 .6rem;color:var(--pw-viridis-dark)}",
  "p,li{color:var(--pw-ink)}a{color:var(--pw-blue);text-decoration:none;font-weight:500}a:hover{text-decoration:underline}",
  "table{width:100%;border-collapse:collapse;background:var(--pw-card);border:1px solid var(--pw-border);border-radius:6px;overflow:hidden;margin:.85rem 0 1.35rem;font-variant-numeric:tabular-nums}",
  "thead th{background:#eef3f8;color:var(--pw-ink);font-weight:600;border-bottom:2px solid var(--pw-border);padding:.55rem .8rem;text-align:right}",
  "td{padding:.48rem .8rem;border-bottom:1px solid #e6edf3;text-align:right}",
  "th:first-child,td:first-child{text-align:left}",
  "tbody tr:hover{background:#f4f8fc}",
  "figure{background:var(--pw-card);border:1px solid var(--pw-border);border-radius:8px;padding:.85rem;margin:1.1rem 0;box-shadow:0 1px 3px rgba(22,34,45,.04)}",
  "figcaption{font-size:.9rem;color:var(--pw-muted);margin-top:.45rem}",
  "img{max-width:100%;height:auto;display:block;margin:0 auto;border-radius:4px}",
  "code{font-family:ui-monospace,Consolas,monospace;font-size:.9em;background:#eef3f8;padding:.12rem .35rem;border-radius:4px;overflow-wrap:anywhere}",
  ".scroll{overflow-x:auto}",
  "</style>",
].join("\n");

const columnsOf = (rows, fallback) => (rows.length ? Object.keys(rows[0]).filter((k) => !Array.isArray(rows[0][k])) : fallback);
const tableOf = (rows, columns) => ({ columns: columns ?? columnsOf(rows, []), rows });

/**
 * The report of an assessSpectralPrecision result
 * (patworks.validation.writeSpectralPrecisionReport), as content to save
 * or download instead of a folder: { html (index.html), files ({ name:
 * text }: index.html, settings.json and one CSV per table, PATworks' file
 * names), tables (the CSV names, in PATworks' order), figures ([]: the
 * plots are not ported) }. CSV numbers have 15 significant digits,
 * booleans are 1/0, row indices 0-based; the HTML is PATworks' page
 * (recommendation, design notes, summary tables with N/E for not
 * estimable, the list of evidence files). options: includePlots (accepted,
 * no figures).
 */
export function writeSpectralPrecisionReport(assessment, options = {}) {
  onlyOptions("writeSpectralPrecisionReport()", options, ["includePlots"], ["includePlots"]);
  const required = ["components", "precision", "planning", "recommendation", "design", "exclusions", "observations", "averagingCheck", "contrasts", "response", "axis", "units", "options"];
  if (!assessment || typeof assessment !== "object" || !required.every((k) => k in assessment)) throw pfail("patworks:validation:PrecisionResult", "Supply a result of assessSpectralPrecision.");
  const a = assessment;
  const mean = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN);
  const components = tableOf(
    a.components.map((c) => ({ condition: c.condition, source: c.source, groups: c.groups, varying: c.varying, estimable: c.estimable, meanVariance: c.meanVariance, share: c.share, rmsSD: Math.sqrt(c.meanVariance), boundaryShare: mean(c.boundary.map(Number)) })),
    ["condition", "source", "groups", "varying", "estimable", "meanVariance", "share", "rmsSD", "boundaryShare"],
  );
  const precision = tableOf(a.precision.map(({ condition, scope, preparations, scans, estimable, includes, rmsSD, reason }) => ({ condition, scope, preparations, scans, estimable, includes, rmsSD, reason })), ["condition", "scope", "preparations", "scans", "estimable", "includes", "rmsSD", "reason"]);
  const contrasts = a.contrasts.length
    ? tableOf(a.contrasts.map(({ baseline, condition, source, materials, unmatchedMaterials, estimable, meanSignedDifference, meanDifference }) => ({ baseline, condition, source, materials, unmatchedMaterials, estimable, meanSignedDifference, meanDifference })))
    : null;
  const spectra = [];
  for (const c of a.components) a.axis.forEach((x, j) => spectra.push({ condition: c.condition, source: c.source, axis: x, sd: c.sd[j], lower: c.lower[j], upper: c.upper[j] }));
  const entry = (name, file, title, table) => ({ name, file, title, table });
  const list = [
    entry("Recommendation", "recommendation.csv", "Recommendation", tableOf(a.recommendation)),
    entry("Planning", "planning.csv", "Planning grid", tableOf(a.planning)),
    entry("DesignCounts", "design-counts.csv", "Design counts", tableOf(a.design.counts)),
    entry("DesignSources", "design-sources.csv", "Design: sources", tableOf(a.design.sources)),
    entry("Exclusions", "exclusions.csv", "Exclusions", tableOf(a.exclusions, ["originalRow", "scanId", "condition", "reason"])),
    entry("Components", "components.csv", "Spectral components (channel means)", components),
    entry("Precision", "precision.csv", "Spectral precision (RMS over channels)", precision),
    entry("Spectra", "sd-spectra.csv", "SD spectra by source", tableOf(spectra, ["condition", "source", "axis", "sd", "lower", "upper"])),
    entry("AveragingCheck", "averaging-check.csv", "Averaging check (spectra)", tableOf(a.averagingCheck)),
    entry("Contrasts", "contrasts.csv", "Condition contrasts (channel means)", contrasts),
  ];
  const r = a.response;
  if (r.components.length) {
    list.push(
      entry("ResponseComponents", "response-components.csv", "Response components", tableOf(r.components)),
      entry("ResponsePrecision", "response-precision.csv", "Response precision", tableOf(r.precision)),
      entry("ResponseAveragingCheck", "response-averaging-check.csv", "Averaging check (responses)", tableOf(r.averagingCheck)),
      entry("ResponseContrasts", "response-contrasts.csv", "Response condition contrasts", r.contrasts.length ? tableOf(r.contrasts) : null),
    );
  }
  if (a.byMaterial && a.byMaterial.components.length) {
    const m = a.byMaterial.components.map((c) => ({ condition: c.condition, material: c.material, source: c.source, estimable: c.estimable, meanVariance: c.meanVariance, share: c.share, rmsSD: Math.sqrt(c.meanVariance) }));
    list.push(entry("MaterialComponents", "material-components.csv", "Spectral components by material", tableOf(m)), entry("Homogeneity", "homogeneity.csv", "Homogeneity across materials", tableOf(a.byMaterial.homogeneity)));
    if (a.byMaterial.response.components.length) list.push(entry("MaterialResponseComponents", "material-response-components.csv", "Response components by material", tableOf(a.byMaterial.response.components)));
  }
  const conditions = [...new Set(a.components.map((c) => c.condition))];
  const o = a.options;
  const html = [
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Spectral precision</title>`,
    REPORT_STYLE,
    "</head><body>",
    "<h1>Spectral repeatability and reproducibility</h1>",
    `<p>${a.observations.length} scans used, ${a.exclusions.length} excluded, ${conditions.length} condition(s), ${a.axis.length} spectral channels in ${escapeHTML(a.units)}. Planning scope is ${escapeHTML(o.scope)}. Method of moments on pairs of scans of one material; signed estimates can be negative, reported variances are nonnegative. N/E means not estimable.</p>`,
    "<h2>Recommendation</h2>",
  ];
  for (const k of a.recommendation) html.push(`<p><strong>${escapeHTML(`${k.condition}, ${k.quantity}`)}:</strong> ${escapeHTML(k.decision)}</p>`);
  for (const note of a.design.notes) html.push(`<p>${escapeHTML(note)}</p>`);
  const shownTables = ["Recommendation", "Planning", "Components", "Precision", "DesignCounts", "DesignSources", "ResponseComponents", "ResponsePrecision", "AveragingCheck", "ResponseAveragingCheck", "Contrasts", "ResponseContrasts", "Homogeneity", "Exclusions"];
  for (const name of shownTables) {
    const e = list.find((t) => t.name === name);
    if (!e || !e.table || !e.table.rows.length) continue;
    html.push(`<h2>${e.title}</h2>`, ...htmlTable(e.table));
  }
  html.push("<h2>Evidence and settings</h2><ul>");
  const files = {};
  const tables = [];
  for (const e of list) {
    if (!e.table || !e.table.columns.length) continue;
    files[e.file] = csvTable(e.table);
    tables.push(e.file);
    html.push(`<li><a href="${e.file}">${escapeHTML(e.title)}</a></li>`);
  }
  files["settings.json"] = JSON.stringify(o, (k, v) => (typeof v === "number" && !Number.isFinite(v) ? null : v), 2) + "\n";
  html.push(`<li><a href="settings.json">Settings</a></li></ul></body></html>`);
  const page = html.join("\n") + "\n";
  files["index.html"] = page;
  return { html: page, files, tables, figures: [] };
}

// ---- propagateSpectralUncertainty

const PROPAGATION_OPTIONS = ["noiseSD", "shiftSD", "baselineOffsetSD", "baselineSlopeSD", "multiplicativeSD", "axis", "numSimulations", "confidence", "decomposeVariance", "seed", "maxBatchRows"];

/**
 * Simulate how instrument errors propagate into predictions
 * (patworks.validation.propagateSpectralUncertainty): every spectrum of
 * `X` (a Dataset, or a matrix with `axis`) gets random detector noise
 * (noiseSD, one value or one per channel), a horizontal shift (shiftSD,
 * axis units; second-order Taylor expansion along the axis), a baseline
 * offset and tilt (baselineOffsetSD, baselineSlopeSD over the axis scaled
 * to [-1, 1]) and a multiplicative gain (multiplicativeSD); `model` (a
 * fitted pipeline, or anything with predict(dataset) -> { values })
 * predicts every perturbed copy. Options (PATworks' defaults): the SDs (0),
 * axis (the dataset's), numSimulations (500, at least 20), confidence
 * (0.95), decomposeVariance (true: each perturbation alone, up to 250
 * copies), seed (2300), maxBatchRows (4096 rows per predict call).
 *
 * Returns { nominalPrediction, monteCarloMean, totalAnalyticalSD,
 * perturbationBias, intervalLower, intervalUpper (Float64Arrays, one value
 * per spectrum; arrays of q-value rows for several responses), confidence,
 * components { noiseSD, shiftSD, baselineSD, multiplicativeSD },
 * summaryTable (per response: totalAnalyticalRMSD, noiseRMSD, shiftRMSD,
 * baselineRMSD, multiplicativeRMSD, meanAbsBias), numSimulations, seed,
 * ids }. Draws come from MATLAB's mt19937ar stream (see the README), not
 * PATworks' mrg32k3a substreams.
 */
export function propagateSpectralUncertainty(...args) {
  const run = async (model, X, options = {}) => {
    onlyOptions("propagateSpectralUncertainty()", options, PROPAGATION_OPTIONS, ["decomposeVariance"]);
    if (!model || typeof model.predict !== "function" || ("model" in model && !model.model) || ("handle" in model && !model.handle)) {
      throw pfail("patworks:validation:UnfittedModel", "Supply a fitted scalar estimator or Pipeline with a predict method.");
    }
    refuseClassifierModel(model, "propagateSpectralUncertainty()");
    let dataset;
    if (X instanceof Dataset) {
      requireFinite(X);
      dataset = X;
    } else {
      const m = matrixInput(X, "X");
      if (!m.rows || !m.cols) throw new PatworksError("EMPTY", "X is empty.");
      if (!m.X.every(Number.isFinite)) throw new PatworksError("NON_FINITE", "X must hold finite numbers only.");
      const axis = Float64Array.from(options.axis ?? model.axis ?? Array.from({ length: m.cols }, (_, j) => j + 1));
      dataset = new Dataset({ name: "spectra", axis, axisName: "Variable", axisUnit: model.axisUnit ?? "", responseName: "", responseUnit: "", X: m.X, y: new Float64Array(m.rows).fill(NaN), ids: Array.from({ length: m.rows }, (_, i) => String(i + 1)), roles: new Array(m.rows).fill("test"), sourceRows: Array.from({ length: m.rows }, (_, i) => i), source: {} });
    }
    const n = dataset.rows;
    const p = dataset.cols;
    const axis = options.axis === undefined ? Array.from(dataset.axis) : Array.from(options.axis ?? []);
    if (axis.length !== p || !axis.every((v) => typeof v === "number" && Number.isFinite(v))) throw pfail("patworks:validation:AxisMismatch", `Axis length (${axis.length}) must match spectral width (${p}).`);
    const { shiftSD = 0, baselineOffsetSD = 0, baselineSlopeSD = 0, multiplicativeSD = 0, numSimulations = 500, confidence = 0.95, decomposeVariance = true, seed = 2300, maxBatchRows = 4096 } = options;
    const noiseSD = typeof options.noiseSD === "number" || options.noiseSD === undefined ? [options.noiseSD ?? 0] : Array.from(options.noiseSD);
    for (const [name, value] of [["shiftSD", shiftSD], ["baselineOffsetSD", baselineOffsetSD], ["baselineSlopeSD", baselineSlopeSD], ["multiplicativeSD", multiplicativeSD], ...noiseSD.map((v) => ["noiseSD", v])]) {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw pfail("MATLAB:validators:mustBeNonnegative", `${name} must be finite and at least 0; got ${shown(value)}.`);
    }
    if (noiseSD.length !== 1 && noiseSD.length !== p) throw pfail("patworks:validation:NoiseDimension", `NoiseSD must be scalar or match spectral width (${p}).`);
    if (!Number.isInteger(numSimulations) || numSimulations < 20) throw pfail("MATLAB:validators:mustBeGreaterThanOrEqual", "numSimulations must be a whole number of at least 20.");
    if (!Number.isInteger(maxBatchRows) || maxBatchRows < 32) throw pfail("MATLAB:validators:mustBeGreaterThanOrEqual", "maxBatchRows must be a whole number of at least 32.");
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw pfail("MATLAB:validators:mustBeLessThanOrEqual", "seed must be a whole number from 0 to 4294967295.");
    checkConfidence(confidence);
    const request = engineJSON({ noiseSD, shiftSD, baselineOffsetSD, baselineSlopeSD, multiplicativeSD, axis, numSimulations, confidence, decomposeVariance, seed, maxBatchRows });
    const plan = precisionCall("PROPAGATION_FAILED", () => new (xengine().PropagationPlan)(dataset.X, n, p, request));
    try {
      const predictValues = async (ds) => Float64Array.from((await model.predict(ds)).values);
      const nominal = await predictValues(dataset);
      const q = nominal.length / n;
      if (!Number.isInteger(q) || q < 1) throw pfail("patworks:validation:UnfittedModel", "The model must return one prediction row per spectrum.");
      const stages = plan.stages;
      const copies = Array.from(plan.copies);
      const perBatch = plan.copiesPerBatch;
      const total = copies.reduce((s, b) => s + b, 0);
      const draws = new Float64Array(total * n * q);
      let at = 0;
      for (let s = 0; s < stages.length; s++) {
        for (let done = 0; done < copies[s]; ) {
          const m = Math.min(perBatch, copies[s] - done);
          const stacked = precisionCall("PROPAGATION_FAILED", () => plan.perturbed(s, m));
          const batch = new Dataset({ ...dataset, X: stacked, y: new Float64Array(n * m).fill(NaN), ids: Array.from({ length: n * m }, (_, i) => `${dataset.ids[i % n]}#${Math.floor(i / n) + done + 1}`), roles: new Array(n * m).fill("test"), sourceRows: Array.from({ length: n * m }, (_, i) => i % n), groups: null, classes: null });
          const values = await predictValues(batch);
          if (values.length !== n * m * q) throw pfail("patworks:validation:UnfittedModel", "The model must return one prediction row per spectrum.");
          draws.set(values, at);
          at += values.length;
          done += m;
        }
      }
      const s = validationJSON(precisionCall("PROPAGATION_FAILED", () => plan.summarize(nominal, q, draws)));
      const shape = (v) => (q === 1 ? Float64Array.from(v) : rowsOf2(Float64Array.from(v), n, q));
      return {
        nominalPrediction: shape(nominal),
        monteCarloMean: shape(s.mean),
        totalAnalyticalSD: shape(s.sd),
        perturbationBias: shape(s.bias),
        intervalLower: shape(s.lower),
        intervalUpper: shape(s.upper),
        confidence,
        components: { noiseSD: shape(s.noiseSD), shiftSD: shape(s.shiftSD), baselineSD: shape(s.baselineSD), multiplicativeSD: shape(s.multiplicativeSD) },
        summaryTable: s.table.map((r, k) => ({ response: k + 1, totalAnalyticalRMSD: r[0], noiseRMSD: r[1], shiftRMSD: r[2], baselineRMSD: r[3], multiplicativeRMSD: r[4], meanAbsBias: r[5] })),
        numSimulations,
        seed,
        ids: dataset.ids.slice(),
      };
    } finally {
      plan.free();
    }
  };
  return viaExtras(run, this, args);
}

// ================================================== end of the validation group, part 2

// ------------------------------------------------------------------ PLS family: bias correction, fold-local selectors, interval PLS
//
// Ports of patworks.regression.BiasCorrectedRegressor and correctBias,
// patworks.featureSelection.FoldPLSSelector and IntervalPLSSelector (as
// pipeline steps, refitted inside every training fold), and
// patworks.modelSelection.intervalPLSSearch, multiIntervalPLSSearch and
// intervalSteps. Window and variable indices are 0-based.

const SELECTOR_OPS = ["FoldPLSSelector", "IntervalPLSSelector", "CARSSelector", "MCUVESelector", "SPASelector"];

/**
 * Whether a list of steps needs the engine's chain (extras module): a
 * selector that learns from the responses, an orthogonal filter (see the
 * orthogonal filters section), or a step of the baselines and smoothers
 * section.
 */
function hasSelectorSteps(steps) {
  return steps.some((s) => isSelectorStep(s) || isOrthogonalStep(s)) || hasSmootherSteps(steps); // smoothers: chain items too
}

/** Whether `step` is one of the selector steps (any case, with or without "patworks.featureSelection."). */
function isSelectorStep(step) {
  return SELECTOR_OPS.some((name) => name.toLowerCase() === String(step?.op ?? "").replace(/^patworks\.featureSelection\./, "").toLowerCase());
}

/** Refuse selector steps where only plain preprocessing runs (plsda() pipelines, plsdaPathSearch, the deletion refit, batchMonitor). */
function refuseSelectorSteps(steps, where) {
  const found = steps.find(isSelectorStep);
  if (found) {
    throw new PatworksError(
      "UNSUPPORTED_PIPELINE",
      `${found.op} is not available in ${where}, which runs plain preprocessing steps only (no selector is refitted there): use it in a pls(), pcr() or mlr() pipeline, or select the variables first (carsSelect, mcuveSelect, spaSelect, or a fitted regression pipeline's selectors) and keep them with selectFeatures.`,
    );
  }
}

/**
 * Numbers of these options must be finite: JSON (how options reach the
 * engine) writes Infinity and NaN as null, which reads as "not given".
 */
function requireFiniteNumbers(name, value, path = name) {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new PatworksError("INVALID_OPTION", `${path} must be a finite number; got ${value}.`);
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) requireFiniteNumbers(name, item, `${path}.${key}`);
  }
}

/** JSON of an engine request, refusing non-finite numbers (see requireFiniteNumbers). */
function strictJSON(name, value) {
  requireFiniteNumbers(name, value);
  return JSON.stringify(value);
}

/**
 * LV counts as PATworks' `Components`: the list of counts to try, or one
 * number for that count alone (Components=2 tries 2 LV, not 1..2). Each a
 * whole number from 1 to 1e9 (the engine's bound); nothing is built from a
 * count's size.
 */
function countList(name, components) {
  const list = typeof components === "number" ? [components] : Array.isArray(components) || ArrayBuffer.isView(components) ? Array.from(components) : null;
  if (!list?.length || !list.every((c) => Number.isInteger(c) && c >= 1 && c <= 1e9)) {
    throw new PatworksError("INVALID_OPTION", `components of ${name} must be a count or a nonempty list of whole numbers from 1 to 1e9; got ${shown(components)}.`);
  }
  return list;
}

/** An engine error of this section as a PatworksError (the PATworks id kept in details.id). */
function plsFamilyError(error, fallback, dataset) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  if (dataset && /patworks:preprocessing:/.test(message)) return preprocessError(error, dataset);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) return metricsError(error, fallback);
  const code =
    {
      "patworks:regression:TooManyComponents": "COMPONENTS_UNAVAILABLE",
      "patworks:modelSelection:NoSuccessfulCandidates": "SEARCH_FAILED",
      "patworks:modelSelection:IntervalBudget": "BUDGET_EXCEEDED",
      "patworks:modelSelection:NotPorted": "NOT_PORTED",
      "patworks:regression:BiasDegenerateSlope": "DEGENERATE_SLOPE",
      "patworks:regression:BiasOverflow": "NON_FINITE_OUTPUT",
      "patworks:regression:BiasResponses": "SHAPE_MISMATCH",
      "MATLAB:validators:mustBeFinite": "NON_FINITE",
    }[id] ?? (/:(Invalid\w*|Interval\w*|PhysicalIntervals|MissingDirection|DuplicateComponents|PathScoring|ThresholdRequired|UnknownMetric|IntervalPreprocessingWidth)$/.test(id) || id.startsWith("MATLAB:validators:") ? "INVALID_OPTION" : fallback);
  return new PatworksError(code, message, { id });
}

/**
 * FoldPLSSelector as a pipeline step (patworks.featureSelection.FoldPLSSelector,
 * one response): fits a fresh supporting PLS model on the rows it is fitted on
 * (default pls({ components: 2 }), unscaled) and keeps the variables whose
 * score is strictly above `threshold`, or the `topK` best. `method`: "vip"
 * (default, threshold 1), "sr" (selectivity ratio, after centring) or
 * "coefficient" (|b_j| sd(x_j) / sd(y)); "sr" and "coefficient" need a
 * threshold or topK. In crossValidate it is refitted on every training fold.
 * A fitted pipeline lists what it kept in `fitted.selectors`. A selection that
 * keeps nothing is an error naming patworks:featureSelection:NoFeaturesSelected
 * (INVALID_STEP from fit, CV_FAILED from crossValidate).
 */
export function foldPLSSelector(options = {}) {
  onlyOptions("foldPLSSelector()", options, ["method", "threshold", "topK", "supportModel"]);
  requireFiniteNumbers("foldPLSSelector()", options);
  const { method = "vip", threshold, topK, supportModel } = options;
  if (supportModel !== undefined && supportModel?.op !== "pls1") {
    throw new PatworksError("INVALID_OPTION", "supportModel of foldPLSSelector() must be a pls() step, e.g. pls({ components: 3 }).");
  }
  const step = { op: "FoldPLSSelector", version: 1, method };
  if (threshold !== undefined) step.threshold = threshold;
  if (topK !== undefined) step.topK = topK;
  if (supportModel !== undefined) step.supportModel = { ...supportModel };
  return Object.freeze(step);
}

/**
 * IntervalPLSSelector as a pipeline step (patworks.featureSelection.IntervalPLSSelector,
 * one response): runs interval PLS with its own venetian inner folds on the
 * rows it is fitted on and keeps the chosen windows. `strategy`: "forward"
 * (default), "backward" or "single"; `width` (50), `step` (default width),
 * `minIntervals` (1), `maxIntervals` (default min(3, windows)), `components`
 * (LV counts tried, as PATworks' Components: a list, or one number for that
 * count alone; default [1, 2, 3, 4, 5]), `numFolds` (5), `modelOptions`
 * ({ scale }). In crossValidate the windows are chosen on every training fold.
 * (The option `step` is stored under PATworks' name `Step`, since "step"
 * names the step itself in the engine's JSON.)
 */
export function intervalPLSSelector(options = {}) {
  onlyOptions("intervalPLSSelector()", options, ["strategy", "width", "step", "minIntervals", "maxIntervals", "components", "numFolds", "modelOptions"]);
  requireFiniteNumbers("intervalPLSSelector()", options);
  const { step, components, modelOptions, ...rest } = options;
  const out = { op: "IntervalPLSSelector", version: 1, ...rest };
  if (step !== undefined) out.Step = step;
  if (components !== undefined) {
    out.components = countList("intervalPLSSelector()", components);
  }
  if (modelOptions !== undefined) {
    onlyOptions("modelOptions of intervalPLSSelector()", modelOptions ?? {}, ["scale"], ["scale"]);
    out.modelOptions = { ...modelOptions };
  }
  return Object.freeze(out);
}

// What the selectors of a fitted pipeline chose: kind, the variables kept
// (`columns`, 0-based in the training spectra, and their `axis` values),
// FoldPLSSelector's `scores` (one per variable the selector saw, with their
// `inputColumns`), IntervalPLSSelector's `selectedIntervals` and
// `bestComponents`. Empty for pipelines without selectors.
Object.defineProperty(FittedPipeline.prototype, "selectors", {
  configurable: true,
  get() {
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (!this.preprocessor || typeof this.preprocessor.selectors !== "string") return [];
    return JSON.parse(this.preprocessor.selectors).map((s) => {
      const columns = s.inputColumns.filter((_, j) => s.support[j]);
      return {
        kind: s.kind,
        columns,
        axis: Float64Array.from(columns, (j) => this.axis[j]),
        inputColumns: s.inputColumns,
        ...(s.kind === "FoldPLSSelector"
          ? { scores: Float64Array.from(s.scores, (v) => v ?? NaN) }
          : s.kind === "IntervalPLSSelector"
            ? { selectedIntervals: s.selectedIntervals, bestComponents: s.bestComponents }
            : ["CARSSelector", "MCUVESelector", "SPASelector"].includes(s.kind)
              ? variableSelectorDetails(s.kind, s.details, s.inputColumns, (j) => this.axis[j], this.trainIds)
              : {}), // CovSelSelector, RecursivePLSSelector: added in the selection workflows section
      };
    });
  },
});

// ---- slope and bias correction

const BIAS_OPTIONS = ["useSlope", "method", "minSamples", "maxIterations", "tolerance"];

function biasOptions(options) {
  onlyOptions("biasCorrected()", options, BIAS_OPTIONS, ["useSlope"]);
  const { useSlope = true, method = "least-squares", minSamples = 3, maxIterations = 100, tolerance = 1e-10 } = options;
  if (method !== "least-squares" && method !== "robust") {
    throw new PatworksError("INVALID_OPTION", `method must be "least-squares" or "robust"; got ${shown(method)}.`);
  }
  for (const [name, value] of [["minSamples", minSamples], ["maxIterations", maxIterations]]) {
    if (!Number.isInteger(value) || value < 1) throw new PatworksError("INVALID_OPTION", `${name} must be a whole number of at least 1; got ${shown(value)}.`);
  }
  if (typeof tolerance !== "number" || !(tolerance > 0) || !Number.isFinite(tolerance)) {
    throw new PatworksError("INVALID_OPTION", `tolerance must be a positive finite number; got ${shown(tolerance)}.`);
  }
  return Object.freeze({ useSlope, method, minSamples, maxIterations, tolerance });
}

/** A fitted model whose predictions a correction can wrap. */
function requireFittedModel(model) {
  if (isRefitFitted(model)) return; // wave-7 regressors (their section)
  const fitted = model instanceof FittedPipeline || model instanceof FittedBiasCorrected;
  if (!fitted || (model instanceof FittedPipeline && !model.model) || (model instanceof FittedBiasCorrected && !model.handle)) {
    throw new PatworksError("BIAS_MODEL", "Supply a fitted model: a pipeline after fit(), or a fitted bias correction (not a template, not disposed).");
  }
}

/** Predictions of the reference rows: the model's, or given (input: "predictions"). */
async function referencePredictions(model, dataset, input, predictions) {
  if (input === "predictors") {
    if (predictions !== undefined) throw new PatworksError("INVALID_OPTION", 'predictions are given only with input: "predictions".');
    return (await model.predict(dataset)).values;
  }
  if (input !== "predictions") throw new PatworksError("INVALID_OPTION", `input must be "predictors" or "predictions"; got ${shown(input)}.`);
  if (predictions instanceof Predictions) {
    if (predictions.ids.length !== dataset.rows || predictions.ids.some((id, i) => id !== dataset.ids[i])) {
      throw new PatworksError("SHAPE_MISMATCH", "The predictions must be of the dataset's rows, in its order (same ids).");
    }
    return Float64Array.from(predictions.values);
  }
  if (!(Array.isArray(predictions) || ArrayBuffer.isView(predictions)) || predictions.length !== dataset.rows) {
    throw new PatworksError("SHAPE_MISMATCH", `input: "predictions" needs predictions: one value per row of the dataset (${dataset.rows}).`);
  }
  return Float64Array.from(predictions);
}

/**
 * A slope and bias correction of a fitted model (patworks.regression.
 * BiasCorrectedRegressor): fit(dataset) predicts the reference rows with the
 * model (never refitted), fits prediction = intercept + slope * reference,
 * and predict() returns (model prediction - intercept) / slope. Use it when a
 * few new reference samples (another instrument, lot or season) show a
 * constant or proportional offset. Options: useSlope (true; false fits the
 * bias only), method ("least-squares" or "robust": Tukey bisquare
 * reweighting, resists a wrong reference value), minSamples (3: a slope on
 * fewer rows gives a warning), maxIterations (100), tolerance (1e-10).
 * fit(dataset, { input: "predictions", predictions }) takes the model's
 * predictions of the dataset's rows instead of predicting them.
 */
export function biasCorrected(model, options = {}) {
  requireFittedModel(model);
  const resolved = biasOptions(options);
  return Object.freeze({
    model,
    options: resolved,
    async fit(dataset, { input = "predictors", predictions } = {}) {
      requireEngine();
      requireFittedModel(model);
      requireFinite(dataset, { response: true });
      const predicted = await referencePredictions(model, dataset, input, predictions);
      await extras();
      let handle;
      try {
        handle = xengine().BiasCorrectionModel.fit(predicted, dataset.y, dataset.rows, 1, resolved.useSlope, resolved.method, resolved.minSamples, resolved.maxIterations, resolved.tolerance);
      } catch (error) {
        throw plsFamilyError(error, "FIT_FAILED");
      }
      return new FittedBiasCorrected(model, resolved, handle, dataset, input);
    },
  });
}

/**
 * Fit a slope and bias correction of `model` on the reference rows of
 * `dataset` in one call (patworks.regression.correctBias). Returns
 * { model, statistics }: the fitted correction and its statistics.
 */
export async function correctBias(model, dataset, options = {}) {
  const { input, predictions, ...rest } = options;
  const corrected = await biasCorrected(model, rest).fit(dataset, { input, predictions });
  return { model: corrected, statistics: corrected.statistics };
}

class FittedBiasCorrected {
  constructor(model, options, handle, dataset, input) {
    this.model = model;
    this.options = options;
    this.handle = handle;
    this.axis = model.axis;
    this.responseName = model.responseName ?? dataset.responseName;
    this.responseUnit = model.responseUnit ?? dataset.responseUnit;
    const fit = JSON.parse(handle.statistics);
    this.intercept = fit.intercept[0];
    this.slope = fit.slope[0];
    // Statistics of the correction on its own reference rows: the RMSE after
    // correction is optimistic; validate on other rows.
    this.statistics = Object.freeze({
      intercept: this.intercept,
      slope: this.slope,
      weights: Float64Array.from(fit.weights),
      residuals: Float64Array.from(fit.residuals),
      calibrationRMSEBefore: fit.rmseBefore[0],
      calibrationRMSEAfter: fit.rmseAfter[0],
      numSamples: dataset.rows,
      ids: dataset.ids.slice(),
      usedSlope: fit.usedSlope[0],
      method: options.method,
      input,
      iterations: fit.iterations[0],
      converged: fit.converged[0],
    });
    this.warnings = fit.fewSamples ? [`The slope rests on ${dataset.rows} samples (fewer than minSamples = ${options.minSamples}).`] : [];
  }

  /** Corrected predictions of every row of `dataset`: (model prediction - intercept) / slope. */
  async predict(dataset) {
    if (!this.handle) throw new PatworksError("STALE_HANDLE", "This bias correction was disposed.");
    const raw = await this.model.predict(dataset);
    let values;
    try {
      values = this.handle.apply(raw.values, dataset.rows);
    } catch (error) {
      throw plsFamilyError(error, "PREDICT_FAILED");
    }
    return new Predictions(dataset.ids.slice(), Float64Array.from(values), this.responseName, this.responseUnit);
  }

  /** R² of the corrected predictions of `dataset` (patworks.metrics.r2). */
  async score(dataset) {
    requireFinite(dataset, { response: true });
    return scoreResponse(dataset.y, (await this.predict(dataset)).values).r2;
  }

  /** Release the engine's copy of the correction (not of the wrapped model). */
  dispose() {
    this.handle?.free();
    this.handle = null;
  }
}

// ---- interval PLS

const SEARCH_OPTIONS = [
  "width", "step", "physicalIntervals", "mandatoryFeatures", "excludedFeatures", "components", "scale",
  "scoring", "direction", "aggregation", "errorAction", "refit", "steps", "preprocessingCandidates",
  "method", "folds", "blockSize", "seed", "foldIds",
];
const MULTI_OPTIONS = ["strategy", "minIntervals", "maxIntervals", "maxCandidates", "stopOnNoImprovement", "improvementTolerance"];

/** Fold ids of a search: `foldIds` as given, or the split options of crossValidate. */
function searchFolds(dataset, options) {
  const names = dataset.groupNames();
  if (options.foldIds !== undefined) {
    for (const key of ["method", "folds", "blockSize", "seed"]) {
      if (options[key] !== undefined) throw new PatworksError("INVALID_SPLIT", `Give foldIds or the split options (${key}), not both.`);
    }
    const ids = options.foldIds;
    if (!(Array.isArray(ids) || ArrayBuffer.isView(ids)) || ids.length !== dataset.rows || !Array.from(ids).every((v) => Number.isInteger(v) && v >= 0 && v < 2 ** 32)) {
      throw new PatworksError("INVALID_SPLIT", `foldIds must hold one whole number of at least 0 per row (${dataset.rows}).`);
    }
    return { split: { method: "foldIds" }, foldIds: Uint32Array.from(ids), names };
  }
  const { method, folds, blockSize, seed } = options;
  const split = resolveSplit(dataset.rows, { method, folds, blockSize, seed }, names.length);
  const foldIds =
    split.method === "groups"
      ? Uint32Array.from(dataset.groups, (group) => names.indexOf(group))
      : engineCall("INVALID_SPLIT", () => engine.makeFoldIds(dataset.rows, split.method, split.folds, split.blockSize, split.seed));
  return { split, foldIds, names };
}

/** The engine's options JSON of a search, and the recipes as step lists. */
function searchRequest(kind, options, extra) {
  const { steps, preprocessingCandidates, components = [1, 2, 3, 4, 5], physicalIntervals, ...rest } = options;
  if (steps !== undefined && preprocessingCandidates !== undefined) {
    throw new PatworksError("INVALID_OPTION", "Give steps (one preprocessing recipe) or preprocessingCandidates (several), not both.");
  }
  const recipes = preprocessingCandidates ?? (steps === undefined ? [[]] : [steps]);
  if (!Array.isArray(recipes) || !recipes.length || !recipes.every(Array.isArray)) {
    throw new PatworksError("INVALID_OPTION", "preprocessingCandidates must be a nonempty list of step lists.");
  }
  for (const recipe of recipes) {
    const smoother = recipe.map(smootherOp).find((op) => op !== null); // smoothers section
    if (smoother) throw new PatworksError("INVALID_OPTION", `Interval searches do not take ${smoother} yet (the steps of the baselines and smoothers section run in pipelines of fit, predict and crossValidate, and in pw.fitStep).`);
    if (recipe.some((s) => isModel(s) || hasSelectorSteps([s]))) {
      throw new PatworksError("INVALID_OPTION", "The preprocessing of an interval search holds preprocessing steps only (no model, no selector).");
    }
  }
  const counts = countList(`${kind}()`, components);
  const plain = (value) => (ArrayBuffer.isView(value) ? Array.from(value) : value);
  const request = {
    width: rest.width,
    step: rest.step,
    ranges: physicalIntervals?.map((r) => Array.from(r)),
    mandatoryFeatures: plain(rest.mandatoryFeatures),
    excludedFeatures: plain(rest.excludedFeatures),
    components: counts,
    scale: rest.scale,
    scoring: rest.scoring,
    direction: rest.direction,
    aggregation: rest.aggregation,
    errorAction: rest.errorAction,
    recipes: recipes.map((r) => JSON.parse(engineSteps(r))),
    ...extra,
  };
  return { request: strictJSON(kind, request), recipes, counts };
}

/** Rows of a group in several folds: the estimate is optimistic for new groups. */
function searchGroupWarnings(dataset, split, foldIds, names) {
  if (!names.length || split.method === "groups") return [];
  const foldsOf = new Map();
  dataset.groups.forEach((group, i) => foldsOf.set(group, (foldsOf.get(group) ?? new Set()).add(foldIds[i])));
  const spread = [...foldsOf.values()].filter((folds) => folds.size > 1).length;
  return spread
    ? [`${spread} of ${names.length} groups (${dataset.groupName ?? "group"}) have rows in more than one fold, so the search is optimistic for new groups. Use { method: "groups" } to hold out whole groups.`]
    : [];
}

/** Run one engine search and the parts of the result both searches share. */
async function runIntervalSearch(kind, dataset, options, allowed, extra) {
  requireEngine();
  onlyOptions(`${kind}()`, options, allowed, ["scale", "refit", "stopOnNoImprovement"]);
  requireFinite(dataset, { response: true });
  const { refit = true } = options;
  const { split, foldIds, names } = searchFolds(dataset, options);
  const { request, recipes, counts } = searchRequest(kind, options, extra);
  for (const recipe of recipes) checkFlat(recipe, dataset);
  const run = kind === "intervalPLSSearch" ? xengine().intervalPlsSearch : xengine().multiIntervalPlsSearch;
  let out;
  try {
    out = JSON.parse(run(request, dataset.X, dataset.y, dataset.rows, dataset.cols, Float64Array.from(dataset.axis), dataset.axisUnit ?? "", foldIds));
  } catch (error) {
    throw plsFamilyError(error, "SEARCH_FAILED", dataset);
  }
  const num = (v) => v ?? NaN;
  const intervals = out.intervals.map((columns, index) => ({
    index,
    start: out.starts[index],
    columns,
    axis: columns.length ? [dataset.axis[columns[0]], dataset.axis[columns[columns.length - 1]]] : null,
  }));
  const selected = { columns: out.selected, axis: Float64Array.from(out.selected, (j) => dataset.axis[j]) };
  const supportMask = Array.from({ length: dataset.cols }, () => false);
  for (const j of out.selected) supportMask[j] = true;
  const pipelineOf = (recipe, columns, components) =>
    pipeline(...recipes[recipe], selectFeatures({ features: columns }), pls({ components, scale: options.scale ?? false }));
  const common = {
    ...split,
    foldIds: Array.from(foldIds),
    numFolds: new Set(foldIds).size,
    warnings: searchGroupWarnings(dataset, split, foldIds, names),
    width: out.width,
    step: out.step,
    physicalIntervals: options.physicalIntervals?.map((r) => Array.from(r)) ?? null,
    components: counts,
    scoring: out.scoring,
    direction: out.direction,
    aggregation: options.aggregation === "mean-fold" ? "mean-fold" : "pooled",
    intervals,
    selected,
    supportMask,
    bestScore: num(out.bestScore),
    bestComponents: out.bestComponents,
    bestRecipe: out.bestRecipe,
  };
  const bestCV = {
    predictions: new Predictions(dataset.ids.slice(), Float64Array.from(out.bestPredictions, num), dataset.responseName, dataset.responseUnit),
    foldScores: Float64Array.from(out.bestFoldScores, num),
  };
  const row = (r) => ({
    components: r.components,
    score: num(r.selectionScore),
    meanScore: num(r.meanScore),
    pooledScore: num(r.pooledScore),
    rank: r.rank,
    status: r.status,
    ...(r.status === "failed" ? { errorId: r.errorId, errorMessage: r.errorMessage } : {}),
  });
  return { out, common, bestCV, row, num, refit, pipelineOf };
}

/**
 * Interval PLS (patworks.modelSelection.intervalPLSSearch; Nørgaard et al.
 * 2000): cut the spectrum into windows of `width` variables (or the axis
 * ranges `physicalIntervals: [[low, high], ...]`, inclusive), cross-validate
 * PLS on each window with every count in `components` (the counts to try,
 * default [1, 2, 3, 4, 5]; one number is that count alone, as PATworks'
 * Components), and return the best window and count, refitted on
 * all rows (`refit`, default true).
 *
 * Options: width (50), step (default width: windows do not overlap; the last
 * can be shorter), mandatoryFeatures / excludedFeatures (0-based columns or a
 * mask, added to / removed from every window), steps (preprocessing fitted on
 * the FULL spectrum inside every training fold before the window is cut) or
 * preprocessingCandidates (several such recipes, searched too), scale (PLS
 * autoscaling), scoring ("rmse"; any regression metric), direction ("auto"),
 * aggregation ("pooled": one score of all held-out rows; or "mean-fold"),
 * errorAction ("record": a failing window or count is recorded and skipped;
 * "error"), and the split options of crossValidate (method, folds,
 * blockSize, seed) or foldIds.
 *
 * Returns { intervals: [{ index, start, columns, axis: [first, last] }],
 * scores: per window the score of every count with the chosen recipe (NaN
 * where it failed or the window is empty; the RMSECV curves with the default
 * scoring, also as `rmsecv`), results (one
 * row per window, recipe and count), bestInterval, bestComponents,
 * bestScore, bestRecipe, selected: { columns, axis }, supportMask, bestCV:
 * { predictions, foldScores } (out-of-fold), bestEstimator (a fitted
 * pipeline: the recipe, selectFeatures, pls) or null, and the resolved
 * split, foldIds, warnings }. bestScore is optimistic after choosing among
 * many windows: validate on other rows.
 */
export function intervalPLSSearch(...args) {
  const run = async (dataset, options = {}) => {
    const { out, common, bestCV, row, num, refit, pipelineOf } = await runIntervalSearch("intervalPLSSearch", dataset, options, SEARCH_OPTIONS, {});
    const counts = common.components;
    const scores = common.intervals.map(() => Float64Array.from(counts, () => NaN));
    for (const r of out.rows) if (r.recipe === out.bestRecipe) scores[r.interval][counts.indexOf(r.components)] = num(r.selectionScore);
    const results = out.rows.map((r) => ({ interval: r.interval, recipe: r.recipe, ...row(r) }));
    const bestEstimator = refit ? await pipelineOf(out.bestRecipe, out.selected, out.bestComponents).fit(dataset) : null;
    return {
      ...common,
      scores,
      ...(out.scoring === "rmse" ? { rmsecv: scores } : {}),
      results,
      bestInterval: out.bestInterval,
      bestCV,
      bestEstimator,
    };
  };
  return viaExtras(run, this, args);
}

/**
 * Combinations of windows (patworks.modelSelection.multiIntervalPLSSearch):
 * as intervalPLSSearch, but searching combinations of minIntervals (1) to
 * maxIntervals (default min(3, windows)) windows. strategy "forward"
 * (default: the best window, then add one at a time while the score improves
 * by more than improvementTolerance, 1e-12; stopOnNoImprovement: false goes
 * on to maxIntervals), "backward" (all windows, removing one at a time) or
 * "exhaustive" (every combination). maxCandidates (200) bounds the
 * combinations evaluated; a first stage over it is BUDGET_EXCEEDED. Within
 * the tolerance the combination with fewer windows wins. "genetic" is not
 * ported (NOT_PORTED).
 *
 * Returns { selectedIntervals, selected: { columns, axis }, supportMask,
 * bestScore, bestComponents, bestRecipe, subsets: one per evaluated
 * combination ({ intervals, score, components, recipe, stage, status }),
 * results (every row of every stage), evaluatedCandidates, searchTruncated,
 * intervals, bestCV and bestEstimator (with refit, as PATworks; else null),
 * and the resolved split }.
 */
export function multiIntervalPLSSearch(...args) {
  const run = async (dataset, options = {}) => {
    const multi = Object.fromEntries(MULTI_OPTIONS.filter((k) => options[k] !== undefined).map((k) => [k, options[k]]));
    const { out, common, bestCV, row, num, refit, pipelineOf } = await runIntervalSearch("multiIntervalPLSSearch", dataset, options, [...SEARCH_OPTIONS, ...MULTI_OPTIONS], multi);
    const subsets = out.records.map((r) => ({
      intervals: r.intervals,
      score: num(r.bestScore),
      components: r.bestComponents,
      recipe: r.bestRecipe,
      stage: r.stage,
      status: r.status,
      ...(r.status === "failed" ? { errorId: r.errorId, errorMessage: r.errorMessage } : {}),
    }));
    const results = out.rows.map((r) => ({ subset: r.subset, intervals: out.records[r.subset].intervals, recipe: r.recipe, stage: r.stage, ...row(r) }));
    return {
      ...common,
      strategy: out.strategy,
      minIntervals: out.minIntervals,
      maxIntervals: out.maxIntervals,
      maxCandidates: out.maxCandidates,
      selectedIntervals: out.selectedIntervals,
      subsets,
      results,
      evaluatedCandidates: subsets.length,
      searchTruncated: out.truncated,
      bestCV: refit ? bestCV : null,
      bestEstimator: refit ? await pipelineOf(out.bestRecipe, out.selected, out.bestComponents).fit(dataset) : null,
    };
  };
  return viaExtras(run, this, args);
}

/**
 * Window steps (patworks.modelSelection.intervalSteps): one
 * selectFeatures({ features }) step per window of `width` variables (a list
 * of widths gives windows of each), `step` (one per width, or one for all;
 * default the width), or of the axis ranges `physicalIntervals` (needs a
 * dataset); mandatoryFeatures / excludedFeatures as in intervalPLSSearch.
 * Within one width, empty and repeated windows are dropped. `data`: a dataset
 * or the number of variables.
 */
export function intervalSteps(data, options = {}) {
  requireEngine();
  onlyOptions("intervalSteps()", options, ["width", "step", "physicalIntervals", "mandatoryFeatures", "excludedFeatures"]);
  const isData = data instanceof Dataset;
  const p = isData ? data.cols : data;
  if (!Number.isInteger(p) || p < 1) throw new PatworksError("INVALID_OPTION", "intervalSteps() needs a dataset or a number of variables.");
  const list = (v) => (v === undefined ? undefined : typeof v === "number" ? [v] : Array.from(v));
  if (options.physicalIntervals && !isData) throw new PatworksError("INVALID_OPTION", "physicalIntervals need a dataset (its axis and unit).");
  const plain = (value) => (ArrayBuffer.isView(value) ? Array.from(value) : value);
  const request = strictJSON("intervalSteps()", {
    width: list(options.width),
    step: list(options.step),
    ranges: options.physicalIntervals?.map((r) => Array.from(r)),
    mandatoryFeatures: plain(options.mandatoryFeatures),
    excludedFeatures: plain(options.excludedFeatures),
  });
  let windows;
  try {
    windows = JSON.parse(engine.intervalSteps(request, p, isData ? Float64Array.from(data.axis) : new Float64Array(0), isData ? (data.axisUnit ?? "") : ""));
  } catch (error) {
    throw plsFamilyError(error, "INVALID_OPTION");
  }
  return windows.map((features) => selectFeatures({ features }));
}

// ------------------------------------------------------------------ Variable selection: CARS, MCUVE, SPA
//
// Ports of patworks.featureSelection.CARSSelector, MCUVESelector and
// SPASelector: pipeline steps refitted inside every training fold (like
// foldPLSSelector), and the same selectors fitted on their own (carsSelect,
// mcuveSelect, spaSelect) with their path and per-variable scores. CARS and
// MC-UVE draw from a private mt19937ar stream seeded by `seed` (default
// 2300). MATLAB's randperm(stream, n, k), with which PATworks draws the
// rows (for every k, sampleFraction 1 included), is not reproduced: the
// draws follow PATworks' distributions, not its draws for a seed, so the
// selected variables differ from PATworks' (README "Variable selection:
// CARS, MCUVE, SPA"). Indices are 0-based.

const CARS_OPTIONS = ["numIterations", "stopIteration", "numComponents", "numFolds", "sampleFraction", "seed", "groupField", "returnSamples"];
const MCUVE_OPTIONS = ["topK", "threshold", "numComponents", "scale", "numResamples", "sampleFraction", "seed", "groupField", "returnSamples"];
const SPA_OPTIONS = ["numVariables", "startIndex"];

function variableSelectorStep(name, op, options, allowed, booleans) {
  onlyOptions(`${name}()`, options, allowed, booleans);
  requireFiniteNumbers(`${name}()`, options);
  if (options.groupField !== undefined && typeof options.groupField !== "string") {
    throw new PatworksError("INVALID_OPTION", `groupField of ${name}() must be the name of the dataset's groups (text), or "" for rows.`);
  }
  return Object.freeze({ op, version: 1, ...options });
}

/**
 * CARS as a pipeline step (patworks.featureSelection.CARSSelector; Li et al.
 * 2009, one response). Each of `numIterations` rounds (50) draws
 * `sampleFraction` (0.8) of the rows (or whole groups), fits a centred PLS
 * model with up to `numComponents` LVs (2) on the surviving variables, keeps
 * the round(p (2/p)^((k-1)/(N-1))) largest |coefficients| and samples p
 * variables among them with replacement, in proportion to |coefficient|.
 * Without `stopIteration` the round with the lowest venetian RMSECV
 * (`numFolds`, 5; 1..numComponents LVs) is kept; `stopIteration: k` keeps
 * round k without the inner CV (tune k with gridSearch). `seed` (2300)
 * seeds the private stream (the same seed gives the same rounds here, not
 * PATworks' rounds: MATLAB's randperm(n, k) is not reproduced, for any
 * sampleFraction);
 * `groupField` (the dataset's groupName) draws whole groups and puts each in
 * one inner fold; `returnSamples` keeps the rows drawn per round. In
 * crossValidate it is refitted on every training fold.
 */
export function carsSelector(options = {}) {
  return variableSelectorStep("carsSelector", "CARSSelector", options, CARS_OPTIONS, ["returnSamples"]);
}

/**
 * MC-UVE as a pipeline step (patworks.featureSelection.MCUVESelector; Cai,
 * Li & Shao 2008): `numResamples` (100) PLS models (`numComponents` 2,
 * `scale` false) on random `sampleFraction` (0.75) subsets of the rows (or
 * groups); each variable scores |mean coefficient| / SD over the subsets.
 * Keeps the `topK` best, or the scores strictly above `threshold` (default
 * 1); constant variables are never kept. `seed`, `groupField` and
 * `returnSamples` as in carsSelector(). Refitted on every training fold.
 */
export function mcuveSelector(options = {}) {
  return variableSelectorStep("mcuveSelector", "MCUVESelector", options, MCUVE_OPTIONS, ["scale", "returnSamples"]);
}

/**
 * SPA as a pipeline step (patworks.featureSelection.SPASelector; Araujo et
 * al. 2001): `numVariables` (2; at most min(rows - 1, variables)) variables
 * with as little collinearity as possible, by successive projections of the
 * centred spectra from `startIndex` (0-based; default the variable with the
 * largest centred norm). Responses are not used.
 */
export function spaSelector(options = {}) {
  return variableSelectorStep("spaSelector", "SPASelector", options, SPA_OPTIONS, []);
}

/** The selector steps of a chain that draw whole groups (groupField set). */
function groupedSelectorSteps(steps) {
  return steps.filter((s) => /^(patworks\.featureSelection\.)?(CARSSelector|MCUVESelector)$/i.test(String(s?.op ?? "")) && (s.groupField ?? s.GroupField ?? "") !== "");
}

/**
 * Group codes (first appearance) for selector steps with a groupField, which
 * must name the dataset's groups; undefined when no step draws groups. A
 * dataset without groups is left to the engine (its Groups error).
 */
function selectorGroupCodes(steps, dataset) {
  const grouped = groupedSelectorSteps(steps);
  if (!grouped.length) return undefined;
  for (const s of grouped) {
    const field = s.groupField ?? s.GroupField;
    if (!dataset.groups) {
      const id = /MCUVE/i.test(s.op) ? "patworks:featureSelection:MonteCarloGroups" : "patworks:featureSelection:CARSGroups";
      throw new PatworksError("NO_GROUPS", `Supply row-aligned training group labels (${field}): this dataset has no groups. (${id})`, { id });
    }
    if (field !== (dataset.groupName ?? "group")) {
      const id = /MCUVE/i.test(s.op) ? "patworks:featureSelection:MonteCarloGroups" : "patworks:featureSelection:CARSGroups";
      throw new PatworksError("INVALID_OPTION", `groupField "${field}" is not this dataset's groups (they are called "${dataset.groupName ?? "group"}"). (${id})`, { id });
    }
  }
  const codes = new Map();
  return Uint32Array.from(dataset.groups, (g) => (codes.has(g) ? codes.get(g) : (codes.set(g, codes.size), codes.size - 1)));
}

/** A number of the engine's selector JSON: null is NaN, "Infinity" / "-Infinity" infinite. */
function selectorNumber(v) {
  return v === null || v === undefined ? NaN : v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : v;
}

/**
 * What a CARS, MC-UVE or SPA selector chose, with its indices mapped to
 * columns of the training spectra (`columnOf`), their axis values and the
 * row ids (`ids`, for the rows drawn).
 */
function variableSelectorDetails(kind, d, columnOf, axisOf, ids) {
  const cols = (list) => list.map((j) => columnOf[j]);
  const samples = (rows) => (rows.length ? { sampleRows: rows, sampleIds: rows.map((r) => r.map((i) => ids[i])) } : {});
  if (kind === "CARSSelector") {
    const p = d.path;
    const path = p.iteration.map((iteration, k) => ({
      iteration,
      edfTarget: p.edfTarget[k],
      numEligible: p.numEligible[k],
      numSelected: p.numSelected[k],
      componentsUsed: p.componentsUsed[k],
      columns: cols(p.selected[k]),
      rmsecv: selectorNumber(p.rmsecv[k]),
    }));
    // Rounds survived per variable: the path is nested, so this is also the
    // last round that kept it (0: dropped in round 1).
    const survived = new Map();
    for (const round of path) for (const c of round.columns) survived.set(c, round.iteration);
    return {
      path,
      bestIteration: d.bestIteration,
      rmsecv: Float64Array.from(path, (r) => r.rmsecv),
      scores: Float64Array.from(columnOf, (c) => survived.get(c) ?? 0),
      ...samples(d.sampleRows),
    };
  }
  if (kind === "MCUVESelector") {
    const scores = Float64Array.from(d.featureScores, selectorNumber);
    // The ranking, by the selection's rule (scoreSupportMask): descending
    // score; scores within 1e-10 of the largest finite magnitude of each
    // other are ties and keep column order.
    const tolerance = 1e-10 * scores.reduce((m, v) => (Number.isFinite(v) ? Math.max(m, Math.abs(v)) : m), 0);
    const byValue = Array.from(scores.keys()).sort((a, b) => (scores[b] > scores[a] ? 1 : scores[b] < scores[a] ? -1 : a - b));
    const tie = new Array(byValue.length).fill(0);
    for (let t = 1; t < byValue.length; t++) {
      const gap = scores[byValue[t - 1]] - scores[byValue[t]];
      tie[t] = tie[t - 1] + (Number.isNaN(gap) || !(gap > tolerance) ? 0 : 1);
    }
    const tieOf = new Map(byValue.map((j, t) => [j, tie[t]]));
    const order = byValue.slice().sort((a, b) => tieOf.get(a) - tieOf.get(b) || a - b);
    return {
      scores,
      coefficientMean: Float64Array.from(d.coefficientMean[0], selectorNumber),
      coefficientSD: Float64Array.from(d.coefficientSD[0], selectorNumber),
      path: order.map((j, rank) => ({ rank: rank + 1, column: columnOf[j], axis: axisOf(columnOf[j]), score: scores[j] })),
      ...samples(d.sampleRows),
    };
  }
  const norms = d.residualNorms.map(selectorNumber);
  const scores = Float64Array.from(columnOf, () => NaN);
  d.projectionOrder.forEach((j, k) => (scores[j] = norms[k]));
  return {
    scores,
    projectionOrder: cols(d.projectionOrder),
    residualNorms: Float64Array.from(norms),
    path: d.projectionOrder.map((j, k) => ({ step: k + 1, column: columnOf[j], axis: axisOf(columnOf[j]), residualNorm: norms[k] })),
  };
}

/** An engine error of a selector fitted on its own, with its PATworks id. */
function variableSelectorError(error) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  const code =
    id === "MATLAB:validators:mustBeFinite"
      ? "NON_FINITE"
      : /:(CARSGroups|MonteCarloGroups)$/.test(id ?? "") && /Supply row-aligned/.test(message)
        ? "NO_GROUPS"
        : /:(CARSSchedule|CARSGroups|MonteCarloCutoff|MonteCarloGroups|ProjectionStart|InvalidOption|InvalidTopK)$/.test(id ?? "") || id?.startsWith("MATLAB:validators:")
          ? "INVALID_OPTION"
          : "SELECTION_FAILED";
  return new PatworksError(code, message, id ? { id } : undefined);
}

async function fitVariableSelector(step, dataset, needsResponse) {
  requireEngine();
  if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_INPUT", "Supply a dataset.");
  let resolved;
  try {
    const { step: name, ...settings } = JSON.parse(engine.resolveChainSteps(engineSteps([step])))[0];
    resolved = Object.freeze({ op: name, version: 1, ...settings });
  } catch (error) {
    throw variableSelectorError(error);
  }
  requireFinite(dataset, { response: needsResponse });
  const groups = selectorGroupCodes([step], dataset);
  // viaExtras has loaded the extras module: no await before the engine
  // reads the dataset, so a caller's later change to its arrays cannot reach it.
  const { op, version, ...options } = step;
  let out;
  try {
    out = JSON.parse(
      xengine().fitVariableSelector(strictJSON(op, { step: op, ...options }), dataset.X, needsResponse ? dataset.y : new Float64Array(0), dataset.rows, dataset.cols, groups),
    );
  } catch (error) {
    throw variableSelectorError(error);
  }
  const columns = Array.from({ length: dataset.cols }, (_, j) => j);
  const kept = columns.filter((j) => out.support[j]);
  return {
    kind: out.kind,
    options: resolved,
    selected: { columns: kept, axis: Float64Array.from(kept, (j) => dataset.axis[j]) },
    supportMask: out.support,
    axis: Float64Array.from(dataset.axis),
    ...variableSelectorDetails(out.kind, out.details, columns, (j) => dataset.axis[j], dataset.ids),
  };
}

/**
 * CARS on its own (patworks.featureSelection.CARSSelector fitted on
 * `dataset`, one response); options as carsSelector(). Returns { kind,
 * options (resolved), selected: { columns, axis }, supportMask, path: one
 * row per round { iteration, edfTarget, numEligible, numSelected,
 * componentsUsed, columns, rmsecv (NaN with stopIteration) }, bestIteration
 * (1-based round kept), rmsecv (per round), scores (per variable: the
 * number of rounds it survived, a port addition derived from the path),
 * and with returnSamples sampleRows / sampleIds (rows drawn per round) }.
 * The RMSECV of the chosen round is optimistic: validate the selection in
 * crossValidate with carsSelector() inside the pipeline.
 */
export function carsSelect(...args) {
  const run = async (dataset, options = {}) => fitVariableSelector(carsSelector(options), dataset, true);
  return viaExtras(run, this, args);
}

/**
 * MC-UVE on its own (patworks.featureSelection.MCUVESelector fitted on
 * `dataset`, one response); options as mcuveSelector(). Returns { kind,
 * options, selected, supportMask, scores (FeatureScores: |mean| / SD per
 * variable; 0 for a constant variable, Infinity for a nonzero coefficient
 * that never varies), coefficientMean, coefficientSD, path (the variables
 * ranked by score: { rank, column, axis, score }), and with returnSamples
 * sampleRows / sampleIds }.
 */
export function mcuveSelect(...args) {
  const run = async (dataset, options = {}) => fitVariableSelector(mcuveSelector(options), dataset, true);
  return viaExtras(run, this, args);
}

/**
 * SPA on its own (patworks.featureSelection.SPASelector fitted on the
 * spectra of `dataset`; responses not needed); options as spaSelector().
 * Returns { kind, options, selected, supportMask, projectionOrder (columns
 * in the order chosen), residualNorms, path ({ step, column, axis,
 * residualNorm } per chosen variable), scores (per variable: its residual
 * norm when chosen, NaN otherwise) }.
 */
export function spaSelect(...args) {
  const run = async (dataset, options = {}) => fitVariableSelector(spaSelector(options), dataset, false);
  return viaExtras(run, this, args);
}

// ============================================================ mixture analysis: CLS, PACLS, MCR
//
// Ports of patworks.regression.CLS (classical least squares, with
// nonnegativity, stepwise selection and iterative optimization technology),
// patworks.regression.PACLS (prediction-augmented CLS) and
// patworks.decomposition.MCR (multivariate curve resolution by alternating
// least squares). All run in the extras module.
//
//   const model = await pw.fitCLS(mixtures, concentrations, { algorithm: "cnnls" });
//   const { concentrations } = await model.predict(newMixtures);
//   const run = await pw.mcr(spectra, { numComponents: 3, closure: true });
//   run.spectra; run.concentrations; run.lackOfFit; run.objectiveHistory;
//
// Matrices are { X: Float64Array, rows, cols } (row-major) or arrays of
// rows; results use { X, rows, cols }. Component indices are 0-based.
//
// A pipeline (and so crossValidate) carries one response per row, so CLS
// and PACLS are pipeline models in the forms that need at most one
// calibration concentration: a fixed library (pureSpectra), whose
// `component` (0-based) is the pipeline's prediction; or one analyte whose
// spectrum is estimated from the dataset's reference values (for PACLS with
// numResidualComponents, the residual shapes model what else varies). With
// several known concentrations per row, use fitCLS / fitPACLS.

const CLS_ALGORITHMS = ["ls", "snnls", "cnnls", "nnls", "stepwise", "stepwisennls", "iot"];

const CLS_DEFAULTS = {
  algorithm: "cnnls",
  pureSpectra: undefined,
  nonnegativeComponents: undefined,
  stepwiseConfidence: 0.95,
  tolerance: 1e-10,
  maxIterations: 500,
  estimateScale: false,
  conditionTolerance: 1e-10,
};

const PACLS_DEFAULTS = {
  pureSpectra: undefined,
  augmentation: undefined,
  numAugmentationComponents: undefined,
  numResidualComponents: 0,
  conditionTolerance: 1e-8,
};

const MCR_DEFAULTS = {
  numComponents: 2,
  concentrationNonnegative: true,
  spectrumNonnegative: true,
  closure: false,
  closureTotal: 1,
  knownSpectra: undefined,
  initialSpectra: undefined,
  numStarts: 1,
  seed: 0,
  maxIterations: 200,
  tolerance: 1e-8,
};

const MIXTURE_CODES = {
  "patworks:estimator:FeatureMismatch": "AXIS_MISMATCH",
  "patworks:regression:ResponseSize": "SHAPE_MISMATCH",
  "patworks:arguments:Size": "SHAPE_MISMATCH",
  "patworks:regression:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "patworks:decomposition:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "patworks:regression:NNLSConvergence": "NOT_CONVERGED",
  "patworks:regression:NumericalRange": "NON_FINITE_OUTPUT",
  "patworks:decomposition:NumericalRange": "NON_FINITE_OUTPUT",
  "patworks:regression:MissingCalibration": "MISSING_CALIBRATION",
  "patworks:regression:ConflictingCalibration": "INVALID_OPTION",
  "patworks:regression:ScaleNeedsClosure": "INVALID_OPTION",
  "patworks:regression:ConstraintSize": "INVALID_OPTION",
  "patworks:decomposition:ConstraintSize": "INVALID_OPTION",
  "patworks:regression:InactiveConstraint": "INVALID_OPTION",
  "patworks:decomposition:KnownSpectraSize": "SHAPE_MISMATCH",
  "patworks:decomposition:InitialSpectraSize": "SHAPE_MISMATCH",
  "patworks:regression:MixtureFractions": "INVALID_CALIBRATION",
  "patworks:regression:RankDeficientConcentrations": "INVALID_CALIBRATION",
  "patworks:regression:RankDeficientSpectra": "ILL_CONDITIONED",
  "patworks:regression:IndistinguishableMixtures": "ILL_CONDITIONED",
  "patworks:regression:IllConditionedSpectra": "ILL_CONDITIONED",
  "patworks:regression:NegativeFixedSpectra": "INFEASIBLE",
  "patworks:decomposition:NegativeFixedSpectra": "INFEASIBLE",
  "patworks:decomposition:NegativeInitialSpectra": "INFEASIBLE",
  "patworks:regression:InfeasibleConstraints": "INFEASIBLE",
  "MATLAB:validators:mustBeFinite": "NON_FINITE",
  "MATLAB:validators:mustBeNonempty": "MISSING_CALIBRATION",
};

/** An engine error of this section, typed by its PATworks id (kept in details.id). */
function mixtureError(error, fallback) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) return metricsError(error, fallback);
  return new PatworksError(MIXTURE_CODES[id] ?? (id.startsWith("MATLAB:validators:") || id === "patworks:mixture:InvalidOption" ? "INVALID_OPTION" : fallback), message, { id });
}

/** An option error that names PATworks' id, as the constructors raise it. */
const mixtureOptionError = (message, id = "patworks:mixture:InvalidOption") => new PatworksError(MIXTURE_CODES[id] ?? "INVALID_OPTION", `${message} (${id})`, { id });

/**
 * Options of `factory`: camelCase names, or MATLAB's capitalisation
 * (PureSpectra); unknown or repeated names are refused. Returns the given
 * values under the canonical names (defaults not filled in).
 */
function mixtureOptionNames(factory, options, defaults, extra = []) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `Options of ${factory} must be an object.`);
  }
  const names = [...Object.keys(defaults), ...extra];
  const out = {};
  for (const [key, value] of Object.entries(options)) {
    const name = names.find((k) => k.toLowerCase() === key.toLowerCase());
    if (!name) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${factory} (${names.join(", ")}).`);
    if (name in out) throw new PatworksError("INVALID_OPTION", `${factory} got ${name} twice.`);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/**
 * A matrix given as { X, rows, cols }, an array of rows, one flat list or
 * typed array (one row), or a dataset (its spectra). null and undefined are
 * "not given". Values must be numbers (NaN allowed only with `nan`).
 */
function mixtureMatrix(value, name, { nan = false, infinite } = {}) {
  if (value === undefined || value === null) return null;
  // Every element a number; with `nan` (free entries), null reads as NaN.
  const element = (v) => {
    if (typeof v === "number") return v;
    if (nan && v === null) return NaN;
    throw new PatworksError("INVALID_OPTION", `${name} must hold numbers${nan ? " (null or NaN for a free entry)" : ""}; got ${shown(v)}.`);
  };
  const isRow = (row) => Array.isArray(row) || ArrayBuffer.isView(row);
  let X;
  let rows;
  let cols;
  if (value instanceof Dataset) {
    [X, rows, cols] = [value.X, value.rows, value.cols];
  } else if (Array.isArray(value) && value.length && value.every(isRow)) {
    rows = value.length;
    cols = value[0].length;
    if (!value.every((row) => row.length === cols)) throw new PatworksError("SHAPE_MISMATCH", `${name} must be rows of equal length.`);
    X = Float64Array.from(value.flatMap((row) => Array.from(row, element)));
  } else if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    X = Float64Array.from(Array.from(value, element));
    [rows, cols] = [value.length ? 1 : 0, value.length];
  } else if (value && typeof value === "object" && isRow(value.X)) {
    rows = value.rows;
    cols = value.cols ?? (Number.isInteger(rows) && rows ? value.X.length / rows : 0);
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows * cols !== value.X.length) {
      throw new PatworksError("SHAPE_MISMATCH", `${name}: X has ${value.X.length} values for ${shown(rows)} rows of ${shown(cols)} columns.`);
    }
    X = Float64Array.from(Array.from(value.X, element));
  } else {
    throw new PatworksError("INVALID_OPTION", `${name} must be { X, rows, cols }, an array of rows, a list of numbers or a dataset.`);
  }
  if (!rows || !cols) throw new PatworksError("SHAPE_MISMATCH", `${name} must have at least one row and one column.`);
  for (const v of X) {
    if (nan ? v === Infinity || v === -Infinity : !Number.isFinite(v)) {
      if (infinite) throw mixtureOptionError(`${name}: ${infinite.message}`, infinite.id);
      throw new PatworksError("NON_FINITE", `${name} must hold finite numbers${nan ? " (null or NaN marks a free entry)" : ""}. (MATLAB:validators:mustBeFinite)`, { id: "MATLAB:validators:mustBeFinite" });
    }
  }
  return { X: Float64Array.from(X), rows, cols };
}

/**
 * PATworks' responseMatrix rule: a vector (a flat list, one row or one
 * column) of exactly `rows` values is a column; anything else keeps its shape.
 */
function responseShape(m, rows) {
  return m && (m.rows === 1 || m.cols === 1) && m.rows * m.cols === rows ? { X: m.X, rows, cols: 1 } : m;
}

/** A matrix as a step records it: a list of rows (JSON, for a recipe). */
const matrixRows = (m) => Array.from({ length: m.rows }, (_, i) => Array.from(m.X.subarray(i * m.cols, (i + 1) * m.cols)));

const isFiniteNumber = (v) => typeof v === "number" && Number.isFinite(v);

function booleanList(value, name) {
  const list = typeof value === "boolean" ? [value] : Array.isArray(value) ? value : null;
  if (!list || !list.length || !list.every((b) => typeof b === "boolean")) {
    throw mixtureOptionError(`${name} must be true, false or a list of them (one per component).`, "MATLAB:validators:mustBeA");
  }
  return list.slice();
}

/** cls() options checked as CLS's constructor checks them, resolved. */
function clsOptions(factory, options, { pipelineStep = false } = {}) {
  const given = mixtureOptionNames(factory, options, CLS_DEFAULTS, pipelineStep ? ["component"] : []);
  const o = { ...CLS_DEFAULTS, ...given };
  // Case-sensitive, as CLS.m's mustBeMember.
  if (typeof o.algorithm !== "string" || !CLS_ALGORITHMS.includes(o.algorithm)) {
    throw mixtureOptionError(`algorithm of ${factory} must be one of ${CLS_ALGORITHMS.map((a) => `"${a}"`).join(", ")}; got ${shown(o.algorithm)}.`, "MATLAB:validators:mustBeMember");
  }
  if (!(isFiniteNumber(o.stepwiseConfidence) && o.stepwiseConfidence > 0 && o.stepwiseConfidence < 1)) {
    throw mixtureOptionError(`stepwiseConfidence must lie strictly between 0 and 1; got ${shown(o.stepwiseConfidence)}.`, "MATLAB:validators:mustBeLessThan");
  }
  if (!(isFiniteNumber(o.tolerance) && o.tolerance > 0)) throw mixtureOptionError(`tolerance must be a positive finite number; got ${shown(o.tolerance)}.`, "MATLAB:validators:mustBePositive");
  if (!(Number.isInteger(o.maxIterations) && o.maxIterations >= 1)) throw mixtureOptionError(`maxIterations must be a whole number of at least 1; got ${shown(o.maxIterations)}.`, "MATLAB:validators:mustBePositive");
  if (typeof o.estimateScale !== "boolean") throw mixtureOptionError(`estimateScale must be true or false; got ${shown(o.estimateScale)}.`, "MATLAB:validators:mustBeA");
  if (!(isFiniteNumber(o.conditionTolerance) && o.conditionTolerance >= 0 && o.conditionTolerance < 1)) {
    throw mixtureOptionError(`conditionTolerance must be at least 0 and less than 1; got ${shown(o.conditionTolerance)}.`, "MATLAB:validators:mustBeLessThan");
  }
  if (o.estimateScale && o.algorithm !== "iot") throw mixtureOptionError('EstimateScale applies to Algorithm="iot" only.', "patworks:regression:ScaleNeedsClosure");
  const resolved = { algorithm: o.algorithm };
  if (o.pureSpectra !== undefined) resolved.pureSpectra = matrixRows(mixtureMatrix(o.pureSpectra, "pureSpectra"));
  // An empty list is CLS's default, false(0,1): no mask.
  if (o.nonnegativeComponents !== undefined && !(Array.isArray(o.nonnegativeComponents) && o.nonnegativeComponents.length === 0)) {
    resolved.nonnegativeComponents = booleanList(o.nonnegativeComponents, "nonnegativeComponents");
  }
  Object.assign(resolved, {
    stepwiseConfidence: o.stepwiseConfidence,
    tolerance: o.tolerance,
    maxIterations: o.maxIterations,
    estimateScale: o.estimateScale,
    conditionTolerance: o.conditionTolerance,
  });
  if (pipelineStep) resolved.component = componentOption(given.component, resolved.pureSpectra, factory);
  return resolved;
}

/** pacls() options checked as PACLS's constructor checks them, resolved. */
function paclsOptions(factory, options, { pipelineStep = false } = {}) {
  const given = mixtureOptionNames(factory, options, PACLS_DEFAULTS, pipelineStep ? ["component"] : []);
  const o = { ...PACLS_DEFAULTS, ...given };
  // An empty list is the default, as PACLS.m's ~isempty guard reads [].
  const emptyCount = (Array.isArray(o.numAugmentationComponents) || ArrayBuffer.isView(o.numAugmentationComponents)) && o.numAugmentationComponents.length === 0;
  if (emptyCount) o.numAugmentationComponents = undefined;
  if (o.numAugmentationComponents !== undefined) {
    // PACLS.m: mustBeNumeric, mustBeInteger, mustBePositive, then a scalar (ConstraintSize).
    let n = o.numAugmentationComponents;
    const list = Array.isArray(n) || ArrayBuffer.isView(n) ? Array.from(n) : [n];
    const what = `numAugmentationComponents must be a whole number of at least 1 (or left out: every shape as given); got ${shown(Array.isArray(n) ? JSON.stringify(n) : n)}.`;
    if (!list.every((v) => typeof v === "number")) throw mixtureOptionError(what, "MATLAB:validators:mustBeNumeric");
    if (!list.every((v) => Number.isInteger(v))) throw mixtureOptionError(what, "MATLAB:validators:mustBeInteger");
    if (!list.every((v) => v >= 1)) throw mixtureOptionError(what, "MATLAB:validators:mustBePositive");
    if (list.length !== 1) throw mixtureOptionError("NumAugmentationComponents must be a scalar.", "patworks:regression:ConstraintSize");
    o.numAugmentationComponents = list[0];
  }
  if (!(Number.isInteger(o.numResidualComponents) && o.numResidualComponents >= 0)) {
    throw mixtureOptionError(`numResidualComponents must be a whole number of at least 0; got ${shown(o.numResidualComponents)}.`, "MATLAB:validators:mustBeNonnegative");
  }
  if (!(isFiniteNumber(o.conditionTolerance) && o.conditionTolerance >= 0 && o.conditionTolerance < 1)) {
    throw mixtureOptionError(`conditionTolerance must be at least 0 and less than 1; got ${shown(o.conditionTolerance)}.`, "MATLAB:validators:mustBeLessThan");
  }
  const resolved = {};
  if (o.pureSpectra !== undefined) resolved.pureSpectra = matrixRows(mixtureMatrix(o.pureSpectra, "pureSpectra"));
  if (o.augmentation !== undefined) resolved.augmentation = matrixRows(mixtureMatrix(o.augmentation, "augmentation"));
  if (o.numAugmentationComponents !== undefined) resolved.numAugmentationComponents = o.numAugmentationComponents;
  resolved.numResidualComponents = o.numResidualComponents;
  resolved.conditionTolerance = o.conditionTolerance;
  if (pipelineStep) resolved.component = componentOption(given.component, resolved.pureSpectra, factory);
  return resolved;
}

/** The pipeline's reported component: 0-based, below the library's row count (0 without a library). */
function componentOption(component = 0, pure, factory) {
  const count = pure ? pure.length : 1;
  if (!(Number.isInteger(component) && component >= 0 && component < count)) {
    throw new PatworksError(
      "INVALID_OPTION",
      pure
        ? `component of ${factory} must be a whole number from 0 to ${count - 1} (a row of pureSpectra); got ${shown(component)}.`
        : `component of ${factory} must be 0 without pureSpectra: a pipeline calibrates one analyte from the dataset's reference values (use fitCLS / fitPACLS for several); got ${shown(component)}.`,
    );
  }
  return component;
}

/** A matrix of a step's or fitted model's recorded rows, for the engine. */
function flatRows(rows) {
  if (!rows) return { X: new Float64Array(0), rows: 0, cols: 0 };
  return { X: Float64Array.from(rows.flat()), rows: rows.length, cols: rows[0].length };
}

/**
 * Classical least squares (patworks.regression.CLS) as the model of a
 * pipeline. With `pureSpectra` (rows = components, in the space of the
 * preprocessed spectra) the library is fixed, the dataset's reference
 * values are not used to fit, and the pipeline predicts the concentration of
 * `component` (0-based, default 0). Without it, the spectrum of one analyte
 * is estimated from the dataset's reference values (one-component CLS).
 * Options as fitCLS: algorithm ("cnnls" default, "ls", "snnls", "nnls",
 * "stepwise", "stepwisennls", "iot"), nonnegativeComponents,
 * stepwiseConfidence (0.95), tolerance (1e-10), maxIterations (500),
 * estimateScale (false, "iot" only), conditionTolerance (1e-10).
 */
export function cls(options = {}) {
  return Object.freeze({ op: "cls", version: 1, ...clsOptions("cls()", options, { pipelineStep: true }) });
}

/**
 * Prediction-augmented CLS (patworks.regression.PACLS) as the model of a
 * pipeline: CLS whose library is augmented with interferent or drift shapes
 * (`augmentation`, rows) and with the leading `numResidualComponents` right
 * singular vectors of the calibration residuals. With `pureSpectra` the
 * library is fixed and `component` is reported; without it, one analyte's
 * spectrum is estimated from the reference values, and the residual shapes
 * then model the rest of the variation. Options: pureSpectra, augmentation,
 * numAugmentationComponents, numResidualComponents (0), conditionTolerance
 * (1e-8), component.
 */
export function pacls(options = {}) {
  return Object.freeze({ op: "pacls", version: 1, ...paclsOptions("pacls()", options, { pipelineStep: true }) });
}

const isMixtureModel = (step) => step?.op === "cls" || step?.op === "pacls";

/** The engine's options JSON of a CLS or PACLS step (matrices go separately). */
function engineMixtureOptions(step) {
  const { op, version, pureSpectra, augmentation, component, ...rest } = step;
  return JSON.stringify(rest);
}

/** Fit a ClsModel or PaclsModel handle on X (rows x cols) with concentrations C (or null). */
function fitMixtureHandle(step, X, rows, cols, C) {
  const pure = flatRows(step.pureSpectra);
  const conc = C ?? { X: new Float64Array(0), cols: 0 };
  try {
    if (step.op === "cls") {
      return xengine().ClsModel.fit(X, rows, cols, conc.X, conc.cols, pure.X, pure.rows, engineMixtureOptions(step));
    }
    const aug = flatRows(step.augmentation);
    return xengine().PaclsModel.fit(X ?? new Float64Array(0), X ? rows : 0, cols, conc.X, conc.cols, pure.X, pure.rows, aug.X, aug.rows, engineMixtureOptions(step));
  } catch (error) {
    throw mixtureError(error, "FIT_FAILED");
  }
}

const matrixOf = (values, rows, cols) => ({ X: Float64Array.from(values), rows, cols });

/** A MixtureOutput read into plain arrays (and freed). */
function readMixtureOutput(out, rows, cols, ids, pacls = false) {
  try {
    const k = out.components;
    const detail = {
      ...(ids ? { ids: ids.slice() } : {}),
      concentrations: matrixOf(out.concentrations, rows, k),
      reconstruction: matrixOf(out.reconstruction, rows, cols),
      residuals: matrixOf(out.residuals, rows, cols),
      qResiduals: Float64Array.from(out.qResiduals),
    };
    const scale = out.scale;
    if (scale.length) detail.scale = Float64Array.from(scale);
    const selected = out.selected;
    if (selected.length) detail.selected = Array.from({ length: rows }, (_, i) => Array.from(selected.subarray(i * k, (i + 1) * k), (b) => b === 1));
    if (pacls) detail.augmentationScores = matrixOf(out.augmentationScores, rows, out.augmentationColumns);
    if (out.zeroScale) detail.warnings = [`${out.zeroScale} spectra have no positive fit to the library (fitted scale 0); their fractions are NaN. (patworks:regression:ZeroScale)`];
    return detail;
  } finally {
    out.free();
  }
}

/** Spectra to predict: a dataset (on `axis` when the model has one) or a matrix of `cols` columns. */
function mixtureInput(data, cols, axis, what) {
  if (data instanceof Dataset) {
    if (axis && !sameAxis(data.axis, axis)) {
      throw new PatworksError("AXIS_MISMATCH", `${what}: the model was fitted on ${describeAxis(axis, null)}; these data have ${describeAxis(data.axis, data.axisUnit)}.`);
    }
    requireFiniteSpectra(data, what);
    return { X: data.X, rows: data.rows, cols: data.cols, ids: data.ids };
  }
  const m = mixtureMatrix(data, what);
  if (!m) throw new PatworksError("INVALID_OPTION", `${what} needs spectra: a dataset, { X, rows, cols } or an array of rows.`);
  if (m.cols !== cols) {
    throw new PatworksError("AXIS_MISMATCH", `${what}: the model has ${cols} variables; these spectra have ${m.cols}. (patworks:estimator:FeatureMismatch)`, { id: "patworks:estimator:FeatureMismatch" });
  }
  return m;
}

/** Concentration residuals and PATworks' predictionMetrics of a detail against `reference`. */
function withMetrics(detail, reference, what) {
  const C = detail.concentrations;
  const truth = responseShape(mixtureMatrix(reference, what), C.rows);
  if (!truth) throw new PatworksError("INVALID_OPTION", `${what} needs reference concentrations.`);
  if (truth.rows !== C.rows || truth.cols !== C.cols) {
    throw new PatworksError("SHAPE_MISMATCH", `${what}: ${truth.rows} x ${truth.cols} reference concentrations for ${C.rows} x ${C.cols} predicted. (patworks:regression:ResponseSize)`, { id: "patworks:regression:ResponseSize" });
  }
  const residuals = Float64Array.from(truth.X, (v, i) => v - C.X[i]);
  // Rows with NaN fractions (no positive scale) are left out of the metrics, as in CLS.diagnostics.
  const valid = [];
  for (let i = 0; i < C.rows; i++) if (C.X.subarray(i * C.cols, (i + 1) * C.cols).every(Number.isFinite)) valid.push(i);
  let metrics = null;
  if (valid.length) {
    const pick = (m) => Float64Array.from(valid.flatMap((i) => Array.from(m.subarray(i * C.cols, (i + 1) * C.cols))));
    let json;
    try {
      json = JSON.parse(xengine().mixtureMetrics(pick(truth.X), pick(C.X), valid.length, C.cols));
    } catch (error) {
      throw mixtureError(error, "DIAGNOSTICS_FAILED");
    }
    metrics = Object.fromEntries(Object.entries(json).map(([key, v]) => [key, Array.isArray(v) ? Float64Array.from(v, (x) => x ?? NaN) : v]));
  }
  return { ...detail, concentrationResiduals: { X: residuals, rows: C.rows, cols: C.cols }, metrics };
}

/**
 * PATworks' score of a mixture model: patworks.metrics.r2 of the predicted
 * concentrations against `reference` (rows x components), the mean of the
 * components' R², with optional sampleWeights.
 */
function mixtureScore(detail, reference, sampleWeights, what) {
  if (reference === undefined || reference === null) {
    throw new PatworksError("MISSING_RESPONSES", `${what} needs reference concentrations: a matrix, or a dataset whose reference values are all finite. (patworks:estimator:MissingResponses)`, { id: "patworks:estimator:MissingResponses" });
  }
  const C = detail.concentrations;
  // The responseMatrix vector rule, as diagnostics() (PATworks' r2 itself would refuse a flat list).
  const truth = responseShape(mixtureMatrix(reference, what), C.rows);
  if (truth.rows !== C.rows || truth.cols !== C.cols) {
    throw new PatworksError("SHAPE_MISMATCH", `${what}: ${truth.rows} x ${truth.cols} reference concentrations for ${C.rows} x ${C.cols} predicted.`);
  }
  const weights = sampleWeights === undefined ? undefined : Float64Array.from(sampleWeights);
  const column = (m, j) => Float64Array.from({ length: m.rows }, (_, i) => m.X[i * m.cols + j]);
  let total = 0;
  for (let j = 0; j < C.cols; j++) total += scoreResponse(column(truth, j), column(C, j), weights).r2;
  return total / C.cols;
}

/**
 * Calibration concentrations for fitCLS / fitPACLS: the given matrix (a
 * vector of one value per spectrum is a column, as PATworks'
 * responseMatrix makes it), or a dataset's reference values (one component).
 */
function calibrationConcentrations(data, C, rows, name) {
  if (C !== undefined && C !== null) {
    const m = responseShape(mixtureMatrix(C, name), rows);
    if (m.rows !== rows) {
      throw new PatworksError("SHAPE_MISMATCH", `${name}: ${m.rows} rows of concentrations for ${rows} spectra; one row per spectrum. (patworks:regression:ResponseSize)`, { id: "patworks:regression:ResponseSize" });
    }
    return m;
  }
  if (data instanceof Dataset) {
    const missing = data.ids.filter((_, i) => !Number.isFinite(data.y[i]));
    if (missing.length) {
      throw new PatworksError("NON_FINITE", `${name}: these rows have missing or infinite reference values: ${missing.join(", ")}. Give the concentrations, or leave those rows out.`, { ids: missing });
    }
    return { X: Float64Array.from(data.y), rows: data.rows, cols: 1 };
  }
  return null;
}

/** A dataset's reference values as a one-column reference, when all are finite (PATworks' unwrapData). */
const storedResponses = (data) => (data instanceof Dataset && Array.from(data.y).every(Number.isFinite) ? Array.from(data.y, (v) => [v]) : undefined);

/** A fitted CLS or PACLS model (fitCLS, fitPACLS). */
class FittedMixtureModel {
  #handle;

  constructor(method, options, handle, data, calibration) {
    this.#handle = handle;
    this.method = method;
    this.options = Object.freeze(options);
    this.numComponents = handle.components;
    this.columns = handle.columns;
    this.axis = data instanceof Dataset ? Float64Array.from(data.axis) : null;
    this.axisUnit = data instanceof Dataset ? data.axisUnit : null;
    this.spectra = matrixOf(handle.spectra, this.numComponents, this.columns);
    this.conditionRatio = handle.conditionRatio;
    this.warnings = [];
    if (method === "CLS") {
      this.spectraSource = handle.spectraSource;
      this.calibration = calibration ? readMixtureOutput(handle.calibration(), calibration.rows, this.columns, calibration.ids) : null;
    } else {
      this.suppliedAugmentation = matrixOf(handle.suppliedAugmentation, handle.suppliedAugmentation.length / this.columns, this.columns);
      this.residualShapes = matrixOf(handle.residualShapes, handle.residualShapes.length / this.columns, this.columns);
      const all = [...this.suppliedAugmentation.X, ...this.residualShapes.X];
      this.augmentationSpectra = matrixOf(all, all.length / this.columns, this.columns);
      this.residualSingularValues = Float64Array.from(handle.residualSingularValues);
      // False when only the leading numResidualComponents values were computed (large residuals; see the README).
      this.residualSingularValuesComplete = handle.residualSingularValuesComplete;
      for (const id of JSON.parse(handle.warnings)) {
        if (id === "patworks:regression:ResidualShapesNoEffect") {
          this.warnings.push(
            `Without calibration concentrations the residual shapes are orthogonal to the pure spectra, so numResidualComponents=${options.numResidualComponents} leaves the concentrations equal to CLS (it changes only augmentationScores and residuals). To correct an interferent, fit with known concentrations or supply its shape in augmentation. (${id})`,
          );
        }
      }
    }
  }

  #live() {
    if (!this.#handle) throw new PatworksError("STALE_HANDLE", `This fitted ${this.method} model was disposed.`);
    return this.#handle;
  }

  /**
   * Concentrations of new spectra (a dataset on the model's axis, or a
   * matrix): { ids (datasets), concentrations, reconstruction, residuals,
   * qResiduals }, plus CLS's scale and selected, PACLS's
   * augmentationScores. PACLS takes { augmentation }: shapes known only now,
   * added for this call.
   */
  async predict(data, options = {}) {
    const handle = this.#live();
    onlyOptions(`predict() of a ${this.method} model`, options, this.method === "PACLS" ? ["augmentation"] : []);
    const x = mixtureInput(data, this.columns, this.axis, "predict()");
    let out;
    try {
      if (this.method === "CLS") out = handle.predict(x.X, x.rows);
      else {
        let extra = mixtureMatrix(options.augmentation, "augmentation");
        // PACLS.m shapes(): any vector of the spectral width is one shape.
        if (extra && (extra.rows === 1 || extra.cols === 1) && extra.rows * extra.cols === this.columns) extra = { X: extra.X, rows: 1, cols: this.columns };
        if (extra && extra.cols !== this.columns) {
          throw new PatworksError("AXIS_MISMATCH", `augmentation has ${extra.cols} variables; the model has ${this.columns}. (patworks:estimator:FeatureMismatch)`, { id: "patworks:estimator:FeatureMismatch" });
        }
        out = handle.predict(x.X, x.rows, extra?.X ?? new Float64Array(0), extra?.rows ?? 0);
      }
    } catch (error) {
      throw mixtureError(error, "PREDICT_FAILED");
    }
    return readMixtureOutput(out, x.rows, this.columns, x.ids, this.method === "PACLS");
  }

  /**
   * predict() plus, against `reference` concentrations (rows x components;
   * a dataset's reference values for one component), the concentration
   * residuals (reference - predicted) and PATworks' predictionMetrics per
   * component: RMSE, MAE, Bias, SEP, Syx, R2, Slope, Intercept, NumSamples.
   */
  async diagnostics(data, reference, options = {}) {
    onlyOptions(`diagnostics() of a ${this.method} model`, options, this.method === "PACLS" ? ["augmentation"] : []);
    const detail = await this.predict(data, options);
    const truth = reference ?? storedResponses(data);
    if (truth === undefined) {
      throw new PatworksError("MISSING_RESPONSES", "diagnostics() needs reference concentrations: a matrix, or a dataset whose reference values are all finite. (patworks:estimator:MissingResponses)", { id: "patworks:estimator:MissingResponses" });
    }
    return withMetrics(detail, truth, "diagnostics()");
  }

  /**
   * R² of the predicted concentrations (patworks.metrics.r2: the mean over
   * components) against `reference` (a dataset's reference values for one
   * component); options: { sampleWeights, augmentation (PACLS) }.
   */
  async score(data, reference, options = {}) {
    onlyOptions(`score() of a ${this.method} model`, options, this.method === "PACLS" ? ["sampleWeights", "augmentation"] : ["sampleWeights"]);
    const { sampleWeights, ...rest } = options;
    const detail = await this.predict(data, rest);
    return mixtureScore(detail, reference ?? storedResponses(data), sampleWeights, "score()");
  }

  /** The method and its resolved options (pure spectra and shapes as lists of rows). */
  describe() {
    return { op: this.method, version: 1, ...this.options };
  }

  /** Release the engine's copy of the model. */
  dispose() {
    this.#handle?.free();
    this.#handle = null;
  }
}

/**
 * Fit classical least squares (patworks.regression.CLS) on mixture spectra
 * `data` (a dataset or a matrix) and their concentrations `C` (rows x
 * components; a dataset's reference values when left out: one component),
 * or, with options.pureSpectra, keep that fixed library (C must then be
 * left out; `data` gives the width and the calibration concentrations).
 * Options: algorithm ("cnnls": nonnegative concentrations; "ls"; "snnls":
 * nonnegative estimated spectra; "nnls": both; "stepwise" and "stepwisennls":
 * per-spectrum forward selection of components by F test at
 * stepwiseConfidence; "iot": fractions that are nonnegative and sum to one),
 * nonnegativeComponents (one boolean per component), estimateScale ("iot":
 * also fit one factor per spectrum), conditionTolerance, tolerance,
 * maxIterations. Returns a fitted model: spectra, calibration, predict(),
 * diagnostics(), score(), describe(), dispose().
 */
export function fitCLS(...args) {
  const run = async (data, C, options = {}) => {
    const o = clsOptions("fitCLS()", options ?? {});
    const x = mixtureMatrix(data, "fitCLS() spectra");
    if (!x) throw new PatworksError("INVALID_OPTION", "fitCLS() needs spectra: a dataset, { X, rows, cols } or an array of rows.");
    const conc = o.pureSpectra ? (C === undefined || C === null ? null : calibrationConcentrations(data, C, x.rows, "fitCLS() concentrations")) : calibrationConcentrations(data, C, x.rows, "fitCLS() concentrations");
    const handle = fitMixtureHandle({ op: "cls", ...o }, x.X, x.rows, x.cols, conc);
    return new FittedMixtureModel("CLS", o, handle, data, { rows: x.rows, ids: data instanceof Dataset ? data.ids : undefined });
  };
  return viaExtras(run, this, args);
}

/**
 * Fit prediction-augmented CLS (patworks.regression.PACLS): the pure spectra
 * K = C \ X from calibration spectra `data` and concentrations `C` (a
 * dataset's reference values when left out), or options.pureSpectra (then
 * `data` is optional: it gives residual shapes, with C their residuals
 * X - C K). Options: augmentation (interferent or drift shapes, rows),
 * numAugmentationComponents (keep the leading right singular vectors of
 * augmentation), numResidualComponents (0: add the leading right singular
 * vectors of the calibration residuals), conditionTolerance (1e-8).
 * Returns a fitted model like fitCLS's, with suppliedAugmentation,
 * residualShapes, augmentationSpectra, residualSingularValues (all of
 * them, or only the leading numResidualComponents for large residuals:
 * residualSingularValuesComplete says which), and
 * augmentationScores in every prediction.
 */
export function fitPACLS(...args) {
  const run = async (data, C, options = {}) => {
    const o = paclsOptions("fitPACLS()", options ?? {});
    const x = mixtureMatrix(data, "fitPACLS() spectra");
    if (!x && !o.pureSpectra) {
      throw mixtureOptionError("Supply PureSpectra or calibration spectra with concentrations.", "patworks:regression:MissingCalibration");
    }
    let conc = null;
    // A fixed library ignores a dataset's reference values (as PATworks ignores a SpectralData's Y).
    if (x && (!o.pureSpectra || (C !== undefined && C !== null))) conc = calibrationConcentrations(data, C, x.rows, "fitPACLS() concentrations");
    else if (C !== undefined && C !== null) throw mixtureOptionError("Concentrations need calibration spectra X.", "patworks:regression:ConflictingCalibration");
    if (!o.pureSpectra && !conc) throw mixtureOptionError("Supply PureSpectra or calibration spectra with concentrations.", "patworks:regression:MissingCalibration");
    const cols = x ? x.cols : o.pureSpectra[0].length;
    const handle = fitMixtureHandle({ op: "pacls", ...o }, x?.X ?? null, x?.rows ?? 0, cols, conc);
    return new FittedMixtureModel("PACLS", o, handle, data, null);
  };
  return viaExtras(run, this, args);
}

/** mcr() options checked as MCR's constructor checks them, resolved. */
function mcrOptions(options) {
  const given = mixtureOptionNames("mcr()", options, MCR_DEFAULTS);
  const o = { ...MCR_DEFAULTS, ...given };
  for (const name of ["numComponents", "numStarts", "maxIterations"]) {
    if (!(Number.isInteger(o[name]) && o[name] >= 1)) throw mixtureOptionError(`${name} must be a whole number of at least 1; got ${shown(o[name])}.`, "MATLAB:validators:mustBePositive");
  }
  if (!(Number.isInteger(o.seed) && o.seed >= 0 && o.seed <= 4294967295)) {
    throw mixtureOptionError(`seed must be a whole number from 0 to 4294967295; got ${shown(o.seed)}.`, "MATLAB:validators:mustBeLessThanOrEqual");
  }
  if (!(isFiniteNumber(o.tolerance) && o.tolerance > 0)) throw mixtureOptionError(`tolerance must be a positive finite number; got ${shown(o.tolerance)}.`, "MATLAB:validators:mustBePositive");
  if (!(isFiniteNumber(o.closureTotal) && o.closureTotal > 0)) throw mixtureOptionError(`closureTotal must be a positive finite number; got ${shown(o.closureTotal)}.`, "MATLAB:validators:mustBePositive");
  if (typeof o.closure !== "boolean") throw mixtureOptionError(`closure must be true or false; got ${shown(o.closure)}.`, "MATLAB:validators:mustBeA");
  const masks = {};
  for (const name of ["concentrationNonnegative", "spectrumNonnegative"]) {
    const list = booleanList(o[name], name);
    if (list.length !== 1 && list.length !== o.numComponents) {
      throw mixtureOptionError(`${name}: a nonnegativity mask must be one boolean or one per component (${o.numComponents}); got ${list.length}.`, "patworks:decomposition:ConstraintSize");
    }
    masks[name] = list.length === 1 ? list[0] : list;
  }
  const resolved = { numComponents: o.numComponents, ...masks, closure: o.closure, closureTotal: o.closureTotal };
  if (o.knownSpectra !== undefined) {
    const infinite = { id: "patworks:decomposition:KnownSpectraSize", message: "KnownSpectra must be finite/NaN with input width and at most NumComponents rows." };
    resolved.knownSpectra = matrixRows(mixtureMatrix(o.knownSpectra, "knownSpectra", { nan: true, infinite })).map((row) => row.map((v) => (Number.isNaN(v) ? null : v)));
  }
  if (o.initialSpectra !== undefined) resolved.initialSpectra = matrixRows(mixtureMatrix(o.initialSpectra, "initialSpectra"));
  Object.assign(resolved, { numStarts: o.numStarts, seed: o.seed, maxIterations: o.maxIterations, tolerance: o.tolerance });
  return resolved;
}

/**
 * Multivariate curve resolution by alternating least squares
 * (patworks.decomposition.MCR; Tauler 1995): factor the spectra of `data`
 * (a dataset, whose reference values are ignored, or a matrix) as
 * X = C S + E with `numComponents` (2) pure spectra S and their
 * concentrations C. Options: concentrationNonnegative and
 * spectrumNonnegative (true; or one boolean per component), closure (false:
 * each row of C sums to closureTotal, 1), knownSpectra (up to numComponents
 * rows of fixed spectra; null or NaN entries are free), initialSpectra
 * (numComponents x variables; else random starts), numStarts (1; the best
 * fit is kept), seed (0; MATLAB's mt19937ar stream, so the starts are
 * PATworks'), maxIterations (200), tolerance (1e-8, relative change of the
 * fit). No centring.
 *
 * Returns { concentrations, spectra, reconstruction, residuals, qResiduals,
 * lackOfFit (100 ||E|| / ||X||, percent), varianceExplained (100 (1 -
 * ||E||² / ||X||²)), objectiveHistory (sum of squared residuals at the
 * start and after each accepted iteration), normalizedObjectiveHistory,
 * numIterations, converged, terminationReason, startObjectives,
 * normalizedStartObjectives, selectedStart (0-based), rejectedObjective
 * (not in PATworks: the normalised objective of the step whose rise ended
 * the run, else null), options, ids, axis,
 * predict(newData) (concentrations with S fixed), score(newData,
 * reference), describe(), dispose() }.
 * The solution is unique only up to each component's scale (moved between
 * C and S) and, without enough constraints, rotation; the order follows the
 * start.
 */
export function mcr(...args) {
  const run = async (data, options = {}) => {
    const o = mcrOptions(options ?? {});
    if (data instanceof Dataset) requireFiniteSpectra(data, "mcr()");
    const x = mixtureMatrix(data, "mcr() spectra");
    if (!x) throw new PatworksError("INVALID_OPTION", "mcr() needs spectra: a dataset, { X, rows, cols } or an array of rows.");
    const initial = flatRows(o.initialSpectra);
    const known = flatRows(o.knownSpectra?.map((row) => row.map((v) => v ?? NaN)));
    const { knownSpectra, initialSpectra, ...rest } = o;
    let handle;
    try {
      handle = xengine().McrModel.fit(x.X, x.rows, x.cols, JSON.stringify(rest), initial.X, initial.rows, known.X, known.rows);
    } catch (error) {
      throw mixtureError(error, "FIT_FAILED");
    }
    try {
      const k = handle.components;
      const history = JSON.parse(handle.history);
      const spectra = matrixOf(handle.spectra, k, x.cols);
      const C = matrixOf(handle.calibrationConcentrations, x.rows, k);
      // The fit itself: C S of the final iteration (predict() re-solves C).
      const reconstruction = new Float64Array(x.rows * x.cols);
      for (let i = 0; i < x.rows; i++) {
        for (let a = 0; a < k; a++) {
          const c = C.X[i * k + a];
          if (c !== 0) for (let j = 0; j < x.cols; j++) reconstruction[i * x.cols + j] += c * spectra.X[a * x.cols + j];
        }
      }
      const residuals = Float64Array.from(x.X, (v, i) => v - reconstruction[i]);
      const qResiduals = Float64Array.from({ length: x.rows }, (_, i) => residuals.subarray(i * x.cols, (i + 1) * x.cols).reduce((t, v) => t + v * v, 0));
      const sse = qResiduals.reduce((t, v) => t + v, 0);
      const energy = x.X.reduce((t, v) => t + v * v, 0);
      const axis = data instanceof Dataset ? Float64Array.from(data.axis) : null;
      const cols = x.cols;
      let live = handle;
      const result = {
        ...(data instanceof Dataset ? { ids: data.ids.slice(), axis, axisUnit: data.axisUnit } : {}),
        options: Object.freeze(o),
        numComponents: k,
        concentrations: C,
        spectra,
        reconstruction: { X: reconstruction, rows: x.rows, cols },
        residuals: { X: residuals, rows: x.rows, cols },
        qResiduals,
        lackOfFit: energy > 0 ? 100 * Math.sqrt(sse / energy) : 0,
        varianceExplained: energy > 0 ? 100 * (1 - sse / energy) : 100,
        objectiveHistory: Float64Array.from(history.objectiveHistory, (v) => v ?? NaN),
        normalizedObjectiveHistory: Float64Array.from(history.normalizedObjectiveHistory, (v) => v ?? NaN),
        numIterations: history.numIterations,
        converged: history.converged,
        terminationReason: history.terminationReason,
        startObjectives: Float64Array.from(history.startObjectives, (v) => v ?? NaN),
        normalizedStartObjectives: Float64Array.from(history.normalizedStartObjectives, (v) => v ?? NaN),
        selectedStart: history.selectedStart,
        // Not in PATworks: the normalised objective of the step whose rise
        // ended the run (numerical-stationarity or nondecreasing-step-rejected), else null.
        rejectedObjective: history.rejectedObjective ?? null,
        /** Concentrations of new spectra with the resolved spectra fixed (PATworks' MCR.predict). */
        async predict(newData) {
          if (!live) throw new PatworksError("STALE_HANDLE", "This MCR result was disposed.");
          const input = mixtureInput(newData, cols, axis, "predict()");
          let res;
          try {
            res = live.predict(input.X, input.rows);
          } catch (error) {
            throw mixtureError(error, "PREDICT_FAILED");
          }
          return readMixtureOutput(res, input.rows, cols, input.ids);
        },
        /** R² of predict(newData)'s concentrations against `reference` (a dataset's reference values when left out; PATworks' MCR.score); options { sampleWeights }. */
        async score(newData, reference, options = {}) {
          onlyOptions("score() of an MCR result", options, ["sampleWeights"]);
          // As PATworks' unwrapData: a dataset's reference values when no reference is given.
          return mixtureScore(await this.predict(newData), reference ?? storedResponses(newData), options.sampleWeights, "score()");
        },
        /** The method and its resolved options. */
        describe() {
          return { op: "MCR", version: 1, ...o };
        },
        /** Release the engine's copy of the resolved spectra. */
        dispose() {
          live?.free();
          live = null;
        },
      };
      return Object.freeze(result);
    } catch (error) {
      handle.free();
      throw mixtureError(error, "FIT_FAILED");
    }
  };
  return viaExtras(run, this, args);
}

// ---- CLS and PACLS in pipelines

/** A fitted pipeline ending with cls() or pacls(). */
class FittedMixturePipeline {
  constructor(steps, handle, dataset, prepared) {
    calibrationDigests.set(this, spectraDigest(dataset.X)); // normalizationReport's fitOn check
    const last = steps[steps.length - 1];
    this.steps = steps;
    this.modelType = last.op;
    this.components = null;
    this.component = last.component;
    this.axis = dataset.axis.slice();
    this.axisUnit = dataset.axisUnit;
    this.responseName = dataset.responseName;
    this.responseUnit = dataset.responseUnit;
    this.trainIds = dataset.ids.slice();
    this.model = handle;
    this.preprocessor = prepared.handle;
    this.keptColumns = prepared.kept ?? dataset.axis.map((_, j) => j);
    this.outputAxis = prepared.axis;
    this.numComponents = handle.components;
    // The library, in the space of the preprocessed spectra.
    this.spectra = matrixOf(handle.spectra, handle.components, handle.columns);
    this.conditionRatio = handle.conditionRatio;
    this.warnings = [];
    if (last.op === "pacls") {
      for (const id of JSON.parse(handle.warnings)) {
        if (id === "patworks:regression:ResidualShapesNoEffect") {
          this.warnings.push(`With a fixed library the pipeline fits without concentrations, so the residual shapes are orthogonal to the pure spectra and leave the concentrations equal to CLS. (${id})`);
        }
      }
    }
  }

  #prepare(dataset) {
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
    return X;
  }

  #run(dataset) {
    const X = this.#prepare(dataset);
    let out;
    try {
      out = this.modelType === "cls" ? this.model.predict(X, dataset.rows) : this.model.predict(X, dataset.rows, new Float64Array(0), 0);
    } catch (error) {
      throw mixtureError(error, "PREDICT_FAILED");
    }
    return readMixtureOutput(out, dataset.rows, this.model.columns, dataset.ids, this.modelType === "pacls");
  }

  /** The concentration of `component` for every row of `dataset`. */
  async predict(dataset) {
    const detail = this.#run(dataset);
    const { X, cols } = detail.concentrations;
    const values = Float64Array.from({ length: dataset.rows }, (_, i) => X[i * cols + this.component]);
    return new Predictions(dataset.ids.slice(), values, this.responseName, this.responseUnit);
  }

  /** Every component's concentration with the residuals (as fitCLS / fitPACLS predict()). */
  async concentrations(dataset) {
    return this.#run(dataset);
  }

  async diagnostics() {
    throw new PatworksError("UNSUPPORTED_MODEL", `diagnostics() needs a latent-variable model, pls() or pcr(); ${this.modelType}() has no scores (concentrations() gives its residuals and Q).`);
  }

  async vip() {
    throw new PatworksError("UNSUPPORTED_MODEL", `vip() needs a pipeline ending with pls(); this one ends with ${this.modelType}().`);
  }

  async selectivityRatio() {
    throw new PatworksError("UNSUPPORTED_MODEL", `selectivityRatio() needs a pipeline ending with pls(); this one ends with ${this.modelType}().`);
  }

  /** Release the engine's copy of the model. */
  dispose() {
    this.model?.free();
    this.preprocessor?.free();
    this.model = null;
    this.preprocessor = null;
  }
}

// What the selectors of a fitted mixture pipeline chose (as FittedPipeline's).
Object.defineProperty(FittedMixturePipeline.prototype, "selectors", Object.getOwnPropertyDescriptor(FittedPipeline.prototype, "selectors"));

class MixturePipeline {
  constructor(steps) {
    const last = steps[steps.length - 1];
    const { op, version, ...options } = last;
    if (version !== undefined && version !== 1) {
      throw new PatworksError("INVALID_OPTION", `This engine reads version 1 model steps; got version ${shown(version)}.`);
    }
    // A step rebuilt from a recipe's JSON (or written by hand) is checked as
    // the factory checks it, and kept as the factory resolves it: canonical
    // names, every default and the component filled in.
    const resolved = Object.freeze({ op, version: 1, ...(op === "cls" ? clsOptions : paclsOptions)(`${op}()`, options, { pipelineStep: true }) });
    refuseOrthogonalSteps(steps.slice(0, -1), `${op}()`);
    for (const step of steps.slice(0, -1)) {
      if (!step || typeof step.op !== "string" || isAnyModel(step)) {
        throw new PatworksError("UNSUPPORTED_PIPELINE", "Only the last step of a pipeline may be a model; the others must be preprocessing steps.");
      }
    }
    this.steps = Object.freeze([...steps.slice(0, -1), resolved]);
    Object.freeze(this);
  }

  /** Whether fitting uses the dataset's reference values (no fixed library). */
  get usesResponses() {
    return !this.steps[this.steps.length - 1].pureSpectra;
  }

  /** Fit on the rows of `dataset` alone and return a new fitted pipeline. */
  fit(...args) {
    const run = async function (dataset) {
      const last = this.steps[this.steps.length - 1];
      const responses = this.usesResponses || hasSelectorSteps(this.steps.slice(0, -1));
      requireFinite(dataset, { response: responses });
      const prepared = fitPreprocessing(this.steps.slice(0, -1), dataset);
      let handle;
      try {
        const C = this.usesResponses ? { X: Float64Array.from(dataset.y), cols: 1 } : null;
        handle = fitMixtureHandle(last, prepared.X, dataset.rows, prepared.cols, C);
      } catch (error) {
        prepared.handle?.free();
        throw error;
      }
      return new FittedMixturePipeline(this.steps, handle, dataset, prepared);
    };
    return viaExtras(run, this, args);
  }

  /** The steps with every parameter resolved, for a recipe. */
  describe() {
    const pre = this.steps.slice(0, -1);
    return [...(pre.length ? resolveSteps(pre) : []), { ...this.steps[this.steps.length - 1] }];
  }
}

/**
 * crossValidate of a cls() or pacls() pipeline: the whole pipeline is
 * refitted on every training fold (preprocessing and model, a fixed
 * library included) and predicts the held-out rows. Same result as
 * crossValidate's, with components and bestComponents null and one-value
 * rmsecv and rmsec (the RMSE of the model fitted on every row, on its rows).
 */
async function crossValidateMixture(template, dataset, options) {
  const names = dataset.groupNames();
  const split = resolveSplit(dataset.rows, options, names.length);
  requireFinite(dataset, { response: true });
  checkFlat(template.steps.slice(0, -1), dataset);
  const foldIds = classFolds(dataset, split, names);
  const numFolds = Math.max(...foldIds) + 1;
  const values = new Float64Array(dataset.rows).fill(NaN);
  for (let k = 0; k < numFolds; k++) {
    const train = [];
    const test = [];
    foldIds.forEach((f, i) => (f === k ? test : train).push(i));
    if (!test.length) continue;
    let fitted;
    try {
      fitted = await template.fit(dataset.take(train));
      const out = await fitted.predict(dataset.take(test));
      test.forEach((i, r) => (values[i] = out.values[r]));
    } catch (error) {
      const held = test.map((i) => dataset.ids[i]);
      const what =
        split.method === "groups"
          ? `without ${dataset.groupName ?? "group"} "${names[k]}"`
          : held.length === 1
            ? `without ${held[0]}`
            : `of fold ${k + 1} of ${numFolds} (without ${held.slice(0, 3).join(", ")}${held.length > 3 ? `, … ${held.length} rows` : ""})`;
      const typed = error instanceof PatworksError ? error : mixtureError(error, "CV_FAILED");
      throw new PatworksError(typed.code === "FIT_FAILED" || typed.code === "PREDICT_FAILED" ? "CV_FAILED" : typed.code, `Training rows ${what}: ${typed.message}`, typed.details);
    } finally {
      fitted?.dispose();
    }
  }
  const rmseOf = (truth, predicted) => Math.sqrt(truth.reduce((t, v, i) => t + (v - predicted[i]) ** 2, 0) / truth.length);
  const full = await template.fit(dataset);
  let rmsec;
  try {
    rmsec = rmseOf(dataset.y, (await full.predict(dataset)).values);
  } finally {
    full.dispose();
  }
  const rmse = rmseOf(dataset.y, values);
  return {
    ...split,
    ...(split.method === "groups" ? { foldNames: names } : {}),
    warnings: groupWarnings(dataset, split, foldIds, names),
    numFolds,
    foldIds: Array.from(foldIds),
    predictions: new Predictions(dataset.ids.slice(), values, dataset.responseName, dataset.responseUnit),
    rmse,
    components: null,
    rmsecv: Float64Array.of(rmse),
    rmsec: Float64Array.of(rmsec),
    bestComponents: null,
  };
}

// ============================================================ orthogonal and interference filters
//
// Ports of patworks.preprocessing.OSC, OPLSFilter, DirectOrthogonalization,
// EPO and GLSW (Rust: orthogonal, as chain items of supervised_pipeline; in
// the extras module). They are pipeline steps that learn when the pipeline
// is fitted:
//
// - OSC, OPLSFilter and DirectOrthogonalization learn from the calibration
//   spectra and their reference values. crossValidate refits them on the
//   training rows of every fold with those rows' references only, so a
//   held-out row's reference never reaches the filter that is applied to it.
// - EPO and GLSW learn from nuisance spectra given with the step itself
//   (xExternal: the same samples at several temperatures, on two
//   instruments, replicate scans; xReference for GLSW's paired mode), never
//   from the dataset's rows: the step carries them whole into every fold, as
//   PATworks' crossValidate keeps Metadata.XExternal whole. EPO projects
//   about the mean of the rows it is fitted on (the training rows of a
//   fold). GLSW without xExternal learns from the rows it is fitted on
//   (mode "single": their covariance; mode "grouped": their deviations
//   within dataset.groups, the training rows' groups in each fold).
//
// Option names are PATworks' in camelCase (PATworks' capitalisation is
// accepted too): numComponents, method, maxIterations, tolerance; alpha,
// mode, normalization, center, applyMean; xExternal, externalSampleIDs,
// xReference (PATworks' fit metadata). A fitted pipeline lists what they
// learned in `fitted.filters`; their warnings are in `fitted.warnings`.

const ORTHOGONAL_OPS = ["OSC", "OPLSFilter", "DirectOrthogonalization", "EPO", "GLSW"];

/**
 * The PATworks identifiers only the orthogonal filters raise, and their typed
 * codes. Errors of the other preprocessing steps keep their codes
 * (INVALID_STEP, no details); see filterError.
 */
const ORTHOGONAL_CODES = {
  "patworks:preprocessing:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "patworks:preprocessing:NoVariationLeft": "COMPONENTS_UNAVAILABLE",
  "patworks:preprocessing:ExternalWidth": "SHAPE_MISMATCH",
  "patworks:preprocessing:PairedReferenceSize": "SHAPE_MISMATCH",
  "patworks:preprocessing:SampleIDsSize": "SHAPE_MISMATCH",
  "patworks:preprocessing:GroupIDsRequired": "INVALID_OPTION",
  "patworks:preprocessing:PairedReferenceRequired": "INVALID_OPTION",
  "patworks:preprocessing:InvalidComponents": "INVALID_OPTION",
  "patworks:preprocessing:MeanCorrectionMode": "INVALID_OPTION",
  "patworks:preprocessing:ZeroNorm": "INVALID_STEP",
  "patworks:preprocessing:ZeroVariance": "INVALID_STEP",
  "patworks:preprocessing:MissingResponse": "INVALID_STEP",
  "patworks:preprocessing:ResponseSize": "INVALID_STEP",
  "patworks:preprocessing:TooFewSamples": "INVALID_STEP",
};

/** An option error of a filter: the engine names the step first ("GLSW: Alpha must ..."). */
const FILTER_OPTION_MESSAGE = /^(OSC|OPLSFilter|DirectOrthogonalization|EPO|GLSW)(: | takes no option )/;

/**
 * A typed error for an engine message from an orthogonal filter (its code,
 * the PATworks id in details.id), or null for any other step's error.
 */
function filterError(message) {
  const id = /\((patworks:[\w:]+)\)$/.exec(message)?.[1];
  const code = ORTHOGONAL_CODES[id] ?? (id === "patworks:preprocessing:InvalidOption" && FILTER_OPTION_MESSAGE.test(message) ? "INVALID_OPTION" : null);
  return code ? new PatworksError(code, message, { id }) : null;
}

/** The filters that learn from the reference values, and the selectors that do (all but SPASelector). */
const REFERENCE_STEPS = ["OSC", "OPLSFilter", "DirectOrthogonalization", "FoldPLSSelector", "IntervalPLSSelector", "CARSSelector", "MCUVESelector", "CovSelSelector", "RecursivePLSSelector"];

/** Refuse steps that learn from reference values where only the spectra may count (selectSamples). */
function refuseReferenceSteps(steps, where) {
  const name = (s) => String(s?.op ?? "").replace(/^patworks\.(preprocessing|featureSelection)\./, "").toLowerCase();
  const found = steps.find((s) => REFERENCE_STEPS.some((op) => op.toLowerCase() === name(s)));
  // Baselines and smoothers section: EISC (without constituentSpectra) and OPLEC learn from the references; the others may stay.
  const learner = steps.map(supervisedSmootherOp).find((op) => op !== null);
  if (!found && learner) {
    throw new PatworksError(
      "INVALID_OPTION",
      `${where} measures the spectra alone, but ${learner} learns from the reference values: fitted on every candidate row, the references of the rows that end up as test rows would shape the split. Leave it out of steps${learner === "EISC" ? ", or give EISC constituentSpectra" : ""} (the other baselines and smoothers learn no references and may stay).`,
    );
  }
  if (found) {
    throw new PatworksError(
      "INVALID_OPTION",
      `${where} measures the spectra alone, but ${found.op} learns from the reference values: fitted on every candidate row, the references of the rows that end up as test rows would shape the split. Leave it out of steps (EPO, GLSW and SPASelector, which learn no references, may stay).`,
    );
  }
}

/** Whether `step` is one of the orthogonal filters (any case, with or without "patworks.preprocessing."). */
function isOrthogonalStep(step) {
  const name = String(step?.op ?? "").replace(/^patworks\.preprocessing\./, "").toLowerCase();
  return ORTHOGONAL_OPS.some((op) => op.toLowerCase() === name);
}

/** Refuse orthogonal filters where only plain preprocessing chains run (PLS-DA, the classifiers, the searches, the deletion refit, monitoring). */
function refuseOrthogonalSteps(steps, where) {
  const found = steps.find(isOrthogonalStep);
  if (found) {
    throw new PatworksError(
      "UNSUPPORTED_PIPELINE",
      `${found.op} is not available in ${where}: the orthogonal filters work in regression pipelines (pls(), pcr(), mlr()) with fit, predict and crossValidate.`,
    );
  }
}

/** One code per row of `dataset.groups` (in order of first appearance), or none. */
function groupCodes(dataset) {
  if (!dataset.groups) return new Uint32Array(0);
  const codes = new Map();
  return Uint32Array.from(dataset.groups, (g) => {
    if (!codes.has(g)) codes.set(g, codes.size);
    return codes.get(g);
  });
}

// ---- nuisance matrices
//
// xExternal and xReference are held here as a NuisanceMatrix: one private
// copy of the values (a Float64Array), their shape, the axis when they came
// from a dataset, and a digest. They reach the engine as numbers beside the
// steps' JSON (fitChain, chainCrossValidation), never as JSON numbers, and
// describe() keeps the object itself, so a recipe in memory costs nothing
// more. JSON.stringify writes the values in full (toJSON), since a saved
// recipe needs them to refit; a matrix read back from JSON is checked
// against its digest.

const nuisanceValues = new WeakMap();

/** A 64-bit non-cryptographic digest of a matrix's shape and values (two 32-bit lanes over the doubles' words). */
function nuisanceDigest(rows, cols, values) {
  const words = new Uint32Array(values.buffer, values.byteOffset, values.length * 2);
  let a = 0x811c9dc5 ^ rows;
  let b = 0x9747b28c ^ cols;
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    a = Math.imul(a ^ w, 16777619);
    b = Math.imul(b ^ w, 0x5bd1e995);
    b ^= b >>> 15;
  }
  const hex = (h) => (h >>> 0).toString(16).padStart(8, "0");
  return `x64:${hex(a)}${hex(b)}`;
}

class NuisanceMatrix {
  /** `values` is the matrix's own copy; -0 becomes 0 there (JSON writes -0 as 0, and the digest must hold for the values read back). */
  constructor(rows, cols, values, axis = null) {
    for (let k = 0; k < values.length; k++) if (values[k] === 0) values[k] = 0;
    nuisanceValues.set(this, values);
    this.rows = rows;
    this.cols = cols;
    this.axis = axis ? Object.freeze(Array.from(axis)) : null;
    this.digest = nuisanceDigest(rows, cols, values);
    Object.freeze(this);
  }

  /** A copy of the values, row-major. */
  values() {
    return nuisanceValues.get(this).slice();
  }

  /** Everything, values in full: what a saved recipe needs to refit. */
  toJSON() {
    return { rows: this.rows, cols: this.cols, digest: this.digest, ...(this.axis ? { axis: this.axis } : {}), values: Array.from(nuisanceValues.get(this)) };
  }
}

/**
 * A nuisance option as a NuisanceMatrix: one already; a dataset (its
 * spectra and axis); rows of numbers (one flat list is one row); or what
 * toJSON wrote ({ rows, cols, values, digest }, checked against the digest).
 */
function asNuisance(name, key, value) {
  if (value instanceof NuisanceMatrix) return value;
  const bad = (why = "") => new PatworksError("INVALID_OPTION", `${key} of ${name} must be a dataset or a list of spectra (rows of finite numbers, all of one length)${why}.`);
  // Numbers only, finite (patworks.internal.matrix: mustBeNumeric,
  // mustBeFinite): Float64Array.from would turn null, "", "1.5" and true
  // into numbers.
  const finite = (r) => {
    for (let k = 0; k < r.length; k++) if (typeof r[k] !== "number" || !Number.isFinite(r[k])) return false;
    return true;
  };
  // A list: an array, or a typed array (a view with a numeric length; not a DataView).
  const isList = (r) => Array.isArray(r) || (ArrayBuffer.isView(r) && typeof r.length === "number");
  if (value instanceof Dataset) {
    const k = value.X.findIndex((v) => !Number.isFinite(v));
    if (k >= 0) {
      const [i, j] = [Math.floor(k / value.cols), k % value.cols];
      throw new PatworksError("INVALID_OPTION", `${key} of ${name}: the dataset has a non-finite value (${value.X[k]}) in row ${i} (0-based; id ${value.ids[i]}), variable ${j} (0-based; axis ${value.axis[j]}); nuisance spectra must be finite numbers.`);
    }
    return new NuisanceMatrix(value.rows, value.cols, Float64Array.from(value.X), value.axis);
  }
  if (isPlainObject(value) && Number.isInteger(value.rows) && Number.isInteger(value.cols) && isList(value.values)) {
    if (value.values.length !== value.rows * value.cols || !finite(value.values)) throw bad(": its values do not fill rows x cols with finite numbers");
    const m = new NuisanceMatrix(value.rows, value.cols, Float64Array.from(value.values), value.axis ?? null);
    if (value.digest !== undefined && value.digest !== m.digest) throw bad(`: its values do not match its digest ${value.digest}`);
    return m;
  }
  // A view that is not a list (a DataView) is refused.
  const isRow = (r) => isList(r) || ArrayBuffer.isView(r);
  if (!isList(value)) throw bad();
  const list = Array.from(value);
  // One flat list (no row in it) is one row.
  const matrix = list.some(isRow) ? list : list.length ? [list] : [];
  const cols = matrix.length && isRow(matrix[0]) ? matrix[0].length : 0;
  if (matrix.some((r) => !isList(r) || r.length !== cols || !finite(r))) throw bad();
  const values = new Float64Array(matrix.length * cols);
  matrix.forEach((r, i) => values.set(r, i * cols));
  return new NuisanceMatrix(matrix.length, cols, values);
}

const isNuisanceKey = (key) => /^x(external|reference)$/i.test(key);

/**
 * The steps as the engine's chain reads them, with the filters' nuisance
 * matrices passed beside the JSON: { json, data, shapes }. A matrix that
 * came from a dataset must be on `dataset`'s axis (AXIS_MISMATCH).
 */
function chainPayload(steps, dataset) {
  const blocks = [];
  const json = JSON.stringify(
    steps.map(({ op, version, ...options }) => {
      if (op === "snv" && options.ddof === 0) delete options.ddof;
      if (!isOrthogonalStep({ op })) return { step: op, ...options };
      const out = { step: op };
      for (const [key, value] of Object.entries(options)) {
        if (!isNuisanceKey(key) || value === null || value === undefined) {
          out[key] = value;
          continue;
        }
        const m = asNuisance(op, key, value);
        if (m.axis && !(m.cols === dataset.cols && sameAxis(m.axis, dataset.axis))) {
          throw new PatworksError(
            "AXIS_MISMATCH",
            `${key} of ${op} is a dataset on another axis (${m.cols} variables, ${m.axis[0]}–${m.axis[m.cols - 1]}) than the data (${dataset.cols} variables, ${dataset.axis[0]}–${dataset.axis[dataset.cols - 1]} ${dataset.axisUnit ?? ""}): give it on the data's axis (selections before ${op} cut it to the variables they keep).`,
          );
        }
        out[key] = { $matrix: blocks.length };
        blocks.push(m);
      }
      return out;
    }),
  );
  let data;
  if (blocks.length === 1) {
    data = nuisanceValues.get(blocks[0]);
  } else {
    data = new Float64Array(blocks.reduce((n, m) => n + m.rows * m.cols, 0));
    let at = 0;
    for (const m of blocks) {
      data.set(nuisanceValues.get(m), at);
      at += m.rows * m.cols;
    }
  }
  return { json, data, shapes: Uint32Array.from(blocks.flatMap((m) => [m.rows, m.cols])) };
}

/**
 * For resolveSteps: the steps without their nuisance matrices (`light`, for
 * the engine, which resolves every other option), and per step the matrices
 * to put back (`attach`, by PATworks' names). The engine checks the
 * matrices themselves when the pipeline is fitted.
 */
function resolveFilterSteps(steps) {
  const attach = [];
  const light = steps.map((s) => {
    const back = {};
    if (!isOrthogonalStep(s)) {
      attach.push(back);
      return s;
    }
    const out = {};
    for (const [key, value] of Object.entries(s)) {
      if (isNuisanceKey(key) && value !== null && value !== undefined) back[/^xexternal$/i.test(key) ? "XExternal" : "XReference"] = asNuisance(s.op, key, value);
      else out[key] = value;
    }
    attach.push(back);
    return out;
  });
  return { light, attach };
}

/**
 * chainPayload with the rows' group codes: the selectors' groupField is
 * checked against the dataset's groups first (NO_GROUPS / INVALID_OPTION, as
 * crossValidate's), then every step gets the dataset's groups (selectors
 * draw by them only when their groupField is set; GLSW mode "grouped"
 * without xExternal groups the rows by them).
 */
function chainPayloadWithGroups(steps, dataset) {
  selectorGroupCodes(steps, dataset);
  return { ...chainPayload(steps, dataset), codes: groupCodes(dataset) };
}

/** Fit a chain (selectors, filters; its chainPayloadWithGroups) on `dataset`: the extras module's SupervisedPreprocessor. */
function fitChain({ json, data, shapes, codes }, dataset) {
  return xengine().SupervisedPreprocessor.fitGrouped(json, dataset.X, dataset.y, dataset.rows, dataset.cols, Float64Array.from(dataset.axis), codes, data, shapes);
}

/** crossValidateChain with the rows' groups (GLSW mode "grouped" fits each fold on its training rows' groups) and the nuisance matrices. */
function chainCrossValidation(dataset, steps) {
  const { json, data, shapes, codes } = chainPayloadWithGroups(steps, dataset);
  return (_, model, X, y, rows, cols, axis, ...rest) => xengine().crossValidateChainGrouped(json, model, X, y, rows, cols, axis, codes, data, shapes, ...rest);
}

/** The filters' warnings from a fitted chain (warnings only: the fitted properties are built when fitted.filters is read). */
function filterWarnings(handle) {
  if (!handle || typeof handle.filterWarnings !== "string") return [];
  return JSON.parse(handle.filterWarnings).map((w) => `${w.message.startsWith(`${w.kind}:`) ? "" : `${w.kind}: `}${w.message} (${w.id})`);
}

/** gridSearch's warning when candidates were refused for their orthogonal filters (they are marked failed). */
function refusedFilterCandidates(outcomes) {
  const refused = outcomes.flatMap((o, k) => (o.error?.code === "UNSUPPORTED_PIPELINE" && /orthogonal filters/.test(o.error.message) ? [k] : []));
  if (!refused.length) return [];
  return [
    `${refused.length} of ${outcomes.length} candidates (${refused.slice(0, 5).join(", ")}${refused.length > 5 ? ", …" : ""}) hold orthogonal filters, which gridSearch does not cross-validate: they are marked failed and the best of the others is returned. Cross-validate them with crossValidate.`,
  ];
}

/** Option names of a filter: camelCase or PATworks' capitalisation, mapped to camelCase. */
function filterOptions(name, options, allowed) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `Options of ${name} must be an object.`);
  }
  const out = {};
  for (const [key, value] of Object.entries(options)) {
    const canonical = allowed.find((a) => a.toLowerCase() === key.toLowerCase());
    if (!canonical) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${name} (${allowed.join(", ")}).`);
    if (canonical in out) throw new PatworksError("INVALID_OPTION", `${name}: ${canonical} is given twice.`);
    if (value !== undefined) out[canonical] = value;
  }
  return out;
}


/** One label per external row: strings, finite numbers, or null (missing). */
function sampleLabels(name, value) {
  const list = Array.isArray(value) || ArrayBuffer.isView(value) ? Array.from(value) : null;
  if (!list || !list.every((v) => v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v)))) {
    throw new PatworksError("INVALID_OPTION", `externalSampleIDs of ${name} must be a list of labels (strings or numbers; null for a missing one), one per row of xExternal.`);
  }
  return list;
}

/** A filter step from checked options (engine names as given; the engine reads keys in any case). */
function filterStep(op, name, options, allowed) {
  const o = filterOptions(name, options, allowed);
  if (o.xExternal !== undefined) o.xExternal = asNuisance(name, "xExternal", o.xExternal);
  if (o.xReference !== undefined) o.xReference = asNuisance(name, "xReference", o.xReference);
  if (o.externalSampleIDs !== undefined) o.externalSampleIDs = sampleLabels(name, o.externalSampleIDs);
  return step(op, o);
}

/**
 * Orthogonal signal correction (patworks.preprocessing.OSC): removes
 * `numComponents` (2) components of the centred spectra that are (nearly)
 * orthogonal to the reference values. `method`: "wold" (default; Wold et al.
 * 1998, with the generalised inverse, so transform repeats the fit's
 * correction), "sjoblom" (Sjöblom et al. 1998, as published: its component
 * is not orthogonal to y) or "fearn" (Fearn 2000, not iterative);
 * `maxIterations` (500) and `tolerance` (1e-6) for the iterative methods. It
 * learns from the references: fit it inside the pipeline, so that
 * crossValidate refits it per fold.
 */
export function osc(options = {}) {
  return filterStep("OSC", "osc()", options, ["numComponents", "method", "maxIterations", "tolerance"]);
}

/**
 * The OPLS orthogonal filter (patworks.preprocessing.OPLSFilter; Trygg and
 * Wold 2002): `numComponents` (1, at most min(n - 1, p)) components
 * orthogonal to the reference values, found one at a time and removed.
 */
export function oplsFilter(options = {}) {
  return filterStep("OPLSFilter", "oplsFilter()", options, ["numComponents"]);
}

/**
 * Direct orthogonalisation (patworks.preprocessing.DirectOrthogonalization;
 * Andersson 1999): removes the `numComponents` (1) main directions of the
 * centred spectra after their least-squares fit on the reference values.
 */
export function directOrthogonalization(options = {}) {
  return filterStep("DirectOrthogonalization", "directOrthogonalization()", options, ["numComponents"]);
}

/**
 * External parameter orthogonalisation (patworks.preprocessing.EPO; Roger et
 * al. 2003): projects out the `numComponents` (2; fewer when the nuisance
 * spectra support fewer) main directions of the variation in `xExternal`
 * (a dataset, on the axis of the data the pipeline is fitted on, or rows of
 * spectra that show the nuisance effect; a selection before EPO cuts them),
 * about the mean of the rows it is fitted on. With
 * `externalSampleIDs` (one label per xExternal row: rows with one label are
 * one sample), only each sample's deviations from its own mean are used
 * (labels of one row are dropped; all of them alone warn SingletonGroups);
 * without, xExternal is centred. Without xExternal EPO removes nothing.
 */
export function epo(options = {}) {
  return filterStep("EPO", "epo()", options, ["numComponents", "xExternal", "externalSampleIDs"]);
}

/**
 * Generalised least squares weighting (patworks.preprocessing.GLSW; Martens
 * et al. 2003): shrinks every spectrum along the main directions of a
 * nuisance covariance by 1 / sqrt(1 + d / alpha²), d each direction's
 * variance (relative to the largest with normalization "relative", the
 * default; "covariance" for absolute variances). `alpha` (0.02): smaller is
 * stronger. `mode`: "single" (default; the covariance of xExternal, or of
 * the rows it is fitted on), "paired" (of xExternal minus xReference, row by
 * row: the same standards on two instruments; `applyMean: true` also
 * subtracts the mean difference) or "grouped" (the average covariance
 * within groups: of xExternal by externalSampleIDs, or of the fitted rows by
 * dataset.groups). `center` (true), `numComponents` (all; Infinity is all).
 */
export function glsw(options = {}) {
  const allowed = ["alpha", "mode", "normalization", "center", "numComponents", "applyMean", "xExternal", "externalSampleIDs", "xReference"];
  const o = filterOptions("glsw()", options, allowed);
  if (o.numComponents === Infinity) delete o.numComponents;
  return filterStep("GLSW", "glsw()", o, allowed);
}

// What the orthogonal filters of a fitted pipeline learned, in order: kind,
// the variables they saw (`columns`, 0-based in the training spectra, and
// their `axis` values), numRemoved, retainedVarianceRatio and
// removedVarianceRatio (OSC, OPLSFilter, DirectOrthogonalization),
// numIterations and converged (OSC), `weights` and `loadings` (one
// Float64Array per removed component or direction: OSC's Weights and
// Loadings, OPLS and DO's XWeightsOrth and XLoadingsOrth, EPO's VExternal,
// GLSW's Basis), GLSW's eigenvalues, attenuations and offset, and warnings.
Object.defineProperty(FittedPipeline.prototype, "filters", {
  configurable: true,
  get() {
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
    if (!this.preprocessor || typeof this.preprocessor.filters !== "string") return [];
    return JSON.parse(this.preprocessor.filters).map((f) => {
      const columns = f.inputColumns;
      const perComponent = (rows) => Array.from({ length: f.numRemoved }, (_, k) => Float64Array.from(rows, (r) => r[k] ?? NaN));
      return {
        kind: f.kind,
        columns,
        axis: Float64Array.from(columns, (j) => this.axis[j]),
        numRemoved: f.numRemoved,
        retainedVarianceRatio: f.retainedVarianceRatio ?? null,
        removedVarianceRatio: f.removedVarianceRatio ?? null,
        numIterations: f.numIterations,
        converged: f.converged,
        weights: perComponent(f.weights),
        loadings: perComponent(f.loadings),
        eigenvalues: Float64Array.from(f.eigenvalues),
        attenuations: Float64Array.from(f.attenuations),
        offset: Float64Array.from(f.offset),
        warnings: f.warnings.map((w) => ({ ...w })),
      };
    });
  },
});

// ============================================================ regressors (wave 7)
//
// Ports of patworks.regression.HuberPLS, KernelPLS, LocallyWeightedPLS,
// LSSVM and SPORT as the model of a pipeline:
//
//   const fitted = await pw.pipeline(pw.snv(), pw.kernelPls({ components: 4 })).fit(cal);
//   const cv = await pw.crossValidate(pw.pipeline(pw.lssvm({ gamma: 100 })), cal);
//
// and of SBC (noise spectra and an analyte spectrum), DomainInvariantPLS
// (labelled source and unlabelled target spectra), MultiBlockRegressor
// (several blocks of the same samples, matched by id) and
// PredictionEnsemble (several templates), which take other inputs than one
// dataset and have their own fit/predict. Options are PATworks' (camelCase;
// MATLAB's capitalisation works too; `components` is NumComponents, as in
// pls()). Infinity, where PATworks takes Inf, is written Infinity or
// "Infinity" and recorded as "Infinity" so that a step survives JSON. The
// numerics are in Rust (patworks_core::regressors, bindings
// crates/patworks-wasm/src/regressors.rs, extras module); the
// meta-estimators' alignment, joins and loops are here. Errors are
// PatworksError with PATworks' identifier in details.id.

const REGRESSOR_CODES = {
  "patworks:regression:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "patworks:regression:TooFewSamples": "COMPONENTS_UNAVAILABLE",
  "patworks:regression:SPORTSamples": "COMPONENTS_UNAVAILABLE",
  "patworks:regression:NoiseSamples": "COMPONENTS_UNAVAILABLE",
  "patworks:estimator:FeatureMismatch": "AXIS_MISMATCH",
  "patworks:regression:BlockFeatureMismatch": "AXIS_MISMATCH",
  "patworks:regression:TransferData": "SHAPE_MISMATCH",
  "patworks:regression:TransferTarget": "SHAPE_MISMATCH",
  "patworks:regression:ResponseSize": "SHAPE_MISMATCH",
  "patworks:regression:SampleIDsMismatch": "SHAPE_MISMATCH",
  "patworks:regression:DuplicateSampleIDs": "DUPLICATE_ID",
  "patworks:regression:InvalidSampleIDs": "INVALID_OPTION",
  "patworks:arguments:Size": "SHAPE_MISMATCH",
  "MATLAB:validators:mustBeFinite": "NON_FINITE",
  "patworks:regression:ZeroKernel": "FIT_FAILED",
  "patworks:regression:KernelRange": "FIT_FAILED",
  "patworks:regression:NumericalRange": "FIT_FAILED",
  "patworks:regression:NoiseRank": "FIT_FAILED",
  "patworks:regression:UnidentifiableSignal": "FIT_FAILED",
  "patworks:regression:CalibrationRange": "FIT_FAILED",
  "patworks:regression:EnsemblePrediction": "PREDICT_FAILED",
};

/** An engine (or API) error of these regressors, typed by its PATworks id (kept in details.id). */
function regressorError(error, fallback) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  if (/patworks:preprocessing:/.test(message)) return new PatworksError("INVALID_STEP", message);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) {
    const trapped = typeof WebAssembly !== "undefined" && error instanceof WebAssembly.RuntimeError;
    return new PatworksError(trapped ? "ENGINE_FAILED" : fallback, trapped ? `The WebAssembly engine failed (${message}); reload to start it afresh.` : message);
  }
  const code = REGRESSOR_CODES[id] ?? (id.startsWith("MATLAB:validators:") || /:(KernelScale|NumNeighbors|NumGlobalComponents|SPORTComponents|AnalyteSpectrum|Ensemble\w+|InvalidBlocks|BlockNamesMismatch|SpectralView)$/.test(id) ? "INVALID_OPTION" : fallback);
  return new PatworksError(code, message, { id });
}

/** A PatworksError carrying a PATworks identifier, written as the engine writes it. */
const regressorFailure = (id, message, code) => new PatworksError(code ?? REGRESSOR_CODES[id] ?? "INVALID_OPTION", `${message} (${id})`, { id });

const isInfinity = (value) => value === Infinity || (typeof value === "string" && /^(inf|infinity)$/i.test(value));
const fromInfinity = (value) => (isInfinity(value) ? Infinity : value);

/**
 * Options of `factory` resolved against `defaults`: names in any letter
 * case, `aliases` (PATworks' NumComponents for components) mapped, unknown
 * names refused, every default filled in.
 */
function wave7Options(factory, options, defaults, aliases = {}) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `Options of ${factory} must be an object.`);
  }
  const resolved = { ...defaults };
  const seen = new Set();
  for (const [key, value] of Object.entries(options)) {
    const alias = Object.keys(aliases).find((k) => k.toLowerCase() === key.toLowerCase());
    const name = alias ? aliases[alias] : Object.keys(defaults).find((k) => k.toLowerCase() === key.toLowerCase());
    if (!name) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${factory} (${Object.keys(defaults).join(", ")}).`);
    if (seen.has(name)) throw new PatworksError("INVALID_OPTION", `${factory} got ${name} twice.`);
    seen.add(name);
    if (value !== undefined) resolved[name] = ArrayBuffer.isView(value) ? Array.from(value) : value;
  }
  return resolved;
}

const wholeAtLeast = (factory, name, value, minimum) => {
  if (!Number.isInteger(value) || value < minimum) {
    throw new PatworksError("INVALID_OPTION", `${name} of ${factory} must be a whole number of at least ${minimum}; got ${shown(value)}.`);
  }
};
const regressorFlag = (factory, name, value) => {
  if (typeof value !== "boolean") throw new PatworksError("INVALID_OPTION", `${name} of ${factory} must be true or false; got ${shown(value)}.`);
};
const member = (factory, name, value, allowed) => {
  if (typeof value !== "string" || !allowed.includes(value.toLowerCase())) {
    throw new PatworksError("INVALID_OPTION", `${name} of ${factory} must be ${allowed.map((a) => `"${a}"`).join(", ")}; got ${shown(value)}.`);
  }
  return value.toLowerCase();
};
const finiteNumber = (factory, name, value, { positive = false, nonNegative = false, below } = {}) => {
  const ok = typeof value === "number" && Number.isFinite(value) && (!positive || value > 0) && (!nonNegative || value >= 0) && (below === undefined || value < below);
  if (!ok) {
    const what = positive ? "a positive finite number" : nonNegative ? "a finite number of at least 0" : "a finite number";
    throw new PatworksError("INVALID_OPTION", `${name} of ${factory} must be ${what}${below !== undefined ? ` below ${below}` : ""}; got ${shown(value)}.`);
  }
};
/** KernelScale: "auto" or a positive finite number (patworks:regression:KernelScale). */
const kernelWidth = (value) => {
  if (typeof value === "string" && value.toLowerCase() === "auto") return "auto";
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  throw regressorFailure("patworks:regression:KernelScale", `KernelScale must be "auto" or a positive finite number; got ${shown(value)}.`);
};

/** A step that is preprocessing (not a model) for a view, a block or a prefix. */
function checkPreprocessingSteps(steps, what) {
  if (!Array.isArray(steps)) throw new PatworksError("INVALID_OPTION", `${what} must be a list of preprocessing steps ([] for none).`);
  for (const s of steps) {
    if (!s || typeof s.op !== "string" || isAnyModel(s)) {
      throw regressorFailure("patworks:regression:SpectralView", `${what} may hold preprocessing steps only (pw.snv(), pw.step("SavGol", ...)), not a model.`);
    }
  }
  return Object.freeze(steps.slice());
}

/** HuberPLS: PLS1 that down-weights samples with large response residuals (Huber weights, refitted until they settle). */
export function huberPls(options = {}) {
  const f = "huberPls()";
  const o = wave7Options(f, options, { components: 2, scale: false, tuningConstant: 1.345, maxIterations: 100, tolerance: 1e-6 }, { numComponents: "components" });
  wholeAtLeast(f, "components", o.components, 1);
  regressorFlag(f, "scale", o.scale);
  const tuning = fromInfinity(o.tuningConstant);
  if (!(typeof tuning === "number" && tuning > 0)) throw new PatworksError("INVALID_OPTION", `tuningConstant of ${f} must be positive (Infinity: ordinary PLS); got ${shown(o.tuningConstant)}.`);
  wholeAtLeast(f, "maxIterations", o.maxIterations, 1);
  finiteNumber(f, "tolerance", o.tolerance, { positive: true, below: 1 });
  return Object.freeze({ op: "HuberPLS", version: 1, ...o, tuningConstant: tuning === Infinity ? "Infinity" : tuning });
}

/** KernelPLS: PLS in a kernel feature space (kernel NIPALS, Rosipal & Trejo 2001). */
export function kernelPls(options = {}) {
  const f = "kernelPls()";
  const o = wave7Options(f, options, { components: 2, kernel: "rbf", kernelScale: "auto", degree: 2, offset: 1, scale: false }, { numComponents: "components" });
  wholeAtLeast(f, "components", o.components, 1);
  o.kernel = member(f, "kernel", o.kernel, ["rbf", "polynomial", "linear"]);
  o.kernelScale = kernelWidth(o.kernelScale);
  wholeAtLeast(f, "degree", o.degree, 1);
  finiteNumber(f, "offset", o.offset, { nonNegative: true });
  regressorFlag(f, "scale", o.scale);
  return Object.freeze({ op: "KernelPLS", version: 1, ...o });
}

/** LocallyWeightedPLS: a weighted PLS model around every new sample (LW-PLS, just-in-time modelling). */
export function locallyWeightedPls(options = {}) {
  const f = "locallyWeightedPls()";
  const o = wave7Options(
    f,
    options,
    { components: 2, numNeighbors: "Infinity", localization: 1, distanceSpace: "scores", distance: "euclidean", numGlobalComponents: null, scale: false },
    { numComponents: "components", neighbors: "numNeighbors", globalComponents: "numGlobalComponents" },
  );
  wholeAtLeast(f, "components", o.components, 1);
  const k = fromInfinity(o.numNeighbors);
  if (!(k === Infinity || (Number.isInteger(k) && k > 0))) {
    throw regressorFailure("patworks:regression:NumNeighbors", `NumNeighbors must be a positive integer or Inf; got ${shown(o.numNeighbors)}.`);
  }
  const phi = fromInfinity(o.localization);
  if (!(typeof phi === "number" && phi > 0)) throw new PatworksError("INVALID_OPTION", `localization of ${f} must be positive (Infinity: equal weights); got ${shown(o.localization)}.`);
  o.distanceSpace = member(f, "distanceSpace", o.distanceSpace, ["scores", "x"]);
  o.distance = member(f, "distance", o.distance, ["euclidean", "mahalanobis"]);
  if (o.numGlobalComponents !== null && !(Number.isInteger(o.numGlobalComponents) && o.numGlobalComponents >= 1)) {
    throw regressorFailure("patworks:regression:NumGlobalComponents", `NumGlobalComponents must be empty or a positive integer; got ${shown(o.numGlobalComponents)}.`);
  }
  regressorFlag(f, "scale", o.scale);
  return Object.freeze({ op: "LocallyWeightedPLS", version: 1, ...o, numNeighbors: k === Infinity ? "Infinity" : k, localization: phi === Infinity ? "Infinity" : phi });
}

/** LSSVM: least-squares support vector machine regression, with exact leave-one-out residuals. */
export function lssvm(options = {}) {
  const f = "lssvm()";
  const o = wave7Options(f, options, { gamma: 10, kernel: "rbf", kernelScale: "auto", degree: 3, coef0: 1, scale: true, cacheSizeMB: 128 });
  finiteNumber(f, "gamma", o.gamma, { positive: true });
  o.kernel = member(f, "kernel", o.kernel, ["linear", "rbf", "polynomial", "sigmoid"]);
  o.kernelScale = kernelWidth(o.kernelScale);
  wholeAtLeast(f, "degree", o.degree, 1);
  finiteNumber(f, "coef0", o.coef0);
  regressorFlag(f, "scale", o.scale);
  finiteNumber(f, "cacheSizeMB", o.cacheSizeMB, { positive: true });
  return Object.freeze({ op: "LSSVM", version: 1, ...o });
}

/**
 * SPORT: sequential preprocessing through orthogonalisation. `views` lists
 * preprocessings of the same spectra ([] for the spectra as they reach the
 * model), `components` one LV count per view (default 1 each; 0 skips one).
 */
export function sport(options = {}) {
  const f = "sport()";
  const o = wave7Options(f, options, { views: [[]], components: null }, { numComponents: "components" });
  if (!Array.isArray(o.views) || !o.views.length) throw new PatworksError("INVALID_OPTION", `views of ${f} must be a non-empty list of step lists ([] for the spectra themselves).`);
  const views = Object.freeze(o.views.map((v, k) => checkPreprocessingSteps(v ?? [], `View ${k + 1} of ${f}`)));
  for (const view of views) {
    // A view runs the start module's plain steps: selectors, orthogonal filters and the smoothers section's steps are chain items.
    const chained = view.find((s) => hasSelectorSteps([s]));
    if (chained) {
      throw regressorFailure(
        "patworks:regression:SpectralView",
        `SPORT views take the plain preprocessing steps (pw.snv(), pw.step("SavGol", ...)); ${smootherOp(chained) ?? chained.op} is not ported in views (selectors, orthogonal filters and the baselines and smoothers of pw.fitStep run in pipelines).`,
      );
    }
  }
  const counts = o.components === null ? views.map(() => 1) : o.components;
  if (!Array.isArray(counts) || counts.length !== views.length) {
    throw regressorFailure("patworks:regression:SPORTComponents", "Specify one component count per preprocessing view.");
  }
  counts.forEach((c) => wholeAtLeast(f, "components", c, 0));
  return Object.freeze({ op: "SPORT", version: 1, views, components: Object.freeze(counts.slice()) });
}

const REGRESSOR_FACTORIES = { HuberPLS: huberPls, KernelPLS: kernelPls, LocallyWeightedPLS: locallyWeightedPls, LSSVM: lssvm, SPORT: sport };
const isRegressorStep = (step) => Object.hasOwn(REGRESSOR_FACTORIES, step?.op ?? "");

/** A regressor step however it was made (factory or a recipe's JSON), checked again. */
function checkRegressorStep(step) {
  const { op, version, ...options } = step;
  if (version !== undefined && version !== 1) throw new PatworksError("INVALID_OPTION", `This engine reads version 1 model steps; got version ${shown(version)}.`);
  return REGRESSOR_FACTORIES[op](options);
}

/** Fit the model of `step` on prepared rows (extras module loaded). */
function fitRegressorModel(step, X, y, rows, cols, axis) {
  const R = xengine().RegressorModel;
  const width = (s) => (s === "auto" ? NaN : s);
  switch (step.op) {
    case "HuberPLS":
      return R.fitHuber(X, y, rows, cols, step.components, step.scale, fromInfinity(step.tuningConstant), step.maxIterations, step.tolerance);
    case "KernelPLS":
      return R.fitKernelPls(X, y, rows, cols, step.components, step.kernel, width(step.kernelScale), step.degree, step.offset, step.scale);
    case "LSSVM":
      return R.fitLssvm(X, y, rows, cols, step.gamma, step.kernel, width(step.kernelScale), step.degree, step.coef0, step.scale, step.cacheSizeMB);
    case "LocallyWeightedPLS":
      return R.fitLwPls(X, y, rows, cols, step.components, fromInfinity(step.numNeighbors), fromInfinity(step.localization), step.distanceSpace, step.distance, step.numGlobalComponents ?? NaN, step.scale);
    case "SPORT": {
      const views = step.views.map((view) => (view.length ? JSON.parse(engineSteps(view)) : null));
      return R.fitSport(X, y, rows, cols, Float64Array.from(axis ?? []), JSON.stringify(views), Float64Array.from(step.components));
    }
    default:
      throw new PatworksError("UNSUPPORTED_PIPELINE", `Unknown regressor ${shown(step.op)}.`);
  }
}

/** Data on the model's axis; another width is PATworks' FeatureMismatch. */
function checkModelAxis(fitted, dataset) {
  if (sameAxis(dataset.axis, fitted.axis)) return;
  const details = dataset.cols !== fitted.axis.length ? { id: "patworks:estimator:FeatureMismatch" } : undefined;
  throw new PatworksError("AXIS_MISMATCH", `The model was fitted on ${fitted.axis.length} variables${details ? `; these data have ${dataset.cols}` : ", on another axis than these data"}.`, details);
}

/** Transform `dataset` through a fitted preprocessing handle, on the model's axis. */
function regressorRows(fitted, dataset) {
  if (!fitted.model) throw new PatworksError("STALE_HANDLE", "This fitted model was disposed.");
  checkModelAxis(fitted, dataset);
  requireFinite(dataset);
  if (!fitted.preprocessor) return dataset.X;
  checkFlat(fitted.steps.slice(0, -1), dataset);
  try {
    return fitted.preprocessor.transform(dataset.X, dataset.rows);
  } catch (error) {
    throw preprocessError(error, dataset);
  }
}

class FittedRegressor {
  constructor(steps, model, dataset, prepared) {
    calibrationDigests.set(this, spectraDigest(dataset.X)); // normalizationReport's fitOn check
    const last = steps[steps.length - 1];
    this.steps = steps;
    this.modelType = last.op;
    this.components = last.components ?? null;
    this.axis = dataset.axis.slice();
    this.axisUnit = dataset.axisUnit;
    this.responseName = dataset.responseName;
    this.responseUnit = dataset.responseUnit;
    this.trainIds = dataset.ids.slice();
    this.keptColumns = prepared.kept ?? dataset.axis.map((_, j) => j);
    this.outputAxis = prepared.axis;
    // The fitted model's properties (PATworks' names in camelCase): see README.
    this.details = Object.freeze(JSON.parse(model.details()));
    this.warnings = [];
    const d = this.details;
    if (last.op === "HuberPLS" && !d.converged) this.warnings.push(`The Huber weights did not settle in ${d.numIterations} passes (weight change ${d.weightChange}); the last fit is kept.`);
    if ((last.op === "HuberPLS" || last.op === "KernelPLS") && d.numComponentsFitted < last.components) {
      this.warnings.push(`Only ${d.numComponentsFitted} of ${last.components} components could be extracted.`);
    }
    if (last.op === "SPORT") {
      const skipped = d.numComponentsFitted.map((c, k) => (c === 0 && last.components[k] > 0 ? k + 1 : null)).filter((k) => k !== null);
      if (skipped.length) this.warnings.push(`View${skipped.length > 1 ? "s" : ""} ${skipped.join(", ")} added nothing and ${skipped.length > 1 ? "were" : "was"} skipped.`);
    }
    this.model = model;
    this.preprocessor = prepared.handle;
  }

  /** Predict every row of `dataset` (on the training axis). */
  async predict(dataset) {
    const X = regressorRows(this, dataset);
    const values = Float64Array.from(engineCall("PREDICT_FAILED", () => {
      try {
        return this.model.predict(X, dataset.rows);
      } catch (error) {
        throw regressorError(error, "PREDICT_FAILED");
      }
    }));
    return new Predictions(dataset.ids.slice(), values, this.responseName, this.responseUnit);
  }

  /** Scores of `dataset` (HuberPLS, KernelPLS): { ids, scores (rows x columns, row-major), columns }. */
  async transform(dataset) {
    if (this.modelType !== "HuberPLS" && this.modelType !== "KernelPLS") {
      throw new PatworksError("UNSUPPORTED_MODEL", `transform() gives the scores of huberPls() and kernelPls(); this pipeline ends with ${this.modelType}.`);
    }
    const X = regressorRows(this, dataset);
    const scores = Float64Array.from(engineCall("PREDICT_FAILED", () => this.model.transform(X, dataset.rows)));
    return { ids: dataset.ids.slice(), scores, columns: dataset.rows ? scores.length / dataset.rows : this.details.numComponentsFitted };
  }

  /**
   * LocallyWeightedPLS: the local model of every row of `dataset`:
   * { ids, predictions, neighbors (training ids, nearest first), weights,
   * effectiveNumNeighbors, numComponentsUsed }.
   */
  async localDetails(dataset) {
    if (this.modelType !== "LocallyWeightedPLS") throw new PatworksError("UNSUPPORTED_MODEL", "localDetails() is for a pipeline ending with locallyWeightedPls().");
    const X = regressorRows(this, dataset);
    const d = JSON.parse(engineCall("PREDICT_FAILED", () => this.model.localDetails(X, dataset.rows)));
    return {
      ids: dataset.ids.slice(),
      predictions: Float64Array.from(d.predictions),
      neighbors: d.neighborIndices.map((row) => row.map((i) => this.trainIds[i])),
      weights: d.weights.map((row) => Float64Array.from(row)),
      effectiveNumNeighbors: Float64Array.from(d.effectiveNumNeighbors),
      numComponentsUsed: d.numComponentsUsed,
    };
  }

  /** SPORT: each view's additive contribution, { ids, values (rows x views, row-major), views, intercept }. */
  async contributions(dataset) {
    if (this.modelType !== "SPORT") throw new PatworksError("UNSUPPORTED_MODEL", "contributions() is for a pipeline ending with sport().");
    const X = regressorRows(this, dataset);
    const values = Float64Array.from(engineCall("PREDICT_FAILED", () => this.model.contributions(X, dataset.rows)));
    return { ids: dataset.ids.slice(), values, views: this.steps[this.steps.length - 1].views.length, intercept: this.details.yMean };
  }

  async diagnostics() {
    throw new PatworksError("UNSUPPORTED_MODEL", `diagnostics() needs pls() or pcr(); ${this.modelType} has no ported outlier diagnostics.`);
  }

  /** Release the engine's copy of the model. */
  dispose() {
    this.model?.free();
    this.preprocessor?.free();
    this.model = null;
    this.preprocessor = null;
  }
}

class RegressorPipeline {
  constructor(steps) {
    checkRegressorStep(steps[steps.length - 1]);
    for (const s of steps.slice(0, -1)) {
      if (!s || typeof s.op !== "string" || isAnyModel(s)) {
        throw new PatworksError("UNSUPPORTED_PIPELINE", "Only the last step of a pipeline may be a model; the others must be preprocessing steps.");
      }
    }
    this.steps = Object.freeze(steps.slice());
    Object.freeze(this);
  }

  /** Fit on the rows of `dataset` alone and return a fitted model. */
  fit(...args) {
    const run = async function (dataset) {
      checkDataset(dataset, "fit()");
      const last = this.steps[this.steps.length - 1];
      requireFinite(dataset, { response: true });
      const prepared = fitPreprocessing(this.steps.slice(0, -1), dataset);
      let model;
      try {
        model = fitRegressorModel(last, prepared.X, dataset.y, dataset.rows, prepared.cols, prepared.axis);
      } catch (error) {
        prepared.handle?.free();
        throw regressorError(error, "FIT_FAILED");
      }
      return new FittedRegressor(this.steps, model, dataset, prepared);
    };
    return viaExtras(run, this, args);
  }

  /** The steps with every parameter resolved, for a recipe. */
  describe() {
    const pre = this.steps.slice(0, -1);
    return [...(pre.length ? resolveSteps(pre) : []), { ...this.steps[this.steps.length - 1] }];
  }
}

/** A template these regressors' refitting workflows take: a pipeline ending with one of them, or an ensemble. */
const isRefitTemplate = (template) => template instanceof RegressorPipeline || template instanceof EnsembleTemplate;

/** A fitted model of this section that predicts a dataset and was not disposed (for correctBias, nestedValidate). */
const isRefitFitted = (model) =>
  ((model instanceof FittedRegressor || model instanceof FittedStandalone) && Boolean(model.model)) || (model instanceof FittedEnsemble && !model.disposed);

/** `error` of fold k (fit or predict), naming what the fold holds out as crossValidate does. */
function foldFailure(error, stage, k, dataset, plan) {
  const e = error instanceof PatworksError ? error : regressorError(error, stage === "fit" ? "CV_FAILED" : "PREDICT_FAILED");
  const held = dataset.ids.filter((_, i) => plan.foldIds[i] === k);
  const what =
    plan.split.method === "groups"
      ? `${dataset.groupName ?? "group"} "${plan.names[k]}"`
      : held.length === 1
        ? held[0]
        : `fold ${k + 1} of ${plan.numFolds} (${held.slice(0, 3).join(", ")}${held.length > 3 ? `, … ${held.length} rows` : ""})`;
  const message = stage === "fit" ? `Fitting without ${what}: ${e.message}` : `Predicting ${what} from the other rows: ${e.message}`;
  return new PatworksError(e.code, message, { ...(e.details ?? {}), fold: k });
}

/**
 * Out-of-fold predictions of `template` (anything with fit(dataset) whose
 * result has predict(dataset)), refitted on the training rows of every fold
 * of `plan` (workflowFolds'). A failing fold is named in the error.
 */
async function refitOutOfFold(template, dataset, plan) {
  const values = new Float64Array(dataset.rows).fill(NaN);
  for (let k = 0; k < plan.numFolds; k++) {
    const train = [];
    const held = [];
    plan.foldIds.forEach((f, i) => (f === k ? held : train).push(i));
    if (!held.length) continue;
    let fitted;
    try {
      fitted = await template.fit(dataset.take(train));
    } catch (error) {
      throw foldFailure(error, "fit", k, dataset, plan);
    }
    try {
      const p = await fitted.predict(dataset.take(held));
      held.forEach((row, j) => (values[row] = p.values[j]));
    } catch (error) {
      throw foldFailure(error, "predict", k, dataset, plan);
    } finally {
      fitted.dispose();
    }
  }
  return values;
}

/**
 * Cross-validation by refitting `template` on every training fold: the
 * out-of-fold predictions and their RMSE. Same split options, folds and
 * warnings (grouped data split row-wise, group names alike) as
 * crossValidate. These models have no curve over component counts:
 * rmsecv, rmsec and bestComponents are null.
 */
async function refitCrossValidate(template, dataset, options = {}) {
  checkDataset(dataset, "crossValidate()");
  const plan = workflowFolds(dataset, options);
  requireFinite(dataset, { response: true });
  const values = await refitOutOfFold(template, dataset, plan);
  let sum = 0;
  for (let i = 0; i < dataset.rows; i++) sum += (values[i] - dataset.y[i]) ** 2;
  const last = template.steps?.[template.steps.length - 1];
  const warnings = plan.warnings.slice();
  warnings.push(...groupSpellingWarnings(dataset, plan.names));
  return {
    ...plan.split,
    ...(plan.split.method === "groups" ? { foldNames: plan.names } : {}),
    warnings,
    numFolds: plan.numFolds,
    foldIds: Array.from(plan.foldIds),
    predictions: new Predictions(dataset.ids.slice(), values, dataset.responseName, dataset.responseUnit),
    rmse: Math.sqrt(sum / dataset.rows),
    components: last?.components ?? null,
    rmsecv: null,
    rmsec: null,
    bestComponents: null,
  };
}

/**
 * permutationTest's statistic for a template of this section: the
 * cross-validated score with the options in `o.cv`, every fold refitted on
 * the shuffled responses (no preprocessing is shared between shuffles).
 */
function refitPermutationEvaluator(workflow, dataset, o, requested) {
  const cv = workflowOptions("permutationTest's cv", o.cv, [...SPLIT_KEYS, "scoring", "aggregation", "weights"]);
  const custom = typeof cv.scoring === "function";
  const scoring = searchScoring("permutationTest", { ...cv, direction: custom ? requested : "auto", scoring: cv.scoring ?? "auto" });
  requireFinite(dataset, { response: true });
  const plan = workflowFolds(dataset, cv);
  const weights = rowWeights(cv.weights, dataset.rows);
  const evaluate = async (y) => {
    const predicted = await refitOutOfFold(workflow, new Dataset({ ...dataset, y }), plan);
    return [(await cvScores(scoring, y, predicted, plan.foldIds, weights)).score, scoring.metric ?? ""];
  };
  return { evaluate, warnings: plan.warnings };
}

/** A dataset of row-major rows with a plain index axis (blocks, joined matrices). */
function matrixDataset(X, rows, cols, ids, y, name = "matrix") {
  return new Dataset({
    name, axis: Float64Array.from({ length: cols }, (_, j) => j), axisName: "column", axisUnit: "index",
    responseName: "y", responseUnit: "", X: Float64Array.from(X), y: y ? Float64Array.from(y) : new Float64Array(rows).fill(NaN),
    ids: ids.slice(), roles: ids.map(() => "calibration"), sourceRows: ids.map((_, i) => i), source: {},
  });
}

/** MATLAB eps(x): the spacing of doubles at |x|. */
function spacingOf(x) {
  const a = Math.abs(x);
  if (!Number.isFinite(a)) return NaN;
  if (a === 0) return 5e-324;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, a);
  const exponent = (view.getUint32(0) >>> 20) & 0x7ff;
  return exponent === 0 ? 5e-324 : 2 ** (Math.max(exponent - 1023, -1022) - 52);
}

// ---- SBC (science-based calibration)

/**
 * SBC: calibrate one analyte from its response per unit concentration
 * (`analyteSpectrum`, one value per variable) and spectra in which it does
 * not vary. pw.sbc({ analyteSpectrum }).fit(noise) takes no responses (the
 * noise dataset's reference values are ignored); predict(dataset) returns
 * concentrations. Options: numNoiseComponents (0 = all stable directions),
 * regularization (0), center (true), scale (false), concentrationOffset (0).
 */
export function sbc(options = {}) {
  const f = "sbc()";
  const o = wave7Options(f, options, { analyteSpectrum: null, numNoiseComponents: 0, regularization: 0, center: true, scale: false, concentrationOffset: 0 });
  if (!Array.isArray(o.analyteSpectrum) || !o.analyteSpectrum.length || !o.analyteSpectrum.every((v) => typeof v === "number" && Number.isFinite(v))) {
    throw regressorFailure("patworks:regression:AnalyteSpectrum", "Supply one nonzero finite analyte response per input variable (analyteSpectrum).");
  }
  wholeAtLeast(f, "numNoiseComponents", o.numNoiseComponents, 0);
  finiteNumber(f, "regularization", o.regularization, { nonNegative: true });
  regressorFlag(f, "center", o.center);
  regressorFlag(f, "scale", o.scale);
  finiteNumber(f, "concentrationOffset", o.concentrationOffset);
  const options_ = Object.freeze({ ...o, analyteSpectrum: Object.freeze(o.analyteSpectrum.slice()) });
  return Object.freeze({
    method: "SBC",
    options: options_,
    describe: () => ({ op: "SBC", version: 1, ...options_, analyteSpectrum: options_.analyteSpectrum.slice() }),
    fit: (...args) =>
      viaExtras(async (noise) => {
        checkDataset(noise, "sbc().fit(noise)");
        requireFiniteSpectra(noise, "noise spectra");
        let model;
        try {
          model = xengine().RegressorModel.fitSbc(noise.X, noise.rows, noise.cols, Float64Array.from(options_.analyteSpectrum), options_.numNoiseComponents, options_.regularization, options_.center, options_.scale, options_.concentrationOffset);
        } catch (error) {
          throw regressorError(error, "FIT_FAILED");
        }
        return new FittedStandalone("SBC", model, noise, null);
      }, null, args),
  });
}

/** A fitted SBC or DomainInvariantPLS: details, predict(dataset), dispose(). */
class FittedStandalone {
  constructor(kind, model, dataset, prepared) {
    this.modelType = kind;
    this.axis = dataset.axis.slice();
    this.axisUnit = dataset.axisUnit;
    this.responseName = dataset.responseName;
    this.responseUnit = dataset.responseUnit;
    this.details = Object.freeze(JSON.parse(model.details()));
    this.model = model;
    this.preprocessor = prepared?.handle ?? null;
    this.steps = prepared?.steps ?? [];
  }

  /**
   * Predict every row of `dataset`. DomainInvariantPLS: { domain: "target" }
   * (default) centres on the target mean, "source" on the source mean.
   */
  async predict(dataset, options = {}) {
    onlyOptions("predict()", options, this.modelType === "DomainInvariantPLS" ? ["domain"] : []);
    const { domain = "target" } = options;
    if (domain !== "target" && domain !== "source") throw new PatworksError("INVALID_OPTION", `domain must be "target" or "source"; got ${shown(domain)}.`);
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted model was disposed.");
    checkDataset(dataset, "predict()");
    checkModelAxis(this, dataset);
    requireFinite(dataset);
    let X = dataset.X;
    if (this.preprocessor) {
      checkFlat(this.steps, dataset);
      try {
        X = this.preprocessor.transform(X, dataset.rows);
      } catch (error) {
        throw preprocessError(error, dataset);
      }
    }
    let values;
    try {
      values = this.model.predictDomain(X, dataset.rows, domain === "target");
    } catch (error) {
      throw regressorError(error, "PREDICT_FAILED");
    }
    return new Predictions(dataset.ids.slice(), Float64Array.from(values), this.responseName, this.responseUnit);
  }

  dispose() {
    this.model?.free();
    this.preprocessor?.free();
    this.model = null;
    this.preprocessor = null;
  }
}

// ---- DomainInvariantPLS (di-PLS)

/**
 * DomainInvariantPLS (di-PLS, Nikzad-Langerodi et al. 2020): PLS1 on a
 * labelled `source` dataset that penalises directions whose variance
 * differs in the unlabelled `target` dataset (another instrument, season,
 * plant): pw.domainInvariantPls({ components, regularization }).fit(source,
 * target). `preprocessing` (steps) is fitted on the source and applied to
 * both. predict(dataset, { domain }) centres on the target mean by default.
 */
export function domainInvariantPls(options = {}) {
  const f = "domainInvariantPls()";
  const o = wave7Options(f, options, { components: 2, regularization: 1, preprocessing: [] }, { numComponents: "components" });
  wholeAtLeast(f, "components", o.components, 1);
  finiteNumber(f, "regularization", o.regularization, { nonNegative: true });
  const steps = checkPreprocessingSteps(o.preprocessing ?? [], `preprocessing of ${f}`);
  const resolved = Object.freeze({ components: o.components, regularization: o.regularization, preprocessing: steps });
  return Object.freeze({
    method: "DomainInvariantPLS",
    options: resolved,
    describe: () => ({ op: "DomainInvariantPLS", version: 1, ...resolved, preprocessing: steps.length ? resolveSteps(steps) : [] }),
    fit: (...args) =>
      viaExtras(async (source, target) => {
        checkDataset(source, "the source of domainInvariantPls().fit(source, target)");
        if (target === undefined || target === null) throw regressorFailure("patworks:regression:TransferTarget", "Pass a separate unlabeled adaptation dataset as the target: fit(source, target).");
        checkDataset(target, "the target of domainInvariantPls().fit(source, target)");
        if (source.rows < 2 || target.rows < 2 || target.cols !== source.cols) {
          throw regressorFailure("patworks:regression:TransferData", "Supply at least two spectra per domain and a common feature count.");
        }
        if (!sameAxis(source.axis, target.axis)) throw new PatworksError("AXIS_MISMATCH", "The source and target spectra must share one axis (resample with pw.interpolateAxis first).");
        requireFinite(source, { response: true });
        requireFiniteSpectra(target, "target spectra");
        const prepared = fitPreprocessing(steps, source);
        let model;
        try {
          let tX = target.X;
          if (prepared.handle) {
            checkFlat(steps, target);
            try {
              tX = prepared.handle.transform(target.X, target.rows);
            } catch (error) {
              throw preprocessError(error, target);
            }
          }
          model = xengine().RegressorModel.fitDiPls(prepared.X, source.y, source.rows, prepared.cols, tX, target.rows, resolved.components, resolved.regularization);
        } catch (error) {
          prepared.handle?.free();
          throw regressorError(error, "FIT_FAILED");
        }
        return new FittedStandalone("DomainInvariantPLS", model, source, { handle: prepared.handle, steps });
      }, null, args),
  });
}

// ---- MultiBlockRegressor

/** A block as { X (row-major Float64Array or array of rows), ids } or a Dataset. */
function blockOf(name, block) {
  if (block instanceof Dataset) return { X: block.X, rows: block.rows, cols: block.cols, ids: block.ids.map(String), axis: block.axis, dataset: block };
  if (!block || typeof block !== "object" || !("X" in block) || !("ids" in block)) {
    throw regressorFailure("patworks:regression:InvalidBlocks", `Block "${name}" needs data and sample ids: a dataset, or { X, ids }.`);
  }
  const ids = Array.from(block.ids, (id) => {
    if ((typeof id !== "string" && typeof id !== "number") || id === "" || (typeof id === "number" && !Number.isFinite(id))) {
      throw regressorFailure("patworks:regression:InvalidSampleIDs", "Use non-empty text or finite numeric sample ids.");
    }
    return String(id);
  });
  let X;
  let cols;
  if (Array.isArray(block.X) && Array.isArray(block.X[0])) {
    cols = block.X[0].length;
    if (!block.X.every((r) => r.length === cols)) throw regressorFailure("patworks:regression:InvalidBlocks", `The rows of block "${name}" differ in length.`);
    X = Float64Array.from(block.X.flat());
  } else {
    X = Float64Array.from(block.X);
    cols = ids.length ? X.length / ids.length : 0;
  }
  const rows = Array.isArray(block.X) && Array.isArray(block.X[0]) ? block.X.length : ids.length;
  if (rows !== ids.length || !Number.isInteger(cols)) throw regressorFailure("patworks:regression:SampleIDsMismatch", `Block "${name}": its ids must label every data row.`);
  return { X, rows, cols, ids, axis: block.axis ? Float64Array.from(block.axis) : null, dataset: null };
}

function validateBlocks(blocks) {
  if (!blocks || typeof blocks !== "object" || Array.isArray(blocks) || blocks instanceof Dataset || !Object.keys(blocks).length) {
    throw regressorFailure("patworks:regression:InvalidBlocks", "Supply an object of named spectral blocks, e.g. { nir, raman }.");
  }
  const parsed = {};
  for (const [name, block] of Object.entries(blocks)) {
    const b = blockOf(name, block);
    if (new Set(b.ids).size !== b.ids.length) throw regressorFailure("patworks:regression:DuplicateSampleIDs", "Sample identifiers must be unique within each block.");
    if (!b.ids.length) throw regressorFailure("patworks:regression:InvalidSampleIDs", "Use a nonempty numeric or text identifier vector.");
    parsed[name] = b;
  }
  return parsed;
}

/** PATworks' alignedBlocks: the requested ids each block holds (strict: all of them). */
function alignBlocks(parsed, names, requested, join) {
  let retained = requested.slice();
  for (const name of names) {
    const ids = new Set(parsed[name].ids);
    if (join === "strict" && (parsed[name].ids.length !== requested.length || !requested.every((id) => ids.has(id)))) {
      throw regressorFailure("patworks:regression:SampleIDsMismatch", "Strict block alignment requires matching sample sets.");
    }
    retained = retained.filter((id) => ids.has(id));
  }
  if (!retained.length) throw regressorFailure("patworks:regression:SampleIDsMismatch", "The blocks have no common samples.");
  const parts = names.map((name) => {
    const b = parsed[name];
    const position = new Map(b.ids.map((id, i) => [id, i]));
    const X = new Float64Array(retained.length * b.cols);
    retained.forEach((id, k) => {
      const i = position.get(id);
      X.set(b.X.subarray(i * b.cols, (i + 1) * b.cols), k * b.cols);
    });
    return { X, cols: b.cols, axis: b.axis };
  });
  return { parts, retained };
}

/** A pipeline template from a model step or a template. */
function asTemplate(estimator, what) {
  if (estimator instanceof Pipeline || estimator instanceof RegressorPipeline || estimator instanceof NeighborRegressionPipeline || estimator instanceof MixturePipeline) return estimator;
  if (isModel(estimator) || isRegressorStep(estimator) || estimator?.op === "knnRegression" || isMixtureModel(estimator)) return pipeline(estimator);
  throw regressorFailure("patworks:regression:InvalidTemplate", `${what} must be a regression model step (pw.pls(), pw.kernelPls(), ...) or a pipeline ending with one.`);
}

/**
 * MultiBlockRegressor: one model on several blocks measured on the same
 * samples (Westerhuis et al. 1998). pw.multiBlockRegressor({ estimator,
 * preprocessing, join, blockScaling }).fit(blocks, { y, sampleIds }):
 * `blocks` is an object of named blocks (datasets, or { X, ids }), matched
 * by sample id; each block is preprocessed on its own (`preprocessing`:
 * steps by block name; others are mean-centred), divided by its total
 * standard deviation with blockScaling "unit-variance", and joined side by
 * side for `estimator` (a model step or pipeline; default pw.pls({
 * components: 2 })). `y` defaults to the first block's references, and
 * `sampleIds` (the ids of y's rows) to the first block's ids.
 * predict(blocks) returns predictions in the first given block's order.
 */
export function multiBlockRegressor(options = {}) {
  const f = "multiBlockRegressor()";
  const o = wave7Options(f, options, { estimator: null, preprocessing: {}, join: "strict", blockScaling: "none" });
  const template = asTemplate(o.estimator ?? pls({ components: 2 }), `estimator of ${f}`);
  if (!o.preprocessing || typeof o.preprocessing !== "object" || Array.isArray(o.preprocessing)) {
    throw new PatworksError("INVALID_OPTION", `preprocessing of ${f} must be an object of step lists by block name.`);
  }
  const prefixes = Object.freeze(Object.fromEntries(Object.entries(o.preprocessing).map(([name, s]) => [name, checkPreprocessingSteps(s, `preprocessing.${name} of ${f}`)])));
  const join = member(f, "join", o.join, ["strict", "inner"]);
  const blockScaling = member(f, "blockScaling", o.blockScaling, ["none", "unit-variance"]);
  const resolved = Object.freeze({ estimator: template, preprocessing: prefixes, join, blockScaling });
  return Object.freeze({
    method: "MultiBlockRegressor",
    options: resolved,
    describe: () => ({ op: "MultiBlockRegressor", version: 1, estimator: template.describe(), preprocessing: { ...prefixes }, join, blockScaling }),
    fit: (...args) => viaExtras(fitMultiBlock, null, [resolved, ...args]),
  });
}

async function fitMultiBlock(o, blocks, { y, sampleIds } = {}) {
  const parsed = validateBlocks(blocks);
  const names = Object.keys(parsed);
  const first = parsed[names[0]];
  const ids = sampleIds === undefined ? first.ids : Array.from(sampleIds, String);
  let response = y;
  if (response === undefined) {
    if (!first.dataset || sampleIds !== undefined) throw new PatworksError("INVALID_OPTION", "fit(blocks, { y }) needs the responses y (or a first block that is a dataset with references).");
    response = first.dataset.y;
  }
  response = Float64Array.from(response);
  if (response.length !== ids.length) throw regressorFailure("patworks:regression:ResponseSize", "Responses must have one row per sample id.");
  if (new Set(ids).size !== ids.length) throw regressorFailure("patworks:regression:DuplicateSampleIDs", "Sample identifiers must be unique.");
  const { parts, retained } = alignBlocks(parsed, names, ids, o.join);
  const position = new Map(ids.map((id, i) => [id, i]));
  const yAligned = Float64Array.from(retained, (id) => response[position.get(id)]);
  if (retained.length < 2) throw regressorFailure("patworks:regression:TooFewSamples", "At least two aligned calibration samples are required.");
  const unknown = Object.keys(o.preprocessing).filter((name) => !names.includes(name));
  if (unknown.length) throw regressorFailure("patworks:regression:BlockNamesMismatch", `Preprocessing names must refer to actual blocks (${unknown.join(", ")}).`);
  const fittedBlocks = [];
  const joined = [];
  try {
    names.forEach((name, b) => {
      const part = parts[b];
      const steps = o.preprocessing[name] ?? [step("StandardScaler", { WithStd: false })];
      const ds = new Dataset({ ...matrixDataset(part.X, retained.length, part.cols, retained, yAligned, name), ...(part.axis ? { axis: part.axis } : {}) });
      const prepared = fitPreprocessing(steps, ds);
      let scale = 1;
      if (o.blockScaling === "unit-variance") {
        // sqrt(sum(var(processed, 0, 1))): the block's total standard deviation.
        const n = retained.length;
        let total = 0;
        for (let j = 0; j < prepared.cols; j++) {
          let mean = 0;
          for (let i = 0; i < n; i++) mean += prepared.X[i * prepared.cols + j];
          mean /= n;
          let ss = 0;
          for (let i = 0; i < n; i++) ss += (prepared.X[i * prepared.cols + j] - mean) ** 2;
          total += ss / (n - 1);
        }
        if (Math.sqrt(total) > 0) scale = Math.sqrt(total);
      }
      fittedBlocks.push({ name, steps, handle: prepared.handle, width: part.cols, outCols: prepared.cols, scale, axis: part.axis });
      joined.push(Float64Array.from(prepared.X, (v) => v / scale));
    });
  } catch (error) {
    fittedBlocks.forEach((b) => b.handle?.free());
    throw regressorError(error, "FIT_FAILED");
  }
  const width = fittedBlocks.reduce((t, b) => t + b.outCols, 0);
  const matrix = joinColumns(joined, fittedBlocks.map((b) => b.outCols), retained.length);
  let model;
  try {
    model = await o.estimator.fit(matrixDataset(matrix, retained.length, width, retained, yAligned, "joined blocks"));
  } catch (error) {
    fittedBlocks.forEach((b) => b.handle?.free());
    throw error;
  }
  return new FittedMultiBlock(o, fittedBlocks, model, retained, width);
}

function joinColumns(parts, widths, rows) {
  const total = widths.reduce((t, w) => t + w, 0);
  const out = new Float64Array(rows * total);
  for (let i = 0; i < rows; i++) {
    let offset = 0;
    parts.forEach((part, b) => {
      out.set(part.subarray(i * widths[b], (i + 1) * widths[b]), i * total + offset);
      offset += widths[b];
    });
  }
  return out;
}

class FittedMultiBlock {
  constructor(options, blocks, model, retained, width) {
    this.modelType = "MultiBlockRegressor";
    this.options = options;
    this.blocks = blocks;
    this.model = model;
    this.blockNames = blocks.map((b) => b.name);
    this.blockWidths = blocks.map((b) => b.width);
    this.blockScale = Float64Array.from(blocks, (b) => b.scale);
    this.trainingSampleIds = retained.slice();
    this.numFeaturesIn = width;
  }

  /** The joined, preprocessed (and block-scaled) matrix of `blocks`: { X, rows, cols, ids }. */
  transform(blocks) {
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted model was disposed.");
    const parsed = validateBlocks(blocks);
    const given = Object.keys(parsed);
    if (given.length !== this.blockNames.length || !given.every((n) => this.blockNames.includes(n))) {
      throw regressorFailure("patworks:regression:BlockNamesMismatch", "Prediction needs the same named blocks.");
    }
    const requested = parsed[given[0]].ids;
    const { parts, retained } = alignBlocks(parsed, this.blockNames, requested, this.options.join);
    const joined = this.blocks.map((b, k) => {
      if (parts[k].cols !== b.width) throw regressorFailure("patworks:regression:BlockFeatureMismatch", "Each block must preserve its calibration feature count.");
      let X = parts[k].X;
      if (b.handle) {
        try {
          X = Float64Array.from(b.handle.transform(X, retained.length));
        } catch (error) {
          throw regressorError(error, "PREDICT_FAILED");
        }
      }
      return Float64Array.from(X, (v) => v / b.scale);
    });
    return { X: joinColumns(joined, this.blocks.map((b) => b.outCols), retained.length), rows: retained.length, cols: this.numFeaturesIn, ids: retained };
  }

  /** Predictions of `blocks`, in the order of the first given block's ids: { ids, values }. */
  async predict(blocks) {
    const m = this.transform(blocks);
    const p = await this.model.predict(matrixDataset(m.X, m.rows, m.cols, m.ids, null, "joined blocks"));
    return { ids: m.ids, values: p.values };
  }

  dispose() {
    this.blocks.forEach((b) => b.handle?.free());
    this.model?.dispose();
    this.model = null;
  }
}

// ---- PredictionEnsemble

/**
 * PredictionEnsemble: the mean, weighted mean or median of several fitted
 * models. pw.predictionEnsemble([pw.pls({ components: 3 }),
 * pw.pipeline(pw.snv(), pw.pls({ components: 5 }))], { cvWeighting: true }).
 * Members are model steps or pipelines (two or more); fit(dataset) fits each
 * on the same rows. Options: method ("mean" | "median"), weights (fixed,
 * nonnegative), cvWeighting (weights 1/MSE of out-of-fold predictions over
 * numWeightFolds = 3 shuffled folds, seed 2300; with groups: true whole
 * groups of the dataset stay together).
 */
export function predictionEnsemble(members, options = {}) {
  const f = "predictionEnsemble()";
  if (!Array.isArray(members) || members.length < 2) {
    throw regressorFailure("patworks:regression:EnsembleMembers", "Supply at least two unfitted regression estimators.");
  }
  const templates = Object.freeze(members.map((m, k) => asTemplate(m, `Member ${k + 1} of ${f}`)));
  const o = wave7Options(f, options, { method: "mean", weights: null, cvWeighting: false, numWeightFolds: 3, seed: 2300, groups: false });
  const method = member(f, "method", o.method, ["mean", "median"]);
  let weights = null;
  if (o.weights !== null) {
    const w = o.weights;
    const valid = Array.isArray(w) && w.length === templates.length && w.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0) && w.some((v) => v > 0);
    if (!valid) throw regressorFailure("patworks:regression:EnsembleWeights", "Weights must be finite nonnegative member weights with positive total.");
    const top = Math.max(...w);
    const scaled = w.map((v) => v / top);
    const total = scaled.reduce((t, v) => t + v, 0);
    weights = Object.freeze(scaled.map((v) => v / total));
  }
  regressorFlag(f, "cvWeighting", o.cvWeighting);
  regressorFlag(f, "groups", o.groups);
  if ((o.cvWeighting && weights) || (method === "median" && (o.cvWeighting || weights))) {
    throw regressorFailure("patworks:regression:EnsembleWeights", "Choose median, fixed weights or CV weights without contradictory settings.");
  }
  wholeAtLeast(f, "numWeightFolds", o.numWeightFolds, 2);
  if (!Number.isInteger(o.seed) || o.seed < 0 || o.seed > 4294967295) throw new PatworksError("INVALID_OPTION", `seed of ${f} must be a whole number from 0 to 4294967295; got ${shown(o.seed)}.`);
  const resolved = Object.freeze({ method, weights, cvWeighting: o.cvWeighting, numWeightFolds: o.numWeightFolds, seed: o.seed, groups: o.groups });
  return new EnsembleTemplate(templates, resolved);
}

class EnsembleTemplate {
  constructor(members, options) {
    this.members = members;
    this.options = options;
    Object.freeze(this);
  }

  describe() {
    return { op: "PredictionEnsemble", version: 1, members: this.members.map((m) => m.describe()), ...this.options, weights: this.options.weights?.slice() ?? null };
  }

  /** Fit every member on `dataset` (and the CV weights, if asked). */
  async fit(dataset) {
    checkDataset(dataset, "fit()");
    requireFinite(dataset, { response: true });
    const o = this.options;
    const count = this.members.length;
    let memberWeights = o.weights ? o.weights.slice() : Array(count).fill(1 / count);
    let cvErrors = null;
    let weightFoldIds = null;
    if (o.cvWeighting) {
      const names = o.groups ? dataset.groupNames() : [];
      if (o.groups && !names.length) throw new PatworksError("INVALID_OPTION", "groups: true needs a dataset with groups.");
      const units = o.groups ? names.length : dataset.rows;
      if (units < 2) throw regressorFailure("patworks:regression:EnsembleGroups", "Weight validation needs at least two samples/groups.");
      const unitFolds = engineCall("INVALID_SPLIT", () => engine.makeFoldIds(units, "kfold", Math.min(o.numWeightFolds, units), 1, o.seed));
      weightFoldIds = o.groups ? Array.from(dataset.groups, (g) => unitFolds[names.indexOf(g)]) : Array.from(unitFolds);
      cvErrors = [];
      for (const m of this.members) {
        const values = await outOfFold(m, dataset, weightFoldIds);
        let sum = 0;
        for (let i = 0; i < dataset.rows; i++) sum += (values[i] - dataset.y[i]) ** 2;
        cvErrors.push(sum / dataset.rows);
      }
      if (!cvErrors.every(Number.isFinite)) throw regressorFailure("patworks:regression:EnsembleWeights", "Out-of-fold member errors must be finite.");
      if (cvErrors.some((e) => e > 0)) {
        const floor = spacingOf(Math.max(...cvErrors));
        const inverse = cvErrors.map((e) => floor / Math.max(e, floor));
        const total = inverse.reduce((t, v) => t + v, 0);
        memberWeights = inverse.map((v) => v / total);
      }
    }
    const fitted = [];
    try {
      for (const m of this.members) fitted.push(await m.fit(dataset));
    } catch (error) {
      fitted.forEach((m) => m.dispose());
      throw error;
    }
    return new FittedEnsemble(this, fitted, memberWeights, cvErrors, weightFoldIds, dataset);
  }
}

/** Out-of-fold predictions of `template` for fold ids `folds` (one per row). */
async function outOfFold(template, dataset, folds) {
  const values = new Float64Array(dataset.rows).fill(NaN);
  const numFolds = Math.max(...folds) + 1;
  for (let k = 0; k < numFolds; k++) {
    const train = [];
    const held = [];
    folds.forEach((f, i) => (f === k ? held : train).push(i));
    if (!held.length) continue;
    const fitted = await template.fit(dataset.take(train));
    try {
      const p = await fitted.predict(dataset.take(held));
      held.forEach((row, j) => (values[row] = p.values[j]));
    } finally {
      fitted.dispose();
    }
  }
  return values;
}

class FittedEnsemble {
  constructor(template, members, memberWeights, cvErrors, weightFoldIds, dataset) {
    this.modelType = "PredictionEnsemble";
    this.template = template;
    this.method = template.options.method;
    this.members = members;
    this.memberWeights = Float64Array.from(memberWeights);
    this.cvErrors = cvErrors ? Float64Array.from(cvErrors) : null;
    this.weightFoldIds = weightFoldIds;
    this.responseName = dataset.responseName;
    this.responseUnit = dataset.responseUnit;
    // The training axis, as the other fitted models carry it (a transfer's withModel checks it).
    this.axis = dataset.axis.slice();
    this.axisUnit = dataset.axisUnit;
    this.disposed = false;
  }

  /** Each member's predictions of `dataset`: one Float64Array per member. */
  async predictMembers(dataset) {
    if (this.disposed) throw new PatworksError("STALE_HANDLE", "This fitted ensemble was disposed.");
    const out = [];
    for (const m of this.members) {
      const p = await m.predict(dataset);
      if (!p.values.every(Number.isFinite)) throw regressorFailure("patworks:regression:EnsemblePrediction", "Each member must return aligned finite numeric responses.");
      out.push(p.values);
    }
    return out;
  }

  /** The mean (weighted with memberWeights) or median of the members' predictions. */
  async predict(dataset) {
    const parts = await this.predictMembers(dataset);
    const values = new Float64Array(dataset.rows);
    for (let i = 0; i < dataset.rows; i++) {
      if (this.method === "median") {
        const sorted = parts.map((p) => p[i]).sort((a, b) => a - b);
        const h = sorted.length >> 1;
        values[i] = sorted.length % 2 ? sorted[h] : (sorted[h - 1] + sorted[h]) / 2;
      } else {
        let total = 0;
        parts.forEach((p, k) => (total += p[i] * this.memberWeights[k]));
        values[i] = total;
      }
    }
    return new Predictions(dataset.ids.slice(), values, this.responseName, this.responseUnit);
  }

  dispose() {
    this.members.forEach((m) => m.dispose());
    this.members = [];
    this.disposed = true;
  }
}

// ============================================================ end of regressors (wave 7)

// ================================================= selection workflows
//
// Ports of patworks.modelSelection.screenPLS, screeningPlan, randomSearch,
// sampleParameters, plsSelectionWorkflow, selectionStability,
// nextReferenceSample and selectAssayBatch, and of
// patworks.featureSelection.CovSelSelector and RecursivePLSSelector (as
// pipeline steps, refitted in every training fold, and on their own). The
// numerics are the engine's (crates/patworks-core/src/{screening,
// stability,sampling,acquisition,covsel,recursive_pls}.rs); plans, labels,
// callbacks and tables are here. Rows, variables, pipelines and models are
// 0-based; ranks are 1-based.

// CovSel and rPLS learn from the responses: pipelines holding them are
// fitted and cross-validated as chains with selectors (see the PLS family).
SELECTOR_OPS.push("CovSelSelector", "RecursivePLSSelector");

// PATworks identifiers of this section and the codes they get here.
const SELECTION_WORKFLOW_CODES = {
  "patworks:modelSelection:InvalidDistribution": "INVALID_OPTION",
  "patworks:modelSelection:InvalidCandidateCount": "INVALID_OPTION",
  "patworks:modelSelection:StabilityRows": "INVALID_OPTION",
  "patworks:modelSelection:StabilityGroups": "INVALID_LABELS",
  "patworks:modelSelection:StabilitySupport": "INVALID_SELECTION",
  "patworks:modelSelection:StabilityAxis": "AXIS_MISMATCH",
  "patworks:modelSelection:StabilityBandGroups": "INVALID_LABELS",
  "patworks:modelSelection:StabilityNoSuccess": "NO_SUCCESSFUL_RESAMPLES",
  "patworks:modelSelection:ReferenceWidth": "SHAPE_MISMATCH",
  "patworks:modelSelection:ReferenceResponse": "NON_FINITE",
  "patworks:modelSelection:ReferenceGroups": "INVALID_LABELS",
  "patworks:modelSelection:ReferenceOverlap": "INVALID_LABELS",
  "patworks:modelSelection:ReferenceConflict": "REFERENCE_CONFLICT",
  "patworks:modelSelection:ReferenceNumerics": "NON_FINITE_OUTPUT",
  "patworks:modelSelection:Pool": "SHAPE_MISMATCH",
  "patworks:modelSelection:Size": "INVALID_OPTION",
  "patworks:modelSelection:Rank": "RANK_DEFICIENT",
  "patworks:featureSelection:CovSelRank": "RANK_DEFICIENT",
  "patworks:featureSelection:CovSelWeights": "INVALID_OPTION",
  "patworks:featureSelection:CovSelResponse": "CONSTANT_RESPONSE",
  "patworks:featureSelection:CovSelNumerics": "NON_FINITE_OUTPUT",
  "patworks:featureSelection:Response": "CONSTANT_RESPONSE",
  "patworks:featureSelection:Rank": "RANK_DEFICIENT",
  "patworks:modelSelection:MaxPipelinesExceeded": "GRID_TOO_LARGE",
  "patworks:modelSelection:EmptyPlan": "EMPTY_PLAN",
  "patworks:modelSelection:NoSuccessfulCandidates": "NO_SUCCESSFUL_CANDIDATES",
  "patworks:modelSelection:TooFewFolds": "INVALID_SPLIT",
  "patworks:modelSelection:NoVariablesSelected": "NO_VARIABLES_SELECTED",
  "patworks:modelSelection:InvalidScore": "INVALID_SCORE",
  "patworks:regression:TooManyComponents": "COMPONENTS_UNAVAILABLE",
  "patworks:modelSelection:InvalidSplits": "INVALID_SPLIT",
  "patworks:modelSelection:InvalidWeights": "INVALID_OPTION",
};

/** An error of this section with its PATworks identifier. */
const selectionError = (id, message) =>
  new PatworksError(SELECTION_WORKFLOW_CODES[id] ?? WORKFLOW_CODES[id] ?? "INVALID_OPTION", `${message} (${id})`, { id });

/** An engine error of this section, typed (the PATworks id kept in details.id). */
function selectionEngineError(error, fallback, dataset) {
  if (error instanceof PatworksError) return error;
  const message = error?.message ?? String(error);
  if (dataset && /patworks:preprocessing:/.test(message)) return preprocessError(error, dataset);
  const id = /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(message)?.[1];
  if (!id) return new PatworksError(fallback, message);
  const code = SELECTION_WORKFLOW_CODES[id] ?? WORKFLOW_CODES[id] ?? (id.startsWith("MATLAB:validators:") ? "INVALID_OPTION" : fallback);
  return new PatworksError(code, message, { id });
}

/** Numbers of an option: finite, as JSON carries them. */
const workflowNumber = (value, name) => {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new PatworksError("INVALID_OPTION", `${name} must be a finite number; got ${shown(value)}.`);
  return value;
};

/** A matrix argument: a Dataset (its spectra), rows of numbers, { values, rows, cols } or one column of numbers. */
function numericMatrix(input, what) {
  if (input instanceof Dataset) return { values: Float64Array.from(input.X), rows: input.rows, cols: input.cols };
  if (input && typeof input === "object" && !Array.isArray(input) && !ArrayBuffer.isView(input) && "values" in input) {
    const values = Float64Array.from(input.values);
    const cols = input.cols ?? 1;
    const rows = input.rows ?? values.length / cols;
    if (!Number.isInteger(cols) || cols < 1 || !Number.isInteger(rows) || rows * cols !== values.length) {
      throw new PatworksError("SHAPE_MISMATCH", `${what}: ${values.length} values do not fill ${rows} rows of ${cols} columns.`);
    }
    return { values, rows, cols };
  }
  if (!input || typeof input.length !== "number") throw new PatworksError("INVALID_OPTION", `${what} must be a dataset, rows of numbers, { values, rows, cols } or a list of numbers.`);
  const list = Array.from(input);
  if (list.length && list.every((row) => Array.isArray(row) || ArrayBuffer.isView(row))) {
    const cols = list[0].length;
    if (!cols || list.some((row) => row.length !== cols)) throw new PatworksError("SHAPE_MISMATCH", `${what}: every row must have the same, non-zero number of values.`);
    return { values: Float64Array.from(list.flatMap((row) => Array.from(row))), rows: list.length, cols };
  }
  if (!list.every((v) => typeof v === "number")) throw new PatworksError("INVALID_OPTION", `${what} must hold numbers.`);
  return { values: Float64Array.from(list), rows: list.length, cols: 1 };
}

/** One number per row: a list, a Dataset (its y) or a Predictions object (its values). */
function numericVector(input, what) {
  if (input instanceof Dataset) return Float64Array.from(input.y);
  if (input instanceof Predictions) return Float64Array.from(input.values);
  if (!input || typeof input.length !== "number" || !Array.from(input).every((v) => typeof v === "number")) {
    throw new PatworksError("INVALID_OPTION", `${what} must be a list of numbers, a dataset or predictions.`);
  }
  return Float64Array.from(input);
}

/**
 * Labels coded by first appearance (PATworks' splitLabelCodes): one
 * string, number or boolean per row, all of one kind, none missing.
 */
function selectionLabelCodes(values, rows, name, id) {
  const list = Array.from(values ?? []);
  const kinds = new Set(list.map((v) => typeof v));
  if (list.length !== rows || kinds.size !== 1 || !["string", "number", "boolean"].includes([...kinds][0]) || list.some((v) => (typeof v === "number" && !Number.isFinite(v)) || (typeof v === "string" && !v.trim()))) {
    throw selectionError(id, `${name} must contain one numeric or text label per sample, none missing.`);
  }
  const first = new Map();
  const codes = Uint32Array.from(list, (v) => {
    if (!first.has(v)) first.set(v, first.size);
    return first.get(v);
  });
  return { codes, labels: [...first.keys()], kind: [...kinds][0] };
}

// ---- C's %.0e, as PATworks' sprintf writes labels (formatG above is %g)

/** sprintf("%.0e", x) as glibc writes it (one digit, rounded half to even). */
function formatE0(x) {
  if (x === 0) return "0e+00";
  const g = formatG(x, 1);
  let digit;
  let exponent;
  const sign = g.startsWith("-") ? "-" : "";
  const body = sign ? g.slice(1) : g;
  if (body.includes("e")) {
    [digit, exponent] = [body.split("e")[0], Number(body.split("e")[1])];
  } else if (body.startsWith("0.")) {
    const zeros = /^0\.(0*)/.exec(body)[1].length;
    digit = body[2 + zeros];
    exponent = -(zeros + 1);
  } else {
    digit = body[0];
    exponent = body.length - 1;
  }
  return `${sign}${digit}e${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(2, "0")}`;
}

// ---- CovSel and rPLS selectors

/**
 * CovSelSelector as a pipeline step (patworks.featureSelection.CovSelSelector,
 * the dataset's response): picks exactly `topK` (default 1, at most
 * min(variables, rows - 1)) wavelengths, each the one with the largest
 * squared covariance with the centred response after projecting out the
 * ones already chosen (Roger et al. 2011). `scaleResponses` (default true)
 * divides the response by its SD; `responseWeights` matter with several
 * responses (pw.covSel). Refitted on every training fold in crossValidate;
 * `fitted.selectors` gives the selectionOrder.
 */
export function covSelSelector(options = {}) {
  onlyOptions("covSelSelector()", options, ["topK", "scaleResponses", "responseWeights"], ["scaleResponses"]);
  requireFiniteNumbers("covSelSelector()", options);
  const step = { op: "CovSelSelector", version: 1 };
  if (options.topK !== undefined) step.topK = options.topK;
  if (options.scaleResponses !== undefined) step.scaleResponses = options.scaleResponses;
  if (options.responseWeights !== undefined) step.responseWeights = Array.from(options.responseWeights);
  return Object.freeze(step);
}

/**
 * RecursivePLSSelector as a pipeline step
 * (patworks.featureSelection.RecursivePLSSelector, rPLS of Rinnan et al.
 * 2014): repeatedly fits an unscaled PLS model with `numComponents` (2) LVs
 * to the weighted spectra, multiplies each wavelength's weight by its
 * absolute coefficient and rescales the weights to a maximum of 1, for at
 * most `maxIterations` (8) rounds or until no weight changes by more than
 * `tolerance` (1e-8); keeps the wavelengths whose weight is at least
 * `threshold` (0.01, in (0, 1]). One varying response.
 */
export function recursivePLSSelector(options = {}) {
  onlyOptions("recursivePLSSelector()", options, ["numComponents", "maxIterations", "threshold", "tolerance"]);
  requireFiniteNumbers("recursivePLSSelector()", options);
  return Object.freeze({ op: "RecursivePLSSelector", version: 1, ...options });
}

// A fitted pipeline's selectors: CovSel adds its selectionOrder (columns of
// the training spectra, in the order chosen), rPLS its final weights.
{
  const base = Object.getOwnPropertyDescriptor(FittedPipeline.prototype, "selectors").get;
  Object.defineProperty(FittedPipeline.prototype, "selectors", {
    configurable: true,
    get() {
      const list = base.call(this);
      if (!list.some((s) => s.kind === "CovSelSelector" || s.kind === "RecursivePLSSelector")) return list;
      const raw = JSON.parse(this.preprocessor.selectors);
      return list.map((s, k) => {
        const { kind, columns, axis, inputColumns } = s;
        if (kind === "CovSelSelector") return { kind, columns, axis, inputColumns, selectionOrder: raw[k].selectionOrder.map((j) => raw[k].inputColumns[j]) };
        if (kind === "RecursivePLSSelector") return { kind, columns, axis, inputColumns, weights: Float64Array.from(raw[k].scores, (v) => v ?? NaN) };
        return s;
      });
    },
  });
}

/** The kept columns of a mask, with their axis values. */
const keptOf = (support, axis) => {
  const columns = [];
  support.forEach((s, j) => s && columns.push(j));
  return { columns, axis: Float64Array.from(columns, (j) => axis[j]) };
};

/**
 * CovSel on its own (fit(CovSelSelector(...), X, Y)): `dataset`'s spectra
 * and its response, or `responses` (rows of numbers or { values, rows, cols },
 * one column per response) for one panel serving several responses.
 * options: topK, scaleResponses, responseWeights, responses. Returns
 * selectionOrder (0-based columns, in the order chosen), columns (sorted),
 * axis, support, contributions (topK rows of squared covariances with each
 * scaled, weighted response) and responseScale.
 */
export function covSel(...args) {
  const run = async (dataset, options = {}) => {
    onlyOptions("covSel()", options, ["topK", "scaleResponses", "responseWeights", "responses"], ["scaleResponses"]);
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "covSel() needs a dataset.");
    const { responses, ...rest } = options;
    requireFiniteNumbers("covSel()", rest);
    const Y = responses === undefined ? { values: Float64Array.from(dataset.y), rows: dataset.rows, cols: 1 } : responseMatrix(responses, "responses");
    if (Y.rows !== dataset.rows) throw new PatworksError("SHAPE_MISMATCH", `responses has ${Y.rows} rows for ${dataset.rows} spectra.`);
    let out;
    try {
      out = JSON.parse(xengine().covSelFit(dataset.X, dataset.rows, dataset.cols, Y.values, Y.cols, JSON.stringify({ ...rest, responseWeights: rest.responseWeights && Array.from(rest.responseWeights) })));
    } catch (error) {
      throw selectionEngineError(error, "SELECTION_FAILED", dataset);
    }
    const q = Y.cols;
    return {
      selectionOrder: out.selectionOrder,
      ...keptOf(out.support, dataset.axis),
      support: out.support,
      contributions: out.selectionOrder.map((_, k) => Float64Array.from(out.contributions.slice(k * q, (k + 1) * q))),
      responseScale: Float64Array.from(out.responseScale),
    };
  };
  return viaExtras(run, this, args);
}

/**
 * rPLS on its own (fit(RecursivePLSSelector(...), X, y)) on `dataset`.
 * options: numComponents, maxIterations, threshold, tolerance. Returns
 * weightPath (rounds + 1 weight vectors, the first all ones), weights (the
 * last), componentsUsed per round, converged, columns, axis and support.
 */
export function recursivePLS(...args) {
  const run = async (dataset, options = {}) => {
    onlyOptions("recursivePLS()", options, ["numComponents", "maxIterations", "threshold", "tolerance"]);
    requireFiniteNumbers("recursivePLS()", options);
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "recursivePLS() needs a dataset.");
    let out;
    try {
      out = JSON.parse(xengine().recursivePlsFit(dataset.X, dataset.rows, dataset.cols, dataset.y, JSON.stringify(options)));
    } catch (error) {
      throw selectionEngineError(error, "SELECTION_FAILED", dataset);
    }
    const p = dataset.cols;
    const weightPath = Array.from({ length: out.rounds + 1 }, (_, k) => Float64Array.from(out.weightPath.slice(k * p, (k + 1) * p)));
    return { weightPath, weights: weightPath[weightPath.length - 1], componentsUsed: out.componentsUsed, converged: out.converged, ...keptOf(out.support, dataset.axis), support: out.support };
  };
  return viaExtras(run, this, args);
}

// ---- plsSelectionWorkflow

/**
 * Port of patworks.modelSelection.plsSelectionWorkflow: a selector
 * `async (dataset) => { supportMask, selectedIndices, featureScores, method }`
 * that fits PLS({ components: numComponents, scale }) on the dataset, scores
 * every variable ("vip", default; "sr", selectivity ratio of the centred
 * data; "coefficient", |b| sd(x) / sd(y)) and keeps those strictly above
 * `threshold` (default 1 for "vip") or the `topK` best: FoldPLSSelector's
 * selection. Pass it to selectionStability. options: method, numComponents
 * (2), scale (false), threshold, topK. Checked when made (a threshold or
 * topK for "sr" and "coefficient", not both).
 */
export function plsSelectionWorkflow(options = {}) {
  onlyOptions("plsSelectionWorkflow()", options, ["method", "numComponents", "scale", "threshold", "topK"], ["scale"]);
  const { method = "vip", numComponents = 2, scale = false, threshold, topK } = options;
  oneOf(method, "method of plsSelectionWorkflow()", ["vip", "sr", "coefficient"]);
  wholeNumber(numComponents, "numComponents of plsSelectionWorkflow()", 1, 1e9);
  const step = foldPLSSelector({ method, supportModel: pls({ components: numComponents, scale }), ...(threshold !== undefined ? { threshold } : {}), ...(topK !== undefined ? { topK } : {}) });
  resolveSteps([step]);
  const select = async (dataset) => {
    await extras();
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "A plsSelectionWorkflow selector needs a dataset.");
    let handle;
    try {
      handle = fitChain(chainPayloadWithGroups([step], dataset), dataset);
      const [s] = JSON.parse(handle.selectors);
      const selectedIndices = [];
      s.support.forEach((v, j) => v && selectedIndices.push(j));
      return { supportMask: s.support, selectedIndices, featureScores: Float64Array.from(s.scores, (v) => v ?? NaN), method };
    } catch (error) {
      throw selectionEngineError(error, "SELECTION_FAILED", dataset);
    } finally {
      handle?.free();
    }
  };
  return Object.freeze(Object.assign(select, { spec: Object.freeze({ kind: "plsSelectionWorkflow", method, numComponents, scale, threshold: threshold ?? (topK === undefined ? 1 : null), topK: topK ?? null }) }));
}

// ---- selectionStability

const STABILITY_OPTIONS = ["numResamples", "sampleFraction", "resamples", "groups", "threshold", "bandGroups", "seed", "errorAction", "weights", "onProgress"];

/** A selection as a mask of `p` (selectionStability's supportMask). */
function selectionMask(value, p) {
  if (value && typeof value === "object" && !Array.isArray(value) && !ArrayBuffer.isView(value)) {
    value = value.supportMask ?? value.SupportMask ?? value.selectedIndices ?? value.SelectedIndices ?? NaN;
  }
  const typed = ArrayBuffer.isView(value) && !(value instanceof DataView);
  const list = value && typeof value.length === "number" ? Array.from(value) : typeof value === "number" ? [value] : null;
  // A mask: booleans of length p, or a typed array (Uint8Array, ...) of
  // length p holding only 0s and 1s (this section's own masks are
  // Uint8Array). Anything else numeric is a list of 0-based indices; repeats
  // count once (supportMask: mask(unique(value)) = true). The one ambiguous
  // form, a plain number array of length p holding only 0s and 1s, is
  // refused: it is a 0/1 mask far more often than the selection {0, 1}
  // (PATworks refuses a numeric 0/1 vector too, as indices below 1).
  if (list && list.length === p && list.every((v) => typeof v === "boolean")) return Uint8Array.from(list, Number);
  if (typed && list.length === p && list.every((v) => v === 0 || v === 1)) return Uint8Array.from(list);
  if (!typed && list && list.length === p && list.every((v) => v === 0 || v === 1)) {
    throw selectionError("patworks:modelSelection:StabilitySupport", `A plain number array of length ${p} holding only 0s and 1s is ambiguous: return a boolean mask or a Uint8Array mask for a mask, or 0-based column indices.`);
  }
  if (list && list.every((v) => Number.isInteger(v) && v >= 0 && v < p)) {
    const mask = new Uint8Array(p);
    for (const j of list) mask[j] = 1;
    return mask;
  }
  throw selectionError("patworks:modelSelection:StabilitySupport", "Selection must reference original feature columns (0-based) or a matching boolean mask.");
}

/**
 * Port of patworks.modelSelection.selectionStability: runs `selector` on
 * `numResamples` (50) random subsets of the rows (`sampleFraction` 0.75 of
 * them, or of the groups with `groups`, without replacement) and reports
 * how often each variable is selected and how alike the selections are.
 * `selector(train, context)` gets the subset (a dataset) and { trainIndices,
 * resampleIndex, seed, weights, groups } and returns a mask of length p
 * (booleans, or a typed array such as Uint8Array of 0s and 1s), 0-based
 * column indices (a plain array or a typed array that is not such a mask;
 * repeats count once; a plain number array of length p holding only 0s and
 * 1s is refused as ambiguous), or an object with supportMask or selectedIndices (a
 * plsSelectionWorkflow selector, for example). options: numResamples,
 * sampleFraction, resamples (lists of 0-based rows instead of random
 * subsets), groups (true: the dataset's; or one label per row; subsets keep
 * whole groups), threshold (0.8: stableIndices), bandGroups (a label per
 * variable: stability per band), seed (2300; subset k's context.seed is
 * seed + k), errorAction ("error" or "record"), weights, onProgress.
 * Random subsets are drawn on MATLAB's mt19937ar stream but not by MATLAB's
 * randperm(n, k), which this port cannot reproduce: they are not the
 * subsets PATworks draws (supplied resamples are used as given).
 */
export function selectionStability(...args) {
  const run = async (selector, dataset, options = {}) => {
    const o = workflowOptions("selectionStability", options, STABILITY_OPTIONS);
    if (typeof selector !== "function") throw new PatworksError("INVALID_OPTION", "selectionStability needs a selector: (train, context) => mask, indices or { supportMask }.");
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "selectionStability needs a dataset.");
    requireFinite(dataset, { response: true });
    const n = dataset.rows;
    const p = dataset.cols;
    const numResamples = wholeNumber(o.numResamples ?? 50, "numResamples", 1, 1e6);
    const fraction = o.sampleFraction ?? 0.75;
    if (typeof fraction !== "number" || !(fraction > 0 && fraction <= 1)) throw new PatworksError("INVALID_OPTION", `sampleFraction must be in (0, 1]; got ${shown(fraction)}.`);
    const threshold = o.threshold ?? 0.8;
    if (typeof threshold !== "number" || !(threshold >= 0 && threshold <= 1)) throw new PatworksError("INVALID_OPTION", `threshold must be in [0, 1]; got ${shown(threshold)}.`);
    const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
    const errorAction = oneOf(o.errorAction ?? "error", "errorAction", ["error", "record"]);
    const onProgress = callback(o.onProgress, "onProgress");
    const weights = rowWeights(o.weights, n);
    const groupLabels = o.groups === true ? dataset.groups : o.groups === false ? null : o.groups ?? null;
    if (o.groups === true && !dataset.groups) throw new PatworksError("INVALID_OPTION", "groups: true needs a dataset with groups.");
    const groups = groupLabels ? selectionLabelCodes(groupLabels, n, "Groups", "patworks:modelSelection:StabilityGroups").codes : null;
    const bands = o.bandGroups !== undefined ? selectionLabelCodes(o.bandGroups, p, "BandGroups", "patworks:modelSelection:StabilityBandGroups") : null;
    let resamples;
    if (o.resamples !== undefined) {
      if (!Array.isArray(o.resamples) || !o.resamples.length) throw selectionError("patworks:modelSelection:StabilityRows", "resamples must be a nonempty list of lists of 0-based rows.");
      resamples = o.resamples.map((rows) => {
        const list = rows && typeof rows.length === "number" ? Array.from(rows) : null;
        if (!list?.length || !list.every((r) => Number.isInteger(r) && r >= 0 && r < n) || new Set(list).size !== list.length) {
          throw selectionError("patworks:modelSelection:StabilityRows", "Each subsample needs unique 0-based row indices.");
        }
        if (groups) {
          const kept = new Set(list.map((r) => groups[r]));
          const full = [];
          groups.forEach((g, i) => kept.has(g) && full.push(i));
          const sorted = list.slice().sort((a, b) => a - b);
          if (sorted.length !== full.length || sorted.some((r, i) => r !== full[i])) throw selectionError("patworks:modelSelection:StabilityGroups", "Subsamples must retain complete groups.");
        }
        return list;
      });
    } else {
      const units = groups ?? Uint32Array.from({ length: n }, (_, i) => i);
      try {
        resamples = JSON.parse(xengine().stabilityResamples(units, numResamples, fraction, seed));
      } catch (error) {
        throw selectionEngineError(error, "INVALID_OPTION");
      }
    }
    const b = resamples.length;
    const supports = [];
    const valid = [];
    const failures = [];
    for (let k = 0; k < b; k++) {
      const rows = resamples[k];
      const context = {
        trainIndices: rows.slice(),
        resampleIndex: k,
        seed: (seed + k) % 4294967296,
        weights: weights ? Float64Array.from(rows, (i) => weights[i]) : null,
        groups: groups ? Uint32Array.from(rows, (i) => groups[i]) : null,
      };
      try {
        const selected = await selector(dataset.take(rows), context);
        supports.push(selectionMask(selected, p));
        valid.push(true);
        failures.push({ identifier: "", message: "" });
      } catch (error) {
        if (errorAction === "error") throw error;
        supports.push(new Uint8Array(p));
        valid.push(false);
        failures.push({ identifier: error?.details?.id ?? error?.code ?? "", message: error?.message ?? String(error) });
      }
      await report(onProgress, { stage: "resample", done: k + 1, total: b });
    }
    const okRows = [];
    valid.forEach((v, k) => v && okRows.push(k));
    const flat = new Uint8Array(okRows.length * p);
    okRows.forEach((k, r) => flat.set(supports[k], r * p));
    let s;
    try {
      s = JSON.parse(xengine().stabilitySummary(flat, okRows.length, p, bands ? bands.codes : new Uint32Array(0)), (key, value) => (value === null ? NaN : value));
    } catch (error) {
      throw selectionEngineError(error, "INVALID_SELECTION");
    }
    const frequency = Float64Array.from(s.frequency);
    const stableIndices = [];
    frequency.forEach((f, j) => f >= threshold && stableIndices.push(j));
    const bandCounts = bands ? bands.labels.map((_, g) => Array.from(bands.codes).filter((c) => c === g).length) : [];
    return {
      supports,
      validResamples: valid,
      selectionFrequency: frequency,
      selectedCounts: supports.map((m) => m.reduce((t, v) => t + v, 0)),
      stableIndices,
      threshold,
      trainIndices: resamples.map((r) => r.slice()),
      successfulResamples: okRows.length,
      failedResamples: b - okRows.length,
      pairwiseJaccard: s.jaccard.map((row) => Float64Array.from(row)),
      pairwiseResampleIndices: okRows,
      meanPairwiseJaccard: s.meanJaccard,
      chanceAdjustedStability: s.chanceAdjusted,
      failures,
      axis: dataset.axis.slice(),
      seed,
      sampling: "subsampling-without-replacement",
      interpretation: "Empirical training-resample stability; not p-values or independent prediction accuracy.",
      bands: bands ? bands.labels.map((band, g) => ({ band, numVariables: bandCounts[g], selectionFrequency: s.bandFrequency[g] })) : [],
      bandChanceAdjustedStability: bands ? s.bandChanceAdjusted : NaN,
    };
  };
  return viaExtras(run, this, args);
}

// ---- sampleParameters and randomSearch

/**
 * Port of patworks.modelSelection.sampleParameters: `numCandidates` (10)
 * settings drawn from `distributions`, one key per setting, each
 * { type: "uniform" | "loguniform" | "integer", lower, upper } or
 * { type: "categorical", values: [...] } (PATworks' Type/Lower/Upper/Values
 * too), on MATLAB's mt19937ar stream from `seed` (2300): one draw per
 * candidate and setting, the settings in the order given, exactly as
 * PATworks draws them. Draws are independent, so a setting can repeat.
 */
export function sampleParameters(...args) {
  const run = async (distributions, options = {}) => {
    onlyOptions("sampleParameters()", options, ["numCandidates", "seed"]);
    const count = wholeNumber(options.numCandidates ?? 10, "numCandidates", 1, 1e6);
    const seed = wholeNumber(options.seed ?? 2300, "seed", 0, 4294967295);
    if (!isPlainObject(distributions)) throw selectionError("patworks:modelSelection:InvalidDistribution", "sampleParameters needs an object of distributions, e.g. { lambda: { type: \"loguniform\", lower: 1e2, upper: 1e6 } }.");
    const names = Object.keys(distributions);
    const descriptors = names.map((name) => {
      const d = distributions[name];
      const bad = (message) => selectionError("patworks:modelSelection:InvalidDistribution", message);
      if (!isPlainObject(d)) throw bad(`Parameter ${name} requires a descriptor with type.`);
      const fields = {};
      for (const [key, value] of Object.entries(d)) fields[key.toLowerCase()] = value;
      const type = fields.type;
      if (typeof type !== "string") throw bad(`Parameter ${name} requires a descriptor with type.`);
      if (!["uniform", "loguniform", "integer", "categorical"].includes(type)) throw bad(`Parameter ${name} has an unsupported distribution type.`);
      const keys = Object.keys(fields).sort().join(",");
      if (type === "categorical") {
        if (keys !== "type,values" || !fields.values || typeof fields.values.length !== "number" || !fields.values.length) throw bad(`Categorical parameter ${name} needs a nonempty values list.`);
        return { name, type, count: fields.values.length, values: Array.from(fields.values) };
      }
      if (keys !== "lower,type,upper" || typeof fields.lower !== "number" || typeof fields.upper !== "number" || !Number.isFinite(fields.lower) || !Number.isFinite(fields.upper)) {
        throw bad(`Parameter ${name} needs finite scalar lower < upper.`);
      }
      return { name, type, lower: fields.lower, upper: fields.upper };
    });
    let flat;
    try {
      flat = xengine().sampleParameters(JSON.stringify(descriptors.map(({ values, ...d }) => d)), count, seed);
    } catch (error) {
      throw selectionEngineError(error, "INVALID_OPTION");
    }
    return Array.from({ length: count }, (_, row) => {
      const settings = {};
      descriptors.forEach((d, k) => {
        const v = flat[k * count + row];
        settings[d.name] = d.type === "categorical" ? plainCopy(d.values[v]) : v;
      });
      return settings;
    });
  };
  return viaExtras(run, this, args);
}

const RANDOM_SEARCH_OPTIONS = [...GRID_SEARCH_OPTIONS.filter((k) => k !== "seed"), "numCandidates", "seed", "splitSeed"];

/**
 * Port of patworks.modelSelection.randomSearch: `numCandidates` (default
 * min(10, candidates)) settings drawn without replacement from
 * `candidates` (a list, or a grid object as parameterGrid takes) with
 * `seed` (2300), evaluated exactly as gridSearch does (its options; the
 * kfold split seed is `splitSeed` here, since `seed` is the draw's). Adds
 * candidateIndices (0-based in `candidates`), bestOriginalIndex and seed;
 * bestIndex counts within the drawn subset. The draw is on MATLAB's
 * mt19937ar stream but is not MATLAB's randperm(n, k), which this port
 * cannot reproduce: the subset differs from PATworks'.
 */
export function randomSearch(...args) {
  const run = async (factory, candidates, dataset, options = {}) => {
    const o = workflowOptions("randomSearch", options, RANDOM_SEARCH_OPTIONS);
    const list = isPlainObject(candidates) ? parameterGrid(candidates) : candidates;
    if (!Array.isArray(list) || !list.length) throw workflowError("patworks:modelSelection:InvalidGrid", "candidates must be a nonempty list of settings or a grid object.");
    const k = o.numCandidates ?? Math.min(10, list.length);
    wholeNumber(k, "numCandidates", 1, 1e9);
    if (k > list.length) throw selectionError("patworks:modelSelection:InvalidCandidateCount", "numCandidates exceeds the finite candidate list.");
    const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
    let drawn;
    try {
      drawn = Array.from(xengine().randomSearchIndices(list.length, k, seed));
    } catch (error) {
      throw selectionEngineError(error, "INVALID_OPTION");
    }
    const { numCandidates, seed: _drawSeed, splitSeed, ...search } = o;
    if (splitSeed !== undefined) search.seed = splitSeed;
    const result = await gridSearch(factory, drawn.map((i) => list[i]), dataset, search);
    return { ...result, candidateIndices: drawn, bestOriginalIndex: drawn[result.bestIndex], seed };
  };
  return viaExtras(run, this, args);
}

// ---- nextReferenceSample and selectAssayBatch

/**
 * Port of patworks.modelSelection.nextReferenceSample (improved greedy
 * sampling, Wu, Lin and Huang 2019): ranks the unassayed candidates
 * `xPool` (predicted `predictedPool` by the current model) by how far they
 * are from every calibration sample (`xCal`, references `yCal`) in X and in
 * response, and returns the pool rows to assay next. X arguments: a
 * dataset, rows of numbers or { values, rows, cols } (PLS scores, for
 * example); responses: numbers, a dataset (its y) or predictions. options:
 * method ("igs", default: product of the X and response distances to the
 * same calibration sample; "gsx"; "gsy"), calibrationGroups and poolGroups
 * (a specimen ID per row: replicate scans are averaged, the chosen
 * specimen's rows all returned). Returns rows (0-based pool rows), ranking
 * (every specimen, best first: poolUnit, specimenId, scanCount, predicted,
 * score, limitingCalibrationId, predictorDistance, responseDistance),
 * selectedId, topTieCount, method, grouped. Without groups the specimen ids
 * are 0-based rows.
 */
export function nextReferenceSample(...args) {
  const run = async (xCal, yCal, xPool, predictedPool, options = {}) => {
    onlyOptions("nextReferenceSample()", options, ["method", "calibrationGroups", "poolGroups"]);
    const method = oneOf(options.method ?? "igs", "method", ["igs", "gsy", "gsx"]);
    const cal = numericMatrix(xCal, "xCal");
    const pool = numericMatrix(xPool, "xPool");
    if (cal.cols !== pool.cols) throw selectionError("patworks:modelSelection:ReferenceWidth", "Calibration and pool predictors must have the same width.");
    const y = numericVector(yCal, "yCal");
    const predicted = numericVector(predictedPool, "predictedPool");
    const groupsGiven = [options.calibrationGroups, options.poolGroups].map((g) => g !== undefined && g !== null && Array.from(g).length > 0);
    if (groupsGiven[0] !== groupsGiven[1]) throw selectionError("patworks:modelSelection:ReferenceGroups", "Supply specimen IDs for both the calibration and candidate rows.");
    const grouped = groupsGiven[0];
    let calIds = Array.from({ length: cal.rows }, (_, i) => i);
    let poolIds = Array.from({ length: pool.rows }, (_, i) => i);
    let calCodes = new Uint32Array(0);
    let poolCodes = new Uint32Array(0);
    if (grouped) {
      const c = selectionLabelCodes(options.calibrationGroups, cal.rows, "Specimen IDs", "patworks:modelSelection:ReferenceGroups");
      const q = selectionLabelCodes(options.poolGroups, pool.rows, "Specimen IDs", "patworks:modelSelection:ReferenceGroups");
      const textual = (kind) => kind === "string";
      if (textual(c.kind) !== textual(q.kind)) throw selectionError("patworks:modelSelection:ReferenceGroups", "Use numeric IDs or text IDs for both populations.");
      if (q.labels.some((id) => c.labels.includes(id))) throw selectionError("patworks:modelSelection:ReferenceOverlap", "A specimen cannot appear in both calibration and candidate pools.");
      calIds = c.labels;
      poolIds = q.labels;
      calCodes = c.codes;
      poolCodes = q.codes;
    }
    let out;
    try {
      out = JSON.parse(xengine().nextReferenceSample(cal.values, cal.rows, cal.cols, y, pool.values, pool.rows, predicted, method, calCodes, poolCodes));
    } catch (error) {
      throw selectionEngineError(error, "SELECTION_FAILED");
    }
    const ranking = out.ranking.map((r) => ({
      poolUnit: r.poolUnit,
      specimenId: poolIds[r.poolUnit],
      scanCount: r.scanCount,
      predicted: r.predicted,
      score: r.score,
      limitingCalibrationId: calIds[r.limitingCalibration],
      predictorDistance: r.predictorDistance,
      responseDistance: r.responseDistance,
    }));
    return { rows: out.rows, ranking, selectedId: ranking[0]?.specimenId ?? null, topTieCount: out.topTieCount, method, grouped };
  };
  return viaExtras(run, this, args);
}

/**
 * Port of patworks.modelSelection.selectAssayBatch: chooses `batchSize`
 * (4) distinct specimens of the candidate scans `pool` (a dataset, rows of
 * numbers or { values, rows, cols }; `poolIds` one specimen ID per scan,
 * default the pool dataset's groups, else its ids) that are uncertain for
 * the calibration (`calibration`, a dataset with its references) and
 * unlike each other: scans of a specimen are averaged, a Gaussian-process
 * predictive variance (kernel on the spectra centred on the calibration,
 * length scale the median squared distance, `noise` 0.01) measures the
 * uncertainty, the pool is split into batchSize clusters around far-apart
 * seeds, and the most uncertain, most typical specimen of each is chosen.
 * Returns ids (the chosen specimens, as strings, cluster by cluster) and
 * ranking (one row per specimen: id, cluster (0-based), predictiveVariance,
 * silhouette, selected).
 */
export function selectAssayBatch(...args) {
  const run = async (calibration, pool, poolIds, options = {}) => {
    if (isPlainObject(poolIds) && !("length" in poolIds)) {
      options = poolIds;
      poolIds = undefined;
    }
    onlyOptions("selectAssayBatch()", options ?? {}, ["batchSize", "noise"]);
    if (!(calibration instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "selectAssayBatch needs the calibration as a dataset (spectra and references).");
    requireFinite(calibration, { response: true });
    const batchSize = wholeNumber(options.batchSize ?? 4, "batchSize", 1, 1e9);
    const noise = options.noise ?? 0.01;
    if (typeof noise !== "number" || !Number.isFinite(noise) || !(noise > 0)) throw new PatworksError("INVALID_OPTION", `noise must be a positive finite number; got ${shown(noise)}.`);
    const P = numericMatrix(pool, "pool");
    const ids = poolIds ?? (pool instanceof Dataset ? (pool.groups ?? pool.ids) : undefined);
    const list = ids === undefined ? [] : Array.from(ids, (v) => (v === null || v === undefined ? "" : String(v)));
    if (P.cols !== calibration.cols || list.length !== P.rows || list.some((v) => !v)) {
      throw selectionError("patworks:modelSelection:Pool", "Provide compatible spectral widths and a specimen ID for every candidate.");
    }
    const { codes, labels } = selectionLabelCodes(list, P.rows, "poolIds", "patworks:modelSelection:Pool");
    let out;
    try {
      out = JSON.parse(xengine().selectAssayBatch(calibration.X, calibration.rows, calibration.cols, calibration.y, P.values, P.rows, codes, batchSize, noise));
    } catch (error) {
      throw selectionEngineError(error, "SELECTION_FAILED");
    }
    return {
      ids: out.selected.map((c) => labels[c]),
      ranking: out.ranking.map((r, c) => ({ id: labels[c], cluster: r.cluster, predictiveVariance: r.predictiveVariance, silhouette: r.silhouette, selected: r.selected })),
    };
  };
  return viaExtras(run, this, args);
}

// ---- screeningPlan and screenPLS

// Columns of the screening result: stage names may not take them.
const SCREEN_RESERVED = ["modelId", "pipelineId", "recipe", "family", "varSelection", "numComponents", "numVariables", "rmsec", "rmsecv", "ratio", "r2Cal", "r2CV", "biasCV", "sepCV", "syxCV", "slopeCV", "isPareto", "inSweetSpot", "rank", "status", "errorId", "errorMessage", "steps", "properties", "row", "variables"];

function checkStageNames(names) {
  for (const name of names) {
    if (!/^[A-Za-z]\w{0,62}$/.test(name)) throw selectionError("patworks:modelSelection:InvalidStageName", `"${name}" is not a valid stage name (use letters, digits and underscores).`);
    if (SCREEN_RESERVED.some((r) => r.toLowerCase() === name.toLowerCase())) {
      throw selectionError("patworks:modelSelection:ReservedStageName", `"${name}" cannot name a stage: it is a column of the screening result. Choose another name, e.g. "wavelengths" or "selection".`);
    }
  }
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) throw selectionError("patworks:modelSelection:InvalidStageName", "Stage names must be distinct.");
}

/** describeScreeningStep: the label of an option, its kind and whether it is row-wise. */
function describeScreeningStep(step, axis) {
  if (step === null) return { label: "None", kind: "none" };
  const [r] = resolveSteps([step]);
  const op = r.op === "snv" ? "SNV" : r.op;
  const kind = /Selector$/.test(op) ? "selection" : "preprocessing";
  const g4 = (v) => formatG(v, 4);
  let label;
  switch (op) {
    case "SavGol":
      label = `SavGol(W=${r.Window},P=${r.PolyOrder},D=${r.Derivative})`;
      break;
    case "MeanFilter":
    case "MedianFilter":
    case "HampelFilter":
    case "ModifiedSincFilter":
    case "SIMCADerivative":
      label = `${op}(W=${r.Window})`;
      break;
    case "NorrisWilliamsDerivative":
      label = `NorrisWilliams(W=${r.Window},G=${r.GapSize},D=${r.Derivative})`;
      break;
    case "WhittakerFilter":
      label = `Whittaker(${formatE0(r.Lambda)})`;
      break;
    case "AsLS":
      label = `AsLS(${formatE0(r.Lambda)},p=${formatG(r.Asymmetry, 3)})`;
      break;
    case "AirPLS":
    case "ArPLS":
      label = `${op}(${formatE0(r.Lambda)})`;
      break;
    case "EMSC":
      label = `EMSC(Ord=${r.Order})`;
      break;
    case "StandardScaler":
      label = r.WithMean && r.WithStd ? "AutoScale" : r.WithMean ? "MeanCenter" : r.WithStd ? "UnitVar" : "IdentityScale";
      break;
    case "VectorNormalizer":
      label = `VecNorm(L${formatG(r.LNorm, 6)})`;
      break;
    case "PolynomialBaseline":
      label = `PolyBase(Ord=${r.Order})`;
      break;
    case "IndexSelector": {
      // A boolean mask is "IndexSel", as PATworks labels a logical Features
      // (formatShortLabel tests isnumeric).
      const feats = Array.isArray(r.Features) && r.Features.every((v) => typeof v === "number") ? r.Features : [];
      if (feats.length > 1 && feats.every((v, i) => i === 0 || v - feats[i - 1] === 1)) {
        label = axis && Math.max(...feats) < axis.length ? `Interval[${g4(axis[feats[0]])}..${g4(axis[feats[feats.length - 1]])}](${feats.length})` : `Interval[${feats[0]}:${feats[feats.length - 1]}]`;
      } else label = feats.length ? `IndexSel(${feats.length} vars)` : "IndexSel";
      break;
    }
    case "RangeSelector":
      if (Array.isArray(r.Ranges) && r.Ranges.length) label = `Ranges[${r.Ranges.map((pair) => `${g4(Math.min(...pair))}..${g4(Math.max(...pair))}`).join(",")}]`;
      else label = `Range[${r.Start === null || r.Start === undefined ? "first" : g4(r.Start)}..${r.End === null || r.End === undefined ? "end" : g4(r.End)}]`;
      break;
    case "FoldPLSSelector":
      label = r.TopK !== undefined && r.TopK !== null ? `${r.Method.toUpperCase()}(TopK=${r.TopK})` : `${r.Method.toUpperCase()}(>${formatG(r.Threshold, 3)})`;
      break;
    case "IntervalPLSSelector":
      label = r.Strategy === "single" ? `iPLS(W=${r.Width})` : r.Strategy === "forward" ? (r.MaxIntervals === null || r.MaxIntervals === undefined ? `fwd-iPLS(W=${r.Width})` : `fwd-iPLS(W=${r.Width},max=${r.MaxIntervals})`) : `bwd-iPLS(W=${r.Width},min=${r.MinIntervals})`;
      break;
    case "CovSelSelector":
      label = `CovSel(${r.TopK})`;
      break;
    default:
      label = op;
  }
  return { label, kind, resolved: JSON.stringify(r) };
}

/** A stage's options: nested lists (stepGrid output) flattened, null or "none" for skip. */
function flattenStage(stage, name) {
  // As flattenStage.m: an empty stage is "skip"; one that flattens to nothing is an error.
  if (stage === null || stage === undefined || (Array.isArray(stage) && !stage.length)) return [null];
  const items = Array.isArray(stage) ? stage.flatMap((item) => (Array.isArray(item) ? item : [item])) : [stage];
  if (!items.length) throw selectionError("patworks:modelSelection:EmptyStage", `Stage "${name}" holds no step candidates.`);
  return items.map((item) => {
    if (item === null || (typeof item === "string" && item.toLowerCase() === "none")) return null;
    if (item instanceof FittedPipeline || item instanceof Pipeline) {
      throw selectionError(item instanceof FittedPipeline ? "patworks:modelSelection:FittedTemplate" : "patworks:modelSelection:InvalidScreeningStep", "Every screening stage option must be an unfitted step (pw.snv(), pw.savgol({...}), a selector), not a pipeline.");
    }
    if (!isPlainObject(item) || typeof item.op !== "string") throw selectionError("patworks:modelSelection:InvalidScreeningStep", "Stage entries must be steps (pw.snv(), pw.savgol({...}), selectors), null, or stepGrid lists.");
    if (isAnyModel(item)) throw selectionError("patworks:modelSelection:InvalidScreeningStep", "Stage entries are preprocessing steps or selectors; screenPLS adds the PLS model.");
    // The screen's engine chains carry no nuisance spectra and no row groups:
    // EPO and GLSW, and selectors drawing by groupField, are refused here
    // (OSC, OPLSFilter, DirectOrthogonalization, the other selectors and the
    // smoothers are refitted in every training fold of the screen).
    const op = String(item.op).replace(/^patworks\.(preprocessing|featureSelection)\./, "");
    if (/^(EPO|GLSW)$/i.test(op)) {
      throw new PatworksError("UNSUPPORTED_PIPELINE", `${op} is not available in screenPLS, which passes no nuisance spectra (xExternal, xReference) or groups to its pipelines: cross-validate a pipeline with it through pw.crossValidate.`);
    }
    const groupKey = Object.keys(item).find((k) => k.toLowerCase() === "groupfield");
    if (isSelectorStep(item) && groupKey && item[groupKey]) {
      throw new PatworksError("UNSUPPORTED_PIPELINE", `${op} with groupField is not available in screenPLS, which passes no groups to its pipelines: leave groupField out there, or tune it with pw.gridSearch.`);
    }
    return item;
  });
}

const PLAN_OPTIONS = ["exclude", "labels", "mode", "maxPipelines", "numPipelines", "seed", "axis"];

/**
 * Port of patworks.modelSelection.screeningPlan: expands `stages` (an
 * object with one list of candidate steps per stage, in the order the steps
 * are applied, null for "skip this stage"; or a list of such lists, named
 * stage1, stage2, ...) into one row per pipeline, the first stage varying
 * fastest. Rows: { <stage>: label, ..., recipe, steps: { <stage>: step or
 * null } }. Edit the list (filter rows, concatenate plans, add your own
 * columns) and pass it to screenPLS. options:
 *   exclude       (labels, steps) => true for combinations to leave out
 *   labels        { <stage>: [one name per option] } (default: generated,
 *                 "SavGol(W=11,P=2,D=1)", "SNV", "None")
 *   axis          axis values to label intervals (a dataset's axis)
 *   mode          "grid" (default) or "random" (numPipelines distinct rows)
 *   maxPipelines  "grid": refuse more rows (default 250000)
 *   numPipelines  "random": rows to draw (default 500)
 *   seed          "random": seed of the draw (2300)
 * Options that are the same step are listed once; different steps with the
 * same generated label get " #2", " #3", .... Mode "random" draws on the
 * port's mt19937ar stream, not PATworks' mrg32k3a: the rows differ, and
 * more than 1e6 combinations are refused (GRID_TOO_LARGE).
 */
export function screeningPlan(stages, options = {}) {
  requireEngine();
  const o = workflowOptions("screeningPlan", options, PLAN_OPTIONS);
  return buildPlan(stages, o);
}

function buildPlan(stages, o) {
  let names;
  let raw;
  if (Array.isArray(stages)) {
    if (!stages.length) throw selectionError("patworks:modelSelection:InvalidStages", "Supply at least one stage.");
    raw = stages;
    names = stages.map((_, k) => `stage${k + 1}`);
  } else if (isPlainObject(stages)) {
    names = Object.keys(stages);
    raw = names.map((n) => stages[n]);
    if (!names.length) throw selectionError("patworks:modelSelection:InvalidStages", "Supply at least one stage.");
  } else {
    throw selectionError("patworks:modelSelection:InvalidStages", "Supply the stages as an object with one list per stage, or a list of stages.");
  }
  checkStageNames(names);
  const exclude = o.exclude ?? null;
  if (exclude !== null && typeof exclude !== "function") throw selectionError("patworks:modelSelection:InvalidExclude", "exclude must be a function (labels, steps) => boolean.");
  let userLabels = {};
  if (o.labels !== undefined && o.labels !== null) {
    if (Array.isArray(o.labels) && o.labels.length === names.length) names.forEach((n, k) => (userLabels[n] = o.labels[k]));
    else if (isPlainObject(o.labels)) {
      for (const key of Object.keys(o.labels)) {
        if (!names.includes(key)) throw selectionError("patworks:modelSelection:InvalidLabels", `labels names no stage "${key}"; the stages are ${names.join(", ")}.`);
      }
      userLabels = o.labels;
    } else throw selectionError("patworks:modelSelection:InvalidLabels", "labels must be an object with one list per stage, or a list with one entry per stage.");
  }
  const axis = o.axis ? Array.from(o.axis) : null;
  const optionSets = [];
  const labelSets = [];
  const kindSets = [];
  names.forEach((name, s) => {
    const opts = flattenStage(raw[s], name);
    const described = opts.map((step) => describeScreeningStep(step, axis));
    const given = userLabels[name];
    let labels;
    if (given === undefined || given === null) labels = described.map((d) => d.label);
    else {
      labels = Array.from(given, String);
      if (labels.length !== opts.length) throw selectionError("patworks:modelSelection:LabelCount", `Stage "${name}" has ${opts.length} options but ${labels.length} labels.`);
      if (labels.some((l) => !l)) throw selectionError("patworks:modelSelection:InvalidLabels", `Labels of stage "${name}" must be nonempty text.`);
    }
    const kept = [];
    const keptLabels = [];
    const keptBase = [];
    const keptKinds = [];
    const keptKeys = [];
    opts.forEach((step, j) => {
      const base = labels[j];
      const same = keptBase.flatMap((b, i) => (b === base ? [i] : []));
      const key = described[j].resolved ?? "null";
      if (same.some((i) => keptKeys[i] === key)) return;
      let label = base;
      if (same.length) {
        if (given !== undefined && given !== null) throw selectionError("patworks:modelSelection:DuplicateLabel", `Stage "${name}" names two different options "${base}".`);
        let index = 2;
        label = `${base} #${index}`;
        while (keptLabels.includes(label)) label = `${base} #${++index}`;
      }
      kept.push(step);
      keptLabels.push(label);
      keptBase.push(base);
      keptKinds.push(described[j].kind);
      keptKeys.push(key);
    });
    optionSets.push(kept);
    labelSets.push(keptLabels);
    kindSets.push(keptKinds);
  });
  const sizes = optionSets.map((set) => set.length);
  const total = sizes.reduce((t, s) => t * s, 1);
  const mode = oneOf(o.mode ?? "grid", "mode", ["grid", "random"]);
  const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
  const maxPipelines = o.maxPipelines === undefined ? 250000 : wholeNumber(o.maxPipelines, "maxPipelines", 1, 1e9);
  const limit = mode === "grid" ? (exclude ? Math.max(maxPipelines, 5e6) : maxPipelines) : 1e6;
  if (total > limit) {
    throw selectionError(
      "patworks:modelSelection:MaxPipelinesExceeded",
      mode === "grid"
        ? `The stages define ${total} pipelines, more than maxPipelines (${maxPipelines}). Narrow the stages, leave combinations out with exclude, or use mode "random".`
        : `The stages define ${total} pipelines; random plans here draw from at most 1e6 combinations. Narrow the stages.`,
    );
  }
  // Grid order: the first stage fastest (ndgrid).
  let choices = [];
  for (let r = 0; r < total; r++) {
    let rest = r;
    choices.push(sizes.map((size) => {
      const c = rest % size;
      rest = Math.floor(rest / size);
      return c;
    }));
  }
  if (exclude) {
    choices = choices.filter((choice) => {
      const labels = {};
      const steps = {};
      names.forEach((n, s) => {
        labels[n] = labelSets[s][choice[s]];
        steps[n] = optionSets[s][choice[s]];
      });
      const tf = exclude(labels, steps);
      if (typeof tf !== "boolean" && typeof tf !== "number") throw selectionError("patworks:modelSelection:InvalidExclude", "exclude must return true or false.");
      return !tf;
    });
  }
  if (mode === "grid" && choices.length > maxPipelines) {
    throw selectionError("patworks:modelSelection:MaxPipelinesExceeded", `The plan has ${choices.length} pipelines, more than maxPipelines (${maxPipelines}). Narrow the stages, leave combinations out with exclude, or use mode "random".`);
  }
  if (mode === "random") {
    const k = o.numPipelines ?? o.maxPipelines ?? 500;
    wholeNumber(k, "numPipelines", 1, 1e9);
    if (k < choices.length) {
      const drawn = Array.from(xengineIfLoaded().randomSearchIndices(choices.length, k, seed)).sort((a, b) => a - b);
      choices = drawn.map((i) => choices[i]);
    }
  }
  if (!choices.length) throw selectionError("patworks:modelSelection:EmptyPlan", "exclude left no pipeline to screen.");
  const plan = choices.map((choice) => {
    const row = {};
    const steps = {};
    const used = [];
    names.forEach((n, s) => {
      row[n] = labelSets[s][choice[s]];
      steps[n] = optionSets[s][choice[s]];
      if (kindSets[s][choice[s]] !== "none") used.push(row[n]);
    });
    row.recipe = used.length ? used.join(" -> ") : "Raw";
    row.steps = steps;
    return row;
  });
  Object.defineProperty(plan, "stageLabels", { value: Object.fromEntries(names.map((n, s) => [n, labelSets[s].slice()])) });
  Object.defineProperty(plan, "totalCombinations", { value: total });
  return plan;
}

/** The extras module for screeningPlan's random draw (screeningPlan itself is synchronous). */
function xengineIfLoaded() {
  if (!extraModule) throw new PatworksError("EXTRAS_NOT_LOADED", 'screeningPlan with mode "random" draws with the extras module: await pw.loadExtras() first, or give screenPLS mode "random".');
  return xengine();
}

/** Load the extras module now (every asynchronous function loads it on first use). */
export async function loadExtras() {
  await extras();
}

const SCREEN_OPTIONS = [...SPLIT_KEYS.filter((k) => k !== "seed"), "splitSeed", "exclude", "labels", "choose", "rmsecvTolerance", "maxRatio", "topK", "mode", "maxPipelines", "numPipelines", "seed", "modelOptions", "refit", "errorAction", "weights", "onProgress"];

/** Whether `stages` is a plan (rows from screeningPlan). */
const isPlan = (stages) => Array.isArray(stages) && stages.length > 0 && stages.every((row) => isPlainObject(row) && isPlainObject(row.steps) && typeof row.recipe === "string");

/**
 * Port of patworks.modelSelection.screenPLS: builds every pipeline that
 * takes one option from each stage (or the rows of a screeningPlan), adds
 * PLS with each count in `components`, cross-validates them all on the
 * same folds and ranks them by RMSECV and overfit ratio (RMSECV / RMSEC).
 *   const stages = { scatter: [null, pw.snv()], derivative: [null, pw.stepGrid(pw.savgol, { window: [7, 11, 15], polyOrder: 2, derivative: [1, 2] })] };
 *   const screen = await pw.screenPLS(stages, [1, 2, 3, 4, 5, 6], cal);
 * options (PATworks' names in camelCase):
 *   method, folds, blockSize, splitSeed  the folds (default 5 venetian)
 *   exclude, labels       as screeningPlan (stages only)
 *   choose                "fewest-components" (default: fewest LVs, then
 *                         lowest RMSECV) or "lowest-rmsecv"
 *   rmsecvTolerance       sweet spot: RMSECV at most (1 + T) times the
 *                         lowest (a fraction, default 0.05), or "1se"
 *   maxRatio              sweet spot: RMSECV / RMSEC at most this (1.25)
 *   topK                  ranked models kept in elitePool, plus the Pareto
 *                         models (25)
 *   mode, maxPipelines, numPipelines, seed  as screeningPlan
 *   modelOptions          { scale } of the PLS (default unscaled)
 *   refit                 fit the rank-1 pipeline on all rows (true)
 *   errorAction           "record" (default) or "error" (stop at the first
 *                         failing pipeline and throw its error)
 *   weights               one nonnegative weight per row (the statistics)
 *   onProgress            ({ stage: "pipeline", done, total })
 * Returns models (one row per pipeline and count: modelId, pipelineId, the
 * stage labels, plan columns, recipe, family, varSelection, numComponents,
 * numVariables, rmsec, rmsecv, ratio, r2Cal, r2CV, biasCV, sepCV, syxCV,
 * slopeCV, isPareto, inSweetSpot, rank, status, errorId, errorMessage),
 * bestModelId, minRmsecvModelId, bestEstimator, elitePool, thresholds,
 * plan, stageNames, stageLabels, summary, bestScore, bestNumComponents and
 * the split. Steps that learn from the data (MSC, scaling, selectors) are
 * fitted in each training fold; leading row-wise steps once.
 */
export function screenPLS(...args) {
  const run = async (stages, components, dataset, options = {}) => {
    const o = workflowOptions("screenPLS", options, SCREEN_OPTIONS);
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "screenPLS needs a dataset.");
    const counts = countList("screenPLS", components);
    if (new Set(counts).size !== counts.length) throw selectionError("patworks:modelSelection:DuplicateComponents", "Component counts must be distinct.");
    const choose = oneOf(o.choose ?? "fewest-components", "choose", ["fewest-components", "lowest-rmsecv"]);
    const tolerance = o.rmsecvTolerance ?? 0.05;
    const oneSE = typeof tolerance === "string" && tolerance.toLowerCase() === "1se";
    if (!oneSE && !(typeof tolerance === "number" && Number.isFinite(tolerance) && tolerance >= 0)) {
      throw selectionError("patworks:modelSelection:InvalidRMSECVTolerance", 'rmsecvTolerance must be a nonnegative fraction (e.g. 0.05) or "1se".');
    }
    const maxRatio = o.maxRatio ?? 1.25;
    if (typeof maxRatio !== "number" || !Number.isFinite(maxRatio) || !(maxRatio > 0)) throw new PatworksError("INVALID_OPTION", `maxRatio must be a positive number; got ${shown(maxRatio)}.`);
    const topK = wholeNumber(o.topK ?? 25, "topK", 1, 1e9);
    const errorAction = oneOf(o.errorAction ?? "record", "errorAction", ["record", "error"]);
    const refit = o.refit ?? true;
    if (typeof refit !== "boolean") throw new PatworksError("INVALID_OPTION", `refit must be true or false; got ${shown(refit)}.`);
    const modelOptions = o.modelOptions ?? {};
    if (!isPlainObject(modelOptions)) throw new PatworksError("INVALID_OPTION", "modelOptions must be an object, e.g. { scale: true }.");
    if (Object.keys(modelOptions).some((k) => /^(numComponents|components)$/i.test(k))) {
      throw selectionError("patworks:modelSelection:PathModelOptions", "Give the LV counts in components, not modelOptions.");
    }
    onlyOptions("modelOptions of screenPLS", modelOptions, ["scale"], ["scale"]);
    const scale = modelOptions.scale ?? false;
    const onProgress = callback(o.onProgress, "onProgress");
    requireFinite(dataset, { response: true });
    const weights = rowWeights(o.weights, dataset.rows);
    const mode = oneOf(o.mode ?? "grid", "mode", ["grid", "random"]);
    const seed = wholeNumber(o.seed ?? 2300, "seed", 0, 4294967295);
    const axis = Array.from(dataset.axis);

    // The plan: given, or built from the stages.
    let plan;
    let totalCombinations;
    if (isPlan(stages)) {
      if (o.exclude !== undefined || o.labels !== undefined) throw selectionError("patworks:modelSelection:PlanOptions", "Give exclude and labels to screeningPlan, or delete plan rows directly.");
      plan = stages;
      totalCombinations = plan.length;
      if (mode === "random") {
        const k = o.numPipelines ?? o.maxPipelines ?? 500;
        wholeNumber(k, "numPipelines", 1, 1e9);
        if (k < plan.length) {
          const drawn = Array.from(xengine().randomSearchIndices(plan.length, k, seed)).sort((a, b) => a - b);
          plan = Object.assign(drawn.map((i) => stages[i]), {});
          Object.defineProperty(plan, "stageLabels", { value: stages.stageLabels });
        }
      } else {
        const maxPipes = o.maxPipelines ?? 250000;
        if (plan.length > maxPipes) throw selectionError("patworks:modelSelection:MaxPipelinesExceeded", `The plan has ${plan.length} pipelines, more than maxPipelines (${maxPipes}).`);
      }
    } else {
      plan = buildPlan(stages, { exclude: o.exclude, labels: o.labels, mode, maxPipelines: o.maxPipelines, numPipelines: o.numPipelines, seed, axis });
      totalCombinations = plan.totalCombinations;
    }

    // Pool the options of every stage (compileScreeningTree's poolPlanOptions).
    const stageNames = Object.keys(plan[0].steps);
    checkStageNames(stageNames);
    const order = plan.map((row, p) => {
      const fields = Object.keys(row.steps);
      if (fields.length !== stageNames.length || !fields.every((f) => stageNames.includes(f))) {
        throw selectionError("patworks:modelSelection:PlanStages", `Row ${p} of the plan has stages ${fields.join(", ")}; row 0 has ${stageNames.join(", ")}.`);
      }
      return fields;
    });
    const stageLabels = {};
    for (const name of stageNames) {
      const seen = new Map();
      plan.forEach((row, p) => {
        const label = row[name] === undefined ? null : String(row[name]);
        if (label === null) throw selectionError("patworks:modelSelection:InvalidPlan", `Row ${p} of the plan has no label for stage ${name}.`);
        const step = row.steps[name] ?? null;
        const key = step === null ? "null" : JSON.stringify(resolveSteps([step]));
        if (!seen.has(label)) seen.set(label, { key, row: p });
        else if (seen.get(label).key !== key) {
          throw selectionError("patworks:modelSelection:AmbiguousPlanLabel", `Stage ${name} uses the label "${label}" for two different steps (rows ${seen.get(label).row} and ${p}). Give them distinct labels in screeningPlan.`);
        }
      });
      const known = plan.stageLabels?.[name];
      stageLabels[name] = known ? known.filter((l) => seen.has(l)).concat([...seen.keys()].filter((l) => !known.includes(l))) : [...seen.keys()];
    }
    const userColumns = Object.keys(plan[0]).filter((k) => !stageNames.includes(k) && k !== "recipe" && k !== "steps");
    for (const name of userColumns) {
      if (SCREEN_RESERVED.includes(name)) throw selectionError("patworks:modelSelection:ReservedStageName", `The plan column "${name}" is also a column of the screening result; rename it.`);
    }

    // Each row's active steps in its stage order, recipe, family, selection.
    const pipes = plan.map((row, p) => {
      const active = [];
      const tokens = [];
      const prep = [];
      const sel = [];
      for (const name of order[p]) {
        const step = row.steps[name] ?? null;
        if (step === null) continue;
        const { kind } = describeScreeningStep(step, axis);
        active.push(step);
        tokens.push(String(row[name]));
        (kind === "selection" ? sel : prep).push(String(row[name]));
      }
      const strip = (labels) => labels.map((l) => l.replace(/\(.*\)|\[.*\]/g, "")).join("+");
      return {
        steps: active,
        recipe: tokens.length ? tokens.join(" -> ") : "Raw",
        family: prep.length ? strip(prep) : "Raw",
        varSelection: sel.length ? strip(sel) : "FullSpectrum",
      };
    });

    const splitOptions = { method: o.method, folds: o.folds, blockSize: o.blockSize, seed: o.splitSeed };
    const folds = workflowFolds(dataset, splitOptions);
    const nComp = counts.length;
    let screen;
    try {
      screen = new (xengine().ScreenRun)(
        `[${pipes.map((pipe) => engineSteps(pipe.steps)).join(",")}]`,
        dataset.X,
        dataset.y,
        dataset.rows,
        dataset.cols,
        Float64Array.from(dataset.axis),
        folds.foldIds,
        Float64Array.from(counts),
        scale,
        weights ?? new Float64Array(0),
      );
    } catch (error) {
      throw selectionEngineError(error, "SCREEN_FAILED", dataset);
    }
    const outcomes = [];
    const oof = [];
    try {
      while (screen.step()) {
        const k = screen.numEvaluated - 1;
        const outcome = JSON.parse(screen.outcome(k), (key, value) => (value === null && key !== "numVariables" && key !== "support" ? NaN : value));
        outcomes.push(outcome);
        oof.push(counts.map((_, c) => (outcome.counts[c].status === "passed" ? screen.predictions(k, c) : null)));
        await report(onProgress, { stage: "pipeline", done: k + 1, total: pipes.length });
        // errorAction "error": PATworks rethrows the first failure as it
        // happens, so the screen stops at the first pipeline with one, and
        // the error keeps its own type (a preprocessing id its typed code).
        const failure = errorAction === "error" ? outcome.counts.find((r) => r.status === "failed") : undefined;
        if (failure) {
          const e = selectionEngineError(new Error(`${failure.errorMessage} (${failure.errorId})`), "SCREEN_FAILED", dataset);
          throw new PatworksError(e.code, e.message, { ...(e.details ?? {}), id: failure.errorId });
        }
      }
    } finally {
      screen.free();
    }

    const models = [];
    plan.forEach((row, p) => {
      const outcome = outcomes[p];
      counts.forEach((count, c) => {
        const r = outcome.counts[c];
        const passed = r.status === "passed";
        const m = {
          modelId: p * nComp + c,
          pipelineId: p,
          ...Object.fromEntries(stageNames.map((n) => [n, String(row[n])])),
          ...Object.fromEntries(userColumns.map((n) => [n, row[n]])),
          recipe: pipes[p].recipe,
          family: pipes[p].family,
          varSelection: pipes[p].varSelection,
          numComponents: count,
          numVariables: outcome.numVariables ?? NaN,
          rmsec: passed ? r.rmsec : NaN,
          rmsecv: passed ? r.rmsecv : NaN,
          ratio: passed ? (r.ratioInfinite ? Infinity : r.ratio) : NaN,
          r2Cal: passed ? r.r2Cal : NaN,
          r2CV: passed ? r.r2CV : NaN,
          biasCV: passed ? r.biasCV : NaN,
          sepCV: passed ? r.sepCV : NaN,
          syxCV: passed ? r.syxCV : NaN,
          slopeCV: passed ? r.slopeCV : NaN,
          isPareto: false,
          inSweetSpot: false,
          rank: null,
          status: r.status,
          errorId: passed ? "" : r.errorId,
          errorMessage: passed ? "" : r.errorMessage,
        };
        models.push(m);
      });
    });
    let ranking;
    try {
      ranking = JSON.parse(
        xengine().rankScreen(
          JSON.stringify(models.map((m, i) => ({ rmsecv: m.rmsecv, ratio: m.ratio, ratioInfinite: m.ratio === Infinity, components: m.numComponents, passed: m.status === "passed", foldRmse: m.status === "passed" ? outcomes[m.pipelineId].counts[i % nComp].foldRmse : [] }))),
          oneSE ? NaN : tolerance,
          maxRatio,
          choose,
        ),
        (key, value) => (value === null && key !== "rank" ? NaN : value),
      );
    } catch (error) {
      const failure = models[0];
      const e = selectionEngineError(error, "SCREEN_FAILED");
      if (e.details?.id === "patworks:modelSelection:NoSuccessfulCandidates") {
        throw selectionError(e.details.id, `All ${models.length} screened models failed. First failure [${failure.errorId}]: ${failure.errorMessage}`);
      }
      throw e;
    }
    models.forEach((m, i) => {
      m.isPareto = ranking.isPareto[i];
      m.inSweetSpot = ranking.inSweetSpot[i];
      m.rank = ranking.rank[i];
    });
    const best = ranking.best;
    // Elite pool: the topK ranked models, then the Pareto models.
    const ranked = models.filter((m) => m.rank !== null).sort((a, b) => a.rank - b.rank);
    const elite = [...new Set([...ranked.slice(0, topK).map((m) => m.modelId), ...models.filter((m) => m.isPareto).map((m) => m.modelId)])];
    const p = dataset.cols;
    const supportMasks = elite.map((id) => {
      const outcome = outcomes[Math.floor(id / nComp)];
      const mask = new Uint8Array(p);
      if (outcome.support && outcome.support.length) outcome.support.forEach((j) => j < p && (mask[j] = 1));
      else if (outcome.numVariables === p) mask.fill(1);
      return mask;
    });
    const elitePool = {
      modelIds: elite,
      supportMasks,
      outOfFoldPredictions: elite.map((id) => oof[Math.floor(id / nComp)][id % nComp]),
      consensusFrequency: Float64Array.from({ length: p }, (_, j) => supportMasks.reduce((t, mask) => t + mask[j], 0) / supportMasks.length),
      axis: dataset.axis.slice(),
    };
    const bestRow = models[best];
    let bestEstimator = null;
    if (refit) {
      await report(onProgress, { stage: "refit", done: pipes.length, total: pipes.length });
      bestEstimator = await pipeline(...pipes[bestRow.pipelineId].steps, pls({ components: bestRow.numComponents, scale })).fit(dataset);
    }
    const passedCount = models.filter((m) => m.status === "passed").length;
    const sweetCount = models.filter((m) => m.inSweetSpot).length;
    const summary =
      `Screened ${pipes.length} pipelines x ${nComp} LV counts = ${models.length} models (${passedCount} passed). ` +
      `Chosen: model ${best} (${bestRow.recipe}, ${bestRow.numComponents} LVs, RMSECV ${formatG(bestRow.rmsecv, 4)}, ratio ${formatG(bestRow.ratio, 3)}), the sweet-spot ` +
      `model with the ${choose === "lowest-rmsecv" ? "lowest RMSECV" : "fewest LVs"}; ${sweetCount} models are in the sweet spot. The lowest RMSECV ` +
      "of a screen is a selection score and optimistic: estimate the error of the whole screen with nestedValidate or a test set.";
    return {
      models,
      results: models,
      bestModelId: best,
      bestIndex: best,
      minRmsecvModelId: ranking.minRmsecvModel,
      bestScore: bestRow.rmsecv,
      bestNumComponents: bestRow.numComponents,
      bestEstimator,
      elitePool,
      thresholds: {
        maxRatio,
        rmsecvTolerance: ranking.tolerance,
        rule: oneSE ? "1se" : "fraction",
        rmsecvStandardError: ranking.standardError,
        minRmsecv: ranking.minRmsecv,
        rmsecvLimit: ranking.limit,
      },
      scoring: "rmse",
      direction: "minimize",
      choose,
      seed,
      mode,
      components: counts,
      numModels: models.length,
      numPipelines: pipes.length,
      totalGridPipelines: totalCombinations,
      plan,
      stageNames,
      stageLabels,
      summary,
      ...splitRecord(folds),
      warnings: folds.warnings,
    };
  };
  return viaExtras(run, this, args);
}

// ================================================= end of selection workflows

// ============================================================ process monitoring
//
// Ports of patworks.monitoring.BatchMonitor, ResidualControlChart,
// kalmanFilter, kalmanModel and alignMeasurements (Rust: batch_monitor,
// control_chart, kalman, align). Each has a streaming form for data that
// arrive one at a time (monitor.stream(), chart.stream(), kalmanStream()),
// which gives the same numbers as the batch form. Errors are PatworksError
// with PATworks' identifier in details.id.

const MONITORING_CODES = {
  "patworks:monitoring:KalmanDimensions": "INVALID_SHAPE",
  "patworks:monitoring:ChartWidth": "INVALID_SHAPE",
  "patworks:monitoring:AlignValues": "INVALID_SHAPE",
  "patworks:estimator:FeatureMismatch": "INVALID_SHAPE",
  "patworks:monitoring:KalmanCovariance": "INVALID_COVARIANCE",
  "patworks:monitoring:KalmanSingularInnovation": "SINGULAR",
  "patworks:monitoring:KalmanNonFinite": "NON_FINITE",
  "patworks:monitoring:KalmanObservations": "NON_FINITE",
  "patworks:monitoring:Residuals": "NON_FINITE",
  "patworks:monitoring:KalmanTimes": "INVALID_TIME",
  "patworks:monitoring:KalmanTimeOrder": "INVALID_TIME",
  "patworks:monitoring:KalmanInitialTime": "INVALID_TIME",
  "patworks:monitoring:AlignClock": "INVALID_TIME",
  "patworks:monitoring:AlignDuplicateTime": "INVALID_TIME",
  "patworks:monitoring:AlignReversedClock": "INVALID_TIME",
  "patworks:monitoring:KalmanModel": "INVALID_MODEL",
  "patworks:monitoring:ReferenceScale": "INVALID_REFERENCE",
  "patworks:monitoring:Samples": "TOO_FEW_ROWS",
  "patworks:monitoring:Prefix": "INVALID_STEP",
  "patworks:preprocessing:FlatSpectrum": "FLAT_SPECTRUM",
  "patworks:monitoring:UnfittedChart": "NOT_FITTED",
  "patworks:estimator:NotFitted": "NOT_FITTED",
  "patworks:monitoring:AlignID": "INVALID_LABELS",
  "patworks:monitoring:TooManyBins": "INVALID_OPTION",
};

// An engine (or JavaScript-side) error with its PATworks identifier.
function monitoringError(error, fallback = "MONITORING_FAILED") {
  const out = metricsError(error, fallback);
  const id = out.details?.id;
  if (!id) return out;
  const code = MONITORING_CODES[id] ?? (/^patworks:monitoring:Align(Columns|Exposure|Window|Causal|Role)$/.test(id) || /^patworks:monitoring:ChartTarget$/.test(id) || id.startsWith("MATLAB:validators:") ? "INVALID_OPTION" : out.code);
  return new PatworksError(code, out.message, { id });
}

const failWith = (id, message) => monitoringError(new Error(`${message} (${id})`));

function monitoringCall(run) {
  requireEngine();
  try {
    return run();
  } catch (error) {
    throw monitoringError(error);
  }
}

// Options as camelCase names, PATworks' capitalisation accepted; unknown
// names refused.
function monitoringOptions(what, options, allowed) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new PatworksError("INVALID_OPTION", `${what} options must be an object.`);
  }
  const out = {};
  const seen = new Map();
  for (const [key, value] of Object.entries(options)) {
    const name = allowed.find((a) => a.toLowerCase() === key.toLowerCase());
    if (!name) throw new PatworksError("INVALID_OPTION", `${what} has no option "${key}"; it takes ${allowed.join(", ")}.`);
    if (seen.has(name)) throw new PatworksError("INVALID_OPTION", `${what} has the option ${name} twice ("${seen.get(name)}" and "${key}"): names ignore case.`);
    seen.set(name, key);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

const isNumber = (v) => typeof v === "number";
const nanOf = (v) => (v === null || v === undefined ? NaN : v);
const restore = (values) => values.map(nanOf);

// A matrix from a number, a list (a column, or a row with `vector: "row"`)
// or a list of rows: { data (row-major), rows, cols }. null is NaN. A
// malformed value is INVALID_INPUT, or the PATworks error `id`.
function monitorMatrixInput(value, name, { vector = "column", id } = {}) {
  const message = `${name} must be a number, a list of numbers or a list of rows of numbers.`;
  // Not numbers at all: INVALID_INPUT; numbers in a ragged shape: `id`.
  const notNumbers = () => new PatworksError("INVALID_INPUT", message);
  const bad = () => (id ? failWith(id, `${name} must have rows of equal length.`) : notNumbers());
  if (isNumber(value)) return { data: [value], rows: 1, cols: 1 };
  if (ArrayBuffer.isView(value)) value = Array.from(value);
  if (!Array.isArray(value)) throw notNumbers();
  if (value.length === 0) return { data: [], rows: 0, cols: vector === "row" ? 0 : 1 };
  if (value.every((v) => v === null || isNumber(v))) {
    const data = value.map(nanOf);
    return vector === "row" ? { data, rows: 1, cols: data.length } : { data, rows: data.length, cols: 1 };
  }
  if (!value.every((row) => Array.isArray(row) || ArrayBuffer.isView(row))) throw notNumbers();
  const cols = value[0].length;
  const data = [];
  for (const row of value) {
    for (const v of row) {
      if (v !== null && !isNumber(v)) throw notNumbers();
      data.push(nanOf(v));
    }
  }
  if (value.some((row) => row.length !== cols)) throw bad();
  return { data, rows: value.length, cols };
}

// Row-major data as a list of rows.
function rowsOf(data, rows, cols) {
  return Array.from({ length: rows }, (_, i) => Array.from(data.slice(i * cols, (i + 1) * cols)));
}

// Spectra: a Dataset, { X, rows, cols, axis? } or a list of rows.
function spectraInput(input, what) {
  if (Array.isArray(input)) {
    const m = monitorMatrixInput(input, what);
    return { X: Float64Array.from(m.data), rows: m.rows, cols: m.cols, axis: null, ids: null };
  }
  if (!input || !input.X) throw new PatworksError("INVALID_INPUT", `${what} must be a dataset, { X, rows, cols } or a list of rows.`);
  if (!(input.X instanceof Float64Array) && !Array.from(input.X).every((v) => v === null || isNumber(v))) {
    throw new PatworksError("INVALID_INPUT", `${what}: X must hold numbers.`);
  }
  const rows = input.rows;
  const cols = input.cols ?? input.X.length / rows;
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || input.X.length !== rows * cols) {
    throw new PatworksError("INVALID_INPUT", `${what}: X must hold rows x cols values.`);
  }
  return { X: Float64Array.from(input.X, nanOf), rows, cols, axis: input.axis ? Array.from(input.axis) : null, ids: input.ids ?? null };
}

// Spectra must be finite (NaN, null and infinities are NON_FINITE, as for
// every dataset in this API; PATworks: mustBeFinite).
function monitorFiniteSpectra(data, what) {
  const bad = data.X.findIndex((v) => !Number.isFinite(v));
  if (bad >= 0) {
    const row = Math.floor(bad / data.cols);
    const name = data.ids?.[row] ?? `row ${row}`;
    throw new PatworksError("NON_FINITE", `${what} must be finite: ${name} has a missing or infinite value.`, { id: "MATLAB:validators:mustBeFinite" });
  }
}

// A stream's handle, or STALE_HANDLE once it was disposed.
function liveHandle(handle, what) {
  if (!handle) throw new PatworksError("STALE_HANDLE", `This ${what} was disposed.`);
  return handle;
}

// --------------------------------------------------------- BatchMonitor

const BATCH_MONITOR_OPTIONS = ["numComponents", "numBins", "confidence", "pseudoCount", "psiThreshold", "meanShiftThreshold", "limitMethod", "preprocessing"];

/**
 * patworks.monitoring.BatchMonitor: does a new batch of spectra still look
 * like the calibration? `fit(calibration)` learns, from the calibration
 * rows only, an optional preprocessing chain (`preprocessing: [pw.snv(), …]`,
 * refitted in every held-out fit), per-variable means and SDs, a PCA of the
 * standardised data (numComponents, capped at n - 1 and p), histogram bins
 * and empirical Q and T² limits: "crossvalidated" (default) takes the
 * ceil(confidence (n + 1))-th smallest held-out distance (leave-one-out up
 * to 200 rows, else 20 interleaved folds), "resubstitution" the
 * ceil(confidence n)-th in-sample one. `monitor.compare(batch)` gives per
 * spectrum Q, T² and flags, and per variable the population stability
 * index (PSI) and the standardised mean shift, with batch flags;
 * `monitor.stream()` takes new spectra one at a time. Options (defaults):
 * numComponents 3, numBins 10, confidence 0.99, pseudoCount 0.5,
 * psiThreshold 0.2, meanShiftThreshold 3, limitMethod "crossvalidated".
 */
export function batchMonitor(options = {}) {
  const o = monitoringOptions("batchMonitor", options, BATCH_MONITOR_OPTIONS);
  const resolved = { numComponents: 3, numBins: 10, confidence: 0.99, pseudoCount: 0.5, psiThreshold: 0.2, meanShiftThreshold: 3, limitMethod: "crossvalidated", ...o };
  const steps = resolved.preprocessing ?? [];
  if (!Array.isArray(steps) || steps.some((s) => !s?.op || isModel(s))) {
    throw new PatworksError("INVALID_OPTION", "preprocessing must be a list of preprocessing steps (pw.snv(), pw.msc(), …), without a model.");
  }
  refuseOrthogonalSteps(steps, "batchMonitor()");
  refuseSelectorSteps(steps, "batchMonitor()");
  refuseSmootherSteps(steps, "batchMonitor()");
  if (!["crossvalidated", "resubstitution"].includes(resolved.limitMethod)) {
    throw failWith("MATLAB:validators:mustBeMember", `limitMethod must be "crossvalidated" or "resubstitution"; got ${shown(resolved.limitMethod)}.`);
  }
  for (const key of ["numComponents", "numBins", "confidence", "pseudoCount", "psiThreshold", "meanShiftThreshold"]) {
    if (!isNumber(resolved[key])) throw new PatworksError("INVALID_OPTION", `${key} must be a number; got ${shown(resolved[key])}.`);
  }
  const stepsJson = steps.length ? engineSteps(steps) : "[]";
  monitoringCall(() => engine.checkBatchMonitorOptions(stepsJson, resolved.numComponents, resolved.numBins, resolved.confidence, resolved.pseudoCount, resolved.psiThreshold, resolved.meanShiftThreshold));
  const settings = Object.freeze({ ...resolved, preprocessing: steps.slice() });
  return Object.freeze({
    options: settings,
    fit(...args) {
      const run = async function (calibration) {
        const data = spectraInput(calibration, "The calibration spectra");
        monitorFiniteSpectra(data, "The calibration spectra");
        const model = monitoringCall(() =>
          xengine().BatchMonitorModel.fit(stepsJson, data.X, data.rows, data.cols, Float64Array.from(data.axis ?? []), settings.numComponents, settings.numBins, settings.confidence, settings.pseudoCount, settings.psiThreshold, settings.meanShiftThreshold, settings.limitMethod === "resubstitution"),
        );
        return monitoringCall(() => new FittedBatchMonitor(model, settings, data));
      };
      return viaExtras(run, this, args);
    },
  });
}

function batchReport(json, ids) {
  const r = JSON.parse(json);
  const out = {
    samples: r.samples,
    referenceSamples: r.referenceSamples,
    q: Float64Array.from(restore(r.q)),
    t2: Float64Array.from(restore(r.t2)),
    definedT2: r.definedT2,
    qExceeded: r.qExceeded,
    t2Exceeded: r.t2Exceeded,
    qLimit: nanOf(r.qLimit),
    t2Limit: nanOf(r.t2Limit),
    psi: Float64Array.from(restore(r.psi)),
    batchBinCounts: r.batchBinCounts,
    psiFlag: r.psiFlag,
    standardizedMeanShift: Float64Array.from(restore(r.standardizedMeanShift)),
    meanShiftFlag: r.meanShiftFlag,
  };
  if (ids) out.ids = ids.slice(0, r.samples);
  return out;
}

class FittedBatchMonitor {
  constructor(model, options, data) {
    const s = JSON.parse(model.summary());
    this.model = model;
    this.options = options;
    this.qLimit = nanOf(s.qLimit);
    this.t2Limit = nanOf(s.t2Limit);
    this.definedT2 = s.definedT2;
    this.thresholdMethod = s.thresholdMethod;
    this.limitMethod = options.limitMethod;
    this.numComponents = s.numComponents;
    this.numSamples = s.numSamples;
    this.calibrationQ = Float64Array.from(restore(s.calibrationQ));
    this.calibrationT2 = Float64Array.from(restore(s.calibrationT2));
    this.limitQ = Float64Array.from(restore(s.limitQ));
    this.limitT2 = Float64Array.from(restore(s.limitT2));
    this.referenceMean = Float64Array.from(s.referenceMean);
    this.referenceScale = Float64Array.from(s.referenceScale);
    this.binEdges = s.binEdges.map((e) => Float64Array.from([-Infinity, ...e, Infinity]));
    this.referenceBinCounts = s.referenceBinCounts;
    this.explainedVariance = Float64Array.from(restore(s.explainedVariance));
    this.axis = Float64Array.from(s.axis);
    this.inputAxis = data.axis;
    this.inputColumns = data.cols;
    this.warnings = s.warnings;
  }

  #check(data) {
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This batch monitor was disposed.");
    if (data.cols === this.inputColumns && this.inputAxis && data.axis && !sameAxis(data.axis, this.inputAxis)) {
      throw new PatworksError("AXIS_MISMATCH", "These spectra are not on the monitor's axis.");
    }
  }

  /** Q, T² and flags per spectrum, PSI and mean shift per variable, of a new batch. */
  async compare(batch) {
    const data = spectraInput(batch, "The new spectra");
    this.#check(data);
    monitorFiniteSpectra(data, "The new spectra");
    return batchReport(monitoringCall(() => this.model.compare(data.X, data.rows)), data.ids);
  }

  /**
   * New spectra one at a time: push(spectrum, id?) checks the spectrum as
   * compare() does and returns its { index, q, t2, qExceeded, t2Exceeded,
   * alarm }; summary() gives the batch-level part of compare() of the
   * spectra so far (psi, standardizedMeanShift, psiFlag, meanShiftFlag,
   * batchBinCounts, samples, and how many spectra exceeded each limit; PSI
   * and shift NaN before the first). The stream keeps only running sums
   * and bin counts, not the spectra or their distances: memory and the cost
   * of summary() do not grow with the number of spectra.
   */
  stream() {
    this.#check({ cols: this.inputColumns });
    let stream = monitoringCall(() => this.model.stream());
    const limits = { qLimit: this.qLimit, t2Limit: this.t2Limit, definedT2: this.definedT2 };
    return {
      push(spectrum, id) {
        const live = liveHandle(stream, "batch monitor stream");
        if (!ArrayBuffer.isView(spectrum) && !Array.isArray(spectrum)) throw new PatworksError("INVALID_INPUT", "push takes one spectrum: a list of numbers.");
        const m = monitorMatrixInput([spectrum], "The spectrum");
        const data = { X: Float64Array.from(m.data), rows: 1, cols: m.cols, ids: id === undefined ? null : [id] };
        monitorFiniteSpectra(data, "The new spectra");
        const [index, q, t2, qExceeded, t2Exceeded] = monitoringCall(() => live.push(data.X));
        const out = { index, q, t2, qExceeded: Boolean(qExceeded), t2Exceeded: Boolean(t2Exceeded) };
        if (id !== undefined) out.id = id;
        return { ...out, alarm: out.qExceeded || out.t2Exceeded };
      },
      summary() {
        const r = JSON.parse(monitoringCall(() => liveHandle(stream, "batch monitor stream").summary()));
        return {
          samples: r.samples,
          referenceSamples: r.referenceSamples,
          qExceededCount: r.qExceededCount,
          t2ExceededCount: r.t2ExceededCount,
          ...limits,
          psi: Float64Array.from(restore(r.psi)),
          batchBinCounts: r.batchBinCounts,
          psiFlag: r.psiFlag,
          standardizedMeanShift: Float64Array.from(restore(r.standardizedMeanShift)),
          meanShiftFlag: r.meanShiftFlag,
        };
      },
      dispose() {
        stream?.free();
        stream = null;
      },
    };
  }

  dispose() {
    this.model?.free();
    this.model = null;
  }
}

// ------------------------------------------------- ResidualControlChart

const CHART_OPTIONS = ["lambda", "limitMultiplier", "allowance", "decisionInterval"];

/**
 * patworks.monitoring.ResidualControlChart: EWMA and two-sided CUSUM of
 * prediction residuals (prediction minus reference, one column per
 * response, NaN or null for a missing check). `fit(reference, { target })`
 * learns each response's target (the reference mean, or `target`: one
 * number or one per response) and sample SD; `chart.update(residuals)`
 * charts new rows in order and returns the values with `chart` (the chart
 * after them; the original is unchanged, as in PATworks); `chart.stream()`
 * takes one check at a time. Options (defaults): lambda 0.2,
 * limitMultiplier 3, allowance 0.5, decisionInterval 5. Row numbers are
 * 0-based.
 */
export function residualControlChart(options = {}) {
  const o = { lambda: 0.2, limitMultiplier: 3, allowance: 0.5, decisionInterval: 5, ...monitoringOptions("residualControlChart", options, CHART_OPTIONS) };
  for (const key of CHART_OPTIONS) if (!isNumber(o[key])) throw new PatworksError("INVALID_OPTION", `${key} must be a number; got ${shown(o[key])}.`);
  monitoringCall(() => engine.checkChartOptions(o.lambda, o.limitMultiplier, o.allowance, o.decisionInterval));
  const settings = Object.freeze(o);
  return Object.freeze({
    options: settings,
    fit(reference, fitOptions = {}) {
      const { target } = monitoringOptions("fit", fitOptions, ["target"]);
      const r = monitorMatrixInput(reference, "The reference residuals");
      let t = [];
      // An empty target is no target (PATworks: isempty(Target)).
      const given = target !== undefined && target !== null && !(typeof target === "object" && target.length === 0);
      if (given) {
        if (!isNumber(target) && !Array.isArray(target) && !ArrayBuffer.isView(target)) throw new PatworksError("INVALID_OPTION", "target must be a number or one number per response.");
        const list = isNumber(target) ? [target] : Array.from(target);
        if (list.some((v) => !isNumber(v))) throw new PatworksError("INVALID_OPTION", "target must be a number or one number per response.");
        t = list;
      }
      if (r.data.some((v) => !Number.isNaN(v) && !Number.isFinite(v))) throw failWith("patworks:monitoring:Residuals", "Supply a dense matrix of finite residuals or NaNs.");
      const handle = monitoringCall(() => engine.ResidualChart.fit(Float64Array.from(r.data), r.rows, r.cols, Float64Array.from(t), given, o.lambda, o.limitMultiplier, o.allowance, o.decisionInterval));
      return monitoringCall(() => new FittedChart(handle, settings));
    },
    update() {
      throw failWith("patworks:monitoring:UnfittedChart", "Fit a chart to a stable reference period first.");
    },
  });
}

function chartValues(json) {
  const r = JSON.parse(json);
  const grid = (values, f = nanOf) => rowsOf(values.map(f), r.rows, r.responses);
  return {
    row: r.row,
    residual: grid(r.residual),
    available: grid(r.available, Boolean),
    ewma: grid(r.ewma),
    lowerLimit: grid(r.lowerLimit),
    upperLimit: grid(r.upperLimit),
    cusumPositive: grid(r.cusumPositive),
    cusumNegative: grid(r.cusumNegative),
    ewmaAlarm: grid(r.ewmaAlarm, Boolean),
    cusumAlarm: grid(r.cusumAlarm, Boolean),
    validCount: grid(r.validCount, Number),
  };
}

class FittedChart {
  #handle;

  constructor(handle, options) {
    this.#handle = handle;
    this.options = options;
    const s = JSON.parse(handle.state());
    this.target = s.target;
    this.referenceScale = s.referenceScale;
    this.calibrationCount = s.calibrationCount;
    this.validCount = s.validCount;
    this.rowsSeen = s.rowsSeen;
    this.responseCount = handle.responses;
  }

  get responses() {
    liveHandle(this.#handle, "chart");
    return this.responseCount;
  }

  #rows(residuals) {
    const r = monitorMatrixInput(residuals, "The residuals", { vector: this.responseCount > 1 ? "row" : "column" });
    if (r.data.some((v) => !Number.isNaN(v) && !Number.isFinite(v))) throw failWith("patworks:monitoring:Residuals", "Supply a dense matrix of finite residuals or NaNs.");
    if (r.rows * r.cols === 0) throw failWith("MATLAB:validators:mustBeNonempty", "The residuals must not be empty.");
    if (r.cols !== this.responseCount) throw failWith("patworks:monitoring:ChartWidth", "Supply one column per fitted response in its original order.");
    return r;
  }

  /** Chart new rows; returns the chart values and `chart`, the chart after them. */
  update(residuals) {
    const handle = liveHandle(this.#handle, "chart");
    const r = this.#rows(residuals);
    return monitoringCall(() => {
      const next = handle.fork();
      const values = chartValues(next.update(Float64Array.from(r.data), r.rows));
      values.target = this.target;
      values.referenceScale = this.referenceScale;
      values.decisionInterval = this.options.decisionInterval;
      values.chart = new FittedChart(next, this.options);
      return values;
    });
  }

  /**
   * One check at a time: push(residual) (a number, or one per response)
   * returns that row's { row, residual, ewma, lowerLimit, upperLimit,
   * cusumPositive, cusumNegative, ewmaAlarm, cusumAlarm, validCount, alarm }
   * (arrays over responses); `chart` is the chart so far. The stream keeps
   * only the chart's state.
   */
  stream() {
    let handle = monitoringCall(() => liveHandle(this.#handle, "chart").fork());
    const options = this.options;
    const rows = (residual) => this.#rows(Array.isArray(residual) || ArrayBuffer.isView(residual) ? [Array.from(residual)] : [residual]);
    return {
      push(residual) {
        const live = liveHandle(handle, "chart stream");
        const r = rows(residual);
        const v = chartValues(monitoringCall(() => live.update(Float64Array.from(r.data), 1)));
        const row = Object.fromEntries(Object.entries(v).map(([key, value]) => [key, value[0]]));
        row.alarm = row.ewmaAlarm.some(Boolean) || row.cusumAlarm.some(Boolean);
        return row;
      },
      get chart() {
        const live = liveHandle(handle, "chart stream");
        return monitoringCall(() => new FittedChart(live.fork(), options));
      },
      dispose() {
        handle?.free();
        handle = null;
      },
    };
  }

  dispose() {
    this.#handle?.free();
    this.#handle = null;
  }
}

// -------------------------------------------------- kalmanFilter, kalmanModel

/**
 * patworks.monitoring.kalmanModel: F(dt) and Q(dt) of a continuous-time
 * model, the exact discretisation of white noise of spectral density q:
 * "randomWalk" (one state; F = 1, Q = q dt) or "constantVelocity" (level
 * and rate; F = [[1, dt], [0, 1]], Q = q [[dt³/3, dt²/2], [dt²/2, dt]]).
 * Pass { model } (or its F and Q) to kalmanFilter with times.
 */
export function kalmanModel(name, q) {
  if (name !== "randomWalk" && name !== "constantVelocity") throw failWith("MATLAB:validators:mustBeMember", `name must be "randomWalk" or "constantVelocity"; got ${shown(name)}.`);
  if (!isNumber(q) || !Number.isFinite(q) || q < 0) throw failWith("MATLAB:validators:mustBeNonnegative", `q must be a finite nonnegative number; got ${shown(q)}.`);
  const model =
    name === "randomWalk"
      ? { F: () => [[1]], Q: (dt) => [[q * dt]] }
      : { F: (dt) => [[1, dt], [0, 1]], Q: (dt) => [[q * ((dt * dt * dt) / 3), q * ((dt * dt) / 2)], [q * ((dt * dt) / 2), q * dt]] };
  return Object.freeze({ name, q, ...model });
}

const KALMAN_OPTIONS = ["F", "H", "Q", "R", "x0", "P0", "model", "times", "initialTime", "tolerance"];

// Seconds of a time: numbers as they are, Dates by their milliseconds.
function clockOf(values, initial) {
  const all = [...values, initial].filter((v) => v !== undefined);
  const dates = all.map((v) => v instanceof Date);
  if (dates.some(Boolean) && !dates.every(Boolean)) {
    throw failWith("patworks:monitoring:KalmanTimes", "initialTime must use the clock of times (numbers or Dates throughout).");
  }
  if (!dates.length || !dates[0]) {
    if (all.some((v) => v !== null && !isNumber(v))) throw failWith("patworks:monitoring:KalmanTimes", "times must be numbers (seconds) or Dates, one per row.");
    return { dates: false, seconds: (v) => nanOf(v), back: (s) => s };
  }
  const origin = initial instanceof Date ? initial.getTime() : 0;
  return { dates: true, seconds: (v) => (v.getTime() - origin) / 1000, back: (s) => new Date(origin + s * 1000) };
}

function kalmanSetup(Z, options, streaming) {
  const o = monitoringOptions("kalmanFilter", options, KALMAN_OPTIONS);
  let { F, Q } = o;
  if (o.model) {
    if (F !== undefined || Q !== undefined) throw new PatworksError("INVALID_OPTION", "Give model or F and Q, not both.");
    ({ F, Q } = o.model);
  }
  for (const [name, value] of [["H", o.H], ["R", o.R], ["x0", o.x0], ["P0", o.P0], ["F", F], ["Q", Q]]) {
    if (value === undefined) throw new PatworksError("INVALID_OPTION", `kalmanFilter needs ${name}${name === "F" || name === "Q" ? " (or model)" : ""}.`);
  }
  const kind = (value, name) => {
    if (typeof value === "function") return { kind: 1, data: [], rows: 0, cols: 0, fn: value };
    if (!(isNumber(value) || Array.isArray(value) || ArrayBuffer.isView(value))) throw failWith("patworks:monitoring:KalmanModel", `${name} must be a numeric matrix or a function of the interval dt.`);
    return { kind: 0, ...monitorMatrixInput(value, name, { id: dims }) };
  };
  const dims = "patworks:monitoring:KalmanDimensions";
  const f = kind(F, "F");
  const q = kind(Q, "Q");
  const h = monitorMatrixInput(o.H, "H", { vector: "row", id: dims });
  const r = monitorMatrixInput(o.R, "R", { id: dims });
  const x0 = monitorMatrixInput(o.x0, "x0", { id: dims }).data;
  const p0 = monitorMatrixInput(o.P0, "P0", { id: dims });
  // Z: rows of one value per channel; a flat list is one channel's rows
  // (one row of several channels when H has several rows).
  const empty = streaming || ((Array.isArray(Z) || ArrayBuffer.isView(Z)) && Z.length === 0);
  const z = empty ? { data: [], rows: 0, cols: h.rows } : monitorMatrixInput(Z, "Z", { vector: h.rows > 1 ? "row" : "column", id: dims });
  if (streaming && o.times !== undefined) throw new PatworksError("INVALID_OPTION", "kalmanStream takes each row's time in push(z, time), not times.");
  const hasInitial = o.initialTime !== undefined;
  // A stream with an initial time is timed: each push brings its time.
  const timed = streaming ? hasInitial : o.times !== undefined;
  const times = timed && !streaming ? (Array.isArray(o.times) || ArrayBuffer.isView(o.times) ? Array.from(o.times) : null) : [];
  if (times === null) throw failWith("patworks:monitoring:KalmanTimes", "times must be a list with one time per row of Z.");
  if (hasInitial && (Array.isArray(o.initialTime) || ArrayBuffer.isView(o.initialTime))) throw failWith("patworks:monitoring:KalmanInitialTime", "initialTime must be a single time (the time of x0 and P0).");
  const clock = clockOf(times, o.initialTime);
  const tolerance = o.tolerance ?? 1e-10;
  if (!isNumber(tolerance)) throw new PatworksError("INVALID_OPTION", "tolerance must be a number.");
  const runner = monitoringCall(() =>
    engine.KalmanRunner.prepare(Float64Array.from(z.data), z.rows, z.cols, Float64Array.from(f.data), f.rows, f.cols, f.kind, Float64Array.from(h.data), h.rows, h.cols, Float64Array.from(q.data), q.rows, q.cols, q.kind, Float64Array.from(r.data), r.rows, r.cols, Float64Array.from(x0), Float64Array.from(p0.data), p0.rows, p0.cols, Float64Array.from(times.map(clock.seconds)), timed, hasInitial ? clock.seconds(o.initialTime) : NaN, hasInitial, tolerance),
  );
  return { runner, f, q, z, times, timed, clock, n: x0.length, m: h.rows, initialTime: o.initialTime };
}

// F(dt) or Q(dt) of a JavaScript function, as a flat matrix for the engine.
function modelValue(fn, name, k, dt) {
  let value;
  try {
    value = fn(dt);
  } catch (error) {
    throw failWith("patworks:monitoring:KalmanModel", `${name}(dt) at step ${k + 1} (dt = ${dt} s) failed: ${error?.message ?? error}`);
  }
  try {
    return monitorMatrixInput(value, `${name}(dt)`, { vector: "row" });
  } catch {
    throw failWith("patworks:monitoring:KalmanModel", `${name}(dt) at step ${k + 1} (dt = ${dt} s) must return a real, finite matrix (a number or rows of numbers).`);
  }
}

function kalmanStep(setup, zRow, k, dt, time) {
  const { runner, f, q, n, m } = setup;
  const fm = f.kind ? modelValue(f.fn, "F", k, dt) : { data: [], rows: 0, cols: 0 };
  const qm = q.kind ? modelValue(q.fn, "Q", k, dt) : { data: [], rows: 0, cols: 0 };
  const out = monitoringCall(() => runner.step(Float64Array.from(zRow), dt, Float64Array.from(fm.data), fm.rows, fm.cols, Float64Array.from(qm.data), qm.rows, qm.cols, time));
  let at = 0;
  const take = (count) => Array.from(out.subarray(at, (at += count)));
  const priorState = take(n);
  const priorCovariance = rowsOf(take(n * n), n, n);
  const state = take(n);
  const covariance = rowsOf(take(n * n), n, n);
  const innovation = take(m);
  const innovationCovariance = rowsOf(take(m * m), m, m);
  const gain = rowsOf(take(n * m), n, m);
  return { priorState, priorCovariance, state, covariance, innovation, innovationCovariance, gain, updated: out[at] === 1 };
}

function finalStateOf(setup, runner = setup.runner) {
  const { n } = setup;
  const out = monitoringCall(() => ({ state: Array.from(runner.state), covariance: rowsOf(Array.from(runner.covariance), n, n), time: runner.time }));
  if (setup.timed || setup.initialTime !== undefined) out.time = setup.clock.back(out.time);
  else delete out.time;
  return out;
}

/**
 * patworks.monitoring.kalmanFilter: the causal linear Kalman filter of
 * x(k) = F x(k-1) + w, z(k) = H x(k) + v over the rows of Z (one row per
 * step, one column per channel; NaN or null marks a missing value; a row
 * with every value missing only predicts). Options: F, H, Q, R, x0 and P0
 * (numbers or lists of rows; x0, P0 the estimate before the first row);
 * with `times` (one per row: seconds, or Dates) and `initialTime`, F and/or
 * Q are functions of the interval dt in seconds, or give `model:
 * pw.kalmanModel(…)`; tolerance (1e-10) of the covariance checks. Returns
 * priorState, priorCovariance, state, covariance, innovation,
 * innovationCovariance, gain (lists over rows), updated, and finalState
 * ({ state, covariance, time }) to continue with the next rows: the
 * continued run equals one run over all rows.
 */
export async function kalmanFilter(Z, options = {}) {
  const setup = kalmanSetup(Z, options, false);
  try {
    const out = { priorState: [], priorCovariance: [], state: [], covariance: [], innovation: [], innovationCovariance: [], gain: [], updated: [] };
    const { z } = setup;
    for (let k = 0; k < z.rows; k++) {
      const dt = setup.runner.interval(k);
      const step = kalmanStep(setup, z.data.slice(k * z.cols, (k + 1) * z.cols), k, dt, setup.timed ? setup.clock.seconds(setup.times[k]) : NaN);
      for (const key of Object.keys(out)) out[key].push(step[key]);
    }
    out.finalState = finalStateOf(setup);
    return out;
  } finally {
    setup.runner.free();
  }
}

/**
 * The same filter one observation at a time: push(z, time) (z a number or
 * one value per channel; time with initialTime) returns that step as
 * kalmanFilter gives it; finalState is the estimate so far.
 */
export function kalmanStream(options = {}) {
  const setup = kalmanSetup(null, options, true);
  let runner = setup.runner;
  let k = 0;
  return {
    push(z, time) {
      const live = liveHandle(runner, "Kalman stream");
      const row = monitorMatrixInput(z, "z", { vector: "row", id: "patworks:monitoring:KalmanDimensions" }).data;
      if (row.length !== setup.m) throw failWith("patworks:monitoring:KalmanDimensions", `Z must have one column per row of H (${setup.m}); it has ${row.length}.`);
      let dt = NaN;
      let seconds = NaN;
      if (setup.timed) {
        if (time === undefined) throw failWith("patworks:monitoring:KalmanTimes", "Each row needs its time (the filter has an initialTime).");
        if (setup.clock.dates ? !(time instanceof Date) : !isNumber(time)) throw failWith("patworks:monitoring:KalmanTimes", `time must use the clock of initialTime (${setup.clock.dates ? "a Date" : "a number of seconds"}).`);
        seconds = setup.clock.seconds(time);
        dt = monitoringCall(() => live.intervalTo(seconds));
      } else if (time !== undefined) {
        throw failWith("patworks:monitoring:KalmanInitialTime", "A time needs initialTime (the time of x0 and P0).");
      }
      const step = kalmanStep(setup, row, k, dt, seconds);
      // Counted only once the row is accepted: `step` is the row's index in
      // the equivalent kalmanFilter run.
      return { step: k++, ...step };
    },
    get finalState() {
      return finalStateOf(setup, liveHandle(runner, "Kalman stream"));
    },
    dispose() {
      runner?.free();
      runner = null;
    },
  };
}

// ------------------------------------------------------ alignMeasurements

const ALIGN_OPTIONS = ["lag", "timeUnit", "aggregation", "minScans", "minCoverage", "causal", "predictionTimes", "values"];
const ALIGN_RESERVED = ["CorrectedTime", "WindowStart", "WindowEnd", "NumScans", "Coverage", "Adequate", "Status", "Reason", "UsableFrom", "UpdateStatus"];
const UNIT_SECONDS = { seconds: 1, minutes: 60, hours: 3600 };

// A table as named columns: a list of row objects or an object of columns
// (each an array or typed array). Names match PATworks' case-insensitively
// (runId for RunID); two names that differ only in case are refused. An
// empty list of rows is a table of no rows (any column reads as empty);
// `width` is the number of named columns (0: PATworks' table()).
function tableColumns(table, label) {
  const shape = () => failWith("patworks:monitoring:AlignColumns", `The ${label} table must be a list of row objects or an object of columns (arrays).`);
  let columns;
  if (Array.isArray(table)) {
    const names = [];
    for (const row of table) {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw shape();
      for (const key of Object.keys(row)) if (!names.includes(key)) names.push(key);
    }
    columns = Object.fromEntries(names.map((name) => [name, table.map((row) => row[name])]));
  } else if (table && typeof table === "object" && !ArrayBuffer.isView(table)) {
    columns = { ...table };
    const values = Object.values(columns);
    if (values.some((v) => !Array.isArray(v) && !ArrayBuffer.isView(v))) throw shape();
    if (new Set(values.map((v) => v.length)).size > 1) throw failWith("patworks:monitoring:AlignColumns", `Every column of the ${label} table needs one value per row.`);
  } else {
    throw shape();
  }
  const names = Object.keys(columns);
  const lower = names.map((n) => n.toLowerCase());
  const twice = names.find((n, k) => lower.indexOf(n.toLowerCase()) !== k);
  if (twice !== undefined) {
    throw failWith("patworks:monitoring:AlignColumns", `The ${label} table has two columns named ${shown(names[lower.indexOf(twice.toLowerCase())])} and ${shown(twice)}: column names ignore case.`);
  }
  const empty = Array.isArray(table) && table.length === 0;
  const rows = empty ? 0 : Array.isArray(table) ? table.length : (Object.values(columns)[0]?.length ?? 0);
  const find = (name) => names.find((key) => key.toLowerCase() === name.toLowerCase());
  return { columns, rows, width: names.length, empty, find, get: (name) => (find(name) ? Array.from(columns[find(name)]) : empty ? [] : undefined) };
}

function requireColumns(t, names, label) {
  if (t.empty) return;
  const absent = names.filter((name) => !t.find(name));
  if (absent.length) throw failWith("patworks:monitoring:AlignColumns", `The ${label} table is missing column(s): ${absent.join(", ")}.`);
}

// Identifiers as text: strings (not blank) or finite numbers (%.17g).
function identifierList(values, name) {
  if (values.every((v) => typeof v === "string")) return values;
  if (values.every((v) => isNumber(v))) {
    if (values.some((v) => !Number.isFinite(v))) throw failWith("patworks:monitoring:AlignID", `${name} labels must be real and finite.`);
    return values.map((v) => formatG(v, 17));
  }
  throw failWith("patworks:monitoring:AlignID", `${name} must contain one numeric or text label per sample.`);
}

/**
 * patworks.monitoring.alignMeasurements: match samples (offline assays,
 * grab samples) to the scans that represent them. A sample taken at
 * sampleTime matches the sensor time correctedTime = sampleTime - lag; its
 * window is [correctedTime - window/2, correctedTime + window/2) (start
 * included, end excluded), within its own run. `scans` (a list of rows or
 * an object of columns): runId, scanId, scanTime; optional exposureStart and
 * exposureEnd, sequence, excluded. `samples`: runId, sampleId, sampleTime;
 * optional availableTime, role ("calibration" or "evaluation"), value; other
 * columns are kept. Times are numbers (in timeUnit: "seconds", "minutes" or
 * "hours") or Dates throughout; window and lag are numbers in timeUnit.
 * Options (defaults): lag 0, timeUnit "seconds", aggregation "mean" (or
 * "overlap", by exposure overlap), minScans 1, minCoverage 0, causal false
 * (true adds usableFrom, updateStatus and availability; needs
 * availableTime), predictionTimes (with causal: rows of runId and time;
 * default every scan), values (one row per scan: averaged per sample).
 * Returns matched (one row per sample), audit (one row per sample and
 * candidate scan), weights (sparse: [sample, scan, weight] entries, 0-based
 * rows), averaged, availability and settings.
 */
export function alignMeasurements(...args) {
  const run = async (scans, samples, window, options = {}) => {
    requireEngine();
    const o = { lag: 0, timeUnit: "seconds", aggregation: "mean", minScans: 1, minCoverage: 0, causal: false, ...monitoringOptions("alignMeasurements", options, ALIGN_OPTIONS) };
    if (!Object.hasOwn(UNIT_SECONDS, o.timeUnit)) throw failWith("MATLAB:validators:mustBeMember", `timeUnit must be "seconds", "minutes" or "hours"; got ${shown(o.timeUnit)}.`);
    if (!["mean", "overlap"].includes(o.aggregation)) throw failWith("MATLAB:validators:mustBeMember", `aggregation must be "mean" or "overlap"; got ${shown(o.aggregation)}.`);
    if (!isNumber(o.minScans) || !Number.isInteger(o.minScans) || o.minScans < 1) throw failWith("MATLAB:validators:mustBeInteger", `minScans must be a positive whole number; got ${shown(o.minScans)}.`);
    if (!isNumber(o.minCoverage) || !(o.minCoverage >= 0 && o.minCoverage <= 1)) throw failWith("MATLAB:validators:mustBeLessThanOrEqual", `minCoverage must be a number from 0 to 1; got ${shown(o.minCoverage)}.`);
    if (typeof o.causal !== "boolean") throw failWith("MATLAB:validators:mustBeA", "causal must be true or false.");
    const s = tableColumns(scans, "scans");
    const a = tableColumns(samples, "samples");
    requireColumns(s, ["RunID", "ScanID", "ScanTime"], "scans");
    requireColumns(a, ["RunID", "SampleID", "SampleTime"], "samples");
    if (s.rows === 0) throw failWith("patworks:monitoring:AlignClock", "Supply at least one scan.");
    const hasStart = Boolean(s.find("ExposureStart"));
    if (hasStart !== Boolean(s.find("ExposureEnd"))) throw failWith("patworks:monitoring:AlignExposure", "Give both ExposureStart and ExposureEnd, or neither.");
    const hasAvailable = Boolean(a.find("AvailableTime")) || a.empty;
    // A table with no columns (PATworks' default table()) means every scan.
    const hasPredictions = o.predictionTimes !== undefined && o.predictionTimes !== null && tableColumns(o.predictionTimes, "PredictionTimes").width > 0;
    if (hasPredictions && !o.causal) throw failWith("patworks:monitoring:AlignCausal", "PredictionTimes needs Causal=true.");
    const clash = ALIGN_RESERVED.filter((name) => a.find(name));
    if (clash.length) throw failWith("patworks:monitoring:AlignColumns", `The samples table already has output column(s): ${clash.join(", ")}.`);
    // The clock: numbers (in timeUnit) or Dates (seconds from the first scan).
    const scanTimes = s.get("ScanTime");
    const dates = scanTimes[0] instanceof Date;
    if (!dates && !scanTimes.every((t) => t === null || isNumber(t))) throw failWith("patworks:monitoring:AlignClock", "ScanTime must be numbers or Dates.");
    const unit = UNIT_SECONDS[o.timeUnit];
    const origin = dates ? scanTimes[0].getTime() : 0;
    const perUnit = dates ? unit : 1;
    const internal = (values, name) =>
      values.map((t) => {
        if (t === null || t === undefined) return NaN;
        if (dates ? !(t instanceof Date) : !isNumber(t)) throw failWith("patworks:monitoring:AlignClock", `${name} does not use the clock of ScanTime (${dates ? "Dates" : "numbers"}): use numbers or Dates throughout.`);
        return dates ? (t.getTime() - origin) / 1000 : t;
      });
    const back = (v) => (Number.isNaN(v) ? (dates ? null : NaN) : dates ? new Date(origin + v * 1000) : v);
    const span = (value, name, positive) => {
      if (!isNumber(value)) throw failWith("patworks:monitoring:AlignWindow", `${name} must be a real number.`);
      if (!Number.isFinite(value) || (positive && value <= 0)) throw failWith("patworks:monitoring:AlignWindow", positive ? `${name} must be positive and finite.` : `${name} must be finite.`);
      return value * perUnit;
    };
    const lag = span(o.lag, "Lag", false);
    const width = span(window, "The window", true);
    let present = 0;
    const text = {
      scanRun: identifierList(s.get("RunID"), "RunID"),
      scanId: identifierList(s.get("ScanID"), "ScanID"),
      sampleRun: identifierList(a.get("RunID"), "RunID"),
      sampleId: identifierList(a.get("SampleID"), "SampleID"),
    };
    const scanT = internal(scanTimes, "ScanTime");
    let start = [];
    let end = [];
    if (hasStart) {
      present |= 1;
      start = internal(s.get("ExposureStart"), "ExposureStart");
      end = internal(s.get("ExposureEnd"), "ExposureEnd");
    }
    let excluded = [];
    if (s.find("Excluded")) {
      excluded = s.get("Excluded");
      if (!excluded.every((v) => typeof v === "boolean")) throw failWith("patworks:monitoring:AlignColumns", "Excluded must be a logical column.");
      present |= 2;
    }
    let sequence = [];
    if (s.find("Sequence")) {
      sequence = s.get("Sequence");
      if (!sequence.every(isNumber)) throw failWith("patworks:monitoring:AlignID", "Sequence must be a finite numeric column.");
      present |= 4;
    }
    const sampleT = internal(a.get("SampleTime"), "SampleTime");
    let available = [];
    if (hasAvailable) {
      available = internal(a.get("AvailableTime"), "AvailableTime");
      present |= 8;
    }
    if (a.find("Role")) {
      const roles = a.get("Role");
      if (!roles.every((r) => typeof r === "string")) throw failWith("patworks:monitoring:AlignRole", 'Role must be "calibration" or "evaluation" for every sample.');
      text.role = roles;
      present |= 16;
    }
    let sampleValue = [];
    const valueColumn = a.get("Value");
    if (valueColumn && valueColumn.every((v) => v === null || isNumber(v))) {
      sampleValue = valueColumn.map(nanOf);
      present |= 32;
    }
    let predictionTime = [];
    if (hasPredictions) {
      const p = tableColumns(o.predictionTimes, "PredictionTimes");
      requireColumns(p, ["RunID", "Time"], "PredictionTimes");
      text.predictionRun = identifierList(p.get("RunID"), "RunID");
      predictionTime = internal(p.get("Time"), "PredictionTimes.Time");
      present |= 64;
    }
    let values = { data: [], cols: 1 };
    if (o.values !== undefined && o.values !== null) {
      const v = o.values.X ? spectraInput(o.values, "values") : monitorMatrixInput(o.values, "values");
      values = { data: Array.from(v.X ?? v.data), cols: v.cols, rows: v.rows };
      if (values.rows !== s.rows) throw failWith("patworks:monitoring:AlignValues", `Values must have one row per scan (${s.rows} rows).`);
      present |= 128;
    }
    const out = monitoringCall(() =>
      xengine().alignMeasurements(JSON.stringify(text), Float64Array.from(scanT), Float64Array.from(start), Float64Array.from(end), Uint8Array.from(excluded, Number), Float64Array.from(sequence), Float64Array.from(sampleT), Float64Array.from(available), Float64Array.from(sampleValue), Float64Array.from(predictionTime), present, Float64Array.from(values.data), values.cols, lag, width, o.aggregation, o.minScans, o.minCoverage, o.causal),
    );
    let r;
    let averagedData;
    try {
      r = JSON.parse(out.json);
      averagedData = out.averaged;
    } finally {
      out.free();
    }
    const sampleRows = Array.from({ length: a.rows }, (_, i) => Object.fromEntries(Object.keys(a.columns).filter((k) => k !== "__rows").map((k) => [k, a.columns[k][i]])));
    const matched = sampleRows.map((row, i) => {
      const m = {
        ...row,
        correctedTime: back(nanOf(r.correctedTime[i])),
        windowStart: back(nanOf(r.windowStart[i])),
        windowEnd: back(nanOf(r.windowEnd[i])),
        numScans: r.numScans[i],
        coverage: nanOf(r.coverage[i]),
        adequate: r.adequate[i],
        status: r.status[i],
        reason: r.reason[i],
      };
      if (r.usableFrom) {
        m.usableFrom = back(nanOf(r.usableFrom[i]));
        m.updateStatus = r.updateStatus[i];
      }
      return m;
    });
    const scanIds = s.get("ScanID");
    const sampleIds = a.get("SampleID");
    const runs = a.get("RunID");
    const audit = r.audit.map(([i, j, included, weight, overlap, note]) => {
      const row = {
        runId: runs[i],
        sampleId: sampleIds[i],
        scanId: j < 0 ? null : scanIds[j],
        scanRow: j < 0 ? null : j,
        included,
        weight: nanOf(weight),
        overlap: Number.isNaN(nanOf(overlap)) ? NaN : nanOf(overlap) / perUnit,
        scanTime: j < 0 ? back(NaN) : back(scanT[j]),
      };
      if (hasStart) {
        row.exposureStart = j < 0 ? back(NaN) : back(start[j]);
        row.exposureEnd = j < 0 ? back(NaN) : back(end[j]);
      }
      Object.assign(row, {
        sampleTime: back(sampleT[i]),
        correctedTime: back(nanOf(r.correctedTime[i])),
        windowStart: back(nanOf(r.windowStart[i])),
        windowEnd: back(nanOf(r.windowEnd[i])),
        lag: lag / perUnit,
        coverage: nanOf(r.coverage[i]),
        note,
      });
      return row;
    });
    const averaged = present & 128 ? { X: Float64Array.from(averagedData), rows: a.rows, cols: values.cols } : null;
    let availability = null;
    if (r.availability) {
      const runOfScan = s.get("RunID");
      const predictionRuns = hasPredictions ? tableColumns(o.predictionTimes, "PredictionTimes").get("RunID") : null;
      availability = r.availability.map(([, scan, time, ready, pending, latest, latestValue], k) => {
        const row = {
          runId: scan >= 0 ? runOfScan[scan] : predictionRuns[k],
          scanId: scan >= 0 ? scanIds[scan] : null,
          time: back(nanOf(time)),
          numAvailable: ready.length,
          availableSampleIds: ready.map((i) => sampleIds[i]),
          numPending: pending.length,
          pendingSampleIds: pending.map((i) => sampleIds[i]),
          latestSampleId: latest >= 0 ? sampleIds[latest] : null,
        };
        if (present & 32) row.latestValue = nanOf(latestValue);
        return row;
      });
    }
    return {
      matched,
      audit,
      weights: { rows: a.rows, cols: s.rows, entries: r.weights },
      averaged,
      availability,
      settings: {
        lag: lag / perUnit,
        window: width / perUnit,
        timeUnit: o.timeUnit,
        aggregation: o.aggregation,
        minScans: o.minScans,
        minCoverage: o.minCoverage,
        causal: o.causal,
        clock: dates ? "datetime" : "numeric",
        boundary: "[CorrectedTime - Window/2, CorrectedTime + Window/2): start included, end excluded",
      },
    };
  };
  return viaExtras(run, this, args);
}

// ------------------------------------------- OPUS, MRSpectra and tidy tables
// pw.datasets.fromOPUS, fromMRSpectra and fromTable: the readers of
// web/opus.js, web/mrspectra.js and web/table.js (PATworks' readOPUS,
// readMRSpectra and readTable), on the conventions of fromJCAMP and fromSPC.

import { readOpus, LIMITS as OPUS_LIMITS } from "./opus.js";
import { readMrSpectra, LIMITS as MRSPECTRA_LIMITS } from "./mrspectra.js";
import { readTidyTable } from "./table.js";

const OPUS_OPTIONS = [...IMPORT_OPTIONS, "block", "singleChannel"];
const MRSPECTRA_OPTIONS = [...IMPORT_OPTIONS, "missingVariables"];
const TABLE_OPTIONS = ["name", "spectra", "sampleId", "response", "responseUnit", "metadata", "role", "group", "axisName", "axisUnit", "delimiter"];

/** Refuse options that are not an object, unknown keys, and values of the wrong type. */
function checkReaderOptions(method, options, allowed) {
  if (options === null || typeof options !== "object") throw new PatworksError("INVALID_OPTION", "options must be an object.");
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of ${method}; the options are ${allowed.join(", ")}.`);
  }
  checkImportOptions(options);
}

/**
 * A reader's own error as a PatworksError (its code kept). Anything else is
 * a fault of the reader, not of the file: INTERNAL, which the checks count
 * as a failure (they would not notice a crash given a file's error code).
 */
function readerError(error, method) {
  if (error instanceof PatworksError) return error;
  if (error?.code) return new PatworksError(error.code, error.message, error.details);
  return new PatworksError("INTERNAL", `${method} failed on this input (an error of the reader, please report it): ${error?.message ?? String(error)}`);
}

/** The number of UTF-8 bytes of a string (lone surrogates as U+FFFD, three bytes). */
function utf8Length(text) {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * [{ name, label, data, sidecar }] from what a binary reader was given; the
 * total size is checked before any file is decoded. With `sidecars`, every
 * item is { name, bytes, json } and json is text or UTF-8 bytes.
 */
function binaryInputs(method, input, options, limit, sidecars = false) {
  const shape = sidecars ? "{ name, bytes, json }" : "the bytes of a file (ArrayBuffer or Uint8Array), { name, bytes }";
  const refuse = (given) => {
    const what = given === undefined ? "undefined (is the file attached, under that exact name?)" : given === null ? "null" : Array.isArray(given) ? "an empty array" : typeof given === "string" ? "text" : typeof given;
    return new PatworksError("NO_BYTES", `${method} needs ${shape} or an array of these; it was given ${what}.`);
  };
  const list = Array.isArray(input) ? input : [input];
  if (!list.length) throw refuse(input);
  const files = list.map((item) => {
    let name = Array.isArray(input) ? null : (options.name ?? null);
    let data = item;
    let sidecar = null;
    if (isPlainObject(item)) {
      if (item.name !== undefined && (typeof item.name !== "string" || item.name.trim() === "")) throw new PatworksError("INVALID_OPTION", "A file's name must be a non-empty string.");
      name = item.name ?? name;
      data = item.bytes;
      if (sidecars) {
        sidecar = item.json;
        if (typeof sidecar !== "string") {
          const view = sidecar !== undefined && sidecar !== null ? viewOf(sidecar) : null;
          if (!view) {
            throw new PatworksError("NO_METADATA", `${name ?? "A file"}: ${method} needs the JSON sidecar of each binary, as text or bytes ({ name, bytes, json }); it was given ${sidecar === undefined ? "none" : sidecar === null ? "null" : typeof sidecar}.`);
          }
          sidecar = view;
        }
      }
    } else if (sidecars) {
      if (data === undefined || data === null || typeof data === "string" || !viewOf(data)) throw refuse(data);
      throw new PatworksError("NO_METADATA", `${method} needs the JSON sidecar of each binary: give { name, bytes, json }.`);
    }
    if (typeof data === "string") {
      throw new PatworksError("NO_BYTES", `${name ?? "The file"} was given as text; ${method} needs its bytes (a Uint8Array; under Node, readFileSync without an encoding). The script cell hands a binary file over as text only when its bytes happen to be valid UTF-8.`);
    }
    const view = data !== undefined && data !== null ? viewOf(data) : null;
    if (!view) throw refuse(data);
    return { name, data: view, sidecar };
  });
  const total = files.reduce((sum, file) => sum + file.data.byteLength, 0);
  if (total > limit) throw new PatworksError("TOO_LARGE", `The file${files.length > 1 ? "s hold" : " holds"} ${total} bytes${files.length > 1 ? " in all" : ""}; the limit is ${limit}.`);
  if (sidecars) {
    const metadata = files.reduce((sum, file) => sum + (typeof file.sidecar === "string" ? file.sidecar.length : file.sidecar.byteLength), 0);
    if (metadata > limit) throw new PatworksError("TOO_LARGE", `The JSON sidecars hold ${metadata} characters or bytes in all; the limit is ${limit}.`);
  }
  files.forEach((file, f) => (file.label = file.name ?? `file${f + 1}`));
  return files;
}

const sameUnitAxis = (a, b) => sameAxis(a.axis, b.axis) && a.axisUnit === b.axisUnit;

/** AXIS_MISMATCH for a file whose axis differs from the first's. */
const axisMismatch = (part, first) =>
  new PatworksError(
    "AXIS_MISMATCH",
    `${part.label} has a different axis (${describeAxis(part.axis, part.axisUnit)}) from ${first.label} (${describeAxis(first.axis, first.axisUnit)}). Spectra are not resampled: open files measured on one axis together, and the others on their own.`,
    { file: part.label },
  );

Object.assign(datasets, {
  /**
   * Spectra from Bruker OPUS files (.0, .1, ..., .opus): one data block of
   * each file becomes a row. `input` is the bytes of one file, { name,
   * bytes }, or an array of these. options.block names the block ("a"
   * absorbance, "t", "r", "ph", "scsm", "scrf", "igsm", "igrf", "a_2" for
   * the second, ...); by default PATworks' priority picks it (processed
   * spectra first, the last of a family), and it must pick the same name in
   * every file (BLOCK_MISMATCH). options.singleChannel ("any", "sample",
   * "reference") limits the single-channel and interferogram blocks. Ids are
   * the file names. The blocks of each file, its parameters and the
   * acquisition time are in source (files, spectra). See opus.js.
   * options: { name, block, singleChannel, ids, y, responseName,
   *            responseUnit, roles, groups, groupName, axisName, axisUnit }
   */
  fromOPUS(input, options = {}) {
    checkReaderOptions("fromOPUS", options, OPUS_OPTIONS);
    if (options.block !== undefined && typeof options.block !== "string") throw new PatworksError("INVALID_OPTION", 'block must be a block name such as "a", or "" for the automatic choice.');
    if (options.singleChannel !== undefined && !["any", "sample", "reference"].includes(options.singleChannel)) throw new PatworksError("INVALID_OPTION", 'singleChannel must be "any", "sample" or "reference".');
    try {
      const files = binaryInputs("fromOPUS", input, options, OPUS_LIMITS.bytes);
      let cells = OPUS_LIMITS.cells;
      if (files.length > OPUS_LIMITS.rows) throw new PatworksError("TOO_LARGE", `${files.length} files; the limit is ${OPUS_LIMITS.rows} spectra.`);
      const parts = [];
      for (const file of files) {
        const read = readOpus(file.data, { file: file.name, block: options.block ?? "", singleChannel: options.singleChannel ?? "any", cells });
        cells -= read.axis.length;
        const { axis, axisLabel, axisUnit, y, header, ...meta } = read;
        const part = { label: file.label, axis, axisLabel, axisUnit, spectra: [{ y, title: "", meta }], meta: { name: file.name, bytes: file.data.byteLength, ...header } };
        // In PATworks' order: each file against the first, as it is read.
        if (parts.length) {
          if (!sameUnitAxis(part, parts[0])) throw axisMismatch(part, parts[0]);
          if (meta.block !== parts[0].spectra[0].meta.block) {
            throw new PatworksError("BLOCK_MISMATCH", `The automatic choice took the block "${meta.block}" of ${part.label} and "${parts[0].spectra[0].meta.block}" of ${parts[0].label}; name the block to read with { block: "..." }.`, { file: part.label });
          }
        }
        parts.push(part);
      }
      return spectraDataset("opus", parts, { ...options, name: options.name ?? (parts.length > 1 ? `${parts.length} OPUS files` : undefined) });
    } catch (error) {
      throw readerError(error, "fromOPUS");
    }
  },
  /**
   * Spectra from MRSpectra Raman exports: a float32 binary (.mrspectra) and
   * its JSON sidecar, given as { name, bytes, json } (json as text or bytes),
   * or an array of these. Every spectrum of every file becomes a row; its
   * coordinates along the leading dimensions (channel, repetition, ...) are
   * in its source record. Variables that are not finite in some spectrum
   * are dropped (missingVariables "exclude", as PATworks), or refused
   * ("error", NON_FINITE_VARIABLES), or kept ("keep"); their 0-based
   * positions are in source.excludedVariables in every mode, as PATworks'
   * ExcludedVariables. See mrspectra.js.
   * options: { name, missingVariables, ids, y, responseName, responseUnit,
   *            roles, groups, groupName, axisName, axisUnit }
   */
  fromMRSpectra(input, options = {}) {
    checkReaderOptions("fromMRSpectra", options, MRSPECTRA_OPTIONS);
    const missing = options.missingVariables ?? "exclude";
    if (!["exclude", "error", "keep"].includes(missing)) throw new PatworksError("INVALID_OPTION", 'missingVariables must be "exclude", "error" or "keep".');
    try {
      const files = binaryInputs("fromMRSpectra", input, options, MRSPECTRA_LIMITS.bytes, true);
      let cells = MRSPECTRA_LIMITS.cells;
      let rows = MRSPECTRA_LIMITS.rows;
      const parts = [];
      for (const file of files) {
        const json = typeof file.sidecar === "string" ? file.sidecar : new TextDecoder("utf-8").decode(file.sidecar);
        const metadataBytes = typeof file.sidecar === "string" ? (file.sidecar.length > MRSPECTRA_LIMITS.metadata ? file.sidecar.length : utf8Length(file.sidecar)) : file.sidecar.byteLength;
        const read = readMrSpectra(file.data, json, { file: file.name, metadataBytes, cells, rows });
        cells -= read.rows.length * read.axis.length;
        rows -= read.rows.length;
        const stem = file.name === null ? file.label : fileStem(file.name);
        const part = {
          label: file.label,
          axis: read.axis,
          axisLabel: read.axisLabel,
          axisUnit: read.axisUnit,
          spectra: read.rows.map((y, i) => ({
            y,
            title: "",
            meta: {
              rowInFile: i + 1,
              coordinates: read.coordinates[i],
              label: stem + read.dimensions.map((dimension, k) => `_${dimension.label}${matlabNumberLabel(read.coordinates[i][k])}`).join(""),
            },
          })),
          meta: { name: file.name, bytes: file.data.byteLength, metadataBytes, shape: read.shape, dimensions: read.dimensions, axisProvided: read.axisProvided, metadata: read.metadata },
        };
        if (parts.length && !sameUnitAxis(part, parts[0])) throw axisMismatch(part, parts[0]);
        parts.push(part);
      }
      // Variables not finite in some spectrum of some file: PATworks' MissingVariables.
      const p = parts[0].axis.length;
      const bad = new Uint8Array(p);
      for (const part of parts) for (const { y } of part.spectra) for (let k = 0; k < p; k++) if (!Number.isFinite(y[k])) bad[k] = 1;
      const excluded = [];
      bad.forEach((b, k) => b && excluded.push(k));
      if (excluded.length && missing === "error") {
        throw new PatworksError("NON_FINITE_VARIABLES", `${excluded.length} variable${excluded.length > 1 ? "s are" : " is"} not finite in some spectrum (the first at ${parts[0].axis[excluded[0]]}); read with { missingVariables: "exclude" } to drop ${excluded.length > 1 ? "them" : "it"}, or "keep".`, { variables: excluded });
      }
      if (missing === "exclude" && excluded.length) {
        const keep = [];
        bad.forEach((b, k) => !b && keep.push(k));
        if (!keep.length) throw new PatworksError("NO_VARIABLES", "No variable is finite in every spectrum.");
        const pick = (values) => Float64Array.from(keep, (k) => values[k]);
        for (const part of parts) {
          part.axis = pick(part.axis);
          for (const spectrum of part.spectra) spectrum.y = pick(spectrum.y);
        }
      }
      const dataset = spectraDataset("mrspectra", parts, { ...options, name: options.name ?? (parts.length > 1 ? `${parts.length} MRSpectra files` : undefined) });
      // As PATworks' ExcludedVariables: the variables not finite in some spectrum, whatever the mode (with "keep" they stay in X).
      return new Dataset({ ...dataset, source: { ...dataset.source, missingVariables: missing, excludedVariables: excluded } });
    } catch (error) {
      throw readerError(error, "fromMRSpectra");
    }
  },
  /**
   * Spectra and sample columns from a tidy table (CSV, TSV or TXT text):
   * one row per sample, the spectrum in the columns whose names are numbers
   * (their axis values, anywhere in the row) or in the columns
   * options.spectra lists (axis 1..p when those names are not all numbers).
   * Ids from the "SampleID" column (options.sampleId names another, "" for
   * none: "1", "2", ...); the response only from the column
   * options.response names; roles only from the column options.role names
   * (calibration or test; a Role column is otherwise a sample column, as in
   * PATworks); groups from the column options.group names. Every other column (options.metadata lists them)
   * is kept per row in source.spectra[r].samples, as numbers when the whole
   * column is numeric. PATworks' readTable; see table.js.
   * options: { name, spectra, sampleId, response, responseUnit, metadata,
   *            role, group, axisName, axisUnit, delimiter }
   */
  fromTable(text, options = {}) {
    if (options === null || typeof options !== "object") throw new PatworksError("INVALID_OPTION", "options must be an object.");
    for (const key of Object.keys(options)) {
      if (!TABLE_OPTIONS.includes(key)) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of fromTable; the options are ${TABLE_OPTIONS.join(", ")}.`);
    }
    checkImportOptions({ name: options.name, axisName: options.axisName, axisUnit: options.axisUnit, responseUnit: options.responseUnit });
    if (options.sampleId !== undefined && typeof options.sampleId !== "string") throw new PatworksError("INVALID_OPTION", 'sampleId must be a column name, or "" for none.');
    for (const key of ["role", "group"]) {
      if (options[key] !== undefined && options[key] !== null && (typeof options[key] !== "string" || (key === "group" && options[key] === ""))) throw new PatworksError("INVALID_OPTION", `${key} must be a column name${key === "role" ? ", or null for none" : ""}.`);
    }
    if (options.delimiter !== undefined && ![",", ";", "\t"].includes(options.delimiter)) throw new PatworksError("INVALID_OPTION", 'delimiter must be ",", ";" or "\\t".');
    if (typeof text !== "string") {
      throw new PatworksError("NO_TEXT", `fromTable needs the text of a table; it was given ${text === undefined ? "undefined (is the file attached, under that exact name?)" : text === null ? "null" : ArrayBuffer.isView(text) || text instanceof ArrayBuffer ? "bytes (an Excel workbook? Save it as CSV)" : typeof text}.`);
    }
    try {
      const fields = readTidyTable(text, { ...options, group: options.group ?? null });
      if (fields.axis.length < 2) throw new PatworksError("NO_AXIS", `The spectrum has ${fields.axis.length} column; at least two are needed.`);
      const step = Math.sign(fields.axis[1] - fields.axis[0]);
      for (let k = 1; k < fields.axis.length; k++) {
        if (step === 0 || Math.sign(fields.axis[k] - fields.axis[k - 1]) !== step) {
          throw new PatworksError("AXIS_NOT_MONOTONIC", `The axis must be strictly increasing or decreasing; it is not at column "${fields.source.spectraColumns[k]}" (${fields.axis[k - 1]}, ${fields.axis[k]}).`);
        }
      }
      return new Dataset(fields);
    } catch (error) {
      throw readerError(error, "fromTable");
    }
  },
});
