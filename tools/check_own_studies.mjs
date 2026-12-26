#!/usr/bin/env node
// PATworks' own .mat files, which may not be added here, read from a copy:
//   - each of the eight is the file of the catalogue (web/example-studies.js,
//     web/data/beer.json), by its SHA-256;
//   - pw.datasets.readMAT() gives every array and text in them as SciPy reads
//     it, and every string as it was looked up in Python
//     (tools/make_own_studies_reference.py, from the same copy);
//   - pw.datasets.load(name, { file }) of the tablets, barley, straw and glucose
//     gives the rows, roles, columns and axis that the same script works out
//     from PATworks' load.m, and what its tests say of them
//     (SpectralDataTest.m, AxisAndBugFixesTest.m, PublicStudiesTest.m); a file
//     of another study is refused by its name.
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
const { files, datasets } = JSON.parse(readFileSync(reference, "utf8"));
const bytesOf = (name) => new Uint8Array(readFileSync(`${patworks}/+patworks/+datasets/data/studies/${name}.mat`));

let failures = 0;
const check = (what, faults) => {
  const list = [faults].flat().filter((fault) => fault !== "" && fault !== false && fault !== undefined);
  if (list.length) failures++;
  console.log(`  ${list.length ? "FAIL" : "ok  "} ${what}${list.slice(0, 8).map((fault) => `\n         ${fault}`).join("")}`);
};
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Numbers or texts as the reference has them: their size and a hash. */
function known(values, shape = [values.length]) {
  if (typeof values[0] !== "number") return { shape, sha256: sha256(values.map((text) => text ?? "\u0001").join("\0")) };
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

console.log("\nAs datasets, against load.m in Python and PATworks' tests\n");
const own = (name, file = name) => pw.datasets.load(name, { file: { name: `${file}.mat`, bytes: bytesOf(file) } });
/** The parts of a dataset under the names of the reference, each as its size and hash. */
const parts = (d, texts, numbers, labels, info) => ({
  X: known(d.X, [d.rows, d.cols]),
  Y: known(d.y),
  Axis: known(d.axis),
  Role: known(d.roles),
  ...Object.fromEntries([...texts, ...numbers].map((name) => [name, known(d.column(name).values)])),
  labels: known(labels),
  ...(info ? { Info: known(Float64Array.from(info)) } : {}),
});
const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
const range = (first, step, length) => Float64Array.from({ length }, (_, k) => first + step * k);
const differing = (here, want) => [...new Set([...Object.keys(here), ...Object.keys(want)])].filter((key) => JSON.stringify(here[key]) !== JSON.stringify(want[key])).map((key) => `${key} differs`);
{
  const d = await own("tablets");
  const unit = (name) => d.column(name).unit;
  check(`tablets: ${d.rows} rows of ${d.cols} channels, their reference values, SampleID, Role, Instrument, Weight and Hardness`, differing(parts(d, ["SampleID"], ["Instrument", "Weight", "Hardness"], [d.axisName, d.axisUnit, d.responseName, d.responseUnit, unit("Weight"), unit("Hardness"), d.source.signalLabel], [d.source.referenceUncertainty, d.source.nominalAssay]), datasets.tablets));
  const [cal, test, transfer] = ["calibration", "test", "transfer"].map((role) => d.role(role));
  const [first, second] = [1, 2].map((instrument) => test.where("Instrument", instrument));
  const pairs = transfer.where("Instrument", 1);
  const sampleIds = (rows) => rows.column("SampleID").values;
  check("tablets: what PATworks' tests say", [
    d.rows === 195 + 2 * 460 + 2 * 40 && cal.rows === 195 && second.rows === 460 && transfer.rows === 80 ? "" : "the numbers of rows",
    same(d.axis, range(600, 2, 650)) ? "" : "the axis is not 600:2:1898",
    d.source.referenceUncertainty === 1.3 && d.source.signalLabel === "Absorbance" ? "" : "Info",
    same(sampleIds(first), sampleIds(second)) ? "" : "the test tablets of the two instruments",
    same(pairs.X, cal.X.subarray(155 * 650)) && same(sampleIds(pairs), sampleIds(cal).slice(155)) ? "" : "transfer rows of instrument 1 are not rows 156 to 195 of the calibration",
  ]);
  const { code, message } = await own("tablets", "barley").catch((error) => error);
  check("tablets: the file of another study is refused by its name", code === "STUDY_FILE" && message.startsWith("barley.mat holds the barley study") ? "" : message);
}

const labels = (d) => [d.axisName, d.axisUnit, d.responseName, d.responseUnit, d.source.signalLabel];
for (const [name, assayed, others, axis, repeated] of [["barley", 308, 80, range(1100, 2, 700), 10], ["straw", 909, 203, range(400, 2, 1049), 3]]) {
  const d = await own(name);
  const columns = name === "barley" ? ["SampleID", "GrowthLocation"] : ["SampleID"];
  check(`${name}: ${d.rows} rows of ${d.cols} channels, their reference values, ${columns.join(", ")} and Role`, differing(parts(d, columns, [], labels(d)), datasets[name]));
  const [cal, rest] = ["calibration", "unassayed"].map((role) => d.role(role));
  check(`${name}: what PATworks' tests and catalogue say`, [
    cal.rows === assayed && rest.rows === others && d.rows === assayed + others ? "" : "the numbers of rows",
    same(d.axis, axis) ? "" : "the axis",
    cal.y.every(Number.isFinite) && rest.y.every(Number.isNaN) ? "" : "which rows have a reference value",
    name !== "barley" || ["Greenhouse", "Outdoor", "Field"].every((place) => cal.where("GrowthLocation", place).rows > 0) ? "" : "GrowthLocation",
    assayed - cal.withGroups("SampleID").groupNames().length === repeated ? "" : `not ${repeated} samples measured twice, as a note says`,
  ]);
}
{
  const d = await own("glucose");
  const twice = d.source.averagedReferences;
  check(`glucose: ${d.rows} rows of ${d.cols} channels, their reference values, SampleID, Batch, Set and NumReferences, and what was averaged`, differing({
    ...parts(d, ["SampleID", "Batch"], ["Set", "NumReferences"], labels(d)),
    AveragedIDs: known(twice.map(({ id }) => id)),
    AveragedReferences: known(twice.flatMap(({ rows, references, sets }) => [...rows, ...references, ...sets]), [twice.length, 6]),
  }, datasets.glucose));
  const sets = d.column("Set").values;
  const inSets = (...some) => new Set(d.groups.filter((_, i) => some.includes(sets[i]))).size;
  const counted = (values, ...some) => some.map((one) => values.filter((value) => value === one).length).join();
  const sum = d.y.reduce((total, value) => total + value, 0);
  const one = twice.find(({ rows }) => rows[0] === 235);
  check("glucose: what PATworks' tests say", [
    d.rows === 728 && d.cols === 2729 && same(d.axis, range(357, 1, 2729)) ? "" : "the numbers of rows and channels, or the axis",
    d.groupNames().length === 37 && d.groups.every((batch, i) => batch === d.ids[i].toLowerCase().slice(0, 7)) ? "" : "the batches",
    counted(d.groups, "bio8125", "bio8164", "bio8287") === "16,7,35" ? "" : "the sizes of three batches",
    counted(sets, 1, 2, 3, 4, 5) === "306,141,122,128,31" && [1, 2, 3, 4, 5].map((set) => inSets(set)).join() === "22,21,4,9,2" ? "" : "the sets",
    inSets(1, 2) === 22 && inSets(1, 2, 3) === 26 && inSets(4, 5) === 11 ? "" : "the batches that sets share, as a note says",
    Math.abs(sum - 13644.2) < 1e-8 && Math.abs(Math.min(...d.y) - 0.1) < 1e-12 && Math.abs(Math.max(...d.y) - 47.8) < 1e-12 ? "" : "the sum and the range of the reference values",
    counted(d.column("NumReferences").values, 1, 2) === "670,58" && twice.length === 58 ? "" : "the averaged reference values",
    twice.filter(({ references: [a, b] }) => a !== b).length === 54 && twice.filter(({ sets: [a, b] }) => a !== b).length === 24 ? "" : "how many pairs differ",
    twice.every(({ id, sets: [a, b] }) => sets[d.ids.indexOf(id)] === Math.min(a, b)) ? "" : "a spectrum of two sets is not in the lower one",
    one && same(one.rows, [235, 254]) && Math.abs(d.row(one.id).reference - 23.85) < 1e-12 ? "" : "the mean of rows 235 and 254",
  ]);
}

console.log(failures ? `\n${failures} check(s) FAILED.` : "\nYour own copies are read as they are.");
process.exit(failures ? 1 : 0);
