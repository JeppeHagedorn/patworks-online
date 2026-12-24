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
//    against NumPy (samples_reference.json, tools/make_samples_reference.py).
//
// Every comparison is exact, but for the averages: 1e-12 of the value, the
// tolerance of PATworks' test.
//
//   node tools/check_samples.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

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
  check("two entries that are one number are said, for they may be lots", lots().source.notes?.length === 1 && /Lot is read as numbers, so "1\.1" and "1\.10" are one entry/.test(lots().source.notes[0]), said(lots().source.notes));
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
  check("more rows: left out", new pw.Dataset({ ...data, ids: [...data.ids, "new"], X: new Float64Array(data.X.length + data.cols), y: new Float64Array(data.rows + 1) }).samples === null);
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
  const source = readFileSync(root + "web/patworks.js", "utf8");
  const silent = [];
  for (let at = source.indexOf("new Dataset({"); at >= 0; at = source.indexOf("new Dataset({", at + 1)) {
    let depth = 0;
    let end = at + "new Dataset(".length;
    do depth += { "{": 1, "}": -1 }[source[end++]] ?? 0; while (depth);
    const call = source.slice(at, end);
    if (/\{ ?\s*\.\.\.(this|\w*[dD]ataset|data|input|target)\b/.test(call) && /[{,]\s*ids\s*[:,}]/.test(call.replace(/ids: \w+\.ids\b/g, "")) && !/\bsamples\b/.test(call)) silent.push(source.slice(0, at).split("\n").length);
  }
  same("web/patworks.js: every dataset made with new ids says what its samples are (lines)", silent, []);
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
  for (const [name, column] of [["number", "Number"], ["sample", "Sample"], ["time", "Time"]]) same(`sortBy a column of ${{ number: "numbers", sample: "names (R2 before R10)", time: "times" }[name]}: equal entries as they stand`, d.sortBy(column).ids, order[name].map((row) => `row${row}`));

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
  refused("... days nobody can put in order", () => five.withSamples([{ name: "Day", values: ["31/01/2026", "01/02/2026", "02/02/2026", "03/02/2026", "04/02/2026"] }]).sortBy("Day"), "INVALID_ORDER", "31/01/2026");

  // One entry is enough: the reader leaves such a column as text, and natural order would put the others around it.
  const ordered = (...values) => made(values.map((_, i) => [i, i])).withSamples([{ name: "When", type: "text", values }]).sortBy("When").column("When").values;
  for (const [what, values, ...words] of [
    ["the name of a month (31-Jan-2026)", ["05-Jan-2026", "02-Feb-2026", "15-Jan-2026"], '"05-Jan-2026"', "name of a month"],
    ["", ["31-Jan-26"], "month"], ["", ["31Jan2026"], "month"], ["", ["January 31, 2026"], "month"], ["", ["Jan 2026"], "month"], ["", ["2026-Jan-31"], "month"], ["", ["31. januar 2026"], "month"], ["", ["12-okt-2026"], "month"], ["", ["Jan", "Feb", "Mar"], "months or days"],
    ["one such date among names", ["R1", "R2", "R3 of 5 Mar"], "R3 of 5 Mar"],
    ["hours with AM and PM", ["9:05 AM", "1:00 PM", "8:00 AM"], '"9:05 AM"', "14:05"], ["", ["9 a.m.", "x"], "AM or PM"],
    ["days of which one is written in another way", ["15/01/2026", "02/02/2026", "ca. 05/03/2026"], '"15/01/2026"', "which number is the day"], ["", ["ca. 05/03/2026", "2026-01-31"], "ca. 05/03/2026"], ["", ["15.1.26", "not noted"], "15.1.26"],
    ["dates of which one is not noted", ["2026-01-31", "2026-02-01", "not noted"], "some entries are dates", '"not noted"'], ["", ["20260131", "n.n."], "20260131"],
    ["dates written in two ways", ["2026-01-31", "2026/01/05"], "several ways"],
    ["hours of which one is not noted", ["9:05", "13:00", "not noted"], "hours", '"not noted"'],
    ["numbers of which one is not noted", ["0.5", "0.25", "not noted"], "some entries are numbers", '"not noted"'],
    ["a time zone in some of them", ["2026-01-31T14:05Z", "2026-01-31 14:05 late"], "time zone"],
    ["months before their years", ["11/2025", "12/2025", "01/2026"], '"01/2026" would come before "11/2025"', "2025-12"], ["", ["12.2025", "01.2026"], "against their years"], ["", ["Q4 2025", "Q1 2026"], "against their years"], ["", ["W50 2025", "W2 2026"], "against their years"], ["", ["KW 50/2025", "KW 2/2026"], "against their years"], ["", ["28 listopada 2025", "9 stycznia 2026"], "against their years"],
    ["... of which one is not noted", ["11/2025", "not noted"], "some entries are dates"],
    ["days without a year", ["28.11.", "12.12.", "09.01."], '"28.11."', "which number is the day"], ["", ["31012026", "15022026"], "which number is the day"],
    ["days as English says them", ["28th November", "9th January"], '"28th November"', "name of a month"], ["", ["2nd of May"], "month"], ["", ["May 2nd"], "month"],
    ["months in other languages", ["28 novembre", "9 janvier"], "month"], ["", ["1er f\u00e9vr. 2026"], "month"], ["", ["2. M\u00e4rz"], "month"], ["", ["2. Ma\u0308rz"], "month"], ["", ["Januar 2026", "Februar 2026"], "month"], ["", ["4 de enero de 2026"], "month"], ["", ["enero", "febrero"], "months or days"],
    ["numbers with a unit of which one is not noted", ["0.5 h", "0.25 h", "not noted"], '"0.25 h"', '"not noted"'],
    ["times in several units", ["30 min", "1 h", "2 h"], "several units"], ["", ["0.5 mg", "0.25 mg", "1 g"], "several units"],
    ["a comma that may be either mark", ["1,200", "900"], '"1,200"', "decimal mark"],
    ["lots that are one number", ["1.1", "1.2", "1.9", "1.10", "1.11"], '"1.10" beside "1.1"', "L1.10"], ["", ["1.2", "1.9", "1.10", "1.11"], '"1.10" beside "1.2"'], ["", ["1.10a", "1.9a"], '"1.10a" beside "1.9a"'], ["", ["0.50", "0.5", "0.25"], '"0.50" beside "0.5"'],
    ["one quantity in two units", ["500 mg", "1 g"], "several units"], ["", ["1 L", "500 ml", "blank"], "several units"], ["", ["1 kilogram", "500 g"], "several units"], ["", ["5 g/l", "800 mg/l"], "several units"], ["", ["1 %", "500 ppm"], "several units"], ["", ["20 \u00b0C", "68 \u00b0F"], "several units"], ["", ["1 bar", "200 kPa"], "several units"],
    ["a number without its unit", ["0.5 h", "0.25"], '("0.5 h") and some have none ("0.25")'], ["", ["-5 \u00b0C", "-10"], "have none"],
    ["a comma that parts thousands and is a decimal mark", ["1,234.5", "0,5"], "decimal marks in some entries"], ["", ["1.234,5", "0.5"], "decimal marks in some entries"],
  ]) refused(`${what || "..."}${what ? "" : ` ${values.join(", ")}`} cannot be ordered`, () => ordered(...values), "INVALID_ORDER", "When is text", ...words);
  same("... names, codes, hours of the day and dates with more behind them can", [ordered("R10", "R2", "Mar", "May"), ordered("1.10", "1.2b", "1.1"), ordered("13:00", "9:05"), ordered("2026-01-31 run 10", "2026-01-31 run 2", "2026-01-05"), ordered("Set 10", "Set 2", "Decanter 3"), ordered("5 ampoules", "10 ampoules")], [["Mar", "May", "R2", "R10"], ["1.1", "1.2b", "1.10"], ["9:05", "13:00"], ["2026-01-05", "2026-01-31 run 2", "2026-01-31 run 10"], ["Decanter 3", "Set 2", "Set 10"], ["5 ampoules", "10 ampoules"]]);
  same("... text that is numbers throughout goes by value, in one unit too", [ordered("0.5", "0.25", "0.125"), ordered("0.5 h", "0.25 h", "1.5 h", "1.25 hours"), ordered("-5 \u00b0C", "-10 \u00b0C"), ordered("1e-3", "1e-5"), ordered("0,5", "0,25"), ordered("1234567890123456789", "1234567890123456788")], [["0.125", "0.25", "0.5"], ["0.25 h", "0.5 h", "1.25 hours", "1.5 h"], ["-10 \u00b0C", "-5 \u00b0C"], ["1e-5", "1e-3"], ["0,25", "0,5"], ["1234567890123456788", "1234567890123456789"]]);
  same("... marks between thousands and the minus sign of print too", [ordered("1,234.5", "900.0", "1,200", "900.0"), ordered("1,234,567", "900"), ordered("1.234,5", "900,0"), ordered("1 200 mg", "900 mg"), ordered("1\u202f200", "900"), ordered("\u22125 \u00b0C", "\u221210 \u00b0C", "3 \u00b0C"), ordered("0.5", ".25"), ordered("5 \u00b5g", "10 \u03bcg", "2.5 ug")], [["900.0", "900.0", "1,200", "1,234.5"], ["900", "1,234,567"], ["900,0", "1.234,5"], ["900 mg", "1 200 mg"], ["900", "1\u202f200"], ["\u221210 \u00b0C", "\u22125 \u00b0C", "3 \u00b0C"], [".25", "0.5"], ["2.5 ug", "5 \u00b5g", "10 \u03bcg"]]);
  same("... decimals that no lot has: as many in each, a zero behind the point, a unit", [ordered("1.50", "1.25", "1.10"), ordered("1.5", "1.10", "1.05"), ordered("1.5", "10", "2.0"), ordered("0.5 h", "0.50 h", "0.25 h"), ordered("0.5 g", "0.50 g", "0.25 g"), ordered("0.010", "1e-3")], [["1.10", "1.25", "1.50"], ["1.05", "1.10", "1.5"], ["1.5", "2.0", "10"], ["0.25 h", "0.5 h", "0.50 h"], ["0.25 g", "0.5 g", "0.50 g"], ["1e-3", "0.010"]]);
  same("... letters behind numbers are no units, a year with its month goes by the month", [ordered("10 B", "2 A", "1 M", "3 L"), ordered("12", "12A", "3"), ordered("1.10 B", "1.2"), ordered("10 g", "2 m", "1 l"), ordered("2025.10", "2025.9", "2025.11")], [["1 M", "2 A", "3 L", "10 B"], ["3", "12", "12A"], ["1.2", "1.10 B"], ["1 l", "2 m", "10 g"], ["2025.9", "2025.10", "2025.11"]]);
  same("... numbers and moments written in two ways are equal: they stand as they are", [ordered("2 hours", "2 h", "1 hour"), ordered("2026-01-31T14:05", "2026-01-31 14:05"), ordered("R2", "R02", "R1")], [["1 hour", "2 hours", "2 h"], ["2026-01-31T14:05", "2026-01-31 14:05"], ["R1", "R2", "R02"]]);
  same("... names that only look like dates can", [ordered("Plot 2 Maize 2020", "Plot 1 Maize 2020"), ordered("10 Marl 2021", "2 Marl 2021"), ordered("Plot 1900 Maize 2020", "Plot 1899 Maize 2020"), ordered("1-10-2", "1-2-10"), ordered("1.2.10", "1.2.9"), ordered("Set 10", "Set 2"), ordered("Mars 10", "Mars 2"), ordered("Lot 1.10", "Lot 1.2"), ordered("Riesling 2019", "Merlot 2021"), ordered("1/10", "1/2"), ordered("10/2025", "2/2025"), ordered("2026-Q1", "2025-Q4")], [["Plot 1 Maize 2020", "Plot 2 Maize 2020"], ["2 Marl 2021", "10 Marl 2021"], ["Plot 1899 Maize 2020", "Plot 1900 Maize 2020"], ["1-2-10", "1-10-2"], ["1.2.9", "1.2.10"], ["Set 2", "Set 10"], ["Mars 2", "Mars 10"], ["Lot 1.2", "Lot 1.10"], ["Merlot 2021", "Riesling 2019"], ["1/2", "1/10"], ["2/2025", "10/2025"], ["2025-Q4", "2026-Q1"]]);
  same("... text that is moments throughout goes by the moment", [ordered("2026-01-31T15:00", "2026-01-31 16:00", "2026-01-31"), ordered("2026-01-31T15:30+01:00", "2026-01-31T15:00Z")], [["2026-01-31", "2026-01-31T15:00", "2026-01-31 16:00"], ["2026-01-31T15:30+01:00", "2026-01-31T15:00Z"]]);

  const table = "Name;T (°C);Seen\nS5;1,5;2026-01-02\nS1;2,5;2026-01-01\nS1 ;;\n";
  refused("join(): CSV text with a key twice", () => five.join(table), "DUPLICATE_KEY", '"S1" twice in Name');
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
  same("... as the key: by the labels for labels, by value for numbers", [["1.1", "1.10", "1.2"], [1.2, 1.1, 1.3]].map((values, k) => made([[1, 2], [3, 4], [5, 6]], { samples: [{ name: "Lot", values }] }).join((k ? pw.datasets.fromTable("SampleID,Lot,1,2\na,1.10,1,2\nb,1.2,3,4\n", { group: "Lot" }) : lots).withSamples([{ name: "B", values: k ? ["x", "y"] : ["x", "y", "z"] }]), { key: "Lot" }).column("B").values), [["x", "y", "z"], ["y", "x", null]]);
  refused("... but two lots that are one number are no key for numbers", () => made([[1, 2]], { samples: [{ name: "Lot", values: [1.1] }] }).join(lots.withSamples([{ name: "B", values: ["x", "y", "z"] }]), { key: "Lot" }), "DUPLICATE_KEY", '"1.1" twice in Lot');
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
  same("... lots that are numbers on one side are said", [byLot("1.1", "1.2").join({ columns: [{ name: "Lot", values: [1.1, 1.2] }, { name: "B", values: [1, 2] }] }, { key: "Lot" }), made([[1, 2]], { samples: [{ name: "Lot", values: [1.1] }] }).join(supplied("1.10"), { key: "Lot" }), byLot("1", "2").join({ columns: [{ name: "Lot", values: [1, 2] }, { name: "B", values: [1, 2] }] }, { key: "Lot" })].map((d) => d.source.notes?.map((note) => note.replace(/:.*/, "")) ?? []), [["Lot is text here and numbers in the table, where 1.10 is 1.1"], ["Lot is numbers here and text in the joined dataset, where 1.10 counts as 1.1"], []]);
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
  same("... ordered by the run names: R2 before R10", ids(runs, await pw.makeSplits(runs, { method: "group-time", numFolds: 2, groups: "Run", orderBy: "Run" })).map((parts) => parts.map((part) => part.slice().sort())), ids(runs, ofRuns).map((parts) => parts.map((part) => part.slice().sort())));
  await failing("... batches that come back later", () => pw.makeSplits(none, { method: "group-time", numFolds: 2, groups: "Batch", orderBy: "At" }), "INVALID_SPLIT", "In the order of At", "InvalidGroupTimeOrder");
  const days = cal.withSamples([{ name: "Day", type: "time", values: cal.ids.map((_, i) => `2026-01-0${1 + Math.floor(((7 * i) % 40) / 10)}`) }]);
  const tied = await pw.makeSplits(days, { method: "time", numFolds: 3, initialTrainSize: 15, testSize: 5, orderBy: "Day" });
  check("equal times on both sides of a cut are said", tied.warnings.length === 1 && tied.warnings[0].startsWith("Splits 1 (2026-01-02), 3 (2026-01-03): "), said(tied.warnings));
  const order = (name, values, type) => pw.makeSplits(cal.withSamples([{ name, values, ...(type ? { type } : {}) }]), { method: "time", orderBy: name });
  await failing("a row without a time", () => pw.makeSplits(none, { method: "time", orderBy: "One" }), "MISSING_LABEL", cal.ids[4]);
  await failing("text of days nobody can order", () => order("Day", cal.ids.map((_, i) => `${1 + (i % 28)}/02/2026`)), "INVALID_ORDER", "1/02/2026", "2026-01-31");
  await failing("text of times with and without a zone", () => order("When", cal.ids.map((_, i) => `2026-01-31 14:0${i % 9}${i % 2 ? "Z" : ""}`)), "INVALID_ORDER", "time zone");
  // The months of 40 rows, ten rows each, in the order they were measured.
  const quarters = (...names) => cal.ids.map((_, i) => names[Math.floor(i / 10)]);
  for (const names of [["11/2025", "12/2025", "01/2026", "02/2026"], ["Q3 2025", "Q4 2025", "Q1 2026", "Q2 2026"], ["Q3 25", "Q4 25", "Q1 26", "Q2 26"], ["W50 2025", "W51 2025", "W2 2026", "W3 2026"], ["28.11.", "12.12.", "09.01.", "06.02."], ["28/11", "12/12", "09/01", "06/02"], ["28th November", "12th December", "9th January", "6th February"], ["Autumn 2025", "Winter 2025", "Spring 2026", "Summer 2026"], [11.2025, 12.2025, 1.2026, 2.2026], [28112025, 12122025, 9012026, 6022026], [2025.9, 2025.10, 2025.11, 2025.12], [2025.8, 2025.9, 2025.10, 2026.1], ["1.1", "1.2", "1.9", "1.10"]])
    await failing(`... ${names.join(", ")}`, () => order("When", quarters(...names)), "INVALID_ORDER", "When");
  same("... numbers that are no months", [(await order("Density", quarters(1.2010, 1.2034, 1.1950, 1.3))).warnings.length, (await order("pH", quarters(7.2012, 6.1985, 3.5, 2))).warnings.length], [1, 1]);
  const told = async (...names) => (await pw.makeSplits(cal.withSamples([{ name: "When", values: quarters(...names) }]), { method: "time", orderBy: "When", numFolds: 3, initialTrainSize: 10, testSize: 10 })).warnings;
  same("a column of text is always said, with its first and last entry", [await told("Tag 3", "Tag 10", "Tag 1", "Tag 2"), await told(3, 10, 1, 2)], [['When is text, ordered from "Tag 1" to "Tag 10": check that this is the order in time.'], []]);
  same("... numbers that are a year and a month in order, or a year with decimals", [await told(2025.01, 2025.02, 2025.1, 2025.11), await told(2024.1, 2025.2, 2025.3, 2026.1), await told(2025.25, 2025.5, 2025.75, 2026)], [[], [], []]);
  same("... numbers that may be days with a short year are said, but not refused", [await told(281125, 151225, 50126, 20226), await told(251128, 251215, 260105, 260202), await told(100101, 100102, 100103, 100104), await told(45210, 12990, 50126, 20226), await told(112825, 121525, 10526, 20226)], [["When goes by value, 20226 before 50126: if these are days with a year of two digits, that is not the order in time (write 2026-01-31)."], [], [], [], ["When goes by value, 20226 before 112825: if these are days with a year of two digits, that is not the order in time (write 2026-01-31)."]]);
  same("... entries that are one amount or one moment on both sides of a cut, however they are written", [await told("2 h", "2 hours", "3 h", "4 h"), await told("0.5 h", "0.50 h", "3 h", "3 h"), await told("2026-01-31 14:05", "2026-01-31T14:05", "2026-02-01", "2026-02-02"), await told("1 h", "2 h", "3 h", "4 h")].map((list) => list.slice(1).map((line) => line.replace(/: the last.*/, ""))), [["Split 1 (2 h, 2 hours)"], ["Splits 1 (0.5 h, 0.50 h), 3 (3 h)"], ["Split 1 (2026-01-31 14:05, 2026-01-31T14:05)"], []]);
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

console.log(failures ? `\n${failures} of ${checks} checks FAILED.` : `\nAll ${checks} checks of the samples passed.`);
process.exit(failures ? 1 : 0);
