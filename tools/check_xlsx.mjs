#!/usr/bin/env node
// Check Excel workbooks (pw.datasets.fromXLSX, web/workbook.js) and
// pw.datasets.importSpectra against:
//   1. PATworks' own tests of readTable and importSpectra
//      (tools/fixtures/xlsx/patworks.json, copied from ReadTableTest.m,
//      ImportReportHandoffExpansionTest.m and NativeOnlyContractsTest.m by
//      tools/extract_xlsx_patworks_fixtures.py), on the very tables the tests
//      write, as .csv and .xlsx;
//   2. an independent reading of every fixture workbook
//      (tools/fixtures/xlsx/expected.json, by tools/make_xlsx_fixtures.py:
//      openpyxl's cells, readTable.m's rules applied in Python), and the
//      error code of every malformed file;
// and that every prefix of a workbook and mutated workbooks give a typed
// error (never another exception, never a hang); that importSpectra hands
// each instrument format to its reader unchanged (the JCAMP-DX, SPC, OPUS
// and MRSpectra fixtures of check_io and check_readers), applies
// MissingVariables and Metadata as PATworks does, and sorts SPC spectra by
// time; and it times a workbook of the beer and of the glucose study's shape.
//
// Tolerances: numbers are compared bit for bit (Object.is: -0 and NaN
// too). A workbook holds a double as decimal text; Python's float() and
// JavaScript's Number() both round it correctly, so any difference is an
// error. PATworks' own cases use the tests' AbsTol (1e-12 for the Excel
// case, exact otherwise).
//
//   node tools/check_xlsx.mjs
//
// Exits non-zero on any failure. No WebAssembly is needed.

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { deflateRawSync, crc32 as zlibCrc32 } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = `${root}tools/fixtures/xlsx/`;
const manifest = JSON.parse(readFileSync(`${dir}expected.json`, "utf8"));
const patworks = JSON.parse(readFileSync(`${dir}patworks.json`, "utf8"));

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const bytesOf = (path) => {
  const buffer = readFileSync(path);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
};
const outcome = async (run) => {
  try {
    return { dataset: await run() };
  } catch (error) {
    return { error };
  }
};
const typed = (error) => error instanceof pw.PatworksError && typeof error.code === "string" && /^[A-Z][A-Z0-9_]+$/.test(error.code) && error.code !== "INTERNAL" && error.message.length > 10;
const value = (v) => (v === null ? NaN : v);
/** First difference of two numeric lists within absTol (0: Object.is), or "". */
const differ = (actual, expected, what, absTol = 0) => {
  if (actual.length !== expected.length) return `${what}: ${actual.length} values, expected ${expected.length}`;
  for (let k = 0; k < expected.length; k++) {
    const a = actual[k];
    const e = value(expected[k]);
    const ok = absTol === 0 ? Object.is(a, e) : (Number.isNaN(a) && Number.isNaN(e)) || Math.abs(a - e) <= absTol;
    if (!ok) return `${what}[${k}] = ${a}, expected ${e}`;
  }
  return "";
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const samplesOf = (d) => d.sourceRows.map((r) => d.source.spectra[r].samples);

// ------------------------------------------- 1. PATworks' own test cases
console.log(`1. ${patworks.cases.length} cases of PATworks' tests (${patworks.generator}, PATworks ${patworks.patworks.slice(0, 7)})\n`);
const pwFile = (entry) => (entry.table ? `${dir}pw_${entry.table}.${entry.format}` : `${dir}pw_unknown.zzz`);
for (const entry of patworks.cases) {
  const quoted = `${entry.source.file}:${entry.source.lines[0] ?? ""}`;
  const name = `${entry.name} (${quoted}${entry.derived ? `; derived: ${entry.derived}` : ""})`;
  const options = entry.options;
  let run;
  if (entry.call === "fromTable") run = () => pw.datasets.fromTable(readFileSync(pwFile(entry), "utf8"), options);
  else if (entry.call === "fromXLSX") run = () => pw.datasets.fromXLSX({ name: `tidy.xlsx`, bytes: bytesOf(pwFile(entry)) }, options);
  else if (entry.options.engine) run = () => pw.datasets.importSpectra(undefined, options); // refused before the file is looked at, as in PATworks
  else run = () => pw.datasets.importSpectra({ name: `${entry.table ?? "unknown"}.${entry.format}`, bytes: bytesOf(pwFile(entry)) }, options);
  const { dataset: d, error } = await outcome(run);
  if (entry.error) {
    check(`${name}: ${entry.error} (${entry.matlabError})`, error !== undefined && typed(error) && error.code === entry.error, error ? `${error.code}: ${error.message}` : "read without an error");
    continue;
  }
  if (error) {
    check(name, false, `${error.code}: ${error.message}`);
    continue;
  }
  const e = entry.expect;
  const tol = e.absTol ?? 0;
  const problems = [];
  if (e.X) problems.push(differ(d.X, e.X.flat(), "X", tol), d.rows === e.X.length ? "" : `${d.rows} rows`);
  if (e.axis) problems.push(differ(d.axis, e.axis, "axis"));
  if (e.y) problems.push(differ(d.y, e.y, "y", tol));
  if (e.ids && !same(d.ids, e.ids)) problems.push(`ids ${JSON.stringify(d.ids)}`);
  for (const key of ["axisName", "axisUnit", "responseName", "responseUnit"]) if (key in e && d[key] !== e[key]) problems.push(`${key} "${d[key]}"`);
  if (e.samples) {
    const keys = samplesOf(d).map((s) => Object.keys(s));
    if (!keys.every((k) => same(k, e.samples))) problems.push(`sample columns ${JSON.stringify(keys[0])}, expected ${JSON.stringify(e.samples)}`);
  }
  if (e.batch && !same(samplesOf(d).map((s) => s.Batch), e.batch)) problems.push(`Batch ${JSON.stringify(samplesOf(d).map((s) => s.Batch))}`);
  if (e.spectraColumns && !same(d.source.spectraColumns, e.spectraColumns)) problems.push(`spectraColumns ${JSON.stringify(d.source.spectraColumns)}`);
  if (e.method && d.source.import?.method !== e.method) problems.push(`method ${d.source.import?.method}`);
  if (e.featureNames && !same(d.source.import?.featureNames, e.featureNames)) problems.push(`featureNames ${JSON.stringify(d.source.import?.featureNames)}`);
  if (e.columns && !same(d.source.import?.columns, e.columns)) problems.push(`columns ${JSON.stringify(d.source.import?.columns)}`);
  if (e.sha256Length && d.source.import?.sha256?.length !== e.sha256Length) problems.push(`sha256 ${d.source.import?.sha256}`);
  const found = problems.filter(Boolean);
  check(name, !found.length, found.join("; "));
}

// ----------------------------------- 2. the independent reading of each file
console.log(`\n2. ${manifest.cases.length} workbooks against ${manifest.generator} (openpyxl ${manifest.openpyxl})\n`);
for (const entry of manifest.cases) {
  const { dataset: d, error } = await outcome(() => pw.datasets.fromXLSX({ name: entry.file, bytes: bytesOf(dir + entry.file) }, entry.options));
  if (entry.error) {
    check(`${entry.name}: ${entry.error}`, error !== undefined && typed(error) && error.code === entry.error, error ? `${error.code}: ${error.message}` : "read without an error");
    continue;
  }
  if (error) {
    check(entry.name, false, `${error.code}: ${error.message}`);
    continue;
  }
  const e = entry.expect;
  const problems = [differ(d.X, e.X.flat(), "X"), differ(d.axis, e.axis, "axis"), differ(d.y, e.y, "y")];
  if (!same(d.ids, e.ids)) problems.push(`ids ${JSON.stringify(d.ids)}, expected ${JSON.stringify(e.ids)}`);
  if (d.source.workbook.sheet !== e.sheet) problems.push(`sheet "${d.source.workbook.sheet}", expected "${e.sheet}"`);
  // The sheet read, the worksheets, the used range's first column and the date system, as openpyxl finds them.
  if (!same(d.source.workbook, e.workbook)) problems.push(`workbook ${JSON.stringify(d.source.workbook)}, expected ${JSON.stringify(e.workbook)}`);
  const lines = d.sourceRows.map((r) => d.source.spectra[r].line);
  if (!same(lines, e.lines)) problems.push(`rows ${JSON.stringify(lines)}, expected ${JSON.stringify(e.lines)}`);
  samplesOf(d).forEach((actual, i) => {
    const wanted = e.samples[i];
    if (!same(Object.keys(actual), Object.keys(wanted))) problems.push(`row ${i + 1} sample columns ${JSON.stringify(Object.keys(actual))}, expected ${JSON.stringify(Object.keys(wanted))}`);
    for (const [key, v] of Object.entries(wanted)) {
      const a = actual[key];
      const ok = typeof v === "string" ? a === v : Object.is(a, value(v));
      if (!ok) problems.push(`row ${i + 1} ${key} = ${JSON.stringify(a)}, expected ${JSON.stringify(v)}`);
    }
  });
  const found = problems.filter(Boolean);
  check(entry.name, !found.length, found.slice(0, 4).join("; "));
}

// --------------------------------------------- 3. truncation and mutation
console.log("\n3. damaged workbooks\n");
for (const file of ["bare.xlsx", "pw_tidy.xlsx", "handmade_stored.xlsx"]) {
  const bytes = bytesOf(dir + file);
  const step = Math.max(1, Math.floor(bytes.length / 400));
  let untyped = null;
  let read = 0;
  for (let length = 0; length < bytes.length; length += step) {
    const { error } = await outcome(() => pw.datasets.fromXLSX(bytes.slice(0, length)));
    if (!error) read++;
    else if (!typed(error) && !untyped) untyped = `${length} bytes: ${error.code ?? error.name}: ${error.message}`;
  }
  check(`${file}: every ${step === 1 ? "" : `${step}th `}prefix (${Math.ceil(bytes.length / step)}) is a typed error`, !untyped && read === 0, untyped ?? `${read} prefixes read`);
}
{
  const bytes = bytesOf(`${dir}pw_tidy.xlsx`);
  let seed = 12345;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  let untyped = null;
  let slowest = 0;
  const codes = new Map();
  for (let trial = 0; trial < 300; trial++) {
    const copy = bytes.slice();
    const flips = 1 + Math.floor(random() * 4);
    for (let f = 0; f < flips; f++) copy[Math.floor(random() * copy.length)] = Math.floor(random() * 256);
    const started = performance.now();
    const { error } = await outcome(() => pw.datasets.fromXLSX(copy));
    slowest = Math.max(slowest, performance.now() - started);
    const code = error ? error.code : "read";
    codes.set(code, (codes.get(code) ?? 0) + 1);
    if (error && !typed(error) && !untyped) untyped = `trial ${trial}: ${error.code ?? error.name}: ${error.message}`;
  }
  check(`300 mutated workbooks: a dataset or a typed error, each in under 2 s (${[...codes].map(([c, n]) => `${c} ${n}`).join(", ")}; slowest ${slowest.toFixed(0)} ms)`, !untyped && slowest < 2000, untyped ?? "");
}
{
  // Without DecompressionStream (Safari before 16.4) a deflated workbook is refused by name; a stored one still reads.
  const saved = globalThis.DecompressionStream;
  globalThis.DecompressionStream = undefined;
  const deflated = await outcome(() => pw.datasets.fromXLSX(bytesOf(`${dir}pw_tidy.xlsx`)));
  const stored = await outcome(() => pw.datasets.fromXLSX(bytesOf(`${dir}handmade_stored.xlsx`)));
  globalThis.DecompressionStream = saved;
  check("without DecompressionStream: XLSX_UNSUPPORTED for a deflated workbook, a stored one reads", deflated.error?.code === "XLSX_UNSUPPORTED" && stored.dataset?.rows === 2, `${deflated.error?.code} / ${stored.error?.code ?? stored.dataset?.rows}`);
}

// ------------------------------------------- 4. importSpectra's dispatch
console.log("\n4. importSpectra: each format to its reader, then PATworks' MissingVariables, Metadata and SortByTime\n");
const ioDir = `${root}tools/fixtures/io/`;
const readersDir = `${root}tools/fixtures/readers/`;
const io = JSON.parse(readFileSync(`${ioDir}expected.json`, "utf8"));
const readers = JSON.parse(readFileSync(`${readersDir}expected.json`, "utf8"));
const fingerprint = (d) => JSON.stringify([d.ids, d.axisName, d.axisUnit, Array.from(d.axis, String), Array.from(d.X, String)]);
/** The columns of a dataset finite in every row (PATworks' excludeMissing, written again here). */
const finiteColumns = (d) => Array.from({ length: d.cols }, (_, k) => k).filter((k) => d.ids.every((_, i) => Number.isFinite(d.X[i * d.cols + k])));
let dispatched = 0;
let dispatchProblems = [];
let excludedSeen = 0;
for (const entry of [...io.cases.map((c) => ({ ...c, dir: ioDir })), ...readers.cases.map((c) => ({ ...c, dir: readersDir }))]) {
  if (entry.error || entry.files.length !== 1 || entry.reader === "table") continue;
  const options = entry.options ?? {};
  if (Object.keys(options).some((key) => !["peakTables", "block", "singleChannel"].includes(key))) continue;
  const [file, sidecar] = Array.isArray(entry.files[0]) ? entry.files[0] : [entry.files[0]];
  const input = { name: file, bytes: bytesOf(entry.dir + file), ...(sidecar ? { json: readFileSync(entry.dir + sidecar, "utf8") } : {}) };
  const direct = await outcome(() =>
    entry.reader === "jcamp" ? pw.datasets.fromJCAMP(input, options) : entry.reader === "spc" ? pw.datasets.fromSPC(input) : entry.reader === "opus" ? pw.datasets.fromOPUS(input, options) : pw.datasets.fromMRSpectra(input, { missingVariables: "keep" }),
  );
  if (direct.error) continue; // e.g. a case that needs several files' context
  const kept = await outcome(() => pw.datasets.importSpectra(input, { ...options, missingVariables: "keep" }));
  const auto = await outcome(() => pw.datasets.importSpectra(input, options));
  dispatched++;
  if (kept.error || auto.error) {
    dispatchProblems.push(`${file}: ${(kept.error ?? auto.error).code}: ${(kept.error ?? auto.error).message}`);
    continue;
  }
  const d = direct.dataset;
  if (fingerprint(kept.dataset) !== fingerprint(d)) dispatchProblems.push(`${file}: missingVariables keep differs from the reader`);
  if (kept.dataset.source.import.method !== entry.reader) dispatchProblems.push(`${file}: method ${kept.dataset.source.import.method}`);
  // Exclusion as PATworks does it (MRSpectra's own reader applies it the same way).
  const keep = finiteColumns(d);
  if (keep.length < d.cols) excludedSeen++;
  const wantAxis = keep.map((k) => d.axis[k]);
  const wantX = d.ids.flatMap((_, i) => keep.map((k) => d.X[i * d.cols + k]));
  const problem = differ(auto.dataset.X, wantX, "X") || differ(auto.dataset.axis, wantAxis, "axis");
  if (problem) dispatchProblems.push(`${file}: exclude: ${problem}`);
  if (!same(auto.dataset.source.import.excludedVariables, Array.from({ length: d.cols }, (_, k) => k).filter((k) => !keep.includes(k)))) dispatchProblems.push(`${file}: excludedVariables`);
  // Columns: the kept variables' 0-based positions in the file (PATworks' Columns, readMRSpectra's columns(~bad)).
  if (!same(auto.dataset.source.import.columns, keep)) dispatchProblems.push(`${file}: exclude: columns ${JSON.stringify(auto.dataset.source.import.columns)}, expected ${JSON.stringify(keep)}`);
  if (!same(kept.dataset.source.import.columns, Array.from({ length: d.cols }, (_, k) => k))) dispatchProblems.push(`${file}: keep: columns ${JSON.stringify(kept.dataset.source.import.columns)}`);
}
check(`${dispatched} single-file JCAMP-DX, SPC, OPUS and MRSpectra fixtures: as their readers read them (keep), non-finite variables dropped by default (${excludedSeen} files had some)`, dispatched > 100 && excludedSeen > 0 && !dispatchProblems.length, dispatchProblems.slice(0, 4).join("; "));
{
  const input = { name: "uvvis_affn_decimal.jdx", bytes: bytesOf(`${ioDir}uvvis_affn_decimal.jdx`) };
  const { error } = await outcome(() => pw.datasets.importSpectra(input, { missingVariables: "error" }));
  check("missingVariables error: NON_FINITE_VARIABLES (patworks:io:NonfiniteVariables) for a JCAMP-DX file with a missing value", error?.code === "NON_FINITE_VARIABLES", error ? `${error.code}` : "read");
}
{
  // SortByTime: ir_multi.spc's subfiles in time order (those without a time last), Rows kept in sourceRows.
  const input = { name: "ir_multi.spc", bytes: bytesOf(`${ioDir}ir_multi.spc`) };
  const plain = await pw.datasets.importSpectra(input);
  const sorted = await pw.datasets.importSpectra(input, { sortByTime: true });
  const times = sorted.sourceRows.map((r) => sorted.source.spectra[r].timestamp);
  const known = times.filter((t) => t !== null).map((t) => Date.parse(t));
  const firstNull = times.indexOf(null);
  const ascending = known.every((t, k) => k === 0 || t >= known[k - 1]) && (firstNull < 0 || times.slice(firstNull).every((t) => t === null));
  const plainTimes = plain.sourceRows.map((r) => plain.source.spectra[r].timestamp);
  check(`sortByTime: SPC spectra in acquisition order (${known.length} timed of ${times.length}), the same rows`, ascending && known.length > 1 && same([...sorted.ids].sort(), [...plain.ids].sort()) && plainTimes.length === times.length, JSON.stringify(times));
}
{
  // SortByTime on a file out of time order: ir_multi.spc with its subfiles' Z (float32 at byte 4 of
  // each subfile header) set to 90, NaN, 30, 0 seconds, so #2 has no time (last) and the rest run backwards.
  const bytes = bytesOf(`${ioDir}ir_multi.spc`).slice();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const original = pw.datasets.fromSPC({ name: "ir_multi.spc", bytes });
  original.source.spectra.forEach((spectrum, k) => view.setFloat32(spectrum.byteOffset + 4, [90, NaN, 30, 0][k], true));
  const input = { name: "ir_multi.spc", bytes };
  const plain = await pw.datasets.importSpectra(input);
  const sorted = await pw.datasets.importSpectra(input, { sortByTime: true });
  const order = [3, 2, 0, 1];
  const p = plain.cols;
  const rowsMoved = order.every((r, i) => Array.from(sorted.X.subarray(i * p, (i + 1) * p)).every((v, k) => Object.is(v, plain.X[r * p + k])));
  const plainStamps = plain.sourceRows.map((r) => plain.source.spectra[r].timestamp);
  check(
    "sortByTime on spectra out of time order: #4, #3, #1 by time, then #2 without one; sourceRows and X rows follow",
    same(sorted.ids, order.map((r) => plain.ids[r])) && same(sorted.sourceRows, order) && rowsMoved && plainStamps[1] === null && Date.parse(plainStamps[0]) > Date.parse(plainStamps[2]),
    `${JSON.stringify(sorted.ids)} ${JSON.stringify(sorted.sourceRows)} ${JSON.stringify(plainStamps)}`,
  );
}
{
  const csv = (text, name = "t.csv") => ({ name, bytes: new TextEncoder().encode(text) });
  const cases = [
    ["a first row of numbers only is data (readtable): plain matrix of 3 rows, Var1..Var3", csv("1100,1102,1104\n1,2,3\n4,5,6\n"), {}, (d) => d.rows === 3 && d.source.import.method === "text" && same(d.source.import.featureNames, ["Var1", "Var2", "Var3"]) && d.X[0] === 1100],
    ["... and method table reads it as a tidy table", csv("1100,1102,1104\n1,2,3\n4,5,6\n"), { method: "table" }, (d) => d.rows === 2 && d.source.import.method === "table" && same(Array.from(d.axis), [1100, 1102, 1104])],
    ["a tab-separated .txt tidy table with decimal commas", csv("SampleID\t1000,5\t1001,5\na\t0,25\t0,5\n", "t.txt"), {}, (d) => d.source.import.method === "table" && same(Array.from(d.axis), [1000.5, 1001.5]) && same(Array.from(d.X), [0.25, 0.5])],
    ["method text on a tidy table: every column must be numeric", csv("SampleID,1000,1001\na,1,2\n"), { method: "text" }, null, "NON_NUMERIC_SPECTRA"],
    ["method jcamp forces the reader whatever the name", { name: "x.dat", bytes: bytesOf(`${ioDir}small_difdup.jdx`) }, { method: "jcamp" }, (d) => d.source.import.method === "jcamp"],
    ["an .xls file is refused by name", { name: "old.xls", bytes: bytesOf(`${dir}bad_xls.xls`) }, {}, null, "XLSX_UNSUPPORTED"],
    ["metadata: AxisLabel and XAxisUnits name the axis (PATworks' fields)", csv("SampleID,1000,1001\na,1,2\n"), { metadata: { AxisLabel: "Wavelength", XAxisUnits: "nm", Operator: "JH" } }, (d) => d.axisName === "Wavelength" && d.axisUnit === "nm" && d.source.import.metadata.Operator === "JH"],
    ["metadata: camelCase names too", csv("SampleID,1000,1001\na,1,2\n"), { metadata: { xAxis: [5, 6], axisLabel: "Shift" } }, (d) => same(Array.from(d.axis), [5, 6]) && d.axisName === "Shift"],
    ["metadata: FeatureNames of the wrong width is IMPORT_METADATA", csv("a,b\n1,2\n"), { metadata: { FeatureNames: ["x"] } }, null, "IMPORT_METADATA"],
    ["metadata: an XAxis that is not monotonic is AXIS_NOT_MONOTONIC", csv("a,b,c\n1,2,3\n"), { metadata: { XAxis: [1, 3, 2] } }, null, "AXIS_NOT_MONOTONIC"],
    ["metadata: an XAxis with a NaN is not used (PATworks' spectralData)", csv("a,b\n1,2\n"), { metadata: { XAxis: [1, NaN] } }, (d) => same(Array.from(d.axis), [1, 2])],
    ["metadata: an XAxis that is not numeric replaces the reader's axis by 1..p (PATworks' overlay, then SpectralData's default)", { name: "s.jdx", bytes: bytesOf(`${ioDir}small_difdup.jdx`) }, { metadata: { XAxis: Array.from({ length: 10 }, () => "a") } }, (d) => same(Array.from(d.axis), Array.from({ length: 10 }, (_, k) => k + 1)) && d.axisName === "Wavenumber"],
    ["metadata: an XAxis with a NaN replaces the reader's axis by 1..p", { name: "s.jdx", bytes: bytesOf(`${ioDir}small_difdup.jdx`) }, { metadata: { XAxis: Array.from({ length: 10 }, (_, k) => (k === 3 ? NaN : 3000 - 20 * k)) } }, (d) => same(Array.from(d.axis), Array.from({ length: 10 }, (_, k) => k + 1))],
    ["metadata: AxisLabel \"\" gives axisName Variable (spectralData: strlength > 0)", { name: "s.jdx", bytes: bytesOf(`${ioDir}small_difdup.jdx`) }, { metadata: { AxisLabel: "" } }, (d) => d.axisName === "Variable" && d.axis[0] === 3000],
    ["metadata: a number as XAxis of one variable (numel 1)", { name: "one.csv", text: "a\n1\n2\n" }, { metadata: { XAxis: 5 } }, (d) => same(Array.from(d.axis), [5]) && d.cols === 1],
    ["metadata: a number as XAxis of two variables is IMPORT_METADATA", csv("a,b\n1,2\n"), { metadata: { XAxis: 5 } }, null, "IMPORT_METADATA"],
    ["a one-column text file (no delimiter in its header) is one variable, as readtable reads it", { name: "p.csv", text: "a\n1\n2\n" }, {}, (d) => d.source.import.method === "text" && d.cols === 1 && same(Array.from(d.X), [1, 2]) && same(d.source.import.featureNames, ["a"])],
    ["importSpectra's matrix refuses a workbook column of TRUE/FALSE only (logical, not isnumeric)", { name: "b.xlsx", bytes: bytesOf(`${dir}boolean_matrix.xlsx`) }, {}, null, "NON_NUMERIC_SPECTRA"],
    ["... and its tidy table too", { name: "b.xlsx", bytes: bytesOf(`${dir}boolean_spectrum.xlsx`) }, {}, null, "TABLE_SPECTRA"],
    ["maxBytes: a larger file is TOO_LARGE (patworks:io:MemoryBudget)", csv("a,b\n1,2\n"), { maxBytes: 4 }, null, "TOO_LARGE"],
    ["the workbook's sheet option reaches the reader", { name: "s.xlsx", bytes: bytesOf(`${dir}sheets.xlsx`) }, { sheet: "Spectra" }, (d) => d.source.import.method === "table" && d.source.workbook.sheet === "Spectra" && d.rows === 4],
    ["a text table given as { name, text }", { name: "t.csv", text: "SampleID,1000,1001\na,1,2\n" }, {}, (d) => d.source.import.method === "table" && d.source.import.sha256?.length === 64],
    ["unknown option", csv("a\n1\n"), { Method: "auto" }, null, "INVALID_OPTION"],
    ["several files", [csv("a\n1\n")], {}, null, "NO_FILE"],
    ["method of another name", csv("a\n1\n"), { method: "excel" }, null, "INVALID_OPTION"],
    ["sheet 0", { name: "s.xlsx", bytes: bytesOf(`${dir}sheets.xlsx`) }, { sheet: 0 }, null, "INVALID_OPTION"],
    ["engine of another name", csv("a\n1\n"), { engine: "matlab" }, null, "INVALID_OPTION"],
  ];
  for (const [what, file, options, test, code] of cases) {
    const { dataset, error } = await outcome(() => pw.datasets.importSpectra(file, options));
    if (code) check(`${what}: ${code}`, error !== undefined && typed(error) && error.code === code, error ? `${error.code}: ${error.message}` : "read");
    else check(what, !error && test(dataset), error ? `${error.code}: ${error.message}` : JSON.stringify(dataset.source.import));
  }
}
{
  const xlsx = bytesOf(`${dir}pw_tidy.xlsx`);
  const codes = [
    await outcome(() => pw.datasets.fromXLSX("SampleID,1000\n")),
    await outcome(() => pw.datasets.fromXLSX(undefined)),
    await outcome(() => pw.datasets.fromXLSX(xlsx, { delimiter: "," })),
    await outcome(() => pw.datasets.fromXLSX(xlsx, { sheet: "" })),
    await outcome(() => pw.datasets.fromXLSX(xlsx, { sheet: 1.5 })),
    await outcome(() => pw.datasets.fromXLSX(xlsx, { response: "Moisture", role: 5 })),
    await outcome(() => pw.datasets.fromXLSX(xlsx, null)),
  ].map(({ error }) => error?.code ?? "read");
  check(`fromXLSX option and input errors are typed (${codes.join(", ")})`, same(codes, ["NO_BYTES", "NO_BYTES", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION"]));
  let message = "";
  try {
    pw.datasets.fromTable(xlsx);
  } catch (error) {
    message = `${error.code}: ${error.message}`;
  }
  check("fromTable given a workbook's bytes says to use fromXLSX", /^NO_TEXT: .*fromXLSX/.test(message), message);
  const named = await pw.datasets.fromXLSX({ name: "lab.xlsx", bytes: xlsx }, { response: "Moisture", group: "Batch" });
  check("fromXLSX: name from the file, groups from a column, the workbook in source", named.name === "lab.xlsx" && same(named.groups, ["lot1", "lot1", "lot2"]) && same(named.source.workbook.sheets, ["Sheet1"]) && named.source.format === "table");
}

// ------------------------------------------------------------- 5. timings
console.log("\n5. timings (fromXLSX under Node)\n");
/** A workbook of a tidy table: one sheet, inline header strings, numbers; deflated by zlib (not by the code under test). */
function workbook(n, p, seed) {
  let s = seed;
  const random = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const rows = [`<row r="1"><c r="A1" t="inlineStr"><is><t>SampleID</t></is></c>${Array.from({ length: p }, (_, k) => `<c><v>${1100 + k * 0.5}</v></c>`).join("")}</row>`];
  const X = new Float64Array(n * p);
  for (let i = 0; i < n; i++) {
    let row = `<row r="${i + 2}"><c t="inlineStr"><is><t>S${i + 1}</t></is></c>`;
    for (let k = 0; k < p; k++) {
      const v = Math.round(random() * 1e6) / 1e6 + k * 1e-4;
      X[i * p + k] = v;
      row += `<c><v>${v}</v></c>`;
    }
    rows.push(row + "</row>");
  }
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const parts = [
    ["_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<workbook ${ns} xmlns:r="${rel}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`],
    ["xl/worksheets/sheet1.xml", `<worksheet ${ns}><sheetData>${rows.join("")}</sheetData></worksheet>`],
  ];
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of parts) {
    const data = Buffer.from(text, "utf8");
    const packed = deflateRawSync(data);
    const nameBytes = Buffer.from(name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(zlibCrc32(data), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(zlibCrc32(data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, nameBytes, packed);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  const bytes = Buffer.concat([...local, directory, end]);
  return { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), X, sheetBytes: Buffer.byteLength(parts[3][1]) };
}
for (const [label, n, p, limit] of [["beer (60 x 926)", 60, 926, 5000], ["glucose (786 x 2729)", 786, 2729, 60000]]) {
  const { bytes, X, sheetBytes } = workbook(n, p, 7);
  const started = performance.now();
  const { dataset: d, error } = await outcome(() => pw.datasets.fromXLSX(bytes));
  const ms = performance.now() - started;
  const problem = error ? `${error.code}: ${error.message}` : differ(d.X, Array.from(X), "X");
  check(`${label}: ${(bytes.length / 1e6).toFixed(1)} MB workbook (${(sheetBytes / 1e6).toFixed(0)} MB of sheet XML) read in ${ms.toFixed(0)} ms, every value exact`, !problem && ms < limit, problem);
}

// The reader of workbooks is loaded with the first one: what patworks.js imports at its start does not hold it.
const atStart = new Set();
const follow = (file) => {
  if (atStart.has(file)) return;
  atStart.add(file);
  for (const [, next] of readFileSync(`${root}web/${file}`, "utf8").matchAll(/^(?:import|export)\b[^;]*?from\s*"\.\/([^"]+)"/gm)) follow(next);
};
follow("patworks.js");
check("web/workbook.js is not among the files that patworks.js starts with", atStart.has("table.js") && !atStart.has("workbook.js"), [...atStart].join(", "));

// Where it cannot be loaded, that is said, and not that the reader has a fault.
const without = mkdtempSync(`${tmpdir()}/patworks-`);
cpSync(`${root}web`, without, { recursive: true, filter: (path) => !path.endsWith("workbook.js") });
writeFileSync(`${without}/package.json`, `{ "type": "module" }`);
const away = await import(pathToFileURL(`${without}/patworks.js`));
const book = { name: "lots.xlsx", bytes: bytesOf(`${dir}lots.xlsx`) };
const notLoaded = await Promise.all([away.datasets.fromXLSX(book), away.datasets.importSpectra(book)].map((call) => call.then(() => "read", (error) => `${error.code}: ${error.message}`)));
check("... and a file that does not load is LOAD_FAILED", notLoaded.every((said) => said.startsWith("LOAD_FAILED: The reader of Excel workbooks did not load")), notLoaded.join(" | "));
rmSync(without, { recursive: true });

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall xlsx and importSpectra checks passed");
process.exit(failures ? 1 : 0);
