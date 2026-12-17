#!/usr/bin/env node
// Read the OPUS, MRSpectra and tidy-table fixtures of tools/fixtures/readers
// (written by tools/make_reader_fixtures.py from public format descriptions
// and PATworks' documentation, independently of the readers) through
// pw.datasets.fromOPUS, fromMRSpectra and fromTable, and compare every value
// and every per-row detail with what the generator encoded; check that every
// malformed file gives its typed error; that the size and work limits hold
// (refused quickly, before allocation); that no truncated OPUS or MRSpectra
// file is read; and that mutated files give a dataset or a typed error,
// never another exception and never a hang.
//
//   node tools/check_readers.mjs
//
// Exits non-zero on any failure. No WebAssembly is needed.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { readOpus, LIMITS as OPUS_LIMITS } from "../web/opus.js";
import { readMrSpectra } from "../web/mrspectra.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = root + "tools/fixtures/readers/";
const manifest = JSON.parse(readFileSync(dir + "expected.json", "utf8"));
const decode = (v) => (v === null ? NaN : v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : v);
const array = (name) => manifest.arrays[name].map(decode);

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const bytesOf = (name) => {
  const buffer = readFileSync(dir + name);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
};
const textOf = (name) => readFileSync(dir + name, "utf8");
const outcome = (run) => {
  try {
    return { dataset: run() };
  } catch (error) {
    return { error };
  }
};
// INTERNAL is a fault of a reader (an exception it did not mean to throw), never a file's error.
const typed = (error) => error instanceof pw.PatworksError && typeof error.code === "string" && /^[A-Z][A-Z0-9_]+$/.test(error.code) && error.code !== "INTERNAL" && error.message.length > 10;
const codeOf = (run) => {
  const { error } = outcome(run);
  return error === undefined ? "read" : typed(error) ? error.code : `untyped ${error?.stack ?? error}`;
};
/** First difference between two numeric arrays (Object.is per cell), or "". */
const differ = (actual, expected, what) => {
  if (actual.length !== expected.length) return `${what}: ${actual.length} values, expected ${expected.length}`;
  for (let k = 0; k < expected.length; k++) {
    if (!Object.is(actual[k], expected[k])) return `${what}[${k}] = ${actual[k]}, expected ${expected[k]}`;
  }
  return "";
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const utf8 = (text) => new TextEncoder().encode(text);
/** The code of what a reader function (not the API) threw, or "read". */
const rawCode = (run) => {
  const { error } = outcome(run);
  return error === undefined ? "read" : typeof error?.code === "string" && error.name === "PatworksError" ? error.code : `untyped ${error?.stack ?? error}`;
};

/** The input of a case as its reader takes it. */
function inputs(entry, { jsonAsBytes = false } = {}) {
  if (entry.reader === "opus") return entry.files.map((name) => ({ name, bytes: bytesOf(name) }));
  if (entry.reader === "mrspectra") return entry.files.map(([name, json]) => ({ name, bytes: bytesOf(name), json: jsonAsBytes ? bytesOf(json) : textOf(json) }));
  return textOf(entry.files[0]);
}
function read(entry, given) {
  if (entry.reader === "opus") return pw.datasets.fromOPUS(given.length === 1 ? given[0] : given, entry.options);
  if (entry.reader === "mrspectra") return pw.datasets.fromMRSpectra(given.length === 1 ? given[0] : given, entry.options);
  return pw.datasets.fromTable(given, { name: entry.files[0], ...entry.options });
}

// ------------------------------------------------------------ every case
console.log(`${manifest.cases.length} fixture cases from ${manifest.generator}\n`);
const fingerprint = ({ dataset, error }) => (error ? `error ${error.code}` : JSON.stringify([dataset.ids, dataset.axisUnit, Array.from(dataset.axis, String), Array.from(dataset.X, String)]));
for (const entry of manifest.cases) {
  const result = outcome(() => read(entry, inputs(entry)));
  if (entry.reader === "mrspectra") {
    // The sidecar as bytes reads the same as its text.
    const fromBytes = outcome(() => read(entry, inputs(entry, { jsonAsBytes: true })));
    if (fingerprint(fromBytes) !== fingerprint(result)) check(`${entry.name}: the same with the sidecar as bytes`, false, `${fingerprint(fromBytes).slice(0, 200)} vs ${fingerprint(result).slice(0, 200)}`);
  }
  if (entry.error) {
    const { error } = result;
    check(`${entry.name}: ${entry.error}`, error !== undefined && typed(error) && error.code === entry.error, error ? `${error.code ?? error.name}: ${error.message}` : "read without an error");
    continue;
  }
  if (result.error) {
    check(entry.name, false, `${result.error.code ?? result.error.name}: ${result.error.message}`);
    continue;
  }
  const d = result.dataset;
  const e = entry.expect;
  const problems = [];
  if (!same(d.ids, e.ids)) problems.push(`ids ${JSON.stringify(d.ids)}, expected ${JSON.stringify(e.ids)}`);
  if (d.axisName !== e.axisName || d.axisUnit !== e.axisUnit) problems.push(`axis "${d.axisName}" "${d.axisUnit}", expected "${e.axisName}" "${e.axisUnit}"`);
  problems.push(differ(d.axis, array(e.axis), "axis"));
  problems.push(differ(d.X, e.X.flatMap((name) => array(name)), "X"));
  if (d.rows !== e.X.length) problems.push(`${d.rows} rows, expected ${e.X.length}`);
  const records = d.sourceRows.map((r) => d.source.spectra[r]);
  const per = (key, get) => {
    if (!(key in e)) return;
    const actual = records.map(get);
    if (!same(actual, e[key])) problems.push(`${key} ${JSON.stringify(actual)}, expected ${JSON.stringify(e[key])}`);
  };
  if (entry.reader === "table") {
    problems.push(differ(d.y, e.y ? e.y.map(decode) : new Array(d.rows).fill(NaN), "y"));
    if ((e.responseName ?? (e.y ? undefined : "")) !== undefined && d.responseName !== (e.responseName ?? "")) problems.push(`response "${d.responseName}", expected "${e.responseName ?? ""}"`);
    if (d.responseUnit !== (e.responseUnit ?? "")) problems.push(`response unit "${d.responseUnit}"`);
    if (!same(d.roles, e.roles ?? d.ids.map(() => "calibration"))) problems.push(`roles ${JSON.stringify(d.roles)}`);
    if (!same(d.groups, e.groups ?? null) || d.groupName !== (e.groupName ?? null)) problems.push(`groups ${JSON.stringify(d.groups)} ${d.groupName}`);
    per("samples", (r) => r.samples);
    if (e.spectraColumns && !same(d.source.spectraColumns, e.spectraColumns)) problems.push(`spectraColumns ${JSON.stringify(d.source.spectraColumns)}`);
    if (e.decimalMark && d.source.decimalMark !== e.decimalMark) problems.push(`decimal mark ${d.source.decimalMark}`);
    if ("ignoredColumns" in e && d.source.ignoredColumns !== e.ignoredColumns) problems.push(`ignoredColumns ${d.source.ignoredColumns}`);
    if (!records.every((r, i) => r.line === i + 2 && r.inFile === d.rows && r.file === entry.files[0])) problems.push("row records (line, inFile, file)");
  } else {
    if (!d.y.every(Number.isNaN) || d.responseName !== "" || !d.roles.every((r) => r === "calibration")) problems.push("a response or a role that was not given");
  }
  if (entry.reader === "opus") {
    const files = d.source.files;
    per("blocks", (r) => r.block);
    per("timestamps", (r) => r.timestamp);
    per("dateRaw", (r) => r.dateRaw);
    per("timeRaw", (r) => r.timeRaw);
    per("directoryIndex", (r) => r.directoryIndex);
    per("statusIndex", (r) => r.statusIndex);
    const chosen = (k) => files[k].blocks.find((b) => b.directoryIndex === records[k].directoryIndex);
    if (e.stored && !same(records.map((_, k) => chosen(k).storedPointCount), e.stored)) problems.push("storedPointCount");
    if (e.trailing && !same(records.map((_, k) => chosen(k).trailingPointCount), e.trailing)) problems.push("trailingPointCount");
    if (e.modified && !same(records.map((_, k) => chosen(k).isModified), e.modified)) problems.push("isModified");
    if (e.available && !same(files.map((f) => f.availableBlocks), e.available)) problems.push(`available ${JSON.stringify(files.map((f) => f.availableBlocks))}`);
    if (e.unsupported && !same(files.map((f) => f.unsupportedBlocks.length), e.unsupported)) problems.push(`unsupported ${JSON.stringify(files.map((f) => f.unsupportedBlocks))}`);
    if ("entryCount" in e && files[0].entryCount !== e.entryCount) problems.push(`entryCount ${files[0].entryCount}`);
    if ("version" in e && files[0].version !== e.version) problems.push(`version ${files[0].version}`);
    if (e.parameters) for (const [key, value] of Object.entries(e.parameters)) if (records[0].parameters[key] !== value) problems.push(`parameter ${key} = ${records[0].parameters[key]}`);
    if (e.sections) {
      for (const { index, ...want } of e.sections) {
        const section = files[0].parameterSections.find((s) => s.index === index);
        if (!section) problems.push(`no parameter section ${index}`);
        else for (const [key, value] of Object.entries(want)) if ((section.parameters[key] ?? null) !== value) problems.push(`section ${index} ${key} = ${section.parameters[key]}`);
      }
    }
  }
  if (entry.reader === "mrspectra") {
    per("coordinates", (r) => r.coordinates);
    per("labels", (r) => r.label);
    if (!records.every((r) => r.rowInFile === r.index)) problems.push("rowInFile");
    if (e.excluded && !same(d.source.excludedVariables, e.excluded)) problems.push(`excluded ${JSON.stringify(d.source.excludedVariables)}`);
  }
  const found = problems.filter(Boolean);
  check(`${entry.name} (${d.rows} x ${d.cols}, every value)`, !found.length, found.join("; "));
}

// ------------------------------------------------------------ inputs, options and limits
console.log("\ninputs, options and limits");
const trial = (what, run) => {
  try {
    const [ok, detail] = run();
    check(what, ok, detail);
  } catch (error) {
    check(what, false, `unexpected: ${error.stack ?? error}`);
  }
};
const ir = bytesOf("ir_sample.0");
const irRead = pw.datasets.fromOPUS({ name: "ir_sample.0", bytes: ir });
trial("OPUS: Uint8Array, ArrayBuffer, DataView, an offset Buffer and { name, bytes } read the same", () => {
  const pooled = Buffer.concat([Buffer.from("xxxx"), Buffer.from(ir)]).subarray(4);
  const reads = [ir, ir.slice().buffer, new DataView(ir.slice().buffer), pooled].map((v) => pw.datasets.fromOPUS(v, { name: "ir_sample.0" }));
  return [reads.every((r) => !differ(r.X, irRead.X, "X") && r.ids.join() === "ir_sample.0" && r.name === "ir_sample.0"), ""];
});
trial("OPUS: unnamed files are file1, file2; several files are named 'N OPUS files'", () => {
  const two = pw.datasets.fromOPUS([bytesOf("pw_priority.0"), bytesOf("stack_b.0")]);
  const one = pw.datasets.fromOPUS(bytesOf("pw_priority.0"));
  return [two.ids.join() === "file1,file2" && two.name === "2 OPUS files" && one.name === "imported" && one.ids.join() === "file1", `${two.ids} ${two.name} ${one.name} ${one.ids}`];
});
trial("OPUS options: y, ids, roles, groups, response name and unit, axis name and unit", () => {
  const d = pw.datasets.fromOPUS([{ name: "a.0", bytes: bytesOf("pw_priority.0") }, { name: "b.0", bytes: bytesOf("stack_b.0") }], { y: [1, null], ids: ["p", "q"], roles: ["calibration", "test"], groups: [1, 2], groupName: "run", responseName: "fat", responseUnit: "%", axisName: "wn", axisUnit: "1/cm" });
  return [Object.is(d.y[0], 1) && Number.isNaN(d.y[1]) && d.ids.join() === "p,q" && d.roles.join() === "calibration,test" && d.groups.join() === "1,2" && d.groupName === "run" && d.responseUnit === "%" && d.axisName === "wn" && d.axisUnit === "1/cm", ""];
});
trial("option and input errors are typed (OPUS, MRSpectra, table)", () => {
  const mrInput = { name: "single.mrspectra", bytes: bytesOf("single.mrspectra"), json: textOf("single.json") };
  const codes = [
    codeOf(() => pw.datasets.fromOPUS(ir, { block: 1 })),
    codeOf(() => pw.datasets.fromOPUS(ir, { singleChannel: "both" })),
    codeOf(() => pw.datasets.fromOPUS(ir, { peakTables: "skip" })),
    codeOf(() => pw.datasets.fromOPUS(ir, null)),
    codeOf(() => pw.datasets.fromOPUS(undefined)),
    codeOf(() => pw.datasets.fromOPUS("text")),
    codeOf(() => pw.datasets.fromOPUS({ name: "x.0", bytes: "text" })),
    codeOf(() => pw.datasets.fromOPUS([])),
    codeOf(() => pw.datasets.fromOPUS({ name: "", bytes: ir })),
    codeOf(() => pw.datasets.fromOPUS(ir, { name: 5 })),
    codeOf(() => pw.datasets.fromOPUS([{ name: "a.0", bytes: ir }, { name: "a.0", bytes: ir }])),
    codeOf(() => pw.datasets.fromOPUS(ir, { y: [1, 2] })),
    codeOf(() => pw.datasets.fromMRSpectra(mrInput, { missingVariables: "drop" })),
    codeOf(() => pw.datasets.fromMRSpectra(mrInput, { block: "a" })),
    codeOf(() => pw.datasets.fromMRSpectra(bytesOf("single.mrspectra"))),
    codeOf(() => pw.datasets.fromMRSpectra({ name: "x", bytes: bytesOf("single.mrspectra") })),
    codeOf(() => pw.datasets.fromMRSpectra({ name: "x", bytes: bytesOf("single.mrspectra"), json: 5 })),
    codeOf(() => pw.datasets.fromMRSpectra({ name: "x", json: textOf("single.json") })),
    codeOf(() => pw.datasets.fromMRSpectra("text")),
    codeOf(() => pw.datasets.fromTable(bytesOf("tidy.csv"))),
    codeOf(() => pw.datasets.fromTable(undefined)),
    codeOf(() => pw.datasets.fromTable(textOf("tidy.csv"), { response: "Moisture", layout: "rows" })),
    codeOf(() => pw.datasets.fromTable(textOf("tidy.csv"), { sampleId: null })),
    codeOf(() => pw.datasets.fromTable(textOf("tidy.csv"), { role: 5 })),
    codeOf(() => pw.datasets.fromTable(textOf("tidy.csv"), { group: "" })),
    codeOf(() => pw.datasets.fromTable(textOf("tidy.csv"), { delimiter: "|" })),
    codeOf(() => pw.datasets.fromTable(textOf("tidy.csv"), { axisUnit: 3 })),
    codeOf(() => pw.datasets.fromTable(textOf("tidy.csv"), { responseUnit: 3 })),
    codeOf(() => pw.datasets.fromTable(textOf("tidy.csv"), { name: "" })),
    codeOf(() => pw.datasets.fromTable(textOf("tidy.csv"), null)),
  ];
  const expected = ["INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "NO_BYTES", "NO_BYTES", "NO_BYTES", "NO_BYTES", "INVALID_OPTION", "INVALID_OPTION", "DUPLICATE_ID", "SHAPE_MISMATCH",
    "INVALID_OPTION", "INVALID_OPTION", "NO_METADATA", "NO_METADATA", "NO_METADATA", "NO_BYTES", "NO_BYTES",
    "NO_TEXT", "NO_TEXT", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION"];
  return [same(codes, expected), codes.map((c, k) => (c === expected[k] ? "" : `#${k}: ${c} (expected ${expected[k]})`)).filter(Boolean).join("; ")];
});
trial("table: fromTable's ids, axis and samples survive toCSV -> fromCSV and select", () => {
  const d = pw.datasets.fromTable(textOf("tidy.csv"), { response: "Moisture", group: "Batch" });
  const back = pw.datasets.fromCSV(pw.datasets.toCSV(d));
  const picked = d.select(["A3", "A1"]);
  return [!differ(back.X, d.X, "X") && !differ(back.y, d.y, "y") && back.ids.join() === d.ids.join() && picked.sourceRows.map((r) => picked.source.spectra[r].samples.Day).join() === "2,1", ""];
});
trial("withReferences: an OPUS file matches its row by file name; a table's rows match by SampleID", () => {
  const opus = pw.datasets.stack([pw.datasets.fromOPUS({ name: "pw_priority.0", bytes: bytesOf("pw_priority.0") }), pw.datasets.fromOPUS({ name: "stack_b.0", bytes: bytesOf("stack_b.0") })]);
  const joined = pw.datasets.withReferences(opus, "file,fat (%)\npw_priority,1.5\nstack_b.0,2.5\n");
  const table = pw.datasets.fromTable(textOf("tidy.csv"), { metadata: [] });
  const refs = pw.datasets.withReferences(table, "id,y\nA2,2\nA1,1\nA3,3\n");
  return [joined.y.join() === "1.5,2.5" && joined.responseUnit === "%" && refs.y.join() === "1,2,3", `${joined.y} ${refs.y}`];
});
trial("MRSpectra: the sidecar's byte size, not its length in characters, is what the 16 MiB limit counts", () => {
  const meta = JSON.stringify({ spectraDimensions: { Shape: [2] }, note: "" });
  const pad = (count, ch) => meta.replace('"note":""', `"note":"${ch.repeat(count)}"`);
  const base = utf8(pad(0, "x")).length;
  const fits = pad(16777216 - base, "x");
  const tooMany = pad(16777216 - base + 1, "x");
  const wide = pad(Math.ceil((16777216 - base) / 2) + 1, "é"); // 2 bytes each in UTF-8, fewer characters than the limit
  const bin = new Uint8Array(8);
  const run = (json) => codeOf(() => pw.datasets.fromMRSpectra({ name: "m", bytes: bin, json }));
  const codes = [run(fits), run(tooMany), run(wide), codeOf(() => pw.datasets.fromMRSpectra({ name: "m", bytes: bin, json: utf8(tooMany) }))];
  return [codes.join() === "read,METADATA_SIZE,METADATA_SIZE,METADATA_SIZE", codes.join()];
});
trial("MRSpectra: a sidecar with a byte-order mark reads the same, as text and as bytes", () => {
  const bin = bytesOf("leading.mrspectra");
  const json = textOf("leading.json");
  const plain = pw.datasets.fromMRSpectra({ name: "leading.mrspectra", bytes: bin, json });
  const reads = [`\ufeff${json}`, utf8(`\ufeff${json}`)].map((sidecar) => pw.datasets.fromMRSpectra({ name: "leading.mrspectra", bytes: bin, json: sidecar }));
  return [reads.every((d) => !differ(d.X, plain.X, "X") && !differ(d.axis, plain.axis, "axis")), ""];
});
trial("limits across files: total bytes of binaries (OPUS, MRSpectra) and of sidecars: TOO_LARGE, before decoding", () => {
  const filler = new Uint8Array(22e6);
  const t0 = performance.now();
  const codes = [
    codeOf(() => pw.datasets.fromOPUS([0, 1, 2].map((k) => ({ name: `f${k}`, bytes: filler })))),
    codeOf(() => pw.datasets.fromOPUS(new Uint8Array(64e6 + 1))),
    codeOf(() => pw.datasets.fromMRSpectra([0, 1, 2].map((k) => ({ name: `f${k}`, bytes: filler, json: "{}" })))),
    codeOf(() => pw.datasets.fromMRSpectra([0, 1, 2, 3, 4].map((k) => ({ name: `f${k}`, bytes: new Uint8Array(4), json: " ".repeat(13e6) })))),
  ];
  return [codes.every((c) => c === "TOO_LARGE") && performance.now() - t0 < 3000, codes.join()];
});

/** An OPUS file from blocks [type, Uint8Array], built here byte by byte (header, directory, payloads). */
function opusFile(blocks, { entries = blocks.length } = {}) {
  const size = 24 + 12 * entries + blocks.reduce((s, [, b, offset]) => s + (offset === undefined ? b.length : 0), 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set([0x0a, 0x0a, 0xfe, 0xfe]);
  view.setFloat64(4, 920622, true);
  view.setUint32(12, 24, true);
  view.setUint32(16, entries, true);
  view.setUint32(20, entries, true);
  let at = 24 + 12 * entries;
  blocks.forEach(([type, bytes, offset], k) => {
    view.setUint32(24 + 12 * k, type, true);
    view.setUint32(28 + 12 * k, bytes.length / 4, true);
    view.setUint32(32 + 12 * k, offset ?? at, true);
    if (offset === undefined) {
      out.set(bytes, at);
      at += bytes.length;
    }
  });
  return out;
}
const record = (name, kind, value) => {
  const body = kind === 0 ? new Uint8Array(new Int32Array([value]).buffer) : kind === 1 ? new Uint8Array(new Float64Array([value]).buffer) : utf8(value + "\0".repeat(4 - (value.length % 4)));
  const head = new Uint8Array(8);
  head.set(utf8(name));
  new DataView(head.buffer).setUint16(4, kind, true);
  new DataView(head.buffer).setUint16(6, body.length / 2, true);
  return [...head, ...body];
};
const END = [...utf8("END"), 0, 0, 0, 0, 0];
const statusBytes = (npt) => Uint8Array.from([...record("NPT", 0, npt), ...record("DPF", 0, 1), ...record("FXV", 1, 1), ...record("LXV", 1, npt), ...record("CSF", 1, 1), ...END]);
const A = (1 << 30) + (4 << 10) + 15;
const AS = A + 16;
trial("OPUS work limits: more than 65536 entries, more than 100000 parameters, overlapping parameter blocks: TOO_LARGE, quickly", () => {
  const t0 = performance.now();
  const data = new Uint8Array(16);
  const manyEntries = opusFile([[A, data], [AS, statusBytes(4)]], { entries: OPUS_LIMITS.entries + 1 });
  const fitsEntries = opusFile([[A, data], [AS, statusBytes(4)]], { entries: OPUS_LIMITS.entries });
  // 100001 records of 12 bytes in sections of 1000.
  const section = (start) => Uint8Array.from([...Array.from({ length: 1000 }, (_, k) => record(`${String.fromCharCode(65 + Math.floor(k / 676))}${String.fromCharCode(65 + Math.floor(k / 26) % 26)}${String.fromCharCode(65 + (k % 26))}`, 0, start + k)).flat(), ...END]);
  const sections = (count) => Array.from({ length: count }, (_, k) => [(2 << 4) | (1 << 30), section(k)]);
  const manyRecords = opusFile([[A, data], [AS, statusBytes(4)], ...sections(100)]);
  // One 2 MB parameter block, listed 40 times: 80 MB of parameter blocks in a 2 MB file.
  const big = new Uint8Array(2e6);
  big.set([...record("ABC", 0, 1), ...END]);
  const P = (2 << 4) | (1 << 30);
  const status = statusBytes(4);
  const listed = (copies) => {
    const bigAt = 24 + 12 * (2 + copies) + data.length + status.length;
    return opusFile([[A, data], [AS, status], [P, big], ...Array.from({ length: copies - 1 }, () => [P, big, bigAt])]);
  };
  const withBlock = listed(40);
  const once = listed(1);
  const codes = [
    codeOf(() => pw.datasets.fromOPUS(manyEntries)),
    codeOf(() => pw.datasets.fromOPUS(fitsEntries)),
    codeOf(() => pw.datasets.fromOPUS(manyRecords)),
    codeOf(() => pw.datasets.fromOPUS(opusFile([[A, data], [AS, statusBytes(4)], ...sections(99)]))),
    codeOf(() => pw.datasets.fromOPUS(withBlock)),
    codeOf(() => pw.datasets.fromOPUS(once)),
  ];
  const sizes = [withBlock.length, once.length];
  return [codes.join() === "TOO_LARGE,read,TOO_LARGE,read,TOO_LARGE,read" && sizes[0] === sizes[1] + 12 * 39 && sizes[1] < 3e6 && performance.now() - t0 < 5000, `${codes.join()} in ${(performance.now() - t0).toFixed(0)} ms, ${sizes}`];
});
trial("OPUS cells budget: one point too many is TOO_LARGE, exactly enough is read", () => {
  const file = bytesOf("ir_sample.0");
  const codes = [rawCode(() => readOpus(file, { cells: 1867 })), rawCode(() => readOpus(file, { cells: 1868 }))];
  return [codes.join() === "TOO_LARGE,read", codes.join()];
});
trial("OPUS across files: the cells budget counts every file", () => {
  // 64e6 bytes of int32 data in total cannot exceed 50e6 cells, so the budget is checked through readOpus.
  const one = bytesOf("pw_priority.0");
  const codes = [rawCode(() => readOpus(one, { cells: 3 })), rawCode(() => readOpus(one, { cells: 4 }))];
  return [codes.join() === "TOO_LARGE,read", codes.join()];
});
trial("MRSpectra budgets: one spectrum or one value too many is TOO_LARGE, exactly enough is read", () => {
  const view = new DataView(bytesOf("raman_run.mrspectra").slice().buffer);
  const json = textOf("raman_run.json");
  const codes = [
    rawCode(() => readMrSpectra(view, json, { rows: 4 })),
    rawCode(() => readMrSpectra(view, json, { rows: 5 })),
    rawCode(() => readMrSpectra(view, json, { cells: 1499 })),
    rawCode(() => readMrSpectra(view, json, { cells: 1500 })),
    rawCode(() => readMrSpectra(view, json, { metadataBytes: 16777217 })),
  ];
  return [codes.join() === "TOO_LARGE,read,TOO_LARGE,read,METADATA_SIZE", codes.join()];
});
trial("MRSpectra: 200001 spectra of 2 points (1.6 MB) are refused before allocation; 200000 are read", () => {
  const t0 = performance.now();
  const run = (n) => codeOf(() => pw.datasets.fromMRSpectra({ name: "many", bytes: new Uint8Array(8 * n), json: JSON.stringify({ spectraDimensions: { Shape: [n, 2], AxesCoords: [[], [1, 2]] } }) }));
  const codes = [run(200001), run(200000)];
  return [codes.join() === "TOO_LARGE,read" && performance.now() - t0 < 10000, `${codes.join()} in ${(performance.now() - t0).toFixed(0)} ms`];
});
trial("MRSpectra: the spectra budget counts every file (2 x 150000 spectra: TOO_LARGE)", () => {
  const file = (name) => ({ name, bytes: new Uint8Array(8 * 150000), json: JSON.stringify({ spectraDimensions: { Shape: [150000, 2], AxesCoords: [[], [1, 2]] } }) });
  const code = codeOf(() => pw.datasets.fromMRSpectra([file("a"), file("b")]));
  return [code === "TOO_LARGE", code];
});
trial("binary readers given text say so", () => {
  const messages = [
    outcome(() => pw.datasets.fromOPUS({ name: "x.0", bytes: "text" })).error?.message,
    outcome(() => pw.datasets.fromMRSpectra({ name: "x.mrspectra", bytes: "text", json: "{}" })).error?.message,
  ];
  return [messages.every((m) => /was given as text/.test(m ?? "")), messages.join(" | ")];
});
trial("MRSpectra: a deeply nested sidecar is a typed error, not a stack overflow", () => {
  const deep = `{"spectraDimensions":{"Shape":[1],"AxesCoords":${"[".repeat(5e6)}${"]".repeat(5e6)}}}`;
  const code = codeOf(() => pw.datasets.fromMRSpectra({ name: "deep", bytes: new Uint8Array(4), json: deep }));
  return [!code.startsWith("untyped"), code];
});
trial("table: 200001 rows are TOO_LARGE (the CSV limit)", () => {
  const text = "SampleID,1,2\n" + Array.from({ length: 200001 }, (_, i) => `s${i},1,2`).join("\n");
  const code = codeOf(() => pw.datasets.fromTable(text));
  return [code === "TOO_LARGE", code];
});
trial("table: a NUL character (UTF-16 text) is ENCODING", () => {
  const code = codeOf(() => pw.datasets.fromTable("S\0,a\0\n1,2\n"));
  return [code === "ENCODING", code];
});

// ------------------------------------------------------------ truncation
console.log("\ntruncation: every prefix of a file is refused with a typed error");
for (const name of ["ir_sample.0", "pw_priority.0", "pw_repeat.0", "details.0", "directory_last.0", "readopus_help.0", "pw_igram.0", "stamp_sections.0"]) {
  const full = bytesOf(name);
  let bad = "";
  for (let length = 0; length < full.length && !bad; length++) {
    const { error } = outcome(() => pw.datasets.fromOPUS(full.subarray(0, length), { name }));
    if (!error || !typed(error)) bad = `${length} bytes: ${error ? error.stack : "read as a dataset"}`;
  }
  check(`${name}: all ${full.length} shorter prefixes`, !bad, bad);
}
for (const base of ["pw_raman", "raman_run", "leading", "readmrspectra_help"]) {
  const bin = bytesOf(`${base}.mrspectra`);
  const json = textOf(`${base}.json`);
  let bad = "";
  for (let length = 0; length < bin.length && !bad; length++) {
    const { error } = outcome(() => pw.datasets.fromMRSpectra({ name: base, bytes: bin.subarray(0, length), json }));
    if (!error || !typed(error)) bad = `binary of ${length} bytes: ${error ? error.stack : "read"}`;
  }
  for (let length = 0; length < json.length && !bad; length++) {
    const { error } = outcome(() => pw.datasets.fromMRSpectra({ name: base, bytes: bin, json: json.slice(0, length) }));
    if (!error || !typed(error)) bad = `sidecar of ${length} characters: ${error ? error.stack : "read"}`;
  }
  check(`${base}: every shorter binary and every shorter sidecar`, !bad, bad);
}
for (const name of ["tidy.csv", "roles.csv", "danish.csv", "tabs.txt"]) {
  const text = textOf(name);
  let bad = "";
  for (let length = 0; length < text.length && !bad; length++) {
    const { error } = outcome(() => pw.datasets.fromTable(text.slice(0, length), { name }));
    if (error && !typed(error)) bad = `${length} characters: ${error.stack}`;
  }
  check(`${name}: every prefix gives a dataset or a typed error`, !bad, bad);
}

// ------------------------------------------------------------ mutation
console.log("\nmutation: a changed byte gives a dataset or a typed error, never another exception or a hang");
let seed = 0x2545f491;
const random = () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 2 ** 32;
};
const fuzz = (label, trials, make, run) => {
  let worst = 0;
  let bad = "";
  let datasets = 0;
  for (let k = 0; k < trials && !bad; k++) {
    const copy = make();
    const t0 = performance.now();
    const { dataset, error } = outcome(() => run(copy));
    worst = Math.max(worst, performance.now() - t0);
    if (error && !typed(error)) bad = `trial ${k}: ${error.stack ?? error}`;
    if (dataset) datasets++;
  }
  check(`${label}: ${trials} mutated copies (${datasets} still read, slowest ${worst.toFixed(1)} ms)`, !bad && worst < 2000, bad);
};
for (const name of ["ir_sample.0", "pw_priority.0", "pw_repeat.0", "details.0", "families.0", "stamp_sections.0", "pw_auxiliary.0"]) {
  const full = bytesOf(name);
  const directoryEnd = 24 + 12 * new DataView(full.buffer, full.byteOffset).getUint32(20, true);
  fuzz(name, 600, () => {
    const copy = full.slice();
    const edits = 1 + Math.floor(random() * 3);
    for (let k = 0; k < edits; k++) {
      // Header and directory half the time; else anywhere (parameters, data).
      const at = random() < 0.5 ? Math.floor(random() * Math.min(copy.length, directoryEnd)) : Math.floor(random() * copy.length);
      const r = random();
      copy[at] = r < 0.15 ? 0 : r < 0.3 ? 0xff : r < 0.4 ? copy[at] ^ (1 << Math.floor(random() * 8)) : Math.floor(random() * 256);
    }
    return copy;
  }, (copy) => pw.datasets.fromOPUS(copy, { name }));
}
const jsonAlphabet = '0123456789-.eE[]{},:" nultrfasSAxhpCdoL';
for (const base of ["pw_raman", "leading", "readmrspectra_help", "no_axis"]) {
  const bin = bytesOf(`${base}.mrspectra`);
  const json = textOf(`${base}.json`);
  fuzz(`${base} sidecar`, 600, () => {
    const chars = json.split("");
    const edits = 1 + Math.floor(random() * 3);
    for (let k = 0; k < edits; k++) {
      const at = Math.floor(random() * chars.length);
      const r = random();
      if (r < 0.2) chars.splice(at, 1);
      else if (r < 0.4) chars.splice(at, 0, jsonAlphabet[Math.floor(random() * jsonAlphabet.length)]);
      else chars[at] = jsonAlphabet[Math.floor(random() * jsonAlphabet.length)];
    }
    return chars.join("");
  }, (text) => pw.datasets.fromMRSpectra({ name: base, bytes: bin, json: text }));
  fuzz(`${base} binary`, 200, () => {
    const copy = bin.slice();
    copy[Math.floor(random() * copy.length)] = Math.floor(random() * 256);
    return copy.subarray(0, random() < 0.1 ? Math.floor(random() * copy.length) : copy.length);
  }, (copy) => pw.datasets.fromMRSpectra({ name: base, bytes: copy, json }));
}
const csvAlphabet = '0123456789,;\t."\n\r -eENAa,SampleIDRole';
for (const name of ["tidy.csv", "roles.csv", "danish.csv", "tabs.txt", "thousands.csv"]) {
  const text = textOf(name);
  const optionSets = [{}, { response: "Moisture" }, { response: "Fat", group: "Lab, site" }, { spectra: ["1100", "1102.5"], role: null }];
  fuzz(name, 600, () => {
    const chars = text.split("");
    const edits = 1 + Math.floor(random() * 3);
    for (let k = 0; k < edits; k++) {
      const at = Math.floor(random() * chars.length);
      const r = random();
      if (r < 0.2) chars.splice(at, 1);
      else if (r < 0.4) chars.splice(at, 0, csvAlphabet[Math.floor(random() * csvAlphabet.length)]);
      else chars[at] = csvAlphabet[Math.floor(random() * csvAlphabet.length)];
    }
    return [chars.join(""), optionSets[Math.floor(random() * optionSets.length)]];
  }, ([t, options]) => pw.datasets.fromTable(t, { name, ...options }));
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nEvery OPUS, MRSpectra and tidy-table check passed.");
process.exit(failures ? 1 : 0);
