// Reading a tidy table of spectra: one row per sample, spectrum columns
// named by their axis values, a SampleID column, reference columns and any
// other sample columns (batch, day, instrument). No DOM, no engine: used by
// patworks.js in a page, in the script cell's worker and under Node.
// Follows the PATworks MATLAB reader (+patworks/+io/readTable.m) in what it
// accepts, what it refuses and in which order it checks the columns.
//
// What it adds to fromCSV (csv.js): nothing is guessed but the spectrum
// columns. The response is the column named by `response` (none by
// default), the ids the "SampleID" column (or the one named), and every
// other column is kept, per row, as sample information (strings, or numbers
// when the whole column is numeric). Spectrum columns may be anywhere and
// need not be next to each other; with `spectra` they can be any columns,
// and when their names are not all numbers the axis is 1..p. A header such
// as "1100,5" is a decimal comma, as PATworks reads it (decimalPoints).
//
// Text is split as fromCSV splits it (csv.js: RFC 4180 quoting, comma,
// semicolon or tab, rows of only delimiters skipped) and numbers are read
// as fromCSV reads them (the decimal mark of a semicolon or tab file
// decided from the spectrum and response cells; empty, NA, NaN and N/A
// missing). Excel workbooks are not read: save them as CSV.

import { splitCsv, detectDelimiter } from "./csv.js";

export class TableError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PatworksError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details) => {
  throw new TableError(code, message, details);
};

// Cell numbers, as csv.js reads them.
const COMMA_DECIMAL = /^[+-]?(\d+,\d*|,\d+)([eE][+-]?\d+)?$/;
const DOT_DECIMAL = /^[+-]?(\d+\.\d*|\.\d+)([eE][+-]?\d+)?$/;
const INTEGER = /^[+-]?\d+([eE][+-]?\d+)?$/;
const MISSING = /^(|na|nan|n\/a)$/i;
const INFINITE = /^[+-]?inf(inity)?$/i;

/** A cell as a number with the file's decimal mark; undefined when it is not one. */
function cellNumber(raw, mark) {
  const text = raw.trim();
  if (MISSING.test(text)) return NaN;
  if (INFINITE.test(text)) return text.startsWith("-") ? -Infinity : Infinity;
  if (INTEGER.test(text)) return Number(text);
  if (mark === "," ? COMMA_DECIMAL.test(text) : DOT_DECIMAL.test(text)) return Number(text.replace(",", "."));
  return undefined;
}

// Column names as numbers: PATworks' decimalPoints, then a strict number.
// Every pattern here and above is anchored and has one way to match each
// character (no two adjacent quantifiers over the same characters), so a
// test takes time linear in the text; names longer than NAME_DIGITS are
// not numbers and are not tested at all.
const ONE_COMMA = /^\s*[+-]?\d+,\d+([eE][+-]?\d+)?\s*$/;
const THOUSANDS = /^\s*[+-]?\d{1,3},\d{3}\s*$/;
const GROUPED = /^[+-]?\d{1,3}(,\d{3})+(\.\d*)?([eE][+-]?\d+)?$/;
const PLAIN = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const NAME_DIGITS = 256;

/**
 * The axis value of each column name, or NaN when the name is not a finite
 * number. A name with one comma ("1100,5") is a decimal comma when some
 * name of the header can only be one (not exactly three digits after the
 * comma); otherwise "1,100" is a thousands separator, as MATLAB's
 * str2double reads it. Digits grouped by commas ("1,100,000") are
 * thousands too.
 */
export function headerNumbers(names) {
  const short = names.map((name) => name.trim().length <= NAME_DIGITS);
  const oneComma = names.map((name, j) => short[j] && ONE_COMMA.test(name));
  const decimalComma = names.some((name, j) => oneComma[j] && !THOUSANDS.test(name));
  return names.map((name, j) => {
    if (!short[j]) return NaN;
    let text = name.trim();
    if (oneComma[j] && decimalComma) text = text.replace(",", ".");
    else if (GROUPED.test(text)) text = text.replace(/,/g, "");
    const value = PLAIN.test(text) ? Number(text) : NaN;
    return Number.isFinite(value) ? value : NaN;
  });
}

// A Map: role cells such as "constructor" or "__proto__" must not find Object's properties.
const ROLES = new Map([
  ["calibration", "calibration"],
  ["cal", "calibration"],
  ["train", "calibration"],
  ["training", "calibration"],
  ["test", "test"],
  ["validation", "test"],
  ["val", "test"],
  ["prediction", "test"],
]);

const quoted = (names) => names.map((name) => `"${name}"`).join(", ");

/** A column option as a list of names (text, or a list of texts), each in the set of the table's names. */
function columnList(value, nameSet, option) {
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || !list.every((name) => typeof name === "string")) fail("TABLE_COLUMN", `${option} must be text: column names.`);
  const missing = list.filter((name) => !nameSet.has(name));
  if (missing.length) fail("TABLE_COLUMN", `${option} names columns that are not in the table: ${quoted(missing)}.`, { columns: missing });
  return list;
}

/**
 * The fields of a Dataset from the text of a tidy table.
 * options: { name, spectra, sampleId, response, responseUnit, metadata,
 *            role, group, axisName, axisUnit, delimiter }, checked for type
 * by patworks.js; here what concerns the table's columns.
 */
export function readTidyTable(text, options = {}) {
  const delimiter = options.delimiter ?? detectDelimiter(text);
  const rows = splitCsv(text, delimiter);
  if (rows.length < 2) fail("INVALID_CSV", "There must be a header row and at least one more row.");
  const header = rows[0].cells.map((h) => h.trim());
  const body = rows.slice(1);
  body.forEach(({ cells, line }) => {
    if (cells.length !== header.length) fail("INVALID_CSV", `Line ${line} has ${cells.length} cells; the header has ${header.length}.`, { line });
  });
  const ignored = header.filter((h) => h === "").length;
  const columns = header.map((name, j) => ({ name, j })).filter(({ name }) => name !== "");
  const names = columns.map(({ name }) => name);
  // Linear bookkeeping throughout: sets and maps, never a scan per column.
  const nameSet = new Set();
  const repeated = new Set();
  for (const name of names) (nameSet.has(name) ? repeated : nameSet).add(name);
  if (repeated.size) fail("TABLE_COLUMNS", `The header names ${quoted([...repeated].slice(0, 5))} more than once; every column needs its own name.`, { columns: [...repeated] });
  const position = new Map(columns.map(({ name, j }) => [name, j]));
  const axisValues = headerNumbers(names);
  const numericName = new Map(names.map((name, k) => [name, !Number.isNaN(axisValues[k])]));
  const valueOf = new Map(names.map((name, k) => [name, axisValues[k]]));

  // The columns, in PATworks' order of checks.
  let spectra;
  if (options.spectra === undefined) {
    spectra = names.filter((name) => numericName.get(name));
    if (!spectra.length) fail("TABLE_NO_SPECTRA", "No column name is a number. Name the spectrum columns by their axis values (1100, 1102.5, ...) or list them with { spectra: [...] }.");
  } else {
    spectra = columnList(options.spectra, nameSet, "spectra");
    if (!spectra.length) fail("TABLE_NO_SPECTRA", "spectra must name at least one column.");
  }
  let idName = options.sampleId ?? "SampleID";
  if (idName !== "" && !nameSet.has(idName)) {
    if (idName !== "SampleID") fail("TABLE_COLUMN", `sampleId "${idName}" is not a column of the table.`, { columns: [idName] });
    idName = "";
  }
  const idColumns = idName === "" ? [] : [idName];
  const responses = options.response === undefined ? [] : columnList(options.response, nameSet, "response");
  if (responses.length > 1) fail("INVALID_OPTION", `response names ${responses.length} columns; a dataset carries one response: read the table once per response.`);
  if (!responses.length && options.responseUnit !== undefined && options.responseUnit !== "") {
    fail("TABLE_RESPONSES", "responseUnit was given but no response: name the reference column with { response }, or leave responseUnit out for a table of spectra only.");
  }
  const used = [...spectra, ...idColumns, ...responses];
  const usedSet = new Set(used);
  if (usedSet.size < used.length) fail("TABLE_COLUMNS", "A column cannot be both a spectrum column, the SampleID and the response.");
  let metadata;
  if (options.metadata === undefined) metadata = names.filter((name) => !usedSet.has(name));
  else {
    metadata = columnList(options.metadata, nameSet, "metadata");
    if (metadata.some((name) => usedSet.has(name))) fail("TABLE_COLUMNS", "metadata overlaps the spectrum, SampleID or response columns.");
  }
  if (idColumns.length && idName !== "SampleID" && metadata.includes("SampleID")) {
    fail("TABLE_COLUMNS", `The table has a "SampleID" column and sampleId is "${idName}"; leave one of them out with { metadata }.`);
  }
  // Roles and groups (the Dataset's own; PATworks keeps them as sample
  // columns): only from the columns named, never guessed. A Role column
  // read by default would refuse PATworks tables with roles such as
  // "transfer" or "blank".
  let roleName = options.role ?? null;
  if (roleName === "") roleName = null;
  const groupName = options.group ?? null;
  for (const [option, column] of [["role", roleName], ["group", groupName]]) {
    if (column === null) continue;
    if (!nameSet.has(column)) fail("TABLE_COLUMN", `${option} "${column}" is not a column of the table.`, { columns: [column] });
    if (usedSet.has(column)) fail("TABLE_COLUMNS", `The ${option} column "${column}" is also a spectrum, SampleID or response column.`);
  }

  // Cells: the decimal mark from the spectrum and response cells, then numbers.
  const numericColumns = [...spectra, ...responses].map((name) => position.get(name));
  let mark = ".";
  if (delimiter !== ",") {
    let commas = 0;
    let dots = 0;
    for (const { cells } of body) {
      for (const j of numericColumns) {
        const t = cells[j].trim();
        if (COMMA_DECIMAL.test(t)) commas++;
        else if (DOT_DECIMAL.test(t)) dots++;
      }
    }
    if (commas && dots) {
      fail("MIXED_DECIMALS", `The numbers use both "," (${commas} cells) and "." (${dots} cells) as decimal mark; thousands separators such as 1.234 are not supported. Export the numbers without thousands separators.`);
    }
    if (commas) mark = ",";
  }
  /** The first cell of a column that is not a number: { line, cell }, or null. */
  const notNumber = (name) => {
    const j = position.get(name);
    for (const { cells, line } of body) if (cellNumber(cells[j], mark) === undefined) return { line, cell: cells[j] };
    return null;
  };
  const badSpectra = spectra.map((name) => [name, notNumber(name)]).filter(([, bad]) => bad);
  if (badSpectra.length) {
    const [name, { line, cell }] = badSpectra[0];
    fail("TABLE_SPECTRA", `Spectrum columns must be numeric; not numeric: ${quoted(badSpectra.slice(0, 5).map(([column]) => column))}${badSpectra.length > 5 ? ` and ${badSpectra.length - 5} more` : ""} (line ${line}, column "${name}": "${cell}").`, { columns: badSpectra.map(([column]) => column), line });
  }
  const badResponses = responses.map((name) => [name, notNumber(name)]).filter(([, bad]) => bad);
  if (badResponses.length) {
    const [name, { line, cell }] = badResponses[0];
    fail("TABLE_RESPONSES", `The response column must be numeric (line ${line}, column "${name}": "${cell}").`, { columns: badResponses.map(([column]) => column), line });
  }

  const n = body.length;
  const p = spectra.length;
  const X = new Float64Array(n * p);
  const spectraAt = spectra.map((name) => position.get(name));
  body.forEach(({ cells }, i) => {
    for (let k = 0; k < p; k++) X[i * p + k] = cellNumber(cells[spectraAt[k]], mark);
  });
  const axis = spectra.every((name) => numericName.get(name)) ? Float64Array.from(spectra, (name) => valueOf.get(name)) : Float64Array.from({ length: p }, (_, k) => k + 1);
  const y = new Float64Array(n).fill(NaN);
  if (responses.length) {
    const j = position.get(responses[0]);
    body.forEach(({ cells }, i) => (y[i] = cellNumber(cells[j], mark)));
  }
  const lines = body.map(({ line }) => line);
  let ids;
  if (idColumns.length) {
    const j = position.get(idName);
    ids = body.map(({ cells, line }) => {
      const id = cells[j].trim();
      if (id === "") fail("INVALID_CSV", `Line ${line} has no ${idName}.`, { line });
      return id;
    });
  } else ids = body.map((_, i) => String(i + 1));
  const seen = new Map();
  ids.forEach((id, i) => {
    if (seen.has(id)) fail("DUPLICATE_ID", `The ${idName || "id"} "${id}" appears on line ${seen.get(id)} and line ${lines[i]}; every row needs its own id (average replicate scans first, or give them their own ids).`, { id });
    seen.set(id, lines[i]);
  });
  const roles = roleName === null
    ? ids.map(() => "calibration")
    : body.map(({ cells, line }) => {
        const role = ROLES.get(cells[position.get(roleName)].trim().toLowerCase());
        if (!role) fail("UNKNOWN_ROLE", `Line ${line}: ${roleName} "${cells[position.get(roleName)].trim()}" is not calibration or test (calibration, cal, train, training; test, validation, val, prediction). Read the table without { role } to keep that column as sample information only.`, { line });
        return role;
      });
  const groups = groupName === null
    ? null
    : body.map(({ cells, line }) => {
        const group = cells[position.get(groupName)].trim().normalize("NFC");
        if (group === "") fail("INVALID_CSV", `Line ${line} has no ${groupName}.`, { line });
        return group;
      });
  // Sample columns: numbers when every cell of the column is one, else text.
  const sampleColumns = metadata.map((name) => ({ name, type: notNumber(name) ? "text" : "number" }));
  const spectraRecords = body.map(({ cells, line }, i) => {
    const samples = Object.create(null); // a column called "__proto__" is a column like any other
    for (const { name, type } of sampleColumns) {
      const cell = cells[position.get(name)];
      samples[name] = type === "number" ? cellNumber(cell, mark) : cell.trim();
    }
    return { file: options.name ?? null, index: i + 1, inFile: n, line, samples };
  });
  return {
    name: options.name ?? "imported",
    axis,
    axisName: options.axisName ?? "Variable",
    axisUnit: options.axisUnit ?? "",
    responseName: responses.length ? responses[0] : "",
    responseUnit: responses.length ? (options.responseUnit ?? "") : "",
    X,
    y,
    ids,
    roles,
    groups,
    groupName,
    sourceRows: ids.map((_, i) => i),
    source: {
      format: "table",
      file: options.name ?? null,
      delimiter,
      decimalMark: mark,
      spectraColumns: spectra,
      sampleIdColumn: idName || null,
      responseColumn: responses[0] ?? null,
      roleColumn: roleName,
      groupColumn: groupName,
      sampleColumns,
      ignoredColumns: ignored,
      spectra: spectraRecords,
    },
  };
}
