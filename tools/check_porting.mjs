#!/usr/bin/env node
// Check docs/PORTING.md against PATworks' list of public functions, the
// public API (web/patworks.js), the page and itself:
//   - every public function and class of PATworks has exactly one row, and
//     every row names one that exists (tools/fixtures/upstream_functions.json,
//     written by tools/list_upstream_functions.py from the source); an old
//     name kept for compatibility is noted at the row of its current name;
//   - its Summary line and the sentence under it count exactly what the
//     tables have, and it names the commit of the list;
//   - every status is a known one, and a planned wave is one of the plan's;
//   - every `pw.name` a row's note names is an export of patworks.js;
//   - a page view names an element that exists in web/index.html or
//     web/monitor.html, or a declaration of web/plot.js;
//   - no row planned, waiting or excluded is an export of patworks.js under
//     its own name (as intervalPLSSearch was, once).
//
//   node tools/check_porting.mjs

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(`${root}${path}`, "utf8");
const doc = read("docs/PORTING.md");
const api = read("web/patworks.js");
const upstream = JSON.parse(read("tools/fixtures/upstream_functions.json"));

let failures = 0;
const check = (what, actual, wanted) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: got ${JSON.stringify(actual)}, want ${JSON.stringify(wanted)}`}`);
};

// The module itself (importing it loads nothing yet), so members such as pw.datasets.fromOPUS are seen as they are.
const pw = await import(new URL("../web/patworks.js", import.meta.url).href);
const exports = new Set(Object.keys(pw));
check("patworks.js exports what its source declares", [...api.matchAll(/^export (?:async )?(?:function\*? |const |let |class )([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]).filter((name) => !exports.has(name)), []);
/** Does pw.<a>.<b>… exist (a dotted name: an export and its members)? */
const resolves = (dotted) => dotted.split(".").reduce((owner, part) => (owner !== undefined && owner !== null && Object.hasOwn(Object(owner), part) ? owner[part] : undefined), pw) !== undefined;
const STATUSES = ["ported", "partly ported", "in progress", "planned", "waiting for a real need", "excluded", "page view", "page view in part", "no page view yet"];
const VIEWS = ["page view", "page view in part"];
const kind = (status) => status.replace(/^planned, wave (?:9|1[0-5])$/, "planned"); // the plan's waves; any other stays as it is, and is unknown

/** The rows of the document's tables; names are PATworks' calls without "patworks.". */
function readRows(text) {
  const rows = [];
  let section = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("## ")) section = line.slice(3).trim().replace(/^patworks\.?/, "");
    if (!line.startsWith("| `")) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    const names = cells[1].replace(/`|\(.*?\)/g, "").split(/[/+]/).map((name) => name.trim());
    rows.push({ names: names.map((name) => (section ? `${section}.${name}` : name)), status: cells[2], note: cells.slice(5).join("|") });
  }
  return rows;
}

/** What is wrong between the document and PATworks' list: names, old names, counts and commit. */
function coverage(text) {
  const rows = readRows(text);
  const current = upstream.functions.filter((f) => !f.movedTo).map((f) => f.name);
  const old = upstream.functions.filter((f) => f.movedTo);
  const known = new Set(current);
  const seen = new Map();
  for (const row of rows) for (const name of row.names) seen.set(name, [...(seen.get(name) ?? []), row]);
  const counts = Object.fromEntries(STATUSES.map((status) => [status, rows.filter((row) => kind(row.status) === status).length]));
  const summary = `Summary: ${STATUSES.map((status) => `${counts[status]} ${status}`).join(", ")} (of ${rows.length}).`;
  const sentence = `The ${rows.length} rows name ${current.length} of the ${upstream.functions.length} public functions and classes; the other ${old.length} are old names`;
  return {
    withoutRow: current.filter((name) => !seen.has(name)),
    notInPatworks: [...seen.keys()].filter((name) => !known.has(name)),
    twice: [...seen].filter(([, at]) => at.length > 1).map(([name]) => name),
    oldNamesNotNoted: old.filter((f) => !seen.get(f.movedTo)?.some((row) => row.note.includes(`\`${f.name}\``))).map((f) => f.name),
    unknownStatus: rows.filter((row) => !STATUSES.includes(kind(row.status))).map((row) => `${row.names[0]}: ${row.status}`),
    summary: text.split("\n").filter((line) => line.startsWith("Summary: ")).every((line) => line === summary) && text.includes(`\n${summary}\n`) ? "right" : `should be "${summary}"`,
    sentence: text.includes(`\n${sentence}`) ? "right" : `should be "${sentence} ..."`,
    commit: text.includes(`commit ${upstream.patworksCommit.slice(0, 7)})`) ? "right" : `should name ${upstream.patworksCommit.slice(0, 7)}`,
  };
}

// 1. The rows, PATworks' functions and the counts.
const rows = readRows(doc);
const found = coverage(doc);
check("the list of PATworks' functions is complete by its own counts", upstream.functions.length + upstream.helpFiles.length, upstream.counts.files);
check(`every public PATworks function and class has a row (${upstream.functions.length - upstream.counts.oldNames} names)`, found.withoutRow, []);
check("every row names a public function or class of PATworks", found.notInPatworks, []);
check("no function has two rows", found.twice, []);
check(`every old name is noted at its current row (${upstream.counts.oldNames} names)`, found.oldNamesNotNoted, []);
check("every status is a known one", found.unknownStatus, []);
check("the Summary line counts the table's statuses", found.summary, "right");
check("the sentence under it counts the rows and the functions", found.sentence, "right");
check("the document names the commit of the list", found.commit, "right");

// The same comparison must catch each fault, on a copy of the document with one put in.
const savgol = doc.split("\n").find((line) => line.startsWith("| `SavGol` |"));
const faults = {
  "a function whose row is gone": [(text) => text.replace(`${savgol}\n`, ""), (f) => f.withoutRow, ["preprocessing.SavGol"]],
  "a row for a function PATworks does not have": [(text) => text.replace(savgol, `${savgol}\n${savgol.replace("SavGol", "UnicornFilter")}`), (f) => f.notInPatworks, ["preprocessing.UnicornFilter"]],
  "a row in the wrong namespace": [(text) => text.replace(`${savgol}\n`, "").replace("| `asca` |", `${savgol}\n| \`asca\` |`), (f) => f.notInPatworks, ["doe.SavGol"]],
  "a function with two rows": [(text) => text.replace(savgol, `${savgol}\n${savgol}`), (f) => f.twice, ["preprocessing.SavGol"]],
  "a status changed without the count": [(text) => text.replace(savgol, savgol.replace("| ported |", "| excluded |")), (f) => f.summary === "right", false],
  "a wave the plan does not have": [(text) => text.replace(savgol, savgol.replace("| ported |", "| planned, wave 99 |")), (f) => f.unknownStatus, ["preprocessing.SavGol: planned, wave 99"]],
  "an old name that is not noted": [(text) => text.replaceAll("`inspector.latentDiagnostics`", ""), (f) => f.oldNamesNotNoted, ["inspector.latentDiagnostics"]],
};
if (failures) console.log("     (whether faults are caught is tried once the document has none)");
else for (const [what, [spoil, read, wanted]] of Object.entries(faults)) check(`caught: ${what}`, read(coverage(spoil(doc))), wanted);

// 2. Every `pw.name` in a note is exported.
const named = [...new Set(rows.flatMap((row) => [...row.note.matchAll(/`pw\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/g)].map((m) => m[1])))];
check(`every pw.<name> (or pw.<name>.<member>) a note gives exists in patworks.js (${named.length} names)`, named.filter((name) => !resolves(name)), []);
check("a dotted name that does not exist is caught (pw.datasets.fromUnicorns)", resolves("datasets.fromUnicorns") || !resolves("datasets.fromOPUS"), false);

// 3. A page view names what shows it, and it is there.
const pages = Object.fromEntries(["index.html", "monitor.html"].map((page) => [page, new Set([...read(`web/${page}`).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))]));
pages["plot.js"] = new Set([...read("web/plot.js").matchAll(/^export (?:function|class|const) (\w+)/gm)].map((m) => m[1]));
const placesOf = (note) => [...note.matchAll(/`([\w.-]+\.(?:html|js))#([^`]+)`/g)].map((m) => [m[1], m[2]]);
const missingPlaces = (note) => placesOf(note).filter(([page, id]) => !pages[page]?.has(id)).map(([page, id]) => `${page}#${id}`);
const places = new Set(rows.flatMap((row) => placesOf(row.note).map((place) => place.join("#"))));
check(`every page element or drawing function a note gives exists (${places.size} places)`, rows.flatMap((row) => missingPlaces(row.note)), []);
check("every page view names one", rows.filter((row) => VIEWS.includes(row.status) && !placesOf(row.note).length).map((row) => row.names[0]), []);
check("no row without a page view names one", rows.filter((row) => row.status === "no page view yet" && placesOf(row.note).length).map((row) => row.names[0]), []);
check("caught: a page element that does not exist", missingPlaces("`index.html#chart-unicorn`"), ["index.html#chart-unicorn"]);

// 4. No row that is planned, waiting or excluded is exported under its own name.
const lower = new Set([...exports].map((name) => name.toLowerCase()));
const stale = rows
  .filter((row) => ["planned", "waiting for a real need", "excluded"].includes(kind(row.status)))
  .flatMap((row) => row.names.filter((name) => lower.has(name.split(".").at(-1).toLowerCase())).map((name) => `${name} (${row.status})`));
check("no row planned, waiting or excluded names an export of patworks.js", stale, []);

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("PORTING.md checks passed.");
