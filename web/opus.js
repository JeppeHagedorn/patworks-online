// Reading Bruker OPUS spectra. No DOM, no engine: used by patworks.js in a
// page, in the script cell's worker and under Node. Written from the public
// description of the block layout (J. Duran, brukeropus documentation:
// file/parse, file/constants, file/data) and following the PATworks MATLAB
// reader (+patworks/+io/readOPUS.m, +io/+internal/opusParse.m) in what it
// accepts, what it refuses, in which order it checks, and which block it
// returns.
//
// Layout (little-endian; byte offsets from 0):
//   0-3   magic 0A 0A FE FE
//   4     format version, float64
//   12    directory offset, uint32
//   16    maximum number of directory entries, uint32
//   20    number of directory entries in use, uint32
// The directory holds one entry of three uint32 per block: type (a bit
// field, decodeType), length in 4-byte words, byte offset. Length and
// offset both zero is an empty slot.
//
// Type fields (shift, mask): component (0, 3), channel role (2, 3: 0 none,
// 1 sample, 2 reference), block class (4, 63: 0 data, 1 data-status
// parameters, more: instrument, acquisition, optics, sample... parameter
// sections), data type (10, 127: 13 the directory, 1-12, 14-19, 22 the
// one-dimensional kinds of DATA_NAMES, 32 and up multichannel), derivative
// (17, 3), extended type (19, 7: 2 series, 4 compact, 5 auxiliary). Bit 30
// clear marks a modified (processed) block.
//
// A data block holds NPT values of type DPF (1 float32, 2 int32) times
// CSF; NPT, DPF, CSF, FXV and LXV come from the data-status block paired
// with it, and the axis is MATLAB's linspace(FXV, LXV, NPT). Parameter
// records: a three-character name and a pad byte, a uint16 type (0 int32,
// 1 float64, 2-4 text) and a uint16 value size in 16-bit words, then the
// value; a record named END ends the block.
//
// Refused, as PATworks refuses them: series and compact data, other point
// formats, other parameter types, and every structural inconsistency.
// Complex, derivative, multichannel and qualified auxiliary blocks are
// listed (unsupportedBlocks) and never returned. Every read is checked
// against the byte length first. Beyond PATworks: at most LIMITS.entries
// directory entries and LIMITS.records parameter records per file, and the
// parameter blocks decoded may not hold more bytes in all than the file (only
// blocks that overlap reach that), so that a crafted directory cannot make
// the reader decode one region again and again.

import { linspace, calendarTime, isoTime } from "./jcamp.js";
import { viewOf } from "./spc.js";

export class OpusError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PatworksError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const LIMITS = Object.freeze({ bytes: 64e6, rows: 200000, cells: 50e6, entries: 65536, records: 100000 });

const fail = (code, message, details) => {
  throw new OpusError(code, message, details);
};

/** Block family of a data type (type field 4), as PATworks names them. */
const DATA_NAMES = {
  1: "sc",
  2: "ig",
  3: "ph",
  4: "a",
  5: "t",
  6: "km",
  7: "tr",
  8: "gcig",
  9: "gcsc",
  10: "ra",
  11: "e",
  12: "r",
  14: "pw",
  15: "logr",
  16: "atr",
  17: "pas",
  18: "arit",
  19: "aria",
  22: "match",
};

/** Automatic choice: processed spectra first, raw single channels and interferograms last. */
const PRIORITY = ["gcsc", "ra", "pas", "aria", "a", "logr", "atr", "r", "e", "arit", "t", "km", "tr", "pw", "gcig", "ig", "ph", "sc", "match"];

/** Axis label and unit of a DXU code. */
const AXIS_UNITS = {
  WN: ["Wavenumber", "cm^-1"],
  WL: ["Wavelength", "um"],
  PNT: ["Point", "index"],
  F: ["Frequency", "Hz"],
  MIN: ["Time", "min"],
  LOGWN: ["Log wavenumber", "log(cm^-1)"],
};

/** The six type fields of a directory type word. */
function decodeType(type) {
  return [(type >>> 0) & 3, (type >>> 2) & 3, (type >>> 4) & 63, (type >>> 10) & 127, (type >>> 17) & 3, (type >>> 19) & 7];
}

/** Null-terminated Latin-1 text (PATworks' instrumentText). */
function latin1(bytes, offset, count) {
  let end = offset;
  const stop = offset + count;
  while (end < stop && bytes[end] !== 0) end++;
  const chunks = [];
  for (let k = offset; k < end; k += 8192) chunks.push(String.fromCharCode.apply(null, bytes.subarray(k, Math.min(end, k + 8192))));
  return chunks.join("");
}

/** MATLAB's upper on text: each character upper-cased where that gives one character. */
const upper = (text) => Array.from(text, (c) => (c.toUpperCase().length === 1 ? c.toUpperCase() : c)).join("");

/** MATLAB's string() of a parameter value (text, or an int32 or float64 number). */
const asText = (value) => (typeof value === "string" ? value : String(value));

/**
 * The spectrum of one OPUS file: one one-dimensional data block.
 * options: { file (name, for messages), block ("" for the automatic choice,
 *            or a name such as "a", "scsm", "a_2"), singleChannel ("any",
 *            "sample" or "reference"), cells (values still allowed) }
 * Returns { axis, axisLabel, axisUnit, y, block, role, timestamp, dateRaw,
 * timeRaw, directoryIndex, statusIndex, parameters, header }.
 */
export function readOpus(bytes, options = {}) {
  const file = options.file ?? null;
  const prefix = file ? `${file}: ` : "";
  const view = viewOf(bytes);
  if (!view) fail("NO_BYTES", `${prefix}an OPUS file must be given as bytes (ArrayBuffer or Uint8Array).`);
  if (view.byteLength > LIMITS.bytes) fail("TOO_LARGE", `${prefix}The file has ${view.byteLength} bytes; the limit is ${LIMITS.bytes}.`);
  const requested = (options.block ?? "").toLowerCase();
  const channel = options.singleChannel ?? "any";
  const cellBudget = options.cells ?? LIMITS.cells;
  const length = view.byteLength;
  const raw = new Uint8Array(view.buffer, view.byteOffset, length);
  const need = (offset, count, width) => {
    if (!(Number.isInteger(offset) && offset >= 0 && count <= (length - offset) / width)) {
      fail("TRUNCATED", `${prefix}The file ends before the data it declares (a field at byte ${offset} needs ${count * width} bytes; the file has ${length}).`, { offset });
    }
  };
  const u32 = (o) => (need(o, 1, 4), view.getUint32(o, true));

  // Fixed 24-byte header.
  if (length < 24) fail("TRUNCATED", `${prefix}The file has ${length} bytes; an OPUS header needs 24.`);
  if (!(raw[0] === 0x0a && raw[1] === 0x0a && raw[2] === 0xfe && raw[3] === 0xfe)) {
    fail("OPUS_SIGNATURE", `${prefix}The file does not start with the Bruker OPUS signature (0A 0A FE FE): is it an OPUS file?`);
  }
  const version = view.getFloat64(4, true);
  const directoryOffset = u32(12);
  const maxEntries = u32(16);
  const n = u32(20);
  if (!Number.isFinite(version) || directoryOffset < 24 || n < 1 || n > maxEntries) {
    fail("OPUS_HEADER", `${prefix}The header has an invalid version (${version}), directory offset (${directoryOffset}) or entry count (${n} of at most ${maxEntries}).`);
  }
  need(directoryOffset, 3 * n, 4);
  if (n > LIMITS.entries) fail("TOO_LARGE", `${prefix}The directory declares ${n} blocks; the limit is ${LIMITS.entries}.`);

  // Directory: entries in order; errors in the order PATworks meets them.
  const directory = [];
  const byIndex = new Map();
  const dataBlocks = [];
  const statusBlocks = [];
  const sections = [];
  const unsupported = [];
  let parameterBytes = 0;
  let recordCount = 0;
  const directoryEnd = directoryOffset + 12 * n;
  for (let index = 1; index <= n; index++) {
    const at = directoryOffset + 12 * (index - 1);
    const type = view.getUint32(at, true);
    const size = 4 * view.getUint32(at + 4, true);
    const offset = view.getUint32(at + 8, true);
    if (size === 0 && offset === 0) continue; // an empty slot
    if (offset < 24 || size > length - offset) {
      fail("TRUNCATED", `${prefix}Directory entry ${index} points outside the file (${size} bytes at byte ${offset}; the file has ${length}).`, { entry: index });
    }
    const codes = decodeType(type);
    const entry = { index, type, codes, byteOffset: offset, bytes: size, isModified: (type & 0x40000000) === 0 };
    directory.push(entry);
    byIndex.set(index, entry);
    const isData = codes[2] === 0 && codes[3] !== 0 && codes[3] !== 13;
    const isDirectory = codes[2] === 0 && codes[3] === 13;
    if (!isDirectory && offset < directoryEnd && offset + size > directoryOffset) {
      fail("OPUS_DIRECTORY", `${prefix}Block ${index} (byte ${offset}) overlaps the block directory (bytes ${directoryOffset} to ${directoryEnd}).`, { entry: index });
    }
    if (isData && codes[5] === 2) fail("OPUS_SERIES", `${prefix}The file holds a series (block ${index}); OPUS series need a multidimensional reader and are not read.`, { entry: index });
    if (isData && codes[5] === 4) fail("OPUS_COMPACT", `${prefix}The file holds compact OPUS data (block ${index}), which is not read.`, { entry: index });
    if (codes[2] > 0 || (codes[0] === 0 && codes[1] === 0 && codes[2] === 0 && codes[3] === 0 && codes[4] === 0 && codes[5] === 1)) {
      parameterBytes += size;
      if (parameterBytes > length) {
        fail("TOO_LARGE", `${prefix}The parameter blocks of the directory hold more bytes in all than the file (they overlap); such a file is not read.`, { entry: index });
      }
      const { parameters, records } = parameterBlock(raw, view, offset, size, index, prefix);
      recordCount += records.length;
      if (recordCount > LIMITS.records) fail("TOO_LARGE", `${prefix}More than ${LIMITS.records} parameters.`);
      entry.parameters = parameters;
      entry.records = records;
      (codes[2] === 1 ? statusBlocks : sections).push(entry);
    } else if (isData && Object.hasOwn(DATA_NAMES, codes[3]) && codes[5] !== 5) {
      if ((codes[0] !== 0 && codes[0] !== 3) || codes[4] !== 0 || codes[5] !== 0) {
        entry.unsupportedReason = "Complex component, derivative or qualified auxiliary block";
        unsupported.push(entry);
        continue;
      }
      dataBlocks.push(entry);
    } else if (isData && codes[3] >= 32) {
      entry.unsupportedReason = "Multichannel auxiliary block";
      unsupported.push(entry);
    }
  }
  if (!dataBlocks.length) {
    if (unsupported.length) fail("OPUS_DATA_TYPE", `${prefix}The file holds only complex, derivative, multichannel or auxiliary data blocks, which are not read.`);
    fail("OPUS_NO_DATA", `${prefix}The file holds no one-dimensional OPUS data block.`);
  }

  // Pair every data block, in directory order, with an unused data-status
  // block of the same component, role, data type, derivative and extended
  // type: one with the same modification flag if there is one, else any; the
  // first in directory order.
  const queues = new Map();
  for (const status of statusBlocks) {
    const key = [0, 1, 3, 4, 5].map((k) => status.codes[k]).join(",");
    if (!queues.has(key)) queues.set(key, { modified: [], original: [], next: { modified: 0, original: 0 } });
    queues.get(key)[status.isModified ? "modified" : "original"].push(status);
  }
  const registry = dataBlocks.map((data) => {
    const queue = queues.get([0, 1, 3, 4, 5].map((k) => data.codes[k]).join(","));
    const same = data.isModified ? "modified" : "original";
    const other = data.isModified ? "original" : "modified";
    let status = null;
    if (queue && queue.next[same] < queue[same].length) status = queue[same][queue.next[same]++];
    else if (queue && queue.next[other] < queue[other].length) status = queue[other][queue.next[other]++];
    if (!status) fail("OPUS_DATA_STATUS", `${prefix}Data block ${data.index} has no unused data-status block of its type.`, { entry: data.index });
    const params = status.parameters;
    validateStatus(params, data, prefix);
    const base = DATA_NAMES[data.codes[3]];
    const role = data.codes[1];
    const roleName = base === "sc" || base === "ig" ? (role === 1 ? "sm" : role === 2 ? "rf" : "") : "";
    return {
      name: base + roleName,
      baseType: base,
      role,
      directoryIndex: data.index,
      statusIndex: status.index,
      isModified: data.isModified,
      typeCodes: data.codes,
      parameters: params,
      storedPointCount: data.bytes / 4,
      trailingPointCount: data.bytes / 4 - params.NPT,
    };
  });
  // Names: original blocks before modified ones, then directory order;
  // repeats of a family get _2, _3, ... (single channels and interferograms
  // counted per role).
  registry.sort((a, b) => a.isModified - b.isModified || a.directoryIndex - b.directoryIndex);
  const seen = new Map();
  for (const entry of registry) {
    const key = entry.baseType === "sc" || entry.baseType === "ig" ? `${entry.baseType}|${entry.role}` : entry.baseType;
    const previous = seen.get(key) ?? 0;
    seen.set(key, previous + 1);
    if (previous > 0) entry.name += `_${previous + 1}`;
  }
  const available = registry.map((entry) => entry.name);
  const role = channel === "reference" ? 2 : 1;
  const eligible = registry.map((entry) => channel === "any" || !(entry.baseType === "sc" || entry.baseType === "ig") || entry.role === role);
  let selected = -1;
  if (requested !== "") {
    selected = available.indexOf(requested);
    if (selected < 0) fail("OPUS_BLOCK", `${prefix}The file has no block "${requested}". Its blocks: ${available.join(", ")}.`, { available });
    if (!eligible[selected]) fail("OPUS_CHANNEL", `${prefix}The block "${requested}" is a ${registry[selected].role === 1 ? "sample" : registry[selected].role === 2 ? "reference" : "role-less"} ${registry[selected].baseType === "ig" ? "interferogram" : "single channel"}, which singleChannel: "${channel}" excludes.`);
  } else {
    for (const family of PRIORITY) {
      for (let k = registry.length - 1; k >= 0; k--) {
        if (registry[k].baseType === family && eligible[k]) {
          selected = k;
          break;
        }
      }
      if (selected >= 0) break;
    }
    if (selected < 0) fail("OPUS_NO_DATA", `${prefix}No block of the file is a ${channel} single channel or interferogram, or another spectrum (its blocks: ${available.join(", ")}).`, { available });
  }

  // Decode NPT values of type DPF at the block, times CSF; the axis FXV..LXV.
  const entry = registry[selected];
  const data = byIndex.get(entry.directoryIndex);
  const params = entry.parameters;
  const count = params.NPT;
  if (count > cellBudget) fail("TOO_LARGE", `${prefix}${count} points: more than the ${LIMITS.cells} values a dataset may hold.`);
  const y = new Float64Array(count);
  const scale = params.CSF;
  if (params.DPF === 2) for (let k = 0; k < count; k++) y[k] = view.getInt32(data.byteOffset + 4 * k, true) * scale;
  else for (let k = 0; k < count; k++) y[k] = view.getFloat32(data.byteOffset + 4 * k, true) * scale;
  const axis = linspace(params.FXV, params.LXV, count);
  for (const x of axis) if (!Number.isFinite(x)) fail("OPUS_AXIS", `${prefix}The axis from FXV = ${params.FXV} to LXV = ${params.LXV} in ${count} points is not all finite numbers.`);
  let axisLabel = "Coordinate";
  let axisUnit = "";
  if (Object.hasOwn(params, "DXU")) {
    const code = upper(asText(params.DXU));
    [axisLabel, axisUnit] = Object.hasOwn(AXIS_UNITS, code) ? AXIS_UNITS[code] : [`OPUS ${code}`, code];
  }
  const time = timestamp(params, sections, entry.role);
  return {
    axis,
    axisLabel,
    axisUnit,
    y,
    block: entry.name,
    role: entry.role,
    ...time,
    directoryIndex: entry.directoryIndex,
    statusIndex: entry.statusIndex,
    parameters: params,
    header: {
      version,
      directoryOffset,
      maxEntries,
      entryCount: n,
      availableBlocks: available,
      blocks: registry,
      unsupportedBlocks: unsupported.map(({ index, type, codes, byteOffset, bytes: size, isModified, unsupportedReason }) => ({ index, type, codes, byteOffset, bytes: size, isModified, reason: unsupportedReason })),
      directory: directory.map(({ index, type, codes, byteOffset, bytes: size, isModified }) => ({ index, type, codes, byteOffset, bytes: size, isModified })),
      parameterSections: sections.map(({ index, codes, parameters, records }) => ({ index, codes, parameters, records })),
      timestampInterpretation: "Unzoned acquisition wall clock; DAT and TIM kept verbatim",
    },
  };
}

/** The records of one parameter block, to its END record. */
function parameterBlock(raw, view, offset, size, index, prefix) {
  const parameters = {};
  const records = [];
  const end = offset + size;
  let cursor = offset;
  const bad = (what) => fail("OPUS_PARAMETER", `${prefix}Parameter block ${index}: ${what}.`, { entry: index });
  while (cursor < end) {
    if (end - cursor < 8) bad("a parameter header is cut off");
    const name = String.fromCharCode(raw[cursor], raw[cursor + 1], raw[cursor + 2]);
    if (name === "END") return { parameters, records };
    if (!/^[A-Za-z0-9_]{3}$/.test(name)) bad(`a parameter has an invalid three-character name (${JSON.stringify(name)})`);
    const kind = view.getUint16(cursor + 4, true);
    const words = view.getUint16(cursor + 6, true);
    const bytes = 2 * words;
    cursor += 8;
    if (bytes > end - cursor || (kind === 0 && bytes < 4) || (kind === 1 && bytes < 8)) bad(`the value of ${name} has an invalid size (${bytes} bytes)`);
    let value;
    if (kind === 0) value = view.getInt32(cursor, true);
    else if (kind === 1) value = view.getFloat64(cursor, true);
    else if (kind >= 2 && kind <= 4) value = latin1(raw, cursor, bytes);
    else bad(`${name} has the unsupported parameter type ${kind}`);
    if (Object.hasOwn(parameters, name)) bad(`${name} appears twice`);
    parameters[name] = value;
    records.push({ name, type: kind, words, value });
    cursor += bytes;
  }
  bad("it has no END record");
}

/** The data-status block gives NPT, DPF, CSF, FXV and LXV, and NPT values fit in the data block. */
function validateStatus(params, data, prefix) {
  for (const key of ["NPT", "DPF", "CSF", "FXV", "LXV"]) {
    if (typeof params[key] !== "number" || !Number.isFinite(params[key])) {
      fail("OPUS_DATA_STATUS", `${prefix}The data-status block of block ${data.index} has no numeric ${key}.`, { entry: data.index });
    }
  }
  if (params.DPF !== 1 && params.DPF !== 2) fail("OPUS_DATA_FORMAT", `${prefix}Block ${data.index} stores its points as DPF = ${params.DPF}; only 1 (float32) and 2 (int32) are read.`, { entry: data.index });
  if (params.NPT < 1 || !Number.isInteger(params.NPT) || params.NPT > data.bytes / 4) {
    fail("OPUS_POINT_COUNT", `${prefix}Block ${data.index} declares NPT = ${params.NPT} points, which do not fit in its ${data.bytes} bytes.`, { entry: data.index });
  }
}

/**
 * The acquisition time: DAT and TIM of the data-status block, else of the
 * first parameter sections (in directory order) of no role or the block's
 * role. Day/month/year (with / or .) and ISO year-month-day dates; times
 * hh:mm:ss[.fff] with anything after (a GMT note). An unzoned wall clock, as
 * yyyy-mm-ddThh:mm:ss.sss (digits beyond the millisecond cut off), or null.
 */
function timestamp(params, sections, role) {
  let dateRaw = Object.hasOwn(params, "DAT") ? asText(params.DAT) : "";
  let timeRaw = Object.hasOwn(params, "TIM") ? asText(params.TIM) : "";
  for (const section of sections) {
    if (section.codes[1] !== 0 && section.codes[1] !== role) continue;
    if (dateRaw === "" && Object.hasOwn(section.parameters, "DAT")) dateRaw = asText(section.parameters.DAT);
    if (timeRaw === "" && Object.hasOwn(section.parameters, "TIM")) timeRaw = asText(section.parameters.TIM);
  }
  const result = { timestamp: null, dateRaw, timeRaw };
  let year;
  let month;
  let day;
  let parts = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(dateRaw);
  if (parts) [day, month, year] = parts.slice(1).map(Number);
  else {
    parts = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(dateRaw);
    if (!parts) return result;
    [year, month, day] = parts.slice(1).map(Number);
  }
  const clock = /^(\d{1,2}):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(timeRaw);
  if (!clock) return result;
  const [hour, minute, second] = clock.slice(1).map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second >= 60) return result;
  const midnight = calendarTime(year, month, day, 0, 0, 0);
  if (midnight === null) return result; // 31 February
  // Whole milliseconds, the rest cut off (never rounded up: 23:59:59.9996
  // stays on its day), from the digits as written.
  const [whole, fraction = ""] = clock[3].split(".");
  const ms = Number(whole) * 1000 + Number(fraction.slice(0, 3).padEnd(3, "0"));
  result.timestamp = isoTime(midnight + (hour * 60 + minute) * 60000 + ms);
  return result;
}
