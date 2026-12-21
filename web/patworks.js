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
        `The engine's extras module is not available offline here: this browser's offline copy does not hold it (a copy saved by an earlier version of the page). Open the page once with a network to update the copy; until then diagnostics, workflows, PLS-DA, interval searches, bias correction, transfer, the monitoring models, sample selection and regression statistics do not work offline (${error?.message ?? error}).`,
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
    return template instanceof ClassifierPipeline || hasSelectorSteps(template.steps.slice(0, -1));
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
  } else if (value instanceof Pipeline || value instanceof ClassifierPipeline) {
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
  const resolved = JSON.parse(engineCall("INVALID_STEP", () => resolve(engineSteps(steps))));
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
  let handle;
  try {
    handle = hasSelectorSteps(steps)
      ? xengine().SupervisedPreprocessor.fit(engineSteps(steps), dataset.X, dataset.y, dataset.rows, dataset.cols, Float64Array.from(dataset.axis))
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
      throw new PatworksError("UNSUPPORTED_PIPELINE", "A pipeline must end with a model: pls(), pcr(), mlr() or plsda().");
    }
    checkModelStep(steps[steps.length - 1]);
    for (const step of steps.slice(0, -1)) {
      if (!step || typeof step.op !== "string" || isModel(step) || isClassifier(step)) {
        throw new PatworksError("UNSUPPORTED_PIPELINE", "Only the last step of a pipeline may be a model (pls(), pcr(), mlr() or plsda()); the others must be preprocessing steps.");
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
    return hasSelectorSteps(this.steps.slice(0, -1)) ? viaExtras(run, this, args) : run.apply(this, args);
  }

  /** The steps with every parameter resolved, for a recipe. */
  describe() {
    const pre = this.steps.slice(0, -1);
    return [...(pre.length ? resolveSteps(pre) : []), { ...this.steps[this.steps.length - 1] }];
  }
}

/** A pipeline template: preprocessing steps, then a model: pls(), pcr(), mlr() or plsda(). */
export function pipeline(...steps) {
  return isClassifier(steps[steps.length - 1]) ? new ClassifierPipeline(steps) : new Pipeline(steps);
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
export function crossValidate(...args) {
  const run = async (template, dataset, options = {}) => {
    if (template instanceof ClassifierPipeline) return crossValidateClasses(template, dataset, options);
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
      out = (hasSelectorSteps(steps) ? xengine().crossValidateChain : engine.crossValidateModel)(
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
 *   steps       preprocessing before the distances, e.g. [pw.snv()]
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
 * movingBlockStream, which take the scans as they are.
 */
export function preprocess(dataset, steps) {
  if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "preprocess needs a dataset (pw.datasets.load, fromCSV, new pw.Dataset(...)).");
  if (!Array.isArray(steps) || steps.some((s) => !s || typeof s.op !== "string" || isModel(s) || isClassifier(s))) {
    throw new PatworksError("INVALID_OPTION", "steps must be a list of preprocessing steps (pw.snv(), pw.savgol(...), ...), without a model.");
  }
  if (hasSelectorSteps(steps)) throw new PatworksError("INVALID_OPTION", "preprocess takes steps that do not need reference values; a PLS selector step does.");
  requireFinite(dataset);
  const prepared = fitPreprocessing(steps, dataset);
  try {
    return new Dataset({ ...dataset, axis: Float64Array.from(prepared.axis), X: Float64Array.from(prepared.X) });
  } finally {
    prepared.handle?.free();
  }
}

/**
 * A versioned recipe: every parameter resolved, so a later change of default
 * cannot silently change an old analysis. It names the study and its source
 * digest but is not itself the data.
 */
export function recipe({ study, window, template, validation = {}, evaluation }) {
  const fitting = study.role("calibration");
  const fitRows = fitting.rows;
  // A classifier records its classes and is scored by class metrics.
  const classifier = template instanceof ClassifierPipeline;
  evaluation ??= classifier ? { metrics: ["balancedAccuracy", "accuracy", "mcc"], weighting: "equal-row" } : { metrics: ["rmse", "bias", "r2"], weighting: "equal-row" };
  const classes = classifier
    ? { response: null, responseUnit: null, classes: { name: fitting.className, order: classMetric(requireClasses(fitting, "A plsda() recipe"), fitting.classes, "accuracy").classOrder } }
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
    },
    evaluation,
  };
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
      }[this.method];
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
  return new TransferTemplate(op, options);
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
 * data is fitted in each training fold. Ties keep the earlier candidate.
 * More than MAX_GRID_CANDIDATES candidates are refused (GRID_TOO_LARGE).
 * bestScore is optimistic, since it was used to choose: validate the whole
 * search with nestedValidate.
 */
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
    for (let k = 0; k < total; k++) {
      try {
        const template = await factory(plainCopy(grid[k]));
        if (!(template instanceof Pipeline)) {
          throw new PatworksError("INVALID_ESTIMATOR", `The factory must return a pipeline template (pw.pipeline(...)); for candidate ${k} it returned ${template instanceof FittedPipeline ? "a fitted pipeline" : shown(template)}.`);
        }
        const pre = template.steps.slice(0, -1);
        if (pre.length) resolveSteps(pre);
        specs.push(candidateSpec(template));
        templates[k] = template;
        built.push(k);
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
        const failed = total - built.length;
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
      warnings: plan.warnings,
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
    if (!result || typeof result !== "object" || !(result.bestEstimator instanceof FittedPipeline)) {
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
 * ported step reads the response), so a shuffle costs the model fits; its
 * cross-validation's warnings (grouped data split row-wise) are returned.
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
        checkFlat(pre, dataset);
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
  if (result.bestEstimator instanceof FittedPipeline) result.bestEstimator.dispose();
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

const isClassifier = (step) => step?.op === "plsda";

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
    for (const step of steps.slice(0, -1)) {
      if (!step || typeof step.op !== "string" || isModel(step) || isClassifier(step)) {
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
  plsda(options);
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
      if (steps.some((s) => !s || typeof s.op !== "string" || isModel(s) || isClassifier(s))) {
        throw new PatworksError("INVALID_OPTION", "A candidate holds preprocessing steps only; the model is plsda() with modelOptions.");
      }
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
 * evaluate() for class predictions (of a plsda() pipeline): the labels of
 * `predictions` against dataset.classes, matched by row id. Returns n,
 * accuracy, balancedAccuracy, mcc, the confusion matrix (counts, true
 * classes in rows) with its classes, classRecall, classMcc, the
 * classification report and one row per prediction { id, reference,
 * predicted, correct }. options: weights (one per prediction, in
 * predictions.ids order: every metric but the report is weighted),
 * classOrder.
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
  const scored = Object.fromEntries(
    SCORINGS.map((metric) => [metric, classificationScore(truth, labels, { metric, weights, classOrder: options.classOrder })]),
  );
  const details = scored.accuracy;
  return {
    n: truth.length,
    accuracy: details.value,
    balancedAccuracy: scored.balancedAccuracy.value,
    mcc: scored.mcc.value,
    classes: details.classOrder,
    confusion: details.confusionMatrix,
    classRecall: details.classRecall,
    classMcc: details.classMcc,
    ...(weights !== undefined ? { totalWeight: details.totalWeight, positiveWeightCount: details.positiveWeightCount } : {}),
    report: classificationReport(truth, labels),
    rows: predictions.ids.map((id, k) => ({ id, reference: truth[k], predicted: labels[k], correct: truth[k] === labels[k] })),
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

// ------------------------------------------------------------------ PLS family: bias correction, fold-local selectors, interval PLS
//
// Ports of patworks.regression.BiasCorrectedRegressor and correctBias,
// patworks.featureSelection.FoldPLSSelector and IntervalPLSSelector (as
// pipeline steps, refitted inside every training fold), and
// patworks.modelSelection.intervalPLSSearch, multiIntervalPLSSearch and
// intervalSteps. Window and variable indices are 0-based.

const SELECTOR_OPS = ["FoldPLSSelector", "IntervalPLSSelector"];

/** Whether a list of steps holds a selector that learns from the responses. */
function hasSelectorSteps(steps) {
  return steps.some((s) => SELECTOR_OPS.some((name) => name.toLowerCase() === String(s?.op ?? "").replace(/^patworks\.featureSelection\./, "").toLowerCase()));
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
        ...(s.kind === "FoldPLSSelector" ? { scores: Float64Array.from(s.scores, (v) => v ?? NaN) } : { selectedIntervals: s.selectedIntervals, bestComponents: s.bestComponents }),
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
