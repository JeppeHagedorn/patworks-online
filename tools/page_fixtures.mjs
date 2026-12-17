#!/usr/bin/env node
// Small synthetic JCAMP-DX, SPC, OPUS and MRSpectra sets, with reference
// tables, for the page's "Open spectra…" checks (tools/check_page.mjs). Deterministic: the
// same bytes on every run, from a fixed-seed generator, so nothing binary is
// committed. Every set has enough calibration spectra (at least 6) and
// points (at least 10) for the page.
//
//   node tools/page_fixtures.mjs <directory>    writes every set there, one
//                                               folder per set (for trying
//                                               them on an iPad)
//
// The spectra are a fixed water band, an analyte band whose height is the
// reference value and an interfering band, times a scatter factor, plus an
// offset, a slope and a little noise: SNV and two or three latent variables
// predict the reference values well.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** xorshift32 in [0, 1), from a fixed seed. */
function generator(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 2 ** 32;
  };
}

/** n points from first to last, as the readers compute an even axis (MATLAB linspace). */
const axisOf = (first, last, n) => Array.from({ length: n }, (_, k) => (k === n - 1 ? last : first + (k * (last - first)) / (n - 1)));

/** Spectra on an axis with reference values: { y, rows } (rows: arrays of absorbances). */
export function synthetic({ count, axis, seed = 1 }) {
  const random = generator(seed);
  const band = (x, centre, width) => Math.exp(-0.5 * ((x - centre) / width) ** 2);
  const lo = axis[0];
  const span = axis[axis.length - 1] - lo || 1;
  const y = [];
  const rows = [];
  for (let i = 0; i < count; i++) {
    const value = Math.round((5 + 10 * random()) * 100) / 100; // two decimals, as a lab writes them
    const interferent = random();
    const scatter = 0.9 + 0.2 * random();
    const offset = 0.05 * random();
    const slope = 0.1 * random();
    y.push(value);
    rows.push(
      axis.map((x) => {
        const t = (x - lo) / span;
        const centre = lo + 0.5 * span;
        const water = 0.8 * band(x, lo + 0.8 * span, 0.12 * span); // the same in every sample
        const signal = 0.3 + water + 0.01 * value * band(x, centre, 0.1 * span) + 0.05 * interferent * band(x, lo + 0.25 * span, 0.08 * span);
        return Math.round((scatter * signal + offset + slope * t + 2e-4 * (random() - 0.5)) * 1e6) / 1e6;
      }),
    );
  }
  return { y, rows };
}

/** A JCAMP-DX 4.24 file: one spectrum, even axis, AFFN, Y in millionths; UTF-8 (ASCII unless the title is not). */
export function jcampFile({ title, first, last, values, units = "NANOMETERS" }) {
  const n = values.length;
  const lines = [
    `##TITLE=${title}`,
    "##JCAMP-DX=4.24",
    "##DATA TYPE=NEAR INFRARED SPECTRUM",
    `##XUNITS=${units}`,
    "##YUNITS=ABSORBANCE",
    "##XFACTOR=1",
    "##YFACTOR=0.000001",
    `##FIRSTX=${first}`,
    `##LASTX=${last}`,
    `##NPOINTS=${n}`,
    "##XYDATA=(X++(Y..Y))",
  ];
  const axis = axisOf(first, last, n);
  for (let k = 0; k < n; k += 10) {
    lines.push([String(axis[k]), ...values.slice(k, k + 10).map((v) => String(Math.round(v * 1e6)))].join(" "));
  }
  lines.push("##END=");
  return Buffer.from(lines.join("\r\n") + "\r\n", "utf8");
}

/** An SPC file (new format 0x4B), even axis in nm, float32 values; several rows make a multifile. */
export function spcFile({ first, last, rows }) {
  const n = rows.length;
  const p = rows[0].length;
  const multi = n > 1;
  const buffer = Buffer.alloc(512 + n * (32 + 4 * p));
  buffer.writeUInt8(multi ? 0x04 : 0, 0); // TMULTI
  buffer.writeUInt8(0x4b, 1);
  buffer.writeUInt8(0x0f, 2); // NIR
  buffer.writeInt8(-128, 3); // float32 values
  buffer.writeUInt32LE(p, 4);
  buffer.writeDoubleLE(first, 8);
  buffer.writeDoubleLE(last, 16);
  buffer.writeUInt32LE(n, 24);
  buffer.writeUInt8(3, 28); // x: nm
  buffer.writeUInt8(2, 29); // y: absorbance
  buffer.write("synthetic", 88, "latin1"); // comment
  let at = 512;
  rows.forEach((row, k) => {
    buffer.writeInt8(-128, at + 1);
    buffer.writeUInt16LE(k, at + 2);
    at += 32;
    for (const v of row) {
      buffer.writeFloatLE(v, at);
      at += 4;
    }
  });
  return buffer;
}

/**
 * A Bruker OPUS file, laid out as tools/make_reader_fixtures.py writes one
 * from the public description of the format: the header, a directory (an
 * entry for itself, then one per block), one data block of float32 values
 * and its data-status parameters (NPT, DPF, FXV, LXV, CSF, DXU, DAT, TIM),
 * and a sample parameter section. `kind` is the data type (4 absorbance,
 * 5 transmittance); the axis is linspace(first, last, n) in `dxu` units.
 */
export function opusFile({ first, last, values, dxu = "WN", kind = 4, sample = "synthetic", date = "15/11/2026", time = "09:37:42.000 (GMT+1)" }) {
  const typeWord = (component, role, klass, dataType) => (component | (role << 2) | (klass << 4) | (dataType << 10) | (1 << 30)) >>> 0;
  const record = (name, type, value) => {
    let data;
    if (type === 0) {
      data = Buffer.alloc(4);
      data.writeInt32LE(value);
    } else if (type === 1) {
      data = Buffer.alloc(8);
      data.writeDoubleLE(value);
    } else {
      const text = Buffer.from(`${value}\0`, "latin1");
      data = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4)]);
    }
    const head = Buffer.alloc(8);
    head.write(name, 0, "latin1");
    head.writeUInt16LE(type, 4);
    head.writeUInt16LE(data.length / 2, 6);
    return Buffer.concat([head, data]);
  };
  const end = Buffer.from([0x45, 0x4e, 0x44, 0, 0, 0, 0, 0]);
  const parameters = (records) => Buffer.concat([...records, end]);
  const points = Buffer.alloc(4 * values.length);
  values.forEach((v, k) => points.writeFloatLE(v, 4 * k));
  const status = parameters([
    record("NPT", 0, values.length),
    record("DPF", 0, 1),
    record("FXV", 1, first),
    record("LXV", 1, last),
    record("CSF", 1, 1),
    record("DXU", 2, dxu),
    record("DAT", 2, date),
    record("TIM", 2, time),
  ]);
  const section = parameters([record("SNM", 2, sample)]);
  const blocks = [
    [typeWord(0, 0, 10, 0), section],
    [typeWord(3, 3, 0, kind), points],
    [typeWord(3, 3, 1, kind), status],
  ];
  const entries = blocks.length + 1;
  const directoryBytes = 12 * entries;
  const header = Buffer.alloc(24);
  header.set([0x0a, 0x0a, 0xfe, 0xfe]);
  header.writeDoubleLE(920622.0, 4);
  header.writeUInt32LE(24, 12);
  header.writeUInt32LE(entries, 16);
  header.writeUInt32LE(entries, 20);
  const directory = Buffer.alloc(directoryBytes);
  directory.writeUInt32LE(typeWord(0, 0, 0, 13), 0);
  directory.writeUInt32LE(directoryBytes / 4, 4);
  directory.writeUInt32LE(24, 8);
  let at = 24 + directoryBytes;
  blocks.forEach(([type, data], k) => {
    directory.writeUInt32LE(type, 12 * (k + 1));
    directory.writeUInt32LE(data.length / 4, 12 * (k + 1) + 4);
    directory.writeUInt32LE(at, 12 * (k + 1) + 8);
    at += data.length;
  });
  return Buffer.concat([header, directory, ...blocks.map(([, data]) => data)]);
}

/**
 * An MRSpectra export: { binary, sidecar }. The binary holds the rows'
 * float32 values one after the other (C order, Shape [rows, points]); the
 * sidecar's spectraDimensions give the shape, labels, units and the axis.
 */
export function mrspectraFiles({ axis, rows, axisLabel = "Raman shift", axisUnit = "cm^-1" }) {
  const binary = Buffer.alloc(4 * rows.length * axis.length);
  rows.flat().forEach((v, k) => binary.writeFloatLE(v, 4 * k));
  const sidecar = JSON.stringify({
    spectraDimensions: { Shape: [rows.length, axis.length], Labels: ["Repetition", axisLabel], Units: ["index", axisUnit], AxesCoords: [[], axis] },
  });
  return { binary, sidecar: Buffer.from(sidecar, "utf8") };
}

const csvLine = (cells, delimiter = ",") => cells.join(delimiter);

/**
 * Every set, as { name: [{ name, buffer }] }. Ids: JCAMP spectra carry
 * titles ("Sample 01"); where every title is the same the file names are the
 * ids ("a01.jdx"); SPC spectra are named by file ("c.spc") or file and
 * position ("run1.spc#2").
 */
export function pageFixtures() {
  const nm = { first: 1100, last: 1300, n: 101 };
  const axis = axisOf(nm.first, nm.last, nm.n);
  const sets = {};
  const file = (name, buffer) => ({ name, buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer, "utf8") });

  // JCAMP-DX: 12 files with titles; the table names ten by title, two by
  // file name without extension, and one sample that has no file.
  const jc = synthetic({ count: 12, axis, seed: 11 });
  const jcFiles = jc.rows.map((values, i) => file(`s${String(i + 1).padStart(2, "0")}.jdx`, jcampFile({ title: `Sample ${String(i + 1).padStart(2, "0")}`, first: nm.first, last: nm.last, values })));
  const jcRole = (i) => ((i + 1) % 4 === 0 ? "test" : "calibration");
  const jcId = (i) => (i < 10 ? `Sample ${String(i + 1).padStart(2, "0")}` : `s${i + 1}`);
  const jcTable = [csvLine(["Sample", "Role", "Moisture (%)"]), ...jc.y.map((v, i) => csvLine([jcId(i), jcRole(i), v])), csvLine(["Sample 99", "calibration", "9.99"])].join("\n") + "\n";
  sets.jcamp = [...jcFiles, file("refs.csv", jcTable)];

  // SPC: two multifiles (8 and 5 subfiles); semicolons and decimal commas,
  // a batch column.
  const sp = synthetic({ count: 13, axis, seed: 23 });
  const spIds = [...Array.from({ length: 8 }, (_, k) => `run1.spc#${k + 1}`), ...Array.from({ length: 5 }, (_, k) => `run2.spc#${k + 1}`)];
  const spTable =
    [csvLine(["id", "role", "batch", "fat [%]"], ";"), ...sp.y.map((v, i) => csvLine([spIds[i], i % 5 === 4 ? "test" : "cal", i < 8 ? "B1" : "B2", String(v).replace(".", ",")], ";"))].join("\r\n") + "\r\n";
  sets.spc = [file("run1.spc", spcFile({ first: nm.first, last: nm.last, rows: sp.rows.slice(0, 8) })), file("run2.spc", spcFile({ first: nm.first, last: nm.last, rows: sp.rows.slice(8) })), file("fat.csv", spTable)];

  // Mixed: six JCAMP-DX files with one title (so ids are file names), one
  // SPC multifile and one single SPC file, on the same axis; a tab table.
  const mx = synthetic({ count: 11, axis, seed: 37 });
  const mxFiles = mx.rows.slice(0, 6).map((values, i) => file(`a0${i + 1}.jdx`, jcampFile({ title: "NIR spectrum", first: nm.first, last: nm.last, values })));
  const mxIds = ["a01", "a02.jdx", "a03.jdx", "a04", "a05.jdx", "a06.jdx", "b.spc#1", "b.spc#2", "b.spc#3", "b.spc#4", "c"];
  const mxTable = [csvLine(["ID", "protein (g/L)", "role"], "\t"), ...mx.y.map((v, i) => csvLine([mxIds[i], v, i === 2 || i === 8 ? "test" : "calibration"], "\t"))].join("\n") + "\n";
  sets.mixed = [...mxFiles, file("b.spc", spcFile({ first: nm.first, last: nm.last, rows: mx.rows.slice(6, 10) })), file("c.spc", spcFile({ first: nm.first, last: nm.last, rows: mx.rows.slice(10) })), file("protein.txt", mxTable)];

  // Mixed on two axes: the same JCAMP-DX files with an SPC file to 1302 nm.
  const other = synthetic({ count: 2, axis: axisOf(1100, 1302, 102), seed: 41 });
  sets.mixedAxes = [...mxFiles, file("d.spc", spcFile({ first: 1100, last: 1302, rows: other.rows })), file("protein.txt", mxTable)];

  // Eight points per spectrum: fewer than the page needs.
  const short = synthetic({ count: 8, axis: axisOf(1100, 1114, 8), seed: 53 });
  sets.shortSpectra = [
    ...short.rows.map((values, i) => file(`p${i + 1}.jdx`, jcampFile({ title: `P${i + 1}`, first: 1100, last: 1114, values }))),
    file("short.csv", ["id,y", ...short.y.map((v, i) => `P${i + 1},${v}`)].join("\n") + "\n"),
  ];

  // OPUS: twelve absorbance files on a wavenumber axis (9000 to 7000 cm^-1),
  // most named .0, repeats .1, one .opus; a table with a lot column naming
  // some by file name without extension.
  const wn = { first: 9000, last: 7000, n: 101 };
  const wnAxis = axisOf(wn.first, wn.last, wn.n);
  const op = synthetic({ count: 12, axis: wnAxis, seed: 71 });
  const opNames = ["t01.0", "t02.0", "t03.0", "t03.1", "t04.0", "t05.0", "t06.0", "t06.1", "t07.0", "t08.0", "t09.0", "t10.opus"];
  const opIds = ["t01", "t02.0", "t03.0", "t03.1", "t04.0", "t05", "t06.0", "t06.1", "t07.0", "t08.0", "t09.0", "t10"];
  const opFiles = op.rows.map((values, i) => file(opNames[i], opusFile({ first: wn.first, last: wn.last, values, sample: opNames[i] })));
  const opTable =
    [csvLine(["Spectrum", "Role", "Lot", "Protein (%)"]), ...op.y.map((v, i) => csvLine([opIds[i], i % 4 === 3 ? "test" : "calibration", i < 6 ? "L1" : "L2", v]))].join("\n") + "\n";
  sets.opus = [...opFiles, file("protein.csv", opTable)];

  // MRSpectra: two Raman runs (5 and 4 repetitions) on one measured shift
  // axis, each with its sidecar; one point of run2 is not finite, so that
  // variable is left out of both (as PATworks does).
  const shift = Array.from({ length: 101 }, (_, k) => Math.fround(400 + 10.25 * k + 1e-3 * k * k));
  const mr = synthetic({ count: 9, axis: shift, seed: 83 });
  const run1 = mrspectraFiles({ axis: shift, rows: mr.rows.slice(0, 5) });
  const run2Rows = mr.rows.slice(5).map((row) => row.slice());
  run2Rows[2][50] = NaN;
  const run2 = mrspectraFiles({ axis: shift, rows: run2Rows });
  const mrIds = [...Array.from({ length: 5 }, (_, k) => `run1.mrspectra#${k + 1}`), ...Array.from({ length: 4 }, (_, k) => `run2.mrspectra#${k + 1}`)];
  const mrTable = [csvLine(["id", "role", "ethanol [% v/v]"]), ...mr.y.map((v, i) => csvLine([mrIds[i], i === 4 || i === 8 ? "test" : "cal", v]))].join("\n") + "\n";
  sets.mrspectra = [file("run1.mrspectra", run1.binary), file("run1.json", run1.sidecar), file("run2.mrspectra", run2.binary), file("run2.json", run2.sidecar), file("ethanol.csv", mrTable)];

  // JCAMP-DX (in 1/CM) and OPUS on one wavenumber axis; ids are titles and
  // file names.
  const mo = synthetic({ count: 10, axis: wnAxis, seed: 97 });
  const moJcamp = mo.rows.slice(0, 5).map((values, i) => file(`j${i + 1}.dx`, jcampFile({ title: `Tablet J${i + 1}`, first: wn.first, last: wn.last, values, units: "1/CM" })));
  const moOpus = mo.rows.slice(5).map((values, i) => file(`k${i + 1}.0`, opusFile({ first: wn.first, last: wn.last, values })));
  const moIds = [...Array.from({ length: 5 }, (_, i) => `Tablet J${i + 1}`), ...Array.from({ length: 5 }, (_, i) => `k${i + 1}`)];
  const moTable = [csvLine(["sample", "role", "API (mg)"], ";"), ...mo.y.map((v, i) => csvLine([moIds[i], i === 1 || i === 7 ? "test" : "calibration", v], ";"))].join("\n") + "\n";
  sets.mixedOpus = [...moJcamp, ...moOpus, file("api.csv", moTable)];
  return sets;
}

// Run as a script: write every set to the directory given.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const target = process.argv[2];
  if (!target) {
    console.error("usage: node tools/page_fixtures.mjs <directory>");
    process.exit(2);
  }
  for (const [set, files] of Object.entries(pageFixtures())) {
    if (!Array.isArray(files) || !files[0]?.buffer) continue;
    mkdirSync(join(target, set), { recursive: true });
    for (const { name, buffer } of files) writeFileSync(join(target, set, name), buffer);
    console.log(`${set}: ${files.map((f) => f.name).join(", ")}`);
  }
}
