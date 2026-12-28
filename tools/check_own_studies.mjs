#!/usr/bin/env node
// PATworks' own .mat files, most of which may not be added here, read from a copy:
//   - each of the eight is the file of the catalogue (web/example-studies.js,
//     web/data/beer.json), by its SHA-256;
//   - pw.datasets.readMAT() gives every array and text in them as SciPy reads
//     it, and every string as it was looked up in Python
//     (tools/make_own_studies_reference.py, from the same copy);
//   - pw.datasets.load(name, { file }) of the tablets, barley, straw, corn
//     and glucose gives the rows, roles, columns and axis that the same script works out
//     from PATworks' load.m, and what its tests say of them
//     (SpectralDataTest.m, AxisAndBugFixesTest.m, PublicStudiesTest.m); a file
//     of another study is refused by its name;
//   - pw.datasets.loadStudy(name, { file }) gives every array of the same file
//     under its name here, and the sizes and values that PublicStudiesTest.m
//     has; the tensor of dorrit is taken by multiwayPCA(). Beer and iris, which
//     are on the page, come from its own files, and are held to these too;
//   - with the folder of the four files of the granules, which PATworks has not
//     either: pw.datasets.loadBjerringGranules() gives the vials and mean
//     spectra that the same script works out from loadBjerringGranules.m.
// Four of these files were written by MATLAB (barley, glucose, straw, tablets).
// Only names and "ok" are printed, never a value.
//
//   python3 -I tools/make_own_studies_reference.py /path/to/patworks /tmp/own.json
//   node tools/check_own_studies.mjs /path/to/patworks /tmp/own.json
// (and /path/to/granules at the end of both)
//
// Exits non-zero on any failure.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { STUDIES } from "../web/example-studies.js";

const [patworks, reference, folder] = process.argv.slice(2);
if (!reference) {
  console.error("usage: node tools/check_own_studies.mjs <checkout of PATworks> <file of tools/make_own_studies_reference.py> [<folder of the granules>]");
  process.exit(2);
}
const root = fileURLToPath(new URL("..", import.meta.url));
const { files, datasets, granules } = JSON.parse(readFileSync(reference, "utf8"));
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

/** The page's fetch, from the disk. */
const disk = { fetch: async (url) => new Response(readFileSync(url)) };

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
  Y: known(d.Y),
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
  check("tablets: the file of another study is refused by its name", code === "STUDY_FILE" && message.startsWith("barley.mat belongs to the barley study") ? "" : message);
  const { code: again, message: said } = await own("tablets", "beer").catch((error) => error);
  check("tablets: so is that of beer, which needs none", again === "STUDY_FILE" && said.startsWith("beer.mat belongs to the beer study") && said.includes('datasets.load("beer") takes no file') ? "" : said);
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
  // Rows with one SampleID and one spectrum: straw has two such rows, and its note names them.
  const [samples, row] = [cal.column("SampleID").values, (i) => cal.X.subarray(i * cal.cols, (i + 1) * cal.cols)];
  const stored = samples.flatMap((id, i) => { const j = samples.indexOf(id, i + 1); return j > 0 && same(row(i), row(j)) ? [[i, j]] : []; });
  const note = /rows (\d+) and (\d+), is one spectrum stored twice, with two different reference values/.exec(d.source.notes[1]);
  check(`${name}: which spectra are stored twice, as a note says`, JSON.stringify(stored.map(([i, j]) => [i + 1, j + 1])) === JSON.stringify(note ? [[Number(note[1]), Number(note[2])]] : []) && stored.every(([i, j]) => cal.y[i] !== cal.y[j]) ? "" : `${stored.length} pairs`);
}
{
  const d = await own("corn");
  check(`corn: ${d.rows} rows of ${d.cols} channels, their four reference values, SampleID and Instrument`, differing(parts(d, ["SampleID", "Instrument"], [], [d.axisName, d.axisUnit, ...d.responseNames, ...d.responseUnits, d.source.signalLabel]), datasets.corn));
  const [m5, mp5, mp6] = ["m5", "mp5", "mp6"].map((name) => d.where("Instrument", name));
  check("corn: what PATworks' tests say", [
    d.rows === 240 && d.cols === 700 && same(d.axis, range(1100, 2, 700)) ? "" : "the numbers of rows and channels, or the axis",
    [[m5, 0.0444948], [mp5, -0.0124404], [mp6, -0.0227014]].every(([rows, value]) => rows.rows === 80 && Math.abs(rows.X[0] - value) < 1e-10) ? "" : "the first value of an instrument",
    [m5, mp5, mp6].every((rows) => [10.448, 3.687, 8.746, 64.838].every((value, j) => Math.abs(rows.Y[j] - value) < 1e-10)) ? "" : "the reference values of the first sample",
    d.withGroups("SampleID").groupNames().length === 80 && same(m5.column("SampleID").values, mp6.column("SampleID").values) ? "" : "one sample is one group",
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
    inSets(1, 2) === 22 && inSets(1, 2, 3) === 26 && inSets(4, 5) === 11 && d.source.notes[0].includes("every batch of set 2 is also in set 1") ? "" : "the batches that sets share, as a note says",
    Math.abs(sum - 13644.2) < 1e-8 && Math.abs(Math.min(...d.y) - 0.1) < 1e-12 && Math.abs(Math.max(...d.y) - 47.8) < 1e-12 ? "" : "the sum and the range of the reference values",
    counted(d.column("NumReferences").values, 1, 2) === "670,58" && twice.length === 58 ? "" : "the averaged reference values",
    twice.filter(({ references: [a, b] }) => a !== b).length === 54 && twice.filter(({ sets: [a, b] }) => a !== b).length === 24 ? "" : "how many pairs differ",
    twice.every(({ id, sets: [a, b] }) => sets[d.ids.indexOf(id)] === Math.min(a, b)) ? "" : "a spectrum of two sets is not in the lower one",
    one && same(one.rows, [235, 254]) && Math.abs(d.row(one.id).reference - 23.85) < 1e-12 ? "" : "the mean of rows 235 and 254",
  ]);
}

console.log("\nAs arrays, against the same files and PATworks' tests\n");
/** The name that a field of a file has in loadStudy(). */
const HERE = Object.fromEntries(`X X, y y, XTest XTest, yTest yTest, XTest2 XTest2, XUnassayed XUnassayed, XAxis xAxis, XAxisUnits xAxisUnits, Blocks blocks, m5 m5, mp5 mp5, mp6 mp6,
  Calibrate1 calibrate1, Calibrate2 calibrate2, Validate1 validate1, Validate2 validate2, Test1 test1, Test2 test2, Responses responses, TestResponses testResponses,
  ResponseNames responseNames, ResponseUnits responseUnits, ReferenceUncertainty referenceUncertainty, NominalAssay nominalAssay, TransferStandards transferStandards, Primary primary,
  Secondary secondary, CalibrationRowsInX calibrationRowsInX, SampleIDs sampleIds, TestSampleIDs testSampleIds, OriginalRows originalRows, GrowthLocation growthLocation, BatchID batchId,
  VisibleRangeNm visibleRangeNm, NIRRangeNm nirRangeNm, DroppedNaNWavelengthsNm droppedNaNWavelengthsNm, Tensor tensor, SampleMode sampleMode, Axes axes, ModeNames modeNames,
  AxisUnits axisUnits, ClassValues classValues, ClassNames classNames, FeatureNames featureNames, FeatureUnits featureUnits`.split(/,\s+/).map((pair) => pair.split(" ")));
/** Every number and text of a value, in order. */
const values = (value) => (value === null || typeof value !== "object" ? [value] : Array.isArray(value) || ArrayBuffer.isView(value) ? [...value].flatMap(values) : values(value.data ?? value.cells));
/** What in a struct of a file is not in the object of loadStudy(). */
const lacking = (here, there, where = "") => Object.entries(there).flatMap(([field, value]) => {
  const [name, found] = [`${where}${HERE[field]}`, here[HERE[field]]];
  if (value && typeof value === "object" && !value.shape) return found ? lacking(found, value, `${name}.`) : [`no ${name}`];
  if (found === undefined || !same(values(found), values(value))) return [`${name} differs`];
  const large = value?.shape?.length > 0 && value.shape.filter((size) => size > 1).length > 1;
  return large === Boolean(found.shape) && (!large || same(found.shape, value.shape)) ? [] : [`${name} has another shape`];
});
const near = (list, want) => want.every((value, i) => Math.abs(list[i] - value) < 1e-10);
const WHAT = ["name", "task", "description", "splitDescription", "authors", "citation", "sourceURL", "terms", "sha256"];
const ALWAYS = ["X", "y", "XTest", "yTest", "xAxis", "classValues", "classNames"];
const said = { // sizes, and a few values, by PublicStudiesTest.m
  barley: (s) => [same(s.X.shape, [308, 700]) && same(s.XUnassayed.shape, [80, 700]), same(s.xAxis, range(1100, 2, 700)), ["Greenhouse", "Outdoor", "Field"].every((place) => s.growthLocation.includes(place))],
  corn: (s) => {
    const { m5, mp5, mp6 } = s.blocks;
    return [
      [s.X, m5, mp5, mp6].every(({ shape }) => same(shape, [80, 700])) && same(s.X.data, m5.data) && same(s.xAxis, range(1100, 2, 700)),
      near(m5.data, [0.0444948, 0.0443834, 0.0442581, 0.0442124, 0.0441836]) && near(mp5.data, [-0.0124404, -0.0125138, -0.0125496, -0.0125191, -0.0124683]) && near(mp6.data, [-0.0227014, -0.0228025, -0.0228795, -0.0229137, -0.0229022]),
      near([m5, mp5, mp6].map(({ data }) => data.at(-1)), [0.728245, 0.712129, 0.702071]),
      same(s.responses.shape, [80, 4]) && near(s.responses.data, [10.448, 3.687, 8.746, 64.838]) && near(s.responses.data.slice(-4), [10.977, 3.328, 8.428, 64.853]) && s.y.every((value, i) => value === s.responses.data[4 * i]),
      same(s.responseNames, ["moisture", "oil", "protein", "starch"]) && s.responseUnits.length === 4 && same(s.originalRows, range(1, 1, 80)) && same(s.sampleIds, [...range(1, 1, 80)].map(String)),
    ];
  },
  dorrit: (s) => {
    const at = (i, j, k) => s.tensor.data[((i - 1) * 116 + j - 1) * 18 + k - 1];
    const rows = [1, 4, 6, 7, 8, 9, ...range(11, 1, 17)];
    return [
      s.task === "multiway" && s.X === null && s.y === null && same(s.tensor.shape, [23, 116, 18]) && s.sampleMode === 1,
      same(s.modeNames, ["sample", "emission", "excitation"]) && same(s.axisUnits, ["sample code", "nm", "nm"]),
      same(s.axes[0], [10, 4, 13, 14, 15, 16, 6, 2, 3, 11, 8, 5, ...range(17, 1, 11)]) && same(s.axes[1], range(251, 2, 116)) && same(s.axes[2], range(230, 5, 18)),
      same(s.originalRows, rows) && same(s.sampleIds, rows.map(String)),
      near([at(1, 1, 1), at(1, 1, 5), at(8, 53, 10), at(23, 116, 18)], [3.119, 28.929, 246.583, 0.379]),
      same(s.responses.shape, [23, 4]) && same(s.responses.data.slice(0, 4), [0, 0, 0, 55]) && same(s.responses.data.slice(-4), [3.5, 2, 700, 80]),
    ];
  },
  glucose: (s) => [same(s.X.shape, [786, 2729]), same([...new Set(s.batchId)].sort(), [1, 2, 3, 4, 5]), [1, 2, 3, 4, 5].map((set) => s.batchId.filter((one) => one === set).length).join() === "333,171,122,129,31"],
  iris: (s) => {
    const row = (i) => s.X.data.slice(4 * (i - 1), 4 * i);
    return [s.task === "classification" && same(s.X.shape, [150, 4]) && same(s.xAxis, [1, 2, 3, 4]), same(row(1), [5.1, 3.5, 1.4, 0.2]) && same(row(35), [4.9, 3.1, 1.5, 0.2]) && same(row(38), [4.9, 3.6, 1.4, 0.1]) && same(row(150), [5.9, 3, 5.1, 1.8]), s.y.every((value, i) => value === 1 + Math.floor(i / 50)), same(s.classValues, [1, 2, 3]) && s.classNames.length === 3];
  },
  straw: (s) => [same(s.X.shape, [909, 1049]) && same(s.XUnassayed.shape, [203, 1049]), same(s.xAxis, range(400, 2, 1049)), s.droppedNaNWavelengthsNm === 2498],
  tablets: (s) => [
    same(s.X.shape, [195, 650]) && s.y.length === 195 && same(s.XTest.shape, [460, 650]) && s.yTest.length === 460 && same(s.XTest2.shape, [460, 650]) && same(s.transferStandards.primary.shape, [40, 650]) && same(s.transferStandards.secondary.shape, [40, 650]),
    same(s.xAxis, range(600, 2, 650)), s.referenceUncertainty === 1.3, same(s.responseNames, ["weight", "hardness", "assay"]),
    same(s.blocks.calibrate1.data, s.X.data.subarray(0, 155 * 650)) && same(s.transferStandards.primary.data, s.X.data.subarray(155 * 650)), // (as splitDescription has it)
  ],
};
/** The numbers of samples or spectra that the description of a study begins with. */
const counts = {
  barley: (s) => [s.X.shape[0], s.XUnassayed.shape[0]], beer: (s) => [s.X.shape[0] + s.XTest.shape[0]], corn: (s) => [s.X.shape[0]], dorrit: (s) => s.tensor.shape,
  glucose: (s) => [s.X.shape[0], new Set(s.sampleIds).size], iris: (s) => [s.X.shape[0]], straw: (s) => [s.X.shape[0], s.XUnassayed.shape[0]], tablets: (s) => [s.X.shape[0] + s.XTest.shape[0]],
};
const described = (name, s) => counts[name](s).map((count) => (new RegExp(`\\b${count}\\b`).test(s.description) ? "" : `"${s.description}" does not say ${count}`));
for (const name of Object.keys(said)) {
  const s = await pw.datasets.loadStudy(name, STUDIES[name].here ? disk : { file: bytesOf(name) });
  const { study } = await pw.datasets.readMAT(bytesOf(name));
  if (name === "iris") study.XAxis.data = study.XAxis.data.map((k) => k + 1); // (the file counts from 0; loadStudy.m does the same)
  const names = [...WHAT, ...Object.keys(study).map((field) => HERE[field])];
  check(`${name}${STUDIES[name].here ? ", from the page's own file" : ""}: ${Object.keys(study).length} fields of the file, and no other`, [
    ...lacking(s, study),
    ...Object.keys(s).filter((key) => !names.includes(key) && !(ALWAYS.includes(key) && s[key] === null)).map((key) => `${key} is not in the file`),
    ...[...WHAT, ...ALWAYS].filter((key) => s[key] === undefined || s[key] === "").map((key) => `no ${key}`),
  ]);
  check(`${name}: its description has the numbers of its arrays`, described(name, s));
  check(`${name}: what PATworks' tests say`, said[name](s).map((held, k) => (held ? "" : `number ${k + 1} of its list in this script`)));
  if (name === "dorrit") {
    await pw.load({ module: readFileSync(`${root}web/pkg/patworks_wasm_bg.wasm`) });
    const model = await pw.multiwayPCA({ numComponents: 3 }).fit(s.tensor);
    check("dorrit: multiwayPCA() takes its tensor, 23 samples of 116 x 18 channels", model.numSamples === 23 && same(model.featureShape, [116, 18]) ? "" : `${model.numSamples} x ${model.featureShape}`);
    model.dispose();
  }
}
{
  const s = await pw.datasets.loadStudy("beer", disk);
  const { study } = await pw.datasets.readMAT(bytesOf("beer"));
  check(`beer, from the page's own file: the ${Object.keys(study).length} fields of beer.mat, and no other`, [
    ...lacking(s, study),
    ...Object.keys(s).filter((key) => ![...WHAT, ...Object.keys(study).map((field) => HERE[field])].includes(key) && s[key] !== null).map((key) => `${key} is not in the file`),
    ...described("beer", s),
  ]);
}

if (folder) {
  console.log("\nThe granules, against loadBjerringGranules.m in Python\n");
  const attached = Object.fromEntries(readdirSync(folder).map((name) => [name, new Uint8Array(readFileSync(`${folder}/${name}`))]));
  const { scansPerVial, ...both } = await pw.datasets.loadBjerringGranules(attached);
  const share = (values) => JSON.stringify(Object.entries(Object.groupBy(values, (value) => value)).map(([value, those]) => [value, those.length]).sort());
  for (const [state, total] of [["ambient", 117483.49238], ["controlled", 115122.27725]]) {
    const d = both[state];
    check(`${state}: ${d.rows} vials of ${d.cols} channels, their reference values, ids, roles and humidity`, granules ? differing({ ...parts(d, ["HumidityCode"], [], []), ID: known(d.ids), labels: undefined }, granules[state]).concat(same(d.column("SampleID").values, d.ids) ? [] : ["SampleID"]) : `${reference} was made without the granules`);
    check(`${state}: the numbers of the study`, [
      d.rows === 216 && d.cols === 1899 && scansPerVial === 3 && same(d.axis, range(11544, -4, 1899)) ? "" : "the numbers of vials and channels, or the axis",
      share(d.roles) === '[["calibration",144],["test",72]]' && share(d.column("HumidityCode").values) === '[["RH11p0",54],["RH33p0",54],["RH43p0",54],["RH62p0",54]]' ? "" : "the roles or the humidities",
      same([...new Set(d.y)].sort((a, b) => a - b), [2, 5.25, 8.5, 10, 11.75, 15]) ? "" : "the six levels",
      Math.abs(d.X.reduce((sum, value) => sum + value, 0) - total) < 1e-5 ? "" : "the sum of the mean spectra",
    ]);
    const makes = Object.values(Object.groupBy(d.ids.map((id, i) => ({ make: id.replace(/_v\d+$/, ""), role: d.roles[i] })), ({ make }) => make));
    if (state === "controlled") {
      // The lines of the notes, as they stand there: both states in one dataset, with the makes as groups.
      const [stacking] = /pw\.datasets\.stack\(.*?\}\)\)\)/.exec(d.source.notes[0]) ?? [];
      const [grouping] = /data\.withSamples.*?\.withGroups\("Granules"\)/.exec(d.source.notes[1]) ?? [];
      const all = new Function("pw", "ambient", "controlled", `const data = ${stacking}; return ${grouping};`)(pw, both.ambient, both.controlled);
      const vials = Object.groupBy(all.column("SampleID").values, (vial) => vial);
      check("both states in one dataset, as the notes make it: every vial twice, 18 makes", all.rows === 432 && Object.keys(vials).length === 216 && Object.values(vials).every(({ length }) => length === 2) && all.groupNames().length === 18 ? "" : `${all.rows} rows, ${Object.keys(vials).length} vials, ${all.groupNames().length} makes`);
    }
    check(`${state}: 18 makes, each with 8 vials for calibration and 4 for test, as a note says`, makes.length === 18 && makes.every((vials) => share(vials.map(({ role }) => role)) === '[["calibration",8],["test",4]]') ? "" : "otherwise");
  }
}

console.log(failures ? `\n${failures} check(s) FAILED.` : "\nYour own copies are read as they are.");
process.exit(failures ? 1 : 0);
