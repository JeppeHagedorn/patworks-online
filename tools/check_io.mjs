#!/usr/bin/env node
// Read the JCAMP-DX and SPC fixtures of tools/fixtures/io (written by
// tools/make_io_fixtures.py from the format specifications, independently of
// the readers) through pw.datasets.fromJCAMP and fromSPC, and compare every
// value with what the generator encoded; check that every malformed file
// gives its typed error; that no truncated file is read (every prefix of
// several files is tried); and that mutated files give a dataset or a typed
// error, never another exception and never a hang.
//
//   node tools/check_io.mjs
//
// Exits non-zero on any failure. No WebAssembly is needed.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = root + "tools/fixtures/io/";
const manifest = JSON.parse(readFileSync(dir + "expected.json", "utf8"));
const array = (name) => manifest.arrays[name].map((v) => (v === null ? NaN : v));

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const bytesOf = (name) => {
  const buffer = readFileSync(dir + name);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
};
const input = (reader, name) => (reader === "jcamp" ? { name, text: Buffer.from(bytesOf(name)).toString("latin1") } : { name, bytes: bytesOf(name) });
const read = (reader, files, options) => (reader === "jcamp" ? pw.datasets.fromJCAMP(files, options) : pw.datasets.fromSPC(files, options));
const outcome = (run) => {
  try {
    return { dataset: run() };
  } catch (error) {
    return { error };
  }
};
const typed = (error) => error instanceof pw.PatworksError && typeof error.code === "string" && /^[A-Z][A-Z0-9_]+$/.test(error.code) && error.message.length > 10;

/** First difference between two numeric arrays (Object.is per cell), or "". */
const differ = (actual, expected, what) => {
  if (actual.length !== expected.length) return `${what}: ${actual.length} values, expected ${expected.length}`;
  for (let k = 0; k < expected.length; k++) {
    if (!Object.is(actual[k], expected[k])) return `${what}[${k}] = ${actual[k]}, expected ${expected[k]}`;
  }
  return "";
};

// ------------------------------------------------------------ every case
console.log(`${manifest.cases.length} fixture cases from ${manifest.generator}\n`);
for (const entry of manifest.cases) {
  const files = entry.files.map((name) => input(entry.reader, name));
  const result = outcome(() => read(entry.reader, files.length === 1 ? files[0] : files, entry.options));
  if (entry.error) {
    const { error } = result;
    check(
      `${entry.name}: ${entry.error}`,
      error !== undefined && typed(error) && error.code === entry.error,
      error ? `${error.code ?? error.name}: ${error.message}` : "read without an error",
    );
    continue;
  }
  if (result.error) {
    check(entry.name, false, `${result.error.code ?? result.error.name}: ${result.error.message}`);
    continue;
  }
  const d = result.dataset;
  const e = entry.expect;
  const problems = [];
  if (JSON.stringify(d.ids) !== JSON.stringify(e.ids)) problems.push(`ids ${JSON.stringify(d.ids)}, expected ${JSON.stringify(e.ids)}`);
  if (d.axisName !== e.axisName || d.axisUnit !== e.axisUnit) problems.push(`axis "${d.axisName}" "${d.axisUnit}", expected "${e.axisName}" "${e.axisUnit}"`);
  problems.push(differ(d.axis, array(e.axis), "axis"));
  const X = e.X.flatMap((name) => array(name));
  problems.push(differ(d.X, X, "X"));
  if (d.rows !== e.X.length) problems.push(`${d.rows} rows, expected ${e.X.length}`);
  if (!d.y.every(Number.isNaN) || d.responseName !== "" || !d.roles.every((r) => r === "calibration")) problems.push("a response or a role that was not given");
  const spectra = d.source.spectra;
  if (e.encoding && !spectra.every((s) => s.encoding === e.encoding)) problems.push(`encoding ${spectra[0].encoding}, expected ${e.encoding}`);
  if (e.timestamp && spectra[0].timestamp !== e.timestamp) problems.push(`timestamp ${spectra[0].timestamp}, expected ${e.timestamp}`);
  if (e.timestamps && JSON.stringify(spectra.map((s) => s.timestamp)) !== JSON.stringify(e.timestamps)) problems.push(`timestamps ${JSON.stringify(spectra.map((s) => s.timestamp))}`);
  if (e.date && d.source.files[0].date !== e.date) problems.push(`date ${d.source.files[0].date}, expected ${e.date}`);
  if (e.comment && d.source.files[0].comment !== e.comment) problems.push(`comment "${d.source.files[0].comment}"`);
  if (e.logText && d.source.files[0].logText !== e.logText) problems.push(`log text ${JSON.stringify(d.source.files[0].logText)}`);
  const found = problems.filter(Boolean);
  check(`${entry.name} (${d.rows} x ${d.cols}, every value)`, !found.length, found.join("; "));
}

// ------------------------------------------------------------ inputs and options
console.log("\ninputs and options");
try {
  const name = "ir_difdup.jdx";
  const text = input("jcamp", name).text;
  const fromText = pw.datasets.fromJCAMP(text, { name });
  const raw = bytesOf(name);
  const fromBytes = pw.datasets.fromJCAMP(raw, { name });
  const fromBuffer = pw.datasets.fromJCAMP({ name, bytes: raw.slice().buffer });
  check("JCAMP: text, bytes and { name, bytes } give the same dataset", !differ(fromBytes.X, fromText.X, "X") && !differ(fromBuffer.X, fromText.X, "X") && fromBytes.ids[0] === fromText.ids[0]);
  const unnamed = pw.datasets.fromJCAMP(text);
  check("JCAMP: an unnamed file is named imported, ids from its title", unnamed.name === "imported" && unnamed.ids[0] === "IR reference" && unnamed.source.file === null);

  const spcName = "ir_multi.spc";
  const b = bytesOf(spcName);
  // A Node Buffer from a pool has a non-zero byteOffset: the view must respect it.
  const pooled = Buffer.concat([Buffer.from("xxxx"), Buffer.from(b)]).subarray(4);
  const variants = [b, b.slice().buffer, new DataView(b.slice().buffer), pooled, { name: spcName, bytes: b }];
  const reads = variants.map((v) => pw.datasets.fromSPC(v, v.name ? {} : { name: spcName }));
  check("SPC: Uint8Array, ArrayBuffer, DataView, offset Buffer and { name, bytes } read the same", reads.every((r) => !differ(r.X, reads[0].X, "X") && r.ids.join() === reads[0].ids.join()));
  check("SPC: an unnamed multifile gets ids file1#1, file1#2, ...", pw.datasets.fromSPC(b.slice().buffer).ids.join() === "file1#1,file1#2,file1#3,file1#4");

  const withY = pw.datasets.fromSPC(b, { name: spcName, y: [1.5, null, 3, NaN], ids: ["a", "b", "c", "d"], roles: ["calibration", "calibration", "test", "test"], responseName: "fat", responseUnit: "%" });
  check(
    "SPC options: y (null and NaN missing), ids, roles, response name and unit",
    differ(withY.y, [1.5, NaN, 3, NaN], "y") === "" && withY.ids.join() === "a,b,c,d" && withY.role("test").rows === 2 && withY.responseName === "fat" && withY.responseUnit === "%",
  );
  const roleAll = pw.datasets.fromSPC(b, { roles: "test", groups: ["g1", "g1", "g2", "g2"], groupName: "batch" });
  check("SPC options: one role for all, groups", roleAll.role("test").rows === 4 && roleAll.groupNames().join() === "g1,g2" && roleAll.groupName === "batch");
  const errorCode = (run) => {
    const { error } = outcome(run);
    return error === undefined ? "no error" : typed(error) ? error.code : `untyped ${error}`;
  };
  const codes = [
    errorCode(() => pw.datasets.fromSPC(b, { y: [1, 2] })),
    errorCode(() => pw.datasets.fromSPC(b, { y: [1, 2, "3", 4] })),
    errorCode(() => pw.datasets.fromSPC(b, { ids: ["a", "a", "b", "c"] })),
    errorCode(() => pw.datasets.fromSPC(b, { roles: "training" })),
    errorCode(() => pw.datasets.fromSPC(b, { response: "fat" })),
    errorCode(() => pw.datasets.fromJCAMP(text, { peakTables: "maybe" })),
    errorCode(() => pw.datasets.fromSPC(undefined)),
    errorCode(() => pw.datasets.fromSPC("not bytes")),
    errorCode(() => pw.datasets.fromSPC([])),
    errorCode(() => pw.datasets.fromJCAMP(undefined)),
    errorCode(() => pw.datasets.fromJCAMP(42)),
    errorCode(() => pw.datasets.fromSPC([{ name: "same.spc", bytes: bytesOf("nir_float.spc") }, { name: "same.spc", bytes: bytesOf("nir_float_b.spc") }])),
  ];
  const expected = ["SHAPE_MISMATCH", "INVALID_OPTION", "DUPLICATE_ID", "UNKNOWN_ROLE", "INVALID_OPTION", "INVALID_OPTION", "NO_BYTES", "NO_BYTES", "NO_BYTES", "NO_TEXT", "NO_TEXT", "DUPLICATE_ID"];
  check("option and input errors are typed", JSON.stringify(codes) === JSON.stringify(expected), JSON.stringify(codes));

  // Limits: refused before allocation, quickly.
  const t0 = performance.now();
  const huge = new Uint8Array(64e6 + 1);
  const big = text.replace("##NPOINTS=181", "##NPOINTS=60000000").replace("##LASTX=400", "##LASTX=-3000000");
  const limitCodes = [errorCode(() => pw.datasets.fromSPC(huge)), errorCode(() => pw.datasets.fromJCAMP(big))];
  check("limits: a 64 MB SPC and a JCAMP declaring 6e7 points are refused (TOO_LARGE)", limitCodes.join() === "TOO_LARGE,TOO_LARGE" && performance.now() - t0 < 5000, limitCodes.join());

  // A dataset read from SPC survives the CSV round trip cell by cell.
  const csv = pw.datasets.fromCSV(pw.datasets.toCSV(withY));
  check("SPC -> toCSV -> fromCSV keeps ids, roles, axis, X and y bit for bit", !differ(csv.X, withY.X, "X") && !differ(csv.axis, withY.axis, "axis") && !differ(csv.y, withY.y, "y") && csv.ids.join() === withY.ids.join() && csv.roles.join() === withY.roles.join());
  const windowed = pw.datasets.fromJCAMP(text).window(3000, 2000);
  check("a descending JCAMP axis windows like any dataset", windowed.axis[0] === 3000 && windowed.axis[windowed.cols - 1] === 2000);
} catch (error) {
  check("inputs and options: no unexpected exception", false, error.stack ?? String(error));
}

// ------------------------------------------------------------ truncation
console.log("\ntruncation: every prefix of a file is refused with a typed error");
for (const name of ["nir_float.spc", "ir_int32.spc", "ir_multi.spc", "multi_exponents.spc", "multi_int16.spc", "multi_txvals.spc", "raman_int16.spc", "uv_txvals.spc", "nir_log.spc", "xyxys.spc"]) {
  const full = bytesOf(name);
  const reference = pw.datasets.fromSPC(full, { name });
  // Bytes after the data (a TXYXYS directory) are not read: a prefix that keeps the data is the same file.
  const dataEnd = name === "xyxys.spc" ? 512 + 3 * (32 + 24 * 4 * 2) : full.length;
  let bad = "";
  for (let length = 0; length < full.length && !bad; length++) {
    const { dataset, error } = outcome(() => pw.datasets.fromSPC(full.subarray(0, length), { name }));
    if (length < dataEnd) {
      if (!error || !typed(error)) bad = `${length} bytes: ${error ? error : "read as a dataset"}`;
    } else if (error || differ(dataset.X, reference.X, "X")) bad = `${length} bytes: ${error ? error.message : "different values"}`;
  }
  check(`${name}: all ${full.length} shorter prefixes`, !bad, bad);
}
for (const name of ["small_difdup.jdx", "ir_sqzdup.jdx", "nir_link.jdx", "ir_xypoints.jdx"]) {
  const full = input("jcamp", name).text;
  const end = full.lastIndexOf("##END=") + "##END=".length;
  let bad = "";
  for (let length = 0; length < end && !bad; length++) {
    const { error } = outcome(() => pw.datasets.fromJCAMP(full.slice(0, length), { name }));
    if (!error || !typed(error)) bad = `${length} characters: ${error ? error : "read as a dataset"}`;
  }
  check(`${name}: all ${end} prefixes that cut the last ##END=`, !bad, bad);
}

// ------------------------------------------------------------ mutation
console.log("\nmutation: a changed byte gives a dataset or a typed error, never another exception or a hang");
let seed = 0x9e3779b9;
const random = () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 2 ** 32;
};
const asdf = "0123456789@ABCDEFGHIabcdefghi%JKLMNOPQRjklmnopqrSTUVWXYZs? ,;+-.\nE#=";
for (const [reader, names] of [
  ["spc", ["nir_float.spc", "ir_multi.spc", "multi_exponents.spc", "multi_int16.spc", "xyxys.spc", "nir_log.spc"]],
  ["jcamp", ["small_difdup.jdx", "ir_difdup.jdx", "nir_link.jdx", "uvvis_affn_decimal.jdx", "ir_xypoints.jdx"]],
]) {
  for (const name of names) {
    const full = bytesOf(name);
    let worst = 0;
    let bad = "";
    let datasets = 0;
    for (let trial = 0; trial < 400 && !bad; trial++) {
      const copy = full.slice();
      const edits = 1 + Math.floor(random() * 3);
      for (let k = 0; k < edits; k++) {
        // SPC: anywhere, biased to the headers; JCAMP: a character of the data alphabet.
        const at = reader === "spc" && random() < 0.6 ? Math.floor(random() * Math.min(copy.length, 600)) : Math.floor(random() * copy.length);
        copy[at] = reader === "spc" ? Math.floor(random() * 256) : asdf.charCodeAt(Math.floor(random() * asdf.length));
      }
      const t0 = performance.now();
      const { dataset, error } = outcome(() => (reader === "spc" ? pw.datasets.fromSPC(copy, { name }) : pw.datasets.fromJCAMP(copy, { name })));
      worst = Math.max(worst, performance.now() - t0);
      if (error && !typed(error)) bad = `trial ${trial}: ${error.stack ?? error}`;
      if (dataset) datasets++;
    }
    check(`${name}: 400 mutated copies (${datasets} still read, slowest ${worst.toFixed(1)} ms)`, !bad && worst < 2000, bad);
  }
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nEvery JCAMP-DX and SPC check passed.");
process.exit(failures ? 1 : 0);
