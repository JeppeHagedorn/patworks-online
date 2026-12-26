// Reading spectra from CSV text. No DOM, no engine: used by patworks.js in a
// page, in the script cell's worker and under Node.
//
// Layout "rows" (the default), one row per spectrum, one header row:
//   id, role, <response name (unit)>, <axis value>, <axis value>, ...
// Columns whose header is a number form the spectral axis, in file order
// (strictly increasing or decreasing, next to each other). Of the other
// columns, the id ("id", "sample", "sample id", "name"), "role"
// (calibration/test), one response column (or several, when { response }
// lists them) and one class column are
// optional; a column with an empty header (a pandas or R row index) is
// ignored. Class labels (for PLS-DA), so that every file read before reads
// as before:
//   - { classes: "name" } names the class column; { response: "name" }
//     names the response (it is never the class column);
//   - a column headed class, classe, category or label is the class column
//     when one other candidate column is the response, or when it is the
//     only candidate and not all its values are numbers (all numbers: it is
//     the response, as always);
//   - any other column of text is INVALID_NUMBER, with a hint to head class
//     labels "class" (a response written as "12.5%" is never read as
//     classes).
// Labels are the text as written (trimmed, NFC): "01" and "1" are two
// classes. A row without a label is MISSING_CLASS when the classes are all
// there is; beside a numeric response the file still opens, with classes
// null and classProblem saying why.
//
// Delimiter: comma, semicolon or tab, detected from the header (semicolon or
// tab wins over comma when present). Decimal mark: always "." with commas as
// delimiter; with semicolons or tabs it is decided from the numbers of the
// whole file, and a file that mixes "1,5" and "1.5" is refused rather than
// guessed. Empty cells, NA and NaN are missing values (NaN): fitting refuses
// them, naming the rows. Anything else that is not a number is an error with
// its line and column.
//
// { samples } keeps other columns as information about the samples (the
// table of sample-table.js): a list of headers, which are then no candidates
// for the response, the groups or the classes, or true for every column that
// is not the id, the role, the response, the groups or the classes.

export class CsvError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PatworksError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const LIMITS = Object.freeze({ characters: 64e6, rows: 200000, cells: 50e6 });

/**
 * Split CSV text into rows of cells (RFC 4180 quoting; CRLF, LF or CR).
 * Each row carries the physical line it starts on. Rows whose cells are all
 * blank (as Excel writes for formatted empty rows) are skipped.
 */
export function splitCsv(text, delimiter) {
  if (text.length > LIMITS.characters) {
    throw new CsvError("TOO_LARGE", `The file has ${text.length} characters; the limit is ${LIMITS.characters}.`);
  }
  if (text.includes("\u0000")) {
    throw new CsvError("ENCODING", "The file contains NUL characters: it is probably UTF-16 (Excel 'Unicode Text'). Save it as 'CSV UTF-8'.");
  }
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  let cells = 0;
  let line = 1;
  let rowLine = 1;
  const finishRow = () => {
    row.push(cell);
    cell = "";
    if (row.some((c) => c.trim() !== "")) {
      rows.push({ cells: row, line: rowLine });
      cells += row.length;
      if (rows.length > LIMITS.rows) throw new CsvError("TOO_LARGE", `More than ${LIMITS.rows} rows.`);
      if (cells > LIMITS.cells) throw new CsvError("TOO_LARGE", `More than ${LIMITS.cells} cells.`);
    }
    row = [];
  };
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; // byte-order mark
  for (; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
        cell += c;
      }
    } else if (c === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (c === delimiter) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      finishRow();
      line++;
      rowLine = line;
    } else cell += c;
  }
  if (quoted) throw new CsvError("INVALID_CSV", `A quoted cell that starts on line ${rowLine} is not closed.`, { line: rowLine });
  finishRow();
  return rows;
}

/** The delimiter of the header line: semicolon or tab if either appears outside quotes, else comma. */
export function detectDelimiter(text) {
  const end = text.search(/\r|\n/);
  const header = end < 0 ? text : text.slice(0, end);
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const c of header) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c in counts) counts[c]++;
  }
  // Commas can be decimal marks in a semicolon or tab file; the reverse
  // does not happen, so the rarer separators win when present.
  if (counts[";"] || counts["\t"]) return counts[";"] >= counts["\t"] ? ";" : "\t";
  if (counts[","]) return ",";
  throw new CsvError("INVALID_CSV", "The header has no comma, semicolon or tab between columns.");
}

const COMMA_DECIMAL = /^[+-]?(\d+,\d*|,\d+)([eE][+-]?\d+)?$/;
const DOT_DECIMAL = /^[+-]?(\d+\.\d*|\.\d+)([eE][+-]?\d+)?$/;
const INTEGER = /^[+-]?\d+([eE][+-]?\d+)?$/;
const MISSING = /^(|na|nan|n\/a)$/i;
const INFINITE = /^[+-]?inf(inity)?$/i;

/** A number parser for one decimal mark; undefined for text that is not a number. */
export function numberParser(mark) {
  return (raw) => {
    const text = raw.trim();
    if (MISSING.test(text)) return NaN;
    if (INFINITE.test(text)) return text.startsWith("-") ? -Infinity : Infinity;
    if (INTEGER.test(text)) return Number(text);
    if (mark === "," ? COMMA_DECIMAL.test(text) : DOT_DECIMAL.test(text)) return Number(text.replace(",", "."));
    return undefined;
  };
}

/** The decimal mark that columns of cells show: a comma when some cell has one and none has a point. */
export function markOfColumns(columns) {
  const has = (pattern) => columns.some(({ cells }) => cells.some((cell) => pattern.test(cell.trim())));
  return has(COMMA_DECIMAL) && !has(DOT_DECIMAL) ? "," : ".";
}

/** True when a header could be a number with either decimal mark. */
const looksNumeric = (text) => {
  const t = text.trim();
  return t !== "" && (INTEGER.test(t) || COMMA_DECIMAL.test(t) || DOT_DECIMAL.test(t));
};

/**
 * The decimal mark of a semicolon or tab file, from its numeric cells; null
 * when none of them has one. A comma-delimited file always uses ".". Mixed
 * marks are refused.
 */
function markIn(delimiter, tokens) {
  if (delimiter === ",") return ".";
  let commas = 0;
  let dots = 0;
  for (const token of tokens) {
    const t = token.trim();
    if (COMMA_DECIMAL.test(t)) commas++;
    else if (DOT_DECIMAL.test(t)) dots++;
  }
  if (commas && dots) {
    throw new CsvError(
      "MIXED_DECIMALS",
      `The numbers use both "," (${commas} cells) and "." (${dots} cells) as decimal mark; thousands separators such as 1.234 are not supported. Export the numbers without thousands separators.`,
    );
  }
  return commas ? "," : dots ? "." : null;
}
const decimalMark = (delimiter, tokens) => markIn(delimiter, tokens) ?? ".";

// A Map, not an object: a role cell such as "constructor" must not find an
// inherited property.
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
const ID_NAMES = new Set(["id", "sample", "sample id", "sample_id", "sampleid", "name"]);
const GROUP_NAMES = new Set(["group", "batch", "run", "lot"]);
const CLASS_NAMES = new Set(["class", "classe", "category", "label"]);

/**
 * Class labels of column `j` (rows of cells): the text as written, trimmed
 * and NFC-normalised ("01" and "1" are two classes). { labels } or, when a
 * row has none (empty, NA), { problem } naming the first such line.
 */
function classLabels(body, j, header) {
  const labels = [];
  for (const { cells, line } of body) {
    const text = (cells[j] ?? "").trim().normalize("NFC");
    if (MISSING.test(text)) return { problem: `line ${line} of column "${header[j]}" has no class label${text ? ` ("${text}" means a missing value)` : ""}`, line };
    labels.push(text);
  }
  return { labels };
}

/** The class fields of a reader's result: classes and className, or classProblem; MISSING_CLASS when the labels are all there is. */
function classFields(body, j, header, hasResponse) {
  if (j === undefined) return {};
  const { labels, problem, line } = classLabels(body, j, header);
  if (labels) return { classes: labels, className: header[j] };
  if (!hasResponse) throw new CsvError("MISSING_CLASS", `${problem.charAt(0).toUpperCase()}${problem.slice(1)}: every row needs one.`, { line, column: header[j] });
  // A regression study still opens; its classes cannot be used (PLS-DA says why).
  return { classes: null, className: header[j], classProblem: `The class column "${header[j]}" cannot be used: ${problem}.` };
}

/**
 * Whether the only response candidate `j` is a class column instead: only
 * a column headed class, classe, category or label, and only when not all
 * its values are numbers (all numbers: it is the response, as always). Any
 * other column of text is INVALID_NUMBER, with a hint.
 */
function isLabelColumn(body, j, header, parse) {
  if (!CLASS_NAMES.has(header[j].toLowerCase())) return false;
  const present = body.map(({ cells }) => (cells[j] ?? "").trim()).filter((t) => !MISSING.test(t));
  return present.some((t) => parse(t) === undefined);
}

/** One column cannot be both a response and the class column. */
function checkBoth({ classes, response }) {
  const lower = (name) => String(name).trim().toLowerCase();
  const both = [response].flat().find((name) => name !== undefined && classes !== undefined && lower(name) === lower(classes));
  if (both !== undefined) throw new CsvError("INVALID_OPTION", `"${both}" cannot be both the response and the class column: name one column with { response } and another with { classes }.`);
}

/** The positions among `columns` of the responses that { response } names, a header or a list of them; none when it is not given. */
function namedResponses({ response }, columns, header, named) {
  if (response === undefined) return [];
  const names = [response].flat();
  let found = names.map((name) => {
    const j = calledSo(columns, header, named, name);
    if (j === undefined) throw new CsvError("UNKNOWN_COLUMN", `No column is called "${name}".`);
    return j;
  });
  const again = () => found.find((j, k) => found.indexOf(j) < k);
  // "A (x)" beside "A" in x: their columns "A (x) ()" and "A (x)", as toCSV() heads them, are told apart by the name before the unit.
  if (again() !== undefined && new Set(names).size === names.length) {
    const apart = names.map((name) => columns.filter((j) => nameAndUnit(header[j]).name === name));
    if (apart.every(({ length }) => length === 1)) found = apart.flat();
  }
  const twice = again();
  if (!found.length || twice !== undefined) throw new CsvError("INVALID_OPTION", twice === undefined ? "response names no column." : `response names the column "${header[twice]}" twice.`);
  return found;
}

/** The references of a file for a Dataset, its names and its values: of one response, or none, as y; of several as Y, row by row. */
function referenceFields(header, responses, y) {
  const said = responses.map((j) => nameAndUnit(header[j]));
  if (said.length > 1) return [{ responseNames: said.map(({ name }) => name), responseUnits: said.map(({ unit }) => unit) }, { Y: y }];
  return [{ responseName: said[0]?.name ?? "", responseUnit: said[0]?.unit ?? "" }, { y }];
}

/** How to go on when several columns could be the response. */
const NAME_ONE = '; name one with { response: "..." }, or several with { response: ["...", "..."] }.';

/** The hint of an INVALID_NUMBER in a response column that holds text. */
const CLASS_HINT = ' If the column holds class labels, head it "class" (or name it with { classes: "..." }).';

/** "original extract (% Plato)" -> name and unit; "extract (orig) ()" keeps the parentheses in the name. */
export function nameAndUnit(header) {
  const match = /^(.*?)\s*\[([^[\]]*)\]\s*$/.exec(header) ?? /^(.*?)\s*\(([^()]*)\)\s*$/.exec(header);
  return match ? { name: match[1].trim() || header.trim(), unit: match[2].trim() } : { name: header.trim(), unit: "" };
}

/** A unit as it is compared: "cm⁻¹", "cm^-1" and "1/cm" are one, and so are "nm" and "nanometers", or "µm", "um" and "microns". */
export const unitKey = (unit) =>
  String(unit ?? "").normalize("NFKC").toLowerCase().replace(/[\u2212\u2013]/g, "-").replace(/[\s^{}()]/g, "").replace(/^1\/cm$/, "cm-1").replace(/^nanomet(er|re)s?$/, "nm").replace(/^(micromet(er|re)s?|microns?|um)$/, "\u03bcm");

function checkAxis(axis, names) {
  if (axis.length < 2) return;
  const step = Math.sign(axis[1] - axis[0]);
  for (let k = 1; k < axis.length; k++) {
    if (step === 0 || Math.sign(axis[k] - axis[k - 1]) !== step) {
      throw new CsvError("AXIS_NOT_MONOTONIC", `The axis must be strictly increasing or decreasing; it is not at ${names(k)}.`);
    }
  }
}

/**
 * The column of `columns` that is called `name`: by its whole header where one is headed so, else as `named` says (by the name without
 * the unit). Of "Moisture (%)" and "Moisture", the second is the one called "Moisture", wherever it stands.
 */
const calledSo = (columns, header, named, name) => columns.find((j) => header[j] === name) ?? columns.find((j) => named(j, name));

/** 0, 1, 2, ... or 1, 2, 3, ...: row numbers, not a measured quantity. */
const isCounter = (values) => values.length > 2 && values.every((v, i) => v === i + values[0]) && (values[0] === 0 || values[0] === 1);

/** The headers in { ignore }: their columns are left out before anything is decided, whatever they hold. */
function ignoredHeaders(options, header) {
  const ignore = options.ignore ?? [];
  if (!Array.isArray(ignore) || ignore.some((name) => typeof name !== "string")) throw new CsvError("INVALID_OPTION", "ignore must be a list of column headers.");
  const absent = ignore.find((name) => !header.some((h) => h === name && !looksNumeric(h)));
  if (absent !== undefined) throw new CsvError("UNKNOWN_COLUMN", `No column beside the spectrum is called "${absent}".`);
  return ignore;
}

function readRows(rows, delimiter, options) {
  const header = rows[0].cells.map((h) => h.trim());
  const ignore = ignoredHeaders(options, header);
  const axisColumns = [];
  let otherColumns = [];
  let ignored = 0;
  header.forEach((h, j) => {
    if (looksNumeric(h)) axisColumns.push(j);
    else if (ignore.includes(h)) ignored++;
    else otherColumns.push(j);
  });
  if (axisColumns.length < 2) {
    throw new CsvError("NO_AXIS", "At least two columns must have numbers as headers (the wavelengths or wavenumbers). For one spectrum per column, use { layout: \"columns\" }.");
  }
  const first = axisColumns[0];
  const last = axisColumns[axisColumns.length - 1];
  if (last - first + 1 !== axisColumns.length) {
    throw new CsvError("INVALID_CSV", "The columns with numbers as headers must be next to each other (the spectrum), with id, role and response columns before or after them.");
  }

  const lower = (j) => header[j].toLowerCase();
  checkBoth(options);
  const named = (j, name) => header[j] === name || nameAndUnit(header[j]).name === name;
  const listed = listedSamples(options, otherColumns, header, named, ID_NAMES);
  otherColumns = otherColumns.filter((j) => !listed.includes(j));
  const idColumn = otherColumns.find((j) => ID_NAMES.has(lower(j)));
  const roleColumn = otherColumns.find((j) => lower(j) === "role");
  const unnamed = otherColumns.filter((j) => header[j] === "");
  // A column named as the class column is that, whatever its name.
  const explicitClass = options.classes !== undefined ? calledSo(otherColumns.filter((j) => j !== idColumn && j !== roleColumn), header, named, options.classes) : undefined;
  if (options.classes !== undefined && explicitClass === undefined) throw new CsvError("UNKNOWN_COLUMN", `No column is called "${options.classes}".`);
  // A column named as the response is the response, whatever its name.
  let responses = namedResponses(options, otherColumns.filter((j) => j !== idColumn && j !== roleColumn && j !== explicitClass), header, named);
  // Group columns (batch, run, lot, group): never a response. With several,
  // name the one that defines the groups.
  const groupCandidates = otherColumns.filter((j) => GROUP_NAMES.has(lower(j)) && !responses.includes(j) && j !== explicitClass);
  let groupColumn;
  if (options.group !== undefined) {
    groupColumn = otherColumns.find((j) => j !== idColumn && j !== roleColumn && !responses.includes(j) && header[j] === options.group);
    if (groupColumn === undefined) throw new CsvError("UNKNOWN_COLUMN", `No column is called "${options.group}".`);
  } else if (groupCandidates.length > 1) {
    throw new CsvError(
      "AMBIGUOUS_GROUP",
      `Several columns could define the groups (${groupCandidates.map((j) => `"${header[j]}"`).join(", ")}); name one with { group: "..." }.`,
      { columns: groupCandidates.map((j) => header[j]) },
    );
  } else groupColumn = groupCandidates[0];
  const rest = otherColumns.filter((j) => j !== idColumn && j !== roleColumn && j !== explicitClass && j !== groupColumn && !groupCandidates.includes(j) && header[j] !== "");
  const classNamed = (j) => CLASS_NAMES.has(lower(j));
  let classColumn = explicitClass;
  // The only candidate may be class labels: decided once its numbers are read.
  let maybeLabels = false;
  if (responses.length) {
    const named = rest.filter((j) => !responses.includes(j) && classNamed(j));
    if (classColumn === undefined && named.length === 1) classColumn = named[0];
  } else if (rest.length === 1) {
    responses = rest;
    maybeLabels = classColumn === undefined;
  } else if (rest.length > 1) {
    // One class column beside one other column: the classes and the response.
    const named = rest.filter(classNamed);
    if (classColumn === undefined && rest.length === 2 && named.length === 1) {
      classColumn = named[0];
      responses = rest.filter((j) => j !== classColumn);
    } else {
      throw new CsvError(
        "AMBIGUOUS_RESPONSE",
        `Several columns could be the response (${rest.map((j) => `"${header[j]}"`).join(", ")})${NAME_ONE}`,
        // group: the column read as the groups, when there is one.
        { columns: rest.map((j) => header[j]), ...(groupColumn !== undefined ? { group: header[groupColumn] } : {}) },
      );
    }
  }

  const body = rows.slice(1);
  const markSeen = markIn(delimiter, [
    ...axisColumns.map((j) => header[j]),
    ...body.flatMap(({ cells }) => [...axisColumns, ...responses].map((j) => cells[j] ?? "")),
  ]);
  const mark = markSeen ?? ".";
  const parse = numberParser(mark);
  if (maybeLabels && isLabelColumn(body, responses[0], header, parse)) [[classColumn], responses] = [responses, []];
  const where = (line, j) => `Line ${line}, column "${header[j]}"`;
  const number = (cells, j, line) => {
    const value = parse(cells[j]);
    if (value === undefined) {
      const hint = mark === "," && DOT_DECIMAL.test(cells[j].trim()) ? ' (this file uses "," as decimal mark)' : mark === "." && COMMA_DECIMAL.test(cells[j].trim()) ? ' (this file uses "." as decimal mark)' : "";
      throw new CsvError("INVALID_NUMBER", `${where(line, j)}: "${cells[j]}" is not a number${hint}.${responses.includes(j) && !hint ? CLASS_HINT : ""}`, { line, column: header[j] });
    }
    return value;
  };

  const axis = Float64Array.from(axisColumns, (j) => parse(header[j]));
  checkAxis(axis, (k) => `"${header[axisColumns[k]]}"`);

  const n = body.length;
  const p = axis.length;
  const X = new Float64Array(n * p);
  const q = responses.length;
  const y = new Float64Array(n * (q || 1)).fill(NaN);
  const ids = [];
  const roles = [];
  const groups = groupColumn !== undefined ? [] : null;
  const sourceRows = [];
  const lines = [];
  body.forEach(({ cells, line }, i) => {
    if (cells.length !== header.length) {
      throw new CsvError("INVALID_CSV", `Line ${line} has ${cells.length} cells; the header has ${header.length}.`, { line });
    }
    for (let k = 0; k < p; k++) X[i * p + k] = number(cells, axisColumns[k], line);
    responses.forEach((j, k) => (y[i * q + k] = number(cells, j, line)));
    const id = idColumn !== undefined ? cells[idColumn].trim() : `R${i + 1}`;
    if (id === "") throw new CsvError("INVALID_CSV", `Line ${line} has no id.`, { line });
    ids.push(id);
    if (roleColumn !== undefined) {
      const role = ROLES.get(cells[roleColumn].trim().toLowerCase());
      if (!role) throw new CsvError("UNKNOWN_ROLE", `Line ${line}: role "${cells[roleColumn]}" is not calibration or test.`, { line });
      roles.push(role);
    } else roles.push("calibration");
    if (groups) {
      const group = cells[groupColumn].trim().normalize("NFC");
      if (group === "") throw new CsvError("INVALID_CSV", `Line ${line} has no ${header[groupColumn]}.`, { line });
      groups.push(group);
    }
    sourceRows.push(i);
    lines.push(line);
  });

  // A response that counts rows (1, 2, 3, ...) is a sample number, not a
  // measurement; so is a transposed file's sample axis. Refuse, explaining.
  const [responseColumn] = responses;
  if (q && options.response === undefined && isCounter(Array.from(y))) {
    throw new CsvError(
      "AMBIGUOUS_RESPONSE",
      `The column "${header[responseColumn]}" counts the rows (${y[0]}, ${y[1]}, ${y[2]}, ...): is it a sample number? Name the response with { response: "..." }, or call that column "id".`,
      { columns: [header[responseColumn]], counter: true },
    );
  }
  // A transposed export: numbered columns (1, 2, 3, ...) and one column named
  // like an axis whose values run monotonically. Channel-numbered spectra
  // with a real response (even sorted by it) do not match: their response
  // column is not named like an axis.
  const axisName = /^(nm|wavelength|wave length|wavenumber|wave number|wavenumbers|cm-1|cm\^-1|cm⁻¹|1\/cm|lambda|λ|x|axis|channel|pixel)\b/i;
  if (isCounter(Array.from(axis)) && q === 1 && n > 2 && axisName.test(header[responseColumn])) {
    const values = Array.from(y);
    const monotonic = values.every((v, i) => i === 0 || v > values[i - 1]) || values.every((v, i) => i === 0 || v < values[i - 1]);
    if (monotonic) {
      throw new CsvError(
        "TRANSPOSED",
        `The headers ${axis[0]}, ${axis[1]}, ${axis[2]}, ... look like sample numbers and "${header[responseColumn]}" like wavelengths: is there one spectrum per column? Then use { layout: "columns" }.`,
      );
    }
  }

  const seen = new Map();
  ids.forEach((id, i) => {
    if (seen.has(id)) throw new CsvError("DUPLICATE_ID", `The id "${id}" appears on line ${seen.get(id)} and line ${lines[i]}.`, { id });
    seen.set(id, lines[i]);
  });
  const [response, values] = referenceFields(header, responses, y);
  const classes = classFields(body, classColumn, header, q > 0);
  const { samples, notes } = keptSamples(options, listed, otherColumns, [idColumn, roleColumn, ...responses, groupColumn, classes.classes ? classColumn : undefined], header, body, markSeen);
  return {
    axis,
    ...response,
    X,
    ...values,
    ids,
    roles,
    groups,
    groupName: groupColumn !== undefined ? header[groupColumn] : null,
    ...classes,
    ...(samples.length ? { samples } : {}),
    sourceRows,
    source: { file: options.name ?? null, layout: "rows", delimiter, decimalMark: mark, ignoredColumns: unnamed.length + ignored, ...(notes.length ? { notes } : {}) },
  };
}

function readColumns(rows, delimiter, options) {
  if (options.classes !== undefined) throw new CsvError("INVALID_OPTION", 'With { layout: "columns" } there is no class column: each column is one spectrum. Set the classes with pw.datasets.withClasses.');
  if (options.ignore !== undefined) throw new CsvError("INVALID_OPTION", 'With { layout: "columns" } each column is one spectrum: there is no column to ignore.');
  if (options.samples) throw new CsvError("INVALID_OPTION", 'With { layout: "columns" } each column is one spectrum: there are no columns about the samples. Add them with withSamples().');
  const header = rows[0].cells.map((h) => h.trim());
  if (header.length < 2) throw new CsvError("INVALID_CSV", "With one spectrum per column, there must be an axis column and at least one spectrum column.");
  const body = rows.slice(1);
  const mark = decimalMark(delimiter, body.flatMap(({ cells }) => cells));
  const parse = numberParser(mark);
  const p = body.length;
  const n = header.length - 1;
  const axis = new Float64Array(p);
  const X = new Float64Array(n * p);
  body.forEach(({ cells, line }, k) => {
    if (cells.length !== header.length) throw new CsvError("INVALID_CSV", `Line ${line} has ${cells.length} cells; the header has ${header.length}.`, { line });
    const value = parse(cells[0]);
    if (value === undefined || !Number.isFinite(value)) {
      throw new CsvError("INVALID_NUMBER", `Line ${line}, first column: "${cells[0]}" is not an axis value.`, { line });
    }
    axis[k] = value;
    for (let i = 0; i < n; i++) {
      const v = parse(cells[i + 1]);
      if (v === undefined) throw new CsvError("INVALID_NUMBER", `Line ${line}, column "${header[i + 1]}": "${cells[i + 1]}" is not a number.`, { line, column: header[i + 1] });
      X[i * p + k] = v;
    }
  });
  if (p < 2) throw new CsvError("NO_AXIS", "There must be at least two axis values (rows).");
  checkAxis(axis, (k) => `line ${body[k].line}`);
  const ids = header.slice(1).map((h, i) => h || `R${i + 1}`);
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) throw new CsvError("DUPLICATE_ID", `The spectrum "${id}" appears twice in the header.`, { id });
    seen.add(id);
  }
  return {
    axis,
    responseName: "",
    responseUnit: "",
    X,
    y: new Float64Array(n).fill(NaN),
    ids,
    roles: ids.map(() => "calibration"),
    groups: null,
    groupName: null,
    sourceRows: ids.map((_, i) => i),
    source: { file: options.name ?? null, layout: "columns", delimiter, decimalMark: mark, ignoredColumns: 0 },
  };
}

/**
 * Parse spectra from CSV text into the fields of a patworks.js Dataset.
 * options: { layout: "rows" | "columns", delimiter, response (or a list), classes,
 *            ignore (headers of columns not to read), samples (headers of
 *            columns to keep, or true), name, axisName, axisUnit }
 */
export function readSpectraCsv(text, options = {}) {
  const delimiter = options.delimiter ?? detectDelimiter(text);
  const rows = splitCsv(text, delimiter);
  if (rows.length < 2) throw new CsvError("INVALID_CSV", "There must be a header row and at least one more row.");
  const layout = options.layout ?? "rows";
  if (layout !== "rows" && layout !== "columns") throw new CsvError("INVALID_OPTION", `layout must be "rows" or "columns", not "${layout}".`);
  const fields = layout === "rows" ? readRows(rows, delimiter, options) : readColumns(rows, delimiter, options);
  return {
    name: options.name ?? "imported",
    axisName: options.axisName ?? "Axis",
    axisUnit: options.axisUnit ?? "",
    ...fields,
  };
}

// The order (or time) of the rows of a spectra file: a column beside the
// spectrum that says when each row was measured (the Order= of
// patworks.app.Predict). A Dataset keeps no such column, so it is read on its
// own; pass its header to fromCSV in { ignore } so that it is not taken for
// the references.
const ORDER_NAMES = /^(time|timestamp|time stamp|date|datetime|date time|order|sequence|acquired|acquisition time)$/i;

/** Is a column headed so named as an order (time, date, order, ...; a unit may follow)? */
export const isOrderName = (header) => ORDER_NAMES.test(nameAndUnit(header).name);

/** Is a cell a missing entry (empty, NA, NaN, N/A)? */
export const isMissing = (cell) => MISSING.test(cell.trim());

/** What the cells of a column hold: "number" (or missing), "counter" (1, 2, 3, ... or 0, 1, 2, ...), "empty", "text", or "mixed" (some numbers, some text). */
function cellsKind(cells, delimiter) {
  const parse = numberParser(delimiter !== "," && cells.some((c) => COMMA_DECIMAL.test(c.trim())) ? "," : ".");
  const values = cells.map(parse);
  if (values.every((v) => Number.isNaN(v))) return "empty";
  if (values.every((v) => v !== undefined)) return isCounter(values) ? "counter" : "number";
  return values.some((v) => v !== undefined && !Number.isNaN(v)) ? "mixed" : "text";
}

/** Rows of cells and every named column that is not the spectrum, the id or the role; of a reference table with `table`. */
function sideColumns(text, { delimiter = detectDelimiter(text), table = false } = {}) {
  const rows = splitCsv(text, delimiter);
  const header = (rows[0]?.cells ?? []).map((h) => h.trim());
  const id = header.findIndex((h) => (table ? REFERENCE_ID_NAMES : ID_NAMES).has(h.toLowerCase()));
  const role = header.findIndex((h) => h.toLowerCase() === "role");
  const columns = header.flatMap((name, j) => {
    if (name === "" || (looksNumeric(name) && !table) || j === id || j === role) return [];
    const lower = name.toLowerCase();
    return [{ index: j, header: name, use: GROUP_NAMES.has(lower) ? "group" : CLASS_NAMES.has(lower) ? "class" : "other", ordering: isOrderName(name) }];
  });
  return { rows, delimiter, columns, id, role };
}
/** How many such columns the header line names. */
export function countSideColumns(text, table) {
  try {
    return sideColumns(text.slice(0, text.search(/\r|\n|$/)), { table }).columns.length;
  } catch {
    return 0; // (a header over several lines)
  }
}
/** The role that a cell of the role column names, "" for none. */
const roleOf = (cell) => ROLES.get(cell.trim().toLowerCase()) ?? "";

/**
 * The columns of a spectra file (one row per spectrum) beside its spectrum,
 * id and role: [{ header, use, ordering, values }]. `use` is "group" or
 * "class" for a column headed as one, else "other"; `ordering` when the name
 * says it is an order (time, date, order, ...); `values`: see cellsKind.
 */
export function fileColumns(text) {
  const { rows, delimiter, columns } = sideColumns(text);
  const body = rows.slice(1);
  return columns.map(({ index, ...column }) => ({ ...column, values: cellsKind(body.map(({ cells }) => cells[index] ?? ""), delimiter) }));
}
/** The same of a spectra file or, with `table`, a reference table; each with its `cells`, and the `ids` and `roles` ("" where there is none) of the rows. */
export function columnsToChoose(text, table) {
  const { rows, delimiter, columns, id, role } = sideColumns(text, { table });
  const body = rows.slice(1);
  const column = (j) => body.map(({ cells }) => (cells[j] ?? "").trim());
  return {
    ids: id < 0 ? body.map((_, i) => `R${i + 1}`) : column(id),
    roles: role < 0 ? body.map(() => "") : column(role).map(roleOf),
    columns: columns.map(({ index, ...one }) => ({ ...one, cells: column(index), values: cellsKind(column(index), delimiter) })),
  };
}

// An ISO 8601 date, or date and time, with seconds, decimals and a zone optional.
const ISO_TIME = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(:\d{2}(?:[.,]\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;
/** A date, or date and time: { at (ms; without a zone read as UTC), zone ("given" or "none") }; null for anything else. */
export function readTime(text) {
  const m = ISO_TIME.exec(text);
  if (!m) return null;
  const zone = m[4] ? (/^z$/i.test(m[4]) ? "Z" : m[4].replace(/^([+-]\d{2}):?(\d{2})$/, "$1:$2")) : "Z";
  const at = Date.parse(`${m[1]}T${m[2] ?? "00:00"}${(m[3] ?? ":00").replace(",", ".")}${zone}`);
  // Date.parse takes 2026-02-30 as 2 March: a date that does not exist is no date.
  const day = Date.parse(`${m[1]}T00:00:00Z`);
  if (!Number.isFinite(at) || !Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== m[1]) return null;
  return { at, zone: m[4] ? "given" : "none" };
}
const isoTime = (text) => readTime(text)?.at ?? NaN;

// Columns kept as information about the samples. One rule for every reader,
// per column, over the cells that are not missing (empty, NA, NaN, N/A):
//   text    if a cell is a whole number with a leading zero or of more than
//           15 digits: a code, which a number would change
//   number  if every cell is a number with the file's decimal mark; it keeps
//           how they were written ("1.10", "10.0"), with a point, where one has
//           decimals or is written otherwise than its number (10)
//   time    if every cell is a date, or date and time, as readTime reads
//           them, all with a zone or all without
//   text    otherwise (31/01/2026 too: day and month cannot be told apart)
// A column without any entry is a number column.
const CODE = /^[+-]?(0\d+|\d{16,})$/;

function sampleColumn(name, cells, mark, unwritten) {
  const text = cells.map((cell) => cell.trim());
  const present = text.filter((cell) => !MISSING.test(cell));
  const column = { name, unit: nameAndUnit(name).unit };
  if (!present.some((cell) => CODE.test(cell))) {
    const values = text.map(numberParser(mark));
    if (!values.includes(undefined)) {
      // (Any entry decides alone: "10.0" is so named beside 12.5 and beside 20.0.)
      const names = text.map((cell) => (MISSING.test(cell) ? "" : cell.replace(",", ".")));
      const written = unwritten || values.every((v, i) => Number.isNaN(v) || (Number.isInteger(v) && names[i] === String(v))) ? {} : { text: names };
      return { column: { ...column, type: "number", values, ...written }, note: numberTwice(name, values, text, unwritten) };
    }
    const times = text.map((cell) => (MISSING.test(cell) ? null : readTime(cell)));
    if (times.filter(Boolean).length === present.length) {
      const zones = new Set(times.filter(Boolean).map((time) => time.zone));
      if (zones.size === 1) return { column: { ...column, type: "time", values: times.map((time) => time?.at ?? NaN), text, zone: [...zones][0] } };
      return { column: textColumn(column, text), note: `${name} is text: some entries have a time zone and some have none, so they cannot be put in order.` };
    }
  }
  return { column: textColumn(column, text) };
}
/** The note that two entries of a number column are one number, written in two ways; undefined when there are none. */
export function numberTwice(name, values, text, unwritten) {
  const first = new Map();
  const twice = values.findIndex((v, i) => !Number.isNaN(v) && (first.get(v) ?? first.set(v, text[i]).get(v)) !== text[i]);
  if (twice < 0) return undefined;
  const two = `${name} is read as numbers, so "${first.get(values[twice])}" and "${text[twice]}" are one entry`;
  return unwritten ? `${two}; if they are labels, read the column with { group }, or write them as text ("L${text[twice]}").` : `${two} for where() and sortBy(), but two as groups and for average(); if they are one, write them alike in the file.`;
}
const textColumn = (column, text) => ({ ...column, type: "text", values: text.map((cell) => (MISSING.test(cell) ? null : cell.normalize("NFC"))) });

/** `name`, or name_1, name_2, ... : the first not in `taken`. */
export function freeName(name, taken) {
  if (!taken.has(name)) return name;
  let k = 1;
  while (taken.has(`${name}_${k}`)) k++;
  return `${name}_${k}`;
}

/**
 * Columns [{ name, cells, grouped, unwritten }] as columns of a sample table,
 * and notes on what is not as it seems (`grouped`: the labels of this column
 * are the dataset's groups already, as they are written; `unwritten`: its
 * numbers come from a workbook, which does not say how they were written). `mark` is the file's decimal mark, null when its
 * spectra and responses show none: these columns then decide it. A column
 * called id or role, which every row has of its own, gets another name.
 */
export function sampleColumns(columns, mark) {
  if (mark === null) mark = markOfColumns(columns);
  const taken = new Set(["id", "role"]);
  for (const { name } of columns) if (name !== "id" && name !== "role") taken.add(name.normalize("NFC"));
  const seen = new Set();
  const notes = [];
  const samples = columns.map(({ name: header, cells, grouped, unwritten }) => {
    let name = header.normalize("NFC");
    if (name === "id" || name === "role" || seen.has(name)) {
      name = freeName(name, taken);
      taken.add(name);
      notes.push(`The column "${header}" is kept as "${name}".`);
    }
    seen.add(name);
    const { column, note } = sampleColumn(name, cells, mark, unwritten);
    if (note && !(grouped && column.type === "number")) notes.push(note);
    return column;
  });
  return { samples, notes };
}

/** The columns of any table as text, by header: [{ name, cells }]. */
export function textColumns(text) {
  const rows = splitCsv(text, detectDelimiter(text));
  if (rows.length < 2) throw new CsvError("INVALID_CSV", "A table needs a header row and at least one more row.");
  const [{ cells: header }, ...body] = rows;
  for (const { cells, line } of body) if (cells.length !== header.length) throw new CsvError("INVALID_CSV", `Line ${line} has ${cells.length} cells; the header has ${header.length}.`, { line });
  const columns = header.map((name, j) => ({ name: name.trim().normalize("NFC"), cells: body.map(({ cells }) => cells[j]) })).filter(({ name }) => name !== "");
  const twice = columns.find(({ name }, j) => columns.findIndex((other) => other.name === name) < j);
  if (twice) throw new CsvError("INVALID_CSV", `Several columns are called "${twice.name}"; give them different names.`, { columns: [twice.name] });
  return columns;
}

/** Whether a header is one for the ids of a table that is read beside the spectra. */
export const namesIds = (name) => REFERENCE_ID_NAMES.has(name.toLowerCase());

/** The positions of the columns { samples: [...] } lists, among `columns`; `named(j, name)` says whether column j is called so, `idNames` how a column of ids is headed. */
function listedSamples(options, columns, header, named, idNames) {
  const given = options.samples;
  if (given === undefined || typeof given === "boolean") return [];
  if (!Array.isArray(given) || given.some((name) => typeof name !== "string" || name.trim() === "")) throw new CsvError("INVALID_OPTION", "samples must be true or a list of column headers.");
  const listed = new Set();
  for (const name of given) {
    const exact = columns.filter((j) => header[j] !== "" && header[j] === name);
    const matches = exact.length ? exact : columns.filter((j) => header[j] !== "" && named(j, name));
    if (!matches.length) throw new CsvError("UNKNOWN_COLUMN", options.ignore?.includes(name) ? `"${name}" is named both in samples and in ignore.` : `No column beside the spectrum is called "${name}".`);
    if (matches.length > 1) throw new CsvError("INVALID_CSV", `Several columns are called "${name}"; give them different names.`, { columns: matches.map((j) => header[j]) });
    listed.add(matches[0]);
  }
  const free = columns.filter((j) => !listed.has(j));
  for (const j of listed) {
    const lower = header[j].toLowerCase();
    if ((lower === "id" && !free.some((k) => idNames.has(header[k].toLowerCase()))) || (lower === "role" && !free.some((k) => header[k].toLowerCase() === "role"))) {
      throw new CsvError("INVALID_OPTION", `"${header[j]}" holds the ${lower} of every row; leave it out of samples.`);
    }
    for (const key of ["response", "classes", "group"]) {
      for (const name of [options[key]].flat()) {
        if (typeof name === "string" && named(j, name) && !free.some((k) => named(k, name))) throw new CsvError("INVALID_OPTION", `"${name}" is named both in samples and as the ${key}; leave it out of samples.`);
      }
    }
  }
  return [...listed];
}

/** The sample columns of a file: those listed, or with { samples: true } those of `columns` not in `used`. */
function keptSamples(options, listed, columns, used, header, body, mark) {
  const kept = options.samples === true ? columns.filter((j) => header[j] !== "" && !used.includes(j)) : listed.slice().sort((a, b) => a - b);
  const twice = kept.find((j, k) => kept.some((other, m) => m < k && header[other] === header[j]));
  if (twice !== undefined) throw new CsvError("INVALID_CSV", `Several columns are called "${header[twice]}"; give them different names, or leave them out of samples.`, { columns: [header[twice]] });
  return sampleColumns(kept.map((j) => ({ name: header[j], cells: body.map(({ cells }) => cells[j] ?? "") })), mark);
}

/**
 * The order column headed `name`: { header, kind, values, text }. All cells
 * are finite numbers (kind "number") or ISO 8601 dates or date-times (kind
 * "time", values in ms; without a zone read as UTC); a missing or other cell
 * is INVALID_ORDER, naming its line.
 */
export function readOrderColumn(text, name) {
  const { rows, delimiter, columns } = sideColumns(text);
  const matches = columns.filter((c) => c.header === name && c.use === "other");
  if (matches.length !== 1) throw new CsvError("UNKNOWN_COLUMN", matches.length ? `Several columns are called "${name}".` : `No column that could be an order is called "${name}".`);
  const { index, header } = matches[0];
  const body = rows.slice(1);
  const cells = body.map((row) => (row.cells[index] ?? "").trim());
  const parse = numberParser(delimiter !== "," && cells.some((c) => COMMA_DECIMAL.test(c)) ? "," : ".");
  const numbers = cells.map((c) => parse(c));
  const times = cells.map(isoTime);
  const kind = times.filter(Number.isFinite).length > numbers.filter(Number.isFinite).length ? "time" : "number";
  const values = kind === "time" ? times : numbers;
  const bad = values.findIndex((v) => !Number.isFinite(v));
  if (bad >= 0) {
    throw new CsvError(
      "INVALID_ORDER",
      `Line ${body[bad].line}, column "${header}": ${cells[bad] === "" ? "the order is missing" : `"${cells[bad]}" is not ${kind === "time" ? "a date and time" : "a finite number or a date and time"}`}. An order column holds one finite number, or one date and time as 2026-01-31 14:05:00, per row.`,
      { line: body[bad].line, column: header },
    );
  }
  return { header, kind, values, text: cells };
}

// Reference tables: the reference values of spectra read from instrument
// files (JCAMP-DX, SPC), one row per spectrum, matched by id. Delimiter and
// decimal mark as above. Headers are compared without regard to case or
// surrounding spaces:
//   id        required: id, sample, sample id, sample_id, sampleid, name,
//             file, filename, file name or spectrum (exactly one of these)
//   role      optional: calibration/test, as in a spectra file
//   group     optional: group, batch, run or lot (one, or name it)
//   class     optional: class, classe, category or label, by the rules of a
//             spectra file (above), or named with { classes: "..." }
//   response  the one other column with a header, "name (unit)", or those
//             that { response } names; required unless the table has a class
//             column
// Columns with an empty header are ignored. Response cells may be empty, NA
// or NaN (missing, NaN); ids must be present and unique (after NFC). A
// response that counts the rows is refused, as in readRows, and so is a
// spectra file (columns headed by numbers). Column lists in messages are
// capped at five.
const REFERENCE_ID_NAMES = new Set([...ID_NAMES, "file", "filename", "file name", "file_name", "spectrum"]);

/**
 * Parse a reference table. options: { name (for messages), response (or a list),
 * classes, group, ignore (headers of columns not to read), samples,
 * delimiter }. Returns { ids, y, roles (or null), groups (or null),
 * groupName, responseName, responseUnit, lines, delimiter, decimalMark }
 * (of several responses Y, responseNames and responseUnits),
 * and with a class column classes (or null), className and classProblem;
 * with { samples } the columns kept (samples, notes), as for a spectra file.
 */
export function readReferenceTable(text, options = {}) {
  const delimiter = options.delimiter ?? detectDelimiter(text);
  const rows = splitCsv(text, delimiter);
  if (rows.length < 2) throw new CsvError("INVALID_CSV", "A reference table needs a header row and at least one more row.");
  const header = rows[0].cells.map((h) => h.trim());
  const lower = header.map((h) => h.toLowerCase());
  const ignore = ignoredHeaders(options, header);
  let columns = header.map((_, j) => j).filter((j) => header[j] !== "" && !ignore.includes(header[j]));
  const quoteList = (list) => list.slice(0, 5).map((j) => `"${header[j]}"`).join(", ") + (list.length > 5 ? `, and ${list.length - 5} more` : "");
  // A spectra file (numbers as headers) is not a reference table.
  const numbered = columns.filter((j) => looksNumeric(header[j]));
  if (numbered.length >= 2) {
    throw new CsvError(
      "SPECTRA_NOT_TABLE",
      `This is a spectra file, not a reference table: ${numbered.length} columns are headed by numbers (${header[numbered[0]]}, ${header[numbered[1]]}, …). A reference table has an id column and one column of reference values; spectra in a CSV file are read with fromCSV (in the page: open that file on its own).`,
      { columns: numbered.length },
    );
  }

  const named = (j, name) => header[j].toLowerCase() === name.toLowerCase() || nameAndUnit(header[j]).name.toLowerCase() === name.toLowerCase();
  const listed = listedSamples(options, columns, header, named, REFERENCE_ID_NAMES);
  columns = columns.filter((j) => !listed.includes(j));
  const idColumns = columns.filter((j) => REFERENCE_ID_NAMES.has(lower[j]));
  if (!idColumns.length) {
    throw new CsvError("NO_ID_COLUMN", `A reference table needs an id column, headed id, sample, name, file or spectrum; the headers are ${quoteList(columns) || "empty"}.`);
  }
  if (idColumns.length > 1) throw new CsvError("AMBIGUOUS_ID", `Several columns could hold the ids (${quoteList(idColumns)}); keep one of them, or rename the others.`, { columns: idColumns.map((j) => header[j]) });
  const idColumn = idColumns[0];
  const roleColumns = columns.filter((j) => lower[j] === "role");
  if (roleColumns.length > 1) throw new CsvError("INVALID_CSV", "The table has more than one role column.");
  const roleColumn = roleColumns[0];
  checkBoth(options);
  const explicitClass = options.classes !== undefined ? calledSo(columns.filter((j) => j !== idColumn && j !== roleColumn), header, named, options.classes) : undefined;
  if (options.classes !== undefined && explicitClass === undefined) throw new CsvError("UNKNOWN_COLUMN", `No column is called "${options.classes}".`);
  const free = columns.filter((j) => j !== idColumn && j !== roleColumn && j !== explicitClass);
  let responses = namedResponses(options, free, header, named);
  let groupColumn;
  const groupCandidates = free.filter((j) => GROUP_NAMES.has(lower[j]) && !responses.includes(j));
  if (options.group !== undefined) {
    groupColumn = calledSo(free.filter((j) => !responses.includes(j)), header, named, options.group);
    if (groupColumn === undefined) throw new CsvError("UNKNOWN_COLUMN", `No column is called "${options.group}".`);
  } else if (groupCandidates.length > 1) {
    throw new CsvError("AMBIGUOUS_GROUP", `Several columns could define the groups (${quoteList(groupCandidates)}); keep one, or name it with { group: "..." }.`, { columns: groupCandidates.map((j) => header[j]) });
  } else groupColumn = groupCandidates[0];
  const rest = free.filter((j) => j !== groupColumn && !groupCandidates.includes(j));
  const classNamed = (j) => CLASS_NAMES.has(lower[j]);
  let classColumn = explicitClass;
  let maybeLabels = false;
  if (responses.length) {
    const others = rest.filter((j) => !responses.includes(j) && classNamed(j));
    if (classColumn === undefined && others.length === 1) classColumn = others[0];
  } else if (classColumn !== undefined) {
    // With a class column named, the response is optional.
    if (rest.length > 1) {
      throw new CsvError("AMBIGUOUS_RESPONSE", `Several columns could be the response (${quoteList(rest)})${NAME_ONE}`, { columns: rest.map((j) => header[j]), ...(groupColumn !== undefined ? { group: header[groupColumn] } : {}) });
    }
    responses = rest;
  } else {
    const classes = rest.filter(classNamed);
    if (rest.length === 2 && classes.length === 1) {
      // One class column beside one other column: the classes and the response.
      classColumn = classes[0];
      responses = rest.filter((j) => j !== classColumn);
    } else if (rest.length > 1) {
      throw new CsvError("AMBIGUOUS_RESPONSE", `Several columns could be the response (${quoteList(rest)})${NAME_ONE}`, { columns: rest.map((j) => header[j]), ...(groupColumn !== undefined ? { group: header[groupColumn] } : {}) });
    } else if (!rest.length) {
      throw new CsvError("NO_RESPONSE", "The reference table has no response column: besides the id (and role or group) it needs one column of reference values, headed with their name, e.g. \"moisture (%)\", or of class labels, headed class.");
    } else {
      responses = rest;
      maybeLabels = true;
    }
  }

  const body = rows.slice(1);
  const markSeen = markIn(delimiter, body.flatMap(({ cells }) => responses.map((j) => cells[j] ?? "")));
  const mark = markSeen ?? ".";
  const parse = numberParser(mark);
  if (maybeLabels && isLabelColumn(body, responses[0], header, parse)) [[classColumn], responses] = [responses, []];
  const ids = [];
  const q = responses.length;
  const y = new Float64Array(body.length * (q || 1)).fill(NaN);
  const roles = roleColumn !== undefined ? [] : null;
  const groups = groupColumn !== undefined ? [] : null;
  const lines = [];
  const seen = new Map();
  body.forEach(({ cells, line }, i) => {
    if (cells.length !== header.length) throw new CsvError("INVALID_CSV", `Line ${line} has ${cells.length} cells; the header has ${header.length}.`, { line });
    const id = cells[idColumn].trim();
    if (id === "") throw new CsvError("INVALID_CSV", `Line ${line} has no id.`, { line });
    const key = id.normalize("NFC");
    if (seen.has(key)) throw new CsvError("DUPLICATE_ID", `The id "${id}" appears on line ${seen.get(key)} and line ${line}.`, { id });
    seen.set(key, line);
    ids.push(id);
    responses.forEach((j, k) => {
      const value = parse(cells[j]);
      if (value === undefined) {
        const raw = cells[j].trim();
        const hint = mark === "," && DOT_DECIMAL.test(raw) ? ' (this file uses "," as decimal mark)' : mark === "." && COMMA_DECIMAL.test(raw) ? ' (this file uses "." as decimal mark)' : "";
        throw new CsvError("INVALID_NUMBER", `Line ${line}, column "${header[j]}": "${cells[j]}" is not a number${hint}.${hint ? "" : CLASS_HINT}`, { line, column: header[j] });
      }
      y[i * q + k] = value;
    });
    if (roles) {
      const role = ROLES.get(cells[roleColumn].trim().toLowerCase());
      if (!role) throw new CsvError("UNKNOWN_ROLE", `Line ${line}: role "${cells[roleColumn]}" is not calibration or test.`, { line });
      roles.push(role);
    }
    if (groups) {
      const group = cells[groupColumn].trim().normalize("NFC");
      if (group === "") throw new CsvError("INVALID_CSV", `Line ${line} has no ${header[groupColumn]}.`, { line });
      groups.push(group);
    }
    lines.push(line);
  });
  // A response that counts the rows (1, 2, 3, ...) is a sample number, as in readRows.
  if (q && options.response === undefined && isCounter(Array.from(y))) {
    const [responseColumn] = responses;
    throw new CsvError(
      "AMBIGUOUS_RESPONSE",
      `The column "${header[responseColumn]}" counts the rows (${y[0]}, ${y[1]}, ${y[2]}, ...): is it a sample number? A reference table needs one column of reference values besides id, role and group.`,
      { columns: [header[responseColumn]], counter: true },
    );
  }
  const [response, values] = referenceFields(header, responses, y);
  const classes = classFields(body, classColumn, header, q > 0);
  return {
    ids,
    ...values,
    roles,
    groups,
    groupName: groupColumn !== undefined ? header[groupColumn] : null,
    ...classes,
    ...(options.samples ? keptSamples(options, listed, columns, [idColumn, roleColumn, ...responses, groupColumn, classes.classes ? classColumn : undefined], header, body, markSeen) : {}),
    ...response,
    lines,
    delimiter,
    decimalMark: mark,
  };
}

/**
 * A table of sample ids and their batches: an id column (headed as in a
 * reference table) and one batch column, which is the column headed group,
 * batch, run or lot, the one named in { group }, or the only other one beside
 * the id and the role. Returns { ids, labels, lines, groupName }, in the
 * table's order; an id may be there twice (batches.js batchesFromTable says
 * what that means for the spectra on hand).
 */
export function readBatchTable(text, options = {}) {
  const delimiter = options.delimiter ?? detectDelimiter(text);
  const rows = splitCsv(text, delimiter);
  if (rows.length < 2) throw new CsvError("INVALID_CSV", "A table of batches needs a header row and at least one more row.");
  const header = rows[0].cells.map((h) => h.trim());
  const lower = header.map((h) => h.toLowerCase());
  const columns = header.map((_, j) => j).filter((j) => header[j] !== "");
  const names = (list) => list.map((j) => header[j]);
  const quoteList = (list) => names(list.slice(0, 5)).map((name) => `"${name}"`).join(", ") + (list.length > 5 ? `, and ${list.length - 5} more` : "");
  const numbered = columns.filter((j) => looksNumeric(header[j]));
  if (numbered.length >= 2) {
    throw new CsvError("SPECTRA_NOT_TABLE", `This is a spectra file, not a table of batches: ${numbered.length} columns are headed by numbers (${header[numbered[0]]}, ${header[numbered[1]]}, …).`, { columns: numbered.length });
  }
  const idColumns = columns.filter((j) => REFERENCE_ID_NAMES.has(lower[j]) && header[j] !== options.group);
  if (!idColumns.length) throw new CsvError("NO_ID_COLUMN", `A table of batches needs an id column, headed id, sample, name, file or spectrum; the headers are ${quoteList(columns) || "empty"}.`);
  if (idColumns.length > 1) throw new CsvError("AMBIGUOUS_ID", `Several columns could hold the ids (${quoteList(idColumns)}); keep one of them, or rename the others.`, { columns: names(idColumns) });
  const [idColumn] = idColumns;
  const free = columns.filter((j) => j !== idColumn && lower[j] !== "role");
  const headed = free.filter((j) => GROUP_NAMES.has(lower[j]));
  const candidates = options.group !== undefined ? free.filter((j) => header[j] === options.group) : headed.length ? headed : free;
  if (!candidates.length) {
    if (options.group !== undefined) throw new CsvError("UNKNOWN_COLUMN", `No column is called "${options.group}".`, { columns: names(free) });
    throw new CsvError("NO_BATCH_COLUMN", 'The table has no batch column: besides the id it needs one column of batch names, headed for example "batch".');
  }
  // (No choice of a name tells these apart.)
  if (candidates.length > 1 && new Set(names(candidates)).size === 1) throw new CsvError("AMBIGUOUS_GROUP", `${candidates.length} columns are headed "${header[candidates[0]]}": keep one of them, or give them different names.`, { columns: names(candidates) });
  if (candidates.length > 1) throw new CsvError("AMBIGUOUS_GROUP", `Several columns could hold the batches (${quoteList(candidates)}); keep one, or name it with { group: "..." }.`, { columns: names(candidates) });
  const [batchColumn] = candidates;
  const cell = ({ cells, line }, j) => {
    if (cells.length !== header.length) throw new CsvError("INVALID_CSV", `Line ${line} has ${cells.length} cells; the header has ${header.length}.`, { line });
    const value = cells[j].trim().normalize("NFC");
    if (value === "") throw new CsvError("INVALID_CSV", `Line ${line} has no ${j === idColumn ? "id" : header[j]}.`, { line });
    return value;
  };
  const body = rows.slice(1);
  return { ids: body.map((row) => cell(row, idColumn)), labels: body.map((row) => cell(row, batchColumn)), lines: body.map(({ line }) => line), groupName: header[batchColumn] };
}
