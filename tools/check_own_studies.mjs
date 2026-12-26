#!/usr/bin/env node
// PATworks' own .mat files, which may not be added here, read from a copy:
//   - each of the eight is the file of the catalogue (web/example-studies.js,
//     web/data/beer.json), by its SHA-256;
//   - pw.datasets.readMAT() gives every array and text in them as SciPy reads
//     it, and every string as it was looked up in Python
//     (tools/make_own_studies_reference.py, from the same copy).
// Four of these files were written by MATLAB (barley, glucose, straw, tablets).
// Only names and "ok" are printed, never a value.
//
//   python3 -I tools/make_own_studies_reference.py /path/to/patworks /tmp/own.json
//   node tools/check_own_studies.mjs /path/to/patworks /tmp/own.json
//
// Exits non-zero on any failure. No WebAssembly is needed.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { STUDIES } from "../web/example-studies.js";

const [patworks, reference] = process.argv.slice(2);
if (!reference) {
  console.error("usage: node tools/check_own_studies.mjs <checkout of PATworks> <file of tools/make_own_studies_reference.py>");
  process.exit(2);
}
const root = fileURLToPath(new URL("..", import.meta.url));
const { files } = JSON.parse(readFileSync(reference, "utf8"));
const bytesOf = (name) => new Uint8Array(readFileSync(`${patworks}/+patworks/+datasets/data/studies/${name}.mat`));

let failures = 0;
const check = (what, faults) => {
  const list = [faults].flat().filter((fault) => fault !== "" && fault !== false && fault !== undefined);
  if (list.length) failures++;
  console.log(`  ${list.length ? "FAIL" : "ok  "} ${what}${list.slice(0, 8).map((fault) => `\n         ${fault}`).join("")}`);
};
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** An array or a list of texts as the reference has it: its size and a hash. */
function known(values, shape = [values.length]) {
  if (!ArrayBuffer.isView(values)) return { shape, sha256: sha256(values.map((text) => text ?? "\u0001").join("\0")) };
  const same = Float64Array.from(values, (value) => (Number.isNaN(value) ? NaN : value));
  return { shape, sha256: sha256(new Uint8Array(same.buffer)) };
}

/** Every array and text of a value of readMAT(), by its place. */
function walk(value, path, into) {
  if (value === null || typeof value === "string") into[path] = [known([value], [1]), known([value], [1, 1])];
  else if (Array.isArray(value)) into[path] = [known(value)];
  else if (value.unsupported) into[path] = [{ shape: [], sha256: `unsupported: ${value.unsupported}` }];
  else if (value.data) into[path] = [known(value.data, value.shape)];
  else if (value.cells) value.cells.forEach((item, k) => walk(item, `${path}{${k}}`, into));
  else if (Array.isArray(value.items)) value.items.forEach((item, k) => Object.entries(item).forEach(([name, inside]) => walk(inside, `${path}(${k}).${name}`, into)));
  else for (const [name, inside] of Object.entries(value)) walk(inside, `${path}.${name}`, into);
  return into;
}

console.log("\nPATworks' .mat files, against SciPy\n");
const beer = JSON.parse(readFileSync(`${root}web/data/beer.json`, "utf8"));
const catalogue = { beer: beer.sourceSha256, ...Object.fromEntries(Object.entries(STUDIES).filter(([, study]) => study.file.endsWith(".mat")).map(([name, study]) => [name, study.sha256])) };
check("the files are those of the catalogue", Object.keys(catalogue).sort().join() === Object.keys(files).sort().join() ? "" : Object.keys(files).join());
for (const [name, { sha256: hash, strings, values }] of Object.entries(files)) {
  const bytes = bytesOf(name);
  const faults = [];
  if (sha256(bytes) !== hash || hash !== catalogue[name]) faults.push(`its SHA-256 is ${sha256(bytes)}; the catalogue has ${catalogue[name]}`);
  const here = {};
  for (const [key, value] of Object.entries(await pw.datasets.readMAT({ name: `${name}.mat`, bytes }))) walk(value, key, here);
  for (const path of new Set([...Object.keys(values), ...Object.keys(here)])) {
    // (One text is a text here, whether it was a string or a row of letters.)
    if (!values[path] || !here[path]?.some((one) => JSON.stringify(one) === JSON.stringify(values[path]))) faults.push(`${path} differs${values[path] ? "" : ": SciPy has none"}`);
  }
  const count = Object.keys(values).length;
  check(`${name}.mat: ${count - strings} arrays and texts${strings ? `, and ${strings} string arrays of MATLAB` : ""}`, faults);
}

console.log(failures ? `\n${failures} check(s) FAILED.` : "\nYour own copies are read as they are.");
process.exit(failures ? 1 : 0);
