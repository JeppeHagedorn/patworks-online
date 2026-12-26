#!/usr/bin/env node
// Check docs/PORTING.md against PATworks' list of public functions, the
// public API (web/patworks.js), the page and itself:
//   - every line of a table is its header, its separator or a row this
//     script can read, so that no row escapes the checks below, and no row
//     holds a name in parentheses, which the checks would pass over;
//   - every public function and class of PATworks has exactly one row, and
//     every row names one that exists (tools/fixtures/upstream_functions.json,
//     written by tools/list_upstream_functions.py from the source); an old
//     name kept for compatibility is noted at the row of its current name;
//   - its Summary line and the sentence under it count exactly what the
//     tables have, and it names the commit of the list;
//   - every status is a known one, a planned wave is one of the plan's, and
//     no row is planned without a wave;
//   - every status but "ported" has a note (the reason, or what is missing);
//   - a ported or partly ported row can be found: its own name is an export
//     or a step, or its note names one, a method or a place on the page;
//   - every `pw.name` a row's note names is an export of patworks.js, and
//     every `fitted.name()` a method of one of its fitted objects;
//   - a page view names an element that exists in web/index.html or
//     web/monitor.html, or a declaration of web/plot.js;
//   - no row planned, waiting or excluded is an export of patworks.js under
//     its own name (as intervalPLSSearch was, once);
//   - every file of the repository that README or docs/ names exists.
// The table of refused steps at its end is written and compared by
// tools/check_contract.mjs; here only its form is checked, so that no row of
// a function can hide in it.
//
//   node tools/check_porting.mjs           compare
//   node tools/check_porting.mjs --write   first write the two lines that count
//       the rows (after a row changed, and after a merge of two branches that
//       each changed some: neither branch's numbers are right then)

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { laterParts } from "./later_parts.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(`${root}${path}`, "utf8");
let doc = read("docs/PORTING.md");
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

const HEADER = "| Capability | Status | Value | Browser | Note |";
const SEPARATOR = "|---|---|---|---|---|";
/** The table of refused steps (tools/check_contract.mjs), between its two markers. */
const REFUSALS = { start: "<!-- refusals: written by tools/check_contract.mjs --write -->", end: "<!-- end of refusals -->", header: "| Where | Steps | Before | Reason | In PATworks | Opens with |", separator: "|---|---|---|---|---|---|" };
/**
 * The rows of the document's tables; names are PATworks' calls without
 * "patworks.". A line belongs to a table when it has a "|" or follows one that
 * does without a blank line between (as Markdown reads it). One that is
 * neither header, separator nor a row of five cells beginning with names in
 * backticks goes to `unreadable`. A name in parentheses inside the first cell
 * would be read by a person as covered by the row and by nothing here, so
 * anything there but a remark goes to `inParentheses`.
 */
function readTables(text) {
  const rows = [];
  const unreadable = [];
  const inParentheses = [];
  const vias = [];
  let section = "";
  let inTable = false;
  let refusals = false;
  for (const line of text.split("\n")) {
    if (line === REFUSALS.start || line === REFUSALS.end) refusals = line === REFUSALS.start;
    if (line.startsWith("## ")) section = line.slice(3).trim().replace(/^patworks\.?/, "");
    inTable = line.includes("|") || (inTable && line.trim() !== "" && !line.startsWith("#"));
    if (!inTable || line === HEADER || line === SEPARATOR) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    // A refusal has six cells and no name in backticks.
    if (refusals && (line === REFUSALS.header || line === REFUSALS.separator || (cells.length === 8 && !cells[0] && !cells[7] && !line.includes("`")))) continue;
    if (cells.length !== 7 || cells[0] || cells[6] || !/^`[^`]+`$/.test(cells[1])) {
      unreadable.push(line.slice(0, 80));
      continue;
    }
    // In parentheses only a remark: "(base)", or "(via f)" for a function of the same section that has a row of its own.
    const remarks = [...cells[1].matchAll(/\(([^()]*)\)/g)].map((m) => m[1].trim());
    const rest = cells[1].replace(/`|\([^()]*\)/g, "");
    if (/[()]/.test(rest)) inParentheses.push(cells[1]);
    for (const remark of remarks) {
      const via = remark.match(/^via (\w+)$/)?.[1];
      if (via) vias.push([section ? `${section}.${via}` : via, cells[1]]);
      else if (remark !== "base") inParentheses.push(cells[1]);
    }
    const names = rest.split(/[/+]/).map((name) => name.trim());
    rows.push({ names: names.map((name) => (section ? `${section}.${name}` : name)), status: cells[2], note: cells[5] });
  }
  const rowed = new Set(rows.flatMap((row) => row.names));
  inParentheses.push(...vias.filter(([name]) => !rowed.has(name)).map(([, cell]) => cell));
  return { rows, unreadable, inParentheses };
}

// What a note can point to.
const placesOf = (note) => [...note.matchAll(/`([\w.-]+\.(?:html|js))#([^`]+)`/g)].map((m) => [m[1], m[2]]);
const pwNames = (note) => [...note.matchAll(/(?<![\w$.])pw\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/g)].map((m) => m[1]);
const fittedNames = (note) => [...note.matchAll(/(?<![\w$.])fitted\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
/** Methods of the fitted objects: in the body of a class Fitted…, or added to its prototype; in patworks.js, and in the files it loads later (there inside one function too). */
const sources = [api, ...laterParts.map((file) => read(`web/${file}`)).flatMap((text) => [text, text.replace(/^ {2}/gm, "")])];
const fittedMethods = new Set(
  sources
    .flatMap((text) => [...text.matchAll(/^(?:export )?class Fitted\w* [^\n]*\{\n([\s\S]*?)^\}/gm), ...text.matchAll(/^Object\.assign\(Fitted\w*\.prototype, \{\n([\s\S]*?)^\}\);/gm)])
    .flatMap((m) => [...m[1].matchAll(/^  (?:async )?([A-Za-z_$][\w$]*)\(/gm)].map((k) => k[1])),
);
/** Names callable here, in lower case: exports, their members in pw.augmentation, pw.doe and pw.datasets, and the preprocessing steps. */
const callable = new Set([...exports, ...["augmentation", "doe", "datasets"].flatMap((group) => Object.keys(pw[group])), ...[...api.matchAll(/= named\("(\w+)"\);/g)].map((m) => m[1])].map((name) => name.toLowerCase()));
const findable = (row) => row.names.some((name) => callable.has(name.split(".").at(-1).toLowerCase())) || pwNames(row.note).some(resolves) || fittedNames(row.note).some((name) => fittedMethods.has(name)) || placesOf(row.note).length > 0;

/** What is wrong between the document and PATworks' list: names, old names, counts and commit. */
function coverage(text) {
  const { rows, unreadable, inParentheses } = readTables(text);
  const current = upstream.functions.filter((f) => !f.movedTo).map((f) => f.name);
  const old = upstream.functions.filter((f) => f.movedTo);
  const known = new Set(current);
  const seen = new Map();
  for (const row of rows) for (const name of row.names) seen.set(name, [...(seen.get(name) ?? []), row]);
  const counts = Object.fromEntries(STATUSES.map((status) => [status, rows.filter((row) => kind(row.status) === status).length]));
  const summary = `Summary: ${STATUSES.map((status) => `${counts[status]} ${status}`).join(", ")} (of ${rows.length}).`;
  const sentence = `The ${rows.length} rows name ${current.length} of the ${upstream.functions.length} public functions and classes; the other ${old.length} are old names`;
  return {
    unreadable,
    inParentheses,
    withoutRow: current.filter((name) => !seen.has(name)),
    notInPatworks: [...seen.keys()].filter((name) => !known.has(name)),
    twice: [...seen].filter(([, at]) => at.length > 1).map(([name]) => name),
    oldNamesNotNoted: old.filter((f) => !seen.get(f.movedTo)?.some((row) => row.note.includes(`\`${f.name}\``))).map((f) => f.name),
    unknownStatus: rows.filter((row) => !STATUSES.includes(kind(row.status))).map((row) => `${row.names[0]}: ${row.status}`),
    withoutWave: rows.filter((row) => row.status === "planned").map((row) => row.names[0]),
    withoutNote: rows.filter((row) => row.status !== "ported" && !/\w/.test(row.note)).map((row) => `${row.names[0]}: ${row.status}`),
    notFindable: rows.filter((row) => ["ported", "partly ported"].includes(row.status) && !findable(row)).map((row) => row.names[0]),
    noSuchExport: [...new Set(rows.flatMap((row) => pwNames(row.note)))].filter((name) => !resolves(name)),
    noSuchMethod: [...new Set(rows.flatMap((row) => fittedNames(row.note)))].filter((name) => !fittedMethods.has(name)),
    counted: [summary, sentence],
    summary: text.split("\n").filter((line) => line.startsWith("Summary: ")).every((line) => line === summary) && text.includes(`\n${summary}\n`) ? "right" : `should be "${summary}"`,
    sentence: text.includes(`\n${sentence}`) ? "right" : `should be "${sentence} ..."`,
    commit: text.includes(`commit ${upstream.patworksCommit.slice(0, 7)})`) ? "right" : `should name ${upstream.patworksCommit.slice(0, 7)}`,
  };
}

if (process.argv.includes("--write")) {
  const [summary, sentence] = coverage(doc).counted;
  const written = doc.replace(/^Summary: .*$/m, () => summary).replace(/^The \d+ rows name \d+ of the \d+ public functions and classes; the other \d+ are old names/m, () => sentence);
  if (written !== doc) writeFileSync(`${root}docs/PORTING.md`, written);
  console.log(written === doc ? "docs/PORTING.md: its counts are right." : `docs/PORTING.md: counts written. ${summary}`);
  doc = written;
}

// 0. The files that the documentation names in code marks.
const missingFiles = [];
for (const file of ["README.md", "docs/PORTING.md", "docs/SCRIPT_RECIPES.md", "docs/ADDING_A_FAMILY.md"].filter((file) => existsSync(root + file))) {
  for (const [, path] of read(file).matchAll(/`((?:tools|web|crates|docs)\/[\w./-]+)`/g)) if (!existsSync(root + path)) missingFiles.push(`${file}: ${path}`);
}
check("every file under tools/, web/, crates/ and docs/ that README and docs/ name exists", missingFiles, []);

// 1. The rows, PATworks' functions and the counts.
const { rows } = readTables(doc);
const found = coverage(doc);
check("the list of PATworks' functions is complete by its own counts", upstream.functions.length + upstream.helpFiles.length, upstream.counts.files);
check("every line of a table is a header, a separator or a readable row", found.unreadable, []);
check("no row hides a name in parentheses: only (base), or (via f) with a row for f", found.inParentheses, []);
check(`every public PATworks function and class has a row (${upstream.functions.length - upstream.counts.oldNames} names)`, found.withoutRow, []);
check("every row names a public function or class of PATworks", found.notInPatworks, []);
check("no function has two rows", found.twice, []);
check(`every old name is noted at its current row (${upstream.counts.oldNames} names)`, found.oldNamesNotNoted, []);
check("every status is a known one", found.unknownStatus, []);
check("no row is planned without a wave", found.withoutWave, []);
check("every row that is not ported has a note", found.withoutNote, []);
check("every ported row is an export or a step, or its note says where it is", found.notFindable, []);
check(`every pw.<name> (or pw.<name>.<member>) a note gives exists in patworks.js (${new Set(rows.flatMap((row) => pwNames(row.note))).size} names)`, found.noSuchExport, []);
check(`every fitted.<name>() a note gives is a method of a fitted object (${new Set(rows.flatMap((row) => fittedNames(row.note))).size} names)`, found.noSuchMethod, []);
check("the Summary line counts the table's statuses", found.summary, "right");
check("the sentence under it counts the rows and the functions", found.sentence, "right");
check("the document names the commit of the list", found.commit, "right");

// The same comparison must catch each fault, on a copy of the document with one put in.
const line = (name) => doc.split("\n").find((text) => text.startsWith(`| \`${name}\` |`));
const savgol = line("SavGol");
const autoencoder = line("Autoencoder");
const after = (row) => (text) => text.replace(savgol, () => `${savgol}\n${row}`);
const unicorns = {
  "without backticks": "| UnicornFilter | ported | – | – | x |",
  "in bold": "| **`UnicornFilter`** | ported | – | – | x |",
  "as a link": "| [`UnicornFilter`](x) | ported | – | – | x |",
  "without its first bar": "`UnicornFilter` | ported | – | – | x |",
  "without any bar": "UnicornFilter",
  "with a cell too many": "| `UnicornFilter` | ported | – | – | x | y |",
};
const faults = {
  ...Object.fromEntries(Object.entries(unicorns).map(([how, row]) => [`a row written ${how}`, [after(row), (f) => f.unreadable, [row]]])),
  "a row with two spaces before its name": [after("|  `UnicornFilter` | ported | – | – | x |"), (f) => f.notInPatworks, ["preprocessing.UnicornFilter"]],
  "a name in parentheses inside a row's name": [(text) => text.replace(savgol, savgol.replace("`SavGol`", "`SavGol (UnicornFilter)`")), (f) => f.inParentheses, ["`SavGol (UnicornFilter)`"]],
  "a real function in parentheses": [(text) => text.replace(savgol, savgol.replace("`SavGol`", "`SavGol (SNV)`")), (f) => f.inParentheses, ["`SavGol (SNV)`"]],
  "a remark that names a function without a row": [(text) => text.replace(savgol, savgol.replace("`SavGol`", "`SavGol (via unicorn)`")), (f) => f.inParentheses, ["`SavGol (via unicorn)`"]],
  "a parenthesis that does not close": [(text) => text.replace(savgol, savgol.replace("`SavGol`", "`SavGol (UnicornFilter`")), (f) => f.inParentheses, ["`SavGol (UnicornFilter`"]],
  "a table more, of names without backticks": [(text) => `${text}\n## ghosts\n\n${HEADER}\n${SEPARATOR}\n| patworks.ghosts.Unicorn | ported | - | - | x |\n`, (f) => f.unreadable, ["| patworks.ghosts.Unicorn | ported | - | - | x |"]],
  "a table more, of names in backticks": [(text) => `${text}\n## ghosts\n\n${HEADER}\n${SEPARATOR}\n| \`Unicorn\` | ported | - | - | x |\n`, (f) => f.notInPatworks, ["ghosts.Unicorn"]],
  "a function's row among the refused steps": [(text) => text.replace(`\n${REFUSALS.end}`, () => `| \`UnicornFilter\` | ported | – | – | x |\n\n${REFUSALS.end}`), (f) => f.notInPatworks, ["Steps a route refuses, and why.UnicornFilter"]],
  "a refusal outside its markers": [(text) => `${text}\n${REFUSALS.header}\n`, (f) => f.unreadable, [REFUSALS.header.slice(0, 80)]],
  "an exclusion without its reason": [(text) => text.replace(autoencoder, "| `Autoencoder` | excluded | low | hard |  |"), (f) => f.withoutNote, ["decomposition.Autoencoder: excluded"]],
  "a planned row that lost its wave": [(text) => text.replace(savgol, savgol.replace("| ported |", "| planned |")), (f) => f.withoutWave, ["preprocessing.SavGol"]],
  "a function called ported that is nowhere": [(text) => text.replace(autoencoder, autoencoder.replace("| excluded |", "| ported |")), (f) => f.notFindable, ["decomposition.Autoencoder"]],
  "a pw name that does not exist, after await": [(text) => text.replace(autoencoder, autoencoder.replace(/ \|$/, "; `await pw.nope()` |")), (f) => f.noSuchExport, ["nope"]],
  "a member that does not exist": [(text) => text.replace(autoencoder, autoencoder.replace(/ \|$/, "; `pw.datasets.fromUnicorns` |")), (f) => f.noSuchExport, ["datasets.fromUnicorns"]],
  "a method no fitted object has": [(text) => text.replaceAll("`fitted.plsInnerRelations()`", "`fitted.unicorn()`"), (f) => f.noSuchMethod, ["unicorn"]],
  "a function whose row is gone": [(text) => text.replace(`${savgol}\n`, ""), (f) => f.withoutRow, ["preprocessing.SavGol"]],
  "a row for a function PATworks does not have": [(text) => text.replace(savgol, `${savgol}\n${savgol.replace("SavGol", "UnicornFilter")}`), (f) => f.notInPatworks, ["preprocessing.UnicornFilter"]],
  "a row in the wrong namespace": [(text) => text.replace(`${savgol}\n`, "").replace("| `asca` |", `${savgol}\n| \`asca\` |`), (f) => f.notInPatworks, ["doe.SavGol"]],
  "a function with two rows": [(text) => text.replace(savgol, `${savgol}\n${savgol}`), (f) => f.twice, ["preprocessing.SavGol"]],
  "a status changed without the count": [(text) => text.replace(savgol, savgol.replace("| ported |", "| excluded |")), (f) => f.summary === "right", false],
  "a wave the plan does not have": [(text) => text.replace(savgol, savgol.replace("| ported |", "| planned, wave 99 |")), (f) => f.unknownStatus, ["preprocessing.SavGol: planned, wave 99"]],
  "an old name that is not noted": [(text) => text.replaceAll("`inspector.latentDiagnostics`", ""), (f) => f.oldNamesNotNoted, ["inspector.latentDiagnostics"]],
};
if (failures) console.log("     (whether faults are caught is tried once the document has none)");
else for (const [what, [spoil, read, wanted]] of Object.entries(faults)) {
  const spoiled = spoil(doc);
  check(`caught: ${what}`, spoiled === doc ? "nothing was changed" : read(coverage(spoiled)), wanted);
}

// 2. A page view names what shows it, and it is there.
const pages = Object.fromEntries(["index.html", "monitor.html"].map((page) => [page, new Set([...read(`web/${page}`).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))]));
pages["plot.js"] = new Set([...read("web/plot.js").matchAll(/^export (?:function|class|const) (\w+)/gm)].map((m) => m[1]));
const missingPlaces = (note) => placesOf(note).filter(([page, id]) => !pages[page]?.has(id)).map(([page, id]) => `${page}#${id}`);
const places = new Set(rows.flatMap((row) => placesOf(row.note).map((place) => place.join("#"))));
check(`every page element or drawing function a note gives exists (${places.size} places)`, rows.flatMap((row) => missingPlaces(row.note)), []);
check("every page view names one", rows.filter((row) => VIEWS.includes(row.status) && !placesOf(row.note).length).map((row) => row.names[0]), []);
check("no row without a page view names one", rows.filter((row) => row.status === "no page view yet" && placesOf(row.note).length).map((row) => row.names[0]), []);
check("caught: a page element that does not exist", missingPlaces("`index.html#chart-unicorn`"), ["index.html#chart-unicorn"]);

// 3. No row that is planned, waiting or excluded is exported under its own name.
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
