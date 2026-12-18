#!/usr/bin/env node
// Read the JCAMP-DX and SPC fixtures of tools/fixtures/io (written by
// tools/make_io_fixtures.py from the format specifications, independently of
// the readers) through pw.datasets.fromJCAMP and fromSPC, and compare every
// value with what the generator encoded; check that every malformed file
// gives its typed error; that no truncated file is read (every prefix of
// several files is tried); that mutated files give a dataset or a typed
// error, never another exception and never a hang; and that
// pw.datasets.stack and withReferences put files and reference tables
// together as documented.
//
//   node tools/check_io.mjs
//
// Exits non-zero on any failure. No WebAssembly is needed.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { readJcamp } from "../web/jcamp.js";
import { readSpc } from "../web/spc.js";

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
/** What a read gave, as text: the error code, or ids, units and every value (for comparing two reads). */
const fingerprint = ({ dataset, error }) =>
  error ? `error ${error.code}` : JSON.stringify([dataset.ids, dataset.axisName, dataset.axisUnit, Array.from(dataset.axis, String), Array.from(dataset.X, String)]);
for (const entry of manifest.cases) {
  // JCAMP files are read from their bytes and, unless the case is about
  // bytes, also from their ISO-8859-1 text: both must give the same.
  const bytesInput = entry.files.map((name) => ({ name, bytes: bytesOf(name) }));
  const files = entry.reader === "jcamp" && entry.given === "bytes" ? bytesInput : entry.files.map((name) => input(entry.reader, name));
  const result = outcome(() => read(entry.reader, files.length === 1 ? files[0] : files, entry.options));
  if (entry.reader === "jcamp" && entry.given !== "bytes") {
    const fromBytes = outcome(() => read("jcamp", bytesInput.length === 1 ? bytesInput[0] : bytesInput, entry.options));
    if (fingerprint(fromBytes) !== fingerprint(result)) {
      check(`${entry.name}: the same from bytes as from text`, false, `${fingerprint(fromBytes).slice(0, 200)} vs ${fingerprint(result).slice(0, 200)}`);
    }
  }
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
  if ("timestamp" in e && spectra[0].timestamp !== e.timestamp) problems.push(`timestamp ${spectra[0].timestamp}, expected ${e.timestamp}`);
  if (e.timestamps && JSON.stringify(spectra.map((s) => s.timestamp)) !== JSON.stringify(e.timestamps)) problems.push(`timestamps ${JSON.stringify(spectra.map((s) => s.timestamp))}`);
  if ("date" in e && d.source.files[0].date !== e.date) problems.push(`date ${d.source.files[0].date}, expected ${e.date}`);
  if (e.zOffsets && differ(spectra.map((s) => s.zOffsetSeconds), e.zOffsets, "zOffsetSeconds")) problems.push(differ(spectra.map((s) => s.zOffsetSeconds), e.zOffsets, "zOffsetSeconds"));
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
  const numbered = pw.datasets.fromSPC(b, { groups: [1, 1, 2, 2], axisName: "wavenumber", axisUnit: "1/cm", name: "my run" });
  check(
    "SPC options: numeric groups become names, axisName, axisUnit and name override the file's",
    numbered.groups.join() === "1,1,2,2" && numbered.axisName === "wavenumber" && numbered.axisUnit === "1/cm" && numbered.name === "my run" && numbered.ids[0] === "my run#1",
  );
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
    errorCode(() => pw.datasets.fromSPC(b, { name: "" })),
    errorCode(() => pw.datasets.fromSPC(b, { name: 5 })),
    errorCode(() => pw.datasets.fromSPC(b, { name: {} })),
    errorCode(() => pw.datasets.fromSPC(b, { groups: [1, 1, NaN, 2] })),
    errorCode(() => pw.datasets.fromSPC(b, { groups: ["a", "", "b", "b"] })),
    errorCode(() => pw.datasets.fromSPC(b, { y: new BigInt64Array(4) })),
    errorCode(() => pw.datasets.fromSPC(b, { axisUnit: 3 })),
    errorCode(() => pw.datasets.fromSPC(b, { groupName: "" })),
  ];
  const expected = ["SHAPE_MISMATCH", "INVALID_OPTION", "DUPLICATE_ID", "UNKNOWN_ROLE", "INVALID_OPTION", "INVALID_OPTION", "NO_BYTES", "NO_BYTES", "NO_BYTES", "NO_TEXT", "NO_TEXT", "DUPLICATE_ID",
    "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION", "INVALID_OPTION"];
  check("option and input errors are typed", JSON.stringify(codes) === JSON.stringify(expected), JSON.stringify(codes));

  // Limits across files: the total size before anything is decoded; values
  // and spectra counted over every file.
  const filler = "x".repeat(22e6);
  const fillerBytes = new Uint8Array(22e6).fill(0x78);
  const blocks = (count) => "##TITLE=b\n##JCAMP-DX=4.24\n##XUNITS=1/CM\n##FIRSTX=1\n##LASTX=2\n##NPOINTS=2\n##XYDATA=(X++(Y..Y))\n1 1 2\n##END=\n".repeat(count);
  // n points of 1: an SQZ 1, a zero difference repeated n - 1 times (DUP), the Y check.
  const dup = (count) => "STUVWXYZs"[Number(String(count)[0]) - 1] + String(count).slice(1);
  const dupFile = (n) => `##TITLE=d\n##JCAMP-DX=4.24\n##XUNITS=1/CM\n##FIRSTX=1\n##LASTX=${n}\n##NPOINTS=${n}\n##XYDATA=(X++(Y..Y))\n1A%${dup(n - 1)}\n${n}A\n##END=\n`;
  const many = blocks(100001);
  const spcMany = (count) => {
    const bytes = new Uint8Array(512 + count * 40);
    const view = new DataView(bytes.buffer);
    bytes[0] = 0x04; // TMULTI
    bytes[1] = 0x4b;
    view.setInt8(3, -128);
    view.setUint32(4, 2, true);
    view.setFloat64(8, 1, true);
    view.setFloat64(16, 2, true);
    view.setUint32(24, count, true);
    for (let k = 0; k < count; k++) view.setInt8(512 + 40 * k + 1, -128);
    return bytes;
  };
  const acrossFiles = [
    errorCode(() => pw.datasets.fromJCAMP([0, 1, 2].map((k) => ({ name: `f${k}`, text: filler })))),
    errorCode(() => pw.datasets.fromJCAMP([0, 1, 2].map((k) => ({ name: `f${k}`, bytes: fillerBytes })))),
    errorCode(() => pw.datasets.fromSPC([0, 1, 2].map((k) => ({ name: `f${k}`, bytes: fillerBytes })))),
    errorCode(() => pw.datasets.fromJCAMP([{ name: "a", text: dupFile(26e6) }, { name: "b", text: dupFile(26e6) }])),
    errorCode(() => pw.datasets.fromJCAMP([{ name: "a", text: many }, { name: "b", text: many }])),
    errorCode(() => pw.datasets.fromSPC([{ name: "a", bytes: spcMany(100001) }, { name: "b", bytes: spcMany(100001) }])),
  ];
  check(
    "limits across files: total size (text, bytes, SPC), values (2 x 26e6) and spectra (2 x 100001, JCAMP and SPC): TOO_LARGE",
    acrossFiles.every((code) => code === "TOO_LARGE"),
    acrossFiles.join(),
  );
  check("one file of 26e6 points (DUP) and 100001 blocks read", pw.datasets.fromJCAMP(dupFile(26e6)).cols === 26e6 && pw.datasets.fromJCAMP(many).rows === 100001 && pw.datasets.fromSPC(spcMany(100001)).rows === 100001);
  // Budgets inside one file (a 64 MB file cannot reach them through the API).
  const budget = (run) => {
    const { error } = outcome(run);
    return error?.code ?? "no error";
  };
  const budgets = [
    budget(() => readSpc(bytesOf("ir_multi.spc"), { cells: 4 * 181 - 1 })),
    budget(() => readSpc(bytesOf("ir_multi.spc"), { rows: 3 })),
    budget(() => readSpc(bytesOf("xyxys.spc"), { cells: 3 * 24 - 1 })),
    budget(() => readJcamp(input("jcamp", "ir_xypoints.jdx").text, { cells: 9 })),
    budget(() => readJcamp(input("jcamp", "ir_affn.jdx").text, { cells: 180 })),
    budget(() => readJcamp(input("jcamp", "nir_link.jdx").text, { rows: 2 })),
  ];
  const fits = [
    readSpc(bytesOf("ir_multi.spc"), { cells: 4 * 181, rows: 4 }).rows.length,
    readSpc(bytesOf("xyxys.spc"), { cells: 3 * 24 }).rows.length,
    readJcamp(input("jcamp", "ir_xypoints.jdx").text, { cells: 10 }).spectra.length,
    readJcamp(input("jcamp", "nir_link.jdx").text, { rows: 3, cells: 3 * 351 }).spectra.length,
  ];
  check("budgets: one value or one spectrum too many is TOO_LARGE, exactly enough is read", budgets.every((c) => c === "TOO_LARGE") && fits.join() === "4,3,1,3", `${budgets.join()} / ${fits.join()}`);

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

// ------------------------------------------------------------ stack and references
console.log("\nstack and withReferences");
try {
  const errorCode = (run) => {
    try {
      run();
      return "read";
    } catch (error) {
      return typed(error) ? error.code : `untyped ${error}`;
    }
  };
  const one = (name) => pw.datasets.fromSPC({ name, bytes: bytesOf(name) });
  const a = one("nir_float.spc");
  const b = one("nir_float_b.spc");
  const stacked = pw.datasets.stack([a, b]);
  const together = pw.datasets.fromSPC([{ name: "nir_float.spc", bytes: bytesOf("nir_float.spc") }, { name: "nir_float_b.spc", bytes: bytesOf("nir_float_b.spc") }]);
  check(
    "stack: two reads stacked equal one read of both files (ids, axis, X, source spectra)",
    !differ(stacked.X, together.X, "X") && !differ(stacked.axis, together.axis, "axis") && stacked.ids.join() === together.ids.join() && stacked.source.spectra.length === 2 && stacked.name === "nir_float.spc + nir_float_b.spc",
  );
  check("stack: another axis is AXIS_MISMATCH", errorCode(() => pw.datasets.stack([a, one("ir_multi.spc")])) === "AXIS_MISMATCH");
  check("stack: a repeated id is DUPLICATE_ID", errorCode(() => pw.datasets.stack([a, a])) === "DUPLICATE_ID");
  check("stack: not datasets, or an unknown option, is INVALID_OPTION", [errorCode(() => pw.datasets.stack([])), errorCode(() => pw.datasets.stack([a], { y: [1] }))].join() === "INVALID_OPTION,INVALID_OPTION");

  const multi = one("ir_multi.spc"); // ids ir_multi.spc#1..#4
  const table = "Sample;Role;Batch;Fat [%]\nir_multi.spc#2;test;B;2,5\nir_multi.spc#1;cal;A;1,5\nir_multi.spc#3;calibration;A;NA\nir_multi.spc#4;cal;B;4\nspare;cal;C;9\n";
  const joined = pw.datasets.withReferences(multi, table, { name: "fat.csv" });
  check(
    "withReferences: rows by id in any order, semicolons, decimal commas, NA, roles, groups, response name and unit; spare rows ignored",
    Object.is(joined.y[0], 1.5) && joined.y[1] === 2.5 && Number.isNaN(joined.y[2]) && joined.y[3] === 4 &&
      joined.roles.join() === "calibration,test,calibration,calibration" && joined.groups.join() === "A,B,A,B" && joined.groupName === "Batch" &&
      joined.responseName === "Fat" && joined.responseUnit === "%" && joined.source.references.ignored.join() === "spare" && joined.source.references.lines.join() === "3,2,4,5",
    JSON.stringify({ y: Array.from(joined.y), roles: joined.roles, refs: joined.source.references }),
  );
  const missing = (() => {
    try {
      pw.datasets.withReferences(multi, "id,y\nir_multi.spc#1,1\n", { name: "r.csv" });
    } catch (error) {
      return error;
    }
  })();
  check("withReferences: spectra without a row are MISSING_REFERENCE, listed in details.ids", missing?.code === "MISSING_REFERENCE" && missing.details.ids.join() === "ir_multi.spc#2,ir_multi.spc#3,ir_multi.spc#4", missing?.message);
  // By file name: a one-spectrum file matches its name or its stem; a
  // multifile's spectra never do; an exact id wins; two claimants, neither.
  const pair = pw.datasets.stack([a, b]);
  const stems = pw.datasets.withReferences(pair, "file,y\nnir_float,1\nnir_float_b.spc,2\n");
  check("withReferences: a one-spectrum file matches by file name with or without extension", stems.y.join() === "1,2" && stems.source.references.byFileName.length === 1);
  check("withReferences: a multifile's spectra do not match by file name", errorCode(() => pw.datasets.withReferences(multi, "id,y\nir_multi.spc,1\nir_multi,2\n")) === "MISSING_REFERENCE");
  const jcampTitled = pw.datasets.fromJCAMP({ name: "ir_difdup.jdx", text: input("jcamp", "ir_difdup.jdx").text }); // id: its title
  check("withReferences: a titled spectrum matches its title, or else its file name", [pw.datasets.withReferences(jcampTitled, "id,y\nIR reference,1\nir_difdup,2\n").y[0], pw.datasets.withReferences(jcampTitled, "id,y\nir_difdup,2\n").y[0]].join() === "1,2");
  const twins = pw.datasets.stack([pw.datasets.fromSPC({ name: "x.spc", bytes: bytesOf("nir_float.spc") }), pw.datasets.fromSPC({ name: "x.dat", bytes: bytesOf("nir_float_b.spc") })]);
  const twinError = (() => {
    try {
      pw.datasets.withReferences(twins, "id,y\nx,1\n");
    } catch (error) {
      return error;
    }
  })();
  check("withReferences: a row two files could claim by name is nobody's", twinError?.code === "MISSING_REFERENCE" && twinError.details.ids.join() === "x.spc,x.dat", twinError?.message);
  check(
    "withReferences: table errors are typed (no id column, two id columns, no response, two responses, duplicate id, bad number, bad role, bytes)",
    [
      errorCode(() => pw.datasets.withReferences(a, "what,y\nx,1\n")),
      errorCode(() => pw.datasets.withReferences(a, "id,name,y\nx,x,1\n")),
      errorCode(() => pw.datasets.withReferences(a, "id,role\nnir_float.spc,cal\n")),
      errorCode(() => pw.datasets.withReferences(a, "id,y,z\nnir_float.spc,1,2\n")),
      errorCode(() => pw.datasets.withReferences(a, "id,y\nnir_float.spc,1\nnir_float.spc,2\n")),
      errorCode(() => pw.datasets.withReferences(a, "id,y\nnir_float.spc,one\n")),
      errorCode(() => pw.datasets.withReferences(a, "id,role,y\nnir_float.spc,maybe,1\n")),
      errorCode(() => pw.datasets.withReferences(a, new Uint8Array(4))),
    ].join() === "NO_ID_COLUMN,AMBIGUOUS_ID,NO_RESPONSE,AMBIGUOUS_RESPONSE,DUPLICATE_ID,INVALID_NUMBER,UNKNOWN_ROLE,NO_TEXT",
  );
  check("withReferences: { response } names the response among several", pw.datasets.withReferences(a, "id,y,z (mg)\nnir_float.spc,1,2\n", { response: "z" }).responseUnit === "mg");

  // Review findings, each check on its own: one that throws fails alone.
  // Provenance: the file-name fallback follows each row's own record through
  // select, take and stack, never its position.
  const trial = (what, run) => {
    try {
      const [ok, detail] = run();
      check(what, ok, detail);
    } catch (error) {
      check(what, false, `${error.code ?? error.name}: ${error.message}`);
    }
  };
  const caught = (run) => {
    try {
      run();
    } catch (error) {
      return error;
    }
    return null;
  };
  const { jcampFile } = await import("./page_fixtures.mjs");
  const jdx = (name, title, values = Array.from({ length: 12 }, (_, k) => 0.1 * k + title.length)) => ({ name, text: jcampFile({ title, first: 1100, last: 1122, values }).toString("utf8") });
  const sp = (name) => pw.datasets.fromSPC({ name, bytes: bytesOf(name) });
  const byName = "file,y\na,1\nb,2\n";
  trial("provenance: after select in another order, each spectrum gets its own file's row", () => {
    const reversed = pw.datasets.fromJCAMP([jdx("a.jdx", "Ta"), jdx("b.jdx", "Tb")]).select(["Tb", "Ta"]);
    const got = [pw.datasets.withReferences(reversed, byName).y.join(), pw.datasets.withReferences(pw.datasets.stack([reversed]), byName).y.join()].join(" ");
    return [got === "2,1 2,1", got];
  });
  trial("provenance: a subset of a stack, stacked again, keeps file-name matching", () => {
    const subset = pw.datasets.stack([pw.datasets.stack([sp("nir_float.spc"), sp("nir_float_b.spc")]).take([1]), sp("nir_float.spc")]);
    const got = pw.datasets.withReferences(subset, "id,y\nnir_float_b,7\nnir_float,8\n").y.join();
    return [got === "7,8", got];
  });
  trial("provenance: a stack taken in another order matches by file name correctly", () => {
    const twoParts = pw.datasets.stack([sp("nir_float_b.spc"), sp("nir_float.spc")]).take([1, 0]);
    const got = pw.datasets.withReferences(twoParts, "id,y\nnir_float,1\nnir_float_b,2\n").y.join();
    return [got === "1,2", got];
  });
  trial("provenance: without it, MISSING_REFERENCE says file-name matching is unavailable", () => {
    const error = caught(() => pw.datasets.withReferences(pw.datasets.fromCSV("id,1,2\nx,1,2\n"), "id,y\nz,1\n"));
    return [error?.code === "MISSING_REFERENCE" && /not available/.test(error.message) && !/without its extension/.test(error.message), error?.message];
  });
  trial("withReferences: spectra whose ids differ only in normalisation are DUPLICATE_ID, named", () => {
    const error = caught(() => pw.datasets.withReferences(pw.datasets.fromJCAMP([jdx("c1.jdx", "Caf\u00e9"), jdx("c2.jdx", "Cafe\u0301")]), "id,y\nCaf\u00e9,7\n"));
    return [error?.code === "DUPLICATE_ID" && error.details.ids.length === 2, error?.message ?? "no error"];
  });
  trial("withReferences: NFC-equal ids open when the table keys them by file name (or has no row with that id)", () => {
    const pair = pw.datasets.fromJCAMP([jdx("g0.jdx", "Caf\u00e9"), jdx("g1.jdx", "Cafe\u0301"), jdx("g2.jdx", "S2")]);
    const got = pw.datasets.withReferences(pair, "id,y\ng0,1.5\ng1,2.5\nS2,3.5\n").y.join();
    return [got === "1.5,2.5,3.5", got];
  });
  trial("withReferences: the NFC refusal names the row and advises keying by file name", () => {
    const pair = pw.datasets.fromJCAMP([jdx("g0.jdx", "Caf\u00e9"), jdx("g1.jdx", "Cafe\u0301")]);
    const error = caught(() => pw.datasets.withReferences(pair, "id,y\nCaf\u00e9,1\ng1,2\n"));
    return [error?.code === "DUPLICATE_ID" && /row "Caf\u00e9"/.test(error.message) && /Key those rows by file name/.test(error.message), error?.message];
  });
  trial("withReferences: the repeated-title note is capped (200 files with one title)", () => {
    const many = pw.datasets.fromJCAMP(Array.from({ length: 200 }, (_, k) => jdx(`n${String(k).padStart(3, "0")}.jdx`, "NIR spectrum")));
    const error = caught(() => pw.datasets.withReferences(many, "id,y\nNIR spectrum,1\n"));
    const note = error?.details?.note ?? "";
    return [/"NIR spectrum" \(n000\.jdx, n001\.jdx, n002\.jdx and 197 more\)/.test(note) && error.message.length < 600, `${error?.message.length} characters: ${note}`];
  });
  trial("withReferences: no file-name note when ids were set by { ids }, or are titles from another read", () => {
    const set = pw.datasets.fromJCAMP([jdx("r1.jdx", "Sample 04"), jdx("r2.jdx", "Sample 04")], { ids: ["x1", "x2"] });
    const byIds = caught(() => pw.datasets.withReferences(set, "id,y\nSample 04,1\n"));
    const stacked = pw.datasets.stack([pw.datasets.fromJCAMP([jdx("a1.jdx", "S1"), jdx("a2.jdx", "S2")]), pw.datasets.fromJCAMP(jdx("b1.jdx", "S1"), { name: "b1.jdx", ids: ["b1"] })]);
    const byStack = caught(() => pw.datasets.withReferences(stacked, "id,y\nS1,1\nS2,2\n"));
    return [byIds?.code === "MISSING_REFERENCE" && byIds.details.note === "" && byStack?.code === "MISSING_REFERENCE" && byStack.details.note === "", `${byIds?.details?.note} | ${byStack?.details?.note}`];
  });
  trial("withReferences: a repeated title that turned ids into file names is named", () => {
    const repeated = pw.datasets.fromJCAMP([jdx("r1.jdx", "Sample 04"), jdx("r2.jdx", "Sample 04"), jdx("r3.jdx", "Sample 05")]);
    const error = caught(() => pw.datasets.withReferences(repeated, "id,y\nSample 04,1\nSample 05,2\n"));
    return [error?.code === "MISSING_REFERENCE" && /"Sample 04" \(r1\.jdx, r2\.jdx\)/.test(error.details?.note ?? ""), error?.message];
  });
  trial("withReferences: a response that counts the rows is refused, as in fromCSV", () => {
    const error = caught(() => pw.datasets.withReferences(a, "id,Nr\nnir_float.spc,1\nx,2\ny,3\n"));
    return [error?.code === "AMBIGUOUS_RESPONSE", error?.message ?? "no error"];
  });
  trial("withReferences: a long column list is capped", () => {
    const wide = `id,${Array.from({ length: 40 }, (_, k) => `c${k}`).join(",")}\nnir_float.spc,${Array.from({ length: 40 }, () => 1).join(",")}\n`;
    const error = caught(() => pw.datasets.withReferences(a, wide));
    return [error?.code === "AMBIGUOUS_RESPONSE" && /, and 35 more\)/.test(error.message) && error.message.length < 300, `${error?.message.length} characters`];
  });
  trial("withReferences: a spectra CSV given as the table is SPECTRA_NOT_TABLE", () => {
    const error = caught(() => pw.datasets.withReferences(a, "id,y,400,402,404\nnir_float.spc,1,2,3,4\n"));
    return [error?.code === "SPECTRA_NOT_TABLE", error?.code];
  });
  trial("withReferences: response, group or delimiter of the wrong type is INVALID_OPTION", () => {
    const codes = [{ response: 5 }, { group: 5 }, { response: null }, { delimiter: 1 }].map((o) => caught(() => pw.datasets.withReferences(a, "id,y\nnir_float.spc,1\n", o))?.code).join();
    return [codes === "INVALID_OPTION,INVALID_OPTION,INVALID_OPTION,INVALID_OPTION", codes];
  });
  trial("stack: groups named differently are GROUP_MISMATCH, unless { groupName } says", () => {
    const g1 = pw.datasets.fromSPC({ name: "ir_multi.spc", bytes: bytesOf("ir_multi.spc") }, { groups: ["x", "x", "y", "y"], groupName: "batch" });
    const g2 = pw.datasets.fromSPC({ name: "g.spc", bytes: bytesOf("ir_multi.spc") }, { groups: ["z", "z", "z", "z"], groupName: "lot" });
    const code = caught(() => pw.datasets.stack([g1, g2]))?.code;
    return [code === "GROUP_MISMATCH" && pw.datasets.stack([g1, g2], { groupName: "run" }).groupName === "run", code ?? "no error"];
  });
  trial("stack: axis names that differ are recorded, the first kept unless { axisName }", () => {
    const relabelled = new pw.Dataset({ ...sp("nir_float_b.spc"), axisName: "NIR wavelength" });
    const labels = pw.datasets.stack([sp("nir_float.spc"), relabelled]);
    return [labels.axisName === "Wavelength" && labels.source.axisNames?.join() === "Wavelength,NIR wavelength" && pw.datasets.stack([sp("nir_float.spc"), relabelled], { axisName: "λ" }).axisName === "λ", labels.source.axisNames];
  });
  trial("fromCSV given bytes says so", () => {
    const message = caught(() => pw.datasets.fromCSV(new Uint8Array(3)))?.message;
    return [/given bytes/.test(message), message];
  });
} catch (error) {
  check("stack and withReferences: no unexpected exception", false, error.stack ?? String(error));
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

// Role cells are looked up in a Map: an inherited property name is no role.
{
  for (const role of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    const csv = `id,role,y,1100,1101\na,${role},1,0.1,0.2\nb,cal,2,0.3,0.1\n`;
    const { error } = outcome(() => pw.datasets.fromCSV(csv));
    check(`fromCSV refuses the role "${role}" (UNKNOWN_ROLE)`, error?.code === "UNKNOWN_ROLE", error?.code ?? "accepted");
  }
  const spectra = pw.datasets.fromCSV("id,y,1100,1101\na,1,0.1,0.2\nb,2,0.3,0.1\n");
  const table = "id,y,role\na,1,constructor\nb,2,cal\n";
  const { error } = outcome(() => pw.datasets.withReferences(spectra, table));
  check('withReferences refuses the role "constructor" (UNKNOWN_ROLE)', error?.code === "UNKNOWN_ROLE", error?.code ?? "accepted");
}

// Times are whole milliseconds with the rest cut off, never rounded up, in
// every reader (isoTime, shared by JCAMP-DX, SPC and OPUS): an SPC Z offset
// just under a whole second and an OPUS TIM of the same instant agree.
{
  const { isoTime } = await import("../web/jcamp.js");
  const { opusFile } = await import("./page_fixtures.mjs");
  const day = Date.UTC(2026, 10, 15);
  const times = [isoTime(day + 0.9996), isoTime(day - 0.0004), isoTime(day + 86399999.9996), isoTime(day + 12.5)].join();
  check(
    "isoTime cuts sub-millisecond times off (toward the earlier time), never rounding up",
    times === ["2026-11-15T00:00:00.000", "2026-11-14T23:59:59.999", "2026-11-15T23:59:59.999", "2026-11-15T00:00:00.012"].join(),
    times,
  );
  const spc = pw.datasets.fromSPC({ name: "z_minutes.spc", bytes: bytesOf("z_minutes.spc") });
  const spcTime = spc.source.spectra[0].timestamp;
  const opus = pw.datasets.fromOPUS({ name: "t.0", bytes: opusFile({ first: 2, last: 1, values: [1, 2], date: "15/11/2026", time: "09:37:41.99999928" }) });
  const opusTime = opus.source.spectra[0].timestamp;
  check(`an SPC time 0.7 min (float32) after 09:37 and an OPUS TIM 09:37:41.99999928 both read ${spcTime}`, spcTime === "2026-11-15T09:37:41.999" && opusTime === spcTime, `SPC ${spcTime}, OPUS ${opusTime}`);
}

// Class labels (PLS-DA): a class column in a spectra CSV or a reference
// table, or a lone response column of text labels; typed errors.
{
  const codeOf = (run) => {
    try {
      run();
      return "no error";
    } catch (error) {
      return error.code;
    }
  };
  const head = "id,role,class,extract (%P),400,402,404\n";
  const both = pw.datasets.fromCSV(head + "a,cal,x,1,1,2,3\nb,test,y,2,2,3,4\n");
  check("CSV: a column headed class is the class column, beside the response", JSON.stringify([both.classes, both.className, both.responseName, Array.from(both.y)]) === '[["x","y"],"class","extract",[1,2]]', JSON.stringify(both.classes));
  const textOnly = pw.datasets.fromCSV("id,variety,400,402\na,red,1,2\nb,white,2,3\n");
  check("CSV: a lone response column of text labels is the class column (no response)", JSON.stringify([textOnly.classes, textOnly.className, textOnly.responseName]) === '[["red","white"],"variety",""]' && Number.isNaN(textOnly.y[0]));
  const numbers = pw.datasets.fromCSV("id,label,400,402\na,1,1,2\nb,2,2,3\n");
  check("CSV: whole-number labels under a class header are numbers", JSON.stringify(numbers.classes) === "[1,2]");
  check(
    "CSV: class errors are typed (missing label, two class columns, one text label, mixed text and numbers)",
    [
      codeOf(() => pw.datasets.fromCSV("id,label,400,402\na,,1,2\nb,2,2,3\n")),
      codeOf(() => pw.datasets.fromCSV("id,label,category,400,402\na,1,1,1,2\nb,2,2,2,3\n")),
      codeOf(() => pw.datasets.fromCSV("id,variety,400,402\na,red,1,2\nb,red,2,3\n")),
      codeOf(() => pw.datasets.fromCSV("id,variety,400,402\na,red,1,2\nb,2,2,3\n")),
    ].join() === "MISSING_CLASS,AMBIGUOUS_CLASS,INVALID_NUMBER,INVALID_NUMBER",
  );
  const back = pw.datasets.fromCSV(pw.datasets.toCSV(both));
  check("toCSV writes the classes in a column fromCSV reads back", JSON.stringify([back.classes, back.className, Array.from(back.y)]) === '[["x","y"],"class",[1,2]]');
  const spectra = pw.datasets.fromCSV("id,400,402,404\na,1,2,3\nb,2,3,4\n");
  const tableClasses = pw.datasets.withReferences(spectra, "id,y,category\na,1,u\nb,2,v\n");
  const tableOnly = pw.datasets.withReferences(spectra, "id,class\na,u\nb,v\n");
  check(
    "withReferences: a class column gives the classes; a table of classes alone has no response",
    JSON.stringify([tableClasses.classes, tableClasses.className, Array.from(tableClasses.y), tableOnly.classes, tableOnly.responseName]) === '[["u","v"],"category",[1,2],["u","v"],""]' && Number.isNaN(tableOnly.y[0]),
  );
  check("withReferences: still NO_RESPONSE without a response or class column, AMBIGUOUS_CLASS with two", [codeOf(() => pw.datasets.withReferences(spectra, "id,role\na,cal\nb,cal\n")), codeOf(() => pw.datasets.withReferences(spectra, "id,class,label\na,u,u\nb,v,v\n"))].join() === "NO_RESPONSE,AMBIGUOUS_CLASS");
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nEvery JCAMP-DX and SPC check passed.");
process.exit(failures ? 1 : 0);
