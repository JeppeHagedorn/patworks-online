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
 * in Node pass the bytes of pkg/patworks_wasm_bg.wasm as `module`.
 */
export function load({ module } = {}) {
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
   * optionally role (calibration/test) and group (group, batch, run or lot)
   * columns; headers in any case. Delimiter and decimal mark as fromCSV.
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
   * options: { name (the table's file name, for messages), response, group,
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
    if (!["name", "response", "group", "delimiter"].includes(key)) throw new PatworksError("INVALID_OPTION", `"${key}" is not an option of withReferences; the options are name, response, group, delimiter.`);
  }
  checkImportOptions({ name: options.name });
  for (const key of ["response", "group"]) {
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
 * and "accuracy", "balancedAccuracy", "mcc" (classification, not yet
 * computed here). direction is "minimize", "maximize" or "none" (the slope,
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
export async function regressionStatistics(reference, predicted, options = {}) {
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
  requireEngine();
  let text;
  try {
    text = engine.regressionStatistics(observed.values, estimate.values, observed.rows, observed.cols, JSON.stringify(resolved));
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
function matrixInput(value, name, { vector = "column", id } = {}) {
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
    const m = matrixInput(input, what);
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
function requireFiniteSpectra(data, what) {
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
    async fit(calibration) {
      const data = spectraInput(calibration, "The calibration spectra");
      requireFiniteSpectra(data, "The calibration spectra");
      const model = monitoringCall(() =>
        engine.BatchMonitorModel.fit(stepsJson, data.X, data.rows, data.cols, Float64Array.from(data.axis ?? []), settings.numComponents, settings.numBins, settings.confidence, settings.pseudoCount, settings.psiThreshold, settings.meanShiftThreshold, settings.limitMethod === "resubstitution"),
      );
      return monitoringCall(() => new FittedBatchMonitor(model, settings, data));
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
    requireFiniteSpectra(data, "The new spectra");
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
        const m = matrixInput([spectrum], "The spectrum");
        const data = { X: Float64Array.from(m.data), rows: 1, cols: m.cols, ids: id === undefined ? null : [id] };
        requireFiniteSpectra(data, "The new spectra");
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
      const r = matrixInput(reference, "The reference residuals");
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
    const r = matrixInput(residuals, "The residuals", { vector: this.responseCount > 1 ? "row" : "column" });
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
    return { kind: 0, ...matrixInput(value, name, { id: dims }) };
  };
  const dims = "patworks:monitoring:KalmanDimensions";
  const f = kind(F, "F");
  const q = kind(Q, "Q");
  const h = matrixInput(o.H, "H", { vector: "row", id: dims });
  const r = matrixInput(o.R, "R", { id: dims });
  const x0 = matrixInput(o.x0, "x0", { id: dims }).data;
  const p0 = matrixInput(o.P0, "P0", { id: dims });
  // Z: rows of one value per channel; a flat list is one channel's rows
  // (one row of several channels when H has several rows).
  const empty = streaming || ((Array.isArray(Z) || ArrayBuffer.isView(Z)) && Z.length === 0);
  const z = empty ? { data: [], rows: 0, cols: h.rows } : matrixInput(Z, "Z", { vector: h.rows > 1 ? "row" : "column", id: dims });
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
    return matrixInput(value, `${name}(dt)`, { vector: "row" });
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
      const row = matrixInput(z, "z", { vector: "row", id: "patworks:monitoring:KalmanDimensions" }).data;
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
export async function alignMeasurements(scans, samples, window, options = {}) {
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
    const v = o.values.X ? spectraInput(o.values, "values") : matrixInput(o.values, "values");
    values = { data: Array.from(v.X ?? v.data), cols: v.cols, rows: v.rows };
    if (values.rows !== s.rows) throw failWith("patworks:monitoring:AlignValues", `Values must have one row per scan (${s.rows} rows).`);
    present |= 128;
  }
  const out = monitoringCall(() =>
    engine.alignMeasurements(JSON.stringify(text), Float64Array.from(scanT), Float64Array.from(start), Float64Array.from(end), Uint8Array.from(excluded, Number), Float64Array.from(sequence), Float64Array.from(sampleT), Float64Array.from(available), Float64Array.from(sampleValue), Float64Array.from(predictionTime), present, Float64Array.from(values.data), values.cols, lag, width, o.aggregation, o.minScans, o.minCoverage, o.causal),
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
}
