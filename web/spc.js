// Reading Galactic (Thermo) SPC spectra. No DOM, no engine: used by
// patworks.js in a page, in the script cell's worker and under Node. Written
// from the Galactic "SPC file format" specification (spc.h, new format
// 0x4B) and following the PATworks MATLAB reader (+patworks/+io/readSPC.m)
// in what it accepts, what it refuses and in which order it checks.
//
// Supported: the little-endian new format (version byte 0x4B), with
//   - one spectrum or several (TMULTI, flag 0x04), each a subfile with a
//     32-byte header;
//   - an evenly spaced axis (FFIRST to FLAST in FNPTS points), one X array
//     shared by every subfile (TXVALS, 0x80), or one X array per subfile
//     (TXYXYS, 0x40, with TMULTI and TXVALS), accepted only when all are
//     identical (spectra are never resampled);
//   - Y as float32 (exponent -128) or as integers scaled by 2^exponent:
//     int32 * 2^(exp-32), or int16 * 2^(exp-16) with TSPREC (0x01). A
//     multifile uses each subfile's exponent, a single file the main one.
// Refused, with the reason: the old format (0x4D), the big-endian format
// (0x4C), anything else that is not an SPC file, and files whose declared
// sizes do not fit. Every read is checked against the byte length first, and
// every count against what the rest of the file can hold before any array
// is allocated.

export class SpcError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PatworksError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const LIMITS = Object.freeze({ bytes: 64e6, rows: 200000, cells: 50e6 });

const fail = (code, message, details) => {
  throw new SpcError(code, message, details);
};

const TSPREC = 0x01;
const TMULTI = 0x04;
const TXYXYS = 0x40;
const TXVALS = 0x80;

/** Bounded little-endian reads: every field is checked against the byte length. */
function reader(view, prefix) {
  const length = view.byteLength;
  const need = (offset, count, width) => {
    if (!(Number.isInteger(offset) && Number.isInteger(count) && offset >= 0 && count >= 0 && count <= (length - offset) / width)) {
      fail("TRUNCATED", `${prefix}The file ends before the data it declares (a field at byte ${offset} needs ${count * width} bytes; the file has ${length}).`, { offset });
    }
  };
  return {
    length,
    u8: (o) => (need(o, 1, 1), view.getUint8(o)),
    i8: (o) => (need(o, 1, 1), view.getInt8(o)),
    u16: (o) => (need(o, 1, 2), view.getUint16(o, true)),
    u32: (o) => (need(o, 1, 4), view.getUint32(o, true)),
    f32: (o) => (need(o, 1, 4), view.getFloat32(o, true)),
    f64: (o) => (need(o, 1, 8), view.getFloat64(o, true)),
    /** count float32 values from offset, as float64. */
    f32s(offset, count) {
      need(offset, count, 4);
      const out = new Float64Array(count);
      for (let k = 0; k < count; k++) out[k] = view.getFloat32(offset + 4 * k, true);
      return out;
    },
    i16s(offset, count, scale) {
      need(offset, count, 2);
      const out = new Float64Array(count);
      for (let k = 0; k < count; k++) out[k] = view.getInt16(offset + 2 * k, true) * scale;
      return out;
    },
    i32s(offset, count, scale) {
      need(offset, count, 4);
      const out = new Float64Array(count);
      for (let k = 0; k < count; k++) out[k] = view.getInt32(offset + 4 * k, true) * scale;
      return out;
    },
    /** Null-terminated Latin-1 text of a fixed-size field. */
    text(offset, count) {
      need(offset, count, 1);
      let s = "";
      for (let k = 0; k < count; k++) {
        const c = view.getUint8(offset + k);
        if (c === 0) break;
        s += String.fromCharCode(c);
      }
      return s.trim();
    },
  };
}

/** X unit codes (fxtype) as PATworks names them. */
const X_UNITS = {
  0: ["Coordinate", ""],
  1: ["Wavenumber", "cm^-1"],
  2: ["Wavelength", "um"],
  3: ["Wavelength", "nm"],
  4: ["Time", "s"],
  5: ["Time", "min"],
  6: ["Frequency", "Hz"],
  7: ["Frequency", "kHz"],
  8: ["Frequency", "MHz"],
  9: ["Mass", "m/z"],
  10: ["Shift", "ppm"],
  11: ["Time", "days"],
  12: ["Time", "years"],
  13: ["Raman shift", "cm^-1"],
  14: ["Energy", "eV"],
  16: ["Diode", "index"],
  17: ["Channel", "index"],
  18: ["Angle", "deg"],
  19: ["Temperature", "F"],
  20: ["Temperature", "C"],
  21: ["Temperature", "K"],
  22: ["Point", "index"],
  23: ["Time", "ms"],
  24: ["Time", "us"],
  25: ["Time", "ns"],
  26: ["Frequency", "GHz"],
  27: ["Distance", "cm"],
  28: ["Distance", "m"],
  29: ["Distance", "mm"],
  30: ["Time", "hours"],
  255: ["Coordinate", ""],
};

/** Y unit codes (fytype) of the specification. */
const Y_UNITS = {
  0: "Arbitrary intensity",
  1: "Interferogram",
  2: "Absorbance",
  3: "Kubelka-Munk",
  4: "Counts",
  5: "Volts",
  6: "Degrees",
  7: "Milliamps",
  8: "Millimeters",
  9: "Millivolts",
  10: "Log(1/R)",
  11: "Percent",
  12: "Intensity",
  13: "Relative intensity",
  14: "Energy",
  16: "Decibel",
  19: "Temperature (F)",
  20: "Temperature (C)",
  21: "Temperature (K)",
  22: "Index of refraction",
  23: "Extinction coefficient",
  24: "Real",
  25: "Imaginary",
  26: "Complex",
  128: "Transmission",
  129: "Reflectance",
  130: "Arbitrary or single beam",
  131: "Emission",
};

/** Seconds per Z unit, for the Z units that are times (fztype). */
const Z_SECONDS = { 4: 1, 5: 60, 11: 86400, 23: 1e-3, 24: 1e-6, 25: 1e-9, 30: 3600 };

const iso = (ms) => new Date(ms).toISOString().slice(0, 19);

/** The packed fdate (year<<20 | month<<16 | day<<11 | hour<<6 | minute) in ms (UTC clock), or null. */
function packedDate(code) {
  const year = code >>> 20;
  const month = (code >>> 16) & 15;
  const day = (code >>> 11) & 31;
  const hour = (code >>> 6) & 31;
  const minute = code & 63;
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const date = new Date(ms);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null; // 31 February
  return ms;
}

/** n points from first to last in equal steps, the ends exact (as MATLAB linspace). */
function linspace(first, last, n) {
  const axis = new Float64Array(n);
  const step = (last - first) / (n - 1);
  for (let k = 0; k < n; k++) axis[k] = first + k * step;
  axis[n - 1] = last;
  return axis;
}

const VERSIONS = {
  0x4d: "the old (pre-1996) SPC format, version 0x4D",
  0x4c: "the big-endian (Motorola) SPC format, version 0x4C",
};

/** A DataView over the bytes of an ArrayBuffer, typed array or DataView. */
export function viewOf(bytes) {
  if (bytes instanceof DataView) return bytes;
  if (bytes instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && bytes instanceof SharedArrayBuffer)) return new DataView(bytes);
  if (ArrayBuffer.isView(bytes)) return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return null;
}

/**
 * Every spectrum (subfile) of one SPC file.
 * options: { file (name, for messages), cells (values still allowed),
 *            rows (rows still allowed) }
 * Returns { axis, axisLabel, axisUnit, rows: [Float64Array], subfiles:
 * [{ index, exponent, z, nextZ, noise, scans, w, timestamp }], header }.
 */
export function readSpc(bytes, options = {}) {
  const file = options.file ?? null;
  const prefix = file ? `${file}: ` : "";
  const view = viewOf(bytes);
  if (!view) fail("NO_BYTES", `${prefix}an SPC file must be given as bytes (ArrayBuffer or Uint8Array).`);
  if (view.byteLength > LIMITS.bytes) fail("TOO_LARGE", `${prefix}The file has ${view.byteLength} bytes; the limit is ${LIMITS.bytes}.`);
  const cellBudget = options.cells ?? LIMITS.cells;
  const rowBudget = options.rows ?? LIMITS.rows;
  const r = reader(view, prefix);
  const length = r.length;
  if (length < 512) fail("TRUNCATED", `${prefix}The file has ${length} bytes; an SPC file starts with a 512-byte header.`);
  const version = r.u8(1);
  if (version !== 0x4b) {
    const what = VERSIONS[version] ?? `not an SPC file (its version byte is 0x${version.toString(16).toUpperCase().padStart(2, "0")})`;
    fail("SPC_VERSION", `${prefix}This is ${what}; only the little-endian new format (0x4B) is read. Save the spectra again from the instrument software as SPC (new format) or as JCAMP-DX.`, { version });
  }
  const flags = r.u8(0);
  const mainExponent = r.i8(3);
  let p = r.u32(4);
  const n = r.u32(24);
  const multi = (flags & TMULTI) !== 0;
  const perAxis = (flags & TXYXYS) !== 0;
  const explicit = (flags & TXVALS) !== 0;
  const small = (flags & TSPREC) !== 0;
  if (n < 1 || (!multi && n !== 1)) fail("SPC_HEADER", `${prefix}The header declares ${n} subfiles${multi ? "" : " without the multifile flag"}; there must be one, or at least one with the multifile flag.`);
  if (perAxis && (!multi || !explicit)) fail("SPC_HEADER", `${prefix}Independent X arrays (flag TXYXYS) need both the multifile and the explicit-X flags.`);
  if (n > Math.floor((length - 512) / 32)) fail("TRUNCATED", `${prefix}The ${n} subfile headers the file declares do not fit in its ${length} bytes.`);
  if (n > rowBudget) fail("TOO_LARGE", `${prefix}${n} spectra; the limit is ${LIMITS.rows}.`);

  let cursor = 512;
  let axis = null;
  if (!perAxis) {
    const minimumWidth = small && (multi || mainExponent !== -128) ? 2 : 4;
    if (p < 1 || p > (length - cursor - 32 * n) / (minimumWidth * n + 4 * (explicit ? 1 : 0))) {
      fail("TRUNCATED", `${prefix}The declared ${p} points per spectrum (${n} spectra) cannot fit in the file's ${length} bytes.`);
    }
    if (p * n > cellBudget) fail("TOO_LARGE", `${prefix}${n} spectra of ${p} points: more than the ${LIMITS.cells} values a dataset may hold.`);
    if (explicit) {
      axis = r.f32s(cursor, p);
      cursor += 4 * p;
    } else {
      axis = linspace(r.f64(8), r.f64(16), p);
    }
  }
  const rows = [];
  const subfiles = [];
  let cells = 0;
  for (let row = 0; row < n; row++) {
    const start = cursor;
    r.u8(start + 31); // the whole 32-byte subfile header is there
    cursor += 32;
    const exponent = multi ? r.i8(start + 1) : mainExponent;
    const floatMode = exponent === -128;
    let count = p;
    if (perAxis) {
      count = r.u32(start + 16);
      if (count < 1) fail("SPC_HEADER", `${prefix}Subfile ${row + 1} declares no points; independent X arrays need a point count in every subfile.`);
      const local = r.f32s(cursor, count); // bounded: checked against the file before allocating
      cursor += 4 * count;
      cells += count;
      if (cells > cellBudget) fail("TOO_LARGE", `${prefix}More than the ${LIMITS.cells} values a dataset may hold.`);
      if (row === 0) {
        axis = local;
        p = count;
      } else if (local.length !== axis.length || local.some((x, k) => x !== axis[k])) {
        fail("AXIS_MISMATCH", `${prefix}Subfile ${row + 1} has different X values from subfile 1. Spectra are not resampled: only files whose subfiles share one axis can be read.`, { subfile: row + 1 });
      }
    }
    let values;
    let width;
    if (floatMode) {
      values = r.f32s(cursor, count);
      width = 4;
    } else if (small) {
      values = r.i16s(cursor, count, 2 ** (exponent - 16));
      width = 2;
    } else {
      values = r.i32s(cursor, count, 2 ** (exponent - 32));
      width = 4;
    }
    cursor += width * count;
    rows.push(values);
    subfiles.push({
      flags: r.u8(start),
      exponent,
      index: r.u16(start + 2),
      z: r.f32(start + 4),
      nextZ: r.f32(start + 8),
      noise: r.f32(start + 12),
      points: count,
      scans: r.u32(start + 20),
      w: r.f32(start + 24),
      byteOffset: start,
    });
  }
  for (const x of axis) if (!Number.isFinite(x)) fail("SPC_AXIS", `${prefix}The X values of the file are not all finite numbers.`);

  const dateCode = r.u32(32);
  const fileTime = packedDate(dateCode);
  const xCode = r.u8(28);
  const [axisLabel, axisUnit] = X_UNITS[xCode] ?? [`SPC X unit ${xCode}`, `code:${xCode}`];
  const yCode = r.u8(29);
  const zCode = r.u8(30);
  const zSeconds = Z_SECONDS[zCode];
  for (const sub of subfiles) {
    const offset = zSeconds !== undefined ? sub.z * zSeconds : NaN;
    sub.zOffsetSeconds = Number.isFinite(offset) ? offset : null;
    sub.timestamp = fileTime !== null && Number.isFinite(offset) ? iso(fileTime + offset * 1000) : null;
  }
  const logOffset = r.u32(248);
  const header = {
    version: "4B",
    flags,
    experimentType: r.u8(2),
    exponent: mainExponent,
    points: p,
    subfiles: n,
    xUnitCode: xCode,
    yUnitCode: yCode,
    yUnits: Y_UNITS[yCode] ?? `SPC Y unit ${yCode}`,
    zUnitCode: zCode,
    packedDate: dateCode,
    date: fileTime === null ? null : iso(fileTime),
    resolution: r.text(36, 9),
    instrument: r.text(45, 9),
    comment: r.text(88, 130),
    axisLabels: r.text(218, 30),
    logOffset,
    logText: logText(r, logOffset, cursor, prefix),
  };
  return { axis, axisLabel, axisUnit, rows, subfiles, header };
}

/** The text of the log block (flogoff), checked to lie after the data. */
function logText(r, offset, dataEnd, prefix) {
  if (offset === 0) return "";
  if (offset < dataEnd) fail("SPC_LOG", `${prefix}The log block (byte ${offset}) overlaps the spectral data (which end at byte ${dataEnd}).`);
  const size = r.u32(offset);
  r.u32(offset + 16); // the whole 20-byte log header is there
  const textOffset = r.u32(offset + 8);
  if (size < 64 || textOffset < 64 || textOffset > size || size > r.length - offset) fail("SPC_LOG", `${prefix}The log block has an invalid size (${size}) or text offset (${textOffset}).`);
  return r.text(offset + textOffset, size - textOffset);
}
