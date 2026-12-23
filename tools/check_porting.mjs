#!/usr/bin/env node
// Check docs/PORTING.md against itself and the public API (web/patworks.js):
//   - its Summary line counts every status exactly as the table has it;
//   - every `pw.name` a row's note names is an export of patworks.js;
//   - no row still planned (or later, or not yet scheduled) is an export of
//     patworks.js under its own name (as intervalPLSSearch was, once).
//   - every file of the repository that README or docs/ names exists.
//
//   node tools/check_porting.mjs

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const doc = readFileSync(`${root}docs/PORTING.md`, "utf8");
const api = readFileSync(`${root}web/patworks.js`, "utf8");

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
const rows = doc
  .split("\n")
  .filter((line) => line.startsWith("| `"))
  .map((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    return { names: cells[1].replace(/`/g, "").split(/[/+]/).map((name) => name.replace(/\(.*$/, "").trim()), status: cells[2], note: cells.slice(5).join("|") };
  });

// 0. The files that the documentation names in code marks.
const missing = [];
for (const file of ["README.md", "docs/PORTING.md", "docs/SCRIPT_RECIPES.md"]) {
  for (const [, path] of readFileSync(root + file, "utf8").matchAll(/`((?:tools|web|crates|docs)\/[\w./-]+)`/g)) if (!existsSync(root + path)) missing.push(`${file}: ${path}`);
}
check("every file under tools/, web/, crates/ and docs/ that README and docs/ name exists", missing, []);

// 1. The Summary line.
const kind = (status) => (status.startsWith("planned") ? "planned" : status);
const counts = {};
for (const row of rows) counts[kind(row.status)] = (counts[kind(row.status)] ?? 0) + 1;
const summary = /^Summary: (\d+) not yet scheduled, (\d+) planned, (\d+) not planned for the browser, (\d+) later, (\d+) ported, (\d+) partly ported, (\d+) in progress \(of (\d+)\)\./m.exec(doc);
check("PORTING.md has a Summary line in the usual form", Boolean(summary), true);
if (summary) {
  const wanted = ["not yet scheduled", "planned", "not planned for the browser", "later", "ported", "partly ported", "in progress"].map((status) => counts[status] ?? 0);
  check("the Summary line counts the table's statuses", summary.slice(1, 8).map(Number), wanted);
  check("the Summary line's total is the number of rows", Number(summary[8]), rows.length);
}
check("every status is a known one", [...new Set(rows.map((row) => kind(row.status)))].filter((status) => !["not yet scheduled", "planned", "not planned for the browser", "later", "ported", "partly ported", "in progress"].includes(status)), []);

// 2. Every `pw.name` in a note is exported.
const named = [...new Set(rows.flatMap((row) => [...row.note.matchAll(/`pw\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/g)].map((m) => m[1])))];
check(`every pw.<name> (or pw.<name>.<member>) a note gives exists in patworks.js (${named.length} names)`, named.filter((name) => !resolves(name)), []);
check("a dotted name that does not exist is caught (pw.datasets.fromUnicorns)", resolves("datasets.fromUnicorns") || !resolves("datasets.fromOPUS"), false);

// 3. No row that is not (partly) ported is exported under its own name.
const lower = new Map([...exports].map((name) => [name.toLowerCase(), name]));
const stale = rows.filter((row) => !["ported", "partly ported", "in progress"].includes(row.status)).flatMap((row) => row.names.filter((name) => lower.has(name.toLowerCase())).map((name) => `${name} (${row.status})`));
check("no row planned, later, not yet scheduled or not planned names an export of patworks.js", stale, []);

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("PORTING.md checks passed.");
