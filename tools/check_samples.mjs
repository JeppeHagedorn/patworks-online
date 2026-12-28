#!/usr/bin/env node
// Information about the samples: the table of columns a dataset carries
// beside its spectra (web/sample-table.js, dataset.samples), through the
// public API (web/patworks.js) on the built WebAssembly modules.
//
// 1. PATworks' own expected values (samples_patworks.json, written by
//    tools/extract_samples_fixtures.py from SpectralDataOperationsTest.m);
// 2. how the readers tell numbers, codes, text and times apart, and which
//    columns they keep;
// 3. every row keeps its own entries: one column tells the row's id, on
//    rows shuffled by a fixed seed, and is compared with the ids after every
//    function that gives a dataset back, and in every dataset a workflow
//    function is called with;
// 4. a dataset without such a table is as it was: its fields, its JSON, its
//    CSV file;
// 5. joining, choosing, ordering and averaging rows, and a plan of what to
//    leave out (web/curation-plan.js), against PATworks' own values and
//    against NumPy (samples_reference.json, tools/make_samples_reference.py);
// 6. what the page's list of columns (web/columns-card.js) takes a file for is
//    what the readers take it for, for tables drawn at random.
//
// Every comparison is exact, but for the averages: 1e-12 of the value, the
// tolerance of PATworks' test.
//
//   node tools/check_samples.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { optionsFor, resolved } from "../web/columns-card.js";
import { columnsToChoose, nameAndUnit } from "../web/csv.js";
import * as pw from "../web/patworks.js";
import { laterParts } from "./later_parts.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
const patworks = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/samples_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/samples_reference.json", "utf8"));
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));

let failures = 0;
let checks = 0;
const check = (what, ok, detail = "") => {
  checks++;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
// NaN and null told apart, so that a missing number is not a missing text.
const said = (value) => JSON.stringify(value, (key, v) => (Number.isNaN(v) ? "NaN" : v === undefined ? "undefined" : v));
const same = (what, got, want) => check(what, said(got) === said(want), `got  ${said(got)}\n         want ${said(want)}`);
const caught = (run) => {
  try {
    run();
    return { code: "no error" };
  } catch (error) {
    return error;
  }
};
/** `run` refuses with `code`, as a PatworksError, and its words hold each of `words`. */
const refused = (what, run, code, ...words) => {
  const error = caught(run);
  check(what, error.code === code && error instanceof pw.PatworksError && words.every((word) => error.message.includes(word)), `${error.code}: ${error.message}`);
};
/** The same of a call that gives a promise. */
const refusedLater = async (what, run, code, ...words) => {
  const error = await run().then(() => ({ code: "no error" }), (e) => e);
  refused(what, () => { throw error; }, code, ...words);
};
const columnsOf = (dataset) => dataset.samples?.columns.map(({ name, type, values }) => ({ name, type, values })) ?? null;

console.log("\nPATworks' own values\n");
{
  const { axis, parts, expected, sources } = patworks.stacking;
  const made = parts.map(({ ids, X, columns }) => new pw.Dataset({ name: "part", axis: Float64Array.from(axis), axisName: "Wavelength", axisUnit: "nm", responseName: "", responseUnit: "", X: Float64Array.from(X.flat()), y: new Float64Array(ids.length).fill(NaN), ids, roles: ids.map(() => "calibration"), sourceRows: ids.map((_, i) => i), source: {}, samples: columns }));
  const stacked = pw.datasets.stack(made);
  const want = expected.columns.map((column) => ({ ...column, values: column.values.map((v) => (v === null && column.type === "number" ? NaN : v)) }));
  same(`stack: columns by name, gaps where a dataset has none (${sources[1].test})`, [stacked.ids, columnsOf(stacked)], [expected.ids, want]);
}

/** A dataset of spectra written out here: [[...], ...] on the axis 1000, 1010, ... */
const made = (X, more = {}) => new pw.Dataset({ name: "made", axis: Float64Array.from(X[0], (_, j) => 1000 + 10 * j), axisName: "Wavelength", axisUnit: "nm", responseName: "API", responseUnit: "mg", X: Float64Array.from(X.flat(), (v) => v ?? NaN), y: new Float64Array(X.length).fill(NaN), ids: X.map((_, i) => `S${i + 1}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), source: {}, ...more });
const gaps = (columns) => columns.map((column) => ({ ...column, values: column.values.map((v) => (v === null && column.type === "number" ? NaN : v)) }));
/** Numbers within 1e-12 of their value, missing ones in the same places. */
const close = (got, want) => got.length === want.length && Array.from(got).every((v, i) => (want[i] === null ? Number.isNaN(v) : Math.abs(v - want[i]) <= 1e-12 * Math.max(1, Math.abs(want[i]))));
{
  const { ids, batch, cases, refused: wrong, sources } = patworks.join;
  const d = made(ids.map((_, i) => [i, 2 * i + 1])).withSamples([{ name: "Batch", values: batch }]);
  for (const { key, table, expected } of cases) {
    const joined = d.join({ columns: table }, { key });
    same(`join by ${key} (${sources[1].test})`, [columnsOf(joined).slice(1), columnsOf(joined)[0], joined.ids, Array.from(joined.X)], [gaps(expected), columnsOf(d)[0], ids, Array.from(d.X)]);
  }
  for (const { key, table, code } of wrong) refused(`join refuses: ${code}`, () => d.join({ columns: table }, { key }), code);
}
{
  const { X, y, columns, mean, median, bySite, sources } = patworks.average;
  const d = made(X, { y: Float64Array.from(y, (v) => v ?? NaN), samples: columns });
  const gives = (what, got, want) => {
    same(`${what} (${sources[1].test})`, [got.ids, got.column("NumReplicates").values, ...(want.Batch ? [got.column("Batch").values] : [])], [want.ids, want.NumReplicates, ...(want.Batch ? [want.Batch] : [])]);
    check("... the spectra and the reference values", close(got.X, want.X.flat()) && (!want.y || close(got.y, want.y)), said([got.X, got.y]));
  };
  gives("average()", d.average(), mean);
  gives("average(), the median", d.average({ statistic: "median" }), median);
  gives("average() of averages sums NumReplicates", d.average().average({ by: "Site" }), bySite);
  refused("average() by a column that is not there", () => d.average({ by: "Nope" }), "NO_COLUMN");
}
{
  const { X, axis, axisName, axisUnit, cases, outside, target, stacked, otherUnit, sources } = patworks.resample;
  const spectra = (rows, places, more = {}) => new pw.Dataset({ ...made(rows), axis: Float64Array.from(places), axisName, axisUnit, ...more });
  const d = spectra(X, axis);
  const near = (got, want, tolerance) => Math.max(...want.flat().map((v, i) => Math.abs(got[i] - v))) <= tolerance;
  for (const { to, method, falling, expected, tolerance } of cases) {
    const from = falling ? spectra(X.map((row) => row.toReversed()), axis.toReversed()) : d;
    const got = from.resample(to, method && { method });
    check(`resample(${said(to)})${method ? `, ${method}` : ""}${falling ? " from a falling axis" : ""} (${sources[0].test})`, near(got.X, expected, tolerance) && said([...got.axis]) === said(to) && got.axisName === axisName && got.axisUnit === axisUnit, said([got.X, got.axis]));
  }
  const id = (what, run, code, name, ...words) => {
    refused(what, run, code, ...words);
    same("... with PATworks' identifier", caught(run).details?.id, `patworks:data:${name}`);
  };
  id("resample(): places outside the axis", () => d.resample(outside), "AXIS_MISMATCH", "Extrapolation", "1 of the 2 new axis values", "100 to 400 nm", "window()");
  const onto = spectra(target.X, target.axis, { ids: ["target"] });
  const both = pw.datasets.stack([onto, d.resample(onto)]);
  check(`resample(a dataset), and stacked behind it (${sources[1].test})`, near(both.X, stacked, 1e-12) && both.rows === 3);
  id("... whose axis has another unit", () => d.resample(spectra(target.X, target.axis, { axisUnit: otherUnit })), "AXIS_MISMATCH", "AxisMismatch", "nm and cm^-1");
  same("... or none, which agrees with any: the unit of these data stays", d.resample(spectra(target.X, target.axis, { axisUnit: "" })).axisUnit, axisUnit);
  id("resample() of one variable", () => spectra([[1], [2]], [100]).resample([100, 101]), "INVALID_OPTION", "Axis", "at least two variables");

  // What PATworks' code says beside its tests.
  const edge = d.resample([100 - 2e-7, 400 + 2e-7]);
  same("a place outside by less than a billionth of the range has the value of the end, at the place asked for", [[...edge.X], [...edge.axis]], [[0, 30, 1, 7], [100 - 2e-7, 400 + 2e-7]]);
  id("... by more is outside", () => d.resample([100 - 4e-7, 400]), "AXIS_MISMATCH", "Extrapolation");
  same("an axis in no order is put in one", [...spectra(X.map(([a, b, c, e]) => [c, e, a, b]), [300, 400, 100, 200]).resample([150, 250, 400]).X], [...d.resample([150, 250, 400]).X]);
  id("... with a value twice", () => spectra(X, [100, 200, 200, 300]).resample([150, 250]), "INVALID_OPTION", "Axis", "repeated");
  for (const [what, to] of Object.entries({ "one place": [150], "no number": [150, NaN], "a place twice": [150, 150], "up and down": [150, 250, 200], "a text": "150", nothing: undefined })) id(`the new axis: ${what}`, () => d.resample(to), "INVALID_OPTION", "Axis", "only rise or only fall");
  refused("another method", () => d.resample([150, 250], { method: "nearest" }), "INVALID_OPTION", "spline");
  refused("another option", () => d.resample([150, 250], { extrapolate: true }), "INVALID_OPTION", "extrapolate");
  refused("spectra with gaps, by their row", () => spectra([[1, 2, 3, 4], [1, NaN, 3, 4]], axis, { ids: ["whole", "torn"] }).resample([150, 250]), "NON_FINITE", "torn", "Fill the gaps");

  // On beer: the numbers of interpolateAxis(), which check_transfer.mjs holds to SciPy; all that is known of the rows stays.
  const known = beer.role("calibration").withSamples([{ name: "Lot", values: Array.from({ length: 40 }, (_, i) => `L${i >> 2}`) }]).withGroups("Lot");
  const two = new pw.Dataset({ ...Object.fromEntries(Object.entries(known).filter(([key]) => !["y", "responseName", "responseUnit"].includes(key))), Y: Float64Array.from({ length: 80 }, (_, k) => k), responseNames: ["A", "B"] });
  const places = Float64Array.from({ length: 300 }, (_, j) => 1103 + 3.7 * j);
  for (const [name, cubic] of [["linear", "linear"], ["pchip", "pchip"], ["spline", "cubic"]]) {
    const [got, want] = [two.resample(places, { method: name }), pw.interpolateAxis(two, { commonXAxis: places, method: cubic })];
    same(`${name} on beer: interpolateAxis()'s bits, with ids, groups, columns and both responses`, [[...got.X], got.ids, got.groups, columnsOf(got), [...got.Y], got.responseNames, got.roles], [[...want.X], two.ids, two.groups, columnsOf(two), [...two.Y], two.responseNames, two.roles]);
  }
}

console.log("\nHow a column is read\n");
const table = (header, ...rows) => [`id,${header},1100,1101`, ...rows.map((row, i) => `s${i + 1},${row},0.${i + 1},0.${i + 2}`)].join("\n");
/** The one side column of a file, read with { samples: true } from a file whose response is named. */
const read = (header, cells, delimiter = ",") => {
  const lines = [["id", "y", header, "1100", "1101"], ...cells.map((cell, i) => [`s${i + 1}`, String(i), cell, String(i), String(i + 1)])];
  const quoted = (cell) => (cell.includes(delimiter) ? `"${cell}"` : cell);
  return pw.datasets.fromCSV(lines.map((line) => line.map(quoted).join(delimiter)).join("\n"), { response: "y", samples: true }).samples.columns[0];
};
const ms = (...parts) => Date.UTC(...parts);
for (const [what, cells, type, values, more] of [
  ["numbers, with empty, NA, NaN and N/A missing", ["1", "2.5", "", "NA", "nan", "n/a", "-3e2"], "number", [1, 2.5, NaN, NaN, NaN, NaN, -300]],
  ["a leading zero is a code: text", ["007", "12", ""], "text", ["007", "12", null]],
  ["0 and 0.5 are numbers", ["0", "0.5"], "number", [0, 0.5]],
  ["more than 15 digits is a code: text", ["1234567890123456", "1"], "text", ["1234567890123456", "1"]],
  ["15 digits are a number, and so are many decimals", ["123456789012345", "0.12345678901234567"], "number", [123456789012345, 0.12345678901234567]],
  ["a number among text is text", ["1", "two"], "text", ["1", "two"]],
  ["no entry at all: number", ["", "NA"], "number", [NaN, NaN]],
  ["dates and times without a zone", ["2026-01-31 14:05", "2026-02-01", "", "2026-02-01T00:00:01.5"], "time", [ms(2026, 0, 31, 14, 5), ms(2026, 1, 1), NaN, ms(2026, 1, 1, 0, 0, 1, 500)], { zone: "none", text: ["2026-01-31 14:05", "2026-02-01", "", "2026-02-01T00:00:01.5"] }],
  ["times with a zone", ["2026-01-31T14:05Z", "2026-01-31 15:05+01:00"], "time", [ms(2026, 0, 31, 14, 5), ms(2026, 0, 31, 14, 5)], { zone: "given", text: ["2026-01-31T14:05Z", "2026-01-31 15:05+01:00"] }],
  ["with and without a zone: text", ["2026-01-31T14:05Z", "2026-01-31 15:05"], "text", ["2026-01-31T14:05Z", "2026-01-31 15:05"]],
  ["31/01/2026: text", ["31/01/2026", "01/02/2026"], "text", ["31/01/2026", "01/02/2026"]],
  ["30 February: text", ["2026-02-30", "2026-02-01"], "text", ["2026-02-30", "2026-02-01"]],
]) {
  const column = read("Info", cells);
  same(what, { type: column.type, values: column.values, ...(column.zone ? { zone: column.zone, text: column.text } : {}) }, { type, values, ...more });
}
{
  const accent = read("Info", ["Cafe\u0301", "x"]);
  same("text is trimmed and in one Unicode form", accent.values, ["Caf\u00e9", "x"]);
  const units = read("Temperature (°C)", ["20", "21"]);
  same("the unit comes from the header, the name stays whole", [units.name, units.unit], ["Temperature (°C)", "°C"]);
  const semicolon = (spectra, info) => pw.datasets.fromCSV(`id;y;T;1100;1101\n${info.map((cell, i) => `s${i};${i};${cell};${spectra[0]};${spectra[1]}`).join("\n")}`, { response: "y", samples: true }).samples.columns[0];
  same("the file's decimal mark: 1,5 beside 0,1", [semicolon(["0,1", "0,2"], ["1,5", "2,5"]).values], [[1.5, 2.5]]);
  same("1,234 beside 0.1 is not a number", [semicolon(["0.1", "0.2"], ["1,234", "2,345"]).type], ["text"]);
  same("whole numbers as spectra: the column decides its own mark", [semicolon(["1", "2"], ["1,5", "2,5"]).values, semicolon(["1", "2"], ["1.5", "2.5"]).values, semicolon(["1", "2"], ["1,5", "2.5"]).type], [[1.5, 2.5], [1.5, 2.5], "text"]);
  const mixed = pw.datasets.fromCSV(table("y,When", "1,2026-01-31T14:05Z", "2,2026-01-31 14:05"), { response: "y", samples: true });
  const lots = (more, cells = "1.1,1.10,1.2") => pw.datasets.fromTable(`SampleID,Lot,1,2\n${cells.split(",").map((cell, i) => `r${i},${cell},1,2`).join("\n")}\n`, more);
  check("two entries that are one number are said, for they may be lots", lots().source.notes?.length === 1 && /Lot is read as numbers, so "1\.1" and "1\.10" are one entry for where\(\) and sortBy\(\), but two as groups and for average\(\)/.test(lots().source.notes[0]), said(lots().source.notes));
  same("... not where nothing is lost: equal entries, or the labels kept as the groups", [lots({}, "1.1,1.1,1.2").source.notes, lots({ group: "Lot" }).source.notes, lots({ group: "Lot" }).average({ by: "Lot" }).ids], [undefined, undefined, ["1.1", "1.10", "1.2"]]);
  check("a mixture of zones is said in source.notes", mixed.source.notes?.length === 1 && /When is text: some entries have a time zone/.test(mixed.source.notes[0]), said(mixed.source.notes));
}

console.log("\nWhich columns the readers keep\n");
{
  const text = table("role,Moisture (%),Protein,Batch,Class,Operator,Remark", "cal,1,5,b1,x,Ann,", "test,2,6,b2,y,Bob,late");
  const all = pw.datasets.fromCSV(text, { response: "Moisture", samples: true });
  same("fromCSV, samples: true: all but id, role, response, groups and classes", [all.samples.names, all.responseName, all.groupName, all.className], [["Protein", "Operator", "Remark"], "Moisture", "Batch", "Class"]);
  const plain = pw.datasets.fromCSV(text, { response: "Moisture" });
  check("without the option: no table, and no field for one", plain.samples === null && !Object.keys(plain).includes("samples"));
  const some = pw.datasets.fromCSV(text, { samples: ["Operator", "Protein", "Remark"] });
  same("listed columns are no candidates: the response is clear; the file's order", [some.samples.names, some.responseName], [["Protein", "Operator", "Remark"], "Moisture"]);
  refused("with { samples: true } the response must still be clear", () => pw.datasets.fromCSV(text, { samples: true }), "AMBIGUOUS_RESPONSE", "Protein");
  const batches = table("y,Batch,Run", "1,b1,r1", "2,b2,r1");
  refused("two columns of batches are refused", () => pw.datasets.fromCSV(batches, { samples: true }), "AMBIGUOUS_GROUP");
  same("... unless one is listed", [pw.datasets.fromCSV(batches, { samples: ["Run"] })].map((d) => [d.groupName, d.samples.names]), [["Batch", ["Run"]]]);
  same("a class column with a gap is kept, since it gives no classes", [pw.datasets.fromCSV(table("y,Class", "1,a", "2,"), { response: "y", samples: true })].map((d) => [d.classes, d.samples.columns[0].values]), [[null, ["a", null]]]);
  refused("a header that is not there", () => pw.datasets.fromCSV(text, { response: "Moisture", samples: ["Operater"] }), "UNKNOWN_COLUMN", "Operater");
  refused("a wavelength is no sample column", () => pw.datasets.fromCSV(text, { response: "Moisture", samples: ["1100"] }), "UNKNOWN_COLUMN");
  refused("the only role column", () => pw.datasets.fromCSV(text, { response: "Moisture", samples: ["role"] }), "INVALID_OPTION", "role of every row");
  refused("the only id column", () => pw.datasets.fromCSV(text, { response: "Moisture", samples: ["id"] }), "INVALID_OPTION", "id of every row");
  refused("one column as the response and as information", () => pw.datasets.fromCSV(text, { response: "Moisture", samples: ["Moisture (%)"] }), "INVALID_OPTION", "both in samples and as the response");
  refused("one column as the groups and as information", () => pw.datasets.fromCSV(text, { response: "Moisture", group: "Batch", samples: ["Batch"] }), "INVALID_OPTION", "both in samples and as the group");
  refused("one column kept and ignored", () => pw.datasets.fromCSV(text, { response: "Moisture", ignore: ["Remark"], samples: ["Remark"] }), "UNKNOWN_COLUMN", "both in samples and in ignore");
  refused("samples of another type", () => pw.datasets.fromCSV(text, { response: "Moisture", samples: "Remark" }), "INVALID_OPTION", "true or a list");
  refused("two columns of one name", () => pw.datasets.fromCSV(table("y,Info,Info", "1,a,b", "2,c,d"), { response: "y", samples: true }), "INVALID_CSV", "Info");
  refused("one spectrum per column has none", () => pw.datasets.fromCSV("nm,a,b\n1,2,3\n2,3,4", { layout: "columns", samples: true }), "INVALID_OPTION");

  const tidy = "SampleID,role,Batch,Site,1100,1101,y\na,left,1,north,1,2,3\nb,right,2,,2,3,4\n";
  const fromTable = pw.datasets.fromTable(tidy, { response: "y", group: "Batch" });
  same("fromTable keeps every other column; one called role gets another name, and says so", [columnsOf(fromTable), fromTable.source.notes], [
    [{ name: "role_1", type: "text", values: ["left", "right"] }, { name: "Batch", type: "number", values: [1, 2] }, { name: "Site", type: "text", values: ["north", null] }],
    ['The column "role" is kept as "role_1".'],
  ]);
  same("... and its records and list of columns stay as they were", [fromTable.source.sampleColumns, { ...fromTable.source.spectra[0].samples }], [[{ name: "role", type: "text" }, { name: "Batch", type: "number" }, { name: "Site", type: "text" }], { role: "left", Batch: 1, Site: "north" }]);
  same("{ metadata } chooses among them", pw.datasets.fromTable(tidy, { metadata: ["Site"] }).samples.names, ["Site"]);
  check("a tidy table of ids and spectra has none", !("samples" in { ...pw.datasets.fromTable("SampleID,1,2\na,1,2\n") }));
  const imported = await pw.datasets.importSpectra({ name: "t.csv", text: tidy });
  same("importSpectra: the same table", imported.samples.names, ["role_1", "Batch", "Site", "y"]);

  const spectra = pw.datasets.fromCSV(table("Site", "north", "south", "west"), { samples: ["Site"] });
  const refs = "Name;Moisture (%);Weight;When\ns3;3,5;30;2026-01-03\ns1;1,5;10;2026-01-01\nother;9;90;\ns2;2,5;20;2026-01-02\n";
  const joined = pw.datasets.withReferences(spectra, refs, { response: "moisture", samples: ["weight", "When"] });
  same("withReferences: each entry with its spectrum, beside the columns there", [Array.from(joined.y), columnsOf(joined)], [
    [1.5, 2.5, 3.5],
    [{ name: "Site", type: "text", values: ["north", "south", "west"] }, { name: "Weight", type: "number", values: [10, 20, 30] }, { name: "When", type: "time", values: [ms(2026, 0, 1), ms(2026, 0, 2), ms(2026, 0, 3)] }],
  ]);
  same("... { samples: true }", pw.datasets.withReferences(spectra, refs, { response: "Moisture", samples: true }).samples.names, ["Site", "Weight", "When"]);
  same("... without the option only what was there", pw.datasets.withReferences(spectra, refs, { response: "Moisture" }).samples.names, ["Site"]);
  refused("... a column that is there already", () => pw.datasets.withReferences(spectra, "id,y,Site\ns1,1.5,a\ns2,2,b\ns3,3,c\n", { samples: ["Site"] }), "COLUMN_EXISTS", "Site");
}

console.log("\nAsking for a column, adding and taking away\n");
{
  const d = pw.datasets.fromCSV(table("y,Batch,Class,Temperature (°C),When", "1,b1,x,20.5,2026-01-31 14:05", "2,b2,y,,"), { response: "y", samples: true });
  const column = d.column("Temperature");
  same("column(): by its name without the unit", [column.name, column.type, column.unit, column.values, column.text(0), column.text(1)], ["Temperature (°C)", "number", "°C", [20.5, NaN], "20.5", ""]);
  same("... a time as it was written", [d.column("When").text(0), d.column("When").zone, d.column("When").text(1)], ["2026-01-31 14:05", "none", ""]);
  same("... groups, classes, id and role", ["Batch", "Class", "id", "role"].map((name) => d.column(name).values), [["b1", "b2"], ["x", "y"], ["s1", "s2"], ["calibration", "calibration"]]);
  const changed = new pw.Dataset({ ...d.withSamples([{ name: "Lot", values: [7, 8] }]), groups: ["p", "q"], groupName: "Lot" });
  same("... the groups the dataset has now come first", changed.column("Lot").values, ["p", "q"]);
  refused("... a name that is not there lists those that are", () => d.column("Temp"), "NO_COLUMN", 'no column "Temp"', "id, role, Batch, Class, Temperature (°C), When");
  refused("... and without a table, how to get one", () => beer.column("Batch"), "NO_COLUMN", "{ samples: true }", "withSamples()");
  const near = beer.take([0, 1]).withSamples([{ name: "T (°C)", values: [1, 2] }, { name: "T (K)", values: [3, 4] }]);
  refused("... two columns that differ in the unit only", () => near.column("T"), "NO_COLUMN", "T (°C), T (K)");
  same("samples.row()", { ...d.samples.row(0) }, { "Temperature (°C)": 20.5, When: ms(2026, 0, 31, 14, 5) });

  const small = beer.take([0, 1, 2]);
  const more = small.withSamples([{ name: "Pass", values: [true, false, null] }, { name: "Mass", values: Float64Array.of(1, 2, NaN), unit: "g" }, { name: "Who", values: ["Ann", "", undefined] }, { name: "At", values: [new Date(ms(2026, 0, 1)), null, new Date(NaN)] }, { name: "Seen", type: "time", values: ["2026-01-01 08:00", "", "2026-01-02"] }, { name: "Code", type: "text", values: [1, 2, 3] }]);
  same("withSamples(): booleans, typed arrays, text, dates, times as text, numbers as text", [columnsOf(more), more.column("Mass").unit, more.column("At").zone, more.column("Seen").zone], [
    [
      { name: "Pass", type: "number", values: [1, 0, NaN] }, { name: "Mass", type: "number", values: [1, 2, NaN] }, { name: "Who", type: "text", values: ["Ann", null, null] },
      { name: "At", type: "time", values: [ms(2026, 0, 1), NaN, NaN] }, { name: "Seen", type: "time", values: [ms(2026, 0, 1, 8), NaN, ms(2026, 0, 2)] }, { name: "Code", type: "text", values: ["1", "2", "3"] },
    ], "g", "given", "none",
  ]);
  check("... a copy: the dataset itself has none", small.samples === null);
  refused("... a name that is there", () => more.withSamples([{ name: "Who", values: [1, 2, 3] }]), "COLUMN_EXISTS", '"Who"', "replace: true");
  const replaced = more.withSamples([{ name: "Who", values: [1, 2, 3] }], { replace: true });
  same("... replaced where it stands", [replaced.samples.names, replaced.column("Who").values], [more.samples.names, [1, 2, 3]]);
  refused("... other entries under the name of the groups", () => d.withSamples([{ name: "Batch", values: ["b1", "b9"] }], { replace: true }), "COLUMN_EXISTS", "groups");
  same("withoutSamples()", [more.withoutSamples("Mass").samples.names, more.withoutSamples(["Pass", "Mass", "Who", "At", "Seen", "Code"]).samples, more.withoutSamples().samples], [["Pass", "Who", "At", "Seen", "Code"], null, null]);
  refused("... a column that is not there", () => more.withoutSamples("Batch"), "NO_COLUMN", "Pass, Mass");
  for (const [what, columns, code] of [
    ["too few entries", [{ name: "A", values: [1] }], "SHAPE_MISMATCH"],
    ["numbers and text in one column", [{ name: "A", values: [1, "a", 2] }], "INVALID_OPTION"],
    ["text in a number column", [{ name: "A", type: "number", values: [1, "2", 3] }], "INVALID_OPTION"],
    ["text that is no time", [{ name: "A", type: "time", values: ["1 May", "", ""] }], "INVALID_OPTION"],
    ["times with and without a zone", [{ name: "A", type: "time", values: ["2026-01-01", "2026-01-01T00:00Z", ""] }], "INVALID_OPTION"],
    ["a list as an entry", [{ name: "A", values: [[1], [2], [3]] }], "INVALID_OPTION"],
    ["a column called id", [{ name: "id", values: [1, 2, 3] }], "INVALID_OPTION"],
    ["no name", [{ name: " ", values: [1, 2, 3] }], "INVALID_OPTION"],
    ["one name twice", [{ name: "A", values: [1, 2, 3] }, { name: "A", values: [1, 2, 3] }], "INVALID_OPTION"],
    ["a misspelled field", [{ name: "A", value: [1, 2, 3] }], "INVALID_OPTION"],
    ["a type there is not", [{ name: "A", type: "date", values: [1, 2, 3] }], "INVALID_OPTION"],
    ["the table of other rows", beer.take([3, 4, 5]).withSamples([{ name: "A", values: [1, 2, 3] }]).samples, "SHAPE_MISMATCH"],
    ["not a list", "A", "INVALID_OPTION"],
  ]) refused(`refused: ${what}`, () => small.withSamples(columns), code);
  refused("a misspelled option", () => small.withSamples([], { overwrite: true }), "INVALID_OPTION", "overwrite");
}

console.log("\nA table belongs to its rows\n");
// Rows in an order of their own, so that a position is never the row's number.
let state = 7;
const shuffled = beer.ids.map((_, i) => i);
for (let i = shuffled.length - 1; i > 0; i--) {
  state = (48271 * state) % 2147483647;
  const j = state % (i + 1);
  [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
}
const bare = beer.take(shuffled).window(1100, 1300);
const data = bare.withSamples([{ name: "Tag", values: bare.ids }, { name: "Row", values: bare.sourceRows.map((r, i) => r + (bare.roles[i] === "test" ? 0.5 : 0)), unit: "u" }, { name: "At", type: "time", values: bare.ids.map((_, i) => ms(2026, 0, 1 + shuffled[i])) }]);
const entries = new Map(data.ids.map((id, i) => [id, said(data.samples.row(i))]));
/** Every row of `dataset` has the entries of its own id; `origin`: the id a new id comes from. */
const kept = (dataset, origin = (id) => id) =>
  dataset?.samples !== null && dataset?.samples !== undefined && said(dataset.samples.ids) === said(dataset.ids) && dataset.ids.every((id, i) => dataset.column("Tag").values[i] === origin(id) && said(dataset.samples.row(i)) === entries.get(origin(id)));
const keeps = (what, dataset, origin) => check(what, kept(dataset, origin), said([dataset?.ids?.slice(0, 5), dataset?.samples?.names, dataset?.samples?.columns[0].values.slice(0, 5)]));
{
  const renamed = data.ids.map((id) => `${id}x`);
  check("other ids: the table is left out, the rest is as it was", (() => {
    const [a, b] = [data, bare].map((d) => new pw.Dataset({ ...d, ids: renamed }));
    return a.samples === null && said(Object.keys(a)) === said(Object.keys(b)) && said(a) === said(b);
  })());
  check("the same ids in another order: left out too", new pw.Dataset({ ...data, ids: data.ids.slice().reverse() }).samples === null);
  check("more rows: left out", new pw.Dataset({ ...data, ids: [...data.ids, "new"], roles: [...data.roles, "test"], sourceRows: [...data.sourceRows, data.rows], X: new Float64Array(data.X.length + data.cols), y: new Float64Array(data.rows + 1) }).samples === null);
  check("the same ids, another X: the very same table", new pw.Dataset({ ...data, X: data.X.slice() }).samples === data.samples);
  same("a table comes back from JSON, missing numbers and all", (() => {
    const gaps = data.withSamples([{ name: "Gap", values: data.ids.map((_, i) => (i % 2 ? i : null)) }, { name: "Note", values: data.ids.map((_, i) => (i % 2 ? "x" : null)) }]);
    const back = new pw.Dataset({ ...gaps, samples: JSON.parse(JSON.stringify(gaps.samples)) });
    return [columnsOf(back), back.column("At").text(3)];
  })(), (() => {
    const gaps = data.withSamples([{ name: "Gap", values: data.ids.map((_, i) => (i % 2 ? i : NaN)) }, { name: "Note", values: data.ids.map((_, i) => (i % 2 ? "x" : null)) }]);
    return [columnsOf(gaps), gaps.column("At").text(3)];
  })());
  keeps("a worker's copy (structuredClone)", new pw.Dataset(structuredClone({ ...data })));
  const frozen = (value) => value === null || typeof value !== "object" || (Object.isFrozen(value) && Object.values(value).every(frozen));
  check("nothing in it can be changed", frozen(data.samples) && frozen(data.take([1, 2]).samples) && frozen(pw.datasets.stack([data]).samples));
  const given = [1, 2];
  const two = beer.take([0, 1]).withSamples([{ name: "A", values: given }]);
  given[0] = 9;
  same("a list given for a column is copied", two.column("A").values, [1, 2]);
}

console.log("\nEvery row keeps its information\n");
const cal = data.role("calibration");
const test = data.role("test");
{
  keeps("role()", cal);
  keeps("take()", data.take([5, 3, 41, 0]));
  keeps("select()", data.select(["T3", "C17", "C2"]));
  keeps("window()", data.window(1150, 1200));
  const selection = await pw.selectSamples(cal, { count: 12 });
  const assigned = data.assignRoles(selection);
  keeps("assignRoles()", assigned);
  keeps("... and the role it gave", assigned.role("test"));
  keeps("withClasses()", pw.datasets.withClasses(data, (row) => (row.position % 2 ? "a" : "b")));
  keeps("withReferences()", pw.datasets.withReferences(data, `id,z\n${data.ids.slice().sort().map((id, i) => `${id},${i * 1.5}`).join("\n")}\n`));
  keeps("stack()", pw.datasets.stack([test, cal]));
  keeps("augmentation.augment()", await pw.augmentation.augment(cal, [pw.augmentation.addNoise({ scale: 0.001, seed: 1 })], { copies: 2 }), (id) => id.replace(/~aug\d+$/, ""));
  keeps("an augmenter's fitTransform()", await pw.augmentation.addNoise({ scale: 0.001, seed: 1 }).fitTransform(cal));
  keeps("preprocess()", await pw.preprocess(data, [pw.snv(), pw.savgol({ window: 7, polyOrder: 2, derivative: 1 })]));
  keeps("fitSteps().transform()", await (await pw.fitSteps([pw.msc(), pw.savgol({ window: 7, polyOrder: 2 })], cal)).transform(data));
  keeps("fittedImputer()", await (await pw.fittedImputer({ strategy: "interpolate" }).fit(cal)).transform(data));
  keeps("groupCenter()", await (await pw.groupCenter().fit(cal, { groups: cal.ids.map((id) => id.at(-1)) })).transform(test, { groups: test.ids.map((id) => id.at(-1)) }));
  keeps("hampelDespike()", (await pw.hampelDespike(data)).dataset);
  keeps("interpolateAxis()", pw.interpolateAxis(data, { commonXAxis: Float64Array.from({ length: 20 }, (_, k) => 1110 + 5 * k) }));
  keeps("subtractReference()", pw.subtractReference(data, data.X.slice(0, data.cols)));
  keeps("featureSchema()", await (await pw.featureSchema({ alignment: "reorder" }).fit(cal)).transform(data));
  keeps("spectralRegistration()", await (await pw.spectralRegistration({ maxShift: 2 }).fit(cal)).transform(test));
  const scaled = await pw.fitSteps([pw.minMaxScale()], cal);
  keeps("inverseTransform()", await scaled.inverseTransform(await scaled.transform(test)));
  const standards = { primary: cal, secondary: new pw.Dataset({ ...cal, X: cal.X.map((v) => 1.1 * v + 0.01) }) };
  keeps("a calibration transfer", await (await pw.directStandardization().fit(standards)).transform(test));
  const counts = new pw.Dataset({ ...cal, X: cal.X.map((v) => 1000 * (2 + v)), groups: cal.ids.map((_, i) => `g${i % 8}`), groupName: "sample" });
  keeps("removeCosmicRays()", (await pw.removeCosmicRays(counts, { groups: true, gain: 1, readNoise: 5 })).dataset);
  const rows = data.ids.map((id, i) => [id, id, i, i + 1].join(","));
  const moved = await pw.datasets.importSpectra({ name: "d.csv", text: `SampleID,Tag,1,2\n${rows.join("\n")}\n` }, { metadata: { XAxis: [10, 20] } });
  same("importSpectra(), its axis replaced", [Array.from(moved.axis), moved.column("Tag").values], [[10, 20], data.ids]);
}
{
  // The datasets a workflow function is called with: folds, resamples, subsets.
  const spied = async (what, run) => {
    const seen = [];
    const spy = (...datasets) => seen.push(...datasets.filter((d) => d instanceof pw.Dataset));
    await run(spy);
    check(`${what}: ${seen.length} datasets`, seen.length > 0 && seen.every((d) => kept(d)), said(seen.find((d) => !kept(d))?.ids?.slice(0, 5)));
  };
  const groups = cal.ids.map((id) => id.at(-1));
  const grouped = new pw.Dataset({ ...cal, groups, groupName: "digit" });
  for (const design of [{ method: "venetian" }, { method: "contiguous" }, { method: "kfold", numRepeats: 2 }, { method: "loo" }, { method: "group", groups: true }, { method: "stratified", labels: groups.map((digit) => (digit < "5" ? "low" : "high")) }, { method: "predefined", foldIds: groups }, { method: "holdout" }, { method: "time" }, { method: "group-time", groups: cal.ids.map((_, i) => `run ${Math.floor(i / 4)}`) }]) {
    const parts = (await pw.makeSplits(grouped, design)).splits.flatMap((split) => [split.trainIndices, split.testIndices]).map((rows) => grouped.take(Array.from(rows)));
    check(`the rows of makeSplits(), ${design.method}: ${parts.length} parts`, parts.length > 1 && parts.every((d) => kept(d)));
  }
  const classed = pw.datasets.withClasses(grouped, (row) => (row.reference > 12 ? "high" : "low"));
  await spied("crossValidate(): the rows fitted and held out in each fold", async (spy) => {
    // (crossValidate keeps a template with a fit() of its own, as web/recipe-fit.js uses.)
    const template = pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 }));
    const watched = Object.create(template, { fit: { value: async (train) => {
      spy(train);
      const fitted = await template.fit(train);
      const own = (value) => ({ value });
      return Object.create(fitted, { model: own(fitted.model), warnings: own(fitted.warnings), dispose: own(() => fitted.dispose()), predict: own(async (held) => { spy(held); return fitted.predict(held); }) });
    } } });
    await pw.crossValidate(watched, classed, { method: "venetian", folds: 4 });
  });
  await spied("permutationTest() of a workflow function", (spy) => pw.permutationTest(async (d) => { spy(d); return d.y[0] + 2 * d.y[1]; }, grouped, { numPermutations: 4, direction: "minimize" }));
  await spied("nestedValidate()", (spy) => pw.nestedValidate(async (train, inner) => { spy(train); return pw.gridSearch(({ k }) => pw.pipeline(pw.pls({ components: k })), [{ k: 1 }, { k: 2 }], train, inner); }, grouped, { method: "groups" }));
  await spied("selectionStability()", (spy) => pw.selectionStability((train) => { spy(train); return [0, train.rows % 5]; }, grouped, { numResamples: 4 }));
}
{
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(bare.role("calibration"));
  const options = { noiseSD: 0.001, numSimulations: 40, seed: 5 };
  same("propagateSpectralUncertainty(): the same numbers with a table", await pw.propagateSpectralUncertainty(fitted, test, options), await pw.propagateSpectralUncertainty(fitted, bare.role("test"), options));
  fitted.dispose();
  // Rows of a new dataset made of another's rows: whoever gives new ids says what becomes of the table.
  const source = ["patworks.js", ...laterParts].map((file) => readFileSync(`${root}web/${file}`, "utf8")).join("\n");
  const silent = [];
  for (let at = source.indexOf("new Dataset({"); at >= 0; at = source.indexOf("new Dataset({", at + 1)) {
    let depth = 0;
    let end = at + "new Dataset(".length;
    do depth += { "{": 1, "}": -1 }[source[end++]] ?? 0; while (depth);
    const call = source.slice(at, end);
    if (/\{ ?\s*\.\.\.(this|\w*[dD]ataset|data|input|target)\b/.test(call) && /[{,]\s*ids\s*[:,}]/.test(call.replace(/ids: \w+\.ids\b/g, "")) && !/\bsamples\b/.test(call)) silent.push(source.slice(0, at).split("\n").length);
  }
  same("web/patworks.js and the files of its functions that load later: every dataset made with new ids says what its samples are (lines)", silent, []);
}

console.log("\nStacking\n");
{
  const part = (rows, samples, more = {}) => new pw.Dataset({ ...beer.take(rows), samples, ...more });
  const [a, b] = [(samples, more) => part([0, 1], samples, more), (samples, more) => part([2, 3], samples, more)];
  const stacked = (...parts) => columnsOf(pw.datasets.stack(parts));
  same("no table in any: none", [stacked(a(), b())], [null]);
  same("in one only: missing in the other", stacked(a(), b([{ name: "T", values: [1, 2] }, { name: "S", values: ["x", "y"] }])), [{ name: "T", type: "number", values: [NaN, NaN, 1, 2] }, { name: "S", type: "text", values: [null, null, "x", "y"] }]);
  same("numbers with text become text", stacked(a([{ name: "T", values: [1.5, null] }]), b([{ name: "T", values: ["x", "y"] }])), [{ name: "T", type: "text", values: ["1.5", null, "x", "y"] }]);
  same("a column without an entry takes the other's type", stacked(a([{ name: "T", values: [null, null] }]), b([{ name: "T", values: ["x", "y"] }])), [{ name: "T", type: "text", values: [null, null, "x", "y"] }]);
  const time = (values) => [{ name: "T", type: "time", values }];
  same("times stay times", stacked(a(time(["2026-01-01", ""])), b(time(["2026-01-02", "2026-01-03"]))), [{ name: "T", type: "time", values: [ms(2026, 0, 1), NaN, ms(2026, 0, 2), ms(2026, 0, 3)] }]);
  same("... with and without a zone: text, as written", stacked(a(time(["2026-01-01", ""])), b(time(["2026-01-02T00:00Z", "2026-01-03T00:00Z"]))), [{ name: "T", type: "text", values: ["2026-01-01", null, "2026-01-02T00:00Z", "2026-01-03T00:00Z"] }]);
  refused("one name in two units", () => stacked(a([{ name: "T", values: [1, 2], unit: "°C" }]), b([{ name: "T", values: [1, 2], unit: "K" }])), "UNIT_MISMATCH", "°C", "K");
  const classes = (...parts) => [pw.datasets.stack(parts)].map((d) => [d.classes, d.className])[0];
  const named = (labels, className = "class") => ({ classes: labels, className });
  same("class labels are kept when all have them under one name", classes(a(null, named(["x", "y"])), b(null, named(["y", "z"]))), [["x", "y", "y", "z"], "class"]);
  same("... whole numbers too", classes(a(null, named([1, 2])), b(null, named([2, 3]))), [[1, 2, 2, 3], "class"]);
  same("... otherwise there are none, as before", [classes(a(null, named(["x", "y"])), b()), classes(a(null, named(["x", "y"])), b(null, named(["x", "y"], "kind"))), classes(a(null, named([1, 2])), b(null, named(["1", "2"])))], [[null, null], [null, null], [null, null]]);
}

console.log("\nJoining, choosing, ordering and averaging rows\n");
{
  // The rows of samples_reference.json, drawn by NumPy.
  const { X, y, sample, number, time, average, join, order } = reference;
  const d = made(X, { y: Float64Array.from(y, (v) => v ?? NaN), ids: sample.map((_, i) => `row${i}`) }).withSamples([{ name: "Sample", values: sample }, { name: "Number", values: number }, { name: "Time", type: "time", values: time }]);
  for (const statistic of ["mean", "median"]) {
    for (const [by, names] of [["Sample", average[statistic].labels], ["Number", average[statistic].labels.map((name) => name.slice(1))]]) {
      const got = d.average({ by, statistic });
      const want = average[statistic];
      check(`average by ${by}: NumPy's ${statistic}, gaps and all`, said(got.ids) === said(names) && said(got.column("NumReplicates").values) === said(want.counts) && close(got.X, want.X.flat()) && close(got.y, want.y) && names.every((_, k) => got.column("Time").text(k) === time[sample.indexOf(want.labels[k])]), said([got.ids, got.y]));
    }
  }
  const joinedTo = d.join({ columns: [{ name: "Number", values: join.keys }, { name: "Temperature", values: join.temperature, unit: "°C" }] }, { key: "Number" });
  same("join by a number: the entry of each sample, missing where the table has none", [joinedTo.column("Temperature").values, joinedTo.column("Temperature").unit], [join.expected.map((v) => v ?? NaN), "°C"]);
  for (const [name, column] of [["number", "Number"], ["sample", "Sample"], ["time", "Time"]]) same(`sortBy a column of ${{ number: "numbers", sample: "names (R2 before R10)", time: "times" }[name]}: equal entries as they stand`, d.sortBy(column, name === "sample" ? { orderAs: "label" } : {}).ids, order[name].map((row) => `row${row}`));

  keeps("where(), sortBy()", data.where("Row", (row) => row > 20).sortBy("At"));
  const five = made([[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]], { roles: ["calibration", "calibration", "test", "test", "calibration"], groups: ["a", "a", "b", "b", "b"], groupName: "Run" })
    .withSamples([{ name: "Code", values: ["07", "7", null, "x", "7"] }, { name: "T", values: [1, 2, null, 2, 1.5] }, { name: "When", type: "time", values: ["2026-01-31T14:05Z", "2026-01-31T15:05+01:00", "", "2026-02-01T00:00Z", "2026-02-02T00:00Z"] }]);
  const rows = (...call) => five.where(...call).ids.map((id) => Number(id.slice(1)));
  same("where(): a value of text, of numbers and of times; a list; a function; id, role and groups", [rows("Code", "7"), rows("Code", 7), rows("T", 2), rows("T", [1, 1.5]), rows("When", "2026-01-31 14:05Z"), rows("When", new Date(ms(2026, 1, 1))), rows("When", (at, { text }) => text.startsWith("2026-02")), rows("T", (t, { id, position }) => t > 1 && id !== "S2" && position < 4), rows("Code", (code) => code === null), rows("id", ["S5", "S1"]), rows("role", "test"), rows("Run", "a")], [[2, 5], [2, 5], [2, 4], [1, 5], [1, 2], [4], [4, 5], [4], [3], [1, 5], [3, 4], [1, 2]]);
  refused("... nothing found: the entries there are", () => five.where("Code", "8"), "EMPTY", 'Code "8"', "07, 7, x");
  refused("... nothing at that moment: how to ask for a day", () => five.where("When", "2026-02-01T10:00Z"), "EMPTY", "whole day", "text.startsWith");
  refused("... text for numbers", () => five.where("T", "2"), "INVALID_OPTION", '"2"', "number");
  refused("... a time without the zone of the column", () => five.where("When", "2026-02-01"), "INVALID_OPTION", "time zone");
  refused("... no time at all", () => five.where("When", "yesterday"), "INVALID_OPTION", "2026-01-31 14:05");
  for (const nothing of [undefined, null, NaN]) refused(`... ${nothing} finds no missing entries`, () => five.where("T", nothing), "INVALID_OPTION", 'text === ""');
  refused("... a function that gives a number", () => five.where("T", (t) => t), "INVALID_OPTION", "true or false");
  refused("... no such column", () => five.where("Temp", 1), "NO_COLUMN", "Temp");
  refused("sortBy(): a row without an entry", () => five.sortBy("T"), "MISSING_LABEL", "1 row has no T (S3)");

  {
  // What a text means is not guessed: every form that review rounds found is refused, as a column and as groups, and { orderAs } gives the order it says.
  const inColumn = (values) => made(values.map((_, i) => [i, i])).withSamples([{ name: "When", type: "text", values }]);
  const asGroups = (values) => made(values.map((_, i) => [i, i]), { groups: values, groupName: "When" });
  const shownIn = (d, options) => d.sortBy("When", options).ids.map((id) => d.column("When").text(Number(id.slice(1)) - 1));
  const refusedForms = [
    ["days", ["31/01/2026", "01/02/2026"], ["ca. 05/03/2026", "2026-01-31"], ["15.1.26", "not noted"], ["28.11.", "12.12.", "09.01."], ["28/11", "09/01"], ["1-10-2", "1-2-10"], ["2026-01-31", "2026/01/05"]],
    ["names of months and days", ["05-Jan-2026", "02-Feb-2026"], ["Jan", "Feb", "Mar"], ["28th November", "9th January"], ["1er f\u00e9vr. 2026"], ["28 listopada 2025", "9 stycznia 2026"], ["Winter 2025", "Spring 2026"], ["May", "Mar"]],
    ["months, quarters and weeks", ["11/2025", "12/2025", "01/2026"], ["12.2025", "1.2026", "2.2026", "not noted"], ["Q4 2025", "Q1 2026"], ["Q4 25", "Q1 26"], ["KW 50/2025", "KW 2/2026"], ["2026-Q1", "2025-Q4"]],
    ["hours", ["9:05 AM", "1:00 PM"], ["13:00", "9:05"], ["9:05", "13:00", "not noted"]],
    ["times beside an entry that is none", ["2026-01-31", "2026-02-01", "not noted"], ["2026-01-31T14:05Z", "not noted"]],
    ["amounts with units", ["30 min", "1 h", "2 h"], ["30 m", "1 h"], ["500 msec", "1 sec"], ["500 \u00b5s", "1 s"], ["18 mo", "2 yr"], ["30 Min", "2 Std"], ["500 mg", "1 g"], ["0.5 h", "0.25 h"], ["0.5 h", "0.25"], ["-5 \u00b0C", "-10 \u00b0C"], ["<0.5", "0.25"], ["1 %", "500 ppm"]],
    ["numbers with marks between thousands, or a decimal comma", ["1,234.5", "900.0"], ["1.234.567", "900"], ["1,200", "900"], ["1 200", "900"], ["0,5", "0,25"], ["0.5", "0.25", "not noted"]],
    ["names", ["R10", "R2"], ["Lot 1.10", "Lot 1.2"], ["1.10a", "1.9a"], ["Riesling 2019", "Merlot 2021"], ["12", "12A", "3"], ["10 B", "2 A"]],
  ];
  for (const [what, ...forms] of refusedForms) {
    const wrong = forms.flatMap((values) => [inColumn(values), asGroups(values)].map((d) => caught(() => d.sortBy("When"))).filter((error) => error.code !== "INVALID_ORDER" || !error.message.includes(`"${values[0]}"`) || !error.message.includes('orderAs: "label"') || !error.message.includes("2026-01-31 14:05")).map((error) => `${values.join(", ")}: ${error.message ?? error.code}`));
    check(`no order without { orderAs }: ${what} (${forms.length} columns, and as groups)`, !wrong.length, wrong.join("\n         "));
  }
  // Numbers and times that a script gave as text: refused too, and the words name what they are.
  refused("... text that holds numbers", () => inColumn(["0.5", "0.25"]).sortBy("When"), "INVALID_ORDER", "When is text that holds numbers", 'orderAs: "number"', '"label"');
  refused("... text that holds times", () => inColumn(["2026-01-31T15:00", "2026-01-31 14:00"]).sortBy("When"), "INVALID_ORDER", "holds times", 'orderAs: "time"');
  refused("... with and without a zone", () => inColumn(["2026-01-31T14:05Z", "2026-01-31 14:05"]).sortBy("When"), "INVALID_ORDER", '"2026-01-31T14:05Z" (S1) and "2026-01-31 14:05" (S2) only one has a time zone');
  // Groups and classes that are numbers: only where they stand alike as labels and by value.
  const lots = (...values) => asGroups(values);
  for (const [values, ...pair] of [
    [["1.1", "1.2", "1.9", "1.10", "1.11"], '"1.9" and "1.10"'], [["1.12", "1.11", "1.9", "1.3", "1.2", "1.1"], '"1.9" and "1.11"'], [["2.3", "2.7", "2.11", "2.15"], '"2.7" and "2.11"'], [["0.5", "0.25"], '"0.5" and "0.25"'],
    [["1.1", "1.10"], '"1.1" and "1.10"'], [["2.0", "2"], '"2" and "2.0"'], [["2025.9", "2025.10"], '"2025.9" and "2025.10"'], [["-2", "-10"], '"-2" and "-10"'], [["1234567890123456789", "1234567890123456788"], "1234567890123456788"], [["1e3", "2"], '"1e3" and "2"'],
  ]) refused(`groups ${values.join(", ")}: refused, naming two`, () => lots(...values).sortBy("When"), "INVALID_ORDER", "holds labels", ...pair, '"label" (1.9 before 1.10)', '"number" (1.10 before 1.9)');
  same("... in order where both orders agree: whole numbers, as many decimals in each, a zero in front", [["10", "9", "100"], ["1.50", "1.25", "1.10"], ["010", "007", "008"], ["2025.12", "2025.01"], ["7", "7", "3"]].map((values) => shownIn(lots(...values))), [["9", "10", "100"], ["1.10", "1.25", "1.50"], ["007", "008", "010"], ["2025.01", "2025.12"], ["3", "7", "7"]]);
  const classes = (...values) => made(values.map((_, i) => [i, i]), { classes: values, className: "When" });
  same("... classes that are whole numbers", shownIn(classes(10, 9, 100)), ["9", "10", "100"]);
  refused("... and other classes are text", () => classes("low", "high").sortBy("When"), "INVALID_ORDER", '"low"');
  same("groups that are times throughout go by the moment, from any reader", [shownIn(lots("2026-01-31T15:00", "2026-01-31 14:00", "2026-01-30")), pw.datasets.fromTable("SampleID,Run,1,2\na,2026-01-31T14:05,1,2\nb,2026-01-30,3,4\n", { group: "Run" }).sortBy("Run").ids, pw.datasets.fromCSV("id,Batch,1,2\na,2026-01-31T14:05,1,2\nb,2026-01-30,3,4\n").sortBy("Batch").ids], [["2026-01-30", "2026-01-31 14:00", "2026-01-31T15:00"], ["b", "a"], ["b", "a"]]);
  // The same labels, read with and without { group }: the number column goes by value, as it says it does.
  const lotFile = `SampleID,Lot,1,2\n${["1.1", "1.2", "1.3", "1.9", "1.11", "1.12"].map((lot, i) => `S${i},${lot},1,${i}`).join("\n")}\n`;
  const read = pw.datasets.fromTable(lotFile, { group: "Lot" });
  refused("lots 1.1 to 1.12 read as groups", () => read.sortBy("Lot"), "INVALID_ORDER", '"1.9" and "1.11"');
  same("... as labels they stand as groupNames() has them, as numbers by value, and without { group } they are numbers", [read.sortBy("Lot", { orderAs: "label" }).groups, read.groupNames(), read.sortBy("Lot", { orderAs: "number" }).groups, pw.datasets.fromTable(lotFile).sortBy("Lot").column("Lot").values], [["1.1", "1.2", "1.3", "1.9", "1.11", "1.12"], ["1.1", "1.2", "1.3", "1.9", "1.11", "1.12"], ["1.1", "1.11", "1.12", "1.2", "1.3", "1.9"], [1.1, 1.11, 1.12, 1.2, 1.3, 1.9]]);
  same("... with decimal commas by the values the table holds", [pw.datasets.fromTable("SampleID;Dose;1;2\na;0,5;1;2\nb;0,25;3;4\nc;0,125;1,5;4\n", { group: "Dose" })].map((d) => [d.sortBy("Dose", { orderAs: "number" }).groups, caught(() => d.sortBy("Dose")).code])[0], [["0,125", "0,25", "0,5"], "INVALID_ORDER"]);

  const both = (values, options) => [inColumn(values), asGroups(values)].map((d) => shownIn(d, options));
  for (const [orderAs, values, want] of [
    ["label", ["R10", "R2", "Mar", "May"], ["Mar", "May", "R2", "R10"]], ["label", ["1.10", "1.2b", "1.1"], ["1.1", "1.2b", "1.10"]], ["label", ["1.11", "1.9", "1.10"], ["1.9", "1.10", "1.11"]], ["label", ["2026-Q1", "2025-Q4", "2025-Q10"], ["2025-Q4", "2025-Q10", "2026-Q1"]], ["label", ["2025.10", "2025.9"], ["2025.9", "2025.10"]], ["label", ["13:00", "9:05"], ["9:05", "13:00"]],
    ["label", ["R2", "R02", "R1"], ["R1", "R2", "R02"]], ["label", ["2026-01-31 14:05", "2026-01-31"], ["2026-01-31", "2026-01-31 14:05"]], ["label", ["12", "12A", "3"], ["3", "12", "12A"]],
    ["number", ["0.5", "0.25", ".125", "1e-3"], ["1e-3", ".125", "0.25", "0.5"]], ["number", ["1.9", "1.11", "1.10"], ["1.10", "1.11", "1.9"]], ["number", ["-5", "-10", "+3"], ["-10", "-5", "+3"]], ["number", ["2.0", "2", "1"], ["1", "2.0", "2"]],
    ["time", ["2026-01-31T15:00", "2026-01-31 14:00", "2026-01-31"], ["2026-01-31", "2026-01-31 14:00", "2026-01-31T15:00"]], ["time", ["2026-01-31T15:30+01:00", "2026-01-31T14:00Z"], ["2026-01-31T14:00Z", "2026-01-31T15:30+01:00"]], ["time", ["2026-01-31T14:05", "2026-01-31 14:05", "2026-01-30"], ["2026-01-30", "2026-01-31T14:05", "2026-01-31 14:05"]],
  ]) same(`{ orderAs: "${orderAs}" }: ${want.join(", ")}`, both(values, { orderAs }), [want, want]);
  same("... of the types a column has", [five.sortBy("Run", { orderAs: "label" }).ids, made([[1, 2], [3, 4], [5, 6]], { samples: [{ name: "N", values: [10, 9, -1] }] }).sortBy("N", { orderAs: "label" }).ids], [["S1", "S2", "S3", "S4", "S5"], ["S3", "S2", "S1"]]);
  for (const [orderAs, values, ...words] of [
    ["number", ["1", "2", "not noted"], '"not noted" (S3) is no number'], ["number", ["1", "2 h"], '"2 h" (S2)', "without a unit"], ["number", ["1,200", "900"], '"1,200" (S1)'], ["number", ["2026-01-31", "2026-02-01"], '"2026-01-31" (S1) is no number'], ["number", ["x", "1"], '"x" (S1)'],
    ["time", ["2026-01-31", "31/01/2026"], '"31/01/2026" (S2) is no time', "2026-01-31 14:05"], ["time", ["2026-01-31", "2026-02-30"], '"2026-02-30" (S2)'], ["time", ["2026-01-31T14:05Z", "2026-01-31 14:05"], '"2026-01-31T14:05Z" (S1)', '"2026-01-31 14:05" (S2)', "time zone"], ["time", ["20260131", "20260201"], '"20260131" (S1)'],
  ]) for (const d of [inColumn(values), asGroups(values)]) refused(`{ orderAs: "${orderAs}" } of ${values.join(", ")}${d.groups ? " as groups" : ""}: the row is named`, () => d.sortBy("When", { orderAs }), "INVALID_ORDER", ...words);
  refused("... a number column as times", () => five.withSamples([{ name: "Day", values: [20260131, 20260201, 1, 2, 3] }]).sortBy("Day", { orderAs: "time" }), "INVALID_ORDER", '"20260131" (S1) is no time');
  same("days stored as numbers go by value", [inColumn(["a", "b", "c"]).withSamples([{ name: "Day", values: [281125, 50126, 151225] }]).sortBy("Day").column("Day").values, shownIn(asGroups(["31012026", "15022026"]))], [[50126, 151225, 281125], ["15022026", "31012026"]]);
  // Lots that were read as numbers: as labels they go as the file has them, 1.10 after 1.9.
  const given = ["1.9", "1.10", "1.8", "1.11"], inOrder = ["1.8", "1.9", "1.10", "1.11"];
  const lotsIn = (list, mark = ",", point = ".") => `SampleID,Lot,Op,1,2\n${list.map((lot, i) => `${lot},${lot},${"kl"[i % 2]},0.${i + 1},2`).join("\n")}\n`.replaceAll(",", mark).replaceAll(".", point);
  const numbered = pw.datasets.fromTable(lotsIn(given));
  const asLots = (d, name = "Lot") => d.sortBy(name, { orderAs: "label" }).ids.map((id) => id.replace(",", "."));
  const lotCopies = {
    "a column of numbers": numbered,
    "withGroups()": numbered.withGroups("Lot"),
    "read as the groups": pw.datasets.fromTable(lotsIn(given), { group: "Lot" }),
    "a file with decimal commas": pw.datasets.fromTable(lotsIn(given, ";", ",")),
    "... and withGroups()": pw.datasets.fromTable(lotsIn(given, ";", ",")).withGroups("Lot"),
    "fromCSV({ samples: true })": pw.datasets.fromCSV(lotsIn(given).replace("SampleID,Lot", "id,Charge"), { response: "Charge" }).join(lotsIn(given).replace("SampleID", "id")),
    "after take() and other groups": pw.datasets.fromTable(lotsIn(given)).take([3, 2, 1, 0]).withGroups("Op").withGroups("Lot"),
    "a stack": pw.datasets.stack([numbered.take([0, 1]), numbered.take([2, 3])]),
    "a stack with whole numbers": pw.datasets.stack([numbered, pw.datasets.fromTable("SampleID,Lot,1,2\n2,2,1,2\n10,10,1,2\n")]),
    "a stack with text": pw.datasets.stack([numbered, pw.datasets.fromTable("SampleID,Lot,1,2\n1.12b,1.12b,1,2\n")]),
    "their JSON": new pw.Dataset({ ...numbered, samples: JSON.parse(JSON.stringify(numbered.samples)) }),
    "a CSV file of them": pw.datasets.fromTable(pw.datasets.toCSV(new pw.Dataset({ ...numbered, samples: numbered.samples }), { samples: true }), { sampleId: "id", metadata: ["Lot"] }),
    "a CSV file of a file with commas": pw.datasets.fromTable(pw.datasets.toCSV(pw.datasets.fromTable(lotsIn(given, ";", ",")), { samples: true }), { sampleId: "id", metadata: ["Lot"] }),
  };
  for (const [what, d] of Object.entries(lotCopies)) same(`{ orderAs: "label" }: lots 1.9, 1.10, 1.8, 1.11, ${what}`, asLots(d).slice(0, 4), inOrder);
  same("... and the numbers are what they were", [numbered.column("Lot").type, numbered.column("Lot").values, numbered.sortBy("Lot").ids, numbered.withGroups("Lot").groups], ["number", [1.9, 1.1, 1.8, 1.11], ["1.10", "1.11", "1.8", "1.9"], given]);
  // ... and wherever the numbers become labels, they are the names in the file.
  const { toCSV, fromCSV, fromTable, stack } = pw.datasets;
  const names = (list) => [...new Set(list)].sort();
  const twins = fromTable(`SampleID,Lot,Op,1,2,3\n${["1.1", "1.10", "1.1", "1.10", "1.2", "1.2"].map((lot, i) => `s${i},${lot},k,${i + 3},${(i * i) % 5},${i % 2}`).join("\n")}\n`);
  same("withGroups(): lots 1.1 and 1.10 are two groups, as with { group }", [twins.withGroups("Lot"), fromTable(lotsIn(["1.1", "1.10"]), { group: "Lot" })].map((d) => d.groupNames()), [["1.1", "1.2", "1.10"], ["1.1", "1.10"]]);
  same("... which are what column() then gives, and where() finds", [twins.withGroups("Lot")].map((d) => [d.column("Lot").values, d.where("Lot", "1.10").ids, d.withGroups("Op").withGroups("Lot").samples.names]), [[["1.1", "1.10", "1.1", "1.10", "1.2", "1.2"], ["s1", "s3"], twins.withGroups("Op").samples.names]]);
  same("average()", twins.average({ by: "Lot" }).ids, ["1.1", "1.10", "1.2"]);
  const folds = await pw.crossValidate(pw.pipeline(pw.meanCenter(), pw.pls({ components: 1 })), new pw.Dataset({ ...twins.withGroups("Lot"), y: Float64Array.of(1, 2, 3, 5, 4, 6) }), { method: "groups" });
  same("folds by lot, and the name of the column where groups are taken", [names(folds.foldNames), names((await pw.removeCosmicRays(twins, { groups: "Lot" })).scans.map(({ group }) => group))], Array(2).fill(["1.1", "1.10", "1.2"]));
  const knows = numbered.withGroups("Lot");
  const back = fromCSV(toCSV(knows, { samples: true }), { group: "Lot", samples: ["Op"] });
  const partner = fromTable("SampleID,Lot,1,2\nx,1.7,1,2\n", { group: "Lot" });
  same("groups apart from their column keep the order of the lots: without it, from a file, in a stack", [knows.withoutSamples("Lot"), back, stack([knows, partner]).withoutSamples()].map((d) => d.sortBy("Lot", { orderAs: "label" }).groups), [inOrder, inOrder, ["1.7", ...inOrder]]);
  // An entry as it is written, and the number beside it.
  same("column(name).text(i)", [numbered, pw.datasets.fromTable(lotsIn(given, ";", ","))].map((d) => d.ids.map((_, i) => d.column("Lot").text(i))), [given, given]);
  same("where(): the text its function gets", [numbered.where("Lot", (v, { text }) => text === "1.10").column("Lot").values, twins.where("Lot", (v, { text }) => text === "1.10").ids, twins.where("Lot", 1.1).ids], [[1.1], ["s1", "s3"], ["s0", "s1", "s2", "s3"]]);
  check("... and what it names where there is none", caught(() => numbered.where("Lot", 7)).message.includes("Its entries are 1.9, 1.10, 1.8, 1.11."), caught(() => numbered.where("Lot", 7)).message);
  // The column that the groups were made of is written once: as they are named, also with decimal commas.
  const commas = fromTable(lotsIn(given, ";", ","), { group: "Lot" });
  for (const [what, d, lots] of [["withGroups()", knows, given], ["{ group }", fromTable(lotsIn(given), { group: "Lot" }), given], ["{ group } with decimal commas", commas, commas.groups.map((lot) => `"${lot}"`)], ["withGroups() with decimal commas", fromTable(lotsIn(given, ";", ",")).withGroups("Lot"), given]]) {
    const written = toCSV(d, { samples: true }).trim().split("\n");
    same(`toCSV(): the lots are written once, after ${what}`, [written[0], written.slice(1).map((line) => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)[3])], ["id,role,Op,Lot,1,2", lots]);
  }
  same("... but another column of that name is kept", toCSV(new pw.Dataset({ ...numbered, groups: ["1.9", "1.1", "1.8", "1.11"], groupName: "Lot" }), { samples: true }).split("\n")[0], "id,role,Lot_1,Op,Lot,1,2");
  same("... after withGroups() under a name that fromCSV does not read as groups: under it and as group", [toCSV(twins.withGroups("Op"), { samples: true }), toCSV(fromTable("SampleID,Dose,1,2\na,20.5,1,2\nb,10.0,1,3\n").withGroups("Dose"), { samples: true })].map((text) => text.split("\n").slice(0, 2)), [["id,role,Lot,Op,group,1,2,3", "s0,calibration,1.1,k,k,3,0,0"], ["id,role,Dose,group,1,2", "a,calibration,20.5,20.5,1,2"]]);
  same("a file with decimal commas: withGroups() has the point, { group } the comma", [fromTable(lotsIn(given, ";", ",")).withGroups("Lot"), commas].map((d) => d.groups), [given, given.map((lot) => lot.replace(".", ","))]);
  // Doses of two files: what an entry is called does not hang on the other entries of its file.
  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const doses = (id, list, more = {}) => fromCSV(`id,role,Dose,y (%),1,2,3,4,5,6\n${list.flatMap((dose) => [dose, dose, dose]).map((dose, i) => { const y = random(); return [`${id}${i}`, "calibration", dose, y, ...[1, 2, 3, 4, 5, 6].map((j) => y * j + Number(dose) * Math.sin(j) * 0.3 + random() * 0.05)].join(","); }).join("\n")}\n`, { samples: true, response: "y", ...more });
  const [first, second, other] = [doses("a", ["10.0", "12.5", "20.0"]), doses("b", ["10.0", "20.0", "30.0"]), doses("c", ["30.0", "40.0"])];
  const grouped = [first, second].map((d) => d.withGroups("Dose"));
  same("two files: the dose 10.0 has one name, beside 12.5 or not", [...grouped.map((d) => d.groupNames()), stack([first, second]).withGroups("Dose").groupNames(), stack(grouped).groupNames(), stack([first, second]).average({ by: "Dose" }).ids], [["10.0", "12.5", "20.0"], ["10.0", "20.0", "30.0"], ...Array(3).fill(["10.0", "12.5", "20.0", "30.0"])]);
  same("... as with { group }, and whole numbers are as they are", [doses("a", ["10.0", "20.0"]).withGroups("Dose").groups, doses("a", ["10", "20"]).withGroups("Dose").groupNames(), doses("a", ["10", "20"]).column("Dose").text(0), names(doses("a", ["1e1", "+20"]).withGroups("Dose").groups)], [doses("a", ["10.0", "20.0"], { group: "Dose" }).groups, ["10", "20"], "10", ["+20", "1e1"]]);
  const oneLV = () => pw.pipeline(pw.pls({ components: 1 }));
  const byDose = await pw.crossValidate(oneLV(), stack([first, second]).withGroups("Dose"), { method: "groups" });
  same("... and lies in one fold", new Set([0, 1, 2, 9, 10, 11].map((row) => byDose.foldIds[row])).size, 1);
  const centred = await pw.pipeline(pw.groupCenterStep(), pw.pls({ components: 1 })).fit(grouped[0]);
  same("... which groupCenterStep() of the first file knows in the second", (await centred.predict(grouped[1].take([0, 3]))).values.length, 2);
  centred.dispose();
  // One side does not know how its numbers were written, or has whole numbers only: they are the same numbers.
  const whole = doses("d", ["10", "50"]);
  const typedDoses = new pw.Dataset({ ...whole, samples: [{ name: "Dose", values: whole.column("Dose").values }] });
  same("stack(): whole numbers beside 10.0 are that entry, in any order", [[first, whole], [whole, first], [first, typedDoses]].map((parts) => stack(parts).withGroups("Dose").groupNames()), Array(3).fill(["10.0", "12.5", "20.0", "50"]));
  same("... which needs no note", [stack([first, whole]), stack([first, second]), stack([whole, other])].map((d) => d.source.notes), [undefined, undefined, undefined]);
  same("... where the others write it in two ways, the plain one", stack([doses("a", ["10.0", "10", "12.5"]), typedDoses]).column("Dose").text(9), "10");
  const unknownLots = new pw.Dataset({ ...twins.take([0, 1]), ids: ["x", "y"], samples: [{ name: "Lot", values: [1.2, 1.3] }] });
  const lostNames = stack([twins.withoutSamples("Op"), unknownLots]);
  same("... numbers with decimals that do not say how they were written: 1.10 is 1.1 then, and that is said", [lostNames.withGroups("Lot").groupNames(), lostNames.source.notes], [["1.1", "1.2", "1.3"], ['Lot no longer knows how its numbers were written ("1.10" is 1.1), because one of the datasets has decimals and does not say how they were written. If they are labels, make them the groups of each dataset before stacking, with withGroups().']]);
  same("... that way 1.10 is kept, and where nothing is lost nothing is said", [stack([twins.withGroups("Lot"), unknownLots.withGroups("Lot")]), stack([twins.take([0, 4]), unknownLots])].map((d) => [d.groups, d.source.notes]), [[["1.1", "1.10", "1.1", "1.10", "1.2", "1.2", "1.2", "1.3"], undefined], [null, undefined]]);
  const twoWays = [first, doses("e", ["10", "15.5"])];
  check("... one number that two files write in two ways is said", [stack(twoWays).source.notes].every((notes) => notes?.length === 1 && /^Dose is read as numbers, so "10\.0" and "10" are one entry for where\(\) and sortBy\(\), but two as groups/.test(notes[0])), said(stack(twoWays).source.notes));
  const stackedGroups = (...parts) => stack(parts).source.notes;
  const inTwoWays = (a, b) => [`The groups (Dose) "${a}" and "${b}" are one number, written in two ways, and stay two groups; if they are one, write them alike in the files.`];
  same("... as the groups too: known on both sides or on one, and a decimal comma beside withGroups()", [stackedGroups(...twoWays.map((d) => d.withGroups("Dose"))), stackedGroups(grouped[0], whole.withGroups("Dose")), stackedGroups(...[{ group: "Dose" }, {}].map((more, k) => fromTable(`SampleID;Dose;1;2\nr${k};1,10;0,5;1\n`, more)).map((d, k) => (k ? d.withGroups("Dose") : d)))], [inTwoWays("10.0", "10"), inTwoWays("10.0", "10"), inTwoWays("1,10", "1.10")]);
  same("... not of codes too long for a number to tell apart", stackedGroups(...["12345678901234567", "12345678901234568"].map((lot, k) => made([[1, 2]], { ids: [`n${k}`], groups: [lot], groupName: "Lot" }))), undefined);
  same("... not of groups that agree, that are names, or that one of the two tells apart", [stackedGroups(...grouped), stackedGroups(...["R1", "R2"].map((lot, k) => made([[1, 2]], { ids: [`n${k}`], groups: [lot], groupName: "Lot" }))), stackedGroups(twins.withGroups("Lot"), fromTable("SampleID,Lot,Op,1,2,3\nz,1.10,k,1,2,3\n").withGroups("Lot"))], [undefined, undefined, undefined]);
  for (const [what, groups, a, b] of [["written alike", "Dose", first, second], ["10.0 and 10", "Dose", first, whole], ["10 and 10.0", "Dose", whole, first], ["as the groups", true, grouped[0], whole.withGroups("Dose")], ["the groups by name", "Dose", grouped[0], typedDoses]])
    await refusedLater(`splitConformal(): a dose in training and calibration, ${what}`, () => pw.splitConformal(oneLV(), { groups }).fitCalibration(a, b), "GROUP_LEAKAGE", "disjoint");
  const conformal = await pw.splitConformal(oneLV(), { groups: "Dose" }).fitCalibration(first, other);
  check("... other doses are taken", conformal);
  conformal.dispose();
  const bottles = (id, list) => fromTable(`SampleID,Bottle,1,2,3\n${list.map((bottle, i) => `${id}${i},${bottle},${i + 1},${(i * i) % 5},${(i * 3) % 4}`).join("\n")}\n`);
  const next = (pool, more) => pw.nextReferenceSample(bottles("a", ["1.1", "1.2", "2.0", "2.1"]), [0.11, 0.12, 0.2, 0.21], pool, pool.ids.map((_, i) => 0.3 + i / 10), { calibrationGroups: "Bottle", poolGroups: "Bottle", ...more });
  same("nextReferenceSample(): bottles 1.1 and 3.0, or 3", [(await next(bottles("c", ["3.0", "4.0", "5.0"]))).selectedId, (await next(bottles("c", ["3", "4", "5"]))).selectedId], ["3.0", "3"]);
  for (const pool of [["2.0", "4.0"], ["2", "4"]]) await refusedLater(`... bottle ${pool[0]} is in both`, () => next(bottles("c", pool)), "INVALID_LABELS", "cannot appear in both");
  await refusedLater("... text and numbers are still refused", () => next(bottles("c", ["3", "4"]), { calibrationGroups: ["w", "x", "y", "z"] }), "INVALID_LABELS", "Use numeric IDs or text IDs");
  // Both sides know how their numbers were written, and wrote one of them in two ways.
  const decimals = doses("f", ["10", "15.5", "20"]);
  for (const [what, groups, a, b] of [["by name", "Dose", first, decimals], ["as the groups", true, first.withGroups("Dose"), decimals.withGroups("Dose")], ["groups by name", "Dose", first.withGroups("Dose"), decimals]])
    await refusedLater(`splitConformal(): the dose 10.0 in training, 10 in calibration, both files with decimals, ${what}`, () => pw.splitConformal(oneLV(), { groups }).fitCalibration(a, b), "GROUP_LEAKAGE", "disjoint", '"10.0" (training) and "10" (calibration) are one number');
  await refusedLater("nextReferenceSample(): the same", () => next(bottles("c", ["2", "7.5"])), "INVALID_LABELS", "cannot appear in both", '"2.0" (calibration) and "2" (pool) are one number');
  const kernel = (a, b, more) => pw.kernelTwoSampleTest(a, b, { referenceSpecimenIds: "Dose", newSpecimenIds: "Dose", numPermutations: 0, ...more });
  await refusedLater("kernelTwoSampleTest(): the same", () => kernel(first, decimals), "INVALID_LABELS", "occurs in both populations", '"10.0" (reference) and "10" (new) are one number');
  // Without { groups }: such a group on both sides makes the intervals optimistic, and that is said.
  const unasked = async (a, b, chain = oneLV(), options = {}) => {
    const model = await pw.splitConformal(chain, options).fitCalibration(a, b);
    model.dispose();
    return model.warnings.map((text) => [text.match(/^\d+ of \d+ groups \([^)]+\) have rows in both/)?.[0], text.match(/"[^"]+" \(training\) and "[^"]+" \(calibration\) are one number, written in two ways, and count as one group here/)?.[0], text.match(/Use \{ groups: [^}]+ \}/)?.[0]]);
  };
  const shared = (count, name, a, b, ask = `"${name}"`) => [[`${count} groups (${name}) have rows in both`, a && `"${a}" (training) and "${b}" (calibration) are one number, written in two ways, and count as one group here`, `Use { groups: ${ask} }`]];
  const byScans = (id, list) => { const d = doses(id, list); return new pw.Dataset({ ...d, samples: d.samples.columns.map((column) => ({ ...column, name: "SampleID" })) }); };
  same("splitConformal() without groups warns of the dose 10.0 in training, 10 in calibration", [await unasked(first.withGroups("Dose"), decimals.withGroups("Dose")), await unasked(first.withGroups("Dose"), doses("k", ["10", "20", "30"]).withGroups("Dose"))], Array(2).fill(shared("2 of 4", "Dose", "10.0", "10", "true")));
  same("... of a SampleID that is a number, the other file with decimals or without", [await unasked(byScans("a", ["1.0", "2.0", "3.5"]), byScans("b", ["1", "2", "7.5"])), await unasked(byScans("a", ["1.0", "2.0", "3.0"]), byScans("b", ["1", "2", "7"]))], Array(2).fill(shared("2 of 4", "SampleID", "1.0", "1")));
  same("... of a column that the pipeline draws by", await unasked(first, decimals, pw.pipeline(pw.carsSelector({ numIterations: 3, numComponents: 1, numFolds: 2, groupField: "Dose" }), pw.pls({ components: 1 }))), shared("2 of 4", "Dose", "10.0", "10"));
  same("... beside a group with one name in both, and one that a side writes in two ways", await unasked(doses("a", ["1.1", "1.10", "2.5", "3"]).withGroups("Dose"), doses("b", ["1.100", "2.5", "7"]).withGroups("Dose")), shared("2 of 4", "Dose", "1.1", "1.100", "true"));
  same("... a number of which the sides share one name counts once, also where one side has another name for it", [await unasked(doses("a", ["1.1", "1.10", "2.5"]).withGroups("Dose"), doses("b", ["1.10", "7"]).withGroups("Dose")), await unasked(doses("a", ["1.10", "2.5"]).withGroups("Dose"), doses("b", ["1.1", "1.10", "7"]).withGroups("Dose"))], Array(2).fill(shared("1 of 4", "Dose", undefined, undefined, "true")));
  same("... in the old words where the names agree, and not at all where the numbers differ", [await unasked(first.withGroups("Dose"), second.withGroups("Dose")), await unasked(first.withGroups("Dose"), other.withGroups("Dose"))], [shared("2 of 4", "Dose", undefined, undefined, "true"), []]);
  // One dataset tells 10.0 from 10 and 1.1 from 1.10 by their names, wherever the split puts them.
  const oneFile = doses("o", ["1.1", "1.10", "10.0", "10", "2.5", "3.5"]);
  // (Of 10.0 and 10, asked for as groups, on two sides the model warns: a whole number is never two lots.)
  const inOne = (a, b) => `"${a}" (training) and "${b}" (calibration) are one number, written in two ways, and count as two groups within one dataset; if they are one, these intervals are optimistic for new groups: write them alike in the file.`;
  const splitsOf = async (d, groups) => {
    const found = new Set();
    for (let split = 1; split <= 12; split++) {
      const model = await pw.splitConformal(oneLV(), { groups, seed: split, calibrationFraction: 0.5, coverage: 0.5 }).fit(d);
      const sides = [model.trainingIndices, model.calibrationIndices].map((rows) => new Set(rows.map((row) => d.withGroups("Dose").groups[row])));
      if ([...sides[0]].some((name) => sides[1].has(name))) found.add("a group on both sides");
      if (sides[0].has("1.1") !== sides[0].has("1.10") && sides[0].has("10.0") !== sides[0].has("10")) found.add("apart");
      const expected = !groups || sides[0].has("10.0") === sides[0].has("10") ? [] : [inOne(...(sides[0].has("10") ? ["10", "10.0"] : ["10.0", "10"]))];
      if (said(model.warnings) !== said(expected)) found.add(said(model.warnings));
      model.dispose();
    }
    return [...found];
  };
  same("splitConformal().fit() of one file: its groups 1.1 and 1.10, 10.0 and 10 may lie on two sides, by name and as the groups, and of 10.0 and 10 (only) it warns then", [await splitsOf(oneFile, "Dose"), await splitsOf(oneFile.withGroups("Dose"), true), await splitsOf(new pw.Dataset({ ...oneFile.withGroups("Dose"), samples: null }), true)], [["apart"], ["apart"], ["apart"]]);
  const oneEach = oneFile.take([0, 3, 6, 9, 12, 15]);
  same("... also without { groups }, one row of each", await splitsOf(oneEach.withGroups("Dose"), false), ["apart"]);
  // 1.1 and 1.10 are one number too, until both sides say that they are labels.
  const lotSides = [doses("a", ["1.1", "1.2"]), doses("c", ["1.10", "1.3"])];
  const lotGroups = lotSides.map((d) => d.withGroups("Dose"));
  await refusedLater("numbers 1.1 and 1.10 on two sides are refused, with the way out", () => kernel(...lotSides), "INVALID_LABELS", '"1.1" (reference) and "1.10" (new)', "withGroups()");
  const taken = await pw.splitConformal(oneLV(), { groups: true }).fitCalibration(...lotGroups);
  const lotNumber = (d) => d.ids.map((_, i) => Math.floor(i / 3));
  const warned = [taken.warnings, (await kernel(...lotGroups)).warnings, (await pw.nextReferenceSample(lotGroups[0], lotNumber(lotGroups[0]), lotGroups[1], lotNumber(lotGroups[1]), { calibrationGroups: "Dose", poolGroups: "Dose" })).warnings];
  taken.dispose();
  same("... as the groups of both they are two lots, and that is a warning", warned, [["training", "calibration"], ["reference", "new"], ["calibration", "pool"]].map(([a, b]) => [`"1.1" (${a}) and "1.10" (${b}) are one number, written in two ways, and count as two labels; if they are one, write them alike in the files.`]));
  const alone = await pw.splitConformal(oneLV(), { groups: true }).fitCalibration(...[["a", ["10.0", "12.5"]], ["c", ["10", "30"]]].map(([id, list]) => doses(id, list, { samples: false, group: "Dose" })));
  check("... groups without a column of numbers beside them: 10.0 and 10 are a warning", alone.warnings.length === 1 && alone.warnings[0].startsWith('"10.0" (training) and "10" (calibration) are one number'), said(alone.warnings));
  alone.dispose();
  same("... which is not there otherwise", ["warnings" in (await kernel(first, other)), "warnings" in (await next(bottles("c", ["3.0"])))], [false, false]);
  // A list of numbers does not know how they were written.
  const listed = (calibrationGroups, pool) => next(bottles("c", pool), { calibrationGroups });
  same("a list of numbers beside a column: written 3.0 and 4.0, or 3 and 4", [(await listed([1, 2, 6, 7], ["3.0", "4.0", "5.0"])).selectedId, (await listed([1, 2, 6, 7], ["3", "4", "5"])).selectedId], ["3.0", 3]);
  same("... and gives its own numbers back", [await next(bottles("c", ["3.0", "4.0"]), { poolGroups: [3, 4] }), await kernel(first, other, { newSpecimenIds: Array(6).fill(30).fill(40, 3) })].map((r) => r.ranking?.map((one) => one.specimenId) ?? r.newSpecimenIds), [[3, 4], ["30", "40"]]);
  const backwards = await next(bottles("c", ["3.0", "4.0", "5.0", "6.0"]), { calibrationGroups: [8, 7, 9, 1] });
  const named = await next(bottles("c", ["3.0", "4.0", "5.0", "6.0"]), { calibrationGroups: ["d", "c", "e", "a"], poolGroups: ["w", "x", "y", "z"] });
  const letters = { d: 8, c: 7, e: 9, a: 1 };
  check("... also a list for the calibration, as the bottle that limits each one of the pool", new Set(named.ranking.map((one) => one.limitingCalibrationId)).size > 1 && said(backwards.ranking.map((one) => one.limitingCalibrationId)) === said(named.ranking.map((one) => letters[one.limitingCalibrationId])), said([backwards.ranking, named.ranking]));
  for (const pool of [["2.0", "4.0"], ["2", "4"]]) await refusedLater(`... 2 of the list is the bottle ${pool[0]}`, () => listed([1, 2, 6, 7], pool), "INVALID_LABELS", "cannot appear in both");
  await refusedLater("kernelTwoSampleTest(): a specimen in both", () => pw.kernelTwoSampleTest(first, whole, { referenceSpecimenIds: "Dose", newSpecimenIds: "Dose", numPermutations: 0 }), "INVALID_LABELS", "occurs in both populations (10.0)");
  // Groups drawn from one seed: a column of plain whole numbers goes by value, one written 2.0 by its names, as groups do.
  const drawn = async (point, name) => {
    seed = 5;
    const d = doses("g", ["2", "10", "5", "30", "7", "11"].map((dose) => dose + point));
    const { loadings } = await pw.bootstrapPLS(oneLV(), name ? d : d.withGroups("Dose"), { resample: "groups", groups: name ? "Dose" : true, numBootstraps: 50, seed: 3 });
    return Array.from(loadings.lower.values);
  };
  const [plainName, plainGroups, pointName, pointGroups] = [await drawn("", true), await drawn("", false), await drawn(".0", true), await drawn(".0", false)];
  check("bootstrapPLS() by the name of a column: 2 and 10 go by value, 2.0 and 10.0 as withGroups() has them", said(plainName) !== said(plainGroups) && said(pointName) === said(pointGroups) && said(plainName) !== said(pointName), said([plainName, plainGroups, pointName, pointGroups]));
  // A number finds by value, also when the numbers are the groups or classes by now.
  const mixedDoses = fromTable("SampleID,Dose,1,2\ns1,20.5,1,2\ns2,30.0,1,3\ns3,30,2,2\ns4,20.50,2,5\n");
  same("where() with a number, before and after withGroups()", [mixedDoses, mixedDoses.withGroups("Dose"), new pw.Dataset({ ...mixedDoses, classes: mixedDoses.withGroups("Dose").groups, className: "Dose" })].map((d) => [d.where("Dose", 30).ids, d.where("Dose", [20.5, 7]).ids]), Array(3).fill([["s2", "s3"], ["s1", "s4"]]));
  same("... all written 30.0, and in a file with decimal commas", [fromTable("SampleID,Dose,1,2\ns1,20.5,1,2\ns2,30.0,1,3\n").withGroups("Dose").where("Dose", 30).ids, commas.where("Lot", 1.1).groups], [["s2"], ["1,10"]]);
  same("... text finds the name, and codes stay text", [mixedDoses.withGroups("Dose").where("Dose", "30").ids, caught(() => made([[1, 2]], { samples: [{ name: "Code", values: ["007"] }] }).withGroups("Code").where("Code", 7)).code], [["s3"], "EMPTY"]);
  refused("withClasses(): an amount is no class", () => pw.datasets.withClasses(numbered, "Lot"), "INVALID_LABELS", "whole numbers");
  // Where 1.1 may have been 1.10, labels have no order: numbers of a script, or changed by one, and numbers a workbook holds.
  const typed = made(given.map((_, i) => [i, i]), { samples: [{ name: "Lot", values: given.map(Number) }] });
  const changed = numbered.withSamples(numbered.samples.columns.map((column) => (column.name === "Lot" ? { ...column, values: column.values.map((v) => v + 1) } : column)), { replace: true });
  const { fromXLSX, importSpectra } = pw.datasets;
  const workbook = (name) => ({ name, bytes: new Uint8Array(readFileSync(`${root}tools/fixtures/xlsx/${name}`)) });
  const [book, bookGroups, bookImport] = [await fromXLSX(workbook("lots.xlsx")), await fromXLSX(workbook("lots.xlsx"), { group: "Typed" }), await importSpectra(workbook("lots.xlsx"))];
  for (const [what, d, name] of [["numbers of a script", typed, "Lot"], ["... as groups", typed.withGroups("Lot"), "Lot"], ["numbers a script has changed", changed, "Lot"], ["a stack where one part does not know", pw.datasets.stack([numbered, new pw.Dataset({ ...numbered.take([0]), ids: ["x"], samples: [{ name: "Lot", values: [1.7] }] })]), "Lot"], ["numbers of a workbook", book, "Typed"], ["... as groups", book.withGroups("Typed"), "Typed"], ["... read as groups", bookGroups, "Typed"], ["... by importSpectra", bookImport, "Typed"]])
    refused(`{ orderAs: "label" } of ${what}`, () => d.sortBy(name, { orderAs: "label" }), "INVALID_ORDER", `${name} holds numbers`, "1.10 as a number is 1.1", "as text");
  same("... lots that are text in the workbook are known", [asLots(book), asLots(book.withGroups("Lot")), asLots(bookImport)], Array(3).fill(inOrder.map((lot) => `lot ${lot}`)));
  // The same groups by either reader of a file with decimal commas.
  const commaFile = lotsIn(["1.9", "1.10", "1.11"], ";", ",");
  const readers = [pw.datasets.fromTable(commaFile, { group: "Lot" }), pw.datasets.fromCSV(commaFile.replace("SampleID", "id"), { group: "Lot", samples: ["Op"] })];
  same("groups with decimal commas: both readers give the same order", readers.map((d) => ["number", "label"].map((orderAs) => d.sortBy("Lot", { orderAs }).groups)), Array(2).fill([["1,10", "1,11", "1,9"], ["1,9", "1,10", "1,11"]]));
  for (const d of readers) refused("... and refuse without { orderAs }, naming two", () => d.sortBy("Lot"), "INVALID_ORDER", "holds labels", '"1,9" and "1,10"');
  // Times are times, whatever orderAs says: with a zone, 14:05Z comes before 14:05:30Z.
  const zoned = ["2026-01-31T14:05:30Z", "2026-01-31T14:05Z", "2026-01-31T14:30+01:00"];
  same("{ orderAs: \"label\" } of times with a zone goes by the moment", [asGroups(zoned), asGroups(zoned).withSamples([{ name: "At", type: "time", values: zoned }]).withGroups("At")].map((d) => [undefined, "time", "label"].map((orderAs) => d.sortBy(d.groupName, { orderAs }).ids)), Array(2).fill(Array(3).fill(["S3", "S2", "S1"])));
  // The lines of README that make times of 31/01/2026.
  const recipe = /  ```js\n(  const iso = [\s\S]*?)\n  ```/.exec(readFileSync(root + "README.md", "utf8"))?.[1] ?? "const dated = data;";
  const dated = new Function("data", `${recipe}\nreturn dated;`)(made([[1, 2], [3, 4], [5, 6], [7, 8]]).withSamples([{ name: "Day", values: ["31/01/2026", "1/2/2026", "05/12/2025", null] }]));
  same("README: days such as 31/01/2026 made into times", [dated.column("Day").type, dated.column("Day").values], ["time", [ms(2026, 0, 31), ms(2026, 1, 1), ms(2025, 11, 5), NaN]]);
  same("... which then have an order", dated.take([0, 1, 2]).sortBy("Day").ids, ["S3", "S1", "S2"]);
  for (const wrong of ["names", true, null, "Label"]) refused(`orderAs: ${JSON.stringify(wrong)}`, () => five.sortBy("Run", { orderAs: wrong }), "INVALID_OPTION", '"number", "time" or "label"');
  refused("... a misspelled option", () => five.sortBy("Run", { as: "label" }), "INVALID_OPTION", "as");
  }

  const table = "Name;T (°C);Seen\nS5;1,5;2026-01-02\nS1;2,5;2026-01-01\nS1 ;;\n";
  refused("join(): CSV text with a key twice", () => five.join(table), "DUPLICATE_KEY", '"S1" twice in Name (rows 2 and 3 below the header)');
  const text = five.join(table.replace("S1 ;;\n", "\"S2\";;\n"));
  same("... CSV text: headed as ids are, its own decimal mark, times and units", [columnsOf(text).slice(3), text.column("T (°C)").unit], [[{ name: "T (°C)", type: "number", values: [2.5, NaN, NaN, NaN, 1.5] }, { name: "Seen", type: "time", values: [ms(2026, 0, 1), NaN, NaN, NaN, ms(2026, 0, 2)] }], "°C"]);
  same("... rows that are not in the table are said", text.source.notes, ["2 of 5 rows are not in the table joined by id (S3, S4)."]);
  same("... a code is compared as it is written", five.join("Code,Name\n07,seven\n7,digit", { key: "Code" }).column("Name").values, ["seven", "digit", null, null, "digit"]);
  same("... ids that look like numbers too", made([[1, 2], [3, 4]], { ids: ["1.10", "1.1"] }).join("id,A\n1.1,x\n1.10,y").column("A").values, ["y", "x"]);
  same("... numbers as numbers", five.join("T,B\n2.0,two\n1.50,half", { key: "T" }).column("B").values, [null, "two", null, "two", "half"]);
  same("... moments, whatever the zone they are written in", five.join({ columns: [{ name: "When", type: "time", values: ["2026-01-31T16:05+02:00"] }, { name: "Shift", values: ["late"] }] }, { key: "When" }).column("Shift").values, ["late", "late", null, null, null]);
  same("... another dataset, by its ids or a column", [five.join(made([[1, 2], [3, 4]], { ids: ["S4", "S9"], samples: [{ name: "B", values: [1, 2] }] })).column("B").values, five.join(made([[1, 2], [3, 4]], { groups: ["b", "a"], groupName: "Run", samples: [{ name: "B", values: [1, 2] }] }), { key: "Run" }).column("B").values], [[NaN, NaN, NaN, 1, NaN], [2, 2, 1, 1, 1]]);
  // fromCSV reads a column headed Batch as the groups: the same file as text would bring it.
  const file = "id,Batch,Class,Op,y,1100,1101\nS1,b1,x,k,1,1,2\nS4,b2,y,l,2,2,3\n";
  const asDataset = pw.datasets.fromCSV(file, { response: "y", samples: true });
  same("... its groups and classes too", [five.join(asDataset)].map((d) => [d.groupName, ...["Batch", "Class", "Op"].map((name) => d.column(name).values)]), [["Run", ["b1", null, null, "b2", null], ["x", null, null, "y", null], ["k", null, null, "l", null]]]);
  same("... which give way to a column that is there, and that is said", [made([[1, 2], [3, 4]], { groups: ["p", "q"], groupName: "Batch" }).join(asDataset)].map((d) => [d.column("Batch").values, d.column("Class").values, d.source.notes]), [[["p", "q"], ["x", null], ["The Batch of the joined dataset is left out: this dataset has a column of that name.", "1 of 2 rows are not in the table joined by id (S2)."]]]);
  // The groups "1.1" and "1.10" are one number, 1.1, in the table's samples.
  const lots = pw.datasets.fromTable("SampleID,Lot,1,2\nS1,1.1,1,2\nS2,1.10,3,4\nS3,1.2,5,6\n", { group: "Lot" });
  const plain = made([[1, 2], [3, 4], [5, 6]]);
  same("... lots 1.1 and 1.10, which its samples hold as one number, stay two", [plain.join(lots)].map((d) => [d.column("Lot").values, d.average({ by: "Lot" }).ids, d.source.notes]), [[["1.1", "1.10", "1.2"], ["1.1", "1.10", "1.2"], undefined]]);
  same("... classes too", plain.join(new pw.Dataset({ ...lots, groups: null, groupName: null, classes: lots.groups, className: "Lot" })).column("Lot").values, ["1.1", "1.10", "1.2"]);
  const kinds = (cells) => plain.join(pw.datasets.fromTable(`SampleID,Lot,1,2\n${cells.map((cell, i) => `S${i + 1},${cell},1,2`).join("\n")}\n`, { group: "Lot" })).column("Lot");
  same("... numbers and times under which nothing is lost stay what they are", [["2.0", "10", "2.0"], ["2026-01-31T14:05", "2026-01-30", "2026-01-31T14:05"]].map((cells) => kinds(cells).type), ["number", "time"]);
  same("... as the key they are compared as they are written, with numbers too", [["1.1", "1.10", "1.2"], [1.2, 1.1, 1.3]].map((values, k) => made([[1, 2], [3, 4], [5, 6]], { samples: [{ name: "Lot", values }] }).join((k ? pw.datasets.fromTable("SampleID,Lot,1,2\na,1.10,1,2\nb,1.2,3,4\n", { group: "Lot" }) : lots).withSamples([{ name: "B", values: k ? ["x", "y"] : ["x", "y", "z"] }]), { key: "Lot" }).column("B").values), [["x", "y", "z"], ["y", null, null]]);
  same("... so that two lots that are one number are two keys", made([[1, 2]], { samples: [{ name: "Lot", values: [1.1] }] }).join(lots.withSamples([{ name: "B", values: ["x", "y", "z"] }]), { key: "Lot" }).column("B").values, ["x"]);
  // As a key, one of the two is enough: "1.10" alone is the number 1.1 in the table's samples, and the scans' too.
  const byLot = (...cells) => pw.datasets.fromTable(`SampleID,Lot,1,2\n${cells.map((cell, i) => `S${i + 1},${cell},1,2`).join("\n")}\n`, { group: "Lot" });
  const supplied = (...cells) => byLot(...cells).withSamples([{ name: "Supplier", values: cells.map((cell) => `of ${cell}`) }]);
  const suppliers = (own, there) => [supplied(...there), { columns: [{ name: "Lot", values: there }, { name: "Supplier", values: there.map((cell) => `of ${cell}`) }] }, `Lot,Supplier\n${there.map((cell) => `${cell},of ${cell}`).join("\n")}\n`].map((table) => byLot(...own).join(table, { key: "Lot" }).column("Supplier").values);
  for (const [own, there, want] of [
    [["1.1", "1.10", "1.2"], ["1.10", "1.2"], [null, "of 1.10", "of 1.2"]],
    [["1.1", "1.2"], ["1.10", "1.2"], [null, "of 1.2"]],
    [["1.10", "1.2"], ["1.1", "1.2"], [null, "of 1.2"]],
    [["2.0", "3.0"], ["3.0", "2.0"], ["of 2.0", "of 3.0"]],
  ]) same(`... lots ${own.join(", ")} by the lots ${there.join(", ")}: as written, from a dataset, columns or CSV text`, suppliers(own, there), [want, want, want]);
  same("... groups that are times throughout by the moment", byLot("2026-01-31T14:05", "2026-01-30").join(supplied("2026-01-31 14:05", "2026-01-29"), { key: "Lot" }).column("Supplier").values, ["of 2026-01-31 14:05", null]);
  same("... lots that are numbers on one side are said", [byLot("1.1", "1.2").join({ columns: [{ name: "Lot", values: [1.1, 1.2] }, { name: "B", values: [1, 2] }] }, { key: "Lot" }), made([[1, 2]], { samples: [{ name: "Lot", values: [1.1] }] }).join(supplied("1.10"), { key: "Lot" }), byLot("1", "2").join({ columns: [{ name: "Lot", values: [1, 2] }, { name: "B", values: [1, 2] }] }, { key: "Lot" })].map((d) => d.source.notes?.map((note) => note.replace(/:.*/, "")) ?? []), [["Lot is text here and numbers in the table, where 1.10 is 1.1"], ["Lot is numbers here and text in the table, where 1.10 is 1.1", "1 of 1 rows are not in the table joined by Lot (S1)."], []]);
  // Numbers that know how their file has them are as good as labels, on either side.
  const marked = (group) => pw.datasets.fromTable("SampleID,Lot,B,1,2\na,1.10,x,1,2\nb,1.1,y,3,4\n", group ? { group: "Lot" } : {});
  same("... numbers with the names of the file match labels, and nothing needs saying", [byLot("1.1", "1.10").join(marked(false), { key: "Lot" }), pw.datasets.fromTable("SampleID,Lot,1,2\nr1,1.1,1,2\nr2,1.10,3,4\n").join(marked(true), { key: "Lot" })].map((d) => [d.column("B").values, d.source.notes?.filter((note) => !note.includes("two as groups")) ?? []]), Array(2).fill([["y", "x"], []]));
  // Times on one side and text on the other: entries that are times by the moment, and the same text always.
  const runsOf = (...cells) => pw.datasets.fromTable(`SampleID,Run,1,2\n${cells.map((cell, i) => `S${i + 1},${cell},1,2`).join("\n")}\n`, { group: "Run" });
  const everyTable = (cells) => [{ columns: [{ name: "Run", values: cells }, { name: "B", values: cells.map((_, i) => `b${i}`) }] }, `Run,B\n${cells.map((cell, i) => `${cell},b${i}`).join("\n")}\n`, runsOf(...cells).withSamples([{ name: "B", values: cells.map((_, i) => `b${i}`) }]), pw.datasets.fromTable(`SampleID,Run,B,1,2\n${cells.map((cell, i) => `t${i},${cell},b${i},1,2`).join("\n")}\n`)];
  for (const [own, there, want] of [
    [["2026-01-31T14:05", "2026-01-30T09:00"], ["2026-01-31T14:05", "2026-01-30T09:00"], ["b0", "b1"]],
    [["2026-01-31T14:05", "2026-01-30T09:00"], ["2026-01-30T09:00", "unknown", "2026-01-31T14:05"], ["b2", "b0"]],
    [["2026-01-31 14:05:00", "2026-01-30"], ["2026-01-31T14:05", "2026-01-30T00:00", "not noted"], ["b0", "b1"]],
    [["2026-01-31T14:05Z", "2026-01-30T09:00Z"], ["2026-01-31T15:05+01:00", "2026-01-30T09:00", "unknown"], ["b0", null]],
  ]) {
    const plainRuns = made(own.map((_, i) => [i, i])).withSamples([{ name: "Run", type: "time", values: own }]);
    same(`times ${own.join(", ")} by ${there.join(", ")}: groups and a plain column, by columns, CSV text, groups and a table`, [runsOf(...own), plainRuns].map((d) => everyTable(there).map((table) => d.join(table, { key: "Run" }).column("B").values)), Array(2).fill(Array(4).fill(want)));
  }
  same("... words that a script gave for its times", made([[1, 2], [3, 4]]).withSamples([{ name: "Run", type: "time", values: [0, 1000], text: ["start", "later"], zone: "none" }]).join({ columns: [{ name: "Run", values: ["later", "1970-01-01"] }, { name: "B", values: ["x", "y"] }] }, { key: "Run" }).column("B").values, ["y", "x"]);
  // Labels made of numbers: 10.0 is 10, in a table that writes it so; 1.10 is not 1.1, which may be another lot.
  const doseTables = (cells) => [`Dose,B\n${cells.map((cell, i) => `${cell},b${i}`).join("\n")}\n`, { columns: [{ name: "Dose", values: cells.map(Number) }, { name: "B", values: cells.map((_, i) => `b${i}`) }] }, pw.datasets.fromTable(`SampleID,Dose,B,1,2\n${cells.map((cell, i) => `t${i},${cell},b${i},1,2`).join("\n")}\n`)];
  const byDoses = (cells) => pw.datasets.fromTable(`SampleID,Dose,1,2\n${cells.map((cell, i) => `d${i},${cell},1,2`).join("\n")}\n`).withGroups("Dose");
  const joinedDoses = (own, there) => doseTables(there).map((table) => byDoses(own).join(table, { key: "Dose" })).map((d) => [d.column("B").values, d.source.notes]);
  same("join() after withGroups(): the dose 10.0 finds 10, in CSV text, columns and a dataset", joinedDoses(["10.0", "20.0", "30.0"], ["10", "20", "30"]), Array(3).fill([["b0", "b1", "b2"], undefined]));
  same("... beside a dose with decimals too, on both sides", joinedDoses(["10.0", "12.5", "20.0"], ["10", "12.5", "20"]).map(([values]) => values), Array(3).fill(["b0", "b1", "b2"]));
  same("... and 10 finds 10.0, also where the table is grouped by it", [byDoses(["10", "20"]).join(doseTables(["20.0", "10.0"])[0], { key: "Dose" }), pw.datasets.fromTable("SampleID,Dose,1,2\na,10,1,2\nb,20,1,3\n").join(byDoses(["20.0", "10.0"]).withSamples([{ name: "B", values: ["b0", "b1"] }]), { key: "Dose" })].map((d) => d.column("B").values), Array(2).fill(["b1", "b0"]));
  same("... the ids that average() makes of it as well, on either side", [byDoses(["10.0", "20.0", "10.0"]).average({ by: "Dose" }).join("id,B\n20,x\n10,y\n").column("B").values, made([[1, 2], [3, 4]], { ids: ["20", "10"] }).join(byDoses(["10.0", "20.0"]).withSamples([{ name: "B", values: ["y", "x"] }]).average({ by: "Dose" })).column("B").values], [["y", "x"], ["x", "y"]]);
  same("... where one side has 10.0 and 10, both stay as they are written", [[["10.0", "10", "20.5"], ["10"]], [["10.0", "20.5"], ["10.00", "10"]]].map(([own, there]) => byDoses(own).join(doseTables(there)[0], { key: "Dose" }).column("B").values), [[null, "b0", null], [null, null]]);
  same("... 1.10 and 1.1 are not matched, and that is said", byDoses(["1.10", "1.2"]).join("Dose,B\n1.1,x\n1.2,y\n", { key: "Dose" }).source.notes, ['Dose "1.10" here and "1.1" in the table are one number, written in two ways. As labels they are not matched: if they are one, join before withGroups(), or write them alike.', "1 of 2 rows are not in the table joined by Dose (d0)."]);
  const oneAsNumber = (own, there, name = "id", way = "") => [`${name} "${own}" here and "${there}" in the table are one number, written in two ways. As labels they are not matched: if they are one, ${way}write them alike.`];
  const averaged = (cells) => pw.datasets.fromTable(`SampleID,Dose,1,2\n${cells.map((cell, i) => `d${i},${cell},1,2`).join("\n")}\n`).average({ by: "Dose" });
  const withB = (d) => new pw.Dataset({ ...d, samples: [...(d.samples?.columns ?? []), { name: "B", values: d.ids.map((id) => `b${id}`) }] });
  const idsOf = (cells) => made(cells.map((_, i) => [i, 1]), { ids: cells });
  const found = (d) => [d.column("B").values, d.source.notes.filter((note) => note.includes("two ways"))];
  same("... nor the ids that average() makes of numbers, with ids that are text, in either direction, and in CSV text", [averaged(["1.10", "2.50"]).join(withB(idsOf(["7", "1.1", "7.0", "2.50"]))), idsOf(["2.5", "A1", "4"]).join(withB(averaged(["2.50", "3.5", "4.0"]))), averaged(["1.10", "2.0"]).join("id,B\n1.1,x\n2,y\n")].map(found), [[[null, "b2.50"], oneAsNumber("1.10", "1.1")], [[null, null, "b4.0"], oneAsNumber("2.5", "2.50")], [[null, "y"], oneAsNumber("1.10", "1.1")]]);
  same("... where one side has both, each stays what it is and nothing is said", found(averaged(["1.10", "1.1"]).join(withB(idsOf(["1.1", "5"])))), [[null, "b1.1"], []]);
  same("... ids that a file writes 01 and 02 beside a column of the numbers 1 and 2 were not made of it, and stay text", found(made([[1, 2], [3, 4]], { ids: ["01", "02"], samples: [{ name: "Place", values: [1, 2] }] }).join(withB(idsOf(["1", "2", "02"])))), [[null, "b02"], []]);
  same("... groups made of numbers beside groups that are text only", [["1.10", "1.1"], ["1.1", "1.10"]].map(([own, there]) => [byDoses([own]), made([[1, 2]], { ids: ["t"], groups: [there], groupName: "Dose" })]).map(([a, b]) => [a.join(withB(b), { key: "Dose" }), b.join(withB(a), { key: "Dose" })].map(found)), [["1.10", "1.1"], ["1.1", "1.10"]].map(([a, b]) => [[[null], oneAsNumber(a, b, "Dose", "join before withGroups(), or ")], [[null], oneAsNumber(b, a, "Dose")]]));
  same("... classes that are numbers are compared in the same way", new pw.Dataset({ ...made([[1, 2], [3, 4]]), classes: [2, 3], className: "Run" }).join("Run,B\n2.0,x\n3,y\n", { key: "Run" }).column("B").values, ["x", "y"]);
  refused("... one moment written twice in the table", () => runsOf("2026-01-31T14:05").join({ columns: [{ name: "Run", values: ["2026-01-31 14:05", "2026-01-31T14:05"] }, { name: "B", values: [1, 2] }] }, { key: "Run" }), "DUPLICATE_KEY", '"2026-01-31 14:05" and "2026-01-31T14:05", which are one key, in Run (rows 1 and 2)');
  refused("... one number written twice", () => made([[1, 2]], { samples: [{ name: "K", values: [1] }] }).join("K,B\n2,x\n1,y\n1.0,z\n", { key: "K" }), "DUPLICATE_KEY", '"1" and "1.0", which are one key, in K (rows 2 and 3 below the header)');
  same("... missing entries of a CSV text match nothing, but an id may be NA", [five.join("Code,B\nNA,1\nNA,2\n7,3\n", { key: "Code" }).column("B").values, made([[1, 2], [3, 4]], { ids: ["NA", "K"] }).join("id,B\nK,1\nNA,2\n").column("B").values], [[NaN, 3, NaN, NaN, 3], [2, 1]]);
  refused("... a dataset without information", () => five.join(made([[1, 2]])), "INVALID_OPTION", "no information per sample");
  refused("... other entries under the name of the groups", () => five.join({ columns: [{ name: "id", values: ["S1"] }, { name: "Run", values: ["z"] }] }), "COLUMN_EXISTS", "Run");
  refused("... no such column in the table", () => five.join({ columns: [{ name: "B", values: [1] }] }, { key: "T" }), "NO_COLUMN", 'The table has no column "T"');
  refused("... neither a table nor text", () => five.join(7), "INVALID_OPTION");

  refused("average(): calibration and test rows of one sample", () => five.average({ by: "Run" }), "MIXED_ROLES", "b has calibration and test rows", "each role by itself");
  const test3 = five.role("test").average({ by: "Run" });
  same("... each role by itself", [test3.ids, test3.roles, test3.groups, test3.sourceRows, Array.from(test3.X)], [["b"], ["test"], ["b"], [2], [6, 7]]);
  refused("... without a SampleID column", () => five.average(), "NO_COLUMN", "{ by }", "repeatedIds");
  refused("... a row without an entry", () => five.average({ by: "Code" }), "MISSING_LABEL", "S3");
  refused("... another statistic", () => five.average({ by: "id", statistic: "sum" }), "INVALID_OPTION", "median");
  const across = five.take([0, 1, 4]).withSamples([{ name: "All", values: ["x", "x", "x"] }]).average({ by: "All" });
  same("... rows of two runs: the first's is kept, and said", [across.groups, across.source.notes], [["a"], ["3 rows averaged to 1 (mean of the rows with the same All).", "Some averaged rows differ in Run; the first row's is kept."]]);

  const scans = "SampleID,Site,1000,1010,y\nS1,a,1,2,5\nS2,b,2,3,6\nS1,c,3,6,\n";
  const numbered = pw.datasets.fromTable(scans, { response: "y", repeatedIds: "number" });
  same("fromTable({ repeatedIds: \"number\" }): S1#1, S1#2 and the column SampleID", [numbered.ids, columnsOf(numbered)], [["S1#1", "S2", "S1#2"], [{ name: "SampleID", type: "text", values: ["S1", "S2", "S1"] }, { name: "Site", type: "text", values: ["a", "b", "c"] }]]);
  same("... and average() of it", [numbered.average()].map((d) => [d.ids, Array.from(d.X), Array.from(d.y), d.column("NumReplicates").values]), [[["S1", "S2"], [2, 4, 2, 3], [5, 6], [2, 1]]]);
  same("... the column is there without repeats too", pw.datasets.fromTable(scans.replace("S1,c", "S3,c"), { repeatedIds: "number" }).column("SampleID").values, ["S1", "S2", "S3"]);
  same("... written and read back", [pw.datasets.fromCSV(pw.datasets.toCSV(numbered, { samples: true }), { samples: ["SampleID", "Site"] })].map((d) => [d.ids, columnsOf(d)]), [[numbered.ids, columnsOf(numbered)]]);
  refused("... without the option an id twice is refused, as before", () => pw.datasets.fromTable(scans, { response: "y" }), "DUPLICATE_ID", "line 2 and line 4", "repeatedIds");
  same("... which \"error\" says too", caught(() => pw.datasets.fromTable(scans, { response: "y", repeatedIds: "error" })).code, "DUPLICATE_ID");
  refused("... an id that is there already", () => pw.datasets.fromTable(scans.replace("S2,b", "S1#1,b"), { repeatedIds: "number" }), "DUPLICATE_ID", '"S1#1" is then the id of line 2 and of line 3', "rename that one");
  refused("... no column of ids", () => pw.datasets.fromTable("Site,1000,1010\na,1,2\n", { repeatedIds: "number" }), "INVALID_OPTION", "sampleId");
  refused("... another word", () => pw.datasets.fromTable(scans, { repeatedIds: true }), "INVALID_OPTION", '"number"');
}

console.log("\nThe keys of join(), drawn at random against a model of the rule\n");
{
  // The model compares every row with every row of the table, by what the two columns hold as a reader takes them; the function looks keys up.
  let state = 20261224;
  const draw = (n) => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) % 65521 % n;
  const some = (pool, n) => Array.from({ length: n }, () => pool[draw(pool.length)]);
  const distinct = (pool, n) => { const left = pool.slice(); return Array.from({ length: Math.min(n, left.length) }, () => left.splice(draw(left.length), 1)[0]); };
  const NUMBERS = ["1.1", "1.10", "1.2", "1.11", "2", "2.0", "10", "1.9", "0.5", "-3"];
  const CODES = ["R1", "R01", "r1", "R 1", "1.10a", "02", "007", "7", "caf\u00e9", "cafe\u0301"];
  const TIMES = ["2026-01-31", "2026-01-31T00:00", "2026-01-31 14:05", "2026-01-31T14:05", "2026-01-31 14:05:00", "2026-01-31T14:05:00.000", "2026-02-01", "2026-01-30T09:00"];
  const ZONED = ["2026-01-31T14:05Z", "2026-01-31 14:05Z", "2026-01-31T15:05+01:00", "2026-01-31T14:05:00Z", "2026-02-01T00:00Z", "2026-02-01T00:00+01:00"];
  const POOLS = { numbers: NUMBERS, codes: CODES, "numbers and codes": [...NUMBERS, ...CODES], times: TIMES, "times and words": [...TIMES, "unknown", "not noted"], "times with a zone": ZONED, "times with and without a zone": [...TIMES, ...ZONED], "times and numbers": [...TIMES, ...NUMBERS], "whole numbers": ["1", "2", "3", "10", "11", "12"] };
  const moment = (cell) => {
    const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?(Z|\+\d\d:\d\d)?)?$/.exec(cell);
    if (!m) return null;
    const [, y, mo, d, h = 0, min = 0, sec = 0, zone] = m;
    return `${zone ? "zone" : "clock"} ${Date.UTC(y, mo - 1, d, h, min, sec) - (zone && zone !== "Z" ? Number(zone.slice(1, 3)) * 3600000 : 0)}`;
  };
  /** What a reader makes of a column: "number", "time" or "text". */
  const kindOf = (cells) => {
    const there = cells.filter((cell) => cell !== "");
    if (there.some((cell) => /^0\d+$/.test(cell))) return "text";
    if (there.every((cell) => /^-?\d+(\.\d+)?$/.test(cell))) return "number";
    return there.every(moment) && new Set(there.map((cell) => moment(cell).split(" ")[0])).size === 1 ? "time" : "text";
  };
  const asTime = (cells) => (kindOf(cells) === "time" && cells.some((cell) => cell !== "") ? "time" : "text");
  const table = (cells, more, marks) => pw.datasets.fromTable(`SampleID,Key${marks ? ",B" : ""},1,2\n${cells.map((cell, i) => `r${i},${cell}${marks ? `,b${i}` : ""},1,2`).join("\n")}\n`, more);
  const withMarks = (d, cells) => d.withSamples([{ name: "B", values: cells.map((_, i) => `b${i}`) }]);
  const blank = (cells) => made(cells.map((_, i) => [i, i]));
  /** Ways to hold a column in a dataset: what the model is told ({ type, label, numbers: is there a column of numbers behind it, cells as they are written }) and the dataset; null where a way cannot hold it. */
  const HELD = {
    "read by fromTable": (cells) => ({ type: kindOf(cells), numbers: kindOf(cells) === "number", cells, make: () => table(cells, {}) }),
    "text of a script": (cells) => ({ type: "text", cells, make: () => blank(cells).withSamples([{ name: "Key", type: "text", values: cells.map((cell) => cell || null) }]) }),
    "numbers of a script": (cells) => (kindOf(cells) === "number" ? { type: "number", numbers: true, cells: cells.map((cell) => (cell === "" ? "" : String(Number(cell)))), make: () => blank(cells).withSamples([{ name: "Key", type: "number", values: cells.map((cell) => (cell === "" ? NaN : Number(cell))) }]) } : null),
    "times of a script": (cells) => (asTime(cells) === "time" ? { type: "time", cells, make: () => blank(cells).withSamples([{ name: "Key", type: "time", values: cells }]) } : null),
    "groups read by fromTable": (cells) => (cells.includes("") ? null : { type: asTime(cells), label: true, numbers: kindOf(cells) === "number", cells, make: () => table(cells, { group: "Key" }) }),
    "groups of a script": (cells) => (cells.includes("") ? null : { type: asTime(cells), label: true, cells, make: () => new pw.Dataset({ ...blank(cells), groups: cells, groupName: "Key" }) }),
    "classes of text": (cells) => (cells.includes("") ? null : { type: asTime(cells), label: true, cells, make: () => new pw.Dataset({ ...blank(cells), classes: cells, className: "Key" }) }),
    "classes of whole numbers": (cells) => (cells.every((cell) => /^[1-9]\d*$/.test(cell)) ? { type: "number", label: true, numbers: true, cells, make: () => new pw.Dataset({ ...blank(cells), classes: cells.map(Number), className: "Key" }) } : null),
  };
  const GIVEN = {
    ...Object.fromEntries(Object.entries(HELD).map(([name, hold]) => [`a dataset (${name})`, (cells) => { const held = hold(cells); return held && { ...held, make: () => withMarks(held.make(), cells) }; }])),
    "{ columns } of text": (cells) => ({ type: "text", cells, make: () => ({ columns: [{ name: "Key", values: cells }, { name: "B", values: cells.map((_, i) => `b${i}`) }] }) }),
    "{ columns } of numbers": (cells) => (kindOf(cells) === "number" ? { type: "number", numbers: true, cells: cells.map((cell) => (cell === "" ? "" : String(Number(cell)))), make: () => ({ columns: [{ name: "Key", values: cells.map((cell) => (cell === "" ? null : Number(cell))) }, { name: "B", values: cells.map((_, i) => `b${i}`) }] }) } : null),
    "CSV text": (cells) => ({ type: kindOf(cells), numbers: kindOf(cells) === "number", cells, make: () => `Key,B\n${cells.map((cell, i) => `${cell},b${i}`).join("\n")}\n` }),
  };
  /** The rule: whether two entries are one. */
  const alike = (a, b, x, y) => {
    if (x === "" || y === "") return false;
    if (a.type === "number" && b.type === "number" && !a.label && !b.label) return Number(x) === Number(y);
    if (x.normalize("NFC") === y.normalize("NFC")) return true;
    return [a.type, b.type].includes("time") && ![a.type, b.type].includes("number") && moment(x) !== null && moment(x) === moment(y);
  };
  /** ... and a whole number that both sides have is one entry too, where each writes it in one way only. */
  const wholeAlike = (a, b, x, y) => a.numbers && b.numbers && x !== "" && y !== "" && Number.isInteger(Number(x)) && Number(x) === Number(y) && [a, b].every(({ cells }) => new Set(cells.filter((cell) => cell !== "" && Number(cell) === Number(x))).size === 1);
  const tried = new Map();
  const wrong = [];
  const seen = { matched: 0, none: 0, refused: 0, whole: 0 };
  const names = Object.keys(POOLS);
  for (let round = 0; round < 12000; round++) {
    const mine = names[draw(names.length)];
    const theirs = draw(3) ? mine : names[draw(names.length)];
    const [ownWay, hold] = Object.entries(HELD)[draw(Object.keys(HELD).length)];
    const [thereWay, give] = Object.entries(GIVEN)[draw(Object.keys(GIVEN).length)];
    const own = hold(some(draw(4) ? POOLS[mine] : [...POOLS[mine], ""], 1 + draw(5)));
    const there = give(distinct(draw(4) ? POOLS[theirs] : [...POOLS[theirs], ""], 1 + draw(5)));
    if (!own || !there) continue;
    const pair = `${ownWay} by ${thereWay}`;
    tried.set(pair, (tried.get(pair) ?? 0) + 1);
    const twice = there.cells.some((x, i) => there.cells.some((y, j) => j < i && alike(own, there, x, y)));
    const places = own.cells.map((x) => {
      const written = there.cells.findIndex((y) => alike(own, there, x, y));
      const place = written >= 0 ? written : there.cells.findIndex((y) => wholeAlike(own, there, x, y));
      if (written < 0 && place >= 0 && !twice) seen.whole++;
      return place;
    });
    const lost = places.filter((k) => k < 0).length;
    const want = twice ? "DUPLICATE_KEY" : { B: places.map((k) => (k < 0 ? null : `b${k}`)), lost };
    let got;
    try {
      const d = own.make().join(there.make(), { key: "Key" });
      got = { B: d.column("B").values, lost: Number(/^(\d+) of \d+ rows are not in the table/.exec(d.source.notes?.find((note) => note.includes("not in the table")) ?? "0 of 0 rows are not in the table")[1]) };
    } catch (error) {
      got = error.code ?? String(error);
    }
    if (twice) seen.refused++;
    else for (const k of places) seen[k < 0 ? "none" : "matched"]++;
    if (said(got) !== said(want)) wrong.push(`${pair}: ${said(own.cells)} by ${said(there.cells)}: got ${said(got)}, want ${said(want)}`);
  }
  check(`every row gets the entry that the rule says, in ${[...tried.values()].reduce((a, b) => a + b, 0)} joins`, !wrong.length, `${wrong.length} wrong:\n         ${wrong.slice(0, 8).join("\n         ")}`);
  check(`... every way to hold a key (${Object.keys(HELD).length}) by every table (${Object.keys(GIVEN).length}), with matches, rows without one and keys twice`, tried.size === Object.keys(HELD).length * Object.keys(GIVEN).length && Math.min(seen.matched, seen.none, seen.refused) > 500 && seen.whole > 10, said([tried.size, seen]));
}

console.log("\nA plan of what to leave out: pw.curation()\n");
{
  const { ranges, example, applied, falling, reasons, code } = patworks.curation;
  const empty = await pw.curation();
  const told = (calls, plan = empty) => calls.reduce((now, [method, ...args]) => now[method](...args), plan);
  const steps = ([from, step, to]) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, k) => from + k * step);
  for (const { calls, expected, axis, kept: keptRanges } of ranges) {
    const plan = told(calls);
    same(calls.map(([method, ...range]) => `${method}(${range.join(", ")})`).join("."), plan.excludedRanges, expected);
    if (axis) same("... the axis values kept", steps(axis).filter((_, j) => plan.keepColumns(steps(axis))[j]), steps(axis).filter((v) => keptRanges.some(([low, high]) => v >= low && v <= high)));
  }
  const axis = steps(example.axis);
  const d = made(example.ids.map((_, i) => axis.map((_, j) => i + 1 + j / 10)), { y: Float64Array.from(example.ids, (_, i) => (i + 1) / 2) }).withSamples([{ name: "Tag", values: example.ids }]);
  const by = (dataset, rows, columns) => ({ ids: rows.map((i) => dataset.ids[i]), axis: columns.map((j) => dataset.axis[j]), X: rows.flatMap((i) => columns.map((j) => dataset.X[i * dataset.cols + j])), y: rows.map((i) => dataset.y[i]), tags: rows.map((i) => dataset.column("Tag").values[i]) });
  const parts = (dataset) => ({ ids: dataset.ids, axis: Array.from(dataset.axis), X: Array.from(dataset.X), y: Array.from(dataset.y), tags: dataset.column("Tag").values });
  const plan = told(applied.calls);
  same("apply(): the rows and columns outside the plan, by hand", parts(plan.apply(d)), by(d, applied.rows, applied.columns));
  same("... keepRows(), keepColumns()", [plan.keepRows(d), plan.apply(d).axis.join()], [d.ids.map((_, i) => applied.rows.includes(i)), applied.axis.join()]);
  const down = made(Array.from({ length: 4 }, (_, i) => steps(falling.axis).map((_, j) => 1 + i + 4 * j)), { axis: Float64Array.from(steps(falling.axis)) }).withSamples([{ name: "Tag", values: [1, 2, 3, 4] }]);
  same("a falling axis", [parts(told(falling.calls).apply(down)), Array.from(told([...falling.calls, falling.then]).apply(down).axis)], [by(down, [0, 1, 2, 3], falling.columns), falling.keptThen]);
  const noted = told(reasons.calls);
  same("reasons: replaced in place, the order kept", [noted.excludedSamples.map(({ id }) => id), noted.excludedSamples.map(({ reason }) => reason), told([reasons.then], noted).excludedSamples.map(({ id }) => id)], [reasons.ids, reasons.reasons, reasons.idsThen]);
  const run = (script, name, value) => new Function("pw", name, `${script}\nreturn ${name}Curated;`)(pw, value);
  const everything = (dataset) => said({ ...dataset, X: Array.from(dataset.X), axis: Array.from(dataset.axis), y: Array.from(dataset.y) });
  for (const [k, calls] of [...code, [["excludeSamples", ["S1", "S2", "S3", "S4", "S5"], { reason: ["one\ntwo", "*/ \u2028 x", "", "", "" ] }], ["excludeRange", 1000, 1000]]].entries()) {
    const c = told(calls);
    check(`generateCode() ${k + 1} gives what apply() gives, with and without the dataset`, [c.generateCode("d", d), c.generateCode("d")].every((script) => everything(run(script, "d", d)) === everything(c.apply(d))), c.generateCode("d", d));
  }
  for (const calls of [falling.calls, [["excludeRange", 3000, 3300]], [["excludeRange", 3900, 5000], ["excludeSamples", "S2"]]]) {
    const c = told(calls);
    check(`... on a falling axis: ${c.excludedRanges.join(" and ")} cut`, everything(run(c.generateCode("rows", down), "rows", down)) === everything(c.apply(down)), c.generateCode("rows", down));
  }
  const odd = made([[1, 2], [3, 4], [5, 6]], { ids: ['S"3\\', "S 4; `x` ${1}", "ok"] });
  check("... ids with quotes and signs", everything(run(empty.excludeSamples(odd.ids.slice(0, 2)).generateCode("odd"), "odd", odd)) === everything(odd.take([2])));
  check("... one kept stretch of the axis is a window", told(code[2]).generateCode("cal", d).includes("const calCurated = cal.window(1000, 1050); // cut 1060 to 1090") && told(code[0]).generateCode("cal", d).includes("const calCurated = cal; // nothing left out"), told(code[2]).generateCode("cal", d));
  {
    // 150,000 rows: more than a call takes as arguments.
    const many = Array.from({ length: 150000 }, (_, i) => `r${i}`);
    const long = made([[1], [2]]);
    const wide = new pw.Dataset({ ...long, X: new Float64Array(many.length), y: new Float64Array(many.length), ids: many, roles: many.map(() => "test"), sourceRows: many.map((_, i) => i) });
    const c = empty.excludeSamples(many.slice(1), { reason: "x" });
    const added = wide.join(`id,V\n${many.map((id) => `${id},1`).join("\n")}`).withSamples([{ name: "S", values: many.map((_, i) => i % 2) }]);
    same("... 150,000 rows left out, joined, chosen, ordered and averaged", [run(c.generateCode("wide"), "wide", wide).ids, c.apply(wide).ids, added.where("S", 1).rows, added.sortBy("S").rows, added.average({ by: "S" }).column("NumReplicates").values], [["r0"], ["r0"], 75000, 150000, [75000, 75000]]);
  }
  const before = said(plan);
  plan.excludeRange(1, 2).excludeSamples("S1").includeSamples("S2");
  check("a plan is never changed, only made anew", said(plan) === before && Object.isFrozen(plan) && Object.isFrozen(plan.excludedRanges[0]) && Object.isFrozen(plan.excludedSamples[0]));
  same("excludeRows(): positions, or true and false", [empty.excludeRows(d, [1, 4], { reason: ["a", "b"] }), empty.excludeRows(d, [false, true, false, false, true, false])].map((c) => c.excludedSamples.map(({ id, reason }) => id + reason)), [["S2a", "S5b"], ["S2", "S5"]]);
  same("ids as numbers", empty.excludeSamples([2, 4]).apply(made([[1, 2], [3, 4], [5, 6], [7, 8]], { ids: ["1", "2", "3", "4"] })).ids, ["1", "3"]);
  check("nothing left out: the very same dataset", empty.apply(d) === d);
  const id = (name) => `patworks:curation:${name}`;
  for (const [what, call, wrong, name] of [
    ["a range without an end", () => empty.excludeRange(1, Infinity), "INVALID_OPTION", "InvalidRange"], ["... put back", () => empty.includeRange(NaN, 3), "INVALID_OPTION", "InvalidRange"],
    ["three reasons for two ids", () => empty.excludeSamples(["S1", "S2"], { reason: ["a", "b", "c"] }), "SHAPE_MISMATCH", "Reason"], ["an id that is an object", () => empty.excludeSamples({ a: 1 }), "INVALID_OPTION", "SampleID"],
    ["taking back what is not out", () => empty.includeSamples("S1"), "NOT_EXCLUDED", "NotExcluded"], ["an id the dataset has not", () => empty.excludeSamples("S99").apply(d), "UNKNOWN_ID", "UnknownSampleID"],
    ["... in generateCode()", () => empty.excludeSamples("S99").generateCode("d", d), "UNKNOWN_ID", "UnknownSampleID"], ["a second scan of an id", () => empty.excludeSamples("S1", { occurrence: 2 }).apply(d), "UNKNOWN_SCAN", "UnknownScan"],
    ["every row", () => empty.excludeSamples(d.ids).apply(d), "EMPTY", "EmptyResult"], ["the whole axis", () => empty.excludeRange(0, 5000).apply(d), "EMPTY", "EmptyResult"],
    ["a name that is none", () => empty.generateCode("not a name"), "INVALID_OPTION", "VariableName"], ["... a word of the language", () => empty.generateCode("class"), "INVALID_OPTION", "VariableName"], ["a row that is not there", () => empty.excludeRows(d, 6), "UNKNOWN_ROW", "Rows"],
    ["a mask of three", () => empty.excludeRows(d, [true, true, true]), "SHAPE_MISMATCH", "Rows"], ["a matrix for a dataset", () => empty.apply([[1]]), "INVALID_OPTION", "Data"], ["a misspelled option", () => empty.excludeSamples("S1", { reasons: "x" }), "INVALID_OPTION", "Options"],
  ]) {
    refused(`refused: ${what}`, call, wrong);
    if (caught(call).details?.id !== id(name)) check(`${what}: its PATworks id`, false, said(caught(call).details));
  }
}

console.log("\nThe name of a column where labels are taken\n");
{
  // 40 rows in the shuffled order: ten batches of four, five labs of two batches, and columns with missing entries.
  const { withClasses } = pw.datasets;
  const batch = cal.ids.map((id) => `b${Number(id.slice(1)) % 10}`);
  const lab = cal.ids.map((id) => 1 + (Number(id.slice(1)) % 5));
  const without = (...rows) => batch.map((b, i) => (rows.includes(i) ? null : b));
  const none = cal.withSamples([{ name: "Batch", values: batch }, { name: "Lab", values: lab }, { name: "Seven", values: without(3, 11, 12, 20, 21, 30, 31) }, { name: "One", values: without(4) }]);
  const own = none.withGroups("Batch");
  const byLab = none.withGroups("Lab");
  // Groups put in place of others through a spread: the name says what they are now.
  const digit = cal.ids.map((_, i) => `x${i % 4}`);
  const spread = new pw.Dataset({ ...own, groups: digit });
  /** What a call gives, as text: without its time, its place in the engine, and what it says of the dataset's own groups. */
  const outcome = async (run) => {
    try {
      return said(await run()).replace(/"__wbg_ptr":\d+|"seconds":[^,}]+|,?"prepGroupNames":\[[^\]]*\]|"warnings":\["\d+ of \d+ groups \((?:Batch|Lab)\) have rows in more than one fold[^\]]*\]/g, (text) => (text.startsWith('"warnings"') ? '"warnings":[]' : ""));
    } catch (error) {
      return `${error instanceof pw.PatworksError ? error.code : "not a PatworksError"}: ${error.message}`;
    }
  };
  /** Two results that differ, from shortly before the place where they do. */
  const apart = (got, want) => { let k = 0; while (k < got.length && got[k] === want[k]) k++; return `got  ${got.slice(Math.max(0, k - 80), k + 120)}\n         want ${want.slice(Math.max(0, k - 80), k + 120)}`; };
  const line = pw.pipeline(pw.snv(), pw.pls({ components: 3 }));
  const fitted = await line.fit(none);
  const classed = withClasses(none, (row) => (row.reference > 12 ? "high" : "low"));
  const cv = await pw.crossValidate(line, none, { method: "venetian", folds: 5 });
  const cvB = await pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), none, { method: "venetian", folds: 5 });
  const cvClass = await Promise.all([2, 3].map((components) => pw.crossValidate(pw.pipeline(pw.plsda({ components })), classed, { method: "venetian", folds: 5 })));
  const [near, far] = [3, 7].map((m) => Float64Array.from(cal.y, (v, i) => v + ((i % m) - (m - 1) / 2) / 10));
  // One reference per batch, for the functions that want replicates to agree.
  const agree = (d) => new pw.Dataset({ ...d, y: Float64Array.from(batch, (b) => Number(b.slice(1))) });
  const list = (d, groups) => (groups === true ? d.groups : groups); // where true is not taken
  const foldIds = lab.map((v) => v - 1); // a batch lies in one lab
  const statistic = async (d) => d.y[0] + 2 * d.y[1];
  const quick = { numPermutations: 20, direction: "minimize" };
  /** name: [the call on `d` with `groups` (true, a list or a name), the error of true without groups: null where true is not taken]. */
  const takers = {
    "makeSplits(), groups": [(d, groups) => pw.makeSplits(d, { method: "group", numFolds: 5, groups }), "INVALID_OPTION"],
    "makeSplits(), labels": [(d, groups) => pw.makeSplits(d, { method: "stratified", numFolds: 4, labels: list(d, groups) }), null],
    "groupCenter()": [async (d, groups) => { const f = await pw.groupCenter().fit(d, { groups: list(d, groups) }); return [(await f.transform(d, { groups: list(d, groups) })).X, (await f.inverseTransform(d, { groups: list(d, groups) })).X, f.describe()]; }, null],
    "permutationTest(), groups": [(d, groups) => pw.permutationTest(statistic, d, { ...quick, groups }), "NO_GROUPS"],
    "permutationTest(), exchangeabilityBlocks": [(d, groups) => pw.permutationTest(statistic, d, { ...quick, exchangeabilityBlocks: list(d, groups) }), null],
    "randomizationTest()": [(d, groups) => pw.randomizationTest(d, near, far, { groups, numPermutations: 99 }), "NO_GROUPS"],
    "kernelTwoSampleTest()": [(d, groups) => pw.kernelTwoSampleTest(d.take(d.ids.map((_, i) => i).filter((i) => lab[i] < 4)), d.take(d.ids.map((_, i) => i).filter((i) => lab[i] > 3)), typeof groups === "string" ? { referenceSpecimenIds: groups, newSpecimenIds: groups, numPermutations: 99 } : { referenceSpecimenIds: list(d, groups).filter((_, i) => lab[i] < 4), newSpecimenIds: list(d, groups).filter((_, i) => lab[i] > 3), numPermutations: 99 }), null],
    "regressionStatistics(), specimenIds": [(d, groups) => pw.regressionStatistics(agree(d), near, { specimenIds: list(d, groups) }), null],
    "pairedModelComparison(), specimenIds": [(d, groups) => pw.pairedModelComparison(agree(d), { ids: d.ids, values: near }, { ids: d.ids, values: far }, { specimenIds: groups }), "NO_GROUPS"],
    "pairedModelComparison(), batches": [(d, groups) => pw.pairedModelComparison(d, { ids: d.ids, values: near }, { ids: d.ids, values: far }, { batches: groups }), "NO_GROUPS"],
    "pairedClassifierComparison()": [(d, groups) => pw.pairedClassifierComparison(...cvClass, { dataset: withClasses(d, batch.map(() => "high")), specimenIds: list(d, groups) }), null],
    "plsPathSearch()": [(d, groups) => pw.plsPathSearch([[]], [1, 2], d, { groups, foldIds }), "INVALID_OPTION"],
    "plsdaPathSearch()": [(d, groups) => pw.plsdaPathSearch([[]], [1, 2], withClasses(d, classed.classes), { groups, foldIds }), "INVALID_OPTION"],
    "screenPLS()": [(d, groups) => pw.screenPLS({ prep: [null, pw.snv()] }, [1, 2], d, { groups }), "INVALID_OPTION"],
    "summarizeWorkflow()": [(d, groups) => pw.summarizeWorkflow(fitted, d, { groups }), "INVALID_OPTION"],
    "bootstrapPLS()": [(d, groups) => pw.bootstrapPLS(pw.pipeline(pw.pls({ components: 2 })), d, { groups, resample: "groups", numBootstraps: 50 }), "NO_GROUPS"],
    "bootstrapPCA()": [(d, groups) => pw.bootstrapPCA({ components: 2 }, d, { groups, resample: "groups", numBootstraps: 50 }), "NO_GROUPS"],
    "mccvOutlierMap()": [(d, groups) => pw.mccvOutlierMap(2, d, { groups, numResamples: 20 }), "NO_GROUPS"],
    "nextReferenceSample()": [(d, groups) => { const [a, b] = [0, 1].map((side) => cal.ids.flatMap((_, i) => (lab[i] < 4 === (side === 0) ? [i] : []))); const of = (rows) => (typeof groups === "string" ? groups : rows.map((i) => list(d, groups)[i])); return pw.nextReferenceSample(d.take(a), agree(d).take(a), d.take(b), agree(d).take(b), { calibrationGroups: of(a), poolGroups: of(b) }); }, null],
    "selectAssayBatch()": [(d, groups) => pw.selectAssayBatch(d, d, list(d, groups), { batchSize: 3 }), null],
    "loadingSpaceStandardization()": [async (d, groups) => { const f = await pw.loadingSpaceStandardization({ numComponents: 1, polynomialOrder: 1 }).fit(d, { sampleIds: list(d, groups), temperature: foldIds.map((_, i) => 20 + 10 * batch.slice(0, i).filter((b) => b === batch[i]).length) }); return [f.design, f.loadingsAt(25)]; }, null],
    "screenPLSDA()": [(d, groups) => pw.screenPLSDA({ prep: [null] }, [1, 2], withClasses(d, batch.map((b) => (b < "b5" ? "low" : "high"))), { groups, method: "stratified" }), "INVALID_OPTION"],
    "selectionStability()": [(d, groups) => pw.selectionStability((train) => [0, 1 + (Math.round(train.y[0]) % 5)], d, { numResamples: 6, groups }), "INVALID_OPTION"],
  };
  for (const [name, [run, code]] of Object.entries(takers)) {
    const want = await outcome(() => run(none, batch));
    const wrong = [];
    const expects = async (what, d, groups, ok, against = "") => {
      const text = await outcome(() => run(d, groups));
      if (!ok(text)) wrong.push(`${what}: ${apart(text, against)}`);
    };
    for (const [what, d, groups] of [["the name", none, "Batch"], ["the name of the dataset's groups", own, "Batch"], ["true", own, true], ["the name beside other groups", byLab, "Batch"]]) await expects(what, d, groups, (text) => text === want && /^[{[]/.test(text), want);
    const replaced = await outcome(() => run(none, digit));
    await expects("the name of groups that were replaced", spread, "Batch", (text) => text === replaced, replaced);
    if (code) await expects("true without groups", none, true, (text) => text.startsWith(`${code}: `) && /true needs a (reference )?dataset with groups/.test(text));
    await expects("40 letters", none, "b".repeat(cal.rows), (text) => text.startsWith('NO_COLUMN: There is no column "bbb'));
    await expects("a missing entry", none, "One", (text) => text === `MISSING_LABEL: 1 row has no One (${cal.ids[4]}); every row needs one here.`);
    check(`${name}: the name of a column = its list${code ? " = true" : ""}`, !wrong.length, wrong.join("\n         "));
  }
  const failing = async (what, run, code, ...words) => { const text = await outcome(run); check(what, text.startsWith(`${code}: `) && words.every((word) => text.includes(word)), text.slice(0, 400)); };
  await failing("seven missing entries: five rows are named", () => pw.makeSplits(none, { method: "group", numFolds: 3, groups: "Seven" }), "MISSING_LABEL", "7 rows have no Seven (", "and 2 more)");
  await failing("a name without a dataset", () => pw.makeSplits(40, { method: "group", groups: "Batch" }), "INVALID_OPTION", "name of a column", "Batch");
  same("numbers and times of a column: the splits of the list", await pw.makeSplits(none, { method: "group", numFolds: 5, groups: "Lab" }), await pw.makeSplits(none, { method: "group", numFolds: 5, groups: lab }));
  {
    // Groups are text ("10" before "2"), a number column goes by value, as lists of either always did.
    const eleven = cal.ids.map((_, i) => 1 + (i % 11));
    const num = cal.withSamples([{ name: "Num", values: eleven }]);
    const draws = async (d, groups) => (await pw.bootstrapPLS(pw.pipeline(pw.pls({ components: 2 })), d, { groups, resample: "groups", numBootstraps: 50 })).resampleIndices;
    const [byValue, byText] = [await draws(num, eleven), await draws(num, eleven.map(String))];
    same("a number column goes by value, the groups made of it as text", [said(await draws(num, "Num")) === said(byValue), said(await draws(num.withGroups("Num"), true)) === said(byText), said(byValue) === said(byText)], [true, true, false]);
  }
  const moments = pw.datasets.withClasses(none, batch).withSamples([{ name: "Seen", type: "time", values: cal.ids.map((_, i) => (i % 2 ? "2026-01-31T14:05Z" : "2026-01-31 15:05+01:00")) }]);
  same("one moment written in two ways is one group", [new Set(moments.withGroups("Seen").groups)].map((set) => [...set]), [["2026-01-31 14:05Z"]]);

  // Two parts of a dataset, and models that keep their groups.
  {
    const run = async (d, groups) => { const f = await pw.splitConformal(line, { coverage: 0.8, groups }).fit(d); return f.predict(test); };
    const want = await outcome(() => run(own, true));
    check("splitConformal(): the name of a column = true", want.startsWith("{") && [await outcome(() => run(none, "Batch")), await outcome(() => run(byLab, "Batch"))].every((text) => text === want) && (await outcome(() => run(none, false))) !== want, apart(await outcome(() => run(byLab, "Batch")), want));
    const parts = async (d, options, more) => { const f = await pw.splitConformal(line, { coverage: 0.8, ...options }).fitCalibration(d.take([...foldIds.keys()].filter((i) => lab[i] < 4)), d.take([...foldIds.keys()].filter((i) => lab[i] > 3)), more); return f.predict(test); };
    const wanted = await outcome(() => parts(own, { groups: true }));
    check("... and with a calibration set of its own", wanted.startsWith("{") && (await outcome(() => parts(none, { groups: "Batch" }))) === wanted && (await outcome(() => parts(none, {}, { calibrationGroups: "Batch" }))) === (await outcome(() => parts(own, {}, { calibrationGroups: true }))), wanted.slice(0, 300));
    await failing("... groups on both sides", () => pw.splitConformal(line, { coverage: 0.8, groups: "Batch" }).fitCalibration(none.take([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]), none.take([20, 21, 22, 23, 24, 25, 26, 27, 28, 29])), "GROUP_LEAKAGE", "disjoint");
    await failing("... no such column", () => run(none, "Batches"), "NO_COLUMN", "Batches");
    const team = async (d, groups) => { const f = await pw.predictionEnsemble([pw.pls({ components: 2 }), pw.pls({ components: 4 })], { cvWeighting: true, groups }).fit(d); return [f.memberWeights, (await f.predict(test)).values]; };
    const members = await outcome(() => team(own, true));
    check("predictionEnsemble(): the name of a column = true", members.startsWith("[") && (await outcome(() => team(none, "Batch"))) === members && (await outcome(() => team(byLab, "Batch"))) === members, members.slice(0, 300));
  }

  console.log("\nSelectors that draw whole groups: groupField\n");
  const uve = (groupField = "Batch") => pw.mcuveSelector({ topK: 9, numResamples: 20, numComponents: 2, groupField });
  const cars = (groupField = "Batch") => pw.carsSelector({ numIterations: 6, numComponents: 2, groupField });
  const chain = (...steps) => pw.pipeline(...steps, pw.pls({ components: 2 }));
  const rounded = async (f) => [(await f.predict(test)).values ?? (await f.predict(test))];
  for (const [name, step] of [["mcuveSelector", uve], ["carsSelector", cars]]) {
    const routes = {
      "fit()": async (d, field) => { const f = await chain(pw.snv(), step(field)).fit(d); return rounded(f); },
      "crossValidate()": async (d, field) => (await pw.crossValidate(chain(step(field)), d, { method: "venetian", folds: 4 })).predictions ?? (await pw.crossValidate(chain(step(field)), d, { method: "venetian", folds: 4 })),
      "gridSearch()": (d, field) => pw.gridSearch(({ k }) => pw.pipeline(step(field), pw.pls({ components: k })), [{ k: 1 }, { k: 2 }], d, { method: "venetian", folds: 4 }),
      "screenPLS()": (d, field) => pw.screenPLS({ sel: [null, step(field)] }, [1, 2], d, { method: "venetian", folds: 4 }),
      "mccvOutlierMap()": (d, field) => pw.mccvOutlierMap(chain(step(field)), d, { numResamples: 20 }),
      "splitConformal()": async (d, field) => rounded(await pw.splitConformal(chain(step(field)), { coverage: 0.8 }).fit(d)),
    };
    for (const [route, run] of Object.entries(routes)) {
      const want = await outcome(() => run(own, "Batch"));
      const got = [await outcome(() => run(none, "Batch")), await outcome(() => run(byLab, "Batch"))];
      check(`${name} in ${route}: a column = the dataset's groups`, /^[{[]/.test(want) && got.every((text) => text === want), got.map((text) => apart(text, want)).join("\n         "));
    }
  }
  same("... and another column gives another draw", (await outcome(async () => rounded(await chain(uve("Lab")).fit(own)))) === (await outcome(async () => rounded(await chain(uve("Batch")).fit(own)))), false);
  await failing("... a name that is not there", () => chain(uve("Lot")).fit(own), "INVALID_OPTION", 'groupField "Lot" is not this dataset\'s groups (they are called "Batch").', "Its columns are");
  await failing("... with no groups either", () => chain(cars("Lot")).fit(none), "NO_GROUPS", "Supply row-aligned training group labels (Lot): this dataset has no groups.", "Its columns are");
  await failing("... two columns in one pipeline", () => chain(uve("Lab"), cars("Batch")).fit(none), "INVALID_OPTION", '"Lab"', '"Batch"', "withGroups()");
  await failing("... a column beside a step that reads the groups", () => chain(pw.groupCenterStep(), uve("Lab")).fit(own), "INVALID_OPTION", "GroupCenter", '"Lab"', "withGroups()");

  console.log("\nRows that belong together, on both sides of a split\n");
  {
    // Three scans of each of 14 samples, numbered by the reader; the same with the samples as the groups.
    const scans = [0, 1, 2].flatMap((scan) => cal.ids.slice(0, 14).map((id, i) => [id, cal.y[i], ...cal.X.slice(i * cal.cols, (i + 1) * cal.cols).map((v, j) => v + 1e-4 * Math.sin(7 * scan + 3 * i + j))].join(",")));
    const numbered = pw.datasets.fromTable([["SampleID", "y", ...cal.axis].join(","), ...scans].join("\n"), { response: "y", repeatedIds: "number" });
    const samples = numbered.withGroups("SampleID");
    const pairs = numbered.withoutSamples("SampleID").withSamples([{ name: "S", values: numbered.ids.map((id) => id.split("#")[0]) }]);
    const folds = { method: "kfold", folds: 5 };
    const told = async (run) => { try { return (await run()).warnings; } catch (error) { return `${error.code}: ${error.message}`; } };
    /** The warning of split groups, but for how to mend it. */
    const cut = (warnings) => Array.isArray(warnings) && warnings.map((text) => text.replace(/ Use .*$/, ""));
    const by = (field) => pw.pipeline(cars(field), pw.pls({ components: 2 }));
    const classes = (d) => withClasses(d, (row) => (row.reference > 12 ? "high" : "low"));
    const routes = {
      "crossValidate()": (d, field) => pw.crossValidate(field ? by(field) : line, d, folds),
      "crossValidate({ splits })": async (d, field) => pw.crossValidate(field ? by(field) : line, d, { splits: await pw.makeSplits(d, { method: "holdout", numRepeats: 2 }) }),
      "gridSearch()": (d, field) => pw.gridSearch(({ k }) => pw.pipeline(field ? cars(field) : pw.snv(), pw.pls({ components: k })), { k: [1, 2] }, d, folds),
      "permutationTest()": (d, field) => pw.permutationTest(field ? by(field) : line, d, { numPermutations: 2, cv: folds }),
      "screenPLS()": (d, field) => pw.screenPLS({ s: [field ? cars(field) : pw.snv()] }, [1, 2], d, folds),
      "predictionEnsemble()": (d, field) => pw.crossValidate(pw.predictionEnsemble([pw.pls({ components: 1 }), pw.pls({ components: 2 })], { cvWeighting: true, ...(field ? { groups: field } : {}) }), d, folds),
      "splitConformal()": (d, field) => pw.splitConformal(field ? by(field) : line, { coverage: 0.8 }).fit(d),
    };
    const plain = {
      "intervalPLSSearch()": (d) => pw.intervalPLSSearch(d, { width: 10, step: 10, components: [1, 2], ...folds }),
      "plsda()": (d) => pw.crossValidate(pw.pipeline(pw.plsda({ components: 2 })), classes(d), folds),
      "knn()": (d) => pw.crossValidate(pw.pipeline(pw.knn({ neighbors: 3 })), classes(d), folds),
      "bootstrapPLS()": (d) => pw.bootstrapPLS(pw.pipeline(pw.pls({ components: 2 })), d, { numBootstraps: 50 }),
    };
    for (const [name, run] of Object.entries({ ...routes, ...plain })) {
      const want = cut(await told(() => run(samples)));
      const got = await told(() => run(numbered));
      check(`${name}: scans numbered by the reader are warned of as groups are`, want.length === 1 && want[0].includes("SampleID") && said(cut(got)) === said(want) && !got.some((text) => text.includes("groups: true")), said([got, want]));
      if (!routes[name]) continue;
      const named = await told(() => run(pairs, "S"));
      check("... and rows of a column that the pipeline draws by", said(cut(named)) === said(want.map((text) => text.replaceAll("SampleID", "S"))), said([named, want]));
      same("... which only it says", await told(() => run(pairs)), []);
    }
    same("nothing is said when whole samples are held out", [await told(() => pw.crossValidate(line, samples, { method: "groups" })), await told(() => pw.crossValidate(by("S"), pairs.withGroups("S"), { method: "groups" })), await told(() => pw.splitConformal(line, { coverage: 0.8, groups: "SampleID" }).fit(numbered)), await told(() => pw.crossValidate(line, numbered.where("id", (id) => !/#[23]$/.test(id)), folds))], [[], [], [], []]);
    same("... and once where the groups say the same as SampleID", (await told(() => pw.crossValidate(line, new pw.Dataset({ ...numbered, groups: numbered.column("SampleID").values.map((id) => `x${id}`), groupName: "Vial" }), folds))).length, 1);
    const nested = (d, field, more = folds) => pw.nestedValidate((train, inner) => pw.gridSearch(({ k }) => pw.pipeline(cars(field), pw.pls({ components: k })), { k: [1, 2] }, train, inner), d, more);
    const whole = { foldIds: pairs.column("S").values.map((id) => Number(id.slice(1)) % 3) };
    for (const [what, more] of [["the outer folds", folds], ["the inner folds", whole]]) check(`nestedValidate(): ${what} split a column that the model draws by`, /^NESTED_GROUP_LEAKAGE: .*"S".*withGroups\("S"\)/.test(await told(() => nested(pairs, "S", more))), said(await told(() => nested(pairs, "S", more))));
    same("... and with whole groups it is as with the dataset's", await told(() => nested(pairs.withGroups("S"), "S", { method: "groups" })), []);
    const rows = await told(() => nested(numbered, "", folds));
    check("... scans split by both are warned of", rows.length === 2 && rows[0].includes("(SampleID)") && rows[1].startsWith("Inner folds: "), said(rows));
  }

  console.log("\nwithGroups() and withClasses() by name\n");
  const at = (d) => ({ groups: d.groups?.slice(0, 3) ?? null, name: d.groupName, columns: d.samples?.names ?? null });
  same("withGroups(): text of the entries, under the column's name", at(none.withGroups("Lab")), { groups: lab.slice(0, 3).map(String), name: "Lab", columns: none.samples.names });
  check("... the dataset itself is as it was", none.groups === null && own.X === none.X && said(own.samples.columns) === said(none.samples.columns));
  const named = new pw.Dataset({ ...cal, samples: null, groups: digit, groupName: "digit" }).withSamples([{ name: "Lab", values: lab }]);
  same("... the groups that were there stay as a column", [at(named.withGroups("Lab")), named.withGroups("Lab").column("digit").values], [{ groups: lab.slice(0, 3).map(String), name: "Lab", columns: ["Lab", "digit"] }, digit]);
  same("... and back again", at(named.withGroups("Lab").withGroups("digit")), { groups: digit.slice(0, 3), name: "digit", columns: ["Lab", "digit"] });
  same("... under a free name when other entries have theirs", at(spread.withGroups("Lab")), { groups: lab.slice(0, 3).map(String), name: "Lab", columns: [...none.samples.names, "Batch_1"] });
  same("... a column keeps its type when it is also the groups", [none.withGroups("Lab").column("Lab").type, spread.column("Batch").values.slice(0, 3)], ["number", digit.slice(0, 3)]);
  refused("... a row without an entry", () => none.withGroups("One"), "MISSING_LABEL", cal.ids[4]);
  refused("... no such column", () => none.withGroups("Lot"), "NO_COLUMN", "Lot");
  refused("... no name", () => none.withGroups(), "INVALID_OPTION");
  same("{ method: \"groups\" } then leaves one out", await outcome(() => pw.crossValidate(line, own, { method: "groups" })), await outcome(() => pw.crossValidate(line, new pw.Dataset({ ...none, groups: batch, groupName: "Batch" }), { method: "groups" })));
  same("withClasses(): the entries of a column, under its name", [withClasses(none, "Batch")].map((d) => [d.classes, d.className])[0], [batch, "Batch"]);
  same("... whole numbers stay numbers; { name } gives another name", [withClasses(none, "Lab", { name: "lab" })].map((d) => [d.classes, d.className])[0], [lab, "lab"]);
  same("... the classes that were there stay as a column", withClasses(classed, "Lab").column("class").values, classed.classes);
  refused("... a row without an entry", () => withClasses(none, "One"), "MISSING_LABEL", cal.ids[4]);
  refused("... letters", () => withClasses(none, "b".repeat(40)), "NO_COLUMN");

  console.log("\nSplits in the order of time: orderBy\n");
  // `data` stands shuffled; At says when each row was measured.
  const when = (row) => cal.column("At").values[row];
  const inOrder = cal.take(cal.ids.map((_, i) => i).sort((a, b) => when(a) - when(b)));
  const ids = (d, { splits }) => splits.map(({ trainIndices, testIndices, gapIndices }) => [trainIndices, testIndices, gapIndices ?? []].map((rows) => Array.from(rows, (i) => d.ids[i])));
  const design = { method: "time", numFolds: 4, initialTrainSize: 12, testSize: 6, gap: 2 };
  const byTime = await pw.makeSplits(cal, { ...design, orderBy: "At" });
  check("no training row is later than a test row", byTime.splits.every(({ trainIndices, testIndices }) => Math.max(...Array.from(trainIndices, when)) < Math.min(...Array.from(testIndices, when))));
  const sorted = await pw.makeSplits(inOrder, design);
  same("the splits of the dataset put in order, by id", [ids(cal, byTime), byTime.orderBy, byTime.warnings], [ids(inOrder, sorted), "At", []]);
  same("... and how often each row is tested", cal.ids.map((id, i) => [id, byTime.testCounts[i]]), cal.ids.map((id) => [id, sorted.testCounts[inOrder.ids.indexOf(id)]]));
  check("... without the option the rows count as they stand, and nothing is added", !("orderBy" in sorted) && !("warnings" in sorted) && said(ids(cal, await pw.makeSplits(cal, design))) !== said(ids(cal, byTime)));
  const runs = cal.withSamples([{ name: "Run", values: cal.ids.map((_, i) => `R${1 + Math.floor((shuffled.length && when(i) - ms(2026, 0, 1)) / 86400000 / 8)}`) }]);
  const ofRuns = await pw.makeSplits(runs, { method: "group-time", numFolds: 2, groups: "Run", orderBy: "At" });
  check("group-time: whole runs, the later ones tested", ofRuns.splits.every(({ trainIndices, testIndices }) => Math.max(...Array.from(trainIndices, when)) < Math.min(...Array.from(testIndices, when)) && !Array.from(trainIndices).some((i) => Array.from(testIndices).some((k) => runs.column("Run").values[i] === runs.column("Run").values[k]))));
  same("... ordered by the run names: R2 before R10", ids(runs, await pw.makeSplits(runs, { method: "group-time", numFolds: 2, groups: "Run", orderBy: "Run", orderAs: "label" })).map((parts) => parts.map((part) => part.slice().sort())), ids(runs, ofRuns).map((parts) => parts.map((part) => part.slice().sort())));
  await failing("... batches that come back later", () => pw.makeSplits(none, { method: "group-time", numFolds: 2, groups: "Batch", orderBy: "At" }), "INVALID_SPLIT", "In the order of At", "InvalidGroupTimeOrder");
  const days = cal.withSamples([{ name: "Day", type: "time", values: cal.ids.map((_, i) => `2026-01-0${1 + Math.floor(((7 * i) % 40) / 10)}`) }]);
  const tied = await pw.makeSplits(days, { method: "time", numFolds: 3, initialTrainSize: 15, testSize: 5, orderBy: "Day" });
  check("equal times on both sides of a cut are said", tied.warnings.length === 1 && tied.warnings[0].startsWith("Splits 1 (2026-01-02), 3 (2026-01-03): "), said(tied.warnings));
  const windows = { method: "time", numFolds: 3, initialTrainSize: 10, testSize: 10 };
  // The entries of 40 rows, ten rows each, in the order they were measured.
  const quarters = (...names) => cal.ids.map((_, i) => names[Math.floor(i / 10)]);
  const order = (values, more, as) => pw.makeSplits(as === "groups" ? new pw.Dataset({ ...cal, groups: values, groupName: "When" }) : cal.withSamples([{ name: "When", values }]), { ...windows, orderBy: "When", ...more });
  await failing("a row without a time", () => pw.makeSplits(none, { method: "time", orderBy: "One" }), "MISSING_LABEL", cal.ids[4]);
  for (const as of ["a column", "groups"]) for (const names of [["31/01/2026", "01/02/2026", "02/02/2026", "03/02/2026"], ["11/2025", "12/2025", "01/2026", "02/2026"], ["Q3 25", "Q4 25", "Q1 26", "Q2 26"], ["Autumn 2025", "Winter 2025", "Spring 2026", "Summer 2026"], ["Tag 3", "Tag 10", "Tag 1", "Tag 2"], ["1.1", "1.2", "1.9", "1.10"], ["1.2", "1.3", "1.9", "1.11"]])
    await failing(`text is no order in time by itself, as ${as}: ${names.join(", ")}`, () => order(quarters(...names), {}, as), "INVALID_ORDER", "When", "orderAs: ", '"label"');
  const tested = async (...call) => { const { splits, warnings } = await order(...call); return [splits.map(({ trainIndices, testIndices }) => [trainIndices.length, [...new Set(testIndices.map((i) => Math.floor(i / 10)))]]), warnings]; };
  for (const as of ["a column", "groups"]) {
    same(`{ orderAs } says it, for ${as}: lots as labels, or by value`, [await tested(quarters("1.10", "1.2", "1.9", "1.1"), { orderAs: "label" }, as), await tested(quarters("1.4", "1.2", "1.9", "1.10"), { orderAs: "number" }, as)], [[[[10, [1]], [20, [2]], [30, [0]]], []], [[[10, [1]], [20, [0]], [30, [2]]], []]]);
    same("... times by the moment", await tested(quarters("2026-01-31T14:05", "2026-01-31 09:00", "2026-02-01", "2025-12-31"), { orderAs: "time" }, as), [[[10, [1]], [20, [0]], [30, [2]]], []]);
  }
  same("numbers go by value, also those that are days or months", [await tested(quarters(281125, 151225, 50126, 20226)), await tested(quarters(2025.9, 2025.10, 2025.11, 2025.12))], [[[[10, [2]], [20, [1]], [30, [0]]], []], [[[10, [2]], [20, [3]], [30, [0]]], []]]);
  const cut = async (names, orderAs) => (await order(quarters(...names), { orderAs })).warnings.map((line) => line.replace(/: the last.*/, ""));
  same("entries that are equal in the order on both sides of a cut are said, however they are written", [await cut(["2.0", "2", "3", "4"], "number"), await cut(["R2", "R02", "R3", "R3"], "label"), await cut(["2026-01-31 14:05", "2026-01-31T14:05", "2026-02-01", "2026-02-02"], "time"), await cut(["1", "2", "3", "4"], "number")], [["Split 1 (2.0, 2)"], ["Splits 1 (R2, R02), 3 (R3)"], ["Split 1 (2026-01-31 14:05, 2026-01-31T14:05)"], []]);
  await failing("orderAs without orderBy", () => pw.makeSplits(cal, { ...windows, orderAs: "label" }), "INVALID_OPTION", "orderBy");
  await failing("... with another word", () => pw.makeSplits(cal, { ...windows, orderBy: "At", orderAs: "text" }), "INVALID_OPTION", '"number", "time" or "label"');
  await failing("another method", () => pw.makeSplits(cal, { method: "venetian", orderBy: "At" }), "INVALID_OPTION", "orderBy", "venetian");
  await failing("no dataset", () => pw.makeSplits(40, { method: "time", orderBy: "At" }), "INVALID_OPTION", "dataset");
  await failing("no such column", () => pw.makeSplits(cal, { method: "time", orderBy: "Time" }), "NO_COLUMN", "Time");
}

console.log("\nCSV files, and datasets without a table\n");
{
  const { toCSV, fromCSV } = pw.datasets;
  same("beer: the fields it always had", [Object.keys(beer), Object.keys(JSON.parse(JSON.stringify(beer)))], Array(2).fill(["name", "axis", "axisName", "axisUnit", "responseName", "responseUnit", "X", "y", "ids", "roles", "sourceRows", "source", "groups", "groupName", "classes", "className"]));
  check("toCSV(): the same text with and without the option", toCSV(beer) === toCSV(beer, { samples: true }) && toCSV(beer) === toCSV(beer, {}));
  check("... and the columns only when asked for", toCSV(data) === toCSV(bare) && toCSV(data) !== toCSV(data, { samples: true }));
  check("... in list.map(toCSV) too", [beer, data].map(toCSV).join("|") === [toCSV(beer), toCSV(data)].join("|"));
  refused("a misspelled option", () => toCSV(beer, { sample: true }), "INVALID_OPTION", "sample");
  const back = fromCSV(toCSV(data, { samples: true }), { samples: data.samples.names });
  same("written and read back", [back.ids, columnsOf(back), back.column("Row").unit === "" && back.column("At").zone, back.responseName], [data.ids, columnsOf(data), "given", data.responseName]);
  const awkward = new pw.Dataset({ ...beer.take([0, 1]), groups: ["b1", "b2"], groupName: "Batch" }).withSamples([{ name: "Role", values: ["x", "y"] }, { name: "Batch", values: ["b1", "b2"] }, { name: "1200", values: [1, 2] }, { name: beer.responseName, values: [3, 4] }, { name: 'a "quoted", name', values: ["one, two", "line\nbreak"] }]);
  const header = toCSV(awkward.window(1100, 1102), { samples: true }).split("\n")[0];
  check("names that would read as another column get a new one; the groups are not written twice", header.startsWith('id,role,Role_1,1200_1,Original extract_1,"a ""quoted"", name",Batch,Original extract (% Plato),1100'), header);
  same("... and read back", [fromCSV(toCSV(awkward, { samples: true }), { response: "Original extract (% Plato)", samples: true })].map((d) => [d.groupName, d.groups, columnsOf(d)]), [["Batch", ["b1", "b2"], [
    { name: "Role_1", type: "text", values: ["x", "y"] }, { name: "1200_1", type: "number", values: [1, 2] }, { name: "Original extract_1", type: "number", values: [3, 4] }, { name: 'a "quoted", name', type: "text", values: ["one, two", "line\nbreak"] },
  ]]]);
}

{
  // Found with or without its unit, in both directions: { response: "Moist" } must read the reference values.
  const { toCSV, fromCSV } = pw.datasets;
  const three = [{ name: "Moist", values: [70, 80, 90] }, { name: "Moist (mg)", values: [7, 8, 9] }, { name: "Moist_1", values: [4, 5, 6] }];
  for (const [responseUnit, header] of [["%", "Moist_2,Moist_1 (mg),Moist_1,Moist (%)"], ["", "Moist_2,Moist_1 (mg),Moist_1,Moist"]]) {
    const d = made([[1, 2], [3, 4], [5, 6]], { responseName: "Moist", responseUnit, y: Float64Array.of(1, 2, 3) }).withSamples(three);
    const text = toCSV(d, { samples: true });
    const back = fromCSV(text, { response: d.responseName, samples: true });
    same(`a column called like the response, whose unit is "${responseUnit}"`, [text.split("\n")[0], Array.from(back.y), back.responseUnit, back.samples.columns.map(({ values }) => values)], [`id,role,${header},1000,1010`, [1, 2, 3], responseUnit, three.map(({ values }) => values)]);
  }
}

console.log("\nThe columns chosen in the page, read as chosen\n");
{
  const spectra = pw.datasets.fromCSV("id,1100,1102\nS1,1,2\nS2,2,3\nS3,3,5\nS4,5,8");
  /** A file of spectra, or a reference table, with these columns: { header: its entries }. */
  const readers = {
    "a file of spectra": [(columns) => ["id", ...Object.keys(columns), 1100, 1102].join(",") + ["S1", "S2", "S3", "S4"].map((id, i) => `\n${[id, ...Object.values(columns).map((cells) => cells[i]), i, i * i].join(",")}`).join(""), (text, options) => pw.datasets.fromCSV(text, options)],
    "a reference table": [(columns) => ["file", ...Object.keys(columns)].join(",") + ["S1", "S2", "S3", "S4"].map((id, i) => `\n${[id, ...Object.values(columns).map((cells) => cells[i])].join(",")}`).join(""), (text, options) => pw.datasets.withReferences(spectra, text, options)],
  };
  // The whole header first: else the values of "Moist (%)" were taken for those of "Moist", which stands after it.
  for (const [what, [write, read]] of Object.entries(readers)) {
    const text = write({ "Moist (%)": [1, 2, 3, 5], Moist: [6, 7, 8, 1], "Site (a)": ["x", "x", "y", "y"], Site: ["p", "q", "p", "q"], "MOIST (%)": [9, 9, 8, 8] });
    const got = ["Moist (%)", "Moist"].map((response) => read(text, { response, classes: "Site", group: "Site (a)" }));
    same(`${what}: the column that is called so, not one called so but for its unit`, got.map((d) => [Array.from(d.y), d.responseUnit, d.classes, d.groups]), [[[1, 2, 3, 5], "%", ["p", "q", "p", "q"], ["x", "x", "y", "y"]], [[6, 7, 8, 1], "", ["p", "q", "p", "q"], ["x", "x", "y", "y"]]]);
    same("... by its name without the unit where that is all there is", Array.from(read(write({ "Fat (%)": [1, 2, 3, 5], Moist: [6, 7, 8, 1] }), { response: "Fat" }).y), [1, 2, 3, 5]);
    const more = write({ Batch: [1, 1, 2, 2], Run: [1, 2, 1, 2], Note: ["a", "b", "c", "d"], "Fat (%)": [1, 2, 3, 5] });
    same("... { ignore }: as if they were not there", [read(more, { ignore: ["Run", "Note"] })].map((d) => [d.groupName, Array.from(d.y), d.classes ?? null, d.samples ?? null])[0], ["Batch", [1, 2, 3, 5], null, null]);
    refused("... one that is not there", () => read(more, { ignore: ["Runs"] }), "UNKNOWN_COLUMN", "Runs");
    refused("... no list", () => read(more, { ignore: "Run" }), "INVALID_OPTION", "ignore");
  }

  let seed = 20261225;
  const draw = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const KINDS = [["Batch", "Lot", "run"], ["Class", "label"], ["Moist (%)", "Fat (%)", "Temp", "BatchID"], ["Operator", "Site", "Note"], ["Nr"], ["Code"]];
  const ENTRIES = { number: () => [1.5 + draw(9), 2.5, 7.25, draw(9)], text: () => ["a", "b", "b", `c${draw(9)}`], counter: () => [1, 2, 3, 4], code: () => ["001", "002", "002", "003"] };
  const tally = { plain: 0, refused: 0, chosen: 0, wrong: [] };
  for (let k = 0; k < 1500; k++) {
    const columns = {};
    for (let n = 1 + draw(6); n > 0; n--) {
      const kind = draw(KINDS.length);
      const header = KINDS[kind][draw(KINDS[kind].length)];
      columns[header] = ENTRIES[kind === 3 ? "text" : kind === 4 ? "counter" : kind === 5 ? "code" : kind === 2 ? "number" : ["number", "text"][draw(2)]]();
    }
    const table = k % 2 === 1;
    const [write, read] = Object.values(readers)[Number(table)];
    const text = write(columns);
    const sides = columnsToChoose(text, table).columns;
    const facts = (d) => [d.responseName ? `${d.responseName}${d.responseUnit}` : null, d.groupName ?? null, d.className ?? null];
    const wanted = ({ response, group, classes }) => [response === null ? null : `${nameAndUnit(response).name}${nameAndUnit(response).unit}`, group, classes];
    // Without a choice: what the page says the reader takes, or that it cannot tell.
    const natural = resolved(sides, {});
    const got = caught(() => tally.plain++ < 0 || said(facts(read(text, {}))) !== said(natural && wanted(natural)) ? tally.wrong.push([text, "natural", natural]) : null);
    if (got.code !== "no error") {
      tally.refused++;
      // (A column of text, or none, as reference values: resolved() names it, and the page then has the reader's words.)
      const fails = natural && (natural.response === null || !["number", "counter"].includes(sides.find(({ header }) => header === natural.response).values));
      if (natural && !fails) tally.wrong.push([text, got.code, natural]);
    }
    // With one: any choice that the dialog can give.
    const free = sides.slice();
    const take = (test, chance) => {
      const at = free.findIndex((column) => test(column) && draw(4) < chance);
      return at < 0 ? null : free.splice(at, 1)[0].header;
    };
    const choice = { response: take(({ values }) => values === "number" || values === "counter", 3), group: take(() => true, 2), classes: take(() => true, 1), samples: [], other: [], leftOut: [] };
    if (choice.response === null && choice.classes === null) continue;
    for (const { header } of free) choice[["samples", "other", "leftOut"][draw(3)]].push(header);
    for (const all of [false, true]) {
      const options = optionsFor(sides, choice, all);
      const error = caught(() => {
        const d = read(text, options);
        if (said(facts(d)) !== said(wanted(choice)) || said((d.samples?.names ?? []).slice().sort()) !== said(choice.samples.slice().sort())) tally.wrong.push([text, options, facts(d), choice]);
      });
      if (error.code !== "no error") tally.wrong.push([text, options, error.code, error.message]);
      tally.chosen++;
    }
  }
  check(`1,500 files drawn at random (${tally.refused} refused without a choice): each read as the page says, and ${tally.chosen} choices read as chosen`, tally.wrong.length === 0 && tally.refused > 200 && tally.chosen > 2000, said(tally.wrong.slice(0, 3)));
}

console.log(failures ? `\n${failures} of ${checks} checks FAILED.` : `\nAll ${checks} checks of the samples passed.`);
process.exit(failures ? 1 : 0);
