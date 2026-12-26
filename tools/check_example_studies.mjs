#!/usr/bin/env node
// PATworks' example studies by name (pw.datasets.load; web/example-studies.js):
//   - "beer" opens in any case, and no other name does; every study of PATworks
//     has the answer that is right for it (which file, how large, where, why it
//     is not on the page), and anything else is refused with the names;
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
import { STUDIES } from "../web/example-studies.js";
import { atStart, laterParts, saidBy, without } from "./later_parts.mjs";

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
      if (!message.endsWith(`Attach your own copy: ${study.file.endsWith(".mat") ? "await pw.datasets.readMAT" : "pw.datasets.fromCSV"}(files["${study.file}"]) reads ${study.file.endsWith(".mat") ? "its spectra and values" : "the spectra"}.`)) faults.push(`it does not say how to read a copy: ${message}`);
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
for (const options of [{ output: "matrix" }, { file: new Uint8Array(1) }]) for (const name of ["beer", "iris"]) check(`${name}: "${Object.keys(options)[0]}" is no option`, (await refusal(() => pw.datasets.load(name, options))).code === "INVALID_OPTION" ? "" : "taken");
check("nothing is fetched for a refusal", asked ? `${asked} files` : "");
check("the list waits for the first of these names, and a page without it says so", [
  laterParts.includes("example-studies.js") && !atStart().has("example-studies.js") ? "" : "it loads at the start",
  await without("example-studies.js", (alone) => saidBy(alone.datasets.load("iris"))).then((said) => (/^LOAD_FAILED: The file for example studies and MAT files did not load; is the device offline\?/.test(said) ? "" : said)),
]);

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
