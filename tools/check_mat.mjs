#!/usr/bin/env node
// Check MATLAB's .mat files (pw.datasets.readMAT; web/mat.js, handed on by
// web/example-studies.js):
//   1. every value of the files in tools/fixtures/mat, against what SciPy's
//      loadmat() reads in them, and for MATLAB's strings the package mat-io
//      (expected.json, by tools/make_mat_fixtures.py): bit for bit, with
//      nothing more and nothing less in the result;
//   2. PATworks' two synthetic `dataset` objects, against the numbers of its
//      GranuleViewsTest.m (exact, as there);
//   3. files that are damaged: cut at every byte, a typed error unless the cut
//      is just between two variables, then those before it; and with bytes
//      changed, a result or a typed error, never another exception or a hang;
//   4. files made to do harm, and each limit, at it and beyond it;
//   5. what is refused, and that the message says what to do;
//   6. that the reader waits for the first file, that the page takes .mat
//      files into the script cell as bytes and says so beside the code, and that
//      the ids of samples are where the Library says.
// No MATLAB has read or written any of these files here. The four files of
// PATworks' studies that MATLAB wrote are read by tools/check_own_studies.mjs.
//
//   node tools/check_mat.mjs
//
// Exits non-zero on any failure. No WebAssembly is needed.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { MAT_LIMITS } from "../web/mat.js";
import { atStart, saidBy, without } from "./later_parts.mjs";
import { CELL, CHAR, DOUBLE, STRUCT, UINT8, ascii, doubles, element, header, join, matFile, matrix, packed, raw } from "./mat_writer.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = `${root}tools/fixtures/mat/`;
const manifest = JSON.parse(readFileSync(`${dir}expected.json`, "utf8"));
const bytesOf = (name) => new Uint8Array(readFileSync(dir + name));

let failures = 0;
const check = (what, faults) => {
  const list = [faults].flat().filter((fault) => fault !== "" && fault !== false && fault !== undefined);
  if (list.length) failures++;
  console.log(`  ${list.length ? "FAIL" : "ok  "} ${what}${list.slice(0, 5).map((fault) => `\n         ${fault}`).join("")}`);
};
const read = (file) => pw.datasets.readMAT(file);
const outcome = (file) => Promise.resolve().then(() => read(file)).then((value) => ({ value, code: "read", message: "" }), (error) => ({ error, code: error.code, message: error.message }));
const CODES = ["INVALID_MAT", "MAT_UNSUPPORTED", "TOO_LARGE"];
/** A refusal as a file may get it; one for want of memory would be a count that was believed. */
const typed = ({ error }) => error instanceof pw.PatworksError && CODES.includes(error.code) && !error.message.includes("more memory");

// ------------------------------------------------------------- 1. values

const NAMED = { NaN: NaN, Infinity: Infinity, "-Infinity": -Infinity, "-0": -0 };
/** The first difference of a value of readMAT() from what SciPy reads, or "". */
function differ(here, want, path) {
  const keys = (value) => Object.keys(value).sort().join(", ");
  if (want === null || typeof want === "string") return here === want ? "" : `${path} is ${JSON.stringify(here)}, not ${JSON.stringify(want)}`;
  if (here === null || typeof here !== "object") return `${path} is ${JSON.stringify(here)}`;
  if (Array.isArray(want)) return Array.isArray(here) && here.length === want.length ? (want.map((item, i) => differ(here[i], item, `${path}[${i}]`)).find(Boolean) ?? "") : `${path} is no list of ${want.length}`;
  if (want.struct) {
    if (Object.getPrototypeOf(here) !== null) return `${path} has a prototype`;
    if (Object.keys(here).join() !== Object.keys(want.struct).join()) return `${path} has the fields ${keys(here)}`;
    return Object.keys(want.struct).map((key) => differ(here[key], want.struct[key], `${path}.${key}`)).find(Boolean) ?? "";
  }
  if (want.texts) {
    // A string array of MATLAB: a plain list, a missing text null.
    if (keys(here) !== "data, shape" || JSON.stringify(here) !== JSON.stringify({ data: want.texts, shape: want.shape })) return `${path} is ${JSON.stringify(here)}, not ${JSON.stringify(want)}`;
    return "";
  }
  if (keys(here) !== keys(want)) return `${path} has ${keys(here)}, not ${keys(want)}`;
  for (const [key, value] of Object.entries(want)) {
    if (key === "shape") {
      if (JSON.stringify(here.shape) !== JSON.stringify(value)) return `${path} is ${here.shape.join(" x ")}, not ${value.join(" x ")}`;
    } else if (key === "logical") {
      if (here.logical !== true) return `${path} is not logical`;
    } else if (key === "data") {
      if (!(here.data instanceof Float64Array) || here.data.length !== value.length) return `${path} has no ${value.length} numbers`;
      const at = value.findIndex((number, i) => !Object.is(here.data[i], typeof number === "string" ? NAMED[number] : number));
      if (at >= 0) return `${path}[${at}] is ${here.data[at]}, not ${value[at]}`;
    } else {
      const fault = differ(here[key], value, `${path}.${key}`);
      if (fault) return fault;
    }
  }
  return "";
}

console.log(`\n1. Every value, against SciPy ${manifest.scipy} and mat-io ${manifest.matio}\n`);
const whole = {};
for (const [name, { how, variables }] of Object.entries(manifest.files)) {
  const { value, message } = await outcome(bytesOf(name));
  whole[name] = value;
  check(`${name} (${how}): ${Object.keys(variables).length} variables`, value ? [Object.getPrototypeOf(value) === null ? "" : "the result has a prototype", Object.keys(value).join() === Object.keys(variables).join() ? "" : `it has ${Object.keys(value)}`, ...Object.entries(variables).map(([key, want]) => (key in value ? differ(value[key], want, key) : `no ${key}`))] : message);
}
{
  for (const kind of ["scipy", "strings"]) {
    const [first, second] = [`${kind}_v6.mat`, `${kind}_v7.mat`].map((name) => JSON.stringify(manifest.files[name].variables));
    check(`${kind}: the same variables, packed and not packed`, first === second ? "" : "the two files are expected to differ");
  }
  const kinds = new Set();
  const walk = (value) => {
    if (value === null) kinds.add("missing");
    else if (typeof value === "string") kinds.add("text");
    else if (Array.isArray(value)) kinds.add("texts"), value.forEach(walk);
    else if (value.struct) kinds.add("struct"), Object.values(value.struct).forEach(walk);
    else {
      kinds.add(value.unsupported ? "unsupported" : Object.keys(value).find((key) => key !== "shape"));
      for (const inside of [value.cells, value.items].filter(Boolean)) inside.forEach(walk);
      if (value.fields) walk(value.fields);
    }
  };
  Object.values(manifest.files).forEach(({ variables }) => Object.values(variables).forEach(walk));
  check("the files hold every kind of value that readMAT gives", ["text", "missing", "texts", "struct", "unsupported", "data", "cells", "items", "class"].filter((kind) => !kinds.has(kind)));
}

// --------------------------------------------------- 2. PATworks' objects

console.log("\n2. PATworks' objects of class dataset, against GranuleViewsTest.m\n");
{
  const { ambient_moisture: a, moisture_controlled: c } = Object.fromEntries(Object.entries(whole["patworks_legacy_objects.mat"] ?? {}).map(([name, value]) => [/controlled/i.test(name) ? "moisture_controlled" : "ambient_moisture", value]));
  /** The labels of the rows, and the means of the three scans of each vial. */
  const views = ({ fields }) => {
    const [rows, cols] = fields.data.shape;
    const ids = fields.label.cells[0];
    const vials = [...new Set(ids.map((id) => id.trim().replace(/^RH[^_]*_/, "").replace(/\.\d+$/, "")))].sort();
    return { vials, means: vials.map((vial) => Array.from({ length: cols }, (_, k) => ids.reduce((sum, id, i) => sum + (id.includes(vial) ? fields.data.data[i * cols + k] : 0), 0) / 3)), rows };
  };
  const [ambient, controlled] = [a, c].map(views);
  const equal = (what, here, want) => (JSON.stringify(here) === JSON.stringify(want) ? "" : `${what}: ${JSON.stringify(here)}, not ${JSON.stringify(want)}`);
  check("vials, wavenumbers, mean spectra", [
    equal("class", [a.class, c.class], ["dataset", "dataset"]),
    equal("vials", ambient.vials, ["API02_RW1_v1", "API05_RW1_v2"]),
    equal("vials", controlled.vials, ambient.vials),
    equal("wavenumbers", [...a.fields.axisscale.cells[2].data], [30, 20, 10]),
    equal("ambient", ambient.means, [[2, 8, 14], [5, 11, 17]]),
    equal("controlled", controlled.means, ambient.means.map((row) => row.map((value) => value + 5))),
  ]);
}

// --------------------------------------------------------- 3. damaged files

console.log("\n3. Damaged files\n");
const word = (bytes, at) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(at, true);
for (const name of Object.keys(manifest.files)) {
  const bytes = bytesOf(name);
  // Where one variable ends and the next begins; those before each such place.
  const between = new Set();
  for (let at = 128; at < bytes.length; ) {
    at += 8 + word(bytes, at + 4);
    between.add(at);
  }
  const names = Object.keys(manifest.files[name].variables);
  const subsystem = /^(objects|strings|tables|made_up_tablets)_/.test(name) ? word(bytes, 116) : 0;
  const faults = [];
  let fewer = 0;
  for (let length = 0; length < bytes.length; length++) {
    const result = await outcome(bytes.slice(0, length));
    if (result.value) {
      const got = Object.keys(result.value);
      if (between.has(length) && length > subsystem && got.length && got.join() === names.slice(0, got.length).join()) fewer++;
      else faults.push(`cut after ${length} bytes it is read, with ${got}`);
    } else if (!typed(result)) faults.push(`cut after ${length} bytes: ${result.error?.stack}`);
  }
  check(`${name} cut at each of its ${bytes.length} bytes: a typed error, or between two variables (${fewer} times) those before`, faults);
}
{
  let seed = 12345;
  const random = (n) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * n);
  const codes = {};
  const faults = [];
  let slowest = 0;
  const names = Object.keys(manifest.files).filter((name) => !name.endsWith("_v7.mat"));
  for (let trial = 0; trial < 9000; trial++) {
    const name = names[trial % names.length];
    const bytes = bytesOf(name);
    // Mostly in the tags and sizes: small numbers, all ones, and any byte.
    for (let k = 1 + random(3); k > 0; k--) bytes[(trial % 2 ? 128 : 0) + random(bytes.length - 128)] = [random(256), random(18), 0, 255][random(4)];
    const started = performance.now();
    const result = await outcome(bytes);
    slowest = Math.max(slowest, performance.now() - started);
    codes[result.code] = (codes[result.code] ?? 0) + 1;
    if (!result.value && !typed(result)) faults.push(`trial ${trial}, ${name}: ${result.error?.stack}`);
  }
  check(`9000 files with one to three bytes changed: ${Object.entries(codes).map(([code, n]) => `${code} ${n}`).join(", ")}`, faults);
  check("each of them in less than 2 s", slowest < 2000 ? "" : `${slowest.toFixed(0)} ms`);
}

// ------------------------------------------------ 4. harm, and the limits

console.log("\n4. Files made to do harm, and the limits\n");
const file = (...variables) => join(header(), ...variables);
const one = matrix(DOUBLE, [1, 1], "x", doubles([1]));
const EMPTY = element(14, new Uint8Array(0));
const nested = (depth) => (depth ? matrix(CELL, [1, 1], "", nested(depth - 1)) : matrix(DOUBLE, [1, 1], "", doubles([7])));
const oneCell = (name, inside) => matrix(CELL, [1, 1], name, inside);
const noFields = (dims) => matrix(STRUCT, dims, "s", element(5, raw(new Int32Array([32]))), element(1, new Uint8Array(0)));

/** One of these files: what it must give, how fast, and in how much memory beside the file itself. */
async function harm(what, bytes, code, said = "", { ms = 2000, mb = 100 } = {}) {
  globalThis.gc?.();
  const before = process.memoryUsage().rss;
  const started = performance.now();
  const result = await outcome(bytes);
  const [took, more] = [performance.now() - started, (process.memoryUsage().rss - before) / 1e6];
  check(`${what}: ${code}`, [
    result.code === code && (code === "read" || typed(result)) ? "" : `${result.code} ${result.message}`,
    said instanceof Function ? said(result.value) : result.message.includes(said) ? "" : `it says: ${result.message}`,
    took < ms ? "" : `${took.toFixed(0)} ms`,
    more < mb + (2 * bytes.length) / 1e6 ? "" : `${more.toFixed(0)} MB`,
  ]);
}
check("a file made here is read", (await outcome(file(one))).value?.x.data[0] === 1 ? "" : (await outcome(file(one))).message);
await harm("3,000,000 structs without a field, in 200 bytes", file(noFields([3000000, 1])), "read", ({ s }) => (s.items.length === 0 && s.shape.join() === "3000000,1" ? "" : JSON.stringify(s)));
await harm("as many as a size can say", file(noFields([2147483647, 2147483647, 2147483647])), "read", ({ s }) => (s.items.length === 0 ? "" : "items"));
await harm("2,147,483,647 cells that are not there", file(matrix(CELL, [2147483647, 1], "c", EMPTY)), "INVALID_MAT", "the variable c ends before");
await harm("cells by a size of many factors", file(matrix(CELL, Array(32).fill(2147483647), "c", EMPTY)), "INVALID_MAT", "ends before");
await harm("structs that are not there", file(matrix(STRUCT, [1000000, 1000], "s", element(5, raw(new Int32Array([8]))), element(1, ascii("a\0\0\0\0\0\0\0")), EMPTY)), "INVALID_MAT", "ends before");
await harm("structs by a size of many factors", file(matrix(STRUCT, Array(32).fill(2147483647), "s", element(5, raw(new Int32Array([8]))), element(1, ascii("a\0\0\0\0\0\0\0")), EMPTY)), "INVALID_MAT", "ends before");
await harm("a name of a field that is cut off", file(matrix(STRUCT, [1, 1], "s", element(5, raw(new Int32Array([4]))), element(1, ascii("a\0\0\0bc")), EMPTY, EMPTY)), "INVALID_MAT", "names of fields");
await harm("200,000 fields of one name", file(matrix(STRUCT, [1, 1], "s", element(5, raw(new Int32Array([2]))), element(1, ascii("a\0".repeat(200000))), new Uint8Array(1.6e6).map((_, i) => (i % 8 ? 0 : 14)))), "read", ({ s }) => (Object.keys(s).length === 200000 && "_199999_a" in s ? "" : "other fields"), { mb: 700 });
await harm("a name that is taken when a field is counted", file(matrix(STRUCT, [1, 1], "s", element(5, raw(new Int32Array([8]))), element(1, ascii("a\0\0\0\0\0\0\0_1_a\0\0\0\0a\0\0\0\0\0\0\0")), EMPTY, EMPTY, EMPTY)), "read", ({ s }) => (Object.keys(s).join() === "a,_1_a,_2_a" ? "" : Object.keys(s).join()));
await harm("a short element of more than its four bytes", file(matrix(CHAR, [1, 5], "t", raw(new Uint32Array([(5 << 16) | 2, 0x64636261])), raw(new Uint32Array([0x65, 0])))), "INVALID_MAT", "an element that is none");
await harm("numbers that are not there", file(matrix(DOUBLE, [100000, 100000], "x", doubles([1]))), "INVALID_MAT", "holds 1 numbers where its size, 100000 x 100000, needs 10000000000");
await harm("letters that are not there", file(matrix(CHAR, [1000000, 1000], "t", element(4, raw(new Uint16Array([65]))))), "TOO_LARGE");
await harm("a size of more blanks than there is room for", file(matrix(CHAR, [1000000, 1000], "t", element(4, new Uint8Array(0)))), "TOO_LARGE");
await harm("a text with a size and no element for its letters", file(matrix(CHAR, [1, 2], "t")), "INVALID_MAT", "the variable t ends before");
await harm("rows of text without a letter", file(matrix(CHAR, [2147483647, 0], "t", element(4, new Uint8Array(0)))), "TOO_LARGE");
await harm("a negative size", file(matrix(DOUBLE, [-1, -1], "x", doubles([1]))), "INVALID_MAT", "no size that can be");
await harm("one dimension", file(matrix(DOUBLE, [1], "x", doubles([1]))), "INVALID_MAT", "no size that can be");
await harm("32 dimensions", file(matrix(DOUBLE, Array(32).fill(1), "x", doubles([1]))), "read", ({ x }) => (x.data[0] === 1 && x.shape.length === 32 ? "" : "another value"));
await harm("33 dimensions", file(matrix(DOUBLE, Array(33).fill(1), "x", doubles([1]))), "INVALID_MAT", "no size that can be");
await harm(`cells ${MAT_LIMITS.depth} deep`, file(oneCell("c", nested(MAT_LIMITS.depth - 1))), "read", ({ c }) => {
  let at = c;
  for (let k = 0; k < MAT_LIMITS.depth; k++) at = at.cells[0];
  return at.data[0] === 7 ? "" : "another value";
});
await harm(`cells ${MAT_LIMITS.depth + 1} deep`, file(oneCell("c", nested(MAT_LIMITS.depth))), "MAT_UNSUPPORTED", `more than ${MAT_LIMITS.depth} deep`);
await harm("names of fields with a width of nothing", file(matrix(STRUCT, [1, 1], "s", element(5, raw(new Int32Array([0]))), element(1, ascii("abcdefgh")), EMPTY)), "INVALID_MAT", "names of fields");
await harm("2,500,000 empty cells", file(matrix(CELL, [2500000, 1], "c", new Uint8Array(20e6).map((_, i) => (i % 8 ? 0 : 14)))), "TOO_LARGE", "256 MB", { mb: 700, ms: 20000 });
await harm("a packed element in a packed element", file(packed(packed(one))), "INVALID_MAT", "type 15 where a matrix belongs");
await harm("two matrices in one packed element", file(packed(join(one, one))), "INVALID_MAT", "more in it than one matrix");
await harm("zeros after the last variable", file(one, new Uint8Array(12)), "INVALID_MAT", "what follows the variable x");
await harm("a header without a variable", file(), "INVALID_MAT", "holds no variable");
await harm("a variable without a name", file(matrix(DOUBLE, [1, 1], "", doubles([1]))), "INVALID_MAT", "holds no variable");
await harm("a subsystem beyond the end", join(header(undefined, 5000n), one), "INVALID_MAT", "is not there");
await harm("a subsystem in the header", join(header(undefined, 12n), one), "INVALID_MAT", "is not there");
await harm("a subsystem in the middle of a variable", join(header(undefined, 136n), one), "INVALID_MAT", "is not where it says");
{
  const million = (n) => packed(matrix(UINT8, [n * 1e6, 1], "z", element(2, new Uint8Array(n * 1e6))));
  const [z31, z33, z100] = [31, 33, 100].map(million);
  await harm(`31 MB of zeros in ${Math.round(z31.length / 1e3)} kB, 248 MB of numbers`, file(z31), "read", ({ z }) => (z.data.length === 31e6 ? "" : "another length"), { mb: 700, ms: 20000 });
  await harm("33 MB of zeros, 264 MB of numbers", file(z33), "TOO_LARGE", "256 MB", { mb: 250, ms: 20000 });
  await harm(`100 MB of zeros in ${Math.round(z100.length / 1e3)} kB, 800 MB of numbers`, file(z100), "TOO_LARGE", "256 MB", { mb: 500, ms: 20000 });
  await harm("three times 11 MB of zeros: counted over the whole file", file(...Array(3).fill(million(11))), "TOO_LARGE", "256 MB", { mb: 700, ms: 20000 });
  await harm("257 MB that are only unpacked, never made into anything", file(packed(matrix(5, [1, 1], "z", element(2, new Uint8Array(257e6))))), "TOO_LARGE", "256 MB", { mb: 700, ms: 20000 });
}
// Strings: a file with the variables given, an x, and the part where MATLAB keeps what its objects hold.
const u32 = (...values) => element(6, raw(new Uint32Array(values)));
const words = (...values) => matrix(15, [1, values.length], "", element(13, raw(new BigUint64Array(values.map(BigInt)))));
const opaque = (name, ids = [0xdd000000, 2, 1, 1, 1, 1], { type = "string", system = "MCOS" } = {}) => element(14, join(u32(17, 0), element(1, ascii(name)), element(1, ascii(system)), element(1, ascii(type)), matrix(13, [ids.length, 1], "", u32(...ids))));
const NO_OBJECT = [0, 0, 0, 0, 0, 0];
/** The table of objects: one string, whose property "any" is the first value. */
function objectTable({ version = 4, names = ["any", "string"], count = names.length, classes = [0, 0, 0, 0, 0, 2, 0, 0], saved = [0, 0, 1, 1, 1, 0], objects = [...NO_OBJECT, 1, 0, 0, 1, 0, 1] } = {}) {
  const text = ascii(names.map((name) => `${name}\0`).join(""));
  const listed = join(text, new Uint8Array(-text.length & 7));
  const lists = [classes, saved, objects, [0, 0], [], [], [0, 0]];
  const places = lists.reduce((all, list) => [...all, all.at(-1) + 4 * list.length], [40 + listed.length]);
  return join(raw(new Uint32Array([version, count, ...places])), listed, ...lists.map((list) => raw(new Uint32Array(list))));
}
/** That part as a matrix. `values`: the matrices of the properties. */
function objectPart({ values = [words(1, 2, 1, 1, 2, 0x620061)], field = "MCOS", cells = undefined, first = undefined, wrapper = "FileWrapper__", held = undefined, order = "IM", structs = [1, 1], ...table } = {}) {
  const bytes = objectTable(table);
  const all = [first ?? matrix(UINT8, [bytes.length, 1], "", element(2, bytes)), EMPTY, ...values];
  const object = held ?? element(14, join(u32(17, 0), element(1, new Uint8Array(0)), element(1, ascii("MCOS")), element(1, ascii(wrapper)), matrix(CELL, [cells ?? all.length, 1], "", ...(cells === 0 ? [] : all))));
  const inside = join(new Uint8Array([0, 1, ...ascii(order), 0, 0, 0, 0]), matrix(STRUCT, structs, "", element(5, raw(new Int32Array([5]))), element(1, ascii(`${field}\0`)), object));
  return matrix(UINT8, [1, inside.length], "", element(2, inside));
}
const objectFile = (part, ...variables) => {
  const before = join(...variables, one);
  return join(header(undefined, BigInt(128 + before.length)), before, part);
};
const isText = (want) => ({ s, x }) => (s === want && x.data[0] === 1 ? "" : JSON.stringify(s));
const isUnsupported = ({ s, x }) => (s?.unsupported === "string" && x.data[0] === 1 ? "" : JSON.stringify(s));
await harm("a string made here", objectFile(objectPart(), opaque("s")), "read", isText("ab"));
await harm("a string that begins with a byte order mark keeps it", objectFile(objectPart({ values: [words(1, 2, 1, 1, 2, 0x61feff)] }), opaque("s")), "read", isText("\ufeffa"));
await harm("35 MB of other objects beside a string are not read", objectFile(objectPart({ values: [words(1, 2, 1, 1, 2, 0x620061), matrix(UINT8, [35e6, 1], "", element(2, new Uint8Array(35e6)))] }), opaque("s")), "read", isText("ab"));
await harm("a first variable that is none, in a file with strings", objectFile(objectPart(), element(5, new Uint8Array(8))), "INVALID_MAT", "the first variable has an element of type 5");
for (const [what, part, reference] of [
  ["a table of objects of version 3", { version: 3 }],
  ["one of version 5", { version: 5 }],
  ["a class called string in a package", { names: ["any", "string", "my"], classes: [0, 0, 0, 0, 3, 2, 0, 0] }],
  ["an object of another class", { names: ["any", "strings"] }],
  ["a property of another name", { names: ["all", "string"] }],
  ["a property that is no value", { saved: [0, 0, 1, 1, 2, 0] }],
  ["two properties", { saved: [0, 0, 2, 1, 1, 0, 1, 1, 0, 0] }],
  ["no saved property", { objects: [...NO_OBJECT, 1, 0, 0, 0, 1, 1] }],
  ["a value that is no list of 64-bit numbers", { values: [matrix(DOUBLE, [1, 5], "", doubles([1, 2, 1, 1, 0]))] }],
  ["a value without content", { values: [EMPTY] }],
  ["a value without numbers", { values: [matrix(15, [0, 0], "")] }],
  ["a value of signed numbers", { values: [matrix(15, [1, 5], "", element(12, raw(new BigInt64Array([1n, 2n, 1n, 1n, 0n]))))] }],
  ["texts of version 2", { values: [words(2, 2, 1, 1, 1, 97)] }],
  ["a part for Java alone", { field: "java" }],
  ["a part with nothing for objects", { held: EMPTY }],
  ["a part of another class", { wrapper: "FileWrapper2_" }],
  ["a part in reverse byte order", { order: "MI" }],
  ["two parts", { structs: [1, 2] }],
  ["a part of no cells", { cells: 0 }],
  ["a part without a table", { first: EMPTY }],
  ["an array of objects", {}, opaque("s", [0xdd000000, 2, 1, 2, 1, 1, 1])],
  ["another mark", {}, opaque("s", [0xdd000001, 2, 1, 1, 1, 1])],
  ["another system", {}, opaque("s", undefined, { system: "java" })],
]) await harm(`a string kept in a way that is not known (${what}): it says so, and the rest opens`, objectFile(objectPart(part), reference ?? opaque("s")), "read", isUnsupported);
await harm("a string without the part that holds its text", file(opaque("s"), one), "read", isUnsupported);
await harm("a part that is no MAT file", objectFile(matrix(UINT8, [1, 16], "", element(2, new Uint8Array(16))), opaque("s")), "read", isUnsupported);
await harm("a part that is no list of bytes", objectFile(matrix(DOUBLE, [1, 1], "", doubles([1])), opaque("s")), "read", isUnsupported);
for (const [what, part, said, reference] of [
  ["an object beyond the list", {}, "not in the list of objects", opaque("s", [0xdd000000, 2, 1, 1, 7, 1])],
  ["the object 0", {}, "not in the list of objects", opaque("s", [0xdd000000, 2, 1, 1, 0, 1])],
  ["a value that is not there", { saved: [0, 0, 1, 1, 1, 9] }, "whose text is not there"],
  ["a list of names that is cut off", { count: 9e8 }, "list of names that ends early"],
  ["a list of properties that is cut off", { saved: [0, 0, 4294967295, 0], objects: [], classes: [] }, "not in the list of objects"],
  ["2,147,483,647 cells that are not there", { cells: 2147483647 }, "ends before"],
  ["more texts than there are", { values: [words(1, 2, 1000, 1000, 1, 97)] }, "fewer texts than its size, 1000 x 1000"],
  ["a size of many factors", { values: [words(1, 32, ...Array(32).fill(2147483647))] }, "fewer texts than its size"],
  ["a text longer than its letters", { values: [words(1, 2, 1, 1, 5, 97)] }, "a string that ends early"],
  ["lengths that go beyond any number", { values: [words(1, 2, 1, 2, 0xfffffffffffffffen, 1, 97)] }, "a string that ends early"],
  ["one dimension", { values: [words(1, 1, 1, 1, 97)] }, "no size that can be"],
  ["33 dimensions", { values: [words(1, 33, ...Array(33).fill(1), 1, 97)] }, "no size that can be"],
  ["a size that is cut off", { values: [words(1, 3, 0, 5)] }, "fewer texts than its size"],
]) await harm(`a string with ${what}`, objectFile(objectPart(part), reference ?? opaque("s")), "INVALID_MAT", said);
{
  const many = 100000;
  const texts = words(1, 2, many, 1, ...Array(many).fill(0));
  await harm("one array of 100,000 texts, named once", objectFile(objectPart({ values: [texts] }), opaque("s")), "read", ({ s }) => (s.data.length === many && s.data.every((text) => text === "") ? "" : "other texts"));
  await harm("the same, named 20 times: 2,000,000 texts", objectFile(objectPart({ values: [texts] }), matrix(CELL, [20, 1], "s", ...Array(20).fill(opaque("")))), "TOO_LARGE", "256 MB", { mb: 400, ms: 20000 });
  const each = 30000;
  // As a column of strings in a struct array is saved: an object for each.
  const objects = objectPart({
    saved: [0, 0, ...Array.from({ length: each }, (_, k) => [1, 1, 1, k]).flat()],
    objects: [...NO_OBJECT, ...Array.from({ length: each }, (_, k) => [1, 0, 0, k + 1, 0, k + 1]).flat()],
    values: Array.from({ length: each }, (_, k) => words(1, 2, 1, 1, 1, 65 + (k % 26))),
  });
  await harm("30,000 strings of one text each", objectFile(objects, matrix(CELL, [each, 1], "s", ...Array.from({ length: each }, (_, k) => opaque("", [0xdd000000, 2, 1, 1, k + 1, 1])))), "read", ({ s }) => (s.cells.every((text, k) => text === String.fromCharCode(65 + (k % 26))) ? "" : "other texts"), { mb: 700, ms: 20000 });
}
const deepString = (depth) => (depth ? matrix(CELL, [1, 1], "", deepString(depth - 1)) : opaque(""));
await harm(`a string ${MAT_LIMITS.depth} deep`, objectFile(objectPart(), oneCell("s", deepString(MAT_LIMITS.depth - 1))), "read", ({ s }) => {
  let at = s;
  for (let k = 0; k < MAT_LIMITS.depth; k++) at = at.cells[0];
  return at === "ab" ? "" : "another value";
});
{
  const most = new Uint8Array(MAT_LIMITS.bytes + 1);
  most.set(file(one));
  await harm("a file of one byte more than 64 MB", most, "TOO_LARGE", "holds 64.0 MB; the limit is 64 MB");
  await harm("a file of 64 MB", most.subarray(0, MAT_LIMITS.bytes), "INVALID_MAT", "");
}

// -------------------------------------------------------------- 5. refusals

console.log("\n5. What is refused\n");
const AGAIN = 'save("name.mat", "X", "y", "-v7")';
for (const [name, said] of [["version4.mat", "version 4"], ["version4_sun.mat", "version 4"], ["bigendian.mat", "opposite order"], ["version73.mat", "version 7.3"]]) {
  const { code, message } = await outcome({ name, bytes: bytesOf(name) });
  check(`${name}: ${code}`, code === manifest.refused[name] && message.startsWith(`${name} `) && message.includes(said) && message.includes(AGAIN) ? "" : message);
}
check("each file of the folder has its place in this check", Object.keys(manifest.refused).length === 4 ? "" : Object.keys(manifest.refused));
const signature = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]);
for (const [what, input, code, said] of [
  ["HDF5 from its first byte", join(signature, new Uint8Array(200)), "MAT_UNSUPPORTED", "version 7.3"],
  ["version 2 in the header", join(header("made by another program", 0n, [0, 2, 73, 77]), one), "MAT_UNSUPPORTED", "version 7.3"],
  ["a version nobody knows", join(header(undefined, 0n, [0, 3, 73, 77]), one), "INVALID_MAT", "version that is not known"],
  ["an empty file", new Uint8Array(0), "INVALID_MAT", "it is empty"],
  ["a CSV file", ascii("Sample,1000,1002\nS1,0.1,0.2\n".repeat(20)), "INVALID_MAT", "does not begin as one"],
  ["a PNG picture", join(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), new Uint8Array(300)), "INVALID_MAT", "does not begin as one"],
  ["text", "MATLAB 5.0 MAT-file", "NO_BYTES", "ends in .mat"],
  ["{ name, bytes: text }", { name: "a.mat", bytes: "text" }, "NO_BYTES", "it was given text"],
  ["nothing", undefined, "NO_BYTES", "is the file attached"],
  ["null", null, "NO_BYTES", "null"],
  ["a list", [1, 2], "NO_BYTES", "a list"],
  ["a number", 5, "NO_BYTES", "type number"],
  ["{ name } alone", { name: "a.mat" }, "NO_BYTES", "undefined"],
  ["an empty name", { name: " ", bytes: file(one) }, "INVALID_OPTION", "non-empty"],
]) {
  const result = await outcome(input);
  check(`${what}: ${code}`, result.code === code && result.error instanceof pw.PatworksError && result.message.includes(said) ? "" : `${result.code} ${result.message}`);
}
{
  const { code, message } = await pw.datasets.readMAT(file(one), { variables: ["x"] }).catch((error) => error);
  check("an option of any name", code === "INVALID_OPTION" && message.includes("it takes none") ? "" : `${code} ${message}`);
  const buffer = readFileSync(`${dir}scipy_v6.mat`);
  const want = JSON.stringify(whole["scipy_v6.mat"]);
  const shifted = new Uint8Array(buffer.length + 3);
  shifted.set(buffer, 3);
  const shared = new Uint8Array(new SharedArrayBuffer(buffer.length));
  shared.set(buffer);
  for (const [what, input] of [["a Node Buffer", buffer], ["an ArrayBuffer", new Uint8Array(buffer).buffer], ["a DataView", new DataView(new Uint8Array(buffer).buffer)], ["bytes that begin at an odd place", shifted.subarray(3)], ["shared memory", shared], ["{ name, bytes }", { name: "a.mat", bytes: buffer }]]) {
    const { value, message: said } = await outcome(input);
    check(`${what} is read`, JSON.stringify(value) === want ? "" : said || "another result");
  }
  const mine = new Uint8Array(buffer);
  const waiting = read(mine);
  mine.fill(0);
  check("bytes that change after the call do not change the result", JSON.stringify(await waiting) === want ? "" : "they do");
}

// ----------------------------------------------- 6. when it loads, the page

console.log("\n6. When it loads, and the page\n");
check("the reader is not among the files of the start", ["mat.js", "example-studies.js"].filter((name) => atStart().has(name)));
const v6 = bytesOf("scipy_v6.mat");
check("without mat.js the refusal says so, and the names of the studies still answer", await without("mat.js", async (alone) => [
  /^LOAD_FAILED: The reader of MAT files did not load; is the device offline\?/.test(await saidBy(alone.datasets.readMAT(v6))) ? "" : await saidBy(alone.datasets.readMAT(v6)),
  /^STUDY_NOT_HOSTED/.test(await saidBy(alone.datasets.load("corn"))) ? "" : "load() does not answer",
]));
{
  const { DecompressionStream: here } = globalThis;
  delete globalThis.DecompressionStream;
  const [old, plain] = [await outcome(bytesOf("scipy_v7.mat")), await outcome(v6)];
  globalThis.DecompressionStream = here;
  check("a browser that cannot unpack: packed files are refused by name, the others read", [old.code === "MAT_UNSUPPORTED" && old.message.includes('"-v6"') ? "" : `${old.code} ${old.message}`, plain.value ? "" : plain.message]);
}
{
  const binary = /const BINARY_NAME = (\/.*\/i);/.exec(readFileSync(`${root}web/app.js`, "utf8"))?.[1] ?? "";
  const accept = /id="script-files-input"[^>]*accept="([^"]*)"/.exec(readFileSync(`${root}web/index.html`, "utf8"))?.[1].split(",") ?? [];
  const app = readFileSync(`${root}web/app.js`, "utf8");
  const endings = binary.match(/[a-z]{2,}/g) ?? [];
  const [above, over] = [/((?:\/\/.*\n)+)const BINARY_NAME/.exec(app)?.[1] ?? "", /\/\*\*(?:(?!\*\/)[^])*\*\/\nasync function readAttachment/.exec(app)?.[0] ?? ""];
  check("the comments beside them name every such file", [...endings.map((ending) => (above.includes(`(.${ending}`) ? "" : `.${ending} is not above BINARY_NAME`)), ...["SPC", "MRSpectra", "MATLAB"].map((kind) => (over.includes(kind) ? "" : `${kind} is not above readAttachment()`)), endings.length === 3 ? "" : `${endings}`]);
  const library = readFileSync(`${root}docs/library/data.md`, "utf8");
  const [cell, rows, string] = [(await read(matFile({ ids: { cells: ["S1", "S2"], shape: [2, 1] } }))).ids, (await read(matFile({ ids: ["S1", "S2"] }))).ids, whole["strings_v7.mat"].column];
  check("the ids of samples are where the Library says, for each way to keep them", [
    [cell.cells, rows, string.data].every((ids) => Array.isArray(ids) && ids.every((id) => typeof id === "string")) && !("data" in cell) ? "" : JSON.stringify([cell, rows, string]),
    library.includes("the ids of samples are a plain list if they are rows of letters, in .cells if they are a cell, and in .data if they are strings") ? "" : "it says otherwise",
  ]);
  check("the script cell takes .mat files, and gives them as bytes", [/\bmat\b/.test(binary) ? "" : `BINARY_NAME is ${binary}`, accept.includes(".mat") ? "" : `its input accepts ${accept}`]);
}

console.log(failures ? `\n${failures} check(s) FAILED.` : "\nMAT files are read as SciPy and mat-io read them, and nothing else gets through.");
process.exit(failures ? 1 : 0);
