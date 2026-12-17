// Reading JCAMP-DX infrared, near-infrared, Raman and UV-Vis spectra. No DOM,
// no engine: used by patworks.js in a page, in the script cell's worker and
// under Node. Written from McDonald & Wilks, Appl. Spectrosc. 42 (1988) 151
// (JCAMP-DX 4.24) and Lampen et al., Appl. Spectrosc. 53 (1999) 72 (5.x), and
// following the PATworks MATLAB reader (+patworks/+io/readJCAMP.m) in what it
// accepts, what it refuses and in which order it checks.
//
// A file is a sequence of ##LABEL=value records grouped in blocks from
// ##TITLE= to ##END=; a compound (LINK) file nests blocks in an outer one.
// Every block that holds ##XYDATA=(X++(Y..Y)) or ##XYPOINTS=(XY..XY) gives one
// spectrum; blocks without data (the LINK block itself) are passed over; a
// ##PEAK TABLE= or ##PEAK ASSIGNMENTS= block is refused unless
// { peakTables: "skip" }. ##NTUPLES= (NMR, MS) and ##DATA TABLE= are refused.
//
// ##XYDATA= tables: each line starts with an X value (in units of ##XFACTOR=)
// followed by Y values (in units of ##YFACTOR=), in AFFN (free decimal or
// exponent numbers separated by spaces, commas or semicolons), PAC (numbers
// separated by their signs) or the ASDF compressed forms:
//   SQZ  @ A-I / a-i   a value whose first digit (0..9 / -1..-9) is the letter
//   DIF  % J-R / j-r   a difference from the previous value
//   DUP  S-Z, s        repeat count (first digit 1..9) of the previous value
//                      or difference, itself included
// After a line that ends in DIF form, the next line starts with the last Y of
// that line again (the Y check): it is compared and dropped, and the line's X
// is the X of that repeated point. A table is decoded as ASDF when it holds
// any of the letters @, %, A-D, F-Z, a-d, f-s; otherwise E and e are exponent
// marks (AFFN), unless that leaves an E or e unread: then the table is SQZ
// whose values all start with 5 or -5, and is read as such. The number of values must equal ##NPOINTS=, the first X must
// be ##FIRSTX=, the last ##LASTX=, and the X of every line must be where its
// point falls (within one X unit plus half a step); the axis is then FIRSTX to
// LASTX in NPOINTS equal steps.

export class JcampError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PatworksError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const LIMITS = Object.freeze({ characters: 64e6, rows: 200000, cells: 50e6 });

const fail = (code, message, details) => {
  throw new JcampError(code, message, details);
};

const DATA_LABELS = new Set(["XYDATA", "XYPOINTS", "PEAKTABLE", "PEAKASSIGNMENTS"]);
const UNSUPPORTED_LABELS = new Set(["NTUPLES", "DATATABLE"]);

const AFFN_TOKEN = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|\?/g;
const ASDF_TOKEN = /[@%A-Za-s]\d*(?:\.\d*)?|[+-]?(?:\d+\.?\d*|\.\d+)|\?/g;
const ASDF_MARK = /[@%A-DF-Za-df-s]/;
const SEPARATOR = /^[ \t,;]*$/;

// Token kinds: 0 number (AFFN/PAC), 1 SQZ, 2 DIF, 3 DUP, 4 missing ("?").
const NUMBER = 0;
const SQZ = 1;
const DIF = 2;
const DUP = 3;
const MISSING = 4;
const CODES = new Map();
"@ABCDEFGHI".split("").forEach((c, d) => CODES.set(c, [SQZ, d]));
"abcdefghi".split("").forEach((c, d) => CODES.set(c, [SQZ, -(d + 1)]));
"%JKLMNOPQR".split("").forEach((c, d) => CODES.set(c, [DIF, d]));
"jklmnopqr".split("").forEach((c, d) => CODES.set(c, [DIF, -(d + 1)]));
"STUVWXYZs".split("").forEach((c, d) => CODES.set(c, [DUP, d + 1]));

/** Kind and value of one token of a data table. */
function classify(token) {
  if (token === "?") return [MISSING, NaN];
  const code = CODES.get(token[0]);
  if (!code) return [NUMBER, Number(token)];
  const [kind, digit] = code;
  const magnitude = Number(String(Math.abs(digit)) + token.slice(1));
  return [kind, digit < 0 ? -magnitude : magnitude];
}

/** The tokens of one line; anything between them but blanks, commas and semicolons is refused. */
function tokenize(text, pattern, where) {
  const tokens = [];
  let end = 0;
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (!SEPARATOR.test(text.slice(end, match.index))) junk(text.slice(end, match.index), where);
    tokens.push(match[0]);
    end = match.index + match[0].length;
  }
  if (!SEPARATOR.test(text.slice(end))) junk(text.slice(end), where);
  return tokens;
}

function junk(text, where) {
  const chars = [...new Set(text.replace(/[ \t,;]/g, ""))].sort().join("");
  const error = new JcampError("JCAMP_FORMAT", `${where.block}, line ${where.line}: unexpected characters in the data table: ${chars}`, { block: where.title, line: where.line });
  error.junk = true;
  throw error;
}

const STRICT_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const INFINITE = /^[+-]?inf(inity)?$/i;

/** A header value as a number; the default when the record is absent. */
function headerNumber(block, name, fallback) {
  const text = header(block, name);
  if (text === "") return fallback;
  if (STRICT_NUMBER.test(text)) return Number(text);
  if (INFINITE.test(text)) return text.startsWith("-") ? -Infinity : Infinity;
  return fail("JCAMP_HEADER", `${block.where}: ##${name}=${text} is not a number.`, { block: block.title });
}

/** The value of a record of a block (the first if repeated), or "". */
function header(block, name) {
  return block.values.get(name) ?? "";
}

/** "Wavenumber", "cm^-1" and the like, from ##XUNITS= (as PATworks names them). */
export function axisUnits(units, dataType) {
  switch (units.replace(/\s/g, "").toUpperCase()) {
    case "1/CM":
      return { label: /RAMAN/i.test(dataType) ? "Raman shift" : "Wavenumber", unit: "cm^-1" };
    case "NANOMETERS":
    case "NM":
      return { label: "Wavelength", unit: "nm" };
    case "MICROMETERS":
    case "MICRONS":
    case "UM":
      return { label: "Wavelength", unit: "um" };
    case "SECONDS":
      return { label: "Time", unit: "s" };
    case "MINUTES":
      return { label: "Time", unit: "min" };
    case "HZ":
      return { label: "Frequency", unit: "Hz" };
    case "PPM":
      return { label: "Shift", unit: "ppm" };
    case "M/Z":
      return { label: "Mass", unit: "m/z" };
    case "":
    case "ARBITRARYUNITS":
      return { label: "Coordinate", unit: "" };
    default:
      return { label: "X", unit: units.trim() };
  }
}

/** n points from first to last in equal steps, the ends exact (as MATLAB linspace). */
export function linspace(first, last, n) {
  const axis = new Float64Array(n);
  const step = (last - first) / (n - 1);
  for (let k = 0; k < n; k++) axis[k] = first + k * step;
  axis[n - 1] = last;
  return axis;
}

/** ##LONG DATE= (yyyy/mm/dd [hh:mm:ss]) as an ISO time without zone, or null. */
function longDate(raw) {
  const parts = (raw.match(/\d+/g) ?? []).map(Number);
  if (parts.length < 3 || parts[0] < 1000) return null;
  while (parts.length < 6) parts.push(0);
  const [year, month, day, hour, minute, second] = parts;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCDate() !== day) return null; // 31 February
  const two = (v) => String(v).padStart(2, "0");
  return `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}T${two(hour)}:${two(minute)}:${two(Math.min(second, 59))}`;
}

/** Split the text into blocks (##TITLE= to ##END=), in the order their titles appear. */
function readBlocks(text, file) {
  const prefix = file ? `${file}: ` : "";
  const lines = text.split(/\r\n|\r|\n/).map((line) => line.replace(/\$\$[\s\S]*$/, "").trim());
  const first = lines.findIndex((line) => line.startsWith("##"));
  if (first < 0 || lines.slice(0, first).some((line) => line !== "")) {
    fail("JCAMP_FORMAT", `${prefix}A JCAMP-DX file starts with ##TITLE=; this file does not.`);
  }
  const open = [];
  const finished = [];
  let record = null; // the record whose continuation lines follow
  const closeRecord = () => {
    if (!record) return;
    const { block, name, value, body } = record;
    if (name === "TITLE") block.title = [value, ...body.map((b) => b.text)].join("\n");
    else if (DATA_LABELS.has(name)) block.data = body;
    else {
      const full = [value, ...body.map((b) => b.text)].join("\n");
      if (!block.values.has(name)) block.values.set(name, full);
    }
    record = null;
  };
  for (let i = first; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith("##")) {
      if (line !== "" && record) record.body.push({ text: line, line: i + 1 });
      continue;
    }
    closeRecord();
    const equals = line.indexOf("=");
    if (equals < 0) fail("JCAMP_FORMAT", `${prefix}Line ${i + 1} is a ##LABEL without "=".`, { line: i + 1 });
    const name = line.slice(2, equals).replace(/[\s\-/_]/g, "").toUpperCase();
    const value = line.slice(equals + 1).trim();
    if (name === "TITLE") {
      // Nested LINK blocks may omit ##JCAMP-DX=: they inherit it.
      const block = { title: value, version: open.length ? open[open.length - 1].version : "", values: new Map(), kind: "", form: "", data: [], unsupported: "", line: i + 1, order: i };
      open.push(block);
      record = { block, name, value, body: [] };
      continue;
    }
    if (!open.length) fail("JCAMP_FORMAT", `${prefix}Line ${i + 1}: records must follow ##TITLE= (or the file has an extra ##END=).`, { line: i + 1 });
    const block = open[open.length - 1];
    if (name === "END") {
      finished.push(open.pop());
      continue;
    }
    if (DATA_LABELS.has(name)) {
      if (block.kind !== "") fail("JCAMP_FORMAT", `${prefix}Block "${block.title}" holds more than one data table.`, { block: block.title, line: i + 1 });
      block.kind = name;
      block.form = value.replace(/ /g, "").toUpperCase();
      block.dataLine = i + 1;
    } else {
      if (UNSUPPORTED_LABELS.has(name)) block.unsupported = name;
      if (name === "JCAMPDX") block.version = value;
    }
    record = { block, name, value, body: [] };
  }
  closeRecord();
  if (open.length) fail("JCAMP_FORMAT", `${prefix}Block "${open[open.length - 1].title}" has no closing ##END=.`, { block: open[open.length - 1].title });
  finished.sort((a, b) => a.order - b.order);
  finished.forEach((block, k) => {
    block.index = k + 1;
    block.where = `${prefix}Block "${block.title}"`;
  });
  return finished;
}

function checkVersion(block) {
  const match = /^\s*\d+(\.\d*)?/.exec(block.version);
  if (!match) fail("JCAMP_HEADER", `${block.where} has no ##JCAMP-DX= version record.`, { block: block.title });
  const version = Number(match[0]);
  if (version < 4 || version >= 6) fail("JCAMP_VERSION", `${block.where}: JCAMP-DX ${block.version} is not supported (4.24 and 5.x are).`, { block: block.title });
}

function checkFactors(block, xFactor, yFactor) {
  if (!Number.isFinite(xFactor) || xFactor === 0 || !Number.isFinite(yFactor) || yFactor === 0) {
    fail("JCAMP_HEADER", `${block.where}: ##XFACTOR= and ##YFACTOR= must be finite and nonzero.`, { block: block.title });
  }
}

/** ##XYDATA=(X++(Y..Y)): the axis, the Y values and the encoding. */
function readXYData(block, budget) {
  if (block.form !== "(X++(Y..Y))") fail("JCAMP_UNSUPPORTED", `${block.where}: ##XYDATA=${block.form} is not supported; only (X++(Y..Y)).`, { block: block.title });
  const firstX = headerNumber(block, "FIRSTX", NaN);
  const lastX = headerNumber(block, "LASTX", NaN);
  const nPoints = headerNumber(block, "NPOINTS", NaN);
  const xFactor = headerNumber(block, "XFACTOR", 1);
  const yFactor = headerNumber(block, "YFACTOR", 1);
  if (!Number.isFinite(firstX) || !Number.isFinite(lastX)) fail("JCAMP_HEADER", `${block.where}: ##XYDATA= needs finite ##FIRSTX= and ##LASTX=.`, { block: block.title });
  if (!Number.isInteger(nPoints) || nPoints < 1) fail("JCAMP_HEADER", `${block.where}: ##NPOINTS= must be a positive integer.`, { block: block.title });
  checkFactors(block, xFactor, yFactor);
  if (nPoints > budget) fail("TOO_LARGE", `${block.where}: ##NPOINTS=${nPoints} is more than the ${LIMITS.cells} values a dataset may hold.`, { block: block.title });

  let decoded;
  try {
    decoded = decodeXYData(block, nPoints, null);
  } catch (error) {
    // A SQZ table whose values all start with 5 or -5 has no letter but E
    // and e, and looks like AFFN with exponents until a stray E or e is left
    // over: then it is read again as ASDF (PATworks refuses it).
    if (error.code !== "JCAMP_FORMAT" || !error.junk || !block.data.some(({ text }) => /[Ee]/.test(text))) throw error;
    decoded = decodeXYData(block, nPoints, "ASDF");
  }
  const { values, lines, lastPoint, encoding } = decoded;
  if (values.length !== nPoints) {
    fail("JCAMP_NPOINTS", `${block.where}: ##NPOINTS=${nPoints} but the data table holds ${values.length} values.`, { block: block.title });
  }
  const deltaX = (lastX - firstX) / Math.max(nPoints - 1, 1);
  const tolerance = Math.abs(xFactor) + Math.abs(deltaX) / 2 + 1e-9 * Math.max(Math.abs(firstX), Math.abs(lastX));
  const actual = (line) => line.x * xFactor;
  const expected = (line) => firstX + (line.point - 1) * deltaX;
  const head = lines[0];
  if (!(Math.abs(actual(head) - expected(head)) <= tolerance)) {
    fail("JCAMP_FIRSTX", `${block.where}: the first X value (${actual(head)}) does not match ##FIRSTX=${firstX}.`, { block: block.title, line: head.line });
  }
  const tail = lines[lines.length - 1];
  const finalX = actual(tail) + (lastPoint - tail.point) * deltaX;
  if (!(Math.abs(finalX - lastX) <= tolerance)) {
    fail("JCAMP_LASTX", `${block.where}: the data end at X = ${finalX}, not at ##LASTX=${lastX}.`, { block: block.title, line: tail.line });
  }
  for (const line of lines) {
    if (!(Math.abs(actual(line) - expected(line)) <= tolerance)) {
      fail(
        "JCAMP_XCHECK",
        `${block.where}: the data line at file line ${line.line} starts at X = ${actual(line)}, but its point ${line.point} should be at X = ${expected(line)} (missing or extra values?).`,
        { block: block.title, line: line.line },
      );
    }
  }
  const y = new Float64Array(nPoints);
  for (let k = 0; k < nPoints; k++) y[k] = values[k] * yFactor;
  return { axis: linspace(firstX, lastX, nPoints), y, encoding };
}

/**
 * Decode the lines of an ##XYDATA= table: DUP expansion, DIF sums, Y checks.
 * Returns the values (before ##YFACTOR=), and per line its X and the
 * one-based number of the point that X belongs to.
 */
function decodeXYData(block, nPoints, forced) {
  const table = block.data;
  if (!table.length) fail("JCAMP_FORMAT", `${block.where}: the ##XYDATA= table is empty.`, { block: block.title });
  const encoding = forced ?? (table.some(({ text }) => ASDF_MARK.test(text)) ? "ASDF" : "AFFN");
  const pattern = encoding === "ASDF" ? ASDF_TOKEN : AFFN_TOKEN;
  // At most one value per line is a Y check: more raw values than that
  // cannot match ##NPOINTS=, so stop before expanding them (a DUP count of
  // 10^12 must not fill the memory).
  const ceiling = nPoints + table.length;
  const values = [];
  const lines = [];
  let raw = 0;
  let previous = null; // { kind, value } of the last Y of the line before
  let tokensSeen = false;
  for (const { text, line } of table) {
    const tokens = tokenize(text, pattern, { block: block.where, title: block.title, line });
    if (!tokens.length) continue;
    tokensSeen = true;
    const [xKind, x] = classify(tokens[0]);
    if (xKind !== NUMBER) fail("JCAMP_FORMAT", `${block.where}, line ${line}: every data line must start with an X value.`, { block: block.title, line });
    if (tokens.length === 1) continue; // an X without Y values (as PATworks: ignored)
    // Expand DUP into the kinds and values it repeats, once the line's DUPs
    // are known to be well placed.
    const classified = tokens.map(classify);
    for (let t = 1; t < tokens.length; t++) {
      if (classified[t][0] === DUP && (t === 1 || classified[t - 1][0] === DUP)) {
        fail("JCAMP_COMPRESSION", `${block.where}, line ${line}: a DUP character must follow a value on the same line.`, { block: block.title, line });
      }
    }
    for (let t = 1; t < tokens.length; t++) {
      const [kind, value] = classified[t];
      if (kind === DUP && !(Number.isInteger(value) && value >= 1)) {
        fail("JCAMP_COMPRESSION", `${block.where}, line ${line}: DUP counts must be positive integers.`, { block: block.title, line });
      }
    }
    const kinds = [];
    const numbers = [];
    for (let t = 1; t < tokens.length; t++) {
      const [kind, value] = classified[t];
      if (kind === DUP) {
        raw += value - 1;
        if (raw > ceiling) break;
        const lastKind = kinds[kinds.length - 1];
        const lastValue = numbers[numbers.length - 1];
        for (let r = 1; r < value; r++) {
          kinds.push(lastKind);
          numbers.push(lastValue);
        }
      } else {
        raw++;
        if (raw > ceiling) break;
        kinds.push(kind);
        numbers.push(value);
      }
    }
    if (raw > ceiling) {
      fail("JCAMP_NPOINTS", `${block.where}: ##NPOINTS=${nPoints} but the data table holds more values (line ${line}).`, { block: block.title, line });
    }
    if (kinds[0] === DIF) fail("JCAMP_COMPRESSION", `${block.where}, line ${line}: a data line cannot start with a DIF value.`, { block: block.title, line });
    // DIF: running sums from the last absolute value.
    const ys = new Array(kinds.length);
    let current = NaN;
    for (let k = 0; k < kinds.length; k++) {
      current = kinds[k] === DIF ? current + numbers[k] : numbers[k];
      ys[k] = current;
    }
    // Y check: after a line that ends in DIF form, this line repeats its last value.
    const checked = previous !== null && previous.kind === DIF;
    if (checked) {
      const same = Math.abs(ys[0] - previous.value) <= 1e-9 * Math.max(1, Math.abs(previous.value)) || (Number.isNaN(ys[0]) && Number.isNaN(previous.value));
      if (!same) {
        fail(
          "JCAMP_YCHECK",
          `${block.where}, line ${line}: the Y check value (${ys[0]}) differs from the last value of the line before (${previous.value}).`,
          { block: block.title, line },
        );
      }
    }
    lines.push({ x, point: values.length + 1 - (checked ? 1 : 0), line });
    for (let k = checked ? 1 : 0; k < ys.length; k++) values.push(ys[k]);
    previous = { kind: kinds[kinds.length - 1], value: ys[ys.length - 1] };
  }
  if (!tokensSeen) fail("JCAMP_FORMAT", `${block.where}: the ##XYDATA= table holds no values.`, { block: block.title });
  if (!lines.length) fail("JCAMP_FORMAT", `${block.where}: the ##XYDATA= table holds no Y values.`, { block: block.title });
  // The last line's values end the table: the last point is the last value.
  return { values, lines, lastPoint: values.length, encoding };
}

/** ##XYPOINTS=(XY..XY): explicit X,Y pairs. */
function readXYPoints(block, budget) {
  if (block.form !== "(XY..XY)") fail("JCAMP_UNSUPPORTED", `${block.where}: ##XYPOINTS=${block.form} is not supported; only (XY..XY).`, { block: block.title });
  const xFactor = headerNumber(block, "XFACTOR", 1);
  const yFactor = headerNumber(block, "YFACTOR", 1);
  checkFactors(block, xFactor, yFactor);
  const tokens = [];
  for (const { text, line } of block.data) {
    for (const token of tokenize(text, AFFN_TOKEN, { block: block.where, title: block.title, line })) tokens.push(token);
    if (tokens.length > 2 * budget) fail("TOO_LARGE", `${block.where}: more than ${LIMITS.cells} points.`, { block: block.title });
  }
  if (!tokens.length || tokens.length % 2 !== 0) fail("JCAMP_FORMAT", `${block.where}: ##XYPOINTS= needs complete X,Y pairs.`, { block: block.title });
  const n = tokens.length / 2;
  const axis = new Float64Array(n);
  const y = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    axis[k] = Number(tokens[2 * k]) * xFactor;
    y[k] = Number(tokens[2 * k + 1]) * yFactor;
    if (!Number.isFinite(axis[k])) fail("JCAMP_FORMAT", `${block.where}: every X value of ##XYPOINTS= must be finite.`, { block: block.title });
  }
  const nPoints = headerNumber(block, "NPOINTS", n);
  if (nPoints !== n) fail("JCAMP_NPOINTS", `${block.where}: ##NPOINTS=${nPoints} but the table holds ${n} points.`, { block: block.title });
  let largest = 0;
  for (const x of axis) largest = Math.max(largest, Math.abs(x));
  const tolerance = Math.abs(xFactor) + 1e-9 * largest;
  const firstX = headerNumber(block, "FIRSTX", axis[0]);
  const lastX = headerNumber(block, "LASTX", axis[n - 1]);
  if (!(Math.abs(firstX - axis[0]) <= tolerance)) fail("JCAMP_FIRSTX", `${block.where}: the first X value (${axis[0]}) does not match ##FIRSTX=${firstX}.`, { block: block.title });
  if (!(Math.abs(lastX - axis[n - 1]) <= tolerance)) fail("JCAMP_LASTX", `${block.where}: the last X value (${axis[n - 1]}) does not match ##LASTX=${lastX}.`, { block: block.title });
  return { axis, y };
}

/**
 * Every spectrum of one JCAMP-DX file.
 * options: { peakTables: "error" | "skip", file (name, for messages),
 *            cells (values still allowed), rows (rows still allowed) }
 * Returns { axis, axisLabel, axisUnit, spectra: [{ y, title, block,
 * dataType, yUnits, encoding, date, timestamp }], title, version,
 * skippedPeakTables }.
 */
export function readJcamp(text, options = {}) {
  const file = options.file ?? null;
  const prefix = file ? `${file}: ` : "";
  if (typeof text !== "string") fail("NO_TEXT", `${prefix}a JCAMP-DX file must be given as text.`);
  if (text.length > LIMITS.characters) fail("TOO_LARGE", `${prefix}The file has ${text.length} characters; the limit is ${LIMITS.characters}.`);
  if (text.includes("\u0000")) fail("ENCODING", `${prefix}The file contains NUL characters: it is not a JCAMP-DX text file (or it is UTF-16; JCAMP-DX is ASCII).`);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const peakTables = options.peakTables ?? "error";
  if (peakTables !== "error" && peakTables !== "skip") fail("INVALID_OPTION", `peakTables must be "error" or "skip", not "${peakTables}".`);
  let cells = options.cells ?? LIMITS.cells;
  let rows = options.rows ?? LIMITS.rows;

  const blocks = readBlocks(text, file);
  const spectra = [];
  let axis = null;
  let axisLabel = "";
  let axisUnit = "";
  let skipped = 0;
  for (const block of blocks) {
    if (block.unsupported) {
      fail("JCAMP_UNSUPPORTED", `${block.where} uses ##${block.unsupported}=, which is not supported (only ##XYDATA= and ##XYPOINTS= spectra are).`, { block: block.title });
    }
    if (block.kind === "") continue;
    if (block.kind.startsWith("PEAK")) {
      if (peakTables === "error") {
        fail(
          "JCAMP_PEAK_TABLE",
          `${block.where} is a peak table, not a continuous spectrum, and cannot be analysed as one. Pass { peakTables: "skip" } to read the file's other spectra.`,
          { block: block.title },
        );
      }
      skipped++;
      continue;
    }
    checkVersion(block);
    if (rows < 1) fail("TOO_LARGE", `${prefix}More than ${LIMITS.rows} spectra.`);
    const read = block.kind === "XYDATA" ? readXYData(block, cells) : { ...readXYPoints(block, cells), encoding: "AFFN" };
    const units = axisUnits(header(block, "XUNITS"), header(block, "DATATYPE"));
    if (axis === null) {
      axis = read.axis;
      axisLabel = units.label;
      axisUnit = units.unit;
    } else if (!sameAxis(axis, read.axis) || units.unit !== axisUnit) {
      fail(
        "AXIS_MISMATCH",
        `${block.where} has a different axis from the first spectrum of the file. Spectra are not resampled: read the blocks as separate datasets.`,
        { block: block.title },
      );
    }
    cells -= read.y.length;
    rows--;
    const dateRaw = header(block, "LONGDATE") || `${header(block, "DATE")} ${header(block, "TIME")}`.trim();
    spectra.push({
      y: read.y,
      title: block.title,
      block: block.index,
      dataType: header(block, "DATATYPE"),
      yUnits: header(block, "YUNITS"),
      encoding: read.encoding,
      date: dateRaw,
      timestamp: header(block, "LONGDATE") ? longDate(header(block, "LONGDATE")) : null,
      records: Object.fromEntries([...block.values]),
    });
  }
  if (!spectra.length) {
    const hint = skipped ? ` (${skipped} peak-table block${skipped > 1 ? "s" : ""} skipped)` : "";
    fail("JCAMP_NO_DATA", `${prefix}The file holds no ##XYDATA= or ##XYPOINTS= spectrum${hint}.`);
  }
  return { axis, axisLabel, axisUnit, spectra, title: blocks[0].title, version: blocks[0].version, skippedPeakTables: skipped };
}

/** Identical axes: same length, same numbers. */
export function sameAxis(a, b) {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}
