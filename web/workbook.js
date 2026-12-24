// Excel workbooks (.xlsx, .xlsm): the cells of a sheet. Office Open XML,
// a zip of XML parts. No library: the zip is read here and its parts unpacked with the platform's DecompressionStream
// ("deflate-raw"; Safari 16.4, Chrome 103, Node 21); the XML of the parts
// is read by a small scanner that knows only what a worksheet needs.
// patworks.js (pw.datasets.fromXLSX, importSpectra) loads this file when the
// first workbook is read: the start of the page does not need it.
//
// What it gives is what MATLAB's readtable takes from a sheet: the cells of
// the sheet's used range as text, row by row, for tidyTable to read as it
// reads a CSV file. A number is its shortest round-trip text (so the
// table reads back the very double the file holds); a number in a date or
// time format is the date (ISO 8601: "2024-03-01", "2024-03-01T08:30:00",
// "08:30:00" for a time of day), as readtable reads it as a datetime: not
// a number, so a spectrum or response column of dates is refused; TRUE and
// FALSE are 1 and 0, but a column of TRUE/FALSE only is refused as a
// spectrum or response column (readtable's logical, not isnumeric: the
// booleans readWorkbook returns); an error cell (#N/A, #DIV/0!) and a formula without a
// cached value are empty (missing). Text is the shared or inline string.
// Rows without any cell are skipped, and the range starts at the first row
// and column that hold a cell, as readtable finds the data.
//
// Not read: the legacy binary .xls (BIFF) and .xlsb, encrypted workbooks,
// ZIP64 archives and compression other than deflate (Excel writes none of
// these for .xlsx). Each is refused with its own message.

import { TableError, XLSX_LIMITS } from "./table.js";

const fail = (code, message, details) => {
  throw new TableError(code, message, details);
};
const corrupt = (what) => fail("INVALID_XLSX", `The workbook is damaged or not an Excel workbook: ${what}.`);

// ------------------------------------------------------------------- zip

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 16777216;

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** The entries of a zip archive by lower-case name: { name, method, flags, crc, compressed, size, offset }. */
function zipEntries(bytes) {
  if (bytes.length >= 8 && u32(bytes, 0) === 0xe011cfd0 && u32(bytes, 4) === 0xe11ab1a1) {
    fail("XLSX_UNSUPPORTED", "This is a legacy binary Excel file (.xls) or a password-protected workbook (both are OLE containers): save it in Excel as an Excel Workbook (.xlsx), without a password.");
  }
  if (bytes.length < 22 || u32(bytes, 0) !== 0x04034b50) {
    fail("INVALID_XLSX", "This is not an Excel workbook (.xlsx): it does not start as a zip archive does. A CSV or text file is read with fromTable.");
  }
  // The end-of-central-directory record: the last one whose comment ends the file.
  let end = -1;
  for (let o = bytes.length - 22; o >= Math.max(0, bytes.length - 65557); o--) {
    if (u32(bytes, o) === 0x06054b50 && o + 22 + u16(bytes, o + 20) <= bytes.length) {
      end = o;
      break;
    }
  }
  if (end < 0) corrupt("its zip directory is missing (is the file cut short?)");
  const count = u16(bytes, end + 10);
  const size = u32(bytes, end + 12);
  const start = u32(bytes, end + 16);
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) fail("XLSX_UNSUPPORTED", "The workbook is a ZIP64 archive, which is not read; save it again from Excel.");
  if (start + size > end) corrupt("its zip directory lies outside the file");
  const entries = new Map();
  const decoder = new TextDecoder("utf-8");
  let o = start;
  for (let k = 0; k < count; k++) {
    if (o + 46 > end || u32(bytes, o) !== 0x02014b50) corrupt("an entry of its zip directory is damaged");
    const nameLength = u16(bytes, o + 28);
    const next = o + 46 + nameLength + u16(bytes, o + 30) + u16(bytes, o + 32);
    if (next > end) corrupt("an entry of its zip directory is damaged");
    const name = decoder.decode(bytes.subarray(o + 46, o + 46 + nameLength));
    const entry = { name, flags: u16(bytes, o + 8), method: u16(bytes, o + 10), crc: u32(bytes, o + 16), compressed: u32(bytes, o + 20), size: u32(bytes, o + 24), offset: u32(bytes, o + 42) };
    if (entry.compressed === 0xffffffff || entry.size === 0xffffffff || entry.offset === 0xffffffff) fail("XLSX_UNSUPPORTED", "The workbook is a ZIP64 archive, which is not read; save it again from Excel.");
    const key = name.replace(/^\/+/, "").toLowerCase();
    if (!entries.has(key)) entries.set(key, entry);
    o = next;
  }
  return entries;
}

/** The unpacked bytes of one zip entry (checked against its size and CRC-32). */
async function unpack(bytes, entry) {
  if (entry.flags & 1) fail("XLSX_UNSUPPORTED", "The workbook is encrypted; save it without a password.");
  if (entry.size > XLSX_LIMITS.part) fail("TOO_LARGE", `The part ${entry.name} of the workbook unpacks to ${entry.size} bytes; the limit is ${XLSX_LIMITS.part}.`);
  const o = entry.offset;
  if (o + 30 > bytes.length || u32(bytes, o) !== 0x04034b50) corrupt(`the part ${entry.name} is not where its directory says (is the file cut short?)`);
  const first = o + 30 + u16(bytes, o + 26) + u16(bytes, o + 28);
  if (first + entry.compressed > bytes.length) corrupt(`the part ${entry.name} is cut short`);
  const data = bytes.subarray(first, first + entry.compressed);
  let out;
  if (entry.method === 0) {
    if (entry.compressed !== entry.size) corrupt(`the stored part ${entry.name} has the wrong size`);
    out = data;
  } else if (entry.method === 8) {
    if (typeof DecompressionStream !== "function") fail("XLSX_UNSUPPORTED", "This browser cannot unpack a workbook (it has no DecompressionStream; Safari 16.4 or later has it). Save the sheet as CSV and read it with fromTable.");
    out = new Uint8Array(entry.size);
    let n = 0;
    let reader;
    try {
      reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (n + value.length > entry.size) {
          n += value.length;
          break;
        }
        out.set(value, n);
        n += value.length;
      }
    } catch {
      corrupt(`the compressed part ${entry.name} cannot be unpacked`);
    }
    if (n > entry.size) {
      reader.cancel().catch(() => {});
      corrupt(`the part ${entry.name} unpacks to more than the ${entry.size} bytes its directory says`);
    }
    if (n !== entry.size) corrupt(`the part ${entry.name} unpacks to ${n} bytes, not the ${entry.size} its directory says`);
  } else {
    fail("XLSX_UNSUPPORTED", `The part ${entry.name} is compressed with zip method ${entry.method}, which is not read (Excel uses deflate); save the workbook again from Excel.`);
  }
  if (crc32(out) !== entry.crc) corrupt(`the part ${entry.name} fails its CRC-32 check`);
  return out;
}

// ------------------------------------------------------------------- XML

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** XML character and entity references decoded (unknown ones kept as written). */
function unescapeXml(text) {
  if (text.indexOf("&") < 0) return text;
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (whole, ref) => {
    if (ref[0] !== "#") return ENTITIES[ref];
    const code = ref[1] === "x" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

/** Office's escapes of characters XML cannot hold in strings: _x000D_ is a carriage return, _x005F_ a "_". */
const unescapeOffice = (text) => (text.indexOf("_x") < 0 ? text : text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));

const localName = (name) => name.slice(name.indexOf(":") + 1);

/**
 * Walk the elements of an XML text: open(name, attributes, selfClosing),
 * close(name) and text(raw) with local names (prefixes dropped) and
 * attributes by local name, values unescaped. One pass, linear in the
 * text; comments, processing instructions and the DOCTYPE are skipped
 * (no entity is ever expanded but the five of XML and character references).
 */
function scanXml(xml, what, { open, close, text }) {
  const n = xml.length;
  let i = 0;
  const isSpace = (c) => c === 32 || c === 9 || c === 10 || c === 13;
  while (i < n) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      if (text) text(xml.slice(i));
      break;
    }
    if (lt > i && text) text(xml.slice(i, lt));
    if (xml.startsWith("<!--", lt)) {
      const e = xml.indexOf("-->", lt + 4);
      if (e < 0) corrupt(`${what} has an unclosed comment`);
      i = e + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const e = xml.indexOf("]]>", lt + 9);
      if (e < 0) corrupt(`${what} has an unclosed CDATA section`);
      if (text) text(xml.slice(lt + 9, e), true);
      i = e + 3;
      continue;
    }
    if (xml[lt + 1] === "?" || xml[lt + 1] === "!") {
      const e = xml.indexOf(">", lt + 2);
      if (e < 0) corrupt(`${what} ends inside a declaration`);
      i = e + 1;
      continue;
    }
    if (xml[lt + 1] === "/") {
      const e = xml.indexOf(">", lt + 2);
      if (e < 0) corrupt(`${what} ends inside a tag`);
      if (close) close(localName(xml.slice(lt + 2, e).trim()));
      i = e + 1;
      continue;
    }
    // A start tag: its name, then attributes (values may hold ">").
    let j = lt + 1;
    while (j < n && !isSpace(xml.charCodeAt(j)) && xml[j] !== ">" && xml[j] !== "/") j++;
    const name = localName(xml.slice(lt + 1, j));
    if (!name) corrupt(`${what} has an empty tag`);
    const attributes = {};
    let selfClosing = false;
    for (;;) {
      while (j < n && isSpace(xml.charCodeAt(j))) j++;
      if (j >= n) corrupt(`${what} ends inside a tag`);
      if (xml[j] === ">") {
        j++;
        break;
      }
      if (xml[j] === "/") {
        if (xml[j + 1] !== ">") corrupt(`${what} has a malformed tag`);
        selfClosing = true;
        j += 2;
        break;
      }
      const eq = xml.indexOf("=", j);
      if (eq < 0) corrupt(`${what} has a malformed attribute`);
      const key = xml.slice(j, eq).trim();
      let q = eq + 1;
      while (q < n && isSpace(xml.charCodeAt(q))) q++;
      const quote = xml[q];
      if (quote !== '"' && quote !== "'") corrupt(`${what} has an unquoted attribute`);
      const e = xml.indexOf(quote, q + 1);
      if (e < 0) corrupt(`${what} ends inside an attribute`);
      if (!key || /[\s<>]/.test(key)) corrupt(`${what} has a malformed attribute`);
      attributes[localName(key)] = unescapeXml(xml.slice(q + 1, e));
      j = e + 1;
    }
    if (open) open(name, attributes, selfClosing);
    if (selfClosing && close) close(name);
    i = j;
  }
}

const textOf = (bytes) => new TextDecoder("utf-8").decode(bytes);

// --------------------------------------------------------------- the parts

/** Resolve a relationship target against the folder of the part it is from. */
function resolveTarget(from, target) {
  const parts = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const piece of target.replace(/^\/+/, "").split("/")) {
    if (piece === "..") parts.pop();
    else if (piece !== "." && piece !== "") parts.push(piece);
  }
  return parts.join("/");
}

/** The relationships of a part: [{ id, type, target }] (the type's last segment, e.g. "worksheet"). */
function relationships(xml, from, what) {
  const list = [];
  scanXml(xml, what, {
    open(name, a) {
      if (name === "Relationship" && a.Target !== undefined && a.TargetMode !== "External") {
        list.push({ id: a.Id ?? "", type: (a.Type ?? "").split("/").pop(), target: resolveTarget(from, a.Target) });
      }
    },
  });
  return list;
}

/** The shared strings: the text of each <si> (rich-text runs joined, phonetic runs left out). */
function sharedStrings(xml) {
  const strings = [];
  let inItem = false;
  let inText = false;
  let phonetic = 0;
  let current = [];
  scanXml(xml, "the shared strings", {
    open(name, _, selfClosing) {
      if (name === "si") {
        inItem = true;
        current = [];
      } else if (name === "rPh") phonetic++;
      else if (name === "t" && inItem && !phonetic && !selfClosing) inText = true;
    },
    close(name) {
      if (name === "si") {
        strings.push(unescapeOffice(current.join("")));
        inItem = false;
      } else if (name === "rPh") phonetic--;
      else if (name === "t") inText = false;
    },
    text(raw, cdata) {
      if (inText) current.push(cdata ? raw : unescapeXml(raw));
    },
  });
  return strings;
}

// Built-in number formats that are dates or times (ECMA-376 18.8.30; 27-36
// and 50-58 are the East Asian dates), and those that are times of day only.
const DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const TIME_FORMATS = new Set([18, 19, 20, 21, 45, 46, 47]);

/**
 * Is a format code a date or time format, and is it a time of day only?
 * The first section of the code, without its quoted text, escaped and
 * padding characters and bracketed parts (colours, conditions, locales;
 * the elapsed-time [h], [m], [s] are kept), holds a d, m, y, h or s.
 */
export function formatKind(code) {
  let text = code.split(";")[0];
  text = text.replace(/"[^"]*"/g, "").replace(/[\\_*]./g, "").replace(/\[(?![hms]+\])[^\]]*\]/gi, "");
  if (/^general$/i.test(text.trim())) return null;
  if (!/[dmyhs]/i.test(text)) return null;
  return !/[dy]/i.test(text) && /[hs]/i.test(text) ? "time" : "date";
}

/** For each cell style (the s of a cell): "date", "time" or null. */
function cellStyles(xml) {
  const custom = new Map();
  const styles = [];
  let inCellXfs = false;
  scanXml(xml, "the styles", {
    open(name, a) {
      if (name === "numFmt" && a.numFmtId !== undefined) custom.set(Number(a.numFmtId), a.formatCode ?? "");
      else if (name === "cellXfs") inCellXfs = true;
      else if (name === "xf" && inCellXfs) styles.push(Number(a.numFmtId ?? 0));
    },
    close(name) {
      if (name === "cellXfs") inCellXfs = false;
    },
  });
  return styles.map((id) => {
    if (custom.has(id)) return formatKind(custom.get(id));
    return DATE_FORMATS.has(id) ? (TIME_FORMATS.has(id) ? "time" : "date") : null;
  });
}

const pad = (v, w = 2) => String(v).padStart(w, "0");

/**
 * A date serial as ISO 8601 text, as Excel shows it: days since 1899-12-30
 * (1900 system; serials below 60 a day later, Excel counting a 29 February
 * 1900 that never was) or since 1904-01-01; the fraction is the time of
 * day, to the millisecond. A whole serial is a date, a time format below
 * one day a time of day.
 */
export function serialDate(serial, date1904, kind) {
  let day = Math.floor(serial);
  let ms = Math.round((serial - day) * 86400000);
  if (ms === 86400000) {
    day++;
    ms = 0;
  }
  const time = `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${ms % 1000 ? `.${pad(ms % 1000, 3)}` : ""}`;
  if (kind === "time" && day === 0 && serial >= 0) return time;
  if (!date1904 && serial >= 0 && serial < 60) day++;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const date = new Date(epoch + day * 86400000);
  const year = date.getUTCFullYear();
  if (!Number.isFinite(year) || year < 0 || year > 9999) return String(serial);
  const text = `${pad(year, 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  return ms ? `${text}T${time}` : text;
}

/** "B12" -> [12, 2]; [0, column] without a row; null when it is not a reference. */
function cellReference(ref) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{0,7})$/.exec(ref.trim());
  if (!m) return null;
  let column = 0;
  for (const c of m[1].toUpperCase()) column = column * 26 + (c.charCodeAt(0) - 64);
  return [m[2] ? Number(m[2]) : 0, column];
}

const MAX_ROW = 1048576;
const MAX_COLUMN = 16384;

/**
 * The cells of a worksheet: { rows, first, last, ordered }, rows a Map of
 * row number to that row's texts by column - 1 (empty cells left out, a
 * row without any cell not there), in file order. Each cell goes straight
 * into its row (no list of all cells), and the row and range limits are
 * checked as the range grows, so a sheet over them is refused before it
 * is all held.
 */
function worksheetCells(xml, strings, styles, date1904) {
  const rows = new Map();
  const booleans = new Map(); // column -> rows holding TRUE or FALSE
  const decimals = new Set(); // columns with a number cell such as 1.1, which may have been typed as 1.10
  let first = Infinity;
  let last = 0;
  let ordered = true;
  let previous = 0;
  const put = (r, c, value) => {
    let texts = rows.get(r);
    let grew = false;
    if (texts === undefined) {
      texts = [];
      rows.set(r, texts);
      if (r < previous) ordered = false;
      previous = r;
      if (rows.size > XLSX_LIMITS.rows) fail("TOO_LARGE", `The sheet has more than ${XLSX_LIMITS.rows} rows, the limit.`);
      grew = true;
    }
    if (c < first) (first = c), (grew = true);
    if (c > last) (last = c), (grew = true);
    if (grew && rows.size * (last - first + 1) > XLSX_LIMITS.cells) fail("TOO_LARGE", `The sheet's range has ${rows.size} rows of ${last - first + 1} columns or more; the limit is ${XLSX_LIMITS.cells} cells.`);
    texts[c - 1] = value;
  };
  let row = 0;
  let nextColumn = 1;
  let cell = null;
  let field = null; // "v", "is" (inline string) or null
  let inText = false;
  let phonetic = 0;
  let buffer = [];
  scanXml(xml, "the sheet", {
    open(name, a, selfClosing) {
      if (name === "row") {
        const r = a.r !== undefined ? Number(a.r) : row + 1;
        if (!Number.isInteger(r) || r < 1 || r > MAX_ROW) corrupt(`a row number of the sheet (${a.r}) is not valid`);
        row = r;
        nextColumn = 1;
      } else if (name === "c") {
        let column = nextColumn;
        let at = row;
        if (a.r !== undefined) {
          const ref = cellReference(a.r);
          if (!ref) corrupt(`the cell reference "${a.r}" is not valid`);
          if (ref[0]) at = ref[0];
          column = ref[1];
        }
        if (at < 1 || column < 1 || column > MAX_COLUMN) corrupt(`the cell ${a.r ?? `in row ${row}`} is outside a sheet`);
        nextColumn = column + 1;
        cell = selfClosing ? null : { row: at, column, type: a.t ?? "n", style: a.s !== undefined ? Number(a.s) : 0, v: null, inline: null };
      } else if (cell) {
        if (name === "v" && !selfClosing) {
          field = "v";
          buffer = [];
        } else if (name === "is") {
          field = "is";
          buffer = [];
        } else if (name === "rPh") phonetic++;
        else if (name === "t" && field === "is" && !phonetic && !selfClosing) inText = true;
      }
    },
    close(name) {
      if (!cell) return;
      if (name === "v" && field === "v") {
        cell.v = buffer.join("");
        field = null;
      } else if (name === "is") {
        cell.inline = unescapeOffice(buffer.join(""));
        field = null;
      } else if (name === "rPh") phonetic--;
      else if (name === "t") inText = false;
      else if (name === "c") {
        const value = cellText(cell, strings, styles, date1904);
        if (value !== "") {
          put(cell.row, cell.column, value);
          if (cell.type === "n" && value.includes(".")) decimals.add(cell.column);
          if (cell.type === "b") {
            if (!booleans.has(cell.column)) booleans.set(cell.column, new Set());
            booleans.get(cell.column).add(cell.row);
          } else booleans.get(cell.column)?.delete(cell.row);
        }
        cell = null;
      }
    },
    text(raw, cdata) {
      if (field === "v" || (field === "is" && inText)) buffer.push(cdata ? raw : unescapeXml(raw));
    },
  });
  return { rows, first, last, ordered, booleans, decimals };
}

/** The text of one cell as the table reads it (see the head of this file). */
function cellText(cell, strings, styles, date1904) {
  const { type, v } = cell;
  switch (type) {
    case "s": {
      if (v === null || v.trim() === "") return "";
      const k = Number(v);
      if (!Number.isInteger(k) || k < 0 || k >= strings.length) corrupt(`a cell refers to shared string ${v}, of ${strings.length}`);
      return strings[k];
    }
    case "inlineStr":
      return cell.inline ?? (v === null ? "" : unescapeOffice(v));
    case "str":
      return v === null ? "" : unescapeOffice(v);
    case "b":
      return v === null ? "" : v.trim() === "1" || v.trim().toLowerCase() === "true" ? "1" : "0";
    case "e":
      return "";
    case "d":
      return v === null ? "" : v.trim();
    default: {
      if (v === null || v.trim() === "") return "";
      const number = Number(v.trim());
      if (!Number.isFinite(number)) corrupt(`a number cell holds "${v.slice(0, 40)}"`);
      const kind = styles[cell.style] ?? null;
      return kind ? serialDate(number, date1904, kind) : Object.is(number, -0) ? "-0" : String(number);
    }
  }
}

// ---------------------------------------------------------------- workbook

/**
 * The cells of one sheet of a workbook, as rows of text for tidyTable:
 * { rows: [{ cells, line }], sheet, sheets, firstColumn, date1904, booleans, decimals }
 * (booleans: a Map of a column's position in the cells to the lines where
 * it holds TRUE or FALSE; decimals: the Set of the positions with a number
 * cell that has decimals).
 * `sheet` is a sheet's name (exact, else ignoring case) or its 1-based
 * position among the worksheets; by default the first worksheet.
 */
export async function readWorkbook(bytes, { sheet } = {}) {
  if (bytes.length > XLSX_LIMITS.bytes) fail("TOO_LARGE", `The workbook holds ${bytes.length} bytes; the limit is ${XLSX_LIMITS.bytes}.`);
  const entries = zipEntries(bytes);
  let unpacked = 0;
  const part = async (path) => {
    const entry = entries.get(path.toLowerCase());
    if (!entry) return null;
    unpacked += entry.size;
    if (unpacked > XLSX_LIMITS.unpacked) fail("TOO_LARGE", `The parts of the workbook read unpack to more than ${XLSX_LIMITS.unpacked} bytes together, the limit (at ${entry.name}).`);
    return textOf(await unpack(bytes, entry));
  };
  // The workbook part, through the package's relationships.
  const packageRels = await part("_rels/.rels");
  let workbookPath = "xl/workbook.xml";
  if (packageRels !== null) {
    const office = relationships(packageRels, "", "the package relationships").find((r) => r.type === "officeDocument");
    if (office) workbookPath = office.target;
  }
  const workbookXml = await part(workbookPath);
  if (workbookXml === null) {
    if (entries.has("xl/workbook.bin")) fail("XLSX_UNSUPPORTED", "This is a binary workbook (.xlsb), which is not read: save it in Excel as an Excel Workbook (.xlsx).");
    fail("INVALID_XLSX", "This zip archive holds no Excel workbook (no xl/workbook.xml): is it an Excel file (.xlsx)?");
  }
  const folder = workbookPath.split("/").slice(0, -1).join("/");
  const relsPath = `${folder ? `${folder}/` : ""}_rels/${workbookPath.split("/").pop()}.rels`;
  const relsXml = await part(relsPath);
  const rels = relsXml === null ? [] : relationships(relsXml, workbookPath, "the workbook relationships");
  const byId = new Map(rels.map((r) => [r.id, r]));
  const listed = [];
  let date1904 = false;
  scanXml(workbookXml, "the workbook", {
    open(name, a) {
      if (name === "sheet") listed.push({ name: a.name ?? "", id: a.id ?? "", state: a.state ?? "visible" });
      else if (name === "workbookPr" && a.date1904 !== undefined) date1904 = a.date1904 === "1" || a.date1904.toLowerCase() === "true";
    },
  });
  const sheets = listed.map((s) => ({ ...s, rel: byId.get(s.id) ?? null }));
  const worksheets = sheets.filter((s) => s.rel && s.rel.type === "worksheet");
  if (!worksheets.length) fail("INVALID_XLSX", "The workbook has no worksheet (only chart sheets, or none).");
  const names = worksheets.map((s) => s.name);
  let chosen;
  if (sheet === undefined) chosen = worksheets[0];
  else if (typeof sheet === "number") {
    chosen = worksheets[sheet - 1];
    if (!chosen) fail("UNKNOWN_SHEET", `The workbook has ${worksheets.length} worksheet${worksheets.length > 1 ? "s" : ""} (${names.map((s) => `"${s}"`).join(", ")}); sheet ${sheet} is not one of them.`, { sheets: names });
  } else {
    chosen = worksheets.find((s) => s.name === sheet) ?? worksheets.find((s) => s.name.toLowerCase() === sheet.toLowerCase());
    if (!chosen) {
      const other = sheets.find((s) => s.name.toLowerCase() === sheet.toLowerCase());
      if (other) fail("NOT_A_WORKSHEET", `"${other.name}" is a ${other.rel?.type ?? "sheet without a part"}, not a worksheet of cells; the worksheets are ${names.map((s) => `"${s}"`).join(", ")}.`, { sheets: names });
      fail("UNKNOWN_SHEET", `The workbook has no sheet called "${sheet}"; its worksheets are ${names.map((s) => `"${s}"`).join(", ")}.`, { sheets: names });
    }
  }
  const stringsRel = rels.find((r) => r.type === "sharedStrings");
  const stylesRel = rels.find((r) => r.type === "styles");
  // The parts still to read, together, before any of them is unpacked.
  const pending = [stringsRel?.target, stylesRel?.target, chosen.rel.target].map((path) => (path ? entries.get(path.toLowerCase()) : null)).filter(Boolean);
  const total = unpacked + pending.reduce((sum, entry) => sum + entry.size, 0);
  if (total > XLSX_LIMITS.unpacked) fail("TOO_LARGE", `The sheet "${chosen.name}", its shared strings and styles unpack to ${total} bytes together; the limit is ${XLSX_LIMITS.unpacked}.`);
  const stringsXml = stringsRel ? await part(stringsRel.target) : null;
  const stylesXml = stylesRel ? await part(stylesRel.target) : null;
  const sheetXml = await part(chosen.rel.target);
  if (sheetXml === null) corrupt(`the sheet "${chosen.name}" has no part (${chosen.rel.target})`);
  const strings = stringsXml === null ? [] : sharedStrings(stringsXml);
  const styles = stylesXml === null ? [] : cellStyles(stylesXml);
  const sheetCells = worksheetCells(sheetXml, strings, styles, date1904);

  // The used range: rows with a cell, from the first column with a cell to the last.
  const { first, last } = sheetCells;
  const width = sheetCells.rows.size ? last - first + 1 : 0;
  if (sheetCells.rows.size > XLSX_LIMITS.rows) fail("TOO_LARGE", `The sheet has ${sheetCells.rows.size} rows; the limit is ${XLSX_LIMITS.rows}.`);
  if (sheetCells.rows.size * width > XLSX_LIMITS.cells) fail("TOO_LARGE", `The sheet's range has ${sheetCells.rows.size} rows of ${width} columns; the limit is ${XLSX_LIMITS.cells} cells.`);
  const rowNumbers = [...sheetCells.rows.keys()];
  if (!sheetCells.ordered) rowNumbers.sort((a, b) => a - b);
  // Each row's texts in place: the columns before the range cut off, holes and the tail filled with "".
  const rows = rowNumbers.map((r) => {
    const texts = sheetCells.rows.get(r);
    if (first > 1) texts.splice(0, first - 1);
    texts.length = width;
    for (let k = 0; k < width; k++) if (texts[k] === undefined) texts[k] = "";
    return { cells: texts, line: r };
  });
  sheetCells.rows.clear();
  const booleans = new Map([...sheetCells.booleans].filter(([, lines]) => lines.size).map(([c, lines]) => [c - first, lines]));
  const decimals = new Set([...sheetCells.decimals].map((c) => c - first));
  return { rows, sheet: chosen.name, sheets: names, firstColumn: width ? first : null, date1904, booleans, decimals };
}
