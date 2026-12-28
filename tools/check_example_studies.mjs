#!/usr/bin/env node
// PATworks' example studies by name (pw.datasets.load and loadStudy;
// web/example-studies.js):
//   - "beer" opens in any case, and so does "iris": every value as scikit-learn
//     has it, and the numbers of PublicStudiesTest.m; every other study of PATworks
//     has the answer that is right for it (which file, how large, where, why it
//     is not on the page), and anything else is refused with the names;
//   - loadCoffee(), loadFermentationTrain() and loadFermentationTest() give the
//     files of chemotools: every value as NumPy reads it, the numbers of
//     DatasetsTest.m, and what their notes say of them, with what they say to do;
//     the README's model of the fermentation, run as it stands there, predicts what
//     NumPy and SciPy do (tools/make_example_studies_reference.py); load() and loadStudy() refuse these names, as PATworks', and
//     say which function gives the study; a
//     file that does not come, is damaged or of another version is refused;
//   - the tablets, barley, straw and glucose open from a file: with the SHA-256
//     of a made-up one in the catalogue (tools/fixtures/mat/made_up_tablets_v7.mat,
//     or written here: a few numbers in the layout of PATworks'), every row, role,
//     id and column against what load.m says of it, written out here; any other
//     file is refused, by name where it is that of another study (the real files:
//     tools/check_own_studies.mjs);
//   - loadStudy() gives the arrays of beer with the numbers of PublicStudiesTest.m,
//     and those of made-up files, a tensor among them, value for value;
//   - loadBjerringGranules() passes the three tests of PATworks'
//     GranuleViewsTest.m on the files that test makes, leaves out the rows and
//     columns that a file does, has the vials in the order of their names as text,
//     and refuses each fault by the right identifier; what its notes say to do with
//     both states is done, in a cross-validation too;
//   - what the notes and the README say of the glucose, the straw and the barley
//     and of where PATworks is has the words that are so (the numbers behind them:
//     tools/check_own_studies.mjs);
//   - the catalogue has the files, sizes, SHA-256, sources and citations of
//     PATworks (tools/fixtures/example_studies_patworks.json, taken from its
//     catalog.json and from the files by tools/extract_example_studies_fixtures.py);
//   - no file of a study that is not on the page is in this repository, packed or
//     not: every file of it that is as large as one of them has another SHA-256;
//   - every file of data on the page is in third_party/NOTICE.md, by its name and
//     the SHA-256 of its source, and the licence texts are those of the source.
//
//   node tools/check_example_studies.mjs
//
// Exits non-zero on any failure. Needs git; no copy of a study.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import * as pw from "../web/patworks.js";
import { ARRAYS, PATWORKS, ROWS, STUDIES } from "../web/example-studies.js";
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
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

console.log("\nBy name\n");
const { beer: ours, ...others } = upstream.studies;
/** The studies on the page beside beer. */
const onPage = ["coffee", "fermentationTest", "fermentationTrain", "iris"];
const away = Object.entries(others).filter(([name]) => !onPage.includes(name));
/** What a network that wants a sign-in, or a proxy, answers with in the place of a file, and what is said of it. */
const SIGN_IN = "<!DOCTYPE html>\n<html><head><title>Sign in</title></head><body><p>Sign in to this network</p></body></html>";
const WEB_PAGE = ["is a web page here and not the data", "sign-in page of a network", "proxy", "open the page again"];
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(`${root}web/data/beer.json`, "utf8")));
for (const name of ["beer", "Beer", "BEER"]) {
  const same = await pw.datasets.load(name, disk).then((d) => JSON.stringify(d) === JSON.stringify(beer), (error) => error.message);
  check(`"${name}" opens the beer study, made from PATworks' beer.mat`, same === true && beer.source.sha256 === ours.sha256 ? "" : `${same}; ${beer.source.sha256}`);
}
asked = 0;
for (const [name, study] of away) {
  const faults = [];
  const texts = new Set();
  for (const [asked, spelled] of ["load", "loadStudy"].flatMap((asked) => [name, name.toLowerCase(), name.toUpperCase()].map((spelled) => [asked, spelled]))) {
    const { code, message, details } = await refusal(() => pw.datasets[asked](spelled, disk));
    texts.add(`${asked}: ${message}`);
    if (code !== (name === "dorrit" && asked === "load" ? "MULTIWAY" : "STUDY_NOT_HOSTED")) faults.push(`${asked}, ${spelled}: ${code} ${message}`);
    else {
      for (const said of [name, study.file, `${study.folder} of its repository (${PATWORKS}).`, study.bytes < 1e6 ? `${Math.round(study.bytes / 1e3)} kB` : `${(study.bytes / 1e6).toFixed(1)} MB`, ...(study.others ?? []).map((other) => other.file)]) if (!message.includes(said)) faults.push(`it does not say ${said}: ${message}`);
      if (details.repository !== PATWORKS) faults.push(`details.repository is ${details.repository}`);
      for (const key of ["file", "folder", "bytes", "sha256", "others"]) if (JSON.stringify(details[key]) !== JSON.stringify(study[key])) faults.push(`details.${key} is ${JSON.stringify(details[key])}`);
      const [rows, call] = [asked === "load" && name in ROWS, `("${name}", { file: files["${study.file}"] })`];
      const how = rows ? `await pw.datasets.load${call} opens it` : `await pw.datasets.loadStudy${call} gives its arrays`;
      if (!message.endsWith(`Attach your own copy: ${how}.`)) faults.push(`it does not say how to read a copy: ${message}`);
      if (details.study !== name || !details.credit || !details.citation || !details.terms || !details.sourceURL) faults.push(`details: ${JSON.stringify(details)}`);
    }
  }
  if (texts.size !== 2) faults.push("another answer in another case");
  check(`"${name}": which file, how large, where, and why it is not here`, faults);
}
{
  const [readme, workflow] = ["README.md", ".github/workflows/pages.yml"].map((name) => readFileSync(`${root}${name}`, "utf8"));
  check("the address in a refusal is that of PATworks, as the README has it and CI clones it", readme.includes(`[PATworks](${PATWORKS})`) && workflow.includes(`git clone --depth 1 --filter=blob:none --sparse ${PATWORKS} `) ? "" : PATWORKS);
  const said = await Promise.all(["load", "loadStudy"].map((asked) => refusal(() => pw.datasets[asked]("glucose"))));
  check("glucose: load() speaks of its 728 spectra, loadStudy() of the 786 that the file has", said.map(({ message }, k) => (message.startsWith(`The glucose study (${["728", "786 stored"][k]} Raman spectra`) ? "" : message)));
  const row = (name) => new RegExp(`^\\| \`${name}\` \\| (.*?) \\|`, "m").exec(readme)?.[1];
  check("barley and straw: the README counts spectra, as some samples have two", [["barley", "308 spectra with protein, 80 without"], ["straw", "909 spectra with sugar release, 203 without"]].map(([name, words]) => (row(name)?.endsWith(words) ? "" : row(name))));
}
check("dorrit has PATworks' identifier", (await refusal(() => pw.datasets.load("dorrit"))).details?.id === "patworks:datasets:Multiway" ? "" : "another one");
check("none is away only because it is not added yet: the reason is in the terms of each", away.map(([name]) => name).filter((name) => !/no terms|rights|author's own data/.test(STUDIES[name].why)));
check("the studies on the page have a file and no reason to be away", Object.keys(others).filter((name) => Boolean(STUDIES[name].here) !== onPage.includes(name) || Boolean(STUDIES[name].why) === onPage.includes(name)));
const names = Object.keys(others).sort();
for (const name of ["unknown", "", " beer", "constructor", "__proto__", "toString", "granules"]) {
  const refused = await Promise.all(["load", "loadStudy"].map((asked) => refusal(() => pw.datasets[asked](name, disk))));
  check(`"${name}" is no study, and the refusal names those there are`, refused.map(({ code, message, details }) => (code === "UNKNOWN_STUDY" && details.id === "patworks:datasets:UnknownStudy" && ["beer", ...names].every((known) => message.includes(known)) && onPage.every((known) => !STUDIES[known].by || message.includes(`${known} (by pw.datasets.${STUDIES[known].by}())`)) && JSON.stringify(details.names) === JSON.stringify(["beer", ...names]) ? "" : `${code} ${message}`)));
}
for (const [name, said] of [[1, "number"], [null, "null"], [undefined, "undefined"], [["iris"], "a list"], [{ name: "iris" }, "object"]]) {
  const refused = await Promise.all(["load", "loadStudy"].map((asked) => refusal(() => pw.datasets[asked](name))));
  check(`a name that is no text (${said}) is refused as such`, refused.map(({ code, message }, k) => (code === "INVALID_OPTION" && message.includes(said) && message.startsWith(["load()", "loadStudy()"][k]) ? "" : `${code} ${message}`)));
}
for (const name of ["beer", "iris"]) check(`${name}: "output" is no option`, (await Promise.all(["load", "loadStudy"].map((asked) => refusal(() => pw.datasets[asked](name, { output: "matrix" }))))).map(({ code }) => (code === "INVALID_OPTION" ? "" : "taken")));
check("nothing is fetched for a refusal", asked ? `${asked} files` : "");
check("the list waits for the first of these names, and a page without it says so", [
  laterParts.includes("example-studies.js") && !atStart().has("example-studies.js") ? "" : "it loads at the start",
  await without("example-studies.js", (alone) => saidBy(alone.datasets.load("iris"))).then((said) => (/^LOAD_FAILED: The file for example studies and MAT files did not load; is the device offline\?/.test(said) ? "" : said)),
]);

/** Two lists with the same values. */
const same = (a, b) => a.length === b.length && Array.from(a).every((value, i) => Object.is(value, b[i]));

console.log("\nOn the page: iris\n");
{
  const { here: [here], ...known } = STUDIES.iris;
  const bytes = readFileSync(here.url);
  const file = JSON.parse(bytes);
  check("iris.json is the file that the page knows, from PATworks' iris.mat, with its credit, citation and licence and what was changed", [
    sha256(bytes) === here.sha256 ? "" : `its SHA-256 is ${sha256(bytes)}`,
    file.sourceSha256 === others.iris.sha256 ? "" : file.sourceSha256,
    file.credit === known.credit && file.citation === others.iris.citation ? "" : "credit or citation",
    [file.licence, known.terms, others.iris.terms].every((text) => text.includes("Creative Commons Attribution 4.0 International") && text.includes("https://creativecommons.org/licenses/by/4.0/")) ? "" : "the licence, with its address",
    /Written as JSON/.test(file.changes) && /written as JSON here, no measurement changed/.test(known.terms) ? "" : "what was changed",
  ]);
  const { X, labels } = JSON.parse(readFileSync(`${root}crates/patworks-core/tests/fixtures/classifiers_reference.json`, "utf8")).data.iris; // (scikit-learn's copy, by make_classifiers_reference.py)
  const row = (data, i) => Array.from(data.slice(4 * i - 4, 4 * i));
  /** The rows of PublicStudiesTest.m, irisUsesCorrectedPublicMeasurementsAndOriginalClasses. */
  const tested = (data) => [[1, 5.1, 3.5, 1.4, 0.2], [35, 4.9, 3.1, 1.5, 0.2], [38, 4.9, 3.6, 1.4, 0.1], [150, 5.9, 3, 5.1, 1.8]].filter(([i, ...want]) => !same(row(data, i), want)).map(([i]) => `row ${i}`);
  const third = (values) => [0, 50, 100].map((from) => new Set(values.slice(from, from + 50)));
  asked = 0;
  for (const name of ["iris", "Iris", "IRIS"]) {
    const d = await pw.datasets.load(name, disk);
    check(`load("${name}"): 150 flowers with four measures, their classes, and what load.m gives them`, [
      d.rows === 150 && d.cols === 4 && same(d.X, X.flat()) ? "" : "another value than scikit-learn's",
      ...tested(d.X),
      same(d.axis, [1, 2, 3, 4]) && d.axisName === "Feature" && d.axisUnit === "cm" ? "" : "the axis",
      d.responseName === "Class" && d.responseUnit === "" && same(d.y, d.ids.map((_, i) => 1 + Math.floor(i / 50))) ? "" : "the response",
      d.className === "Class" && same(d.classes, labels) && d.column("Class").type === "text" ? "" : "the classes",
      same(d.ids, Array.from({ length: 150 }, (_, i) => String(i + 1))) && same(d.sourceRows, d.ids.map((_, i) => i)) && d.roles.every((role) => role === "calibration") ? "" : "ids, rows and roles",
      d.name === "iris" && d.groups === null && d.samples === null ? "" : "name, groups or samples",
    ]);
  }
  check("each call fetches one file", asked === 3 ? "" : `${asked} files`);
  const d = await pw.datasets.load("iris", disk);
  const { source } = d;
  check("its source: PATworks' file, whose it is, the names of the measures and classes, and what to beware of", [
    ["file", "sha256", "credit", "citation", "sourceURL", "terms"].filter((key) => source[key] !== known[key]).map(String).join(),
    source.description === known.what && source.split && source.notes.length === 3 && !("signalLabel" in source) ? "" : JSON.stringify(source),
    same(source.featureNames, ["Sepal Length", "Sepal Width", "Petal Length", "Petal Width"]) && same(source.classNames, ["setosa", "versicolor", "virginica"]) ? "" : "featureNames or classNames",
  ].flat());
  const species = third(d.classes);
  check("each third of its rows is one species, and no other third has it, as a note says", species.every((one) => one.size === 1) && new Set(species.flatMap((one) => [...one])).size === 3 && source.notes[2].includes('{ method: "contiguous", folds: 3 }') ? "" : "it is not");
  const again = pw.datasets.fromCSV(pw.datasets.toCSV(d));
  check("written as CSV and read again: the same, with the number of the class and its name", same(again.X, d.X) && same(again.y, d.y) && same(again.classes, d.classes) && again.responseName === "Class" && again.className === "Class" ? "" : JSON.stringify(again).slice(0, 200));

  const s = await pw.datasets.loadStudy("Iris", disk);
  const { X: matrix, y: numbers, xAxis, classValues, originalRows, ...rest } = s;
  check("loadStudy(): the arrays of iris.mat, with the axis from 1, by PublicStudiesTest.m", [
    same(matrix.data, X.flat()) && same(matrix.shape, [150, 4]) && matrix.data instanceof Float64Array ? "" : "X",
    ...tested(matrix.data),
    same(numbers, d.y) && same(classValues, [1, 2, 3]) && same(xAxis, [1, 2, 3, 4]) && [numbers, classValues, xAxis].every((list) => list instanceof Float64Array) ? "" : "y, classValues or xAxis",
    same(originalRows, d.ids.map(Number)) && same(rest.sampleIds, d.ids) ? "" : "originalRows or sampleIds",
    JSON.stringify(rest) === JSON.stringify({
      name: "iris", task: "classification", XTest: null, yTest: null, classNames: source.classNames, featureNames: source.featureNames, featureUnits: ["cm", "cm", "cm", "cm"], sampleIds: d.ids,
      description: known.what, splitDescription: ARRAYS.iris.split, authors: others.iris.authors, citation: known.citation, sourceURL: known.sourceURL, terms: known.terms, sha256: known.sha256,
    }) ? "" : JSON.stringify(rest),
  ]);
  for (const list of [s.X.data, d.X]) list.fill(0);
  for (const list of [s.featureNames, d.source.featureNames, s.authors]) list.length = 0;
  const later = [await pw.datasets.load("iris", disk), await pw.datasets.loadStudy("iris", disk)];
  check("changing a result changes no later one", tested(later[0].X).length || tested(later[1].X.data).length || later[0].source.featureNames.length !== 4 || later[1].featureNames.length !== 4 || later[1].authors.length !== 2 ? "it does" : "");
  for (const [what, fetch, ...said] of [
    ["is not found", async () => new Response("", { status: 404 }), "iris.json answered HTTP 404"],
    ["does not come", async () => Promise.reject(new TypeError("Failed to fetch")), "iris.json did not come", "is the device offline?", "Failed to fetch"],
    ["breaks off", async () => ({ ok: true, arrayBuffer: async () => Promise.reject(new TypeError("network error")) }), "iris.json did not come", "network error"],
    ["is a page to sign in on", async () => new Response(SIGN_IN), ...WEB_PAGE],
    ["is of another version", async () => new Response(JSON.stringify({ study: {} })), "is not the file that belongs to this version of the page", "an update is under way"],
  ]) {
    const refused = await Promise.all(["load", "loadStudy"].map((asked) => refusal(() => pw.datasets[asked]("iris", { fetch }))));
    check(`a file that ${what}: LOAD_FAILED`, refused.map(({ code, message, details }) => (code === "LOAD_FAILED" && details.study === "iris" && said.every((part) => message.includes(part)) ? "" : `${code} ${message}`)));
  }
  const { crypto: ownCrypto } = globalThis;
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
  const unsure = await refusal(() => pw.datasets.load("iris", disk));
  const signIn = await refusal(() => pw.datasets.load("iris", { fetch: async () => new Response("<!doctype html><p>Sign in") }));
  const other = await refusal(() => pw.datasets.load("iris", { fetch: async () => new Response("{}") }));
  Object.defineProperty(globalThis, "crypto", { value: ownCrypto, configurable: true });
  check("a page that cannot compare the hash opens its own file all the same", unsure.code === "done" ? "" : unsure.message);
  check("... and refuses another file in its place, by the size, and the page of a sign-in as what it is", here.bytes === bytes.length && other.code === "LOAD_FAILED" && other.message.includes("is not the file that belongs to this version of the page") && signIn.code === "LOAD_FAILED" && WEB_PAGE.every((part) => signIn.message.includes(part)) ? "" : `${here.bytes} bytes; ${other.code} ${other.message}; ${signIn.code} ${signIn.message}`);
  asked = 0;
}

/** The three articles that chemotools names for the fermentation: the first cited, the others in a note, which says how the data of the first differ; all in the notices too. */
const credited = (citation, note) => {
  const [first, ...more] = ["10.1002/bit.27586", "10.1002/bbb.2108", "10.1186/s13068-020-01829-2"].map((doi) => `https://doi.org/${doi}`);
  const notice = readFileSync(`${root}third_party/NOTICE.md`, "utf8");
  return citation.includes("Transforming data to information") && citation.endsWith(first) && more.every((doi) => note.includes(doi)) && note.includes("differ from these") && [first, ...more].every((doi) => notice.includes(doi)) ? "" : "the articles about the fermentation";
};

/**
 * What each of the others on the page is: DatasetsTest.m's numbers (`tested`),
 * the fields, and what its notes say of the numbers (`noted`): of the dataset,
 * and of the whole result where it has more than one (fermentationTest).
 */
const OF_CHEMOTOOLS = {
  coffee: {
    shape: [60, 1841],
    tested: (d) => [
      Math.abs(d.X[0] - 0.05037488974520657) < 1e-15 && same(d.axis, Array.from({ length: 1841 }, (_, j) => j)) && d.classes[0] === "Ethiopia" ? "" : "another number than in DatasetsTest.m",
      same(d.classes, readFileSync(STUDIES.coffee.here[1].url, "utf8").trimEnd().split("\n").slice(1)) && d.className === "Origin" ? "" : "classes",
      d.y.every(Number.isNaN) && d.responseName === "" && d.responseUnit === "" && d.axisName === "Variable" && d.axisUnit === "" ? "" : "names, units or a response",
    ],
    noted: (d) => [
      ...["Ethiopia", "Brasil", "Vietnam"].map((country, k) => (d.classes.every((name, i) => (name === country) === (Math.floor(i / 20) === k)) && d.source.notes[1].includes(`C${20 * k + 1} to C${20 * k + 20} ${country}`) ? "" : `where ${country} stands`)),
      d.source.notes[0].includes("espresso") && d.source.notes[0].includes("moka pot") ? "" : "how they were brewed",
      d.source.notes[2].includes("0 to 1840") ? "" : "the axis",
    ],
  },
  fermentationTest: {
    shape: [1629, 1047],
    role: "test",
    tested: (d, { spectra: _, hplc, aligned, ...rest }) => {
      const { rows, names, units, columns, ...more } = hplc;
      const table = Float64Array.from({ length: rows * names.length }, (_, i) => columns[names[i % names.length]][Math.floor(i / names.length)]);
      const { shape, sha256: digest } = others.fermentationTest.asNumbers["fermentation_hplc.csv"];
      return [
        same(d.X.slice(0, 3), [1.878788, 1.185065, 1.247312]) && same(d.axis.slice(0, 3), [428, 429, 431]) ? "" : "another number than in DatasetsTest.m",
        same(["time", "glucose", "xylose"].map((name) => columns[name][0]), [0, 44.41567094, 21.25891737]) && aligned === false ? "" : "another HPLC sample than in DatasetsTest.m, or aligned",
        rows === 34 && same([rows, names.length], shape) && sha256(new Uint8Array(table.buffer)) === digest && names.every((name) => columns[name] instanceof Float64Array && columns[name].length === rows) ? "" : "another HPLC table than NumPy reads",
        names.join() === "time,glucose,xylose,acetic_acid,ethanol,furfural" && names.join() === Object.keys(columns).join() && units.join() === "h,g/L,,,," && !Object.keys({ ...rest, ...more }).length ? "" : "names, units or another field",
        d.y.every(Number.isNaN) && d.responseName === "" && d.responseUnit === "" && d.axisName === "Wavenumber" && d.axisUnit === "cm^-1" && d.classes === null ? "" : "names, units or a response",
      ];
    },
    noted: (d, { hplc }) => {
      const [paired, empty, glucose, range, units, published] = d.source.notes;
      const { time, glucose: measured } = hplc.columns;
      // The two lines, as they stand in the notes.
      const line = (note, pattern) => new Function("spectra", `return ${pattern.exec(note)?.[0]}`)(d);
      const run = line(empty, /spectra\.take\(.*\)\)/);
      const extent = ({ X }) => X.reduce(([low, high], value) => [Math.min(low, value), Math.max(high, value)], [Infinity, -Infinity]);
      const used = extent(line(range, /spectra\.window\(\d+, \d+\)/).take(run.sourceRows));
      const wide = extent(run.window(600, 800));
      const hours = (minutes) => (((run.rows - 1) * minutes) / 60).toFixed(1);
      return [
        hours(1.25) === "33.9" && time.at(-1).toFixed(1) === "33.9" && hours(1.5) === "40.6" && paired.includes("With 1.25 the run ends at 33.9 hours, as the samples do; with 1.5 at 40.6") ? "" : "when the run ends",
        run.rows === 1626 && run.ids.at(-1) === "T1626" && d.X.subarray(1626 * 1047).every((value) => value === 1) && run.ids.every((_, i) => new Set(run.X.subarray(i * 1047, i * 1047 + 1019)).size > 1) && empty.startsWith("T1627 to T1629 are no spectra: every value in them is 1") ? "" : "the spectra that are none",
        measured.findIndex((value) => value === 4) === 24 && measured.slice(24).every((value) => value === 4) && time[24].toFixed(1) === "23.9" && Math.min(...measured.slice(0, 24)).toFixed(5) === "4.00004" && glucose.includes("falls to 4.00004 g/L and is exactly 4 in the last 10, from 23.9 hours on") ? "" : "the glucose at the end",
        wide.map(Math.round).join() === "-4064,2401" && range.includes("Between 600 and 800 cm^-1 the values run from -4064 to 2401") ? "" : `600 to 800 cm^-1: ${wide}`,
        used.map((value) => value.toFixed(2)).join(" to ") === "0.62 to 1.02" && range.includes("(0.62 to 1.02)") ? "" : `950 to 1500 cm^-1: ${used}`,
        range.includes(`(${extent(mixtures.window(950, 1500)).map((value) => value.toFixed(2)).join(" to ")})`) ? "" : "the spectra for calibration",
        units.includes("glucose in g/L") ? "" : "the units",
        credited(d.source.citation, published),
      ];
    },
  },
  fermentationTrain: {
    shape: [21, 1047],
    tested: (d) => [
      same(d.X.slice(0, 3), [0.493506, -0.383721, 0.356846]) && d.y[0] === 1.664707074 && same(d.axis.slice(0, 3), [428, 429, 431]) ? "" : "another number than in DatasetsTest.m",
      sha256(new Uint8Array(d.y.buffer)) === others.fermentationTrain.asNumbers["train_hplc.csv"].sha256 ? "" : "another glucose than NumPy reads",
      d.responseName === "glucose" && d.responseUnit === "g/L" && d.axisName === "Wavenumber" && d.axisUnit === "cm^-1" ? "" : "names or units",
      d.classes === null && d.className === null ? "" : "classes",
    ],
    noted: (d) => {
      const [made, , , published] = d.source.notes;
      const band = d.window(600, 800).X;
      const last = d.window(1799, 1833);
      return [
        Math.min(...band).toFixed(1) === "-147.5" && Math.max(...band).toFixed(1) === "18.3" && d.source.notes[1].includes("Between 600 and 800 cm^-1 the values run from -147.5 to 18.3") ? "" : "600 to 800 cm^-1",
        last.cols === 28 && last.X.every((value) => value === 0) && !d.window(428, 1798).X.slice(-1).includes(0) && d.source.notes[1].includes("from 1799 cm^-1 on they are 0 in every spectrum") ? "" : "from 1799 cm^-1 on",
        d.window(950, 1500).X.every((value) => value > 0.4 && value < 0.7) && d.source.notes[1].includes("data.window(950, 1500)") ? "" : "950 to 1500 cm^-1",
        credited(d.source.citation, published),
        ["synthetic", "measured off-line", "spiked", "what was in the samples it does not say"].every((words) => made.includes(words)) && !made.includes("not samples of a fermentation") ? "" : `how they were made: ${made}`,
      ];
    },
  },
};
const mixtures = await pw.datasets.loadFermentationTrain(disk);
for (const [name, { shape, role = "calibration", tested, noted }] of Object.entries(OF_CHEMOTOOLS)) {
  const { by, here, ...known } = STUDIES[name];
  console.log(`\nOn the page: ${by}()\n`);
  const call = (options = disk) => pw.datasets[by](options);
  const files = [known.file, ...known.others.map(({ file }) => file)];
  const kept = here.map(({ url }) => readFileSync(url));
  const unpacked = kept.map((bytes) => (bytes[0] === 0x1f ? gunzipSync(bytes) : bytes));
  check(`${files.join(" and ")} are those of chemotools, byte for byte`, unpacked.map(sha256).join() === [others[name].sha256, ...others[name].others.map((other) => other.sha256)].join() ? "" : "they are not");
  asked = 0;
  const whole = await call();
  const d = whole.spectra ?? whole;
  check("a call fetches each of its files once", asked === files.length ? "" : `${asked} files`);
  const [rows, cols] = shape;
  const table = new Float64Array([...d.axis, ...d.X]);
  check(`${rows} spectra of ${cols} values, each as NumPy reads it, and the numbers of DatasetsTest.m`, [
    d.rows === rows && d.cols === cols && same(others[name].asNumbers[files[0]].shape, [rows + 1, cols]) ? "" : `${d.rows} x ${d.cols}`,
    sha256(new Uint8Array(table.buffer)) === others[name].asNumbers[files[0]].sha256 ? "" : "another value or axis",
    ...tested(d, whole),
  ]);
  check(`every spectrum in the order of the file, for ${role}, with an id of its own and no groups or columns`, [
    d.name === name && d.groups === null && d.samples === null ? "" : "name, groups or samples",
    same(d.ids, Array.from({ length: rows }, (_, i) => `${role === "test" ? "T" : "C"}${i + 1}`)) && same(d.sourceRows, d.ids.map((_, i) => i)) && d.roles.every((one) => one === role) ? "" : "ids, rows and roles",
  ]);
  const { source } = d;
  check("its source: the files, whose they are, the commit and the licence, the split, and what to beware of", [
    source.file === files[0] && source.sha256 === others[name].sha256 && source.referenceFile === files[1] ? "" : "files",
    source.description === known.what && source.credit === known.credit && source.sourceURL === known.sourceURL && source.citation.includes("commit d6e26c5bd5e652722e74d242021f8b327de34599") && source.terms.startsWith("MIT licence, Copyright (c) 2026 Pau Cabaneros") && source.terms.includes("/LICENSE; ") && source.terms.endsWith("data/CHEMOTOOLS_LICENSE.txt") ? "" : JSON.stringify(source),
    source.split && source.signalLabel === "Absorbance" && source.notes.length === { coffee: 3, fermentationTest: 6, fermentationTrain: 4 }[name] ? "" : "split, signal or notes",
    ...noted(d, whole),
  ]);
  const again = pw.datasets.fromCSV(pw.datasets.toCSV(d));
  check("written as CSV and read again: the same", same(again.X, d.X) && same(again.roles, d.roles) && same(again.y, d.y) && same(again.classes ?? [], d.classes ?? []) ? "" : JSON.stringify(again).slice(0, 200));
  const text = JSON.stringify(whole);
  for (const list of [d.X, d.y, d.axis, ...Object.values(whole.hplc?.columns ?? {})]) list.fill(0);
  for (const list of [d.ids, d.source.notes, ...(whole.hplc ? [whole.hplc.names, whole.hplc.units] : [])]) list.length = 0;
  check("changing a result changes no later one", JSON.stringify(await call()) === text ? "" : "it does");

  asked = 0;
  const answers = await Promise.all(["load", "loadStudy"].flatMap((way) => [name, name.toLowerCase(), name.toUpperCase()].flatMap((spelled) => [disk, { ...disk, file: kept[0] }].map(async (options) => [way, await refusal(() => pw.datasets[way](spelled, options))]))));
  check("load() and loadStudy() refuse its name, as PATworks', and say which function gives it; nothing is fetched", [
    asked ? `${asked} files` : "",
    ...answers.map(([way, { code, message, details }]) => (code === "UNKNOWN_STUDY" && details.id === "patworks:datasets:UnknownStudy" && details.study === name && message === `The ${name} study is on this page, with a function of its own, as in PATworks: await pw.datasets.${by}() gives it, not ${way}().` ? "" : `${way}: ${code} ${message}`)),
  ]);
  const taken = await Promise.all(["output", "Output", "file"].map((option) => refusal(() => call({ ...disk, [option]: "matrix" }))));
  check("it takes none of PATworks' options, and no file", taken.map(({ code, message }) => (code === "INVALID_OPTION" && message.includes(`datasets.${by}()`) ? "" : `${code} ${message}`)));
  check("nothing is fetched for a wrong option", asked ? `${asked} files` : "");

  /** The page's files, with another answer for one of them. */
  const instead = (k, answer) => ({ fetch: async (url) => (url === here[k].url ? answer() : disk.fetch(url)) });
  check("a server that has unpacked a file already is all the same", (await call({ fetch: async (url) => new Response(unpacked[here.findIndex((one) => one.url === url)]) }).then(JSON.stringify)) === text ? "" : "it is not");
  const short = (bytes) => bytes.subarray(0, bytes.length - 9);
  for (const [k, file] of here.map(({ url }) => url.pathname.split("/").at(-1)).entries()) {
    const old = [`${file} is not the file that belongs to this version of the page`, "an update is under way"];
    for (const [what, answer, ...said] of [
      ["is not found", () => new Response("", { status: 404 }), `${file} answered HTTP 404`],
      ["does not come", () => Promise.reject(new TypeError("Failed to fetch")), `${file} did not come`, "is the device offline?", "Failed to fetch"],
      ["breaks off", () => ({ ok: true, arrayBuffer: async () => Promise.reject(new TypeError("network error")) }), `${file} did not come`, "network error"],
      ["is of another version", () => new Response(gzipSync("1,2\n3,4\n")), ...old],
      ["is a page of a server", () => new Response(SIGN_IN), ...WEB_PAGE],
      ["is empty", () => new Response(""), ...old],
      ["is cut short", () => new Response(short(kept[k])), ...old],
    ]) {
      const { code, message, details } = await refusal(() => call(instead(k, answer)));
      check(`${file} ${what}: LOAD_FAILED`, code === "LOAD_FAILED" && details.study === name && said.every((part) => message.includes(part)) ? "" : `${code} ${message}`);
    }
  }
  const lacking = async (global, run) => {
    const own = Object.getOwnPropertyDescriptor(globalThis, global);
    Object.defineProperty(globalThis, global, { value: global === "crypto" ? {} : undefined, configurable: true });
    try {
      return await run();
    } finally {
      Object.defineProperty(globalThis, global, own);
    }
  };
  const old = await lacking("DecompressionStream", () => refusal(call));
  if (name === "fermentationTrain") check("a browser that cannot unpack opens it: its files are not packed", old.code === "done" ? "" : `${old.code} ${old.message}`);
  else check("a browser that cannot unpack says from which Safari on it can", old.code === "LOAD_FAILED" && old.message.includes(`${known.file}.gz is packed`) && old.message.includes("Safari 16.4 or later") ? "" : `${old.code} ${old.message}`);
  check("a page that cannot compare the hash opens its own files all the same", (await lacking("crypto", () => refusal(call))).code === "done" ? "" : "it does not");
  for (const k of here.keys()) {
    for (const [what, body, ...said] of [["another file in the place of", "1,2\n3,4\n", "is not the file that belongs to this version of the page"], ["the page of a sign-in in the place of", SIGN_IN, ...WEB_PAGE]]) {
      const { code, message } = await lacking("crypto", () => refusal(() => call(instead(k, () => new Response(body)))));
      check(`... and refuses ${what} ${files[k]}`, code === "LOAD_FAILED" && said.every((part) => message.includes(part)) ? "" : `${code} ${message}`);
    }
  }
  check("a page without the file of functions says so", await without("example-studies.js", (alone) => saidBy(alone.datasets[by]())).then((said) => (/^LOAD_FAILED: The file for example studies and MAT files did not load/.test(said) ? "" : said)));
  asked = 0;
}

console.log("\nA model of the mixtures in the fermentation\n");
{
  const reference = JSON.parse(readFileSync(`${root}tools/fixtures/example_studies_reference.json`, "utf8"));
  const section = readFileSync(`${root}README.md`, "utf8").split("\n`loadFermentationTest()` gives")[1].split("\n`loadCoffee()` gives")[0];
  const [, code] = /```js\n([^]*?)```/.exec(section);
  await pw.load({ module: readFileSync(`${root}web/pkg/patworks_wasm_bg.wasm`) });
  const { fetch } = globalThis;
  globalThis.fetch = disk.fetch;
  const AsyncFunction = (async () => {}).constructor;
  const { values, run, time, glucose, train, model } = await new AsyncFunction("pw", `${code}\nreturn { values, run, time, glucose, train, model };`)(pw).finally(() => (globalThis.fetch = fetch));
  const rms = (errors) => Math.sqrt(errors.reduce((sum, error) => sum + error * error, 0) / errors.length);
  const apart = (minutes) => rms(Array.from(time, (hour, k) => values[Math.min(Math.round((60 * hour) / minutes), run.rows - 1)] - glucose[k]));
  const third = (is) => train.take(train.ids.map((_, i) => i).filter((i) => (i % 3 === 2) === is));
  const judged = await (await model.fit(third(false))).predict(third(true));
  const found = { mixtures: rms(Array.from(judged.values, (value, i) => value - third(true).y[i])), 1.25: apart(1.25), 1.5: apart(1.5) };
  const wanted = { mixtures: reference.mixtures, ...reference.apart };
  const close = (a, b) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)); // (the same steps in another order of sums: they agree to about 1e-12)
  check("the README's lines give what NumPy and SciPy give: the prediction of every 100th spectrum, and the three errors", [
    values.length === 1626 && reference.run.every((value, k) => close(values[100 * k], value)) ? "" : `another prediction: ${reference.run.map((value, k) => values[100 * k] - value)}`,
    ...Object.entries(wanted).map(([what, value]) => (close(found[what], value) ? "" : `${what}: ${found[what]}, and not ${value}`)),
  ]);
  const say = (value) => `${value.toFixed(1)} g/L`;
  const flat = section.replace(/\s+/g, " ");
  check("... and the README has these errors", [`${say(wanted[1.25])} with 1.25 minutes`, `${say(wanted[1.5])} with 1.5`, `from the other fourteen with an error of ${say(wanted.mixtures)}`].filter((words) => !flat.includes(words)));
}

console.log("\nFrom a file of your own\n");
{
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
    const { notes = [] } = d.source;
    if (what === "glucose") check("glucose: the sets share batches one way round: set 2 has none of its own", notes[0].includes("every batch of set 2 is also in set 1") && readFileSync(`${root}README.md`, "utf8").replace(/\s+/g, " ").includes("every batch of set 2 is also in set 1") ? "" : notes[0]);
    if (what === "straw") check("straw: a note says that one spectrum is there twice, with two reference values", /rows 631 and 632, is one spectrum stored twice, with two different reference values/.test(notes[1]) ? "" : notes[1]);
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
  {
    // By load.m, lines 97 to 106: the three instruments under each other, each with the four responses; no unit where the file says "dataset units".
    const across = (...cells) => ({ cells, shape: [1, cells.length] });
    const [m5, mp5, mp6] = [0, 10, 20].map((k) => [[1 + k, 2 + k], [4 + k, 5 + k]]);
    const [d] = await opened("corn", {
      X: m5, XAxis: [[1100, 1102]], XAxisUnits: "nm", Blocks: { m5, mp5, mp6 }, Responses: [[10, 3, 8, 64], [11, 4, 9, 65]], y: [10, 11], OriginalRows: [1, 2], SampleIDs: list("1", "2"),
      ResponseNames: across("moisture", "oil", "protein", "starch"), ResponseUnits: across(...Array(4).fill("dataset units")),
    });
    const want = {
      ids: ["1 m5", "2 m5", "1 mp5", "2 mp5", "1 mp6", "2 mp6"], X: [1, 2, 4, 5, 11, 12, 14, 15, 21, 22, 24, 25], Y: [1, 2, 3].flatMap(() => [10, 3, 8, 64, 11, 4, 9, 65]), axis: [1100, 1102], names: ["moisture", "oil", "protein", "starch"], units: ["", "", "", ""],
      SampleID: ["1", "2", "1", "2", "1", "2"], Instrument: ["m5", "m5", "mp5", "mp5", "mp6", "mp6"], roles: Array(6).fill("calibration"), sourceRows: [0, 1, 0, 1, 0, 1], unit: "Wavelength nm", signal: "Absorbance",
    };
    const here = {
      ids: d.ids, X: [...d.X], Y: [...d.Y], axis: [...d.axis], names: d.responseNames, units: d.responseUnits, SampleID: d.column("SampleID").values, Instrument: d.column("Instrument").values, roles: d.roles, sourceRows: [...d.sourceRows], unit: `${d.axisName} ${d.axisUnit}`, signal: d.source.signalLabel,
    };
    check("corn: the three instruments under each other, with the four responses", Object.keys(want).filter((key) => JSON.stringify(here[key]) !== JSON.stringify(want[key])).map((key) => `${key}: ${JSON.stringify(here[key])}`));
    check("corn: one instrument, and one response, as its notes say", d.where("Instrument", "mp6").response("oil").y.join() === "3,4" && d.withGroups("SampleID").groupNames().length === 2 ? "" : "where(), response() or withGroups()");
  }

  // As arrays: a list for a row or a column, { data, shape } row by row for more, the names with a small first letter, and what the study is.
  const lists = (value) => (ArrayBuffer.isView(value) ? [value.constructor.name, ...value] : Array.isArray(value) ? value.map(lists) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, inside]) => [key, lists(inside)])) : value);
  const row = (...values) => ["Float64Array", ...values];
  const none = { X: null, y: null, XTest: null, yTest: null, xAxis: null, classValues: null, classNames: null };
  const arrays = async (name, bytes, want) => {
    const s = await inPlaceOf(name, bytes, () => pw.datasets.loadStudy(name.toUpperCase(), { file: { name: "a.mat", bytes }, ...disk }));
    const { description, splitDescription, authors, citation, sourceURL, terms, sha256: hash, ...here } = lists(s);
    const all = { name, ...want };
    check(`${name}, as arrays: ${Object.keys(all).length} fields`, [...new Set([...Object.keys(here), ...Object.keys(all)])].filter((key) => JSON.stringify(here[key]) !== JSON.stringify(all[key])).map((key) => `${key}: ${JSON.stringify(here[key])}, not ${JSON.stringify(all[key])}`));
    const study = STUDIES[name];
    check(`${name}, as arrays: what it is, which rows are which, and whose it is`, JSON.stringify([description, authors, citation, sourceURL, terms, hash]) === JSON.stringify([ARRAYS[name].what ?? study.what, ARRAYS[name].authors, study.citation, study.sourceURL, study.terms, sha256(bytes)]) && splitDescription === ARRAYS[name].split && splitDescription ? "" : JSON.stringify([description, splitDescription, authors, citation, sourceURL, terms, hash]));
    return s;
  };
  const matrix = (values, ...shape) => ({ data: row(...values), shape });
  {
    const text = [11, 12, 13, 21, 22, 23, 31, 32, 33, 41, 42, 43];
    await arrays("tablets", madeUp(), {
      task: "regression",
      ...none,
      X: matrix(text, 4, 3), y: row(101, 102, 103, 104), XTest: matrix(text.slice(0, 9).map((v) => v + 100), 3, 3), yTest: row(201, 202, 203), xAxis: row(600, 602, 604),
      XTest2: matrix(text.slice(0, 9).map((v) => v + 200), 3, 3), xAxisUnits: "nm",
      responses: matrix([301, 1, 101, 302, 2, 102, 303, 3, 103, 304, 4, 104], 4, 3), testResponses: matrix([401, 11, 201, 402, 12, 202, 403, 13, 203], 3, 3),
      responseNames: ["weight", "hardness", "assay"], responseUnits: ["mg", "kp", "mg"], referenceUncertainty: 0.5, nominalAssay: 150,
      transferStandards: { primary: matrix([21, 22, 23, 41, 42, 43], 2, 3), secondary: matrix([21.5, 22.5, 23.5, 41.5, 42.5, 43.5], 2, 3), y: row(102, 104), calibrationRowsInX: row(2, 4) },
      sampleIds: ["Cal_1", "Cal_2", "Cal_3", "Cal_4"], testSampleIds: ["Test_1", "Test_2", "Test_3"],
    });
    const across = (...cells) => ({ cells, shape: [1, cells.length] });
    const [m5, mp5, mp6] = [0, 10, 20].map((k) => [[1 + k, 2 + k, 3 + k], [4 + k, 5 + k, 6 + k]]);
    const flat = (block) => matrix(block.flat(), 2, 3);
    const corn = await arrays("corn", matFile({ study: {
      X: m5, XAxis: [[1100, 1102, 1104]], Blocks: { m5, mp5, mp6 }, Responses: [[10, 3, 8, 64], [11, 4, 9, 65]], ResponseNames: across("moisture", "oil", "protein", "starch"), ResponseUnits: across(...Array(4).fill("dataset units")),
      OriginalRows: [1, 2], SampleIDs: list("1", "2"), y: [10, 11], XAxisUnits: "nm",
    } }), {
      task: "regression",
      ...none,
      X: flat(m5), y: row(10, 11), xAxis: row(1100, 1102, 1104), blocks: { m5: flat(m5), mp5: flat(mp5), mp6: flat(mp6) }, responses: matrix([10, 3, 8, 64, 11, 4, 9, 65], 2, 4),
      responseNames: ["moisture", "oil", "protein", "starch"], responseUnits: Array(4).fill("dataset units"), originalRows: row(1, 2), sampleIds: ["1", "2"], xAxisUnits: "nm",
    });
    // One response of one instrument as a dataset, as the README has it.
    const { data, shape: [rows, width] } = corn.responses;
    const oil = new pw.Dataset({
      name: "corn, mp6", X: corn.blocks.mp6.data, axis: corn.xAxis, axisName: "Wavelength", axisUnit: corn.xAxisUnits, y: Float64Array.from({ length: rows }, (_, i) => data[i * width + 1]), responseName: corn.responseNames[1], responseUnit: "",
      ids: corn.sampleIds, roles: corn.sampleIds.map(() => "calibration"), sourceRows: corn.sampleIds.map((_, i) => i), source: { citation: corn.citation },
    });
    check("corn: one instrument and one response make a dataset", [...oil.take([1]).X].join() === "24,25,26" && [...oil.y].join() === "3,4" ? "" : JSON.stringify(oil));
    // A tensor of 2 x 3 x 2, the last index fastest.
    await arrays("dorrit", matFile({ study: {
      Tensor: { data: [111, 112, 121, 122, 131, 132, 211, 212, 221, 222, 231, 232], shape: [2, 3, 2] }, SampleMode: 1, Axes: across([[10, 4]], [[251, 253, 255]], [[230, 235]]), ModeNames: across("sample", "emission", "excitation"),
      AxisUnits: across("sample code", "nm", "nm"), OriginalRows: [1, 4], SampleIDs: list("1", "4"), Responses: [[0, 0, 0, 55], [1, 2, 3, 4]],
    } }), {
      task: "multiway",
      ...none,
      tensor: matrix([111, 112, 121, 122, 131, 132, 211, 212, 221, 222, 231, 232], 2, 3, 2), sampleMode: 1, axes: [row(10, 4), row(251, 253, 255), row(230, 235)], modeNames: ["sample", "emission", "excitation"],
      axisUnits: ["sample code", "nm", "nm"], originalRows: row(1, 4), sampleIds: ["1", "4"], responses: matrix([0, 0, 0, 55, 1, 2, 3, 4], 2, 4),
    });
    const { X: _X, y: _y, XUnassayed: _, ...rest } = await inPlaceOf("barley", matFile({ study: barley }), () => pw.datasets.loadStudy("barley", { file: matFile({ study: barley }) }));
    check("one name or unit of a response is a list too, as in loadStudy.m; the unit of the axis is a text", JSON.stringify([rest.responseNames, rest.responseUnits, rest.xAxisUnits, rest.growthLocation]) === JSON.stringify([["protein"], ["%"], "nm", ["Greenhouse", "Field", "Greenhouse"]]) ? "" : JSON.stringify(rest));
    const stored = matFile({ study: { X: [[1, 2], [1, 2]], y: [3, 4], SampleIDs: list("bio8001-1", "bio8001-1") } });
    const g = await inPlaceOf("glucose", stored, () => pw.datasets.loadStudy("glucose", { file: stored }));
    check("glucose, as arrays: every stored spectrum, and the description speaks of those", g.X.shape[0] === 2 && g.description.startsWith("786 stored Raman spectra") && g.sha256 === sha256(stored) ? "" : g.description);
    const others = { XUnassayed: [[1, 2]], BatchID: [2, 1], VisibleRangeNm: [[400, 1098]], NIRRangeNm: [[1100, 2496]], DroppedNaNWavelengthsNm: 2498 };
    const s = await inPlaceOf("straw", matFile({ study: others }), () => pw.datasets.loadStudy("straw", { file: matFile({ study: others }) }));
    check("one row of spectra is a list; the other names, and one number", JSON.stringify(lists([s.XUnassayed, s.batchId, s.visibleRangeNm, s.nirRangeNm, s.droppedNaNWavelengthsNm])) === JSON.stringify([row(1, 2), row(2, 1), row(400, 1098), row(1100, 2496), 2498]) ? "" : JSON.stringify(s));
  }
  check("nothing is fetched for it", asked ? `${asked} files` : "");
  {
    // The numbers of PublicStudiesTest.m, beerRetainsSuppliedCalibrationAndTestSplit, here all within 1e-9.
    const s = await pw.datasets.loadStudy("Beer", disk);
    const near = (values, want) => want.every((value, i) => Math.abs(values[i] - value) < 1e-9);
    check("beer, as arrays: the sizes and values of PATworks' test", [
      s.name === "beer" && s.task === "regression" ? "" : "name and task",
      JSON.stringify([s.X.shape, s.y.length, s.XTest.shape, s.yTest.length]) === "[[40,926],40,[20,926],20]" ? "" : "sizes",
      s.xAxis.length === 926 && s.xAxis.every((value, k) => value === 400 + 2 * k) ? "" : "xAxis",
      near(s.X.data, [0.809228, 0.839166, 0.857076, 0.874258, 0.884267]) && near(s.XTest.data, [0.819094, 0.846816, 0.864817, 0.886129, 0.899723]) && near([s.X.data.at(-1), s.XTest.data.at(-1)], [3.618264, 3.6110899]) ? "" : "X and XTest",
      near(s.y, [4.23, 6.02, 6.4899998, 8.9200001, 8.9799995]) && near(s.yTest, [4.2399998, 7.1399999, 10.0699997, 10.3900003, 10.5100002]) && near([s.y.at(-1), s.yTest.at(-1)], [18.7600002, 16.1700001]) ? "" : "y and yTest",
      s.classValues === null && s.classNames === null ? "" : "classes",
      JSON.stringify([s.xAxisUnits, s.responseNames, s.responseUnits]) === '["nm",["original extract"],["% Plato"]]' ? "" : `the names are not those of beer.mat: ${s.responseNames}`,
      s.sha256 === ours.sha256 && s.citation && s.sourceURL === ours.sourceURL && s.terms && s.splitDescription && s.description ? "" : "what it is",
      asked === 1 ? "" : `${asked} files are fetched`,
    ]);
    s.X.data.fill(0);
    s.authors.length = 0;
    const again = await pw.datasets.loadStudy("beer", disk);
    check("changing a result changes no later one", near(again.X.data, [0.809228]) && again.authors.length === 3 ? "" : "it does");
    const gone = await refusal(() => pw.datasets.loadStudy("beer", { fetch: async () => new Response("", { status: 404 }) }));
    check("beer that does not come is said to be missing", gone.code === "LOAD_FAILED" ? "" : gone.message);
    const body = readFileSync(`${root}web/data/beer.json`, "utf8");
    const incomplete = "is not the file of the study, or not the whole of it";
    for (const [what, answer, ...said] of [
      ["the page of a sign-in", () => new Response(SIGN_IN), ...WEB_PAGE],
      ["the notice of a proxy, after some blank lines", () => new Response("\n\n  <html><body>Blocked</body></html>"), ...WEB_PAGE],
      ["the answer of a proxy in JSON", () => new Response('{"error":"blocked"}'), incomplete], ["null", () => new Response("null"), incomplete], ["nothing", () => new Response(""), incomplete], ["half of it", () => new Response(body.slice(0, body.length / 2)), incomplete],
      ["no answer", () => Promise.reject(new TypeError("Load failed")), "did not come; is the device offline? (Load failed)"],
      ["an answer that breaks off", () => ({ ok: true, text: async () => Promise.reject(new TypeError("network error")) }), "did not come", "network error"],
    ]) {
      for (const asks of ["load", "loadStudy"]) {
        const { code, message, details } = await refusal(() => pw.datasets[asks]("beer", { fetch: async () => answer() }));
        check(`${asks}("beer") with ${what} in the place of its file: LOAD_FAILED, and what came`, code === "LOAD_FAILED" && details.study === "beer" && message.startsWith("The beer study did not load: beer.json ") && said.every((part) => message.includes(part)) ? "" : `${code} ${message}`);
      }
    }
    asked = 0;
  }

  const page = new TextEncoder().encode("\n\n<!DOCTYPE html>\n<html lang=\"en\">");
  for (const [what, call, file, code, ...said] of [
    ["a file that is not PATworks'", "tablets", { name: "mine.mat", bytes: madeUp() }, "STUDY_FILE", "mine.mat is not PATworks' tablets.mat", `${madeUp().length} bytes`, sha256(madeUp()).slice(0, 12), "893860d8ce64", "readMAT", `repository (${PATWORKS})`],
    ["the same without a name", "tablets", madeUp(), "STUDY_FILE", "The file is not PATworks' tablets.mat"],
    ["the page about the file, saved in its place", "tablets", { name: "tablets.mat", bytes: page }, "STUDY_FILE", "is a web page", "Download raw file"],
    ["an empty file", "tablets", new Uint8Array(0), "STUDY_FILE", "it has 0 bytes"],
    ["a name of no attached file", "tablets", undefined, "NO_BYTES", 'load("tablets") needs the bytes', "is the file attached"],
    ["text", "tablets", "MATLAB 5.0", "NO_BYTES", "it was given text"],
    ["a list", "tablets", [1, 2], "NO_BYTES", "a list"],
    ["an empty name", "tablets", { name: "", bytes: madeUp() }, "INVALID_OPTION", "non-empty"],
    ["the study of this page", "beer", madeUp(), "STUDY_FILE", "is on this page"],
    ["one that is no table", "dorrit", madeUp(), "MULTIWAY", "three dimensions"],
    ["the other one", "iris", madeUp(), "STUDY_FILE", 'The iris study is on this page, so load("iris") takes no file'],
    ["as arrays, a file that is not PATworks'", "loadStudy corn", madeUp(), "STUDY_FILE", "is not PATworks' corn.mat"],
    ["as arrays, a name of no attached file", "loadStudy dorrit", undefined, "NO_BYTES", 'loadStudy("dorrit") needs the bytes', "is the file attached"],
    ["as arrays, the study of this page", "loadStudy beer", madeUp(), "STUDY_FILE", 'so loadStudy("beer") takes no file'],
    ["as arrays, the other one", "loadStudy iris", undefined, "STUDY_FILE", 'so loadStudy("iris") takes no file'],
    ["a name of no study", "unknown", madeUp(), "UNKNOWN_STUDY", "no study called"],
  ]) {
    const [name, asked = "load"] = call.split(" ").reverse();
    const error = await refusal(() => pw.datasets[asked](name, { file }));
    check(`${what}: ${code}`, [error.code === code && error instanceof pw.PatworksError ? "" : `${error.code}`, ...said.map((part) => (error.message.includes(part) ? "" : `it does not say ${part}: ${error.message}`))]);
  }
  const { details } = await refusal(() => pw.datasets.load("tablets", { file: { name: "mine.mat", bytes: madeUp() } }));
  check("the details of such a refusal: the file it should be, and the one it is", details.study === "tablets" && details.repository === PATWORKS && details.file === "tablets.mat" && details.sha256 === upstream.studies.tablets.sha256 && details.folder === upstream.studies.tablets.folder && details.given.file === "mine.mat" && details.given.bytes === madeUp().length && details.given.sha256 === sha256(madeUp()) ? "" : JSON.stringify(details));
  const other = await inPlaceOf("barley", madeUp(), () => refusal(() => pw.datasets.load("tablets", { file: { name: "a.mat", bytes: madeUp() } })));
  check("the file of another study is named as that", other.code === "STUDY_FILE" && other.message.startsWith("a.mat belongs to the barley study; the tablets study is in tablets.mat.") ? "" : other.message);
  const own = await inPlaceOf("iris", madeUp(), () => refusal(() => pw.datasets.load("tablets", { file: { name: "a.mat", bytes: madeUp() } })));
  check("... and one of this page as that", own.message.endsWith('a.mat belongs to the iris study; the tablets study is in tablets.mat. await pw.datasets.load("iris") gives it without a file.') ? "" : own.message);
  const train = await refusal(() => pw.datasets.load("tablets", { file: { name: "a.csv", bytes: readFileSync(STUDIES.fermentationTrain.here[0].url) } }));
  check("... and one with a function of its own as that", train.message.endsWith("a.csv belongs to the fermentationTrain study; the tablets study is in tablets.mat. await pw.datasets.loadFermentationTrain() gives it without a file.") ? "" : train.message);
  {
    // (The two that are not the first file of a study in the catalogue, with a made-up file in their place.)
    const [labels] = STUDIES.coffee.others;
    const before = [ARRAYS.beer.sha256, labels.sha256];
    const named = async (asked) => refusal(() => pw.datasets[asked]("tablets", { file: { name: "b.mat", bytes: madeUp() } }));
    ARRAYS.beer.sha256 = sha256(madeUp());
    const asBeer = [await named("load"), await named("loadStudy")];
    [ARRAYS.beer.sha256, labels.sha256] = [before[0], ARRAYS.beer.sha256];
    const asLabels = await named("load");
    labels.sha256 = before[1];
    check("PATworks' beer.mat is named too, and needs no file", asBeer.map(({ code, message }, k) => (code === "STUDY_FILE" && message === `b.mat belongs to the beer study; the tablets study is in tablets.mat. Beer is on this page, and await pw.datasets.${["load", "loadStudy"][k]}("beer") takes no file.` ? "" : message)));
    check("and so is the second file of a study", asLabels.code === "STUDY_FILE" && asLabels.message.startsWith("b.mat belongs to the coffee study") ? "" : asLabels.message);
  }
  const { crypto: here } = globalThis;
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
  const unsure = await refusal(() => pw.datasets.load("tablets", { file: madeUp() }));
  Object.defineProperty(globalThis, "crypto", { value: here, configurable: true });
  check("a page that cannot compare the hash refuses, and says why", unsure.code === "STUDY_FILE" && unsure.message.includes("not opened over https") ? "" : unsure.message);
  check("no file of a study in this check: the catalogue is as it was", STUDIES.tablets.sha256 === upstream.studies.tablets.sha256 && STUDIES.barley.sha256 === upstream.studies.barley.sha256 && STUDIES.coffee.others[0].sha256 === upstream.studies.coffee.others[0].sha256 ? "" : "it is changed");
}

console.log("\nThe granules, in files as PATworks' GranuleViewsTest.m makes them\n");
{
  const states = { ambient: "ambient_moisture", controlled: "moisture_controlled" };
  const list = (name, values) => (JSON.stringify(values.here) === JSON.stringify(values.want) ? "" : `${name}: ${JSON.stringify(values.here)}, not ${JSON.stringify(values.want)}`);
  /**
   * The four files of makeFiles() in that test: six scans, of two vials, at three
   * wavenumbers, those of the controlled state in another order and larger by 5.
   * `change(state, d)` changes what goes into the files of a state.
   */
  const four = (change = () => {}) => Object.fromEntries(Object.entries(states).flatMap(([state, called]) => {
    const order = state === "controlled" ? [3, 4, 5, 0, 1, 2] : [0, 1, 2, 3, 4, 5];
    const none = { data: [], shape: [0, 0] };
    const d = {
      data: order.map((i) => [0, 6, 12].map((column) => i + 1 + column + (state === "controlled" ? 5 : 0))),
      scans: order.map((i) => `RH00_${i < 3 ? "API02_RW1_v1" : "API05_RW1_v2"}.${i % 3}`),
      roles: order.map((i) => (i < 3 ? "Cal" : "Test")),
      called: "Role",
      references: order.map((i) => (i < 3 ? 2 : 5)),
      axis: [30, 20, 10],
      rows: [1, 2, 3, 4, 5, 6],
      cols: [1, 2, 3],
      names: [`Granules_NIR_data_${called}`, `Granules_API_reference_${called}`],
    };
    change(state, d);
    // (By places [row or column, 1 or 2, set]: {1,1,1}, {1,1,2}, {1,2,1}, {1,2,2}, then the columns'.)
    const label = { cells: [d.scans, d.roles, none, d.called, none, none, none, none], shape: [2, 2, 2] };
    const spectra = d.whole ?? { data: d.data, label, include: { cells: [[d.rows], none, [d.cols], none], shape: [2, 2] }, axisscale: { cells: [none, none, [d.axis], none], shape: [2, 2] } };
    return [[`Granules_NIR_data_${called}.mat`, matFile({ [d.names[0]]: spectra })], [`Granules_API_reference_${called}.mat`, matFile({ [d.names[1]]: d.references })]];
  }));
  const open = (files) => pw.datasets.loadBjerringGranules(files);
  /** A dataset of the granules in plain lists. */
  const plain = (d) => ({ name: d.name, ids: d.ids, roles: d.roles, y: [...d.y], X: [...d.X], axis: [...d.axis], about: [d.axisName, d.axisUnit, d.responseName, d.responseUnit], samples: d.samples.columns.map(({ name, values }) => [name, ...values]), rows: d.sourceRows, groups: d.groups });
  const want = (state, X, more = {}) => ({
    name: `granules, ${state}`, ids: ["API02_RW1_v1", "API05_RW1_v2"], roles: ["calibration", "test"], y: [2, 5], X, axis: [30, 20, 10],
    about: ["Wavenumber", "cm^-1", "API", "% w/w"], samples: [["SampleID", "API02_RW1_v1", "API05_RW1_v2"], ["HumidityCode", "RH00", "RH00"]], rows: state === "ambient" ? [0, 3] : [3, 0], groups: null, ...more,
  });

  const files = four();
  const { ambient, controlled, scansPerVial, ...rest } = await open(files);
  check("reorderedMoistureViewsJoinByVial: the vials of both states, and the difference of 5", [
    list("ambient", { here: plain(ambient), want: want("ambient", [2, 8, 14, 5, 11, 17]) }),
    list("controlled", { here: plain(controlled), want: want("controlled", [7, 13, 19, 10, 16, 22]) }),
    scansPerVial === 3 && !Object.keys(rest).length ? "" : "scansPerVial",
  ]);
  const hash = (name) => createHash("sha256").update(files[name]).digest("hex");
  check("each has its own files, whose data it is, on what terms, and what to beware of", [[ambient, states.ambient], [controlled, states.controlled]].map(([{ source }, called]) =>
    source.file === `Granules_NIR_data_${called}.mat` && source.sha256 === hash(source.file) && source.referenceFile === `Granules_API_reference_${called}.mat` && /Bjerring/.test(source.credit) && source.sourceURL.startsWith("https://") && source.terms && source.split && source.notes.length === 3 ? "" : JSON.stringify(source)));
  {
    // The line of the notes, as it stands there.
    const line = /data\.withSamples.*?\.withGroups\("Granules"\)/.exec(controlled.source.notes[1])?.[0];
    const grouped = line && new Function("data", `return ${line}`)(controlled);
    check("the vials of one make as groups, by the line in the notes", grouped?.groups?.join() === "API02_RW1,API05_RW1" ? "" : `${line}: ${grouped?.groups}`);
  }
  const code = async (what, bad, codeOf, id, ...said) => {
    const error = await refusal(() => open(bad));
    check(`${what}: ${id ?? codeOf}`, [
      error instanceof pw.PatworksError && error.code === codeOf && error.details?.id === id ? "" : `${error.code} ${error.details?.id} ${error.message}`,
      ...said.map((part) => (error.message?.includes(part) ? "" : `it does not say ${part}: ${error.message}`)),
    ]);
  };
  const only = (which, edit) => four((state, d) => state === which && edit(d));
  await code("rejectsIncompatibleReference", only("controlled", (d) => (d.references = [9, 9, 9, 2, 2, 2])), "PAIRING_MISMATCH", "patworks:datasets:Pairing", "API05_RW1_v2 has the reference value 5 in one and 9 in the other");
  {
    // legacyDatasetFallbackIsQuietAndPreservesVials: the objects of both states are in one file, which is each state's.
    const old = new Uint8Array(readFileSync(`${root}tools/fixtures/mat/patworks_legacy_objects.mat`));
    const { ambient, controlled } = await open({ ...files, "Granules_NIR_data_ambient_moisture.mat": old, "Granules_NIR_data_moisture_controlled.mat": { name: "copy.mat", bytes: old.buffer } });
    check("legacyDatasetFallbackIsQuietAndPreservesVials: objects of the class dataset", [
      list("ambient", { here: [ambient.ids, ambient.roles, [...ambient.y], [...ambient.axis], [...ambient.X]], want: [["API02_RW1_v1", "API05_RW1_v2"], ["calibration", "test"], [2, 5], [30, 20, 10], [2, 8, 14, 5, 11, 17]] }),
      list("controlled", { here: [controlled.ids, [...controlled.X]], want: [ambient.ids, [7, 13, 19, 10, 16, 22]] }),
    ]);
  }
  {
    // A seventh scan and a second channel that the file leaves out; the roles and the humidity of the ambient state are not used.
    const { ambient, controlled } = await open(four((state, d) => {
      d.data = [[100, 100, 100], ...d.data];
      d.data.forEach((row) => row.splice(1, 0, NaN));
      d.scans = ["no scan", ...d.scans.map((scan) => scan.replace("RH00", state === "ambient" ? "RHNapN" : "RH11p0"))];
      d.roles = ["", ...(state === "ambient" ? d.roles.map(() => "  Batch 1") : d.roles.map((role) => ` ${role}`))];
      d.called = " rolE ";
      d.references = [NaN, ...d.references];
      d.axis = [30, 25, 20, 10];
      d.rows = [7, 6, 5, 4, 3, 2];
      d.cols = [1, 3, 4];
    }));
    const samples = [["SampleID", "API02_RW1_v1", "API05_RW1_v2"], ["HumidityCode", "RH11p0", "RH11p0"]];
    check("rows and columns that the file leaves out are left out, and the first row of a vial is its first in the order that the file gives", [
      list("ambient", { here: plain(ambient), want: want("ambient", [2, 8, 14, 5, 11, 17], { rows: [3, 6], samples }) }),
      list("controlled", { here: plain(controlled), want: want("controlled", [7, 13, 19, 10, 16, 22], { rows: [6, 3], samples }) }),
    ]);
  }

  {
    // Three makes of four vials, in the order of the file; and in that of MATLAB's unique(), by their letters: no number is read, and capitals come first.
    const makes = ["api01_RW1", "API02_RW1p5", "API02_RW1"];
    const written = makes.flatMap((make) => ["v2", "v20", "v10", "v1"].map((vial) => `${make}_${vial}`));
    const sorted = ["API02_RW1_v1", "API02_RW1_v10", "API02_RW1_v2", "API02_RW1_v20", "API02_RW1p5_v1", "API02_RW1p5_v10", "API02_RW1p5_v2", "API02_RW1p5_v20", "api01_RW1_v1", "api01_RW1_v10", "api01_RW1_v2", "api01_RW1_v20"];
    const { ambient, controlled } = await open(four((state, d) => {
      const scans = written.flatMap((vial, k) => [0, 1, 2].map((scan) => ({ vial, scan, k })));
      const shift = state === "controlled" ? 0.5 : 0;
      Object.assign(d, { data: scans.map(({ scan, k }) => [k + scan / 10, Math.sin(k) + shift, (k % 5) - shift]), scans: scans.map(({ vial, scan }) => `RH00_${vial}.${scan}`), roles: scans.map(() => "Cal"), references: scans.map(({ k }) => 2 + (k % 4)), rows: scans.map((_, i) => i + 1) });
    }));
    check("the vials are in the order of their names as text, as unique() has them: v1, v10, v2", [ambient, controlled].map((d) => (d.ids.join() === sorted.join() && d.column("SampleID").values.join() === sorted.join() ? "" : d.ids.join())));
    // What the notes say to do with both states, by the lines as they stand there and in the README.
    const readme = readFileSync(`${root}README.md`, "utf8");
    const [stacking] = /pw\.datasets\.stack\(.*?\}\)\)\)/.exec(controlled.source.notes[0]) ?? [];
    const [grouping] = /data\.withSamples.*?\.withGroups\("Granules"\)/.exec(controlled.source.notes[1]) ?? [];
    const both = stacking && new Function("pw", "ambient", "controlled", `return ${stacking}`)(pw, ambient, controlled);
    const byMake = grouping && new Function("data", `return ${grouping}`);
    check("both states in one dataset, by the line in the notes: each row has its own id, and its vial", both ? [
      both.rows === 24 && both.ids.join() === [" ambient", " controlled"].flatMap((state) => sorted.map((id) => id + state)).join() ? "" : both.ids.join(),
      both.samples?.names.join() === "SampleID,HumidityCode" && both.column("SampleID").values.join() === [...sorted, ...sorted].join() ? "" : "the vials are lost",
      [...both.X].join() === [...ambient.X, ...controlled.X].join() ? "" : "the spectra",
    ] : "no such line");
    check("and the makes as groups, in one state and in both", both && [controlled, both].map((d) => (byMake(d).groupNames().sort().join() === [...makes].sort().join() ? "" : byMake(d).groupNames().join())));
    check("the README has the same two lines", [stacking, grouping].map((line) => (line && readme.includes(line) ? "" : line)));
    await pw.load({ module: readFileSync(`${root}web/pkg/patworks_wasm_bg.wasm`) });
    const model = pw.pipeline(pw.snv(), pw.pls({ components: 1 }));
    const warned = async (d, split) => (await pw.crossValidate(model, d, split)).warnings;
    const [parted, whole, made] = [await warned(both, { folds: 5 }), await warned(both.withGroups("SampleID"), { method: "groups" }), await warned(byMake(both), { method: "groups" })];
    check("a validation that parts the two rows of a vial says so, and one by vial or by make has nothing to say", [
      parted.some((text) => text.includes("of 12 groups (SampleID) have rows in more than one fold")) ? "" : `it says: ${parted}`,
      whole.length + made.length ? `by vial: ${whole}; by make: ${made}` : "",
    ]);
  }

  const { "Granules_API_reference_ambient_moisture.mat": _, "Granules_NIR_data_moisture_controlled.mat": spectra, ...two } = files;
  await code("two files of the four, one under another name", { ...two, "Granules_NIR_data_moisture_controlled (1).mat": spectra, "beer.csv": "" }, "MISSING_FILE", "patworks:datasets:File", "missing: Granules_API_reference_ambient_moisture.mat, Granules_NIR_data_moisture_controlled.mat. (Granules_NIR_data_moisture_controlled (1).mat is none of these names.)", "Granules.zip", "https://");
  {
    // The `files` of a script throws for a name that it has not.
    const cell = new Proxy(Object.freeze({ __proto__: null, ...two }), { get: (target, name) => { if (typeof name !== "string" || name in target || name === "then") return target[name]; throw new Error(`No attached file is called "${name}".`); } });
    await code("the same with the files of the script cell", cell, "MISSING_FILE", "patworks:datasets:File", "missing: Granules_API_reference_ambient_moisture.mat, Granules_NIR_data_moisture_controlled.mat. They");
  }
  for (const [what, given] of [["nothing", undefined], ["a folder", "granules"], ["a list", [spectra]]]) await code(`${what} in the place of the files`, given, "INVALID_OPTION", undefined, "the four files of the study by their names");
  check("no options", (await refusal(() => pw.datasets.loadBjerringGranules(files, { state: "ambient" }))).code === "INVALID_OPTION" ? "" : "taken");
  await code("text in the place of bytes", { ...files, "Granules_NIR_data_ambient_moisture.mat": "text" }, "NO_BYTES", undefined, "it was given text");
  await code("a file that is no MAT file", { ...files, "Granules_NIR_data_ambient_moisture.mat": new Uint8Array(300) }, (await refusal(() => pw.datasets.readMAT(new Uint8Array(300)))).code, undefined, "Granules_NIR_data_ambient_moisture.mat");

  const format = (what, id, edit, ...said) => code(what, only("controlled", edit), "STUDY_FORMAT", `patworks:datasets:${id}`, ...said);
  await format("a variable of another name", "Variable", (d) => (d.names[0] = "x"), "Granules_NIR_data_moisture_controlled.mat has no variable Granules_NIR_data_moisture_controlled; it has x");
  await format("the same in the references", "Variable", (d) => (d.names[1] = "y"), "has no variable Granules_API_reference_moisture_controlled; it has y");
  await format("numbers and no object", "DatasetLayout", (d) => (d.whole = d.data), "no data, include, label, axisscale");
  await format("a text and no object", "DatasetLayout", (d) => (d.whole = "x"), "no data, include, label, axisscale");
  await format("labels for too few rows", "DatasetLayout", (d) => d.scans.pop(), "5 labels for 6 rows");
  await format("roles for too few rows", "DatasetLayout", (d) => d.roles.pop(), "5 roles for 6 rows");
  await format("too few wavenumbers", "DatasetLayout", (d) => d.axis.pop(), "2 wavenumbers for 3 columns");
  await format("too few reference values", "DatasetLayout", (d) => d.references.pop(), "Granules_API_reference_moisture_controlled.mat has 5 numbers for its 6 rows");
  await format("references that are text", "DatasetLayout", (d) => (d.references = "six"), "has no numbers");
  await format("rows that are not there", "DatasetLayout", (d) => (d.rows = [1, 2, 7]), "which rows of data count");
  await format("columns that are not there", "DatasetLayout", (d) => (d.cols = [0]), "which columns of data count");
  await format("labels that are not called Role", "Role", (d) => (d.called = "Batch"), 'called "Batch", and not "Role"');
  for (const label of ["API02_RW1_v1.0", "RH00_API02_RW1.0", "RH00_API02_RW1_v1", "RH_API02_RW1_v1.0", "RH00_API02_RW1_v1.0b"]) await format(`the scan "${label}"`, "Identity", (d) => (d.scans[3] = label), `"${label}"`, "RH11p0_API02p00_RW1p0_v12.0");
  await format("a scan twice", "Replicates", (d) => (d.scans[1] = d.scans[0]), "API05_RW1_v2", "has the scans 0, 0, 2, and needs 0, 1 and 2");
  await format("a vial with two scans", "Replicates", (d) => (d.rows = [1, 2, 4, 5, 6]), "API05_RW1_v2", "has the scans 0, 1, and needs");
  await format("a vial with no reference value", "Replicates", (d) => (d.references = [NaN, NaN, NaN, 2, 2, 2]), "has no reference value");
  await format("one scan with another reference value", "Replicates", (d) => (d.references[5] = 3), "API02_RW1_v1", "not the same reference value");
  await format("one scan without a reference value", "Replicates", (d) => (d.references[5] = NaN), "API02_RW1_v1", "not the same reference value");
  await format("one scan with another role", "Replicates", (d) => (d.roles[4] = "Test"), "not the same role");
  await format("one scan at another humidity", "Replicates", (d) => (d.scans[4] = d.scans[4].replace("RH00", "RH11")), "not the same humidity");
  await code("a scan with a gap", only("ambient", (d) => (d.data[4][1] = NaN)), "STUDY_FORMAT", "MATLAB:validators:mustBeFinite", '"RH00_API05_RW1_v2.1" in Granules_NIR_data_ambient_moisture.mat has no number at 20');
  const pairing = (what, edit, ...said) => code(what, only("controlled", edit), "PAIRING_MISMATCH", "patworks:datasets:Pairing", ...said);
  await pairing("another vial in one state", (d) => (d.scans = d.scans.map((scan) => scan.replace("v2", "v3"))), "API05_RW1_v3, API05_RW1_v2 is only in one of them");
  await pairing("other wavenumbers in one state", (d) => (d.axis[2] = 11), "wavenumbers differ");
  await pairing("a role that is neither Cal nor Test", (d) => (d.roles = d.roles.map((role) => role.toLowerCase())), 'gives API02_RW1_v1 the role "cal"');
}

console.log(`\nThe catalogue against PATworks' (${upstream.patworksCommit.slice(0, 7)})\n`);
const sameTexts = (texts, upstreams) => texts.length === upstreams.length && upstreams.every((text, k) => text.length === texts[k].length && [...text].every((letter, i) => letter === "?" || letter === texts[k][i]));
check(`the ${names.length} studies beside beer`, JSON.stringify(Object.keys(STUDIES).sort()) === JSON.stringify(names) ? "" : Object.keys(STUDIES).join(", "));
for (const [name, study] of Object.entries(others)) {
  const [here, faults] = [STUDIES[name] ?? {}, []];
  for (const key of ["folder", "file", "bytes", "sha256", "others", "sourceURL"]) if (key in study && JSON.stringify(here[key]) !== JSON.stringify(study[key])) faults.push(`${key}: ${JSON.stringify(here[key])}, PATworks ${JSON.stringify(study[key])}`);
  // (A letter that is damaged in PATworks' catalogue stands there as "?".)
  if (study.citation && !sameTexts([here.citation ?? ""], [study.citation])) faults.push(`citation: ${here.citation}`);
  if (study.task && (study.task === "multiway") !== Boolean(here.multiway)) faults.push(`it is ${study.task}`);
  if (study.authors && !sameTexts(ARRAYS[name].authors, study.authors)) faults.push(`authors: ${ARRAYS[name].authors}`);
  check(`${name}: file, size, SHA-256${study.citation ? ", source, authors and citation" : ""}`, faults);
}

check("beer: file, SHA-256, source and authors", ARRAYS.beer.file === ours.file && ARRAYS.beer.sha256 === ours.sha256 && ARRAYS.beer.sourceURL === ours.sourceURL && sameTexts(ARRAYS.beer.authors, ours.authors) ? "" : JSON.stringify(ARRAYS.beer));

console.log("\nThe repository\n");
const large = new Map(away.flatMap(([, study]) => [study, ...(study.others ?? [])]).map(({ bytes, sha256 }) => [bytes, sha256]));
/** A file as it is, and what is packed in it. */
const inside = (path) => {
  const bytes = readFileSync(`${root}${path}`);
  return path.endsWith(".gz") ? [bytes, gunzipSync(bytes)] : [bytes];
};
const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 1e8 }).split("\0").filter(Boolean);
const there = files.filter((path) => {
  const size = statSync(`${root}${path}`, { throwIfNoEntry: false })?.size;
  return size !== undefined && (large.has(size) || path.endsWith(".gz")) && inside(path).some((bytes) => sha256(bytes) === large.get(bytes.length));
});
check(`none of its ${files.length} files is a file of a study that is not on the page`, files.length > 100 ? [...there, ...files.filter((path) => /(^|\/)granules[_.]/i.test(path))] : "git lists no files");
const notices = readFileSync(`${root}third_party/NOTICE.md`, "utf8");
/** Which files of data are not in the notices, with the SHA-256 of what they were made from (null: a licence text or our own numbers). */
const unsaid = (paths) => paths.filter((path) => {
  const from = { "web/data/beer.json": [ours.sha256], "web/data/iris.json": [others.iris.sha256], "web/data/train_spectra.csv": [others.fermentationTrain.sha256], "web/data/train_hplc.csv": [others.fermentationTrain.others[0].sha256], "web/data/bench-reference.json": null, "web/data/on-demand/coffee_spectra.csv.gz": [others.coffee.sha256], "web/data/on-demand/coffee_labels.csv": [others.coffee.others[0].sha256], "web/data/on-demand/fermentation_spectra.csv.gz": [others.fermentationTest.sha256], "web/data/on-demand/fermentation_hplc.csv": [others.fermentationTest.others[0].sha256], "web/data/CHEMOTOOLS_LICENSE.txt": null }[path];
  return from !== null && !(from && notices.includes(`\`${path}\``) && from.every((hash) => notices.includes(hash)));
});
const data = files.filter((path) => path.startsWith("web/data/"));
check(`each of the ${data.length} files of web/data/ is in third_party/NOTICE.md with the SHA-256 of its source, or is no data of others`, data.length > 2 ? unsaid(data) : "there are none");
check("... a new one that is not is found", unsaid([...data, "web/data/on-demand/new.csv"]).join() === "web/data/on-demand/new.csv" ? "" : "it is not");
check("the licence of chemotools, here and on the page, is that of its commit d6e26c5", ["third_party", "web/data"].filter((folder) => sha256(readFileSync(`${root}${folder}/CHEMOTOOLS_LICENSE.txt`)) !== "e12935d2ccb7541b0c9ded4fdf5789f9473f07c337d0c06b0edea6e0d4b58a04"));

console.log(failures ? `\n${failures} check(s) FAILED.` : "\nEvery example study has its answer, and no file of those that are not on the page is here.");
process.exit(failures ? 1 : 0);
