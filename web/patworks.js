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
      if (!Object.hasOwn(ROLE_PREFIX, role)) throw new PatworksError("INVALID_OPTION", `Roles must be "calibration" or "test"; got "${role}".`);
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
export function pls({ components, scale = false } = {}) {
  if (!Number.isInteger(components) || components < 1) {
    throw new PatworksError("INVALID_OPTION", "pls() needs a whole number of components, at least 1.");
  }
  return Object.freeze({ op: "pls1", version: 1, components, center: true, scale: Boolean(scale) });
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

/** The steps (without the final pls) as the engine reads them. */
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
    const components = steps[steps.length - 1].components;
    this.steps = steps;
    this.components = components;
    this.axis = dataset.axis.slice();
    this.axisUnit = dataset.axisUnit;
    this.responseName = dataset.responseName;
    this.responseUnit = dataset.responseUnit;
    this.trainIds = dataset.ids.slice();
    // coef, intercept and xMean apply to the output of the preprocessing
    // steps (SNV-transformed spectra for an SNV pipeline), not to raw spectra:
    // prediction = transformed row . coef + intercept.
    this.coef = Float64Array.from(model.coef(components));
    this.intercept = model.intercept(components);
    this.xMean = Float64Array.from(model.xMean);
    // PATworks keeps the requested count when the data support fewer
    // components and repeats the last stable coefficients; say so.
    this.maxStableComponents = model.maxStableComponents;
    this.warnings =
      this.maxStableComponents === 0
        ? ["No component could be extracted (for example a constant response); the model predicts the training mean."]
        : this.maxStableComponents < components
          ? [`Only ${this.maxStableComponents} of ${components} components are numerically stable; later ones repeat the coefficients.`]
          : [];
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
   */
  async diagnostics(dataset, { confidence = 0.95, cohort = "new" } = {}) {
    if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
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
    const values = engineCall("PREDICT_FAILED", () => this.model.predict(X, dataset.rows, this.components));
    return new Predictions(dataset.ids.slice(), Float64Array.from(values), this.responseName, this.responseUnit);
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
    if (!steps.length || steps[steps.length - 1].op !== "pls1") {
      throw new PatworksError("UNSUPPORTED_PIPELINE", "A pipeline must end with pls().");
    }
    for (const step of steps.slice(0, -1)) {
      if (!step || typeof step.op !== "string" || step.op === "pls1") {
        throw new PatworksError("UNSUPPORTED_PIPELINE", "Only the last step of a pipeline may be pls(); the others must be preprocessing steps.");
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
      model = engineCall("FIT_FAILED", () => engine.PlsModel.fit(prepared.X, dataset.y, dataset.rows, prepared.cols, last.components, last.scale));
    } catch (error) {
      prepared.handle?.free();
      throw error;
    }
    return new FittedPipeline(this.steps, model, dataset, prepared);
  }

  /** The steps with every parameter resolved, for a recipe. */
  describe() {
    const pre = this.steps.slice(0, -1);
    return [...(pre.length ? resolveSteps(pre) : []), { ...this.steps[this.steps.length - 1] }];
  }
}

/** A pipeline template: preprocessing steps, then pls(). */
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
 * once first is identical. Returns the resolved options with the predictions.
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
  let out;
  try {
    out = engine.crossValidatePipeline(engineSteps(steps), dataset.X, dataset.y, dataset.rows, dataset.cols, Float64Array.from(dataset.axis), foldIds, last.components, last.scale);
  } catch (error) {
    const message = error?.message ?? String(error);
    throw /patworks:preprocessing:/.test(message) ? preprocessError(error, dataset) : new PatworksError("CV_FAILED", message);
  }
  try {
    if (out.maxComponents < last.components) {
      throw new PatworksError("COMPONENTS_UNAVAILABLE", `The training folds support at most ${out.maxComponents} components.`);
    }
    const all = out.outOfFoldPredictions;
    const values = Float64Array.from(all.subarray((last.components - 1) * dataset.rows, last.components * dataset.rows));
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
      rmse: out.rmsecv[last.components - 1],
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
  if (!Array.isArray(steps) || steps.some((s) => !s || typeof s.op !== "string" || s.op === "pls1")) {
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
