#!/usr/bin/env node
// Reports as one file (web/reports.js): so far that of a method's performance
// (pw.writeMethodPerformanceReport).
//
//   node tools/check_reports.mjs
//
// - Every number of the result stands in the page and in the CSV files under
//   PATworks' column name: both are read back, by the heading of the table and
//   the label of the column, and compared with the result.
// - The page asks for nothing from elsewhere, and the files it links to are
//   inside it, the same as those beside it.
// - Text of the user's is text: tags, quotes, formulas for a spreadsheet, half
//   a character. The rule for a CSV cell is that of the page's own exports
//   (csvCell of web/app.js), tried on the same cells.
// - What PATworks' own test of the report states (MethodPerformanceTest.m,
//   reportAndPlotUseStoredEstimates: the page and levels.csv are there, and the
//   page names the unit) is in these.

import { readFileSync } from "node:fs";
import { familyChecks, loadEngine } from "./family_checks.mjs";
import { saidBy, without } from "./later_parts.mjs";
import { csvText } from "../web/reports.js";

const root = new URL("..", import.meta.url);
const pw = await loadEngine();
const { check, refusal, finish } = familyChecks(pw);

// ------------------------------------------------------------- reading back

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
/** What a browser shows of a piece of the page. */
const seen = (html) => html.replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]);
/** The tables of a page: Map(heading => rows as { column: text }). */
function tablesOf(html) {
  const out = new Map();
  for (const [, heading, table] of html.matchAll(/<h2>([^\n]*?)<\/h2>\n<div class="scroll"[^>]*><table>([\s\S]*?)<\/table>/g)) {
    const names = [...table.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map(([, name]) => seen(name));
    const rows = [...table.split("<tbody>")[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, row]) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) => seen(cell)));
    out.set(seen(heading), { names, rows });
  }
  return out;
}
/** A CSV file as lists of cells (RFC 4180). */
function csvRows(text) {
  const rows = [[]];
  for (let k = 0; k < text.length; ) {
    let cell = "";
    if (text[k] === '"') {
      for (k++; text[k] !== '"' || text[k + 1] === '"'; k++) {
        if (k >= text.length) throw new Error("a quote is not closed");
        cell += text[k];
        if (text[k] === '"') k++;
      }
      k++;
    } else while (k < text.length && !/[,\n]/.test(text[k])) cell += text[k++];
    rows.at(-1).push(cell);
    if (text[k++] === "\n") rows.push([]);
  }
  if (rows.pop().length) throw new Error("the last line does not end");
  return { names: rows[0], rows: rows.slice(1) };
}
/** The link of a file in the page: its text, or null. */
const linked = (html, name) => {
  const [, data] = html.match(new RegExp(`<a download="${name.replace(".", "\\.")}" href="data:[a-z/]+;charset=utf-8,([^"]*)">`)) ?? [];
  return data === undefined ? null : decodeURIComponent(data);
};
/** Whether a text says a value: a number to so many digits, N/E or NaN for none, words as they are. */
function says(text, value, digits) {
  if (value === null || value === undefined) return text === "";
  if (typeof value !== "number") return text === String(value);
  if (Number.isNaN(value)) return text === "NaN" || text === "N/E" || text === "all";
  return text !== "" && Math.abs(Number(text) - value) <= 0.51 * 10 ** (1 - digits) * Math.abs(value);
}
/** What is wrong in a table that should hold `rows` under the names of their fields, in their order. */
function faultsIn(table, rows, digits) {
  if (!table) return ["the table is missing"];
  const keys = Object.keys(rows[0] ?? {});
  const faults = [];
  if (rows.length && table.names.map((name) => name.toLowerCase()).join() !== keys.map((key) => key.toLowerCase()).join()) faults.push(`columns ${table.names.join()}, not ${keys.join()}`);
  if (table.rows.length !== rows.length) faults.push(`${table.rows.length} rows, not ${rows.length}`);
  else rows.forEach((row, i) => keys.forEach((key, j) => says(table.rows[i][j], row[key], digits) || faults.push(`row ${i + 1}, ${key}: ${table.rows[i][j]}, not ${row[key]}`)));
  return faults;
}

// ------------------------------------------------------------------- studies

/** A small complete study: 3 levels, 2 laboratories, 2 days, 2 preparations of 2 scans; blanks, a low level and system checks. */
const study = [];
const add = (Role, Reference, error, Lab, Day, id) => study.push({ Reference, Result: Reference + error, Signal: 2.5 * Reference + error / 7, ReportID: id, Preparation: id, Day, Lab, Role });
[10, 20, 30].forEach((level, l) => ["A", "B"].forEach((lab, m) => [1, 2].forEach((day) => ["a", "b"].forEach((prep, p) => [1, 2].forEach((scan) => add("validation", level, 0.31 * m - 0.12 * day + 0.07 * p + (0.013 * scan + 0.02 * l) * (l === 1 ? -1 : 1), lab, lab + day, [level, lab, day, prep].join("-")))))));
["A", "B", "A", "B"].forEach((lab, k) => add("blank", 0, 0.01 * (k - 1.4), lab, `${lab}1`, `blank ${k}`));
["A", "B", "A"].forEach((lab, k) => add("low-level", 1, 0.03 * (k - 0.8), lab, `${lab}2`, `low ${k}`));
["A", "B"].forEach((lab, k) => add("system-check", 20, 0.1 + 0.4 * k, lab, `${lab}2`, `check ${k}`));
study[3].Result = NaN;
const options = { units: "mg/mL", signalUnits: "AU", scope: "intermediate", independentUnit: "ReportID", scansPerResult: 2, precisionByLevel: true, numSimulations: 40, biasLimit: 0.12, errorLimit: 0.4, projectedErrorLimit: 0.6, precisionLimit: 0.5, linearityLimit: 0.2, slopeLimits: [0.95, 1.05], checkLimit: 0.3, varianceRatio: 1 };
const full = await pw.assessMethodPerformance(study, options);
const FILES = ["agreement", "levels", "precision", "components", "criteria", "sensitivity", "lowlevels", "systemchecks", "systemsuitability", "testedlevels", "signalresponse", "precisionbylevel", "reports", "observations"].map((name) => `${name}.csv`);
const TABLE_OF = Object.fromEntries(FILES.map((file) => [file, Object.keys(full).find((key) => `${key.toLowerCase()}.csv` === file)]));
const HEADINGS = { "Tested levels": "testedLevels", Criteria: "criteria", "Precision of a result": "precision", "Agreement with the reference": "agreement", "Error at each level": "levels", "Signal and detection limits": "sensitivity", "Low levels": "lowLevels", "System suitability": "systemSuitability" };

/** All that is wrong with the report of `a`. */
function reportFaults(a, report) {
  const faults = [];
  const page = tablesOf(report.html);
  for (const [heading, key] of Object.entries(HEADINGS)) {
    if (a[key].length) faults.push(...faultsIn(page.get(heading), a[key], 5).map((fault) => `page, ${heading}: ${fault}`));
    else if (page.has(heading)) faults.push(`page, ${heading}: an empty table`);
  }
  for (const file of FILES) {
    // (Text that a spreadsheet would run has an apostrophe in front: taken off here.)
    const { names, rows } = csvRows(report.files[file]);
    const table = { names: names.map((name) => name.replace(/^'/, "")), rows: rows.map((row) => row.map((cell) => cell.replace(/^'/, ""))) };
    faults.push(...faultsIn(table, a[TABLE_OF[file]], 15).map((fault) => `${file}: ${fault}`));
  }
  if (!report.html.includes(`<h2>Conclusion: ${a.conclusion}</h2>`)) faults.push("the conclusion is not said");
  return faults;
}
/** All that the page would ask a browser to fetch or run: whatever is in its tags, and in its style. */
function reaches(html) {
  const policy = html.includes(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`);
  const ours = ["html", "head", "meta", "title", "style", "body", "h1", "h2", "p", "div", "table", "thead", "tbody", "tr", "th", "td", "wbr", "ul", "li", "a"];
  const inside = [];
  for (const [tag, name, attributes] of html.matchAll(/<([a-z][a-z0-9]*)([^>]*)>/gi)) {
    if (!ours.includes(name.toLowerCase())) inside.push(tag);
    for (const [, key, value] of attributes.matchAll(/([a-z-]+)\s*=\s*"?([^"\s>]*)/gi)) if (/^on/i.test(key) || (/^(?:src|href|action|srcset|data|background)$/i.test(key) && !/^(?:data:|#)/.test(value))) inside.push(tag.slice(0, 80));
  }
  const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].filter(([, style]) => /@import|url\(/i.test(style)).map(() => "a style that loads");
  return [...(policy ? [] : ["no policy"]), ...inside, ...styles];
}

console.log("\nThe report of a method's performance\n");
const report = await pw.writeMethodPerformanceReport(full, {});
check("every call gives a promise, also when the file is there", pw.writeMethodPerformanceReport(full, {}) instanceof Promise);
check("a page and PATworks' files under its names, in its order", JSON.stringify(Object.keys(report.files)) === JSON.stringify(["index.html", ...FILES, "settings.json"]) && JSON.stringify(report.tables) === JSON.stringify(FILES) && report.files["index.html"] === report.html && report.name === "method-performance.html", Object.keys(report.files).join());
const faults = reportFaults(full, report);
check(`every value of the ${Object.keys(HEADINGS).length} tables on the page and of the 14 files is that of the result, under its name`, !faults.length && Object.values(TABLE_OF).every((key) => full[key].length), faults.slice(0, 5).join("; "));
check("what cannot be estimated is N/E on the page and NaN in a file; a criterion of the whole range says all", report.html.includes("<td>N/E</td>") && !/>NaN</.test(report.html) && /,NaN\n/.test(report.files["lowlevels.csv"]) && tablesOf(report.html).get("Criteria").rows.at(-1)[2] === "all");
check("the page asks for nothing from elsewhere", !reaches(report.html).length, reaches(report.html).join(" "));
check("its links hold the files, letter for letter", [...FILES, "settings.json"].every((name) => linked(report.html, name) === report.files[name]));
check("settings.json holds the options that were used, a limit that was not set as null", JSON.stringify(JSON.parse(report.files["settings.json"])) === JSON.stringify(full.options) && JSON.parse(report.files["settings.json"]).interceptLimits[0] === null);
check("it counts scans and reports, and names units and scope", /<p>57 physical observations, 33 reportable units\. Measurement units are mg\/mL\. Precision scope is intermediate for 2 scan\(s\) per preparation\.<\/p>/.test(report.html));
check("what is not in it is said, in the page too", report.figures.length === 0 && report.heldBack === false && report.notShown.length === 1 && report.notShown.every(({ item, reason, expected }) => expected && report.html.includes(`<li>${item}: ${reason}</li>`)));
{
  const named = await pw.writeMethodPerformanceReport(full, { title: "Protein in milk, March" });
  check("title: the heading of the page and of its tab", named.html.includes("<h1>Protein in milk, March</h1>") && named.html.includes("<title>Protein in milk, March</title>") && report.html.includes("<h1>Analytical method performance</h1>"));
  check("... and left out it is the one that the Library writes as its default", (await pw.writeMethodPerformanceReport(full, { title: "Analytical method performance" })).html === report.html);
  const again = await pw.writeMethodPerformanceReport(JSON.parse(JSON.stringify(full)), {});
  check("a result that was kept as JSON gives the same report", again.html === report.html && FILES.every((name) => again.files[name] === report.files[name]));
  const before = JSON.stringify(full);
  await pw.writeMethodPerformanceReport(full, {});
  check("the result is left as it was", JSON.stringify(full) === before);
  const small = await pw.assessMethodPerformance({ Result: [1, 2], Reference: [1, 2], Day: ["1", "2"], Lab: ["1", "1"] });
  const short = await pw.writeMethodPerformanceReport(small, {});
  check("an empty table is not on the page, and its file has the names of the columns, factors too", !reportFaults(small, short).length && !tablesOf(short.html).has("Criteria") && short.files["criteria.csv"] === "Condition,Characteristic,Reference,EvidenceLower,EvidenceUpper,LimitLower,LimitUpper,Status,Basis\n" && short.files["systemchecks.csv"] === "ReportID,Role,Condition,IndependentID,Day,Lab,Scans,UsableScans,Reference,Result,Signal,Error,Status\n", `${reportFaults(small, short).slice(0, 3)} ${short.files["systemchecks.csv"]}`);
  const twice = await pw.assessMethodPerformance({ Result: [1, 1.1, 2, 2.1], Preparation: ["1", "2", "1", "2"], Day: ["1", "1", "2", "2"] });
  const warned = await pw.writeMethodPerformanceReport(twice, {});
  check("the notes and the warnings of the result are on the page", twice.warnings.length === 1 && [...twice.warnings, ...twice.design.notes].every((text) => seen(warned.html).includes(text)));
}

console.log("\nText that is not meant as a program\n");
{
  const evil = `</td></table><script>alert(1)</script><img src=x onerror=alert(1)> "'&amp;`;
  const cells = [evil, "=1+1", "+cmd|' /C calc'!A0", "-3", "@SUM(A1)", "'quoted", "two\nlines", "a,b;c", "\u{1f9ea} \u00e9 \ud83e", "\tx"];
  const rows = cells.map((text, i) => ({ Result: 1 + i / 100, Reference: 1, ReportID: text, Condition: evil, Lab: text, [`<b onclick=x>${evil}`]: text, "=1+2": i }));
  const hostile = await pw.assessMethodPerformance(rows, { units: evil, signalUnits: evil, biasLimit: 1, independentUnit: "Lab" });
  const written = await pw.writeMethodPerformanceReport(hostile, { title: evil });
  const text = seen(written.html.split("</head>")[1]);
  check("names, units and the title are shown as they are written, and nothing of them runs", !reaches(written.html).length && text.includes(`Measurement units are ${evil}.`) && text.includes(evil) && !/<(?:script|img|b)\b/i.test(written.html), reaches(written.html).join(" "));
  const { names, rows: back } = csvRows(written.files["observations.csv"]);
  const lab = names.indexOf("Lab");
  check("in the files a formula has an apostrophe in front, a number with its sign has none", back.map((row) => row[lab]).join("|") === [evil, "'=1+1", "'+cmd|' /C calc'!A0", "-3", "'@SUM(A1)", "''quoted", "two\nlines", "a,b;c", "\u{1f9ea} \u00e9 \ufffd", "'\tx"].join("|") && names.includes("'=1+2"), JSON.stringify(back.map((row) => row[lab])));
  check("the files in the links are those beside the page, half a character marked as unreadable", FILES.every((name) => linked(written.html, name) === written.files[name]) && !/\p{Surrogate}/u.test(Object.values(written.files).join("")));

  // The page's own rule, taken from its source.
  const source = readFileSync(new URL("web/app.js", root), "utf8");
  const theirs = new Function(`${/^const csvCell = \(value\) => \{[\s\S]*?^\};/m.exec(source)[0]} return csvCell;`)();
  const awkward = [...cells, "", " ", "+0.5", "-1e3", "+.5", "-", "+-1", "=", "-1+2", "1-2", "\r\n", "''", "a'b", '"', '="x"', "-Infinity", "\u2212 3", "NaN", "0x1F", "1,5", "-1,5", "http://x"];
  const apart = awkward.filter((cell) => csvText(cell) !== theirs(cell));
  check(`csvText() of web/reports.js writes ${awkward.length} awkward cells as csvCell() of web/app.js does`, !apart.length, JSON.stringify(apart));
}

console.log("\nLong tables, and what is refused\n");
{
  const n = 30000;
  const long = { ...full, observations: Array.from({ length: n }, (_, i) => ({ ...full.observations[i % 57], scanId: `scan number ${i}`, note: "a long remark about this scan" })) };
  const written = await pw.writeMethodPerformanceReport(long, {});
  check("a file above 2 MB is not in the page, which says so; it is beside it whole", linked(written.html, "observations.csv") === null && /observations\.csv: too long for this page \(\d\.\d million characters\)/.test(written.html) && written.html.length < 2e5 && csvRows(written.files["observations.csv"]).rows.length === n, String(written.html.length));
  const entry = JSON.parse(readFileSync(new URL("web/library-data.json", root), "utf8")).e.writeMethodPerformanceReport;
  const readme = readFileSync(new URL("README.md", root), "utf8").split("### Reports as one file")[1].split("\n<!-- ")[0].replace(/\s+/g, " ");
  check("the Library says that too, and what was not tried with the links, as the README does", /a table above 2 MB is not in the page/.test(entry.x) && /links save a table on an iPad was not tried/.test(entry.x) && !/anywhere/.test(entry.w) && /one above 2 MB is only in `files`/.test(readme) && /whether a link to a table saves it there .* was not tried/.test(readme), entry.x);
  for (const [what, run, words] of [
    ["the result without await", () => pw.writeMethodPerformanceReport(pw.assessMethodPerformance(study, options), {}), /INVALID_INPUT: .*write await in front of assessMethodPerformance\(\)/],
    ["another result", () => pw.writeMethodPerformanceReport({ conclusion: "good" }, {}), /INVALID_INPUT: .*it has no observations/],
    ["nothing", () => pw.writeMethodPerformanceReport(null), /INVALID_INPUT: .*got null/],
    ["an empty title", () => pw.writeMethodPerformanceReport(full, { title: " " }), /INVALID_OPTION: title/],
    ["includePlots, as there are no pictures yet", () => pw.writeMethodPerformanceReport(full, { includePlots: true }), /INVALID_OPTION: .*includePlots/],
  ]) {
    const said = await refusal(run);
    check(`${what}: refused`, words.test(said), said);
  }
  const part = await without("reports.js", (other) => saidBy(other.writeMethodPerformanceReport(full)));
  check("where its file cannot be had, that is said", /^LOAD_FAILED: The reports did not load/.test(part), part);
}

console.log("\nDeliberate faults\n");
{
  // What the reading back above must find: put into copies of the report.
  const cell = (text) => report.html.replace(text, (all) => all.replace(/<td>[^<]*<\/td>(?=<td>)/, "<td>0</td>"));
  const found = {
    "a number of the page changed": reportFaults(full, { ...report, html: cell(/<h2>Error at each level<\/h2>[\s\S]*?<tbody>\n<tr>.*?<\/tr>/) }),
    "the sign of the bias turned": reportFaults({ ...full, levels: full.levels.map((row) => ({ ...row, bias: -row.bias })) }, report),
    "two columns with each other's names": reportFaults(full, { ...report, files: { ...report.files, "levels.csv": report.files["levels.csv"].replace("BiasLower,BiasUpper", "BiasUpper,BiasLower") } }),
    "a row lost in a file": reportFaults(full, { ...report, files: { ...report.files, "reports.csv": report.files["reports.csv"].replace(/\n[^\n]*\n$/, "\n") } }),
    "another conclusion": reportFaults({ ...full, conclusion: "within supplied criteria at tested levels" }, report),
    "a picture from the network": reaches(report.html.replace("</body>", '<img src="https://example.org/x.png"></body>')),
    "a page without its policy": reaches(report.html.replace(/<meta http-equiv[^>]*>/, "")),
    "a cell that was not escaped": reaches(report.html.replace(">Bias<", '><b onclick="x">Bias<')),
  };
  for (const [what, list] of Object.entries(found)) check(`found: ${what}`, list.length > 0);
  check("the result that is compared has verdicts of more than one kind", new Set(full.criteria.map((row) => row.status)).size > 1, JSON.stringify(full.criteria.map((row) => row.status)));
}

finish();
