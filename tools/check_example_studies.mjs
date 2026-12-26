#!/usr/bin/env node
// PATworks' example studies by name (pw.datasets.load; web/example-studies.js):
//   - "beer" opens in any case, and no other name does; every study of PATworks
//     has the answer that is right for it (which file, how large, where, why it
//     is not on the page), and anything else is refused with the names;
//   - the tablets open from a file: with the SHA-256 of a made-up one in the
//     catalogue (tools/fixtures/mat/made_up_tablets_v7.mat, a few numbers in the
//     layout of PATworks'), every row, role, id and column against what load.m
//     says of it, written out here; any other file is refused, by name where it
//     is that of another study (the real file: tools/check_own_studies.mjs);
//   - the catalogue has the files, sizes, SHA-256, sources and citations of
//     PATworks (tools/fixtures/example_studies_patworks.json, taken from its
//     catalog.json and from the files by tools/extract_example_studies_fixtures.py);
//   - no file of those studies is in this repository: every file of it that is
//     as large as one of them has another SHA-256.
//
//   node tools/check_example_studies.mjs
//
// Exits non-zero on any failure. Needs git; no study and no WebAssembly.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { ROWS, STUDIES } from "../web/example-studies.js";
import { atStart, laterParts, saidBy, without } from "./later_parts.mjs";
import { matFile } from "./mat_writer.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const upstream = JSON.parse(readFileSync(`${root}tools/fixtures/example_studies_patworks.json`, "utf8"));

let failures = 0;
const check = (what, faults) => {
  const list = [faults].flat().filter((fault) => fault !== "" && fault !== false);
  if (list.length) failures++;
  console.log(`  ${list.length ? "FAIL" : "ok  "} ${what}${list.map((fault) => `\n         ${fault}`).join("")}`);
};
/** What a call is refused with; a result is none. */
const refusal = (run) => Promise.resolve().then(run).then(() => ({ code: "done", message: "", details: {} }), (error) => error);
/** The page's fetch, from the disk; `asked` counts what it is asked for. */
let asked = 0;
const disk = { fetch: async (url) => (asked++, new Response(readFileSync(url))) };

console.log("\nBy name\n");
const { beer: ours, ...others } = upstream.studies;
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(`${root}web/data/beer.json`, "utf8")));
for (const name of ["beer", "Beer", "BEER"]) {
  const same = await pw.datasets.load(name, disk).then((d) => JSON.stringify(d) === JSON.stringify(beer), (error) => error.message);
  check(`"${name}" opens the beer study, made from PATworks' beer.mat`, same === true && beer.source.sha256 === ours.sha256 ? "" : `${same}; ${beer.source.sha256}`);
}
asked = 0;
for (const [name, study] of Object.entries(others)) {
  const faults = [];
  const texts = new Set();
  for (const spelled of [name, name.toLowerCase(), name.toUpperCase()]) {
    const { code, message, details } = await refusal(() => pw.datasets.load(spelled, disk));
    texts.add(message);
    if (code !== (name === "dorrit" ? "MULTIWAY" : "STUDY_NOT_HOSTED")) faults.push(`${spelled}: ${code} ${message}`);
    else {
      for (const said of [name, study.file, study.folder, study.bytes < 1e6 ? `${Math.round(study.bytes / 1e3)} kB` : `${(study.bytes / 1e6).toFixed(1)} MB`, ...(study.others ?? []).map((other) => other.file)]) if (!message.includes(said)) faults.push(`it does not say ${said}: ${message}`);
      for (const key of ["file", "folder", "bytes", "sha256", "others"]) if (JSON.stringify(details[key]) !== JSON.stringify(study[key])) faults.push(`details.${key} is ${JSON.stringify(details[key])}`);
      const how = name in ROWS ? `await pw.datasets.load("${name}", { file: files["${study.file}"] }) opens it` : study.file.endsWith(".mat") ? `await pw.datasets.readMAT(files["${study.file}"]) reads its spectra and values` : `pw.datasets.fromCSV(files["${study.file}"]) reads the spectra`;
      if (!message.endsWith(`Attach your own copy: ${how}.`)) faults.push(`it does not say how to read a copy: ${message}`);
      if (details.study !== name || !details.credit || !details.citation || !details.terms || !details.sourceURL) faults.push(`details: ${JSON.stringify(details)}`);
    }
  }
  if (texts.size !== 1) faults.push("another answer in another case");
  check(`"${name}": which file, how large, where, and why it is not here`, faults);
}
check("dorrit has PATworks' identifier", (await refusal(() => pw.datasets.load("dorrit"))).details?.id === "patworks:datasets:Multiway" ? "" : "another one");
check("the studies whose terms allow it are said to be undecided, the others not", Object.keys(others).filter((name) => /not decided/.test(STUDIES[name].why) !== ["coffee", "fermentationTest", "fermentationTrain", "iris"].includes(name)));
const names = Object.keys(others).sort();
for (const name of ["unknown", "", " beer", "constructor", "__proto__", "toString", "granules"]) {
  const { code, message, details } = await refusal(() => pw.datasets.load(name, disk));
  check(`"${name}" is no study, and the refusal names those there are`, code === "UNKNOWN_STUDY" && details.id === "patworks:datasets:UnknownStudy" && ["beer", ...names].every((known) => message.includes(known)) && JSON.stringify(details.names) === JSON.stringify(["beer", ...names]) ? "" : `${code} ${message}`);
}
for (const [name, said] of [[1, "number"], [null, "null"], [undefined, "undefined"], [["iris"], "a list"], [{ name: "iris" }, "object"]]) {
  const { code, message } = await refusal(() => pw.datasets.load(name));
  check(`a name that is no text (${said}) is refused as such`, code === "INVALID_OPTION" && message.includes(said) ? "" : `${code} ${message}`);
}
for (const name of ["beer", "iris"]) check(`${name}: "output" is no option`, (await refusal(() => pw.datasets.load(name, { output: "matrix" }))).code === "INVALID_OPTION" ? "" : "taken");
check("nothing is fetched for a refusal", asked ? `${asked} files` : "");
check("the list waits for the first of these names, and a page without it says so", [
  laterParts.includes("example-studies.js") && !atStart().has("example-studies.js") ? "" : "it loads at the start",
  await without("example-studies.js", (alone) => saidBy(alone.datasets.load("iris"))).then((said) => (/^LOAD_FAILED: The file for example studies and MAT files did not load; is the device offline\?/.test(said) ? "" : said)),
]);

console.log("\nFrom a file of your own\n");
{
  const sha256 = (data) => createHash("sha256").update(data).digest("hex");
  const madeUp = () => new Uint8Array(readFileSync(`${root}tools/fixtures/mat/made_up_tablets_v7.mat`));
  /** `run` with a made-up file in the place of a study's in the catalogue. */
  const inPlaceOf = async (name, bytes, run) => {
    const before = STUDIES[name].sha256;
    STUDIES[name].sha256 = sha256(bytes);
    try {
      return await run();
    } finally {
      STUDIES[name].sha256 = before;
    }
  };
  /** A dataset in plain lists, and what its source says of the file. */
  const plain = (d) => ({
    name: d.name,
    shape: [d.rows, d.cols],
    axis: [...d.axis],
    labels: [d.axisName, d.axisUnit, d.responseName, d.responseUnit],
    X: [...d.X],
    y: [...d.y].map((value) => (Number.isNaN(value) ? "NaN" : value)),
    roles: d.roles,
    ids: d.ids,
    sourceRows: d.sourceRows,
    groups: d.groups && [d.groupName, ...d.groups],
    classes: d.classes,
    columns: Object.fromEntries(d.samples.columns.map((column) => [column.name, [column.type, column.unit, ...column.values]])),
    known: ["file", "sha256", "credit", "citation", "sourceURL", "terms", "description", "signalLabel"].map((key) => d.source[key]),
  });
  const known = (name, bytes, signal) => [`${name}.mat`, sha256(bytes), ...["credit", "citation", "sourceURL", "terms", "what"].map((key) => STUDIES[name][key]), signal];
  const compare = (what, d, want) => {
    const here = plain(d);
    for (const key of Object.keys(want)) check(`${what}, by load.m: ${key}`, JSON.stringify(here[key]) === JSON.stringify(want[key]) ? "" : JSON.stringify(here[key]));
    check(`${what}: the split, and what to beware of, are in its source`, typeof d.source.split === "string" && d.source.notes?.length === 3 ? "" : JSON.stringify(d.source));
  };
  asked = 0;
  await inPlaceOf("tablets", madeUp(), async () => {
    const d = await pw.datasets.load("Tablets", { file: { name: "tablets.mat", bytes: madeUp() }, ...disk });
    // By load.m, lines 73 to 96: five blocks under each other, the standards being rows 2 and 4 of the calibration.
    compare("tablets", d, {
      name: "tablets",
      shape: [14, 3],
      axis: [600, 602, 604],
      labels: ["Wavelength", "nm", "API", "mg"],
      X: [11, 12, 13, 21, 22, 23, 31, 32, 33, 41, 42, 43, 111, 112, 113, 121, 122, 123, 131, 132, 133, 211, 212, 213, 221, 222, 223, 231, 232, 233, 21, 22, 23, 41, 42, 43, 21.5, 22.5, 23.5, 41.5, 42.5, 43.5],
      y: [101, 102, 103, 104, 201, 202, 203, 201, 202, 203, 102, 104, 102, 104],
      roles: ["calibration", "calibration", "calibration", "calibration", "test", "test", "test", "test", "test", "test", "transfer", "transfer", "transfer", "transfer"],
      ids: ["Cal_1", "Cal_2#1", "Cal_3", "Cal_4#1", "Test_1#1", "Test_2#1", "Test_3#1", "Test_1#2", "Test_2#2", "Test_3#2", "Cal_2#2", "Cal_4#2", "Cal_2#3", "Cal_4#3"],
      sourceRows: [0, 1, 2, 3, 0, 1, 2, 0, 1, 2, 0, 1, 0, 1],
      groups: null,
      classes: null,
      columns: {
        SampleID: ["text", "", "Cal_1", "Cal_2", "Cal_3", "Cal_4", "Test_1", "Test_2", "Test_3", "Test_1", "Test_2", "Test_3", "Cal_2", "Cal_4", "Cal_2", "Cal_4"],
        Instrument: ["number", "", 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 2, 2],
        Weight: ["number", "mg", 301, 302, 303, 304, 401, 402, 403, 401, 402, 403, 302, 304, 302, 304],
        Hardness: ["number", "kp", 1, 2, 3, 4, 11, 12, 13, 11, 12, 13, 2, 4, 2, 4],
      },
      known: known("tablets", madeUp(), "Absorbance"),
    });
    check("tablets: the uncertainty of the reference values, and the assay aimed at", d.source.referenceUncertainty === 0.5 && d.source.nominalAssay === 150 ? "" : JSON.stringify(d.source));
    check("one role at a time, and one instrument, as the texts say", [
      d.role("test").where("Instrument", 2).ids.join() === "Test_1#2,Test_2#2,Test_3#2" ? "" : "role() and where()",
      d.withGroups("SampleID").groupNames().length === 7 ? "" : "withGroups()",
      d.source.notes[0].includes('withGroups("SampleID")') ? "" : "no note about it",
      pw.datasets.fromCSV(pw.datasets.toCSV(d.role("calibration"))).rows === 4 ? "" : "a role as CSV",
      (await refusal(() => pw.datasets.fromCSV(pw.datasets.toCSV(d)))).code === "UNKNOWN_ROLE" ? "" : "transfer is read from a CSV file: a note says it is not",
    ]);
    const text = JSON.stringify(d);
    const bytes = madeUp();
    const waiting = pw.datasets.load("tablets", { file: bytes });
    bytes.fill(0);
    check("the bytes alone will do, and changing them after the call changes nothing", JSON.stringify(await waiting) === text ? "" : "it does");
  });
  // The other studies: files with a few made-up numbers and the fields of PATworks' (their texts in cells; strings are tried with the tablets).
  const list = (...cells) => ({ cells, shape: [cells.length, 1] });
  const barley = {
    X: [[1, 2], [3, 4], [5, 6]], y: [10, 11, 12], XUnassayed: [[7, 8], [9, 10]], XAxis: [[1100, 1102]], XAxisUnits: "nm", ResponseNames: "protein", ResponseUnits: "%",
    SampleIDs: list("01-G (P )", "02-F (  )", "01-G (P )"), GrowthLocation: list("Greenhouse", "Field", "Greenhouse"), OriginalRows: [1, 2, 3],
  };
  const opened = (name, study) => {
    const bytes = matFile({ study });
    return inPlaceOf(name, bytes, async () => [await pw.datasets.load(name, { file: bytes, ...disk }), bytes]);
  };
  {
    // By load.m, lines 107 to 116: the rows with a reference value, then those without; no place of growth is known of these.
    const [d, bytes] = await opened("barley", barley);
    const want = {
      name: "barley",
      shape: [5, 2],
      axis: [1100, 1102],
      labels: ["Wavelength", "nm", "protein", "%"],
      X: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      y: [10, 11, 12, "NaN", "NaN"],
      roles: ["calibration", "calibration", "calibration", "unassayed", "unassayed"],
      ids: ["01-G (P )#1", "02-F (  )", "01-G (P )#2", "U1", "U2"],
      sourceRows: [0, 1, 2, 0, 1],
      groups: null,
      classes: null,
      columns: { SampleID: ["text", "", "01-G (P )", "02-F (  )", "01-G (P )", "U1", "U2"], GrowthLocation: ["text", "", "Greenhouse", "Field", "Greenhouse", null, null] },
      known: known("barley", bytes, "Absorbance"),
    };
    compare("barley", d, want);
    check("barley: a role and a place, whole samples as groups, as its notes say", [
      d.role("calibration").where("GrowthLocation", "Greenhouse").rows === 2 ? "" : "role() and where()",
      d.role("calibration").withGroups("SampleID").groupNames().length === 2 ? "" : "withGroups()",
      (await refusal(() => pw.datasets.fromCSV(pw.datasets.toCSV(d)))).code === "UNKNOWN_ROLE" ? "" : "unassayed is read from a CSV file: a note says it is not",
    ]);
    const { GrowthLocation: _, ...straw } = barley;
    const [s, its] = await opened("straw", { ...straw, ResponseNames: "sugar_release", ResponseUnits: "g/g" });
    compare("straw", s, { ...want, name: "straw", labels: ["Wavelength", "nm", "sugar_release", "g/g"], columns: { SampleID: want.columns.SampleID }, known: known("straw", its, "Absorbance") });
  }
  {
    // By load.m, lines 117 to 126 and 152 to 167: rows 1 and 4 are one spectrum, in two sets, and rows 2 and 6 another.
    const [one, two] = [[1, 2, 3], [4, 5, 6]];
    const [d, bytes] = await opened("glucose", {
      X: [one, two, [7, 8, 9], one, [1, 1, 1], two], y: [1, 5, 2, 4, 9, 5], XAxis: [[357, 358, 359]], XAxisUnits: "cm^-1", ResponseNames: "glucose", ResponseUnits: "g/L",
      BatchID: [2, 3, 1, 1, 4, 3], SampleIDs: list("bio8001_20190227-1", "Bio8125 ny_20200111-1", "bio8001_20190228-2", "bio8001_20190227-1", "BIO9_1", "Bio8125 ny_20200111-1"), OriginalRows: [1, 2, 3, 4, 5, 6],
    });
    compare("glucose", d, {
      name: "glucose",
      shape: [4, 3],
      axis: [357, 358, 359],
      labels: ["Wavenumber", "cm^-1", "glucose", "g/L"],
      X: [...one, ...two, 7, 8, 9, 1, 1, 1],
      y: [2.5, 5, 2, 9],
      roles: Array(4).fill("calibration"),
      ids: ["bio8001_20190227-1", "Bio8125 ny_20200111-1", "bio8001_20190228-2", "BIO9_1"],
      sourceRows: [0, 1, 2, 4],
      groups: ["Batch", "bio8001", "bio8125", "bio8001", "bio9"],
      classes: null,
      columns: { SampleID: ["text", "", "bio8001_20190227-1", "Bio8125 ny_20200111-1", "bio8001_20190228-2", "BIO9_1"], Set: ["number", "", 2, 3, 1, 4], NumReferences: ["number", "", 2, 2, 1, 1] },
      known: known("glucose", bytes, "Raman intensity"),
    });
    check("glucose: both reference values of each mean, their rows in the file and their sets", JSON.stringify(d.source.averagedReferences) === JSON.stringify([{ id: "bio8001_20190227-1", rows: [1, 4], references: [1, 4], sets: [2, 1] }, { id: "Bio8125 ny_20200111-1", rows: [2, 6], references: [5, 5], sets: [3, 3] }]) ? "" : JSON.stringify(d.source.averagedReferences));
  }
  check("nothing is fetched for it", asked ? `${asked} files` : "");

  const page = new TextEncoder().encode("\n\n<!DOCTYPE html>\n<html lang=\"en\">");
  for (const [what, name, file, code, ...said] of [
    ["a file that is not PATworks'", "tablets", { name: "mine.mat", bytes: madeUp() }, "STUDY_FILE", "mine.mat is not PATworks' tablets.mat", `${madeUp().length} bytes`, sha256(madeUp()).slice(0, 12), "893860d8ce64", "readMAT"],
    ["the same without a name", "tablets", madeUp(), "STUDY_FILE", "The file is not PATworks' tablets.mat"],
    ["the page about the file, saved in its place", "tablets", { name: "tablets.mat", bytes: page }, "STUDY_FILE", "is a web page", "Download raw file"],
    ["an empty file", "tablets", new Uint8Array(0), "STUDY_FILE", "it has 0 bytes"],
    ["a name of no attached file", "tablets", undefined, "NO_BYTES", 'load("tablets") needs the bytes', "is the file attached"],
    ["text", "tablets", "MATLAB 5.0", "NO_BYTES", "it was given text"],
    ["a list", "tablets", [1, 2], "NO_BYTES", "a list"],
    ["an empty name", "tablets", { name: "", bytes: madeUp() }, "INVALID_OPTION", "non-empty"],
    ["the study of this page", "beer", madeUp(), "STUDY_FILE", "is on this page"],
    ["one that is no table", "dorrit", madeUp(), "MULTIWAY", "three dimensions"],
    ["one that load() does not open from a file", "iris", madeUp(), "STUDY_FILE", 'readMAT(files["iris.mat"])'],
    ["one of CSV files", "coffee", madeUp(), "STUDY_FILE", 'fromCSV(files["coffee_spectra.csv"])'],
    ["a name of no study", "unknown", madeUp(), "UNKNOWN_STUDY", "no study called"],
  ]) {
    const error = await refusal(() => pw.datasets.load(name, { file }));
    check(`${what}: ${code}`, [error.code === code && error instanceof pw.PatworksError ? "" : `${error.code}`, ...said.map((part) => (error.message.includes(part) ? "" : `it does not say ${part}: ${error.message}`))]);
  }
  const { details } = await refusal(() => pw.datasets.load("tablets", { file: { name: "mine.mat", bytes: madeUp() } }));
  check("the details of such a refusal: the file it should be, and the one it is", details.study === "tablets" && details.file === "tablets.mat" && details.sha256 === upstream.studies.tablets.sha256 && details.folder === upstream.studies.tablets.folder && details.given.file === "mine.mat" && details.given.bytes === madeUp().length && details.given.sha256 === sha256(madeUp()) ? "" : JSON.stringify(details));
  const other = await inPlaceOf("barley", madeUp(), () => refusal(() => pw.datasets.load("tablets", { file: { name: "a.mat", bytes: madeUp() } })));
  check("the file of another study is named as that", other.code === "STUDY_FILE" && other.message.startsWith("a.mat holds the barley study; the tablets study is in tablets.mat.") ? "" : other.message);
  const { crypto: here } = globalThis;
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
  const unsure = await refusal(() => pw.datasets.load("tablets", { file: madeUp() }));
  Object.defineProperty(globalThis, "crypto", { value: here, configurable: true });
  check("a page that cannot compare the hash refuses, and says why", unsure.code === "STUDY_FILE" && unsure.message.includes("not opened over https") ? "" : unsure.message);
  check("no file of a study in this check: the catalogue is as it was", STUDIES.tablets.sha256 === upstream.studies.tablets.sha256 && STUDIES.barley.sha256 === upstream.studies.barley.sha256 ? "" : "it is changed");
}

console.log(`\nThe catalogue against PATworks' (${upstream.patworksCommit.slice(0, 7)})\n`);
check(`the ${names.length} studies beside beer`, JSON.stringify(Object.keys(STUDIES).sort()) === JSON.stringify(names) ? "" : Object.keys(STUDIES).join(", "));
for (const [name, study] of Object.entries(others)) {
  const [here, faults] = [STUDIES[name] ?? {}, []];
  for (const key of ["folder", "file", "bytes", "sha256", "others", "sourceURL"]) if (key in study && JSON.stringify(here[key]) !== JSON.stringify(study[key])) faults.push(`${key}: ${JSON.stringify(here[key])}, PATworks ${JSON.stringify(study[key])}`);
  // (A letter that is damaged in PATworks' catalogue stands there as "?".)
  if (study.citation && (here.citation?.length !== study.citation.length || [...study.citation].some((letter, i) => letter !== "?" && letter !== here.citation[i]))) faults.push(`citation: ${here.citation}`);
  if (study.task && (study.task === "multiway") !== Boolean(here.multiway)) faults.push(`it is ${study.task}`);
  check(`${name}: file, size, SHA-256${study.citation ? ", source and citation" : ""}`, faults);
}

console.log("\nThe repository\n");
const large = new Map(Object.values(others).flatMap((study) => [study, ...(study.others ?? [])]).map(({ bytes, sha256, file }) => [bytes, { sha256, file }]));
const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 1e8 }).split("\0").filter(Boolean);
const there = files.filter((path) => {
  const size = statSync(`${root}${path}`, { throwIfNoEntry: false })?.size;
  return large.has(size) && createHash("sha256").update(readFileSync(`${root}${path}`)).digest("hex") === large.get(size).sha256;
});
check(`none of its ${files.length} files is a file of these studies`, files.length > 100 ? there : "git lists no files");

console.log(failures ? `\n${failures} check(s) FAILED.` : "\nEvery example study has its answer, and none of their files is here.");
process.exit(failures ? 1 : 0);
