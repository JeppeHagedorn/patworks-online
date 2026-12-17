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
// whose values all start with 5 or -5, and is read as such (PATworks refuses
// it). The number of values must equal ##NPOINTS=, the first X must be
// ##FIRSTX=, the last ##LASTX=, and the X of every line must be where its
// point falls (within one X unit plus half a step); the axis is then FIRSTX to
// LASTX in NPOINTS steps, as MATLAB's linspace computes them.
//
// Memory: the text is never split into lines or tokens; a table is decoded
// straight into one Float64Array of at most ##NPOINTS= values.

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

// The kind and value of the last token classified (no array per token).
let tokenKind = NUMBER;
let tokenValue = 0;

/** Classify one token of a data table into tokenKind and tokenValue. */
function classify(token) {
  if (token === "?") {
    tokenKind = MISSING;
    tokenValue = NaN;
    return;
  }
  const code = CODES.get(token[0]);
  if (!code) {
    tokenKind = NUMBER;
    tokenValue = Number(token);
    return;
  }
  const [kind, digit] = code;
  const magnitude = Number(String(Math.abs(digit)) + token.slice(1));
  tokenKind = kind;
  tokenValue = digit < 0 ? -magnitude : magnitude;
}

/** True when text[from, to) holds only blanks, commas and semicolons. */
function separators(text, from, to) {
  for (let i = from; i < to; i++) {
    const c = text.charCodeAt(i);
    if (c !== 32 && c !== 9 && c !== 44 && c !== 59) return false;
  }
  return true;
}

function junk(text, where, line) {
  const chars = [...new Set(text.replace(/[ \t,;]/g, ""))].sort().join("");
  const error = new JcampError("JCAMP_FORMAT", `${where.where}, line ${line}: unexpected characters in the data table: ${chars}`, { block: where.title, line });
  error.junk = true;
  throw error;
}

const BREAK = /\r\n|\r|\n/g;
/**
 * Additions a table may spend on DIF runs past ##NPOINTS= (a refused file:
 * only its error code depends on them). Up to this many, the running value
 * is summed value by value, bit for bit as PATworks; beyond, in one step.
 */
const FAST_FORWARD = 2 ** 24;

/**
 * Visit the lines of text[start, end) without splitting the text:
 * visit(line, number, lineStart, nextLineStart), where line has its $$
 * comment and surrounding blanks removed. Stops when visit returns false.
 */
function eachLine(text, start, end, firstNumber, visit) {
  let position = start;
  let number = firstNumber;
  while (position < end) {
    BREAK.lastIndex = position;
    const match = BREAK.exec(text);
    const inside = match !== null && match.index < end;
    const stop = inside ? match.index : end;
    const next = inside ? match.index + match[0].length : end;
    let line = text.slice(position, stop);
    const comment = line.indexOf("$$");
    if (comment >= 0) line = line.slice(0, comment);
    if (visit(line.trim(), number, position, next) === false) return;
    position = next;
    number++;
  }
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

/**
 * n points from first to last, bit for bit as MATLAB's linspace.m (which
 * PATworks uses): first + (k*(last-first))/(n-1), with its two branches for
 * overflow, the ends set exactly, and every point first when first equals
 * last. (NumPy's linspace computes first + k*((last-first)/(n-1)), which
 * differs in the last bit at many points of an axis with an inexact step.)
 */
export function linspace(first, last, n) {
  const axis = new Float64Array(n);
  const n1 = n - 1;
  const d = last - first;
  if (Math.abs(d * (n1 - 1)) === Infinity) {
    if (Math.abs(d) === Infinity) for (let k = 0; k < n; k++) axis[k] = first + (last / n1) * k - (first / n1) * k;
    else for (let k = 0; k < n; k++) axis[k] = first + k * (d / n1);
  } else {
    for (let k = 0; k < n; k++) axis[k] = first + (k * d) / n1;
  }
  if (n > 0) {
    if (first === last) axis.fill(first);
    else {
      axis[0] = first;
      axis[n1] = last;
    }
  }
  return axis;
}

/** Milliseconds (UTC clock) of a calendar time, or null for a day the month does not have. Years 0-99 are years 0-99. */
export function calendarTime(year, month, day, hour, minute, second) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null; // 31 February
  date.setUTCHours(hour, minute, second, 0); // second 60 rolls over, as MATLAB's datetime does
  return date.getTime();
}

/**
 * "yyyy-mm-ddThh:mm:ss.sss" (no zone) of a time in ms, whole milliseconds
 * with the rest cut off (toward the earlier time, never rounded up, so
 * 23:59:59.9996 stays on its day: as the OPUS reader and MATLAB's datetime
 * display do); a year outside 0000-9999 in ISO 8601's expanded form
 * ("+014702-..." or "-001143-...", as Date.toISOString writes it); null
 * outside what a Date can hold.
 */
export function isoTime(ms) {
  if (ms === null || !Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return null;
  return new Date(Math.floor(ms)).toISOString().slice(0, -1);
}

/** ##LONG DATE= (yyyy/mm/dd [hh:mm:ss]) as an ISO time without zone, or null. */
function longDate(raw) {
  const parts = (raw.match(/\d+/g) ?? []).map(Number);
  if (parts.length < 3 || parts[0] < 1000) return null;
  while (parts.length < 6) parts.push(0);
  const [year, month, day, hour, minute, second] = parts;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
  return isoTime(calendarTime(year, month, day, hour, minute, second));
}

/**
 * Split the text into blocks (##TITLE= to ##END=), in the order their titles
 * appear. A data table is kept as its place in the text, not as lines.
 */
function readBlocks(text, file) {
  const prefix = file ? `${file}: ` : "";
  const open = [];
  const finished = [];
  let started = false;
  let record = null; // the record whose continuation lines follow
  const closeRecord = (at) => {
    if (!record) return;
    const { block, name, value, body } = record;
    if (record.data) block.data.end = at;
    else if (name === "TITLE") block.title = [value, ...body].join("\n");
    else if (!block.values.has(name)) block.values.set(name, [value, ...body].join("\n"));
    record = null;
  };
  eachLine(text, 0, text.length, 1, (line, number, lineStart, next) => {
    if (!started) {
      if (line === "") return;
      if (!line.startsWith("##")) fail("JCAMP_FORMAT", `${prefix}A JCAMP-DX file starts with ##TITLE=; this file does not.`);
      started = true;
    }
    if (!line.startsWith("##")) {
      if (line !== "" && record && !record.data) record.body.push(line);
      return;
    }
    closeRecord(lineStart);
    const equals = line.indexOf("=");
    if (equals < 0) fail("JCAMP_FORMAT", `${prefix}Line ${number} is a ##LABEL without "=".`, { line: number });
    const name = line.slice(2, equals).replace(/[\s\-/_]/g, "").toUpperCase();
    const value = line.slice(equals + 1).trim();
    if (name === "TITLE") {
      // Nested LINK blocks may omit ##JCAMP-DX=: they inherit it.
      const block = { title: value, version: open.length ? open[open.length - 1].version : "", values: new Map(), kind: "", form: "", data: null, unsupported: "", line: number, order: number };
      open.push(block);
      record = { block, name, value, body: [] };
      return;
    }
    if (!open.length) fail("JCAMP_FORMAT", `${prefix}Line ${number}: records must follow ##TITLE= (or the file has an extra ##END=).`, { line: number });
    const block = open[open.length - 1];
    if (name === "END") {
      finished.push(open.pop());
      return;
    }
    if (DATA_LABELS.has(name)) {
      if (block.kind !== "") fail("JCAMP_FORMAT", `${prefix}Block "${block.title}" holds more than one data table.`, { block: block.title, line: number });
      block.kind = name;
      block.form = value.replace(/ /g, "").toUpperCase();
      block.data = { start: next, end: text.length, line: number + 1 };
      record = { block, name, value, data: true };
      return;
    }
    if (UNSUPPORTED_LABELS.has(name)) block.unsupported = name;
    if (name === "JCAMPDX") block.version = value;
    record = { block, name, value, body: [] };
  });
  if (!started) fail("JCAMP_FORMAT", `${prefix}A JCAMP-DX file starts with ##TITLE=; this file does not.`);
  closeRecord(text.length);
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
function readXYData(text, block, budget) {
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

  const deltaX = (lastX - firstX) / Math.max(nPoints - 1, 1);
  const geometry = { xFactor, firstX, deltaX, tolerance: Math.abs(xFactor) + Math.abs(deltaX) / 2 + 1e-9 * Math.max(Math.abs(firstX), Math.abs(lastX)) };
  let decoded;
  try {
    decoded = decodeXYData(text, block, nPoints, null, geometry);
  } catch (error) {
    // A SQZ table whose values all start with 5 or -5 has no letter but E
    // and e, and looks like AFFN with exponents until a stray E or e is left
    // over: then it is read again as ASDF. PATworks refuses such a table
    // (README, "Differences from PATworks").
    if (error.code !== "JCAMP_FORMAT" || !error.junk) throw error;
    let letters = false;
    eachLine(text, block.data.start, block.data.end, block.data.line, (line) => !(letters = /[Ee]/.test(line)));
    if (!letters) throw error;
    decoded = decodeXYData(text, block, nPoints, "ASDF", geometry);
  }
  const { values, count, head, tail, bad, encoding } = decoded;
  if (count !== nPoints) {
    fail("JCAMP_NPOINTS", `${block.where}: ##NPOINTS=${nPoints} but the data table holds ${count} values.`, { block: block.title });
  }
  const actual = (line) => line.x * xFactor;
  const expected = (line) => firstX + (line.point - 1) * deltaX;
  if (!(Math.abs(actual(head) - expected(head)) <= geometry.tolerance)) {
    fail("JCAMP_FIRSTX", `${block.where}: the first X value (${actual(head)}) does not match ##FIRSTX=${firstX}.`, { block: block.title, line: head.line });
  }
  const finalX = actual(tail) + (count - tail.point) * deltaX;
  if (!(Math.abs(finalX - lastX) <= geometry.tolerance)) {
    fail("JCAMP_LASTX", `${block.where}: the data end at X = ${finalX}, not at ##LASTX=${lastX}.`, { block: block.title, line: tail.line });
  }
  if (bad) {
    fail(
      "JCAMP_XCHECK",
      `${block.where}: the data line at file line ${bad.line} starts at X = ${actual(bad)}, but its point ${bad.point} should be at X = ${expected(bad)} (missing or extra values?).`,
      { block: block.title, line: bad.line },
    );
  }
  for (let k = 0; k < nPoints; k++) values[k] *= yFactor;
  return { axis: linspace(firstX, lastX, nPoints), y: values, encoding };
}

/**
 * Decode an ##XYDATA= table straight into one Float64Array of at most
 * NPOINTS values (grown by doubling): DUP expansion, DIF sums and Y checks in
 * place, with no per-token or per-line arrays. Two passes over the lines, so
 * that errors come in PATworks' order (jcampParse.m tokenizes the whole
 * table, then checks it, then the Y checks, then the count): the first pass
 * checks every line's tokens, the second decodes. Values past ##NPOINTS= are
 * not kept, but the table is still read to its end for its Y checks; a DUP
 * count past it is applied at once, not value by value (a count of 10^12
 * neither fills the memory nor takes hours). Per line only its X and point
 * are checked as it goes (the first line that is out of step is kept).
 */
function decodeXYData(text, block, nPoints, forced, geometry) {
  const { start, end, line: firstLine } = block.data;
  const where = { where: block.where, title: block.title };
  let filled = false;
  let marked = false;
  eachLine(text, start, end, firstLine, (line) => {
    if (line === "") return true;
    filled = true;
    marked = ASDF_MARK.test(line);
    return !marked;
  });
  if (!filled) fail("JCAMP_FORMAT", `${block.where}: the ##XYDATA= table is empty.`, { block: block.title });
  const encoding = forced ?? (marked ? "ASDF" : "AFFN");
  const pattern = encoding === "ASDF" ? ASDF_TOKEN : AFFN_TOKEN;

  // Pass 1: the first problem of each kind, raised in PATworks' order.
  let junkAt = null;
  let notX = 0;
  let misplacedDup = 0;
  let badCount = 0;
  let difFirst = 0;
  let tokens = 0;
  let yLines = 0;
  eachLine(text, start, end, firstLine, (line, number) => {
    if (line === "") return;
    let n = 0;
    let after = 0;
    let previous = -1;
    pattern.lastIndex = 0;
    for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
      if (!separators(line, after, match.index)) {
        junkAt ??= { text: line.slice(after, match.index), number };
        return;
      }
      after = match.index + match[0].length;
      classify(match[0]);
      if (n === 0) {
        if (tokenKind !== NUMBER) notX ||= number;
      } else {
        if (tokenKind === DUP && (n === 1 || previous === DUP)) misplacedDup ||= number;
        if (tokenKind === DUP && !(Number.isInteger(tokenValue) && tokenValue >= 1)) badCount ||= number;
        if (n === 1 && tokenKind === DIF) difFirst ||= number;
        previous = tokenKind;
      }
      n++;
    }
    if (!separators(line, after, line.length)) {
      junkAt ??= { text: line.slice(after), number };
      return;
    }
    tokens += n;
    if (n > 1) yLines++;
  });
  if (junkAt) junk(junkAt.text, where, junkAt.number);
  if (!tokens) fail("JCAMP_FORMAT", `${block.where}: the ##XYDATA= table holds no values.`, { block: block.title });
  if (notX) fail("JCAMP_FORMAT", `${block.where}, line ${notX}: every data line must start with an X value.`, { block: block.title, line: notX });
  if (!yLines) fail("JCAMP_FORMAT", `${block.where}: the ##XYDATA= table holds no Y values.`, { block: block.title });
  if (misplacedDup) fail("JCAMP_COMPRESSION", `${block.where}, line ${misplacedDup}: a DUP character must follow a value on the same line.`, { block: block.title, line: misplacedDup });
  if (badCount) fail("JCAMP_COMPRESSION", `${block.where}, line ${badCount}: DUP counts must be positive integers.`, { block: block.title, line: badCount });
  if (difFirst) fail("JCAMP_COMPRESSION", `${block.where}, line ${difFirst}: a data line cannot start with a DIF value.`, { block: block.title, line: difFirst });

  // Pass 2: decode.
  let values = new Float64Array(Math.min(nPoints, 1 << 16));
  let count = 0;
  let overflow = 0; // the line of the first value past ##NPOINTS=
  // Additions spent on DIF runs past ##NPOINTS= (see FAST_FORWARD).
  let forwarded = 0;
  let head = null;
  let bad = null;
  let tailX = NaN;
  let tailPoint = 0;
  let tailLine = 0;
  let previousKind = -1; // kind and value of the last Y of the line before
  let previousValue = NaN;
  // State of the line being decoded.
  let lineNumber = 0;
  let checked = false;
  let index = 0;
  let current = NaN;
  const emit = (kind, value) => {
    current = kind === DIF ? current + value : value;
    if (index++ === 0 && checked) {
      const same = Math.abs(current - previousValue) <= 1e-9 * Math.max(1, Math.abs(previousValue)) || (Number.isNaN(current) && Number.isNaN(previousValue));
      if (!same) {
        fail("JCAMP_YCHECK", `${block.where}, line ${lineNumber}: the Y check value (${current}) differs from the last value of the line before (${previousValue}).`, { block: block.title, line: lineNumber });
      }
      return;
    }
    if (overflow) return;
    if (count === values.length) {
      if (count >= nPoints) {
        overflow = lineNumber;
        return;
      }
      const larger = new Float64Array(Math.min(nPoints, 2 * values.length));
      larger.set(values);
      values = larger;
    }
    values[count++] = current;
  };
  eachLine(text, start, end, firstLine, (line, number) => {
    if (line === "") return;
    pattern.lastIndex = 0;
    let match = pattern.exec(line);
    if (!match) return;
    classify(match[0]);
    const x = tokenValue;
    match = pattern.exec(line);
    if (!match) return; // an X without Y values (as PATworks: passed over)
    // After a line that ends in DIF form, this line's first value repeats
    // that line's last (the Y check) and is not kept.
    lineNumber = number;
    checked = previousKind === DIF;
    index = 0;
    current = NaN;
    const point = count + 1 - (checked ? 1 : 0);
    let lastKind = -1;
    let lastValue = NaN;
    for (; match; match = pattern.exec(line)) {
      classify(match[0]);
      if (tokenKind === DUP) {
        let r = 1;
        for (; r < tokenValue && !overflow; r++) emit(lastKind, lastValue);
        if (r < tokenValue) {
          // Past ##NPOINTS=: nothing is kept, only the running value the
          // Y check needs. A DIF run is added value by value, as PATworks'
          // cumsum does, so the Y check sees the same rounding; past
          // FAST_FORWARD additions in all, the rest is one multiply.
          const rest = tokenValue - r;
          if (lastKind !== DIF) current = lastValue;
          else if (forwarded + rest <= FAST_FORWARD) {
            for (let s = 0; s < rest; s++) current += lastValue;
            forwarded += rest;
          } else current += lastValue * rest;
          index += rest;
        }
      } else {
        lastKind = tokenKind;
        lastValue = tokenValue;
        emit(lastKind, lastValue);
      }
    }
    previousKind = lastKind;
    previousValue = current;
    const info = { x, point, line: number };
    head ??= info;
    tailX = x;
    tailPoint = point;
    tailLine = number;
    if (!bad && !(Math.abs(x * geometry.xFactor - (geometry.firstX + (point - 1) * geometry.deltaX)) <= geometry.tolerance)) bad = info;
  });
  if (overflow) fail("JCAMP_NPOINTS", `${block.where}: ##NPOINTS=${nPoints} but the data table holds more values (from line ${overflow}).`, { block: block.title, line: overflow });
  return { values, count, head, tail: { x: tailX, point: tailPoint, line: tailLine }, bad, encoding };
}

/** ##XYPOINTS=(XY..XY): explicit X,Y pairs, read into growing Float64Arrays. */
function readXYPoints(text, block, budget) {
  if (block.form !== "(XY..XY)") fail("JCAMP_UNSUPPORTED", `${block.where}: ##XYPOINTS=${block.form} is not supported; only (XY..XY).`, { block: block.title });
  const xFactor = headerNumber(block, "XFACTOR", 1);
  const yFactor = headerNumber(block, "YFACTOR", 1);
  checkFactors(block, xFactor, yFactor);
  const where = { where: block.where, title: block.title };
  let xs = new Float64Array(256);
  let ys = new Float64Array(256);
  let tokens = 0;
  eachLine(text, block.data.start, block.data.end, block.data.line, (line, number) => {
    if (line === "") return;
    let after = 0;
    AFFN_TOKEN.lastIndex = 0;
    for (let match = AFFN_TOKEN.exec(line); match; match = AFFN_TOKEN.exec(line)) {
      if (!separators(line, after, match.index)) junk(line.slice(after, match.index), where, number);
      after = match.index + match[0].length;
      const k = tokens >> 1;
      if (k >= budget) fail("TOO_LARGE", `${block.where}: more than ${LIMITS.cells} points.`, { block: block.title });
      if (k === xs.length) {
        const larger = (array) => {
          const out = new Float64Array(2 * array.length);
          out.set(array);
          return out;
        };
        xs = larger(xs);
        ys = larger(ys);
      }
      const value = match[0] === "?" ? NaN : Number(match[0]);
      if (tokens % 2 === 0) xs[k] = value;
      else ys[k] = value;
      tokens++;
    }
    if (!separators(line, after, line.length)) junk(line.slice(after), where, number);
  });
  if (!tokens || tokens % 2 !== 0) fail("JCAMP_FORMAT", `${block.where}: ##XYPOINTS= needs complete X,Y pairs.`, { block: block.title });
  const n = tokens / 2;
  const axis = xs.length === n ? xs : xs.slice(0, n);
  const y = ys.length === n ? ys : ys.slice(0, n);
  for (let k = 0; k < n; k++) {
    axis[k] *= xFactor;
    y[k] *= yFactor;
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
    const read = block.kind === "XYDATA" ? readXYData(text, block, cells) : { ...readXYPoints(text, block, cells), encoding: "AFFN" };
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
