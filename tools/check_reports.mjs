#!/usr/bin/env node
// Reports as one file (web/reports.js, web/report-models.js): that of a method's performance
// (pw.writeMethodPerformanceReport), those that a script builds
// (pw.report.create), that of a calibration (pw.report.calibration), first
// as data and then as a page, and that of a classification
// (pw.report.classification), that of a validation (pw.writeValidationReport)
// and that of a finished PLS model (pw.writeModelReport).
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
// - A built report is held to what ReportTest.m and ReportRobustnessTest.m of
//   PATworks look for in theirs, block by block, and read back by its captions.
// - The evidence of a calibration is held to NumPy and SciPy
//   (tools/make_reports_reference.py: errors, T2, Q, limits, binomial chance),
//   its sentences to those that ReportRobustnessTest.m and
//   ReportReviewFixesTest.m of PATworks look for. Two test sets that differ
//   only in their results give one evidence, letter for letter, while the
//   results are held back.
// - The page of a calibration is read back by the labels on it and compared with
//   NumPy's numbers and with calls of this check, not with what the report says
//   it holds. The twins give the same page and files, to the byte. PATworks'
//   cases (ReportRobustnessTest.m) all run. Model selection, Diagnostics,
//   Interpretation and the errors per group are read out of its files and held
//   to NumPy, Uncertainty to the result of the bootstrap.
// - That of a classification the same way: iris against scikit-learn (PLS-DA) and
//   NumPy (SIMCA), the other classifiers against their own predict().
// - That of a validation gives the tables that ValidationReportTest.m of PATworks
//   states for its results; its statistics are those of regressionStatistics().
// - That of a PLS model has NumPy's errors, and its description predicts by itself.

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { familyChecks, loadEngine } from "./family_checks.mjs";
import { opened, saidBy, without } from "./later_parts.mjs";
import { spectrumMark } from "../web/batches.js";
import { faultOf } from "../web/figure.js";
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
  const [, data] = html.match(new RegExp(`<a(?: class="pw-data")? download="${name.replace(".", "\\.")}" href="data:[a-z/]+;charset=utf-8,([^"]*)">`)) ?? [];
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
  const ours = ["html", "head", "meta", "title", "style", "body", "h1", "h2", "p", "div", "table", "thead", "tbody", "tr", "th", "td", "wbr", "ul", "ol", "li", "a", "header", "nav", "section", "footer", "h3", "code", "strong", "figure", "figcaption", "br", "span"];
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
check("a page and PATworks' files under its names, in its order", JSON.stringify(Object.keys(report.files).filter((name) => !name.startsWith("figure-"))) === JSON.stringify(["index.html", ...FILES, "settings.json"]) && JSON.stringify(report.tables) === JSON.stringify(FILES) && report.files["index.html"] === report.html && report.name === "method-performance.html", Object.keys(report.files).join());
const faults = reportFaults(full, report);
check(`every value of the ${Object.keys(HEADINGS).length} tables on the page and of the 14 files is that of the result, under its name`, !faults.length && Object.values(TABLE_OF).every((key) => full[key].length), faults.slice(0, 5).join("; "));
check("what cannot be estimated is N/E on the page and NaN in a file; a criterion of the whole range says all", report.html.includes("<td>N/E</td>") && !/>NaN</.test(report.html) && /,NaN\n/.test(report.files["lowlevels.csv"]) && tablesOf(report.html).get("Criteria").rows.at(-1)[2] === "all");
check("the page asks for nothing from elsewhere", !reaches(report.html).length, reaches(report.html).join(" "));
check("its links hold the files, letter for letter", [...FILES, "settings.json"].every((name) => linked(report.html, name) === report.files[name]));
check("settings.json holds the options that were used, a limit that was not set as null", JSON.stringify(JSON.parse(report.files["settings.json"])) === JSON.stringify(full.options) && JSON.parse(report.files["settings.json"]).interceptLimits[0] === null);
check("it counts scans and reports, and names units and scope", /<p>57 physical observations, 33 reportable units\. Measurement units are mg\/mL\. Precision scope is intermediate for 2 scan\(s\) per preparation\.<\/p>/.test(report.html));
check("nothing is missing or held back", report.heldBack === false && !report.notShown.length && !report.html.includes("<h2>Not shown</h2>"));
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
    ["includePlots that is no yes or no", () => pw.writeMethodPerformanceReport(full, { includePlots: 1 }), /INVALID_OPTION: includePlots of writeMethodPerformanceReport\(\) must be true or false; got 1/],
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

// ---------------------------------------------------- a report that is built

/** What stands under each caption of a built page, in its order: { caption, kind, names, rows, note }. */
function blocksOf(html) {
  return html.split('<p class="pw-caption">').slice(1).map((piece) => {
    const [caption] = piece.split("</p>");
    const rest = piece.slice(caption.length + 4).split(/<\/section>|<h[23]>/)[0];
    const cells = (row) => [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map(([, cell]) => seen(cell));
    const tiles = [...rest.matchAll(/<div class="pw-name">([\s\S]*?)<\/div><div class="pw-value">([\s\S]*?)<\/div>/g)].map((tile) => tile.slice(1).map(seen));
    const [head, body] = rest.includes("<thead>") ? rest.split("<tbody>") : ["", rest.split("<tbody>")[1] ?? ""];
    const rows = [...body.split("</tbody>")[0].matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, row]) => cells(row));
    return { caption: seen(caption), kind: tiles.length ? "card" : head ? "table" : "pairs", names: cells(head), rows: tiles.length ? tiles : rows, note: seen(rest) };
  });
}
const blockOf = (html, caption) => blocksOf(html).find((block) => block.caption.startsWith(caption));
/** The text of a section, by its heading. */
const sectionOf = (html, heading) => seen(html.split(/<section id="section-\d+">/).find((part) => new RegExp(`^<h[23]>${heading}</h[23]>`).test(part)) ?? "");
const GAP = "– = not available (too few values, or not defined here).";
const times = (text, part) => text.split(part).length - 1;

console.log("\nA report that is built\n");
{
  // smallReport of ReportTest.m, without its figure.
  const small = await pw.report.create("Builder test", { subtitle: "Every block once", author: "Tester" });
  small
    .addSection("Text and figure")
    .addText("How to read this.", { style: "note" })
    .addText(["A paragraph with **bold** and `x < 1`.", "", "- first item", "- second item"])
    .addSection("Numbers", { level: 2 })
    .addTable([{ Name: "alpha", Value: 1 }, { Name: "beta", Value: 2.5 }, { Name: "gamma", Value: 1 / 3 }], { caption: "A small table", maxRows: 2 })
    .addMetrics({ RMSE: 0.25, R2: 0.875 }, { caption: "Metrics" })
    .addKeyValue(["Owner", "Batches"], ["QC lab", 3], { caption: "Facts" });
  const report = small.content();
  const { html, files } = report;
  const has = (...parts) => parts.filter((part) => !html.includes(part));
  check("PATworks' smallReport: every block as its test looks for it (builderWritesOneSelfContainedHtml)", !has("<h1>Builder test</h1>", "Every block once", "Tester", "<strong>bold</strong>", "<code>x &lt; 1</code>", "<li>first item</li>", '<div class="pw-name">R²</div>', '<th scope="row">Owner</th><td>QC lab</td>', '<td class="t">beta</td>', "Showing 2 of 3 rows.", '<p class="pw-note">How to read this.</p>').length && !seen(html).includes("gamma"));
  check("the contents lead to the sections, in their order, one below another by its level", /<nav class="pw-toc"><h2>Contents<\/h2><ol>\n<li class="pw-level-1"><a href="#section-1">Text and figure<\/a><\/li>\n<li class="pw-level-2"><a href="#section-2">Numbers<\/a><\/li>/.test(html) && html.includes('<section id="section-1"><h2>Text and figure</h2>') && html.includes('<section id="section-2"><h3>Numbers</h3>'));
  check("the page asks for nothing from elsewhere, and its style is closed", !reaches(html).length && times(html, "<style>") === 3, reaches(html).join(" "));
  check("the files: the page, report.json and a CSV file per table, which is in the page as a link", Object.keys(files).join() === "report.html,report.json,table-01.csv" && files["report.html"] === html && report.name === "report.html" && report.tables.join() === "table-01.csv" && html.includes(`href="data:text/csv;charset=utf-8,${encodeURIComponent(files["table-01.csv"])}"`) && files["table-01.csv"] === "Name,Value\nalpha,1\nbeta,2.5\ngamma,0.333333333333333\n", files["table-01.csv"]);
  const json = JSON.parse(files["report.json"]);
  const [text, numbers] = json.Sections;
  check("report.json has PATworks' names and the values (jsonRoundTrips)", json.Title === "Builder test" && json.Author === "Tester" && json.Created === /Created (\S+Z)</.exec(html)[1] && text.Text.length === 2 && text.Text[1].endsWith("- second item") && numbers.Level === 2 && numbers.Metrics[0].Values.RMSE === 0.25 && numbers.Metrics[0].Values.R2 === 0.875 && JSON.stringify(numbers.KeyValues[0].Items) === '[{"Name":"Owner","Value":"QC lab"},{"Name":"Batches","Value":"3"}]' && numbers.Tables[0].NumRows === 3 && numbers.Tables[0].File === "table-01.csv" && json.NotShown.length === 0, files["report.json"].slice(0, 300));
  check("content() gives the same again, and what is added later comes after it", small.content().html === html && small.addText("more").content().html.includes("<p>more</p>") && !html.includes("<p>more</p>"));

  const rows = [{ x: 1, tags: ["a", "b"] }];
  const values = { RMSE: 1 };
  const facts = [new Float64Array([1, 2])];
  const copied = (await pw.report.create("Copies")).addSection("One").addTable(rows, { caption: "T" }).addMetrics(values, { caption: "M" }).addKeyValue(["v"], facts, { caption: "K" });
  [rows[0].x, rows[0].tags[0], values.RMSE, facts[0][0]] = [7654, "7654", 7654, 7654];
  rows.push({ x: 7654 });
  check("what a script changes after it was added does not reach the report", !/7654/.test(Object.values(copied.content().files).join("")));
}
{
  // missingValuesAreShownAsADash of ReportRobustnessTest.m, and what a cell can hold.
  const made = await pw.report.create("Gaps");
  made
    .addSection("One")
    .addTable([{ Name: "a", Value: NaN, Count: 1 }, { Name: null, Value: 2, Count: null }], { caption: "Gaps in a table" })
    .addMetrics({ RMSE: NaN, N: 3 }, { caption: "A gap in a card" })
    .addMetrics([{ Set: "test", RMSE: 0.5 }], { caption: "None here" })
    .addTable([{ v: 1 }, { v: NaN }], { caption: "A gap in a row that is not shown", maxRows: 1 })
    .addKeyValue(["Lot", "Yield"], [null, NaN], { caption: "No values" })
    .addTable([{ whole: 123456789, small: 0.000123456, large: Infinity, low: -Infinity, yes: true, when: new Date(Date.UTC(2026, 0, 31)), few: [1, 0.5], many: new Float64Array(9), words: ["a", "b"], big: 12n }], { caption: "Kinds" });
  const { html, files } = made.content();
  const kinds = blockOf(html, "Kinds").rows[0].join(" | ");
  check("no value is a dash, explained once under the table or the card that has one on the page", times(html, GAP) === 2 && blockOf(html, "Gaps in").rows.join("/") === "a,–,1/,2,–" && blockOf(html, "A gap in a card").rows.join("/") === "RMSE,–/N,3" && blockOf(html, "No values").rows.join("/") === "Lot,–/Yield,–" && !/NaN|null|undefined/.test(seen(html.replace(/<a [^>]*>/g, ""))), `${times(html, GAP)} ${blockOf(html, "Gaps in").rows.join("/")}`);
  check("... NaN in the CSV file, null in report.json", files["table-01.csv"] === "Name,Value,Count\na,NaN,1\n,2,NaN\n" && JSON.parse(files["report.json"]).Sections[0].Metrics[0].Values.RMSE === null, files["table-01.csv"]);
  check("four digits to read, a whole number in full, lists in short", kinds === "123456789 | 0.0001235 | ∞ | −∞ | true | 2026-01-31T00:00:00.000Z | [1 0.5] | [0 0 0 0 0 0 …] | a, b | 12", kinds);
  check("... and all of it in the CSV file", files["table-04.csv"].split("\n")[1] === '123456789,0.000123456,Inf,-Inf,1,2026-01-31T00:00:00.000Z,[1 0.5],[0 0 0 0 0 0 0 0 0],"a, b",12', files["table-04.csv"]);
  const empty = (await pw.report.create()).addSection("None").addTable([], { caption: "Nothing" }).content();
  check("a table without rows says so and has no file; without a title it is PATworks' own", empty.html.includes('Nothing</p>\n<p class="pw-meta">No rows.</p>') && empty.tables.length === 0 && empty.html.includes("<h1>PATworks report</h1>"));
}
{
  const made = await pw.report.create("Left out");
  made.addSection("One").addNotShown("Loadings", "the model has none").addNotShown(["First", "Second"], ["reason one", "reason two"], { expected: false, identifier: ["a:b", "c:d"] }).addNotShown([], []);
  const { html, files, notShown } = made.content();
  check("what is not shown is one line, or a list, and a record (NotShown of Report.m)", html.includes('<p class="pw-note">Not shown (Loadings): the model has none</p>') && html.includes('<p class="pw-note">Not shown:</p>\n<ul class="pw-note"><li>First: reason one</li><li>Second: reason two</li></ul>') && JSON.stringify(notShown) === JSON.stringify([["Loadings", "", "the model has none", true], ["First", "a:b", "reason one", false], ["Second", "c:d", "reason two", false]].map(([item, identifier, reason, expected]) => ({ section: "One", item, identifier, reason, expected }))) && JSON.parse(files["report.json"]).NotShown[1].Identifier === "a:b", JSON.stringify(notShown));
}
{
  const evil = `</td></section><script>alert(1)</script><img src=x onerror=alert(1)> "'&amp;`;
  const cells = [evil, "=1+1", "-3", "@SUM(A1)", "two\nlines", "\u{1f9ea} \ud83e"];
  const made = await pw.report.create(evil, { subtitle: evil, author: evil });
  made
    .addSection(evil).addText(evil).addText(`- ${evil}\n- **${evil}** and \`${evil}\``, { style: "note" })
    .addTable(cells.map((text) => ({ [evil]: text, "=1+2": 1 })), { caption: evil })
    .addMetrics({ [evil]: evil }, { caption: "card", labels: [evil] }).addMetrics([{ ["__proto__"]: 1, a: evil }], { caption: "metrics" })
    .addKeyValue([evil], [evil], { caption: "pairs" }).addNotShown(`**${evil}**`, `- \`${evil}\``);
  const { html, files } = made.content();
  const text = seen(html.split("</head>")[1]);
  check("hostile text in every place is shown as it is written, and nothing of it runs", !reaches(html).length && times(text, evil) === 19 && !/<(?:script|img|b)\b/i.test(html), `${times(text, evil)} times; ${reaches(html).join(" ")}`);
  check("a name with marks in what is not shown keeps them", html.includes("Not shown (**&lt;/td&gt;"));
  const csv = csvRows(files["table-01.csv"]);
  check("... and in the CSV file a formula has an apostrophe in front, in the names too", csv.names.join("|") === `${evil}|'=1+2` && csv.rows.map(([cell]) => cell).join("|") === [evil, "'=1+1", "-3", "'@SUM(A1)", "two\nlines", "\u{1f9ea} \ufffd"].join("|") && !/\p{Surrogate}/u.test(Object.values(files).join("")), JSON.stringify(csv));
  JSON.parse(files["report.json"]);
  const marks = (await pw.report.create("Marks")).addSection("One").addText("`a ** b` and `c ** d`, **`x`: y**, ** and *one*").content().html;
  check("marks that cross each other leave the page in order", marks.includes("<p><code>a ** b</code> and <code>c ** d</code>, <strong><code>x</code>: y</strong>, ** and *one*</p>"), /<p><code>.*/.exec(marks)?.[0]);
  const start = performance.now();
  (await pw.report.create("Long")).addSection("One").addText(`**${"`a`".repeat(20000)}`).addText("**".repeat(20001)).addText("`".repeat(20001)).content();
  check("a text made to keep the marks busy takes no time", performance.now() - start < 2000, `${Math.round(performance.now() - start)} ms`);
  const long = (await pw.report.create("Long")).addSection("One").addTable(Array.from({ length: 60000 }, (_, i) => ({ id: `sample number ${i}`, note: "a long remark about this one" }))).content();
  check("a table above 2 MB is named in the page and whole beside it", long.html.length < 2e5 && /Showing 50 of 60000 rows\. All rows are in table-01\.csv, too long for this page \(\d\.\d million characters\); it is a file of its own/.test(long.html) && csvRows(long.files["table-01.csv"]).rows.length === 60000);
}
{
  const made = async () => (await pw.report.create("Refused")).addSection("One");
  for (const [what, run, words] of [
    ["content before the first section (NoSection)", async () => (await pw.report.create("a")).addText("b"), /INVALID_INPUT patworks:report:NoSection/],
    ["a name without a value (KeyValue)", async () => (await made()).addKeyValue(["a", "b"], [1]), /INVALID_INPUT patworks:report:KeyValue.*2 name\(s\), 1 value\(s\)/],
    ["labels that are too few (Metrics)", async () => (await made()).addMetrics({ a: 1, b: 2 }, { labels: ["a"] }), /patworks:report:Metrics.*\(2\)/],
    ["labels for a table", async () => (await made()).addMetrics([{ a: 1 }], { labels: ["a"] }), /patworks:report:Metrics/],
    ["a number for metrics", async () => (await made()).addMetrics(3), /patworks:report:Metrics/],
    ["an item without a reason (NotShown)", async () => (await made()).addNotShown(["a", "b"], "c"), /patworks:report:NotShown.*\(2\)/],
    ["a dataset as rows", async () => (await made()).addTable(new pw.Dataset({ name: "a", axis: [1], X: [1], y: [1], ids: ["a"], roles: ["test"], sourceRows: [0] })), /INVALID_INPUT: addTable\(\) takes a list of rows/],
    ["a row that is none", async () => (await made()).addTable([{ a: 1 }, 3]), /row 2 is none/],
    ["an object in a cell", async () => (await made()).addTable([{ a: { b: 1 } }]), /INVALID_INPUT: .*column "a" holds an object/],
    ["maxRows of none", async () => (await made()).addTable([{ a: 1 }], { maxRows: 0 }), /INVALID_OPTION: maxRows/],
    ["a number as text", async () => (await made()).addText(3), /INVALID_INPUT: addText/],
    ["another style", async () => (await made()).addText("a", { style: "bold" }), /INVALID_OPTION: style/],
    ["a third level", async () => (await made()).addSection("a", { level: 3 }), /INVALID_OPTION: level/],
    ["a section without a heading", async () => (await made()).addSection(" "), /INVALID_OPTION: .*heading/],
    ["an option that is none", async () => (await made()).addTable([], { maxrows: 3 }), /INVALID_OPTION: "maxrows"/],
    ["an empty title", () => pw.report.create(" "), /INVALID_OPTION: title/],
    ["a number as author", () => pw.report.create("a", { author: 3 }), /INVALID_OPTION: author/],
    ["a format, as nothing is written here", () => pw.report.create("a", { format: "pdf" }), /INVALID_OPTION/],
  ]) {
    const said = await refusal(run);
    check(`${what}: refused`, words.test(said), said);
  }
}

// ---------------------------------------------- the evidence of a calibration

console.log("\nThe evidence of a calibration, as data\n");

// It has no function of the API yet: a copy of web/ whose patworks.js also gives what it hands to report-models.js.
const { pw: engine, folder, handed } = await opened("modelReportPart");
/** calibrationEvidence() of a report-models.js in which `was` is replaced by `is`. */
let copies = 0;
const evidenceWith = async (was, is) => (await reportsWith(was, is)).calibrationEvidence;
async function reportsWith(was, is) {
  const text = readFileSync(`${folder}/report-models.js`, "utf8");
  if (text.split(was).length !== 2) throw new Error(`report-models.js has not once: ${was}`);
  const file = `${folder}/report-models-${++copies}.js`;
  writeFileSync(file, text.replace(was, () => is));
  return (await import(pathToFileURL(file))).functions(handed());
}
const evidence = (await import(pathToFileURL(`${folder}/report-models.js`))).functions(handed()).calibrationEvidence;

const { Dataset, pipeline, pls, snv } = engine;
const reference = JSON.parse(readFileSync(new URL("tools/fixtures/reports_reference.json", root), "utf8"));
const beer = engine.datasets.fromJSON(JSON.parse(readFileSync(new URL("web/data/beer.json", root), "utf8")));
const [beerCal, beerTest] = ["calibration", "test"].map((role) => beer.role(role));
const beerModel = pipeline(snv(), pls({ components: 4 }));
const beerFit = await beerModel.fit(beerCal);
const byFive = { foldIds: beerCal.ids.map((_, i) => i % 5) };
const beerCV = await engine.crossValidate(beerModel, beerCal, byFive);

/** The largest relative difference between numbers of `row` and of `wanted`, by name; Infinity for one that is not there. */
const apart = (row, wanted, scale = 1) => Math.max(...Object.entries(wanted).map(([key, v]) => (typeof row?.[key] === "number" && !Number.isNaN(row[key]) ? Math.abs(row[key] - v) / Math.max(Math.abs(v), 1e-3 * scale) : Infinity)));
const rowOf = (e, metric) => e.metrics.find((row) => row.metric === metric);
const said = (e, rule) => e.checks.filter((c) => c.rule === rule).map(({ sentence }) => sentence).join(" ");
const flags = (e) => e.checks.filter(({ flagged }) => flagged).map(({ rule }) => rule).join();
/** Everything in an evidence as text: every number with all its digits, NaN and infinite ones by name. */
const asText = (e) => JSON.stringify(e, (_, v) => (typeof v === "number" && !Number.isFinite(v) ? String(v) : v));

/** What in the evidence of beer is not as NumPy and SciPy have it. */
function beerFaults(e) {
  const faults = [];
  const near = (what, d) => d <= 1e-9 || faults.push(`${what}: ${d}`);
  for (const [metric, set] of [["RMSEC", "calibration"], ["RMSECV", "crossValidation"], ["RMSEP", "test"]]) near(metric, apart(rowOf(e, metric), { ...reference[set], bias: metric === "RMSEC" ? 0 : reference[set].bias }));
  near("limits", apart(e.limits, reference.limits));
  for (const set of ["calibration", "test"]) {
    const rows = e.samples.filter((row) => row.set === set);
    const wanted = reference.samples[set];
    if (rows.length !== wanted.t2.length) faults.push(`${rows.length} rows of ${set}`);
    rows.forEach((row, i) => {
      near(`${row.id}`, apart(row, { predicted: wanted.predicted[i], t2: wanted.t2[i], q: wanted.q[i] }));
      if (row.outside !== wanted.outside[i]) faults.push(`${row.id} outside`);
    });
    const { responseMin, responseMax } = e.sets.find((row) => row.set === set);
    if ([responseMin, responseMax].join() !== reference.ranges[set].join()) faults.push(`range of ${set}`);
  }
  const { slope, slopeSE, bias, sep, n } = reference.test;
  for (const [rule, wanted] of [["slope", Math.abs(slope - 1) > 2 * slopeSE], ["bias", Math.abs(bias) > (2 * sep) / Math.sqrt(n)]]) if (e.checks.find((c) => c.rule === rule)?.flagged !== wanted) faults.push(`flag of the ${rule}`);
  return faults;
}
const beerEvidence = await evidence(beerFit, beerCal, beerTest, { crossValidation: beerCV });
{
  const e = beerEvidence;
  const faults = beerFaults(e);
  check("beer: RMSEC, RMSECV, RMSEP with SEP, bias, slope and its error, Syx, R², RPD; predictions, T², Q, limits: as NumPy and SciPy have them (1e-9)", !faults.length, faults.slice(0, 4).join("; "));
  check("a bias that is zero but for rounding is 0", rowOf(e, "RMSEC").bias === 0 && reference.calibration.bias !== 0);
  check("SEP, bias and slope are those of the test set, which come last; the reports of a set have its own RPD", e.primary === "test" && e.metrics.map(({ rpdLabel }) => rpdLabel).join() === "RPDC,RPDCV,RPDP");
  const chance = reference.chance.find(([k, n]) => k === 5 && n === 20)[2];
  check("the checks are PATworks': the slope is flagged, 5 of 20 outside a limit are not, each with its rule", flags(e) === "slope" && said(e, "slope").startsWith("The slope of the test predictions (0.741) differs from 1 by 0.259, more than 2 standard errors (SE 0.0461)") && said(e, "bias") === "The bias of the test predictions (0.00427 % Plato) is within 2 standard errors of 0 (SEP/√n = 0.182 % Plato)." && said(e, "test samples outside") === `5 of 20 test samples are outside the 95 % T² or Q limits set on the calibration data; about 9.75 % (2 samples) are expected by chance, and 5 or more has probability ${chance.toPrecision(2)} (binomial; flag below 0.01): T2, T3, T9, T13, T14.` && said(e, "calibration samples outside").startsWith("6 of 40 calibration samples are outside the 95 % T² limit for calibration samples (8.817) or the Q limit (0.097); about 5 % per limit are expected by chance. The T² limit for new samples is 11.7."), JSON.stringify(e.checks, null, 1));
  check("nothing is held back or missing", !e.heldBack && !e.notShown.length && !e.warnings.length && e.exposures === null);
  const before = asText([beerFit, beerCal, beerTest, beerCV]);
  await evidence(beerFit, beerCal, beerTest, { crossValidation: beerCV });
  check("the model and the data are left as they were", asText([beerFit, beerCal, beerTest, beerCV]) === before);
}
{
  // How many are outside is the engine's; the chance of it is worked out here. So the numbers are given to it.
  const counting = (k, n) => ({ ...beerFit, __proto__: Object.getPrototypeOf(beerFit), predict: (d) => ({ values: d.y }), diagnostics: (d) => ({ limits: { t2: 1, t2Calibration: 1, q: 1 }, confidence: 0.95, rows: d.ids.map((id, i) => ({ id, t2: 0, q: 0, beyond: i < k })) }) });
  const wrong = [];
  const many = (n) => new Dataset({ name: "made", axis: [1, 2], axisName: "", axisUnit: "", responseName: "", responseUnit: "", X: Float64Array.from({ length: 2 * n }, (_, i) => i), y: Float64Array.from({ length: n }, (_, i) => i), ids: Array.from({ length: n }, (_, i) => `n${i}`), roles: Array(n).fill("test"), sourceRows: Array(n).fill(0), source: {} });
  for (const [k, n, p] of reference.chance) {
    const e = await evidence(counting(k, n), beerCal.window(400, 402), many(n));
    const [, written] = /has probability (\S+) /.exec(said(e, "test samples outside")) ?? [];
    if (e.checks.find(({ rule }) => rule === "test samples outside").flagged !== p < 0.01 || Math.abs(Number(written) - p) > 0.0501 * p) wrong.push(`${k} of ${n}: ${written}, not ${p}`);
  }
  check(`${reference.chance.length} counts of samples outside: the chance and the flag are those of scipy.stats.binom`, !wrong.length, wrong.slice(0, 4).join("; "));
}

// ---- PATworks' cases of batches, repeats and responses, on spectra made by formula

/** Two bands on an offset, as simulateSpectra of ReportRobustnessTest.m makes them, without its random numbers. */
function made(n, more = {}, from = 0) {
  const p = 60;
  const wave = (i, k) => (Math.sin(12.9898 * (i + from + 1) + 78.233 * k) * 43758.5453) % 1;
  const y = Array.from({ length: n }, (_, i) => 10 + 5 * wave(i, 1));
  const X = Float64Array.from({ length: n * p }, (_, at) => {
    const [i, j] = [Math.floor(at / p), at % p];
    const x = 1100 + (1200 * j) / (p - 1);
    return 0.02 * y[i] * Math.exp(-(((x - 1500) / 90) ** 2)) + 0.3 * wave(i, 2) * Math.exp(-(((x - 1950) / 140) ** 2)) + 0.2 + 0.05 * wave(i, 3) + 0.002 * wave(i, 10 + j);
  });
  return new Dataset({ name: "made", axis: Float64Array.from({ length: p }, (_, j) => 1100 + (1200 * j) / (p - 1)), axisName: "Wavelength", axisUnit: "nm", responseName: "Protein", responseUnit: "g/100 g", X, y: Float64Array.from(y, (v, i) => v + 0.05 * wave(i, 4)), ids: Array.from({ length: n }, (_, i) => `S${i + from + 1}`), roles: Array(n).fill("calibration"), sourceRows: Array.from({ length: n }, (_, i) => i), source: {}, ...more });
}
const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);
const template = pipeline(snv(), pls({ components: 2 }));
const cvWith = async (cal, how) => engine.crossValidate(template, cal, { splits: await engine.makeSplits(cal.rows, how) });
const sentences = (e) => e.checks.map(({ sentence }) => sentence).join("\n");
const lacking = (e, phrases) => phrases.filter((phrase) => !sentences(e).toLowerCase().includes(phrase.toLowerCase()));

const batchNames = [["B1", 12], ["B2", 9], ["B3", 6], ["B4", 1], ["B5", 8], ["B6", 4]].flatMap(([name, n]) => Array(n).fill(name));
const batches = made(40).withSamples([{ name: "Batch", values: batchNames }]);
const [batchCal, batchTest] = [batches.take(range(0, 28)), batches.take(range(28, 40))];
const batchFit = await template.fit(batchCal);
const batchCV = await cvWith(batchCal, { method: "group", groups: batchNames.slice(0, 28), numFolds: 3 });
{
  // batchesHeldOut. (PATworks writes Samples.Batch, its table of the samples.)
  const e = await evidence(batchFit, batchCal, batchTest, { crossValidation: batchCV });
  const phrases = ["The calibration samples form 4 groups by Batch (1 to 12 samples per group); 1 with a single sample (B4)", "The test set holds 2 whole groups that are not in the calibration set (B5, B6)", "Cross-validation kept every group in one fold (3 splits)"];
  check("PATworks' case batchesHeldOut: its three sentences", !lacking(e, phrases).length && !/groups|folds/.test(flags(e)), lacking(e, phrases).join("; "));
  check("... and its table of samples per group and set", JSON.stringify(e.groups.table) === JSON.stringify([["B1", 12, 0], ["B2", 9, 0], ["B3", 6, 0], ["B4", 1, 0], ["B5", 0, 8], ["B6", 0, 4]].map(([group, calibration, test]) => ({ group, calibration, test }))), JSON.stringify(e.groups.table));
  const asGroups = await evidence(await template.fit(batchCal.withGroups("Batch")), batchCal.withGroups("Batch"), batchTest.withGroups("Batch"), { crossValidation: batchCV });
  check("the same when Batch is the groups of the data, and when groupColumn names it", asText(asGroups) === asText(e) && asText(await evidence(batchFit, batchCal, batchTest, { crossValidation: batchCV, groupColumn: "Batch" })) === asText(e));
  const across = await evidence(batchFit, batchCal, batchTest, { crossValidation: await cvWith(batchCal, { method: "venetian", numFolds: 4 }) });
  check("folds that divide batches are flagged, and the sentence says how to keep them together", across.checks.some((c) => c.rule === "folds" && c.flagged) && said(across, "folds").startsWith('Cross-validation split 3 of 4 groups between training and test (B1, B2, B3): the cross-validated result is optimistic for a new group. Keep them together with crossValidate(template, cal.withGroups("Batch"), { method: "groups" })'), said(across, "folds"));
  const byIds = await engine.crossValidate(template, batchCal, { foldIds: range(0, 28).map((i) => i % 4) });
  const bySplits = { predictions: byIds.predictions, splits: range(0, 4).map((k) => ({ trainIndices: range(0, 28).filter((i) => i % 4 !== k), testIndices: range(0, 28).filter((i) => i % 4 === k) })) };
  check("... the same from fold ids and from splits", said(await evidence(batchFit, batchCal, null, { crossValidation: byIds }), "folds") === said(await evidence(batchFit, batchCal, null, { crossValidation: bySplits }), "folds"));
  const nested = await engine.nestedValidate((train, inner) => engine.gridSearch(({ k }) => pipeline(snv(), pls({ components: k })), { k: [1, 2] }, train, inner), batchCal, { folds: 4 });
  check("... and in a nested validation", /split 3 of 4 groups/.test(said(await evidence(batchFit, batchCal, null, { crossValidation: nested }), "folds")));
  const search = await engine.gridSearch(({ k }) => pipeline(snv(), pls({ components: k })), { k: [1, 2] }, batchCal, { folds: 4 });
  const [whole, best] = [await evidence(batchFit, batchCal, null, { crossValidation: search }), await evidence(batchFit, batchCal, null, { crossValidation: search.bestCV })];
  check("... and in a search, of which the best cross-validation alone does not say", /split 3 of 4 groups/.test(said(whole, "folds")) && /does not record its folds for these samples, so the report cannot tell whether a group was kept in one fold/.test(said(best, "folds")) && rowOf(whole, "RMSECV").rmse === rowOf(best, "RMSECV").rmse);
  const repeated = await cvWith(batchCal, { method: "kfold", numFolds: 4, numRepeats: 2 });
  check("... and in repeated folds, whose errors are pooled", (await evidence(batchFit, batchCal, null, { crossValidation: repeated })).checks.some((c) => c.rule === "folds" && c.flagged));
  const known = await evidence(batchFit, batchCal, batches.take([5, 30, 31].map((i) => i)).withSamples([{ name: "x", values: [1, 2, 3] }]), {});
  check("a test group that is in the calibration set is said, and a test sample that is there too is flagged", /^1 of the 2 test groups also occurs in the calibration set \(B1\): for these the test set describes new samples of a known group/.test(said(known, "test groups")) && flags(known).includes("test samples in calibration") && said(known, "test samples in calibration").includes("(S6)"), sentences(known));
}
{
  // plsdaBatches: its sentences are of the groups alone.
  const names = range(0, 48).map((i) => `B${(i % 4) + 1}`);
  const d = made(48).withSamples([{ name: "BatchID", values: names }]);
  const [cal, test] = [false, true].map((held) => d.take(range(0, 48).filter((i) => (names[i] === "B4") === held)));
  const e = await evidence(await template.fit(cal), cal, test, { crossValidation: await cvWith(cal, { method: "group", groups: names.filter((name) => name !== "B4"), numFolds: 3 }) });
  const phrases = ["The calibration samples form 3 groups by BatchID (12 samples per group)", "The test set holds 1 whole group that is not in the calibration set (B4)", "Cross-validation kept every group in one fold"];
  check("PATworks' case plsdaBatches: its three sentences", !lacking(e, phrases).length, lacking(e, phrases).join("; "));
}
{
  // nirProcess and nirProcessSplitReplicates: 16 samples, three scans each.
  const sample = range(0, 48).map((i) => `P${Math.floor(i / 3) + 1}`);
  const d = made(48).withSamples([{ name: "SampleID", values: sample }]);
  const [cal, test] = [d.take(range(0, 36)), d.take(range(36, 48))];
  const fit = await template.fit(cal);
  const kept = await evidence(fit, cal, test, { crossValidation: await cvWith(cal, { method: "group", groups: sample.slice(0, 36), numFolds: 4 }) });
  const split = await evidence(fit, cal, test, { crossValidation: await cvWith(cal, { method: "venetian", numFolds: 4 }) });
  check("PATworks' case nirProcess: repeated sample IDs are read as scans of one sample", !lacking(kept, ["repeated sample IDs: 12 samples in 36 rows (3 rows per sample ID)", "replicate scans of one sample", "Cross-validation kept every sample ID in one fold", "No test sample ID occurs in the calibration set"]).length && !/folds|groups/.test(flags(kept)), sentences(kept));
  check("PATworks' case nirProcessSplitReplicates: flagged", !lacking(split, ["repeated sample IDs", "Cross-validation split 12 of 12 sample IDs between training and test (P1, P10, P11, P2, P3, P5 and 6 more)", "is optimistic for a new sample ID"]).length && /folds/.test(flags(split)), said(split, "folds"));
  const both = await evidence(fit, cal, d.take([0, 40]).withSamples([{ name: "SampleID", values: ["P1", "P14"] }], { replace: true }));
  check("a sample ID in both sets is flagged", both.checks.some((c) => c.rule === "test groups" && c.flagged) && said(both, "test groups").startsWith("1 sample ID occurs in both the calibration and the test set (P1): replicate scans of a calibration sample are not an independent test."), said(both, "test groups"));
}
{
  // textHazards: one group, and a test set without the column. Then numbers written in two ways.
  const lot = '<b>Lot</b> & "co"';
  const cal = made(24).withSamples([{ name: "Batch", values: Array(24).fill(lot) }]);
  const e = await evidence(await template.fit(cal), cal, made(6, {}, 24));
  check("one group, by its name as it is, and a test set without the column", !lacking(e, [`The calibration samples form 1 group by Batch (${lot}, 24 samples).`, "The test set has no column Batch, so it is not known whether its samples come from the calibration groups"]).length, sentences(e));
  const grouped = (n, from, groups) => made(n, { groups, groupName: "Lot" }, from);
  const [first, second] = [grouped(24, 0, range(0, 24).map((i) => (i % 2 ? "10.0" : "1.1"))), grouped(4, 24, ["10", "10", "1.10", "3"])];
  const lots = await evidence(await template.fit(first), first, second);
  check('groups "10.0" and "10" are one; "1.1" and "1.10" may be two lots, which is said', /1 of the 3 test groups also occurs in the calibration set \(10\.0\)/.test(said(lots, "test groups")) && /"1\.1" \(calibration\) and "1\.10" \(test\) are one number, written in two ways, and count as two groups here/.test(said(lots, "test groups")), said(lots, "test groups"));
}
{
  const cal = made(24);
  const fit = await template.fit(cal);
  const test = made(12, {}, 24);
  const withY = (y, more = {}) => new Dataset({ ...test, y: Float64Array.from(test.y, y), ...more });
  const run = (t, options) => evidence(fit, cal, t, options);
  const named = await run(withY((v) => v, { responseName: " PROTEIN " }));
  const other = await run(withY((v) => v, { responseName: "Moisture" }));
  check("the test set's response is matched by its name, in any case", rowOf(named, "RMSEP")?.n === 12 && JSON.stringify(named.metrics) === JSON.stringify((await run(test)).metrics));
  check("another response is predicted and not scored, and the reason said (ReportReviewFixesTest.m)", !rowOf(other, "RMSEP") && other.samples.every((row) => row.set === "calibration" || (Number.isNaN(row.reference) && Number.isFinite(row.predicted))) && said(other, "test results") === 'RMSEP and the test-set checks are not reported: the test set has no response named "Protein" (it has Moisture).' && !said(other, "reference range"), sentences(other));
  const unnamed = new Dataset({ ...cal, responseName: "" });
  const byPlace = await evidence(await template.fit(unnamed), unnamed, test);
  check("a response without a name is matched by its place, and called Response 1 (unnamedCalibrationResponse)", rowOf(byPlace, "RMSEP")?.n === 12 && byPlace.response.name === "Response 1");
  const without = await run(withY(() => NaN));
  check("a test set without references (testWithoutReference)", !rowOf(without, "RMSEP") && /RMSEP and the test-set checks are not reported: the test set has no reference values\./.test(sentences(without)) && /they need a test set or cross-validation/.test(sentences(without)) && without.primary === "calibration" && /of 12 test samples/.test(said(without, "test samples outside")), sentences(without));
  const one = await run(test.take([0]));
  check("a test set of one sample (testOfOne)", !lacking(one, ["it has only 1 sample with a reference value (at least 3 are needed)", "SEP, slope, Syx, R² of the test set cannot be computed from its 1 reference value (too few, or all equal) and are shown as –", "The one test sample"]).length && Number.isNaN(rowOf(one, "RMSEP").r2), sentences(one));
  const two = await run(test.take([0, 1]));
  check("a test set of two (testOfTwo)", !lacking(two, ["it has only 2 samples with reference values", "Syx of the test set cannot be computed from its 2 reference values (too few, or all equal) and is shown as –"]).length, sentences(two));
  const flat = await run(withY(() => 10));
  check("references that are all equal: no slope, R² 0 as PATworks has it (constantTestReference)", !lacking(flat, ["Slope is not checked on the test predictions: it needs reference values that differ, and the 12 values are all equal", "slope, Syx of the test set cannot be computed"]).length && rowOf(flat, "RMSEP").r2 === 0, sentences(flat));
  const low = Math.min(...cal.y);
  const far = await run(withY((v, i) => (i < 1 ? low - 5 : v)));
  const farther = await run(withY((v, i) => (i < 2 ? low - 5 : v)));
  check("reference values outside the calibration range are flagged and counted", said(far, "reference range").startsWith("1 test sample has a reference value outside") && said(farther, "reference range").startsWith("2 test samples have reference values outside") && [far, farther].every((e) => flags(e).includes("reference range")));
  const two2 = await cvWith(cal, { method: "kfold", numFolds: 4, numRepeats: 2 });
  const pooled = await run(null, { crossValidation: two2 });
  const pairs = engine.regressionStatistics(two2.pooledSampleIndices.map((i) => cal.y[i]), Array.from(two2.pooledPredictions.values));
  check("repeated cross-validation: the pooled pairs, and no check of slope and bias on them", rowOf(pooled, "RMSECV").n === 48 && apart(rowOf(pooled, "RMSECV"), { rmse: (await pairs).summary[0].rmse }) < 1e-12 && pooled.crossValidationNote.startsWith("RMSECV and RPDCV use 48 pooled prediction pairs for 24 distinct calibration rows. Each valid prediction contributes once.") && pooled.primary === "calibration" && /not independent samples/.test(said(pooled, "slope and bias")) && !said(pooled, "slope"), sentences(pooled));
  const counted = await run(null, { crossValidation: await engine.crossValidate(pipeline(snv(), pls({ components: 3 })), cal, { folds: 4 }) });
  check("a cross-validation of another number of components is flagged", said(counted, "components") === "The cross-validation is of 3 components, the model has 2: RMSECV is not that of this model." && flags(counted).includes("components"));
  const units = await run(withY((v) => v * 10, { responseUnit: "g/kg" }));
  check("another unit in the test set is flagged; units replaces the one of cal", /in g\/kg, those of the calibration set in g\/100 g/.test(said(units, "units")) && (await run(test, { units: "%" })).response.unit === "%" && said(await run(test, { units: "%" }), "bias").includes(" %)"));

  const shuffled = cal.take(range(0, 24).reverse());
  const [inOrder, turned] = [await run(test), await evidence(fit, shuffled, test)];
  const byName = (e) => JSON.stringify(e.samples.map(({ id, t2, q, outside }) => [id, t2, q, outside]).sort());
  check("the rows of the fit in another order are still those of the fit", turned.limits.ofFit && byName(turned) === byName(inOrder) && !said(turned, "rows of the fit"));
  const fewer = await evidence(fit, cal.take(range(0, 20)), test);
  const changed = new Dataset({ ...cal, X: cal.X.map((v, i) => (i === 7 ? v * 1.01 : v)) });
  const sameNames = await evidence(fit, changed, test);
  check("other rows are said and flagged, and their T² held against the limit for new samples; also other spectra under the same ids", [fewer, sameNames].every((e) => /^These are not the rows the model was fitted on/.test(said(e, "rows of the fit")) && !e.limits.ofFit && /T² limit for new samples/.test(said(e, "calibration samples outside"))));

  const mlrCal = cal.window(1490, 1540);
  const plain = await evidence(await pipeline(engine.mlr()).fit(mlrCal), mlrCal, test.window(1490, 1540));
  check("a model without T² and Q: the reason, as an item that is expected", plain.limits === null && said(plain, "T² and Q").startsWith("T² and Q are not available for this model: diagnostics() needs a latent-variable model") && plain.notShown.every(({ expected }) => expected) && plain.notShown.filter(({ item }) => item === "T² and Q of the samples").length === 1 && !plain.warnings.length && !("t2" in plain.samples[0]), sentences(plain));
  const broken = Object.assign(await template.fit(cal), { diagnostics: async () => { throw Object.assign(new Error("index\n out of range"), { code: "SOME_BUG" }); } });
  const failed = await evidence(broken, cal, test);
  check("an unexpected error in one item does not lose the evidence: it is named there and in warnings", rowOf(failed, "RMSEP").n === 12 && failed.notShown[0].expected === false && failed.notShown[0].reason === "it could not be produced because of an unexpected error (SOME_BUG): index out of range" && failed.warnings.length === 1 && failed.warnings[0].endsWith("(patworks:report:BlockFailed)") && /SOME_BUG/.test(said(failed, "T² and Q")), JSON.stringify(failed.notShown));
  const bumpy = new Dataset({ ...cal, X: cal.X.map((v, i) => (i === 65 ? NaN : v)) });
  const gapped = await pipeline(pls({ components: 2, missingX: "em" })).fit(bumpy);
  check("calibration spectra whose gaps the model filled are the rows of its fit", (await evidence(gapped, bumpy, test)).limits.ofFit);
  const corrected = (await engine.correctBias(fit, test, {})).model;
  const afterwards = await evidence(corrected, cal, test);
  check("a correction made on test samples has learnt from them, and is flagged", /^The model was fitted on 12 rows with the IDs of test samples/.test(said(afterwards, "test samples in the fit")) && !said(afterwards, "rows of the fit"), sentences(afterwards));
  const own = { axis: cal.axis, responseName: "Protein", predict: (d) => fit.predict(d) };
  check("a model that does not keep its rows is said to be one", /does not record the rows it was fitted on, so the report cannot tell whether cal holds them\.$/.test(said(await evidence(own, cal, null), "rows of the fit")) && /nor whether it has learnt from the test samples\.$/.test(said(await evidence(own, cal, test, { confirmation: { testResultsShown: false } }), "rows of the fit")));
  const last = new Dataset({ ...cal, y: cal.y.map((v, i) => (i > 21 ? NaN : v)) });
  const omitted = await evidence(await pipeline(pls({ components: 2, missingY: "omit" })).fit(last), last, test);
  check('rows that the model left out (missingY: "omit") are said, and cal is still that of the fit', /^The model left out 2 rows without a reference value/.test(said(omitted, "rows without a reference")) && !said(omitted, "rows of the fit") && !omitted.limits.ofFit && rowOf(omitted, "RMSEC").n === 22, sentences(omitted));
  const doubtful = Object.assign(await template.fit(cal), { doubts: ["the solver stopped after 5 steps"] });
  check("what makes the numbers of a fit doubtful is flagged", said(await evidence(doubtful, cal, null), "doubts about the fit") === "The numbers of this model are in doubt: the solver stopped after 5 steps." && flags(await evidence(doubtful, cal, null)).includes("doubts"));

  console.log("\nWhat the evidence of a calibration refuses\n");
  const classes = await pipeline(engine.plsda({ components: 2 })).fit(engine.datasets.withClasses(cal, cal.ids.map((_, i) => (i % 2 ? "a" : "b"))));
  const shortCV = await engine.crossValidate(template, cal.take(range(0, 20)), { folds: 4 });
  const otherCV = await engine.crossValidate(template, shuffled, { folds: 4 });
  const moist = new Dataset({ ...cal, responseName: "Moisture" });
  for (const [what, call, words] of [
    ["a number for the model", () => evidence(42, cal), /patworks:report:Model/],
    ["a model that is still being fitted", () => evidence(template.fit(cal), cal), /patworks:report:Model.*write await/],
    ["a template", () => evidence(template, cal), /patworks:report:NotFitted/],
    ["a classifier", () => evidence(classes, cal), /patworks:report:NotRegression/],
    ["a test set of other width", () => run(test.window(1100, 1300)), /patworks:report:Data.*test has \d+ variables; cal has 60/],
    ["a number for the test set", () => run(42), /patworks:report:Data/],
    ["cal without references", () => evidence(fit, new Dataset({ ...cal, y: new Float64Array(24).fill(NaN) })), /patworks:report:NoResponse/],
    ["a response that is not there", () => run(test, { response: "nothing" }), /patworks:report:NoResponse.*it has "Protein"/],
    ["a model of another response", () => evidence(fit, moist), /RESPONSE_MISMATCH patworks:plot:ResponseMismatch/],
    ["a column that is not there", () => run(test, { groupColumn: "NoSuchColumn" }), /NO_COLUMN patworks:report:GroupColumn/],
    ["another object for the cross-validation", () => run(test, { crossValidation: { other: 1 } }), /patworks:report:CrossValidation/],
    ["one that is still running", () => run(test, { crossValidation: engine.crossValidate(template, cal, { folds: 4 }) }), /patworks:report:CrossValidation.*write await/],
    ["a cross-validation of fewer samples", () => run(test, { crossValidation: shortCV }), /patworks:report:CrossValidation.*20 predictions for 24/],
    ["one of the samples in another order", () => run(test, { crossValidation: otherCV }), /patworks:report:CrossValidation.*its sample 1 is S24, that of cal S1/],
    ["one of another response", () => run(test, { crossValidation: { ...shortCV, predictions: { ids: cal.ids, values: cal.y, responseName: "Moisture" } } }), /patworks:plot:ResponseMismatch/],
    ["a confirmation that does not say whether results were shown", () => run(test, { confirmation: { blind: true } }), /INVALID_OPTION.*testResultsShown/],
    ["true as confirmation", () => run(test, { confirmation: true }), /INVALID_OPTION.*confirmation/],
    ["an option that is none", () => run(test, { crossvalidation: beerCV }), /INVALID_OPTION/],
  ]) {
    const answer = await refusal(call);
    check(`${what}: refused`, words.test(answer), answer);
  }
}

console.log("\nResults of the test set that are held back\n");
/** The rows of two datasets as one, without groups and other columns. */
const joinedSets = (a, b) => new Dataset({ ...a, samples: null, groups: null, groupName: null, classes: a.classes && b.classes ? [...a.classes, ...b.classes] : null, X: Float64Array.of(...a.X, ...b.X), y: Float64Array.of(...a.y, ...b.y), ids: [...a.ids, ...b.ids], roles: [...a.roles, ...b.roles].map(() => "calibration"), sourceRows: range(0, a.rows + b.rows) });
const hidden = { confirmation: { blind: true, testResultsShown: false, exposures: [{ at: "2026-12-26T10:00:00.000Z", how: "script run while blind", model: "PLS, 2 LV" }] } };
const shownNow = { confirmation: { ...hidden.confirmation, testResultsShown: true } };
/** Two test sets with one spectrum per sample and different results: references, classes, which group of cal it shares and the names and number of the others, other columns. */
const twins = ["A", "Z"].map((sign, k) => {
  const bare = made(12, { name: "Test lot" }, 28);
  const y = bare.y.map((v, i) => (k ? 7654.321 + i ** 2 : v));
  const groups = range(0, 12).map((i) => (i < 2 ? ["B1", "B2"][k] : k ? `fails 7654.321 ${i % 4}` : `new ${i % 3}`));
  return new Dataset({ ...bare, y, classes: groups.map((_, i) => `${sign}${(i * (k + 1)) % 3}`), className: "Quality", groups, groupName: "Batch", source: { file: `${sign}.csv` } }).withSamples([{ name: "Assay", values: Array.from(y, (v) => v / 2) }, { name: "Remark", values: groups.map((g) => `${sign} ${g}`) }]);
});
/** What a held-back evidence, by `run`, tells of the results: nothing, if it is empty. */
async function leaks(run) {
  const found = [];
  for (const [what, options] of [["", {}], [" with a cross-validation", { crossValidation: batchCV }], [" by another column", { groupColumn: "Batch" }]]) {
    const texts = [];
    for (const twin of twins) texts.push(asText(await run(batchFit, batchCal, twin, { ...options, ...hidden })));
    if (texts[0] !== texts[1]) found.push(`the two differ${what}`);
    if (/\b(7654|3827)\.|"RMSEP"|fails|new \d|Remark|Quality|\.csv/.test(texts[1])) found.push(`a result is in it${what}`);
  }
  return found;
}
{
  const e = await evidence(batchFit, batchCal, twins[1], hidden);
  const found = await leaks(evidence);
  check("two test sets that differ only in references, classes, names of groups and other columns give the same evidence, letter for letter", !found.length, found.join("; "));
  check("... and not once the results are shown", asText(await evidence(batchFit, batchCal, twins[0], shownNow)) !== asText(await evidence(batchFit, batchCal, twins[1], shownNow)) && rowOf(await evidence(batchFit, batchCal, twins[1], shownNow), "RMSEP").rmse > 1000);
  check("it says so, and gives predictions, T² and Q as of any new sample", e.heldBack && said(e, "test results") === "Held back: the test references were not used for this report." && e.notShown.some(({ item, expected }) => /RMSEP/.test(item) && expected) && e.samples.filter((row) => row.set === "test").every((row) => Number.isNaN(row.reference) && Number.isFinite(row.predicted) && Number.isFinite(row.t2)) && /of 12 test samples/.test(said(e, "test samples outside")));
  check("of the groups of the test set it says how many are in the calibration set, and names none", said(e, "test groups").startsWith("1 group of the test set also occurs in the calibration set (they are not named while the test results are held back)") && e.groups.test === null && e.groups.table.every((row) => !("test" in row)), said(e, "test groups"));
  const [open, blind] = [await evidence(batchFit, batchCal, twins[0]), await evidence(batchFit, batchCal, twins[0], hidden)];
  const tests = (e) => asText(e.samples.filter((row) => row.set === "test").map(({ id, predicted, t2, q, outside }) => [id, predicted, t2, q, outside]));
  check("the predictions are those that are shown later", tests(open) === tests(blind) && asText(open.metrics[0]) === asText(blind.metrics[0]));
  const both = await template.fit(batches);
  check("once they are shown, a model that was fitted on test samples is flagged", flags(await evidence(both, batchCal, batchTest)).includes("test samples in the fit"));
  check("the log goes with it, held back or not; without one there is none", e.exposures.length === 1 && (await evidence(batchFit, batchCal, twins[0], shownNow)).exposures[0].how === "script run while blind" && open.exposures === null && (await evidence(batchFit, batchCal, twins[0], { confirmation: false })).exposures === null);
  const scans = [0, 1].map((k) => new Dataset({ ...twins[k], groups: null }).withSamples([{ name: "SampleID", values: range(0, 12).map((i) => (i ? `${k ? "high" : "low"} ${i % (4 + k)}` : `P${1 + k}`)) }]));
  const repeats = made(28).withSamples([{ name: "SampleID", values: range(0, 28).map((i) => `P${1 + (i >> 1)}`) }]);
  const fitted = await template.fit(repeats);
  const texts = await Promise.all(scans.map((test) => evidence(fitted, repeats, test, hidden)));
  check("sample IDs that both sets have are flagged and not named", asText(texts[0]) === asText(texts[1]) && /^1 sample ID occurs in both/.test(said(texts[0], "test groups")) && !/P1\)/.test(said(texts[0], "test groups")), said(texts[0], "test groups"));
  // A model that reads the groups of what it predicts gets them.
  const centred = pipeline(engine.groupCenterStep(), pls({ components: 2 }));
  const grouped = batchCal.withGroups("Batch");
  const perBatch = await refusal(() => centred.fit(grouped));
  if (perBatch === "no error") {
    const model = await centred.fit(grouped);
    const inKnown = new Dataset({ ...twins[1], groups: Array(12).fill("B1") });
    check("a step that reads the groups still has them, and predicts the same", tests(await evidence(model, grouped, inKnown, hidden)) === tests(await evidence(model, grouped, inKnown)));
  } else check("a step that reads the groups can be tried", false, perBatch);
  const joined = new Dataset({ ...batchCal, samples: null, X: Float64Array.of(...batchCal.X, ...twins[1].X), y: Float64Array.of(...batchCal.y, ...twins[1].y), ids: [...batchCal.ids, ...twins[1].ids.map((id) => `again ${id}`)], roles: Array(40).fill("calibration"), sourceRows: range(0, 40) });
  for (const [what, cal, words, model = batchFit] of [
    ["the test samples among those of the calibration", joined, /cal holds the spectra of 12 test samples .* held back/],
    ["a model that was fitted on test samples too", batchCal, /The model was fitted on 12 rows with the IDs of test samples \(S29, .*held back/, await template.fit(new Dataset({ ...joined, ids: [...batchCal.ids, ...twins[1].ids] }))],
    ["rows with the role test in cal", new Dataset({ ...batchCal, roles: batchCal.roles.map((role, i) => (i > 20 ? "test" : role)) }), /cal holds 7 rows with the role "test".* held back/],
    ["a model that was corrected on test samples", batchCal, /The model was fitted on 12 rows with the IDs of test samples \(S29, .*held back/, (await engine.correctBias(batchFit, twins[1], {})).model],
    ["an ensemble with a member that was fitted on them", batchCal, /fitted on 12 rows with the IDs of test samples .*held back/, await engine.predictionEnsemble([template, pipeline(pls({ components: 1 }))]).fit(new Dataset({ ...joined, ids: [...batchCal.ids, ...twins[1].ids] }))],
  ]) {
    const answer = await refusal(() => evidence(model, cal, twins[1], hidden));
    check(`${what}: refused, and no value named`, words.test(answer) && !/7654/.test(answer), answer);
  }
}

{
  // Two files that are both numbered from 1: the ids do not tell which of the two a model has learnt from.
  const number = (d) => new Dataset({ ...d, samples: null, ids: d.ids.map((_, i) => String(i + 1)) });
  const [cal, test] = [number(batchCal), number(twins[1])];
  const fit = await template.fit(cal);
  const quiet = await evidence(fit, cal, test, hidden);
  check("cal and test numbered alike: a model of cal is of cal, and held back as ever", quiet.heldBack && !said(quiet, "test samples in the fit"));
  const half = Object.assign(Object.create(Object.getPrototypeOf(fit)), fit);
  for (const [what, model] of [
    ["corrected on the test samples", (await engine.correctBias(fit, test)).model],
    ["corrected by predictions of them", (await engine.correctBias(fit, test, { input: "predictions", predictions: await fit.predict(test) })).model],
    ["fitted on them", await template.fit(test)],
    ["an ensemble on them", await engine.predictionEnsemble([template, pipeline(pls({ components: 1 }))]).fit(test)],
  ]) {
    const answer = await refusal(() => evidence(model, cal, test, hidden));
    check(`... one ${what} is refused, though its ids are those of cal`, /The model was fitted on 12 rows with the IDs of test samples .*held back/.test(answer) && !/7654/.test(answer), answer);
    check("... ... and flagged once they are shown", flags(await evidence(model, cal, test)).includes("test samples in the fit"));
  }
  check("... one corrected on calibration samples is not", !said(await evidence((await engine.correctBias(fit, cal.take(range(0, 10)))).model, cal, test, hidden), "test samples in the fit"));
  check("... and of one that keeps its ids alone the report says that it cannot tell", /^The calibration set and the test set share 12 IDs .*cannot tell which/.test(said(await evidence(half, cal, test, hidden), "test samples in the fit")));

  // A row of cal that differs from the row of the fit is not for that a test sample.
  const holed = new Dataset({ ...cal, X: cal.X.map((v, k) => (k === 65 || k === 700 ? NaN : v)) });
  const filling = await pipeline(pls({ components: 2, missingX: "em" })).fit(holed);
  const [later, laterShown] = [await evidence(filling, cal, test, hidden), await evidence(filling, cal, test)];
  check("... a gap of cal that was filled after the fit: not the rows of the fit, and no test sample; also while held back", [later, laterShown].every((e) => /^These are not the rows the model was fitted on/.test(said(e, "rows of the fit")) && !said(e, "test samples in the fit")) && later.heldBack, sentences(laterShown));
  const treated = new Dataset({ ...cal, X: cal.X.map((v, k) => (k < 120 ? v * 1.5 : v)) });
  const changed = await template.fit(treated);
  const asked = said(await evidence(changed, cal, test), "test samples in the fit");
  check("... rows of another treatment: that nothing tells which they are is said, and not that they are test samples", asked === "The model was fitted on 2 rows with the IDs of test samples (1, 2) and with spectra that neither set has: the report cannot tell whether those are other samples with these IDs, or the same ones with a changed spectrum.", asked);
  const toldSo = await refusal(() => evidence(changed, cal, test, hidden));
  check("... ... and refused while held back, with what to do", /cannot tell whether those are test samples, and the results of the test set are held back: give cal as the model was fitted on it/.test(toldSo) && !/7654/.test(toldSo), toldSo);
  const patched = new Dataset({ ...test, X: test.X.map((v, k) => (k === 65 ? NaN : v)) });
  const onPatched = await pipeline(pls({ components: 2, missingX: "em" })).fit(patched);
  check("... a test sample whose gap was filled after the fit is one still", /^The model was fitted on 12 rows with the IDs of test samples/.test(said(await evidence(onPatched, cal, test), "test samples in the fit")) && /held back/.test(await refusal(() => evidence(onPatched, cal, test, hidden))));

  // With few variables equal values can be chance, but not under one ID.
  const narrow = (d) => d.window(d.axis[20], d.axis[29]);
  const [few, fewTest] = [narrow(batchCal), narrow(twins[1])];
  const leaky = joinedSets(few, fewTest.take([0, 1, 2, 3]));
  const plain = pipeline(pls({ components: 2 }));
  const model = await plain.fit(leaky);
  const answer = await refusal(() => evidence(model, leaky, fewTest, hidden));
  check("10 variables, 4 of 12 test samples in cal under their own IDs: refused while held back", fewTest.cols === 10 && /cal holds the spectra of 4 test samples \(S29, S30, S31, S32\).*held back/.test(answer) && !/7654/.test(answer), answer);
  check("... and flagged once shown", flags(await evidence(model, leaky, fewTest)).includes("test samples in calibration"));
}

{
  const labels = range(0, 28).map((i) => (i % 7 ? `B${i % 4}` : ""));
  for (const [column, words] of [["Batch", /, once every row has a label in Batch \(4 have none\)\.$/], ["SampleID", /, once every row has a label in SampleID \(4 have none\)\.$/]]) {
    const cal = made(28).withSamples([{ name: column, values: labels }]);
    const folds = said(await evidence(await template.fit(cal), cal, null, { crossValidation: await engine.crossValidate(template, cal, { folds: 5 }) }), "folds");
    check(`divided groups by ${column}, some rows without a label: the advice says that they need one first`, words.test(folds) && /MISSING_LABEL/.test(await refusal(async () => cal.withGroups(column))), folds);
  }
}

// ---- several responses

console.log("\nThe report of one of several responses\n");
{
  /** made() with a second and a third response, which are other numbers. */
  const several = (n, from, names = ["Protein", "Moisture", "Ash"], units = ["g/100 g", "%", "%"]) => {
    const { y, responseName, responseUnit, ...rest } = { ...made(n, {}, from) };
    return new Dataset({ ...rest, Y: Float64Array.from({ length: n * names.length }, (_, k) => [y[Math.floor(k / names.length)], 60 - 2 * y[Math.floor(k / names.length)] + Math.sin(k), 3 + Math.cos(2.7 * k)][k % names.length]), responseNames: names, responseUnits: units });
  };
  const [cal, test] = [several(24, 0), several(12, 24)];
  const fit = await template.fit(cal);
  const cv = await engine.crossValidate(template, cal, { folds: 4 });
  const moist = await evidence(fit, cal, test, { response: "moisture", crossValidation: cv });
  const alone = async (metric, d, p) => apart(rowOf(moist, metric), { rmse: (await engine.evaluate(d.response("Moisture"), p.response("Moisture"))).rmse, bias: (await engine.evaluate(d.response("Moisture"), p.response("Moisture"))).bias }) < 1e-12;
  check("PATworks' case twoResponses, with three: the one asked for, by its name in any case, of the model, the test set and the cross-validation", moist.response.name === "Moisture" && moist.response.unit === "%" && moist.response.together === 3 && (await alone("RMSEP", test, await fit.predict(test))) && (await alone("RMSECV", cal, cv.predictions)) && !flags(moist).includes("rows of the fit"), asText(moist.metrics));
  check("by its place, and the first when none is asked for, as in PATworks", asText(await evidence(fit, cal, test, { response: 1, crossValidation: cv })) === asText(moist) && (await evidence(fit, cal, test)).response.name === "Protein");
  const swapped = test.response(["Ash", "Moisture", "Protein"]);
  check("the responses of the test set are found by name (testResponsesAreMatchedByName)", asText((await evidence(fit, cal, swapped, { response: "Moisture", crossValidation: cv })).metrics) === asText(moist.metrics));
  const [cooks, ofFit] = [moist.diagnostics.cooks, (await fit.cooksDistance(cal)).perResponse[1]];
  check("Cook's distance is that of the response asked for, and the loadings are those of the model", cooks.limit === ofFit.criticalValue && cooks.rows.length === 24 && cooks.rows.every((row) => ofFit.rows.some((one) => one.id === row.SampleID && one.cooksDistance === row.CooksDistance)) && !moist.notShown.some(({ item }) => /^(Cook|Loadings)/.test(item)), asText([cooks, moist.notShown]));
  const partial = await evidence(fit, cal.response("Moisture"), null, { response: "Moisture" });
  check("... which needs the references of all: without them the reason, as expected", partial.notShown.some(({ item, reason, expected }) => /^Cook/.test(item) && /needs the references of all that the model predicts/.test(reason) && expected) && !partial.warnings.length, asText(partial.notShown));
  const lacks = await evidence(fit, cal, test.response("Moisture"));
  check("a test set without it is predicted, not scored, and why is said (aMissingTestResponseIsExplained)", !rowOf(lacks, "RMSEP") && said(lacks, "test results") === 'RMSEP and the test-set checks are not reported: the test set has no response named "Protein" (it has Moisture).', said(lacks, "test results"));
  const nameless = [several(24, 0, ["y1", "y2", "y3"]), several(12, 24, ["a", "b", "c"])];
  const byPlace = await evidence(await template.fit(nameless[0]), ...nameless, { response: 1 });
  check("responses that nobody named are matched by their place, if there are as many", byPlace.response.name === "Response 2" && rowOf(byPlace, "RMSEP").rmse === rowOf(moist, "RMSEP").rmse && /have no names and the test set has 2 responses \(a, b\) against 3, so they cannot be matched/.test(said(await evidence(await template.fit(nameless[0]), nameless[0], nameless[1].response(["a", "b"])), "test results")));
  const single = await template.fit(cal.response("Moisture"));
  check("a model of one response, on data with three", rowOf(await evidence(single, cal, test, { response: "Moisture" }), "RMSEP").n === 12);
  const repeated = await engine.crossValidate(template, cal, { splits: await engine.makeSplits(24, { method: "kfold", numFolds: 4, numRepeats: 2 }) });
  const pooled = await evidence(fit, cal, null, { response: "Moisture", crossValidation: repeated });
  const pairs = repeated.pooledSampleIndices.map((row, k) => (repeated.pooledPredictions.values[3 * k + 1] - cal.Y[3 * row + 1]) ** 2);
  check("pooled predictions of several responses", apart(rowOf(pooled, "RMSECV"), { rmse: Math.sqrt(pairs.reduce((a, b) => a + b) / pairs.length) }) < 1e-12);
  for (const [what, run, words] of [
    ["a model of another response, with the option for the one it has (reportRefusesAModelOfAnotherResponse)", () => evidence(single, cal, null), /patworks:plot:ResponseMismatch.*predicts "Moisture".*response: "Moisture"/],
    ["a place that is not there", () => evidence(fit, cal, null, { response: 3 }), /patworks:report:NoResponse.*from 0 to 2/],
    ["a name that is not there", () => evidence(fit, cal, null, { response: "Fat" }), /patworks:report:NoResponse.*it has "Protein", "Moisture", "Ash"/],
    ["a cross-validation without it", async () => evidence(fit, cal, null, { crossValidation: await engine.crossValidate(template, cal.response("Ash"), { folds: 4 }) }), /patworks:plot:ResponseMismatch.*The cross-validation predicts "Ash"/],
  ]) {
    const answer = await refusal(run);
    check(`${what}: refused`, words.test(answer), answer);
  }
  // Two names that differ in capitals alone are two responses.
  {
    const twins = [several(24, 0, ["CO", "Co"], ["", ""]), several(12, 24, ["Co", "CO"], ["", ""])];
    const ofBoth = await template.fit(twins[0]);
    const turned = twins[1].response(["CO", "Co"]);
    for (const response of ["CO", "Co"]) {
      const e = await evidence(ofBoth, ...twins, { response, crossValidation: await engine.crossValidate(template, twins[0], { folds: 4 }) });
      const wanted = (await engine.evaluate(turned.response(response), (await ofBoth.predict(turned)).response(response))).rmse;
      check(`CO and Co: the report of ${response} is of that one, in the model, the test set and the cross-validation`, e.response.name === response && Math.abs(rowOf(e, "RMSEP").rmse - wanted) < 1e-12 && rowOf(e, "RMSECV").n === 24, asText(e.metrics));
    }
    const ofCo = await template.fit(twins[0].response("Co"));
    check("... a name that could be either is refused", /patworks:report:NoResponse.*no response "co" \(it has "CO", "Co"\)/.test(await refusal(() => evidence(ofBoth, twins[0], null, { response: "co" }))));
    check("... and a model of Co for a report of CO", /ResponseMismatch.*predicts "Co", and the reference values of cal are "CO"\. .*response: "Co"/.test(await refusal(() => evidence(ofCo, twins[0], null, { response: "CO" }))));
    check("... a test set of Co alone has none of CO", !rowOf(await evidence(ofBoth, twins[0], twins[1].response("Co"), { response: "CO" }), "RMSEP"));
  }
  // A search of another response is shown, and that it is of another is said.
  {
    const path = (d, how = {}) => engine.gridSearch(({ k }) => pipeline(snv(), pls({ components: k })), { k: [1, 2] }, d, { folds: 4, ...how });
    const of = async (search, response) => (await engine.report.calibration(fit, cal, null, { search, response })).checks.filter(({ rule }) => rule === "response of the search");
    const [other] = await of(await path(cal.response("Ash")), "Protein");
    check("a search of another response is flagged", other?.flagged && other.sentence === 'The search is of "Ash", and this report of "Protein": what it chose, it chose for another response. Run it again with cal.response("Protein").', asText(other));
    check("... one that kept no model too, and a screen", (await of(await path(cal.response("Ash"), { refit: false }), "Protein")).length === 1 && (await of(await engine.screenPLS({ a: [null] }, [1, 2], cal.response("Ash"), { folds: 4 }), "Protein")).length === 1);
    check("... one of this response or of all is not", !(await of(await path(cal.response("Ash")), "Ash")).length && !(await of(await path(cal), "Ash")).length);
  }
  // Names that nobody gave ("y1", "y2") are names as soon as both sides have one of them.
  const [plain, plainTest] = [several(24, 0, ["y1", "y2"], ["", ""]), several(12, 24, ["y1", "y2"], ["", ""])];
  const second = await template.fit(plain.response(1));
  const ofSecond = await engine.crossValidate(template, plain.response(1), { folds: 4 });
  for (const [what, run, words] of [
    ["a model of y2 alone, for y1", () => evidence(second, plain, null), /patworks:plot:ResponseMismatch.*The model predicts "y2", and the reference values of cal are "y1"\. For a report of the other one: response: "y2"/],
    ["a cross-validation of y2 alone, beside a model of both", async () => evidence(await template.fit(plain), plain, null, { crossValidation: ofSecond }), /patworks:plot:ResponseMismatch.*The cross-validation predicts "y2"/],
    ["a model of one response without a name, for one of two", async () => evidence(await template.fit(new Dataset({ ...plain.response(1), responseName: "y", responseNames: undefined, Y: undefined })), plain, null), /patworks:plot:ResponseMismatch.*cal\.response\("y1"\)/],
  ]) {
    const answer = await refusal(run);
    check(`${what}: refused`, words.test(answer), answer);
  }
  const right = await evidence(second, plain, plainTest, { response: 1, crossValidation: ofSecond });
  const turnedTest = new Dataset({ ...plainTest.response([1, 0]), responseNames: ["y2", "y3"] });
  check("... and for y2 it is made, with its own errors; a test set of y2 and y3 is not scored for y1", rowOf(right, "RMSEP").n === 12 && Math.abs(rowOf(right, "RMSECV").rmse - ofSecond.rmse) < 1e-12 && said(await evidence(await template.fit(plain), plain, turnedTest), "test results").endsWith('the test set has no response named "y1" (it has y2, y3).'), said(await evidence(await template.fit(plain), plain, turnedTest), "test results"));
  const gappy = new Dataset({ ...cal, y: undefined, Y: cal.Y.map((v, k) => (k === 5 || k === 3 * 9 + 2 || k === 3 * 12 ? NaN : v)) });
  const partly = await evidence(await pipeline(snv(), pls({ components: 2, missingY: "omit" })).fit(gappy), gappy, null);
  check("rows that lack another response are left out of the fit and counted in RMSEC, which is said", rowOf(partly, "RMSEC").n === 23 && /^The model left out 3 rows without a reference value of every response .* 2 of them have a value of this response \(S2, S10\): RMSEC and what goes with it count them, though the model was not fitted on them\.$/.test(said(partly, "rows without a reference")), said(partly, "rows without a reference"));
  const other = new Dataset({ ...Object.fromEntries(Object.entries(test).filter(([key]) => !/^response|^Y$/.test(key))), Y: test.Y.map((v, i) => 7654.321 + i), responseNames: ["Protein", "Moisture", "fails 7654.321"], responseUnits: ["a", "b", "c"] });
  const blind = await Promise.all([test, other].map((d) => evidence(fit, cal, d, { response: "Moisture", crossValidation: cv, ...hidden })));
  check("held back: every response of the test set, its names and units too", asText(blind[0]) === asText(blind[1]) && !/7654\.3|fails/.test(asText(blind[1])) && !rowOf(blind[0], "RMSEP") && blind[0].samples.at(-1).predicted === moist.samples.at(-1).predicted);
  // A bootstrap of all three: the report shows the intervals of its own response.
  const boot = await engine.bootstrapPLS(template, cal, { numBootstraps: 50 });
  const uncertain = (options, model = fit) => evidence(model, cal, null, { sections: ["uncertainty"], ...options });
  const wrong = [];
  for (const [k, response] of cal.responseNames.entries()) {
    const { uncertainty, checks } = await uncertain({ response, bootstrap: boot });
    for (const [band, block, holds] of [[uncertainty.bands[0], boot.vip, (row) => row.Lower > 1], [uncertainty.bands[1], boot.regressionCoefficients, (row) => row.Lower > 0 || row.Upper < 0]]) {
      const named = { Estimate: "original", Lower: "lower", Upper: "upper", SimultaneousLower: "simultaneousLower", SimultaneousUpper: "simultaneousUpper" };
      if (band.rows.length !== block.original.rows || band.quantity !== (block === boot.vip ? `VIP for ${response} alone` : `Regression coefficient for ${response}`) || !band.rows.every((row, j) => Object.entries(named).every(([column, key]) => Object.is(row[column], block[key].values[3 * j + k])) && row.Significant === holds(row))) wrong.push(band.quantity);
    }
    if (Object.fromEntries(uncertainty.facts)["Out-of-bag RMSE"] !== boot.oobPrediction.rmsePerResponse[k]) wrong.push(`RMSE of ${response}`);
    if (uncertainty.same !== true || checks.some(({ rule }) => rule === "model of the bootstrap")) wrong.push(`${response}: another model`);
  }
  check("a bootstrap of three responses: intervals, what is significant and the RMSE of the one that the report is of, and it is of this model", !wrong.length, wrong.join("; "));
  const vipAlone = await engine.bootstrapPLS(template, cal, { numBootstraps: 50, quantities: ["vip"] });
  const other3 = said(await uncertain({ response: "Moisture", bootstrap: vipAlone }, await template.fit(cal.response("Moisture"))), "model of the bootstrap");
  const other1 = said(await uncertain({ response: "Moisture", bootstrap: await engine.bootstrapPLS(template, cal.response("Moisture"), { numBootstraps: 50, quantities: ["vip"] }) }), "model of the bootstrap");
  check("... of three beside a model of one, or of one beside a model of three: another model, without coefficients too", /of a model of 3 responses, and this one is of 1,/.test(other3) && /of a model of 1 response, and this one is of 3,/.test(other1), `${other3} | ${other1}`);
  const sharing = new Dataset({ ...test, ids: cal.ids.slice(0, test.rows) });
  const hiddenOne = await refusal(async () => evidence(fit, cal, sharing, { response: "Moisture", sections: ["uncertainty"], bootstrap: await engine.bootstrapPLS(template, cal.response("Moisture"), { numBootstraps: 50, quantities: ["vip"] }), ...hidden }));
  check("... while results are held back such a one is refused for its number of responses", /results of the test set are held back: it is of a model of 1 response, and this one is of 3\. Give one of the same pipeline/.test(hiddenOne), hiddenOne);
  const elsewhere = await refusal(async () => uncertain({ response: "Moisture", bootstrap: await engine.bootstrapPLS(template, cal.response(["Protein", "Ash"]), { numBootstraps: 50 }) }));
  check("... without the response of the report: refused", /patworks:report:Bootstrap.*no response "Moisture" \(it has Protein, Ash\)/.test(elsewhere), elsewhere);
  const page = await engine.report.calibration(fit, cal, test, { response: "Moisture", bootstrap: boot });
  check("its interpretation has the VIP of the three, and says so", sectionOf(page.html, "Interpretation").includes("The VIP is of the 3 responses that the model predicts together, not of Moisture alone.") && sectionOf(page.html, "Interpretation").includes("ariable importance (VIP of the 3 responses together)"));
  check("... and so do the captions of the two VIPs, which are different numbers", ["Regions with a VIP of the 3 responses together above 1"].every((text) => sectionOf(page.html, "Interpretation").includes(text)) && ["Regions whose VIP for Moisture alone stays above 1", "VIP for Moisture alone with 95 % bootstrap intervals"].every((text) => sectionOf(page.html, "Uncertainty").includes(text)));
  check("the page says that the model predicts three, and which it is of", page.html.includes("<h1>Calibration report: Moisture</h1>") && sectionOf(page.html, "Summary").includes("Moisture (%); the model predicts 3 responses together, and this report is of this one"));
}

// ---- the page

console.log("\nThe report of a calibration\n");
/** The page and the files without the time they were made. */
const timeless = (report) => JSON.stringify({ ...report, html: "" }).concat(report.html).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g, "then");
const shownText = (v, digits = 4) => (Number.isInteger(v) ? String(v) : Number(v.toPrecision(digits)));
/** A tile of the Summary, a cell of a table under a caption: by the labels on the page. */
const tileOf = (html, label) => blockOf(html, "Model performance")?.rows.find(([name]) => name === label)?.[1];
const LABELS = { rmse: "RMSE", sep: "SEP", bias: "Bias", r2: "R2", slope: "Slope", syx: "Syx", slopeSE: "SlopeSE", rpd: "RPD" };
/** What on the page of beer is not as NumPy has it. */
function pageFaults({ html, files }) {
  const faults = [];
  const same = (what, text, wanted) => text !== undefined && Number(text) === shownText(wanted) * 1 || faults.push(`${what}: ${text}, not ${shownText(wanted)}`);
  const unit = " (% Plato)";
  for (const [metric, set] of [["RMSEC", "calibration"], ["RMSECV", "crossValidation"], ["RMSEP", "test"]]) {
    same(metric, tileOf(html, metric + unit), reference[set].rmse);
    same(`RPD of ${metric}`, tileOf(html, `${metric.replace("RMSE", "RPD")} (SD/RMSE)`), reference[set].rpd);
  }
  for (const [label, key] of [["SEP" + unit, "sep"], ["Bias" + unit, "bias"], ["Slope", "slope"], ["Syx" + unit, "syx"], ["R²", "r2"]]) same(label, tileOf(html, label), reference.test[key]);
  const table = blockOf(html, "Prediction metrics per set");
  const csv = csvRows(Object.entries(files).find(([name, text]) => name.endsWith(".csv") && text.startsWith("Set,Metric"))?.[1] ?? "");
  for (const [set, own] of [["calibration", "calibration"], ["cross-validation", "crossValidation"], ["test", "test"]]) {
    const [row, exact] = [table.rows, csv.rows].map((rows) => rows.find(([name]) => name === set) ?? []);
    for (const [key, label] of Object.entries(LABELS)) {
      const wanted = key === "bias" && set === "calibration" ? 0 : reference[own][key];
      same(`${label} of ${set}`, row[table.names.indexOf(label)], wanted);
      if (!(Math.abs(Number(exact[csv.names.indexOf(label)]) - wanted) <= 1e-9 * Math.max(1e-3, Math.abs(wanted)))) faults.push(`${label} of ${set} in the file`);
    }
  }
  const samples = csvRows(Object.entries(files).find(([name, text]) => name.endsWith(".csv") && text.startsWith("SampleID,Set"))?.[1] ?? "");
  const at = (name) => samples.names.indexOf(name);
  for (const [set, data] of [["calibration", beerCal], ["test", beerTest]]) {
    const rows = samples.rows.filter((row) => row[at("Set")] === set);
    data.ids.forEach((id, i) => {
      const [row, wanted] = [rows[i], reference.samples[set]];
      const near = (name, v) => Math.abs(Number(row?.[at(name)]) - v) <= 1e-8 * Math.max(1e-3, Math.abs(v)) || faults.push(`${name} of ${id}`);
      if (row?.[at("SampleID")] !== id) return void faults.push(`the row of ${id}`);
      near("Reference", data.y[i]), near("Predicted", wanted.predicted[i]), near("Error", wanted.predicted[i] - data.y[i]), near("T2", wanted.t2[i]), near("Q", wanted.q[i]);
      if (row[at("Outside")] !== String(Number(wanted.outside[i]))) faults.push(`Outside of ${id}`);
    });
  }
  const ranges = blockOf(html, "Samples, response and axis range");
  for (const set of ["calibration", "test"]) reference.ranges[set].forEach((v, k) => same(`range of ${set}`, ranges.rows.find(([name]) => name === set)?.[2 + k], v));
  return faults;
}
/** What a page says that no page should: a value that was not turned into words, an item that failed. */
const unclean = ({ html, warnings, notShown }) => [...(/\b(?:NaN|undefined|null)\b|\[object/.exec(seen(html.split("</head>")[1])) ?? []), ...warnings, ...notShown.filter(({ expected }) => !expected).map(({ item }) => item), ...reaches(html)];
const beerOptions = { crossValidation: beerCV, author: "QC lab", notes: "Synthetic **note**." };
const beerPage = await engine.report.calibration(beerFit, beerCal, beerTest, beerOptions);
{
  const { html, files } = beerPage;
  const faults = pageFaults(beerPage);
  check("beer: every error, its RPD, SEP, bias, slope, Syx and R² on the page, under its label, and in the files every sample with T² and Q: NumPy's numbers", !faults.length, faults.slice(0, 5).join("; "));
  const titles = JSON.parse(files["report.json"]).Sections.filter(({ Level }) => Level === 1).map(({ Title }) => Title);
  check("the sections in PATworks' order, each with how to read it, and the note (calibrationReportMatchesItsEvidence)", titles.join() === "Summary,Data,Pipeline,Preprocessing,Performance,Diagnostics,Interpretation,Provenance" && times(html, "How to read") === 8 && sectionOf(html, "Summary").includes("Not included: Model selection (give search, a result of plsPathSearch(), gridSearch() or screenPLS()) and Uncertainty (give bootstrap, a result of bootstrapPLS()).") && html.includes("Synthetic <strong>note</strong>.") && html.includes("QC lab") && html.includes("<h1>Calibration report: Original extract</h1>"), titles.join());
  check("it asks for nothing from elsewhere, and has nothing that was not turned into words", !unclean(beerPage).length, unclean(beerPage).join("; "));
  check("every check of the evidence is on the page, with its flag, and in checks", beerPage.checks.length > 5 && asText(beerPage.checks) === asText(beerEvidence.checks) && beerPage.checks.every(({ flagged, sentence }) => seen(html).includes(sentence) && html.includes("<li><strong>Flag:</strong> The slope of the test") && (!flagged || seen(html).includes(`Flag: ${sentence}`))));
  check("nothing of the PLS report is missing (calibrationReportMatchesItsEvidence)", !beerPage.notShown.length && !html.includes("Not shown (") && !beerPage.heldBack && beerPage.name === "calibration-report.html");
  check("the files are those in the links of the page", beerPage.tables.every((name) => linked(html, name) === files[name]) && Object.keys(files).join() === ["report.html", "report.json", ...beerPage.tables, ...beerPage.figures.flatMap(({ dataFiles }) => dataFiles)].join());
  const json = JSON.parse(files["report.json"]);
  check("report.json has the numbers of the tiles by PATworks' names, and where it comes from", Math.abs(json.Sections[0].Metrics[0].Values.RMSEP - reference.test.rmse) < 1e-9 && json.Sections[0].Metrics[0].Values.NumTest === 20 && json.Provenance.ModelRefitted === false && json.Provenance.DataProvenance.sha256 === beer.source.sha256 && /^[0-9a-f]{12}$/.test(json.Provenance.EngineBuild));
  check("the steps and their settings, also those left at the default", blockOf(html, "Steps of the fitted model").rows.map((row) => row.slice(0, 3).join("|")).join("/") === "1|SNV|ddof: 0/2|PLS|components: 4; center: true; scale: false" && blockOf(html, "Settings of every step").rows.some((row) => row.join() === "2,PLS,components,4") && sectionOf(html, "Pipeline").includes("926 variables; 926 values"));
  check("without a log it says that it has none", sectionOf(html, "Use of the test set").includes("No log was given; this report cannot say how often these results had been looked at."));
  const before = asText([beerFit, beerCal, beerTest, beerCV]);
  const again = await engine.report.calibration(beerFit, beerCal, beerTest, beerOptions);
  check("made again it is the same but for the time, and the model and the data are left as they were", timeless(again) === timeless(beerPage) && asText([beerFit, beerCal, beerTest, beerCV]) === before);
  const entries = Array.from({ length: 70 }, (_, i) => ({ at: `2026-12-${String(1 + (i % 28)).padStart(2, "0")}T10:00:00.000Z`, how: i % 2 ? "seen without locking" : "script run while blind (a script can read test results)", model: `model number ${i}`, ...(i === 3 ? { imported: "from-a-colleague.json", conflict: true } : {}), key: "secret 99", mac: "secret 98" }));
  const logged = await engine.report.calibration(beerFit, beerCal, beerTest, { confirmation: { testResultsShown: true, exposures: entries } });
  const log = blockOf(logged.html, "Entries of the log (70)");
  check("after the reveal every entry of the log is on the page, with what the log leaves out", log.rows.length === 70 && entries.every((entry, i) => log.rows[i].slice(0, 3).join() === [entry.at, entry.how, entry.model].join()) && log.rows[3][3].startsWith("from-a-colleague.json (differs") && sectionOf(logged.html, "Use of the test set").includes("Scripts run after that are not in it") && !/secret/.test(Object.values(logged.files).join("")) && !logged.heldBack);
  const none = await engine.report.calibration(beerFit, beerCal, beerTest, { confirmation: { testResultsShown: true, exposures: [] } });
  check("an empty log never becomes a claim that nobody looked", sectionOf(none.html, "Use of the test set").includes("The log has no entry.") && !/untouched|never/i.test(sectionOf(none.html, "Use of the test set")));
  const part = await engine.report.calibration(beerFit, beerCal, beerTest, { sections: ["performance", "data"] });
  check("sections: those asked for, in the order of the report", JSON.parse(part.files["report.json"]).Sections.map(({ Title }) => Title).join() === "Data,Performance" && !part.notShown.length);
}
{
  // Model selection, Diagnostics, Interpretation, Uncertainty and the errors per group, against NumPy.
  const { parts } = reference;
  const lots = (d) => d.withSamples([{ name: "Batch", values: d.ids.map((_, i) => `B${i % 4}`) }]);
  const search = await engine.plsPathSearch([[], [snv()]], [1, 2, 3, 4], beerCal, byFive);
  const bootstrap = await engine.bootstrapPLS(beerModel, beerCal, { numBootstraps: 50 });
  const options = { crossValidation: beerCV, search, bootstrap, groupColumn: "Batch" };
  const whole = await engine.report.calibration(beerFit, lots(beerCal), lots(beerTest), options);
  /** The CSV file whose table has this caption, as rows by name of their columns. */
  const fileUnder = ({ html, files }, caption) => {
    const piece = html.split('<p class="pw-caption">').find((part) => seen(part.split("</p>")[0]).startsWith(caption)) ?? "";
    const { names, rows } = csvRows(files[/download="(table-\d+\.csv)"/.exec(piece)?.[1]] ?? "none\n");
    return rows.map((row) => Object.fromEntries(names.map((name, k) => [name, row[k]])));
  };
  const near = (a, b, tolerance = 1e-7) => a !== undefined && a !== "" && Math.abs(Number(a) - b) <= tolerance * Math.max(1e-2, Math.abs(b));
  /** What in the parts of a page of beer is not as NumPy has it. */
  const partFaults = (report) => {
    const faults = [];
    const same = (what, ok) => ok || faults.push(what);
    const variables = fileUnder(report, "Regression vector, variable importance (VIP), loadings");
    const scores = fileUnder(report, "Scores of calibration and test samples");
    // A component has one sign, in its loadings and its scores.
    const signs = [0, 1, 2, 3].map((a) => Math.sign(Number(scores[0]?.[`LV${a + 1}`]) * parts.scores.calibration[0][a]));
    same("the number of variables", variables.length === 926 && scores.length === 60);
    parts.variables.forEach((j, k) => {
      const row = variables[j] ?? {};
      same(`variable ${j + 1}`, row.Variable === String(j + 1) && Number(row.Axis) === beerCal.axis[j] && near(row.Coefficient, parts.coefficient[k]) && near(row.VIP, parts.vip[k]) && [0, 1, 2].every((a) => near(row[`LoadingLV${a + 1}`], signs[a] * parts.loadings[k][a])));
    });
    [...parts.scores.calibration.map((row, i) => [beerCal.ids[i], "calibration", row]), ...parts.scores.test.map((row, i) => [beerTest.ids[i], "test", row])].forEach(([id, set, wanted], i) => same(`scores of ${id}`, scores[i]?.SampleID === id && scores[i].Set === set && wanted.every((v, a) => near(scores[i][`LV${a + 1}`], signs[a] * v))));
    same("the explained variance", parts.explained.every((v, a) => blockOf(report.html, "Regression vector").caption.includes(`LV${a + 1} ${Number((100 * v).toPrecision(3))} % of X`)));
    const regions = fileUnder(report, "Regions with a VIP above 1");
    same("the regions of VIP", regions.reduce((sum, row) => sum + Number(row.NumVariables), 0) === parts.above && regions.every((row, k) => Number(row.From) <= Number(row.At) && Number(row.At) <= Number(row.To) && Number(row.HighestVIP) > 1 && (!k || Number(regions[k - 1].To) < Number(row.From))));
    const cook = fileUnder(report, "Cook's distance of the calibration samples");
    same("the order of Cook's distance", cook.length === 40 && cook.every((row, i) => !i || Number(row.CooksDistance) <= Number(cook[i - 1].CooksDistance)));
    beerCal.ids.forEach((id, i) => { const row = cook.find(({ SampleID }) => SampleID === id); same(`Cook's distance of ${id}`, near(row?.CooksDistance, parts.cook[i]) && near(row.Leverage, parts.leverage[i]) && row.AboveLimit === String(Number(parts.cook[i] > 0.1))); });
    const groups = fileUnder(report, "Errors per group (Batch)");
    [["calibration", "calibration"], ["cross-validation", "crossValidation"], ["test", "test"]].forEach(([set, key], s) => parts.groups[key].forEach(([n, rmse, bias], k) => { const row = groups[4 * s + k] ?? {}; same(`errors of B${k} in ${set}`, row.Group === `B${k}` && row.Set === set && Number(row.N) === n && near(row.RMSE, rmse) && near(row.Bias, bias)); }));
    const outside = fileUnder(report, "Samples outside the T² limit");
    const wanted = [["calibration", beerCal], ["test", beerTest]].flatMap(([set, d]) => d.ids.flatMap((id, i) => { const [t2, q] = [reference.samples[set].t2[i] > reference.limits.t2, reference.samples[set].q[i] > reference.limits.q]; return t2 || q ? [[id, set, t2 && q ? "bad leverage" : t2 ? "good leverage" : "orthogonal outlier"].join()] : []; }));
    same("the samples outside the limits", outside.map((row) => [row.SampleID, row.Set, row.Quadrant].join()).join("/") === wanted.join("/"));
    const path = fileUnder(report, "Every candidate of the search");
    const [bestOf, best] = ["raw", "snv"].flatMap((key, c) => parts.path[key].map((v, a) => [[c + 1, a + 1], v])).sort((x, y) => x[1] - y[1])[0];
    ["raw", "snv"].forEach((key, c) => parts.path[key].forEach((v, a) => { const row = path[4 * c + a] ?? {}; same(`candidate ${c + 1} with ${a + 1}`, row.Candidate === String(c + 1) && row.NumComponents === String(a + 1) && near(row.Score, v) && row.IsChosen === String(Number([c + 1, a + 1].join() === bestOf.join()))); }));
    same("the best score", Number(blockOf(report.html, "Search result")?.rows.find(([name]) => name === "BestScore")?.[1]) === shownText(best) * 1);
    return faults;
  };
  const faults = partFaults(whole);
  check("beer: regression vector, VIP, its regions, loadings, scores, Cook's distance, leverage, quarters of the outlier map, errors per group and set, and the error of every candidate of a search: NumPy's numbers, in the files under their names", !faults.length, faults.slice(0, 5).join("; "));
  const titles = JSON.parse(whole.files["report.json"]).Sections.filter(({ Level }) => Level === 1).map(({ Title }) => Title);
  check("with a search and a bootstrap the page has PATworks' sections in its order", titles.join() === "Summary,Data,Pipeline,Preprocessing,Model selection,Performance,Diagnostics,Interpretation,Uncertainty,Provenance" && !unclean(whole).length && !whole.html.includes("Not included"), titles.join());
  const bands = [["VIP with 95 %", bootstrap.vip, (row) => Number(row.Lower) > 1], ["Regression coefficient with 95 %", bootstrap.regressionCoefficients, (row) => Number(row.Lower) > 0 || Number(row.Upper) < 0]].map(([caption, block, holds]) => fileUnder(whole, caption).filter((row, j) => near(row.Estimate, block.original.values[j], 1e-12) && near(row.Lower, block.lower.values[j], 1e-12) && near(row.Upper, block.upper.values[j], 1e-12) && near(row.SimultaneousLower, block.simultaneousLower.values[j], 1e-12) && near(row.SimultaneousUpper, block.simultaneousUpper.values[j], 1e-12) && Number(row.Significant) === Number(holds(row))).length);
  const settings = Object.fromEntries(blockOf(whole.html, "Bootstrap settings").rows);
  check("the bootstrap: every interval of the result, what is significant by PATworks' rule, and its settings", bands.join() === "926,926" && settings.NumValid === "50" && settings.Method === "bca" && settings.Seed === "0" && Number(settings["Out-of-bag RMSE"]) === shownText(bootstrap.oobPrediction.rmse) && JSON.parse(whole.files["report.json"]).Provenance.Seeds.join() === "Bootstrap: seed = 0", bands.join());
  const chosen = sectionOf(whole.html, "Model selection");
  check("what the search chose is said beside the model of the report", chosen.includes("The search chose SNV + PLS (4 components); the model of this report is SNV + PLS (4 components)."), chosen.slice(0, 400));
  check("a search that is given as the cross-validation is shown too", blockOf((await engine.report.calibration(beerFit, beerCal, beerTest, { crossValidation: search })).html, "Every candidate").rows.length === 8);

  // sectionsAskedForByNameSayWhatTheyNeed of ReportRobustnessTest.m.
  const asked = await engine.report.calibration(beerFit, beerCal, null, { sections: ["selection", "uncertainty"] });
  check("sections that are asked for by name say what they need", JSON.parse(asked.files["report.json"]).Sections.map(({ Title }) => Title).join() === "Model selection,Uncertainty" && sectionOf(asked.html, "Model selection").includes("It needs the result of the search: { search }") && sectionOf(asked.html, "Uncertainty").includes("It needs a bootstrap: { bootstrap }"));
  check("... and what is not asked for is not worked out", (await engine.report.calibration(Object.assign(await beerModel.fit(beerCal), { vip: () => { throw new Error("asked"); }, cooksDistance: () => { throw new Error("asked"); } }), beerCal, null, { sections: ["summary"] })).warnings.length === 0);

  // Other searches, by their own results.
  const screen = await engine.screenPLS({ prep: [null, snv()] }, [1, 2, 3], beerCal, byFive);
  const screened = await engine.report.calibration(beerFit, beerCal, null, { search: screen, sections: ["selection"] });
  const models = fileUnder(screened, "Screened models");
  check("a screen: its models from the best on, with the ratio of the errors, the front, the limits and the one it chose", models.length === 6 && models.every((row, k) => { const own = screen.models.find(({ modelId }) => String(modelId) === row.ModelID); return row.Rank === String(k + 1) && near(row.RMSECV, own.rmsecv, 1e-12) && near(row.RMSEC, own.rmsec, 1e-12) && near(row.Ratio, own.rmsecv / own.rmsec, 1e-12) && Number(row.IsPareto) === Number(own.isPareto) && Number(row.IsChosen) === Number(own.modelId === screen.bestModelId); }) && blockOf(screened.html, "Search result").rows.some((row) => row.join() === `BestModelID,${screen.bestModelId}`), JSON.stringify(models[0]));
  const grid = await engine.gridSearch(({ k, Score }) => pipeline(engine.savgol({ window: Score, derivative: 1 }), pls({ components: k })), { k: [1, 39], Score: [7, 11] }, beerCal, { ...byFive, errorAction: "record" });
  const gridPage = await engine.report.calibration(beerFit, beerCal, null, { search: grid, sections: ["selection"] });
  const cells = fileUnder(gridPage, "Every candidate");
  check("a grid: a column per parameter, also of one called Score, and candidates that failed", cells.length === 4 && Object.keys(cells[0]).join() === "Candidate,k,Score_1,Score,Rank,Status,IsChosen" && cells.every((row, i) => Number(row.k) === grid.results[i].parameters.k && Number(row.Score_1) === grid.results[i].parameters.Score) && cells.some(({ Status, Score }) => Status === "failed" && Score === "NaN") && sectionOf(gridPage.html, "Model selection").includes("2 candidates could not be fitted or scored."), JSON.stringify(cells));
  const windows = await engine.intervalPLSSearch(beerCal, { components: [1, 2], width: 300, ...byFive });
  check("an interval search", fileUnder(await engine.report.calibration(beerFit, beerCal, null, { search: windows, sections: ["selection"] }), "Every candidate").length === windows.results.length);
  // (It ranks the combinations of each stage by themselves: each stage has a first.)
  for (const strategy of ["forward", "backward", "exhaustive"]) {
    const joined = await engine.multiIntervalPLSSearch(beerCal, { components: [1, 2, 3], width: 200, strategy, ...byFive });
    const report = await engine.report.calibration(beerFit, beerCal, null, { search: joined, sections: ["selection"] });
    const all = fileUnder(report, "Every candidate");
    const marked = all.filter(({ IsChosen }) => IsChosen === "1");
    const stages = new Set(joined.results.map(({ stage }) => stage)).size;
    check(`a search of combinations of windows, ${strategy}: the one that it chose is marked, and no other; each with its stage`, marked.length === 1 && marked[0].Intervals === joined.selectedIntervals.map((k) => k + 1).join(" ") && Number(marked[0].NumComponents) === joined.bestComponents && near(marked[0].Score, joined.bestScore, 1e-12) && all.every((row, k) => Number(row.Stage) === joined.results[k].stage) && all.filter(({ Rank }) => Rank === "1").length === stages && (strategy === "exhaustive" || stages > 1) && sectionOf(report.html, "Model selection").includes("Rank is within the stage"), JSON.stringify(marked));
  }
  const several = await engine.gridSearch(({ k }) => pipeline(pls({ components: k })), { k: [1, 2] }, new Dataset({ ...Object.fromEntries(Object.entries(beerCal).filter(([key]) => !/^y$|^response/.test(key))), Y: Float64Array.from({ length: 80 }, (_, i) => (i % 2 ? Math.sin(i) : beerCal.y[i >> 1])), responseNames: ["Original extract", "Other"], responseUnits: ["% Plato", ""] }), byFive);
  check("a score over several responses is said to be one", sectionOf((await engine.report.calibration(beerFit, beerCal, null, { search: several, sections: ["selection"] })).html, "Model selection").includes("The score of the search is of 2 responses together, not of Original extract alone."));
  const captionOf = async (search) => blockOf((await engine.report.calibration(beerFit, beerCal, null, { search, sections: ["selection"] })).html, "Every candidate").caption;
  check("... without the unit of the one that the report is of; the score of that one alone has it", (await captionOf(several)).includes("Score = rmse in") && (await captionOf(windows)).includes(`Score = rmse (${beerCal.responseUnit}) in`));

  // Permutation importance, for a model with neither coefficients nor VIP: the engine's own, on PATworks' twelve regions.
  const near3 = await pipeline(snv(), engine.knnRegression({ neighbors: 3 })).fit(beerCal);
  const edges = range(0, 13).map((k) => Math.round((k * 926) / 12));
  const regions = range(0, 12).map((k) => range(edges[k], edges[k + 1]));
  for (const [what, data, given, caption] of [["with a test set: on it", beerTest, {}, "Permutation importance on the test set"], ["its results held back: on the calibration samples", beerCal, { confirmation: { testResultsShown: false } }, "Permutation importance on the calibration set (optimistic"]]) {
    const own = await engine.permutationImportance(near3, data, { variableGroups: regions, numRepeats: 5, seed: 2300 });
    const rows = fileUnder(await engine.report.calibration(near3, beerCal, beerTest, { sections: ["interpretation"], ...given }), caption);
    check(`permutation importance, ${what}`, rows.length === 12 && rows.every((row, k) => near(row.MeanIncreaseOfRMSE, own.meanImportance[k], 1e-12) && near(row.SD, own.standardDeviation[k], 1e-12)) && rows[0].Region === "400–552", JSON.stringify(rows[0]));
  }
  const errors = fileUnder(await engine.report.calibration(near3, beerCal, beerTest, { sections: ["diagnostics"] }), "Largest prediction errors");
  const off = (await near3.predict(beerTest)).values.map((v, i) => v - beerTest.y[i]);
  check("the ten largest errors of the test set, for a model without T² and Q", errors.length === 10 && errors.every((row, k) => row.Set === "test" && near(row.Error, off[beerTest.ids.indexOf(row.SampleID)], 1e-12) && (!k || Math.abs(Number(row.Error)) <= Math.abs(Number(errors[k - 1].Error)))) && near(Math.abs(Number(errors[0].Error)), Math.max(...off.map(Math.abs)), 1e-12));
  const blindErrors = fileUnder(await engine.report.calibration(near3, beerCal, beerTest, { sections: ["diagnostics"], confirmation: { testResultsShown: false } }), "Largest prediction errors");
  check("... of the calibration samples while the test results are held back", blindErrors.length === 10 && blindErrors.every((row) => row.Set === "calibration"));
  const few = await engine.report.calibration(await pipeline(engine.knnRegression({ neighbors: 1 })).fit(beerCal.take([0, 1, 2])), beerCal.take([0, 1, 2]), null, { sections: ["interpretation"] });
  check("too few samples for it: said, as expected", few.notShown.some(({ item, reason, expected }) => item === "Permutation importance" && /needs at least 5 samples/.test(reason) && expected) && !few.warnings.length, JSON.stringify(few.notShown));

  // Computed features have no place on the axis; a gap keeps Cook's distance out.
  const reduced = await engine.report.calibration(await pipeline(engine.pca({ numComponents: 5 }), pls({ components: 2 })).fit(beerCal), beerCal, null, { sections: ["interpretation"] });
  check("a model of computed features: they go by their names, and the leading ones are listed", fileUnder(reduced, "Regression vector").length === 5 && Object.keys(fileUnder(reduced, "Regression vector")[0]).includes("Name") && fileUnder(reduced, "The variables with the highest VIP").length === 5, JSON.stringify(blocksOf(reduced.html).map(({ caption }) => caption)));
  const holes = new Dataset({ ...beerCal, X: beerCal.X.map((v, k) => (k === 1000 ? NaN : v)) });
  const filled = await engine.report.calibration(await pipeline(pls({ components: 2, missingX: "em" })).fit(holes), holes, null, { sections: ["diagnostics"] });
  check("Cook's distance of spectra with a gap: why not, as expected", filled.notShown.some(({ item, reason, expected }) => /^Cook/.test(item) && /missing or infinite spectra/.test(reason) && expected) && !filled.warnings.length, JSON.stringify(filled.notShown));
  const others = await engine.report.calibration(beerFit, beerCal.take(range(0, 30)), null, { sections: ["diagnostics"] });
  check("... and of rows that are not those of the fit", others.notShown.some(({ item, reason, expected }) => /^Cook/.test(item) && /cal does not hold these/.test(reason) && expected));

  // A search or a bootstrap of other rows.
  const fewer = beerCal.take(range(0, 30));
  const shifted = new Dataset({ ...beerCal, X: beerCal.X.map((v, k) => (k < 926 ? v + 0.1 : v)) });
  for (const [what, given, words] of [
    ["a search of fewer rows", { search: await engine.plsPathSearch([[]], [1], fewer, { folds: 5 }) }, /patworks:report:Search.*it has 30, cal has 40/],
    ["one of all samples, the test set too", { search: await engine.plsPathSearch([[]], [1], beer, { folds: 5 }) }, /patworks:report:Search.*it has the sample T1, which cal has not/],
    ["one of other spectra under the same IDs", { search: await engine.plsPathSearch([[]], [1], shifted, { folds: 5 }) }, /patworks:report:Search.*other spectra under the ID C1\./],
    ["one of classifiers", { search: await engine.plsdaPathSearch([[]], [1], engine.datasets.withClasses(beerCal, beerCal.ids.map((_, i) => (i % 2 ? "a" : "b"))), { folds: 5 }) }, /patworks:report:Search.*of classifiers/],
    ["a bootstrap of all samples", { bootstrap: await engine.bootstrapPLS(beerModel, beer, { numBootstraps: 50 }) }, /patworks:report:Bootstrap.*it has the sample T1/],
  ]) {
    const answer = await refusal(() => engine.report.calibration(beerFit, beerCal, beerTest, given));
    check(`${what}: refused`, words.test(answer), answer);
  }
  const another = await engine.report.calibration(beerFit, beerCal, null, { bootstrap: await engine.bootstrapPLS(pipeline(snv(), pls({ components: 3 })), beerCal, { numBootstraps: 50 }) });
  check("a bootstrap of another model is flagged", another.checks.some(({ rule, flagged }) => rule === "model of the bootstrap" && flagged) && !whole.checks.some(({ rule }) => rule === "model of the bootstrap"));

  // Groups of 13, 9, 7, 5, 3, 2 and 1 samples: a resample of whole groups has as many rows as the groups that it drew.
  const uneven = beerCal.ids.map((_, i) => "ABCDEFG"[[13, 22, 29, 34, 37, 39, 40].findIndex((end) => i < end)]);
  const byGroup = await engine.bootstrapPLS(beerModel, beerCal, { numBootstraps: 50, resample: "groups", groups: uneven });
  const grouped = await engine.report.calibration(beerFit, beerCal, null, { bootstrap: byGroup, sections: ["uncertainty"] });
  check("a bootstrap of whole groups that differ in size is of cal, though its first resample has another number of rows", byGroup.resampleIndices[0].length !== 40 && fileUnder(grouped, "VIP with").length === 926 && !grouped.checks.some(({ flagged }) => flagged), String(byGroup.resampleIndices[0].length));
  const half = await engine.bootstrapPLS(beerModel, beerCal.take(range(0, 30)), { numBootstraps: 50 });
  check("... one of fewer rows is not", /patworks:report:Bootstrap.*it has 30, cal has 40/.test(await refusal(() => engine.report.calibration(beerFit, beerCal, null, { bootstrap: half }))));

  // Deliberate faults in the parts.
  const partsWith = async (was, is) => {
    const text = readFileSync(`${folder}/report-parts.js`, "utf8");
    if (text.split(was).length !== 2) throw new Error(`report-parts.js has not once: ${was}`);
    writeFileSync(`${folder}/report-parts-${++copies}.js`, text.replace(was, () => is));
    return partFaults(await (await reportsWith('"./report-parts.js"', `"./report-parts-${copies}.js"`)).calibration(beerFit, lots(beerCal), lots(beerTest), options));
  };
  for (const [what, list] of Object.entries({
    "coefficients under the name VIP": await partsWith("{ VIP: vip.scores[j] } : {}),\n      ...(loadings", "{ VIP: coefficients[j] } : {}),\n      ...(loadings"),
    "the loadings of another component": await partsWith("xLoadings[j * a + k]", "xLoadings[j * a + (k ? 0 : 1)]"),
    "the bias of a group with its sign turned": await partsWith("cleaned(sum / n, scale)", "cleaned(-sum / n, scale)"),
    "the samples outside against the limit for calibration samples": await partsWith("own.t2 > t2", "own.t2 > t2 * 0.75"),
    "another candidate marked as chosen": await partsWith("IsChosen: k === chosen,", "IsChosen: k === chosen - 1,"),
    "neighbours that are none": await partsWith("run.last === j - 1", "run.last >= j - 3"),
  })) check(`found: ${what}`, list.length > 0);
}
{
  // PATworks' cases (regressionCase of ReportRobustnessTest.m) for the models that are here.
  const [cal, test] = [made(24, { name: "Calibration lot" }), made(12, { name: "Test lot" }, 24)];
  const bare = new Dataset({ axis: Float64Array.from({ length: 60 }, (_, j) => j + 1), X: cal.X, y: cal.y, ids: cal.ids, roles: cal.roles, sourceRows: cal.sourceRows });
  const three = (d) => new Dataset({ ...d, axis: Float64Array.of(1, 2, 3), axisName: "", axisUnit: "", X: Float64Array.from({ length: d.rows * 3 }, (_, k) => d.y[Math.floor(k / 3)] * [1, 0, -0.4][k % 3] + Math.sin(k * k)) });
  const descending = (d) => new Dataset({ ...d, axis: d.axis.map((v, j) => 2000 - 11 * j - 0.05 * j * j), axisName: "Raman shift", axisUnit: "cm⁻¹" });
  const base = pls({ components: 3 });
  const fitted = async (model, data = cal, ...steps) => pipeline(...steps, model).fit(data);
  const LATENT = ["Variable importance (VIP)", "T² and Q of the samples"];
  const scans = made(48).withSamples([{ name: "SampleID", values: range(0, 48).map((i) => `P${Math.floor(i / 3) + 1}`) }]);
  const [scanCal, scanTest] = [scans.take(range(0, 36)), scans.take(range(36, 48))];
  const scanSplits = async (how) => ({ crossValidation: await cvWith(scanCal, how) });
  const full = pipeline(snv(), base);
  const both = (d) => { const { y, responseName, responseUnit, ...rest } = { ...d }; return new Dataset({ ...rest, Y: Float64Array.from({ length: 2 * d.rows }, (_, k) => (k % 2 ? 60 - 2 * y[k >> 1] : y[k >> 1])), responseNames: ["Protein", "Moisture"], responseUnits: ["g/100 g", "%"] }); };
  const cases = {
    barePLS: [await fitted(base, bare), bare, null, ["Calibration report: Response 1", "Samples are treated as independent", "they need a test set or cross-validation", "RMSEC is optimistic because", "Data provenance|not recorded", "Not included: Model selection", "Scores of the calibration samples", "Regression vector, variable importance (VIP), loadings of the first components"], ["g/100 g", "Wavelength", "RMSEP on the test set", "test range", "Use of the test set"]],
    pcr: [await fitted(engine.pcr({ components: 3 })), cal, test, ["PCR (3 components)", "Regression vector, loadings of the first components (PC1"], [], {}, ["Variable importance (VIP)"]],
    plsFull: [await full.fit(cal), cal, test, ["g/100 g", "QC lab", "Synthetic example.", "RMSECV", "axis: Wavelength (nm)", "Not included: Model selection", "RMSEP on the test set estimates", "Scores of calibration and test samples", "limit for new samples, applied here to every sample", "T² limit for calibration samples ("], [], { crossValidation: await engine.crossValidate(full, cal, { method: "venetian", folds: 4 }), author: "QC lab", notes: "Synthetic example." }],
    moreVariablesThanSamples: [await fitted(pls({ components: 2 }), cal.take(range(0, 12))), cal.take(range(0, 12)), test.take(range(0, 4)), ["Samples outside the T² limit"]],
    twoResponses: [await fitted(base, both(cal)), both(cal), both(test), ["Calibration report: Moisture", "this report is of this one"], [], { response: "Moisture" }],
    unnamedCalibrationResponse: [await fitted(base, new Dataset({ ...cal, responseName: "", responseUnit: "" })), new Dataset({ ...cal, responseName: "", responseUnit: "" }), test, ["Calibration report: Response 1"], ["RMSEP and the test-set checks are not reported", "g/100 g"]],
    testOfTwo: [await fitted(base), cal, test.take([0, 1]), ["it has only 2 samples with reference values", GAP, "Syx of the test set cannot be computed from its 2 reference values (too few, or all equal) and is shown as –"]],
    nirProcess: [await full.fit(scanCal), scanCal, scanTest, ["repeated sample IDs", "replicate scans of one sample", "Cross-validation kept every sample ID in one fold", "No test sample ID occurs in the calibration set"], [], await scanSplits({ method: "group", groups: scanCal.column("SampleID").values, numFolds: 4 })],
    nirProcessSplitReplicates: [await full.fit(scanCal), scanCal, scanTest, ["repeated sample IDs", "Cross-validation split", "is optimistic for a new sample ID"], [], await scanSplits({ method: "venetian", numFolds: 4 })],
    batchesHeldOut: [batchFit, batchCal, batchTest, ["1 with a single sample (B4)", "The test set holds 2 whole groups that are not in the calibration set (B5, B6)", "Cross-validation kept every group in one fold", "Errors per group (Batch)", "Samples per group (Batch) and set"], [], { crossValidation: batchCV }],
    mlrThreeVariables: [await fitted(engine.mlr(), three(cal)), three(cal), three(test), ["on every new sample", "variable profiles have 3 variables", "T² and Q are not available for this model", "Largest prediction errors", "the regression vector shows which variables drive the prediction"], ["every new spectrum", "T² limit are extreme"], {}, [...LATENT, "Loadings of the first components", "Scores of calibration and test samples"]],
    svr: [await fitted(engine.svr({ kernel: "rbf" })), cal, test, ["SVR", "Permutation importance on the test set", "Largest prediction errors", "permutation importance shows how much the prediction error grows"], ["T² limit are extreme"], {}, [...LATENT, "Regression vector"]],
    randomForest: [await fitted(engine.randomForestRegressor({ numTrees: 10 })), cal, null, ["RandomForest", "numTrees: 10", "T² and Q are not available for this model", "Permutation importance on the calibration set (optimistic"], [], {}, [...LATENT, "Regression vector"]],
    gradientBoosting: [await fitted(engine.gradientBoostingRegressor({ numTrees: 10, validationFraction: 0.2 }), cal, snv()), cal, test, ["SNV + GradientBoosting", "validationFraction: 0.2"]],
    knn: [await fitted(engine.knnRegression({ neighbors: 3 })), cal, test, ["KNN", "neighbors: 3", "Permutation importance on the test set"], [], {}, [...LATENT, "Regression vector"]],
    gaussianProcess: [await fitted(engine.gaussianProcess({ optimize: false })), cal, test, ["GaussianProcess", "optimize: false"], [], {}, LATENT],
    kernelPLS: [await fitted(engine.kernelPls({ components: 2 })), cal, test, ["KernelPLS (2 components)"], [], {}, LATENT],
    locallyWeightedPLS: [await fitted(engine.locallyWeightedPls({ components: 2 })), cal, test, ["LocallyWeightedPLS (2 components)"], [], {}, LATENT],
    biasCorrected: [(await engine.correctBias(await fitted(base), cal, {})).model, cal, test, ["PLS + BiasCorrectedRegressor (3 components)", "useSlope: true"]],
    splitConformal: [await engine.splitConformal(pipeline(snv(), base)).fit(cal), cal, test, ["SNV + PLS + SplitConformalRegressor (3 components)", "coverage: 0.95"]],
    predictionEnsemble: [await engine.predictionEnsemble([pipeline(snv(), base), pipeline(engine.pcr({ components: 2 }))]).fit(cal), cal, test, ["PredictionEnsemble", "member 2"]],
    sport: [await fitted(engine.sport({ views: [[snv()], [engine.savgol({ window: 7 })]], components: [1, 1] })), cal, test, ["SPORT", "view 2", "window: 7"]],
    branches: [await fitted(base, cal, engine.featureUnion([["a", snv()], ["b", engine.meanCenter()]])), cal, test, ["branch b", "120 values of each spectrum"]],
    testOfOne: [await fitted(base), cal, test.take([0]), ["it has only 1 sample with a reference value", "cannot be computed from its 1 reference value (", GAP]],
    testWithoutReference: [await fitted(base), cal, new Dataset({ ...test, y: new Float64Array(12).fill(NaN) }), ["RMSEP and the test-set checks are not reported", "No test reference values", "the test set has no reference values", "RMSEC is optimistic because"], ["RMSEP on the test set estimates", "test range lies inside", "Held back"]],
    constantTestReference: [await fitted(base), cal, new Dataset({ ...test, y: new Float64Array(12).fill(10) }), ["Slope is not checked on the test predictions", GAP]],
    ramanDescendingAxis: [await fitted(base, descending(cal), engine.asls({ lambda: 1e4 })), descending(cal), descending(test), ["axis: Raman shift (cm⁻¹)"]],
    selectorPipeline: [await fitted(base, cal, engine.selectRange({ start: 1300, end: 2100 }), snv()), cal, test, ["RangeSelector + SNV + PLS (3 components)", `${cal.axis.filter((v) => v >= 1300 && v <= 2100).length} values of each spectrum`]],
    scalerOnly: [await fitted(base, cal, engine.standardScale()), cal, test, ["StandardScaler + PLS"]],
  };
  for (const [name, [model, data, held, phrases, absent = [], options = {}, lacks = []]] of Object.entries(cases)) {
    const report = await engine.report.calibration(model, data, held, options);
    const text = seen(report.html.split("</head>")[1]);
    const one = (d) => (options.response ? d.response(options.response) : d);
    const rmse = async (d) => (await engine.evaluate(one(d), one(await model.predict(d)))).rmse;
    const scored = held && one(held).y.some(Number.isFinite);
    const units = one(data).responseUnit ? ` (${one(data).responseUnit})` : "";
    const faults = [...phrases.filter((phrase) => !text.includes(phrase) && !blocksOf(report.html).some(({ rows }) => rows.some((row) => row.join("|") === phrase))).map((phrase) => `lacks ${phrase}`), ...absent.filter((phrase) => text.includes(phrase)).map((phrase) => `has ${phrase}`), ...lacks.filter((item) => !report.notShown.some((entry) => entry.item === item && entry.expected)).map((item) => `does not say that it has no ${item}`), ...unclean(report)];
    if (Number(tileOf(report.html, `RMSEC${units}`)) !== shownText(await rmse(data)) * 1) faults.push("RMSEC");
    if (scored ? Number(tileOf(report.html, `RMSEP${units}`)) !== shownText(await rmse(held)) * 1 : tileOf(report.html, `RMSEP${units}`) !== undefined) faults.push("RMSEP");
    faults.push(...report.figures.flatMap(({ caption, figure }) => (faultOf(figure) ? [`${caption}: ${faultOf(figure)}`] : [])));
    check(`the case ${name}: its errors by pw.evaluate(), its sentences, nothing unexpected`, !faults.length, faults.slice(0, 5).join("; "));
  }
}
{
  // textHazards of ReportRobustnessTest.m, and worse, in every text that a user gives.
  const evil = `</td></section><script>alert(1)</script><img src=x onerror=alert(1)> **"'&amp;`;
  const formula = "=1+1";
  const rough = (n, from) => made(n, { name: evil, axisName: evil, axisUnit: evil, responseName: evil, responseUnit: evil, ids: Array.from({ length: n }, (_, i) => (i ? `${evil}${i + from}` : from ? "@SUM(A1)" : formula)), source: { file: evil, [evil]: evil } }, from).withSamples([{ name: "Batch", values: Array.from({ length: n }, (_, i) => (i % 2 ? evil : formula)) }]);
  const [cal, test] = [rough(24, 0), rough(12, 24)];
  const steps = [snv(), engine.savgol({ window: 5, derivative: 1 })];
  const search = await engine.gridSearch(({ [evil]: k }) => pipeline(k === formula ? steps[0] : steps[1], pls({ components: 2 })), { [evil]: [evil, formula] }, cal, { folds: 4 });
  const bootstrap = { ...(await engine.bootstrapPLS(template, cal, { numBootstraps: 50 })), warnings: [evil] };
  const report = await engine.report.calibration(await template.fit(cal), cal, test, { search, bootstrap, title: evil, author: evil, notes: [evil, `- ${evil}`], confirmation: { testResultsShown: true, exposures: [{ at: evil, how: evil, model: evil, imported: evil }, { at: { toString: () => evil }, how: 3 }] }, crossValidation: { ...(await engine.crossValidate(template, cal, { folds: 4 })), warnings: [evil] } });
  const text = seen(report.html.split("</head>")[1]);
  check("hostile names of data, samples, groups, axis, response, unit, source, log and notes are shown as they are written, and nothing of them runs", !reaches(report.html).length && !/<(?:script|img)\b/i.test(report.html) && times(text, evil) > 90 && blockOf(report.html, "Every candidate").names[1].startsWith(evil.slice(0, 60)) && blockOf(report.html, "Errors per group").rows.some(([group]) => group === evil), `${times(text, evil)} times; ${reaches(report.html).slice(0, 3).join(" ")}`);
  const samples = csvRows(Object.values(report.files).find((file) => file.startsWith("SampleID,Set")));
  check("... and in the files a formula has an apostrophe in front", samples.rows[0][0] === "'=1+1" && samples.rows.some(([id]) => id === "'@SUM(A1)") && samples.rows[1][0] === `${evil}1`, samples.rows[0][0]);
}

console.log("\nA report while the results are held back\n");
/** The number that the results of the second twin have in them; not where it is a part of another one, as of a value of a spectrum. */
const quotes = /(?<!\d|\d\.)7654/;
/** What a held-back page by `report` tells of the results: nothing, if it is empty. */
async function pageLeaks(report) {
  const found = [];
  const named = twins.map((twin, k) => new Dataset({ ...twin, name: k ? "Test lot, mean 7654.321" : "Test lot" }));
  for (const [what, options] of [["", {}], [" with a cross-validation", { crossValidation: batchCV }], [" by another column", { groupColumn: "Batch" }], [" without the Summary", { sections: ["data", "performance", "provenance"] }]]) {
    const texts = [];
    for (const twin of named) texts.push(timeless(await report(batchFit, batchCal, twin, { ...options, ...hidden })));
    if (texts[0] !== texts[1]) found.push(`the two differ${what}`);
    if (/\b(7654|3827)\.|fails|new \d|Remark|Quality|"RMSEP"|RMSEP \(|\.csv\.csv|Z\.csv/.test(texts[1])) found.push(`a result is in it${what}: ${/.{30}(?:\b(?:7654|3827)\.|fails|new \d|Remark|Quality|"RMSEP"|RMSEP \(|Z\.csv).{20}/.exec(texts[1])}`);
  }
  return found;
}
{
  const found = await pageLeaks(engine.report.calibration);
  check("two test sets that differ only in references, classes, groups, other columns and their name give the same page, files, metrics and checks, to the byte", !found.length, found.join("; "));
  const open = await Promise.all(twins.map((twin) => engine.report.calibration(batchFit, batchCal, twin, shownNow)));
  check("... and not once the results are shown, when RMSEP is there", timeless(open[0]) !== timeless(open[1]) && open.every(({ html, heldBack, name }) => tileOf(html, "RMSEP (g/100 g)") !== undefined && !heldBack && name === "calibration-report.html"));
  const blind = await engine.report.calibration(batchFit, batchCal, twins[1], hidden);
  const words = "Held back: the test references were not used for this report.";
  check("it says so under the title, in Summary, Data, Performance and Provenance, in notShown, heldBack and the name", seen(/<p class="pw-subtitle">.*?<\/p>/.exec(blind.html)[0]).includes(words) && ["Summary", "Data", "Performance", "Use of the test set"].every((heading) => sectionOf(blind.html, heading).includes(words)) && blind.heldBack && blind.name === "calibration-report-blind.html" && blind.notShown.some(({ item, reason, expected }) => /RMSEP/.test(item) && /held back/.test(reason) && expected) && JSON.parse(blind.files["report.json"]).Provenance.TestResultsHeldBack === true);
  check("the log is printed then too", blockOf(blind.html, "Entries of the log (1)").rows[0].slice(1, 3).join() === "script run while blind,PLS, 2 LV");
  const rows = csvRows(Object.values(blind.files).find((file) => file.startsWith("SampleID,Set")));
  const open0 = csvRows(Object.values(open[1].files).find((file) => file.startsWith("SampleID,Set")));
  const own = ({ names, rows }) => rows.filter((row) => row[1] === "test").map((row) => ["SampleID", "Predicted", "T2", "Q", "Outside"].map((name) => row[names.indexOf(name)]).join()).join("\n");
  check("the test samples have predictions, T² and Q, those that are shown later, and no reference and no error", own(rows) === own(open0) && rows.rows.filter((row) => row[1] === "test").every((row) => row[rows.names.indexOf("Reference")] === "NaN" && row[rows.names.indexOf("Error")] === "NaN"));
  // A step that stops at the test rows, quoting a column of theirs.
  const loud = Object.assign(await template.fit(batchCal), { diagnostics: async (d) => { if (d.rows === 12) throw new Error(`the group ${d.groups[5]} is new`); return batchFit.diagnostics(batchCal); } });
  const quiet = await engine.report.calibration(loud, batchCal, twins[1], hidden);
  check("an error that quotes a column of the test set is not printed", !quotes.test(timeless(quiet)) && quiet.notShown.some(({ expected, reason }) => !expected && /its message is not given while the test results are held back/.test(reason)) && quiet.warnings.length === 1);
  const mute = Object.assign(await template.fit(batchCal), { predict: async (d) => { if (d.rows === 12) throw Object.assign(new Error(`the group ${d.groups[5]} is new`), { code: "INVALID_STEP", details: { ids: ["S34"] } }); return batchFit.predict(d); } });
  const answer = await refusal(() => engine.report.calibration(mute, batchCal, twins[1], hidden));
  check("... nor in the refusal of a test set that cannot be predicted, which names the rows", /INVALID_STEP.*could not predict the test set for S34\. The reason is not given/.test(answer) && !/7654/.test(answer), answer);
  const told = Object.assign(await template.fit(batchCal), { predict: async (d) => Object.freeze({ ...(await batchFit.predict(d)), warnings: [`group ${d.groups?.[5]}`, "b"] }) });
  const warned = await engine.report.calibration(told, batchCal, twins[1], hidden);
  check("... nor a warning about its rows, though that there is one", !quotes.test(timeless(warned)) && sectionOf(warned.html, "Performance").includes("The predictions of the test set: there are warnings, which are not given while the test results are held back"));
  const late = { testResultsShown: false, exposures: [] };
  const going = engine.report.calibration(batchFit, batchCal, twins[1], { confirmation: late });
  late.testResultsShown = true;
  check("a confirmation that is changed after the call comes too late", (await going).heldBack);
}

/** The page's record (scriptConfirmation() of app.js): what it shows of `shown`, and the IDs that it hides. */
const pageRecord = (hides, shows, more = {}) => ({
  blind: true, testResultsShown: false, exposures: [{ at: "2026-12-26T10:00:00.000Z", how: "script run while blind", model: "PLS, 2 LV" }], testIds: twins[0].ids,
  hidden: hides && { ids: hides, shown: shows.map((d) => ({ ids: d.ids, marks: d.ids.map((_, i) => spectrumMark(d.X.subarray(i * d.cols, (i + 1) * d.cols))) })) }, ...more,
});

{
  // A search and a bootstrap could tell what is held back, if they were made with the test samples in them.
  const number = (d) => new Dataset({ ...d, samples: null, groups: null, ids: d.ids.map((_, i) => String(i + 1)) });
  const [cal, test] = [number(batchCal.take(range(0, 12))), number(twins[1])];
  const fit = await template.fit(cal);
  const path = (d, more = {}) => engine.plsPathSearch([[snv()]], [1, 2], d, { folds: 4, ...more });
  const boot = (d) => engine.bootstrapPLS(template, d, { numBootstraps: 50 });
  const both = joinedSets(batchCal, twins[1]);
  for (const [what, run, words] of [
    ["a search of both sets", async () => engine.report.calibration(batchFit, batchCal, twins[1], { ...hidden, search: await path(both) }), /patworks:report:Search.*it has the sample S29/],
    ["a bootstrap of both", async () => engine.report.calibration(batchFit, batchCal, twins[1], { ...hidden, bootstrap: await boot(both) }), /patworks:report:Bootstrap.*it has the sample S29/],
    ["a search of the test set, which is numbered as cal is", async () => engine.report.calibration(fit, cal, test, { ...hidden, search: await path(test) }), /patworks:report:Search.*other spectra under the IDs 1, 2/],
  ]) {
    const answer = await refusal(run);
    check(`held back, ${what}: refused`, words.test(answer) && !/7654/.test(answer), answer);
  }
  // Neither of these keeps the spectra: what tells is that their numbers are not those of cal.
  const cross = (d, more = {}) => engine.crossValidate(template, d, { folds: 4, ...more });
  const nested = (d) => engine.nestedValidate((train, inner) => engine.gridSearch(({ k }) => pipeline(snv(), pls({ components: k })), { k: [1, 2] }, train, inner), d, { folds: 3 });
  const twice = await engine.makeSplits(cal.rows, { method: "kfold", numFolds: 4, numRepeats: 2 });
  const page = { sections: ["performance"] };
  const MAYBE = /may be of the test samples, which have the same IDs as those of cal \(1, 2,/;
  const kinds = {
    "a cross-validation": ["crossValidation", (d) => cross(d), MAYBE],
    "one scored by another metric": ["crossValidation", (d) => cross(d, { scoring: "sep" }), MAYBE],
    "a repeated one": ["crossValidation", (d) => engine.crossValidate(template, d, { splits: twice }), MAYBE],
    "a nested one": ["crossValidation", nested, /models were fitted on other spectra under the IDs/],
    "a search as cross-validation, without the section of the search": ["crossValidation", (d) => path(d), /model was fitted on other spectra under the IDs/],
    "a search that kept no model": ["search", (d) => path(d, { refit: false }), MAYBE],
    "a bootstrap": ["bootstrap", boot, MAYBE],
  };
  for (const [what, [option, run, words]] of Object.entries(kinds)) {
    const [mine, theirs] = await Promise.all([run(cal), run(test)]);
    const given = (run) => ({ [option]: run, ...(option === "crossValidation" ? page : {}) });
    const good = await engine.report.calibration(fit, cal, test, { ...hidden, ...given(mine) });
    const answer = await refusal(() => engine.report.calibration(fit, cal, test, { ...hidden, ...given(theirs) }));
    check(`held back, both sets numbered alike: ${what} of cal is taken without a word, that of the test set refused`, words.test(answer) && !/7654/.test(answer) && !good.checks.some(({ rule }) => rule.startsWith("rows of the")), `${answer}; ${good.checks.map(({ rule }) => rule).join()}`);
    if (option === "crossValidation") {
      const pages = await inCell(pageRecord(test.ids, [cal]), async () => [await refusal(() => engine.writeValidationReport(theirs, cal)), await engine.writeValidationReport(mine, cal), await refusal(() => engine.writeModelReport(fit, cal, null, { crossValidation: theirs })), await refusal(() => engine.report.calibration(fit, cal, null, { crossValidation: theirs, ...page }))]);
      check(`... and by writeValidationReport() and writeModelReport(), while the page hides samples with these IDs, and by report.calibration() without a test set`, [pages[0], pages[2], pages[3]].every((text) => /may be of the test samples|fitted on other spectra/.test(text) && !/7654/.test(text)) && !pages[1].html.includes("cannot tell"), `${pages[0].slice(0, 80)}; ${pages[2].slice(0, 200)}; ${pages[3].slice(0, 200)}`);
    }
  }
  const weighted = await cross(cal, { weights: Array.from(cal.y, (_, i) => 1 + (i % 3)) });
  check("... a weighted one states another score, and is refused with what to do", /made with cal, and without weights/.test(await refusal(() => engine.report.calibration(fit, cal, test, { ...hidden, crossValidation: weighted }))));
  check("... and once the results are shown it is taken, with a line that the report cannot tell", (await engine.report.calibration(fit, cal, test, { crossValidation: weighted })).checks.some(({ rule, flagged }) => rule === "rows of the cross-validation" && !flagged));
  // With nothing to tell by, not even that they are of cal: refused, with what to give instead.
  const UNKNOWN = /patworks:report:\w+.*may be of the test samples, whose results are held back: .*Give one/;
  const custom = { scoring: (y, p) => Math.max(...y.map((v, i) => Math.abs(v - p[i]))), direction: "minimize" };
  const screen = (d, more = { refit: false }) => engine.screenPLS({ prep: [null, snv()] }, [1], d, { folds: 4, ...more });
  const sets = { "both sets numbered alike": [fit, cal, test], "sets with other IDs": [batchFit, batchCal.take(range(0, 12)), twins[1]] };
  for (const [what, [model, mine, theirs]] of Object.entries(sets)) for (const [whose, d] of [["the test set", theirs], ["cal", mine]]) {
    const answer = await refusal(async () => engine.report.calibration(model, mine, theirs, { ...hidden, search: await screen(d) }));
    check(`held back, ${what}: a screen of ${whose} that kept no model is refused, with what to do`, UNKNOWN.test(answer) && /refit: true/.test(answer) && !/7654/.test(answer), answer);
  }
  const keeping = await engine.report.calibration(...sets["both sets numbered alike"], { ...hidden, search: await screen(cal, {}) });
  check("... and one of cal that kept its model is taken without a word", !keeping.checks.some(({ rule }) => rule === "rows of the search"));
  const own = (d, more) => engine.gridSearch(({ k }) => pipeline(snv(), pls({ components: k })), { k: [1, 2] }, d, { folds: 4, ...custom, ...more });
  for (const [what, run] of Object.entries({
    "a grid scored by a function, without its model": async (d) => ({ search: await own(d, { refit: false }) }),
    "a path scored by a function, without its model": async (d) => ({ search: await path(d, { ...custom, refit: false }) }),
    "such a grid as the cross-validation": async (d) => ({ crossValidation: await own(d, { refit: false }), ...page }),
    "a repeated cross-validation scored by a function": async (d) => ({ crossValidation: await engine.crossValidate(template, d, { splits: twice, scoring: custom.scoring }), ...page }),
    "a bootstrap of the VIP alone": async (d) => ({ bootstrap: await engine.bootstrapPLS(template, d, { numBootstraps: 50, quantities: ["vip"] }) }),
  })) {
    const given = await run(test);
    const answer = await refusal(() => engine.report.calibration(fit, cal, test, { ...hidden, ...given }));
    const shown = await engine.report.calibration(fit, cal, test, given);
    check(`held back, both sets numbered alike: ${what}, of the test set, is refused; once the results are shown it is taken, with a line`, UNKNOWN.test(answer) && !/7654/.test(answer) && shown.checks.some(({ rule, flagged }) => /^rows of the /.test(rule) && !flagged), answer);
  }
  check("... and a grid of cal scored by a function is taken where it kept its model", !(await engine.report.calibration(fit, cal, test, { ...hidden, search: await own(cal) })).checks.some(({ rule }) => rule === "rows of the search"));
  // Several responses of which some rows lack one: the engine scores the others, and so must whoever works its score out again.
  const paired = (d, holes) => { const { y, responseName, responseUnit, ...rest } = { ...d }; return new Dataset({ ...rest, Y: Float64Array.from({ length: 2 * d.rows }, (_, k) => (holes.includes(k) ? NaN : k % 2 ? 60 - 2 * y[k >> 1] + Math.sin(k) : y[k >> 1])), responseNames: ["Protein", "Moisture"], responseUnits: ["%", "%"] }); };
  const partly = pipeline(snv(), pls({ components: 2, missingY: "omit" }));
  const [calPair, testPair] = [paired(cal, [0, 5, 12, 13]), paired(test, [0, 5, 12, 13])];
  const pairFit = await partly.fit(calPair);
  for (const [what, how] of Object.entries({ "": { folds: 4 }, ", scored by R²": { folds: 4, scoring: "r2" }, ", repeated": { splits: twice } })) {
    const [mine, theirs] = await Promise.all([calPair, testPair].map((d) => engine.crossValidate(partly, d, how)));
    const taken = await engine.report.calibration(pairFit, calPair, testPair, { ...hidden, crossValidation: mine, ...page });
    const answer = await refusal(() => engine.report.calibration(pairFit, calPair, testPair, { ...hidden, crossValidation: theirs, ...page }));
    check(`held back, both sets numbered alike: a cross-validation${what} of two responses of cal with missing references is taken, that of the test set refused`, mine.unscoredIds.length === 3 && taken.heldBack && !taken.checks.some(({ rule }) => rule.startsWith("rows of the cross")) && MAYBE.test(answer) && !/7654/.test(answer), answer);
  }
  // References that were filled in since the run: said of the response that got them and of the other, and refused while results are held back.
  {
    const full = paired(cal, []);
    const run = await engine.crossValidate(partly, calPair, { folds: 4 });
    const old = await engine.gridSearch(({ k }) => pipeline(snv(), pls({ components: k, missingY: "omit" })), { k: [1, 2] }, calPair, { folds: 4 });
    const alone = { run: await engine.crossValidate(partly, calPair.response(0), { folds: 4 }), fit: await partly.fit(full.response(0)) };
    const later = await partly.fit(full);
    const about = async (fitted, data, options, t = null) => (await engine.report.calibration(fitted, data, t, options)).checks.filter(({ rule }) => rule.startsWith("references since"));
    for (const response of ["Protein", "Moisture"]) {
      for (const [what, t] of [["", null], [" with a test set", testPair]]) {
        const [found] = await about(later, full, { response, crossValidation: run }, t);
        check(`${response} of two responses, references filled in since the cross-validation${what}: flagged, with the rows`, found?.flagged && found.sentence.startsWith("The cross-validation left 3 rows out of its score") && run.unscoredIds.every((id) => found.sentence.includes(id)), JSON.stringify(found));
      }
      const [found] = await about(later, full, { response, search: old });
      check(`${response}: ... and since a search that kept its model`, found?.rule === "references since the search" && found.flagged, JSON.stringify(found));
      check(`${response}: not flagged where they lack as before`, !(await about(pairFit, calPair, { response, crossValidation: run, search: old })).length);
      const partFilled = (await about(pairFit, paired(cal, [0, 5, 13]), { response, crossValidation: run })).length;
      check(`${response}: ... nor for a row that got one of two, as the run says only that it lacked some`, partFilled === 0, partFilled);
      const answer = await refusal(() => engine.report.calibration(later, full, testPair, { ...hidden, response, crossValidation: run }));
      check(`${response}: refused while results are held back, both sets numbered alike`, MAYBE.test(answer), answer);
    }
    check("... and of one response alike", (await about(alone.fit, full.response(0), { crossValidation: alone.run })).length === 1 && !(await about(alone.fit, calPair.response(0), { crossValidation: alone.run })).length);
    const single = (data) => engine.gridSearch(({ k }) => pipeline(snv(), pls({ components: k, missingY: "omit" })), { k: [1, 2] }, data, { folds: 4 });
    // Moisture lacks rows 2 and 6, as before, and Protein none.
    const moist = paired(cal, [5, 13]);
    const [ofMoisture, before] = [await single(moist.response(1)), await single(calPair.response(0))];
    const moistFit = await partly.fit(moist);
    check("a search of the other response alone: not flagged as made before references were filled in", ofMoisture.bestCV.unscoredIds.length === 2 && !(await about(moistFit, moist, { response: "Protein", search: ofMoisture })).length && !(await about(moistFit, moist, { response: "Moisture", search: ofMoisture })).length);
    check("... but a search of this response alone, whose references were filled in since, is", (await about(later, full, { response: "Protein", search: before })).length === 1);
    check("a run of two responses beside one of them alone: it cannot be told which was missing, and nothing is said", !(await about(alone.fit, full.response(0), { crossValidation: run })).length);
  }
  // Classes: another score is of other labels; an equal one proves nothing.
  const sorted = (d, order) => engine.datasets.withClasses(d, d.ids.map((_, i) => order(i)));
  const [calClasses, sameOrder, otherOrder] = [sorted(cal, (i) => (i < 6 ? "a" : "b")), sorted(test, (i) => (i < 6 ? "a" : "b")), sorted(test, (i) => (i % 2 ? "a" : "b"))];
  const classes = pipeline(engine.plsda({ components: 1 }));
  const ofClasses = await classes.fit(calClasses);
  const classRun = (d) => engine.crossValidate(classes, d, { folds: 4 });
  const about = async (t, run) => engine.report.classification(ofClasses, calClasses, t, { ...hidden, crossValidation: await run });
  const answer = await refusal(() => about(otherOrder, classRun(otherOrder)));
  check("held back, a cross-validation of the classes of the test set, numbered as cal is: refused", MAYBE.test(answer), answer);
  check("... one that states the score it has with those of cal is flagged, as that proves nothing", (await about(sameOrder, classRun(calClasses))).checks.some((c) => c.rule === "rows of the cross-validation" && c.flagged));
  // SIMCA leaves samples in no class, which count as wrong.
  const envelopes = pipeline(engine.simca({ components: 1 }));
  const [calKinds, testKinds] = [0, 24].map((from) => { const d = number(made(24, {}, from)); return sorted(d, (i) => (d.y[i] > 10 ? "high" : "low")); });
  const inEnvelopes = await envelopes.fit(calKinds);
  for (const scoring of ["accuracy", "balancedAccuracy", "mcc"]) {
    const [mine, theirs] = await Promise.all([calKinds, testKinds].map((d) => engine.crossValidate(envelopes, d, { folds: 4, scoring })));
    const report = (run) => engine.report.classification(inEnvelopes, calKinds, testKinds, { ...hidden, crossValidation: run });
    const answer = await refusal(() => report(theirs));
    check(`held back, a cross-validation of SIMCA scored by ${scoring}: of cal it is taken, of the test set refused, though some samples are in no class`, theirs.predictions.labels.includes(null) && mine.predictions.labels.includes(null) && MAYBE.test(answer) && (await report(mine)).heldBack, answer);
  }
  const given = { search: await path(batchCal), bootstrap: await boot(batchCal) };
  const found = await pageLeaks((model, d, t, options) => engine.report.calibration(model, d, t, { ...given, ...options }));
  check("with a search and a bootstrap of the calibration samples the twins give the same page, to the byte", !found.length, found.join("; "));
  const near3 = await pipeline(engine.knnRegression({ neighbors: 3 })).fit(batchCal);
  const other = await pageLeaks((_, d, t, options) => engine.report.calibration(near3, d, t, options));
  check("... and those of a model without T² and Q, by its largest errors and its permutation importance", !other.length, other.join("; "));
}

const html0 = (report) => seen(report.html);
console.log("\nWhat the page hands over\n");
/** What `run` gives while the page's record is there under its name, as in the Script cell. */
async function inCell(record, run) {
  globalThis.confirmation = record;
  try {
    return await run();
  } finally {
    delete globalThis.confirmation;
  }
}
{
  const marks = [[1, 2, 3], [1, 3, 2], [1, 2, 3.0000000000000004], [0, 2, 3], [NaN, 2, 3], [1, 2], [1, 2, 3, 0]].map(spectrumMark);
  const rounds = Array.from({ length: 20000 }, (_, i) => spectrumMark([i % 100, Math.floor(i / 100) / 100, 0, 0]));
  check("the mark of a spectrum: another for any other number, order or length, also among 20 000 of round numbers; the same for a copy, 32-bit input and -0", new Set(marks).size === 7 && new Set(rounds).size === 20000 && [...marks, ...rounds].every(Number.isSafeInteger) && spectrumMark(Float32Array.of(1, 2, 3)) === marks[0] && spectrumMark([-0, 2, 3]) === marks[3] && spectrumMark([0 / 0, 2, 3]) === marks[4]);
}
{
  const blindPage = pageRecord(twins[0].ids, [batchCal]);
  const make = (test, options = {}, cal = batchCal, model = batchFit) => engine.report.calibration(model, cal, test, options);
  const alike = async (record) => {
    const found = await inCell(record, () => pageLeaks((model, cal, test, { confirmation, ...options }) => engine.report.calibration(model, cal, test, options)));
    return found.join("; ");
  };
  const apart = await alike(blindPage);
  check("the twins give the same report, to the byte, without a word of the script: the page's record is enough", !apart, apart);
  const unknown = await alike(pageRecord(["X1"], [batchCal]));
  check("... and when none of their IDs is one that the page hides", !unknown, unknown);
  const renumbered = (k) => new Dataset({ ...twins[k], ids: batchCal.ids.slice(0, 12), samples: null });
  const [a, b] = await inCell(blindPage, () => Promise.all([0, 1].map((k) => make(renumbered(k)))));
  check("... and under the IDs of calibration samples, whose spectra they do not have", a.heldBack && timeless(a) === timeless(b));
  const known = await inCell(blindPage, () => make(batchCal.take([0, 1, 2, 3, 4])));
  check("samples whose results the page shows are scored, known by ID and spectrum", !known.heldBack && known.metrics.some(({ set }) => set === "test") && !known.checks.some(({ rule }) => rule === "hidden by the page"));
  const fewer = await template.fit(batchCal.take(range(3, 28)));
  const one = await inCell(blindPage, () => make(joinedSets(batchCal.take([0, 1, 2]), twins[1].take([4])), {}, batchCal.take(range(3, 28)), fewer));
  check("one hidden sample among three that are shown holds all back", one.heldBack && !/76\d\d\./.test(timeless(one)) && one.checks.some(({ sentence }) => sentence.startsWith("The page hides the results of 1 of these 4 test samples, so this report holds them back.")));
  const own = await inCell(blindPage, () => make(twins[0]));
  check("the page's log is printed, as of the time when the script started", blockOf(own.html, "Entries of the log (1)")?.rows[0][1] === "script run while blind" && sectionOf(own.html, "Use of the test set").includes("The page's own log, as it was when the script started: models whose test results it showed"));
  const open = pageRecord(null, [], { testResultsShown: true });
  const [after, others] = await inCell(open, async () => [await make(twins[0]), await make(renumbered(0))]);
  check("once nothing is hidden: shown, with the log; other samples are told that there is one, without its entries", !after.heldBack && blockOf(after.html, "Entries of the log (1)") && !others.heldBack && !blockOf(others.html, "Entries of the log") && sectionOf(others.html, "Use of the test set").includes("no test sample of this report has an ID of that set, so it is not printed"));
  const flagged = (report) => report.checks.filter(({ rule, flagged }) => rule === "hidden by the page" && flagged).length;
  const [stated, no] = await inCell(blindPage, async () => [await make(twins[0], shownNow), await make(twins[0], { confirmation: false })]);
  check("an option of the script's wins, and the report raises a flag about it", !stated.heldBack && !no.heldBack && flagged(stated) === 1 && flagged(no) === 1 && html0(no).includes("No log was given"));
  // Beer hidden behind a file whose test samples have the same IDs, and are shown.
  const beside = await inCell(pageRecord(twins[0].ids, [batchCal, twins[0]], { testResultsShown: true }), () => make(twins[0]));
  check("test samples that the page shows are scored, though a study that it hides has the same IDs", !beside.heldBack && blockOf(beside.html, "Entries of the log (1)"));
  const all = joinedSets(batchCal, twins[1]);
  for (const [what, run, words] of [
    ["hidden samples in cal", () => make(null, {}, all), /cal holds 12 rows with the role or the ID of a test sample .*say so with confirmation: false/],
    ["a model that was fitted on hidden samples, without a test set", async () => make(null, {}, batchCal, await template.fit(all)), /The model was fitted on 12 rows with the IDs of test samples.*held back.*confirmation: false/],
    ["the spectra of hidden samples in cal under other IDs, beside the test set", () => make(twins[1], {}, new Dataset({ ...all, ids: all.ids.map((id) => `n${id}`) })), /cal holds the spectra of 12 test samples.*confirmation: false/],
  ]) {
    const answer = await inCell(blindPage, () => refusal(run));
    check(`${what}: refused, with the way out`, words.test(answer) && !/7654/.test(answer), answer);
  }
  // Told to hold back, a report holds back what the page hides as well.
  const told = { confirmation: { testResultsShown: false } };
  for (const [what, run] of [
    ["hidden samples in cal, without their role", () => make(null, told, all)],
    ["... beside a test set of others", () => make(batchCal.take([0, 1, 2]), told, all.take(range(3, 40)))],
    ["a model that was fitted on hidden samples", async () => make(null, told, batchCal, await template.fit(all))],
  ]) {
    const answer = await inCell(blindPage, () => refusal(run));
    check(`told to hold back, ${what}: refused as without a word`, /held back: give .*confirmation: false/.test(answer) && !/7654/.test(answer), answer);
  }
  const used = await inCell(blindPage, () => make(null, { confirmation: false }, all));
  check("hidden samples in cal that the script says are others: made, with a flag", flagged(used) === 1 && /The page hides the results of samples with the IDs of 12 calibration rows/.test(said(used, "hidden by the page")));
  const learntIt = [(await engine.correctBias(batchFit, twins[1])).model, await template.fit(all)];
  for (const [k, what] of ["corrected on hidden samples", "fitted on them too"].entries()) {
    const each = await inCell(blindPage, async () => [await make(null, { confirmation: false }, batchCal, learntIt[k]), await make(null, shownNow, batchCal, learntIt[k])]);
    check(`a model ${what}, without a test set, that the script says is of others: made, with a flag`, each.every((report) => flagged(report) === 1 && /The page hides the results of samples with the IDs of 12 rows that this model has learnt from \(S29, /.test(said(report, "hidden by the page")) && html0(report).includes("that this model has learnt from")), said(each[0], "hidden by the page"));
  }
  check("... and no flag for a model of calibration samples alone", (await inCell(blindPage, async () => flagged(await make(null, { confirmation: false })) + flagged(await make(null, shownNow)))) === 0);
  const forged = await inCell(blindPage, async () => [await make(twins[1], { confirmation: { ...blindPage, hidden: null } }), await make(twins[1], { confirmation: { ...blindPage, hidden: { ids: [], shown: [] }, exposures: [] } })]);
  check("a changed copy of the page's record does not stand in for it, nor does its log", forged.every((report) => report.heldBack && blockOf(report.html, "Entries of the log (1)")));

  // Spectra that are alike at some places (nothing outside the bands): each is known by all of its values.
  const zeros = (d) => new Dataset({ ...d, samples: null, X: d.X.map((v, k) => (k % d.cols >= 40 || (k % d.cols) % 5 === 0 ? 0 : v)) });
  const [flat, flatTest] = [zeros(batchCal), zeros(new Dataset({ ...twins[1], ids: batchCal.ids.slice(0, 12) }))];
  const bands = await template.fit(flat);
  const [strange, ownRows] = await inCell(pageRecord(["X1"], [flat]), async () => [await make(flatTest, {}, flat, bands), await make(flat.take([0, 1, 2]), {}, flat, bands)]);
  check("hidden samples under the IDs of shown ones, with zeros at the same places, are held back; the shown ones are not", strange.heldBack && !quotes.test(timeless(strange)) && !ownRows.heldBack);

  // After the reveal: a log that is left out leaves a trace.
  const quiet = await inCell(open, async () => [await make(twins[0], { confirmation: false }), await make(twins[0], { confirmation: { testResultsShown: true, exposures: [] } }), await make(twins[0], { confirmation: { testResultsShown: true, exposures: open.exposures } }), await make(renumbered(0), { confirmation: false })]);
  const logged = quiet.map((report) => report.checks.filter(({ rule, flagged }) => rule === "log of the page" && flagged).length);
  check("the page's log left out or replaced by another is flagged, and said under Use of the test set; the same log given is not", logged.join() === "1,1,0,0" && quiet.slice(0, 2).every((report) => sectionOf(report.html, "Use of the test set").includes("1 of its 1 entry is not in this report")), logged.join());
  check("... and a log that a script gives is not called the page's own", quiet.slice(1, 3).every((report) => { const text = sectionOf(report.html, "Use of the test set"); return text.includes("The log that was given for this report") && !text.includes("The page's own log"); }));
  check("another value of that name is not the page's", !(await inCell({ testResultsShown: false }, () => make(twins[0]))).heldBack);
}

console.log("\nWhat the report of a calibration refuses\n");
for (const [what, options, words] of [
  ["a section that is none", { sections: ["sumary"] }, /INVALID_OPTION.*"sumary"/],
  ["no section", { sections: [] }, /INVALID_OPTION.*sections/],
  ["an object that is no search (badInputsGiveReportErrors)", { search: {} }, /INVALID_INPUT patworks:report:Search/],
  ["a number for the search", { search: 42 }, /patworks:report:Search.*got 42/],
  ["a number for the bootstrap", { bootstrap: 42 }, /patworks:report:Bootstrap.*got 42/],
  ["a search that is still running", { search: Promise.resolve({}) }, /patworks:report:Search.*write await/],
  ["notes that are no text", { notes: [3] }, /INVALID_OPTION.*notes/],
  ["an empty title", { title: "" }, /INVALID_OPTION.*title/],
  ["an author that is no text", { author: 3 }, /INVALID_OPTION.*author/],
]) {
  const answer = await refusal(() => engine.report.calibration(beerFit, beerCal, beerTest, options));
  check(`${what}: refused`, words.test(answer), answer);
}

console.log("\nDeliberate faults in the evidence\n");
{
  const beerWith = async (was, is) => beerFaults(await (await evidenceWith(was, is))(beerFit, beerCal, beerTest, { crossValidation: beerCV }));
  const found = {
    "the sign of the bias turned": await beerWith("bias: cleaned(s.bias, scale)", "bias: cleaned(-s.bias, scale)"),
    "RMSEC and RMSECV with each other's names": await beerWith('metricsRow("calibration", "RMSEC", cal.y, predicted)', 'metricsRow("calibration", "RMSEC", cal.y, cv.values)'),
    "calibration samples against the limit for new ones": await beerWith('{ cohort: "calibration" }', '{ cohort: "new" }'),
    "one standard error for two": await beerWith("off > 2 * se + 1e-12", "off > 8 * se"),
    "a confirmation that nobody reads": await leaks(await evidenceWith("heldBack: testResultsShown === false", "heldBack: false")),
    "one column left in the held-back copy": await leaks(await evidenceWith("y: new Float64Array(ids.length).fill(NaN), ids", "y: test.y, ids")),
    "names of groups while held back": await leaks(await evidenceWith("else if (test && heldBack) add(", "else if (test && heldBack && !testNames) add(")),
    "a table of groups while held back": await leaks(await evidenceWith("test && theirs.labels && !heldBack", "test && theirs.labels")),
  };
  const pageWith = async (was, is) => pageFaults(await (await reportsWith(was, is)).calibration(beerFit, beerCal, beerTest, beerOptions));
  const leaksWith = async (was, is) => pageLeaks((await reportsWith(was, is)).calibration);
  Object.assign(found, {
    "a tile with the number of another set": await pageWith("`${row.metric}${suffix}`, row.rmse]", "`${row.metric}${suffix}`, metrics[0].rmse]"),
    "two columns of the metrics with each other's names": await pageWith("SEP: row.sep, Bias: row.bias", "SEP: row.bias, Bias: row.sep"),
    "the error of a sample with its sign turned": await pageWith("cleaned(row.predicted - row.reference, scale)", "cleaned(row.reference - row.predicted, scale)"),
    "a page that holds nothing back": await leaksWith("const heldBack = confirmation.heldBack && Boolean(test);", "const heldBack = false;"),
    "the name of the test set on the page": await leaksWith('name: forModel ? name : ""', "name"),
    "the page's record unread": await (async () => ((await inCell(pageRecord(twins[0].ids, [batchCal]), async () => (await reportsWith("ofPage(globalThis.confirmation) ?? ofPage(option)", "ofPage(option)")).calibration(batchFit, batchCal, twins[1]))).heldBack ? [] : ["shown"]))(),
    "samples known by their ID alone": await (async () => ((await inCell(pageRecord(["X1"], [batchCal]), async () => (await reportsWith("k !== undefined && parts[part].marks[k] === mark", "k !== undefined")).calibration(batchFit, batchCal, new Dataset({ ...twins[1], ids: batchCal.ids.slice(0, 12), samples: null })))).heldBack ? [] : ["shown"]))(),
    "a row of cal whose gap was filled taken for a test sample": await (async () => { const number = (d) => new Dataset({ ...d, samples: null, ids: d.ids.map((_, i) => String(i + 1)) }); const [cal, test] = [number(batchCal), number(twins[1])]; const holed = new Dataset({ ...cal, X: cal.X.map((v, k) => (k === 65 ? NaN : v)) }); return (await refusal(async () => (await reportsWith("(is(sameButForGaps, row, cal, atCal) && !is(sameSpectrum, row, test, atTest))", "false")).calibration(await pipeline(pls({ components: 2, missingX: "em" })).fit(holed), cal, test, hidden))) === "no error" ? [] : ["refused"]; })(),
    "a test set that lends its IDs to a model": await (async () => { const number = (d) => new Dataset({ ...d, samples: null, ids: d.ids.map((_, i) => String(i + 1)) }); const [cal, test] = [number(batchCal), number(twins[1])]; return (await refusal(async () => (await reportsWith("(row.data ? is(sameSpectrum, row, cal, atCal) || (is(sameButForGaps, row, cal, atCal) && !is(sameSpectrum, row, test, atTest)) : atCal(row.id) !== undefined)", "atCal(row.id) !== undefined")).calibration(await template.fit(test), cal, test, hidden))) === "no error" ? ["accepted"] : []; })(),
    "what a step says of the test rows": await (async () => (/7654/.test(timeless(await (await reportsWith('text: heldBack ? "there are warnings, which are not given while the test results are held back" : text', "text")).calibration(Object.assign(await template.fit(batchCal), { predict: async (d) => Object.freeze({ ...(await batchFit.predict(d)), warnings: [String(d.groups?.[5])] }) }), batchCal, twins[1], hidden))) ? ["a warning"] : []))(),
  });
  for (const [what, list] of Object.entries(found)) check(`found: ${what}`, list.length > 0);
  const across = await (await evidenceWith("[...folds].filter(([, own]) => own.size > 1)", "[...folds].filter(([, own]) => own.size > 4)"))(batchFit, batchCal, null, { crossValidation: await engine.crossValidate(template, batchCal, { folds: 4 }) });
  check("found: folds that divide a batch without a flag", !flags(across).includes("folds"));
}

// ------------------------------------------------ the report of a classification

console.log("\nThe report of a classification\n");
const { classification } = engine.report;
/** Iris as in web/data/iris.json: the 1st, 3rd ... flower for calibration, the others as test set. */
function readIris() {
  const { study } = JSON.parse(readFileSync(new URL("web/data/iris.json", root), "utf8"));
  const [n, cols] = study.X.shape;
  const all = new Dataset({ name: "iris", axis: Float64Array.of(1, 2, 3, 4), axisName: "", axisUnit: "", X: Float64Array.from(study.X.data), y: new Float64Array(n).fill(NaN), classes: study.y.data.map((k) => study.ClassNames.cells[k - 1]), className: "Species", ids: study.SampleIDs.cells, roles: Array(n).fill("calibration"), sourceRows: range(0, n), source: {} });
  if (cols !== 4) throw new Error("iris has another form");
  return [0, 1].map((odd) => all.take(range(0, n).filter((i) => i % 2 === odd)));
}
const [irisCal, irisTest] = readIris();
const irisModels = { plsda: engine.pipeline(engine.plsda({ components: 3 })), simca: engine.pipeline(engine.simca({ components: 2 })) };
const irisFits = {};
const irisOptions = {};
for (const [name, model] of Object.entries(irisModels)) {
  irisFits[name] = await model.fit(irisCal);
  irisOptions[name] = { crossValidation: await engine.crossValidate(model, irisCal, { foldIds: irisCal.ids.map((_, i) => i % 5) }) };
}
/** A CSV file of a report by the names of its first columns: rows as objects. */
const fileOf = ({ files }, start) => {
  const { names, rows } = csvRows(Object.entries(files).find(([name, text]) => name.endsWith(".csv") && text.startsWith(start))?.[1] ?? "none\n");
  return rows.map((row) => Object.fromEntries(names.map((name, k) => [name, row[k]])));
};
const classTile = (html, label) => blockOf(html, "Classification performance")?.rows.find(([name]) => name === label)?.[1];
/** What on a page of iris is not as scikit-learn, NumPy and SciPy have it. */
function irisFaults(report, name) {
  const faults = [];
  const { names } = reference.classification;
  const wanted = reference.classification[name];
  const text = (v) => (v === null || Number.isNaN(v) ? "–" : String(shownText(v)));
  const { html } = report;
  const perClass = blockOf(html, "Sensitivity, specificity and precision");
  for (const [set, own] of Object.entries(wanted.sets)) {
    if (classTile(html, `Accuracy (${set})`) !== text(own.accuracy)) faults.push(`accuracy of ${set}: ${classTile(html, `Accuracy (${set})`)}`);
    const matrix = blockOf(html, `Confusion matrix: ${set}`);
    const order = [...names, ...(own.confusion.length > 3 ? ["Not assigned"] : [])];
    if (matrix?.names.join() !== ["TrueClass", ...order.map((c) => `Predicted ${c}`)].join()) faults.push(`columns of ${set}: ${matrix?.names}`);
    if (matrix?.rows.map((row) => row.join()).join("/") !== names.map((c, k) => [c, ...own.confusion[k]].join()).join("/")) faults.push(`confusion of ${set}: ${matrix?.rows.join("/")}`);
    names.forEach((c, k) => {
      const row = perClass.rows.find(([one, two]) => one === set && two === c) ?? [];
      const says = [own.confusion[k].reduce((a, b) => a + b), own.sensitivity[k], own.specificity[k], own.precision[k]].map(text).join();
      if (perClass.names.join() !== "Set,Class,N,Sensitivity,Specificity,Precision" || row.slice(2).join() !== says) faults.push(`${c} in ${set}: ${row.slice(2)}, not ${says}`);
      const exact = fileOf(report, "Set,Class").find((one) => one.Set === set && one.Class === c);
      if (!(Math.abs(Number(exact?.Sensitivity) - own.sensitivity[k]) < 1e-12)) faults.push(`sensitivity of ${c} in the file`);
    });
  }
  const label = (c) => (c === "" ? "Not assigned" : c);
  const distances = fileOf(report, "SampleID,Set,TrueClass,PredictedClass,To");
  for (const [set, data] of [["calibration", irisCal], ["test", irisTest]]) {
    const rows = distances.filter((row) => row.Set === set);
    data.ids.forEach((id, i) => {
      const row = rows[i] ?? {};
      if (row.SampleID !== id || row.TrueClass !== data.classes[i] || row.PredictedClass !== label(wanted.predicted[set][i])) faults.push(`the row of ${id}`);
      names.forEach((c, k) => Math.abs(Number(row[`To ${c}`]) - wanted.distances[set][i][k]) <= 1e-7 * Math.max(1, wanted.distances[set][i][k]) || faults.push(`distance of ${id} to ${c}: ${row[`To ${c}`]}, not ${wanted.distances[set][i][k]}`));
    });
  }
  const wrong = [["calibration", irisCal], ["cross-validation", irisCal], ["test", irisTest]].flatMap(([set, data]) => data.ids.flatMap((id, i) => (wanted.predicted[set][i] === data.classes[i] ? [] : [[id, set, data.classes[i], label(wanted.predicted[set][i])].join()])));
  if (blockOf(html, "Misclassified samples")?.rows.map((row) => row.join()).join("/") !== wrong.join("/")) faults.push("the misclassified samples");
  return faults;
}
const irisPages = Object.fromEntries(await Promise.all(Object.keys(irisModels).map(async (name) => [name, await classification(irisFits[name], irisCal, irisTest, irisOptions[name])])));
for (const [name, words] of [["plsda", "scikit-learn's PLS2 and nearest centroid"], ["simca", "PCA by NumPy, limits by SciPy"]]) {
  const faults = irisFaults(irisPages[name], name);
  check(`iris by ${name}: accuracy, confusion matrices, sensitivity, specificity, precision, distances and the misclassified samples under their labels are those of ${words}`, !faults.length, faults.slice(0, 5).join("; "));
}
{
  const { plsda: report, simca } = irisPages;
  check("a flower with the same four values as another is no repeated spectrum: said, not flagged, and no reason to refuse a report that holds back", said(report, "test samples in calibration") === "1 test sample has the same values as a calibration sample (102): with 4 variables that can be chance, or one sample in both sets." && (await classification(irisFits.plsda, irisCal, irisTest, hidden)).heldBack && /held back/.test(await refusal(() => classification(irisFits.plsda, joinedSets(irisCal, irisTest.take(range(0, 30))), irisTest.take(range(0, 30)), hidden))));
  const { html, files } = report;
  const titles = JSON.parse(files["report.json"]).Sections.filter(({ Level }) => Level === 1).map(({ Title }) => Title);
  check("the sections of PATworks' report, in its order, each with how to read it (classificationReportOnIris)", titles.join() === "Summary,Data,Performance,Class distances,Scores,Misclassified samples,Provenance" && times(html, "How to read") === 7, titles.join());
  check("both pages ask for nothing from elsewhere, and have nothing that was not turned into words", [report, simca].every((one) => !unclean(one).length), [report, simca].flatMap(unclean).join("; "));
  check("the checks: how many are misclassified, with a flag, on the page and in checks", said(report, "misclassified") === "3 of 75 test samples are misclassified (listed under Misclassified samples)." && report.checks.every(({ flagged, sentence }) => seen(html).includes(`${flagged ? "Flag: " : ""}${sentence}`)) && flags(report) === "misclassified", JSON.stringify(report.checks));
  check("SIMCA: those in no single class are counted by themselves, of the test set by whether none or several accept them", /^10 of 75 test samples are assigned to no single class and count as misclassified \(\d+ accepted by no class, \d+ by several\)\.$/.test(said(simca, "not assigned")) && blockOf(simca.html, "Assignments per set").rows.map((row) => row.slice(0, 3).join()).join("/") === "calibration,75,66/cross-validation,75,55/test,75,65" && blockOf(simca.html, "Assignments per set").rows[1].slice(3).join() === "–,–" && !blockOf(html, "Assignments per set"), said(simca, "not assigned"));
  const gives = await irisFits.simca.predict(irisTest);
  check("... as the model says it", said(simca, "not assigned").includes(`(${gives.rejected.filter(Boolean).length} accepted by no class, ${gives.ambiguous.filter(Boolean).length} by several)`));
  check("SIMCA has no scores of all samples, which its section says (simcaTwoClass)", sectionOf(simca.html, "Scores").includes("a SIMCA model has one principal component model per class") && simca.notShown.some(({ section, expected }) => section === "Scores" && expected) && !fileOf(simca, "SampleID,Set,TrueClass,PredictedClass,LV1").length);
  const alone = irisCal.select(irisCal.ids.filter((_, i) => irisCal.classes[i] === irisCal.classes[0]));
  const [one, without] = [await classification(await irisModels.simca.fit(alone), alone, null), await classification(irisFits.simca, irisCal, irisTest, { sections: ["scores"] })];
  check("the reason sends the reader to the distances where there are some: in their section, by the name of the section that was not asked for, or not at all", sectionOf(simca.html, "Scores").includes("Class distances gives the distance of each sample") && sectionOf(without.html, "Scores").includes('the section "distances" gives the distance') && sectionOf(one.html, "Scores").includes("no common score space") && !/distance of each sample/.test(sectionOf(one.html, "Scores")), sectionOf(one.html, "Scores"));
  const scores = fileOf(report, "SampleID,Set,TrueClass,PredictedClass,LV1");
  const own = await irisFits.plsda.predict(irisTest);
  check("PLS-DA: the scores of each sample", scores.length === 150 && irisTest.ids.every((id, i) => [1, 2, 3].every((k) => Math.abs(Number(scores[75 + i][`LV${k}`]) - own.scores[3 * i + k - 1]) < 1e-12)));
  check("content has metrics, class metrics and confusion matrices for a script", report.metrics.map(({ set, correct, n }) => `${set} ${correct}/${n}`).join() === "calibration 71/75,cross-validation 71/75,test 72/75" && report.confusion[2].counts.join("/") === "25,0,0/0,24,1/0,2,23" && report.classMetrics.length === 9 && report.name === "classification-report.html" && !report.heldBack);
  const before = asText([irisFits.plsda, irisCal, irisTest]);
  const again = await classification(irisFits.plsda, irisCal, irisTest, irisOptions.plsda);
  check("made again it is the same but for the time; the model and the data are left as they were", timeless(again) === timeless(report) && asText([irisFits.plsda, irisCal, irisTest]) === before);
  const part = await classification(irisFits.simca, irisCal, irisTest, { sections: ["performance", "summary"], author: "QC lab", title: "Iris", notes: ["a **note**"] });
  check("sections, title, author and notes", JSON.parse(part.files["report.json"]).Sections.map(({ Title }) => Title).join() === "Summary,Performance" && part.html.includes("<h1>Iris</h1>") && part.html.includes("QC lab") && part.html.includes("a <strong>note</strong>") && !part.notShown.length, JSON.stringify(part.notShown));
}

/** simulateClasses of ReportRobustnessTest.m without its random numbers: a band per class, `apart` 0: the first two have the same. */
function grown(sizes, more = {}, { apart = 1, from = 0 } = {}) {
  const kinds = sizes.flatMap((n, k) => Array(n).fill(k));
  const base = made(kinds.length, {}, from);
  const p = base.cols;
  const centres = [1350, apart ? 1650 : 1350, 2050];
  const X = Float64Array.from({ length: kinds.length * p }, (_, at) => {
    const [i, j] = [Math.floor(at / p), at % p];
    return 0.02 * base.X[at] + 0.3 * (1 + 0.1 * Math.sin(7 * i)) * Math.exp(-(((base.axis[j] - centres[kinds[i]]) / 90) ** 2));
  });
  return new Dataset({ ...base, X, y: new Float64Array(kinds.length).fill(NaN), responseName: "", responseUnit: "", classes: kinds.map((k) => ["Alpha", "Beta", "Gamma"][k]), className: "Class", ...more });
}
{
  // The cases of ReportRobustnessTest.m for the classifiers that are here; its missing labels cannot be made (a dataset has all or none).
  const three = grown([16, 16, 16]);
  const [cal3, test3] = [0, 1].map((odd) => three.take(range(0, 48).filter((i) => i % 2 === odd)));
  const { plsda, simca, knn, svmda, discriminantAnalysis, randomForestClassifier, gradientBoostingClassifier } = engine;
  const two = grown([24, 24]);
  const [cal2, test2] = [0, 1].map((odd) => two.take(range(0, 48).filter((i) => i % 2 === odd)));
  const strange = grown([20, 20, 5]);
  const pick = (d, ...parts) => d.take(parts.flatMap(([a, b]) => range(a, b)));
  const numeric = (d) => new Dataset({ ...d, classes: d.classes.map((c) => ["Alpha", "Beta", "Gamma"].indexOf(c) + 1) });
  const four = (d) => new Dataset({ ...d, axis: Float64Array.of(1, 2, 3, 4), axisName: "", axisUnit: "", X: Float64Array.from({ length: d.rows * 4 }, (_, k) => Math.sin(k * k) + (d.classes[Math.floor(k / 4)] === "Alpha" ? 0 : 3)) });
  const alike = grown([20, 18, 8], {}, { apart: 0 });
  const names = range(0, 48).map((i) => `B${(i % 4) + 1}`);
  const lots = two.withSamples([{ name: "Batch", values: names }]);
  const [calB, testB] = [false, true].map((held) => lots.take(range(0, 48).filter((i) => (names[i] === "B4") === held)));
  const bare = new Dataset({ axis: Float64Array.from({ length: 60 }, (_, j) => j + 1), X: cal2.X, y: cal2.y, classes: cal2.classes, ids: cal2.ids, roles: cal2.roles, sourceRows: cal2.sourceRows });
  const model = (step, ...before) => engine.pipeline(...before, step);
  const cases = {
    plsdaTwoClass: [model(plsda({ components: 2 })), cal2, test2, ["Accuracy (cross-validation)", "Confusion matrix: cross-validation", "Samples are treated as independent"], [], { folds: 4 }],
    plsdaThreeClassImbalanced: [model(plsda({ components: 3 })), pick(grown([28, 18, 7]), [0, 20], [28, 40], [46, 50]), pick(grown([28, 18, 7]), [20, 28], [40, 46], [50, 53]), ["Gamma"]],
    simcaTwoClass: [model(simca({ components: 2 })), pick(strange, [0, 14], [20, 34]), pick(strange, [14, 20], [34, 45]), ["5 test samples belong to a class the model was not trained on (Gamma): they cannot be classified correctly", "Assignments per set", "assigned to no single class", "a SIMCA model has one principal component model per class"]],
    simcaThreeClass: [model(simca({ components: 2 })), cal3, test3, ["To Alpha", "accepted by a class whose distance is at most 1"]],
    simcaOverlappingClasses: [model(simca({ components: 2 })), pick(alike, [0, 14], [20, 32], [38, 43]), pick(alike, [14, 20], [32, 38], [43, 46]), ["Assignments per set", "assigned to no single class", "by several)"]],
    svmda: [model(svmda({})), cal3, test3, ["class distances are given for SIMCA and PLS-DA models", "scores are given for models with one set of latent variables", "SVMDA"]],
    randomForestClasses: [model(randomForestClassifier({ numTrees: 10 })), cal3, test3, ["class distances are given for SIMCA and PLS-DA models", "RandomForest"], [], { folds: 4 }],
    gradientBoostingClasses: [model(gradientBoostingClassifier({ numTrees: 10 }), snv()), cal3, test3, ["scores are given for models with one set of latent variables"], [], { folds: 4 }],
    knnNumericLabels: [model(knn({ neighbors: 3 })), numeric(cal3), numeric(test3), ["Predicted 1", "KNN", "neighbors"]],
    discriminantFourVariables: [model(discriminantAnalysis({})), four(cal2), four(test2), ["unusual variable profiles or overlapping classes", "DiscriminantAnalysis"]],
    testWithoutClasses: [model(plsda({ components: 3 })), cal3, new Dataset({ ...test3, classes: null, className: null, name: "New samples" }), ["The test set is predicted but not scored: it has no true classes", "Predicted classes of the test set (no true classes to compare with)", "No true class", "no scored test set"], ["Accuracy (test)", "Held back"]],
    unseenTestClass: [model(plsda({ components: 2 })), pick(strange, [0, 14], [20, 34]), pick(strange, [14, 20], [34, 45]), ["5 test samples belong to a class the model was not trained on (Gamma)"]],
    classAbsentFromTest: [model(plsda({ components: 2 })), cal2, test2.take(range(0, 6)), ["The test set has no samples of Beta, so its sensitivity is not tested", GAP]],
    barePLSDA: [model(plsda({ components: 2 })), bare, null, ["Accuracy is from the calibration set only", "Samples are treated as independent", "calibration accuracy is optimistic because"], ["accuracy on the test set", "test samples should fall"]],
    pipelinePLSDA: [model(plsda({ components: 3 }), snv()), cal3, test3, ["SNV + PLSDA (3 components)"]],
    plsdaBatches: [model(plsda({ components: 2 })), calB, testB, ["The calibration samples form 3 groups by Batch", "The test set holds 1 whole group that is not in the calibration set (B4)", "Cross-validation kept every group in one fold"], [], { foldIds: calB.ids.map((id) => ["B1", "B2", "B3"].indexOf(names[two.ids.indexOf(id)])) }],
  };
  for (const [name, [template, cal, test, phrases, absent = [], folds]] of Object.entries(cases)) {
    const fitted = await template.fit(cal);
    const report = await classification(fitted, cal, test, folds ? { crossValidation: await engine.crossValidate(template, cal, folds) } : {});
    const text = seen(report.html.split("</head>")[1]);
    const faults = [...phrases.filter((phrase) => !text.toLowerCase().includes(phrase.toLowerCase())).map((phrase) => `lacks ${phrase}`), ...absent.filter((phrase) => text.includes(phrase)).map((phrase) => `has ${phrase}`), ...unclean(report)];
    for (const [set, data] of [["calibration", cal], ["test", test]]) {
      if (!data) continue;
      const { labels } = await fitted.predict(data);
      const wanted = data.classes && String(shownText(data.classes.filter((c, i) => c === labels[i]).length / data.rows));
      if (classTile(report.html, `Accuracy (${set})`) !== (wanted ?? undefined)) faults.push(`accuracy of ${set}: ${classTile(report.html, `Accuracy (${set})`)}, not ${wanted}`);
      const rows = fileOf(report, "SampleID,Set,TrueClass,PredictedClass").filter((row) => row.Set === set);
      if (rows.map(({ PredictedClass }) => PredictedClass).join() !== Array.from(labels, (l) => l ?? "Not assigned").join()) faults.push(`predicted classes of ${set}`);
    }
    const called = { plsda: `PLSDA (${template.steps.at(-1).components} components)`, simca: "SIMCA", knn: "KNN", discriminantAnalysis: "DiscriminantAnalysis", SVMDA: "SVMDA", RandomForestClassifier: "RandomForest", GradientBoostingClassifier: "GradientBoosting" }[template.steps.at(-1).op];
    if (!called || !blocksOf(report.html).some(({ rows }) => rows.some(([one, two]) => one === "Model" && two === (template.steps.length > 1 ? `SNV + ${called}` : called)))) faults.push(`the model is not called ${called}`);
    faults.push(...report.figures.flatMap(({ caption, figure }) => (faultOf(figure) ? [`${caption}: ${faultOf(figure)}`] : [])));
    check(`the case ${name}: its accuracy and classes by predict(), its sentences, nothing unexpected`, !faults.length, faults.slice(0, 5).join("; "));
  }

  // classificationReportKeepsClassesAbsentFromTheTestSet of ReportTest.m.
  const predicted = (await irisFits.plsda.predict(irisTest)).labels;
  const only = irisTest.take(range(0, 75).filter((i) => irisTest.classes[i] === "setosa" && predicted[i] === "setosa"));
  const perClass = async (test) => blockOf((await classification(irisFits.plsda, irisCal, test)).html, "Sensitivity, specificity and precision").rows.filter(([set]) => set === "test").map((row) => row.slice(2).join()).join("/");
  check("a test set of one class: the others have no sensitivity, not 0", (await perClass(only)) === `${only.rows},1,–,1/0,–,1,–/0,–,1,–`, await perClass(only));
  const relabelled = new Dataset({ ...only, classes: only.classes.map(() => "versicolor") });
  check("... and the same flowers under another class: that one is never found, which is flagged", (await perClass(relabelled)) === `0,–,0,0/${only.rows},0,–,–/0,–,1,–` && flags(await classification(irisFits.plsda, irisCal, relabelled)).includes("class never found"), await perClass(relabelled));

  // Any classifier that a branch adds: what it needs is `classes` and predict().
  const forest = { axis: cal3.axis, classes: ["Alpha", "Beta", "Gamma"], modelType: "RandomForest", trainIds: cal3.ids, steps: [{ op: "RandomForest", numTrees: 10 }], predict: async (d) => ({ labels: d.classes ?? Array(d.rows).fill("Alpha"), probabilities: new Float64Array(3 * d.rows) }) };
  const trees = await classification(forest, cal3, test3);
  check("a classifier that this file does not name: what it lacks is said, the rest is there", classTile(trees.html, "Accuracy (test)") === "1" && !unclean(trees).length && trees.notShown.filter(({ expected }) => expected).length === 2 && said(trees, "misclassified") === "Every test sample is classified correctly.", JSON.stringify(trees.notShown));
  const other = await classification(irisFits.plsda, irisCal, new Dataset({ ...irisTest, className: "Colour" }));
  check("a test set whose classes have another name is compared by the labels, and flagged", said(other, "name of the classes") === "The classes of the test set are called Colour, those of the calibration set Species: they are compared by their labels." && other.metrics.length === 2);
  const hinted = await classification(irisFits.plsda, irisCal, new Dataset({ ...irisTest, classes: null, className: null }).withSamples([{ name: "species", values: irisTest.classes }]));
  check("a test set that has them in a column: how to use it", said(hinted, "test results").includes('though a column species: withClasses(test, "species") makes them of it'), said(hinted, "test results"));
  const fewer = await engine.crossValidate(irisModels.plsda, irisCal, { folds: 5 });
  const wrongCount = await classification(await engine.pipeline(engine.plsda({ components: 2 })).fit(irisCal), irisCal, null, { crossValidation: fewer });
  check("a cross-validation of another number of components is flagged", /^The cross-validation is of 3 components, the model has 2/.test(said(wrongCount, "components")));
  const pooled = await classification(irisFits.plsda, irisCal, null, { crossValidation: { pooledPredictions: { ids: irisCal.ids.slice(0, 2), labels: ["setosa", "setosa"] }, pooledSampleIndices: [0, 1] } });
  check("one without a single prediction for each sample is named and not scored", pooled.metrics.length === 1 && /gives no single prediction for each calibration sample/.test(said(pooled, "cross-validation")));
}
{
  // Names that a user chooses: hostile, too long, alike when cut, and those of the page itself.
  const evil = `</td></section><script>alert(1)</script><img src=x onerror=alert(1)> **"'&amp;`;
  const long = "a class with a name that is much too long for the head of a column, ";
  const labels = [evil, "=1+1", `${long}one`, `${long}two`, "Not assigned", "__proto__"];
  const rough = (n, from) => new Dataset({ ...made(n, {}, from), name: evil, className: evil, axisName: evil, classes: range(0, n).map((i) => labels[i % 6]), ids: range(0, n).map((i) => (i ? `${evil}${i + from}` : `=${from}`)), groups: range(0, n).map((i) => (i % 2 ? evil : "@g")), groupName: evil });
  const [cal, test] = [rough(36, 0), rough(12, 36)];
  const report = await classification(await engine.pipeline(engine.simca({ components: 1 })).fit(cal), cal, test, { title: evil, author: evil, notes: evil });
  const text = seen(report.html.split("</head>")[1]);
  check("hostile names of classes, samples, groups and data are shown as they are written, and nothing of them runs", !reaches(report.html).length && !/<(?:script|img)\b/i.test(report.html) && times(text, evil) > 60, `${times(text, evil)} times`);
  const matrix = csvRows(Object.values(report.files).find((file) => file.startsWith("TrueClass,")));
  check("every class has a column of its own, also those with one name once it is cut, one called Not assigned, and __proto__", matrix.names.length === 1 + 6 + 1 && new Set(matrix.names).size === 8 && matrix.names.includes("Predicted Not assigned_1") && matrix.rows.reduce((sum, row) => sum + row.slice(1).reduce((a, b) => a + Number(b), 0), 0) === 36, matrix.names.join("|"));
  check("... and in the files a formula has an apostrophe in front", matrix.rows.some(([name]) => name === "'=1+1") && fileOf(report, "SampleID,Set").some(({ SampleID }) => SampleID === "'=0"));
}

console.log("\nA report of a classification while the results are held back\n");
const named = new Dataset({ ...batchCal, classes: batchCal.ids.map((_, i) => ["A0", "A1"][i % 2]), className: "Quality of the lot" });
const classTemplate = engine.pipeline(snv(), engine.plsda({ components: 2 }));
const classFit = await classTemplate.fit(named);
const classCV = await engine.crossValidate(classTemplate, named, { folds: 4 });
/** pageLeaks() asks for the report of a calibration: here is that of a classification for it. */
const asClasses = (report) => (_, __, test, { crossValidation, ...options }) => report(classFit, named, test, { ...options, ...(crossValidation ? { crossValidation: classCV } : {}) });
const classLeaks = (report) => pageLeaks(asClasses(report));
{
  // (The class column of the twins is called Quality, which the page must not know.)
  const found = await classLeaks(classification);
  check("two test sets that differ only in their classes, references, groups and other columns give the same page and files, to the byte", !found.filter((one) => !/Quality(?: |%20)of(?: |%20)the(?: |%20)lot/.test(one)).length, found.join("; "));
  const open = await Promise.all(twins.map((twin) => classification(classFit, named, twin, shownNow)));
  check("... and not once they are shown", timeless(open[0]) !== timeless(open[1]) && open.every((report) => classTile(report.html, "Accuracy (test)") !== undefined));
  const blind = await classification(classFit, named, twins[1], hidden);
  const words = "Held back: the true classes of the test set were not used for this report.";
  check("it says so under the title, in Summary, Data, Performance, Misclassified samples and Provenance, in notShown, heldBack and the name", seen(/<p class="pw-subtitle">.*?<\/p>/.exec(blind.html)[0]).includes(words) && ["Summary", "Data", "Performance", "Misclassified samples", "Use of the test set"].every((heading) => sectionOf(blind.html, heading).includes(words)) && blind.heldBack && blind.name === "classification-report-blind.html" && blind.notShown.some(({ item, expected }) => /of the test set/.test(item) && expected));
  check("no accuracy, no matrix and no class of the test set; its predicted classes are there, as of any new sample", classTile(blind.html, "Accuracy (test)") === undefined && !blockOf(blind.html, "Confusion matrix: test") && blind.metrics.length === 1 && blockOf(blind.html, "Predicted classes of the test set (the true classes are held back)") && fileOf(blind, "SampleID,Set,TrueClass,PredictedClass").filter((row) => row.Set === "test").every((row) => row.TrueClass === "" && /^A[01]$/.test(row.PredictedClass)) && !blockOf(blind.html, "Samples per class").names.includes("Test"));
  const byPage = await inCell(pageRecord(twins[0].ids, [batchCal]), () => classLeaks((model, cal, test, { confirmation, ...options }) => classification(model, cal, test, options)));
  check("the page's record alone does the same", !byPage.filter((one) => !/Quality(?: |%20)of(?: |%20)the(?: |%20)lot/.test(one)).length, byPage.join("; "));
  const all = new Dataset({ ...joinedSets(batchCal, twins[1]), classes: [...named.classes, ...twins[1].classes.map((_, i) => ["A0", "A1"][i % 2])], className: "Quality" });
  for (const [what, run, words2] of [
    ["test samples among those of the calibration", () => classification(classFit, all, twins[1], hidden), /cal holds the spectra of 12 test samples .*held back/],
    ["a model that was fitted on them", async () => classification(await classTemplate.fit(all), named, twins[1], hidden), /fitted on 12 rows with the IDs of test samples .*held back/],
  ]) {
    const answer = await refusal(run);
    check(`${what}: refused`, words2.test(answer), answer);
  }
}

console.log("\nWhat the report of a classification refuses\n");
for (const [what, run, words] of [
  ["a number for the model", () => classification(3, irisCal), /patworks:report:Model/],
  ["a template", () => classification(irisModels.plsda, irisCal), /patworks:report:NotFitted/],
  ["a model that is still being fitted", () => classification(irisModels.plsda.fit(irisCal), irisCal), /patworks:report:Model.*write await/],
  ["a model that predicts numbers", () => classification(beerFit, beerCal), /UNSUPPORTED_MODEL patworks:report:NotClassifier.*report\.calibration\(\)/],
  ["cal without classes", () => classification(irisFits.plsda, new Dataset({ ...irisCal, classes: null })), /NO_CLASSES patworks:report:NoClasses.*withClasses/],
  ["a column that is not there", () => classification(irisFits.plsda, irisCal, null, { groupColumn: "NoSuchColumn" }), /patworks:report:GroupColumn/],
  ["a test set of other width", () => classification(irisFits.plsda, irisCal, irisTest.window(1, 2)), /patworks:report:Data/],
  ["another object for the cross-validation", () => classification(irisFits.plsda, irisCal, null, { crossValidation: { other: 1 } }), /patworks:report:CrossValidation/],
  ["that of a regression", () => classification(irisFits.plsda, irisCal, null, { crossValidation: beerCV }), /patworks:report:CrossValidation.*for a classifier/],
  ["that of other samples", async () => classification(irisFits.plsda, irisCal, null, { crossValidation: await engine.crossValidate(irisModels.plsda, irisTest, { folds: 5 }) }), /patworks:report:CrossValidation.*its sample 1 is 2, that of cal 1/],
  ["a section that is none", () => classification(irisFits.plsda, irisCal, null, { sections: ["pipeline"] }), /INVALID_OPTION.*"distances"/],
  ["units, which classes have none of", () => classification(irisFits.plsda, irisCal, null, { units: "g" }), /INVALID_OPTION.*units/],
]) {
  const answer = await refusal(run);
  check(`${what}: refused`, words.test(answer), answer);
}

console.log("\nDeliberate faults in the report of a classification\n");
{
  const irisWith = async (was, is, name = "plsda") => irisFaults(await (await reportsWith(was, is)).classification(irisFits[name], irisCal, irisTest, irisOptions[name]), name);
  const leaksIn = async (was, is) => (await classLeaks((await reportsWith(was, is)).classification)).filter((one) => !/Quality(?: |%20)of(?: |%20)the(?: |%20)lot/.test(one));
  for (const [what, list] of Object.entries({
    "sensitivity and precision with each other's names": await irisWith("sensitivity: ratio(found, own)", "sensitivity: ratio(found, called)"),
    "true classes in the columns": await irisWith("counts[place.get(label)][place.get(predicted[i])]++", "counts[place.get(predicted[i])][place.get(label)]++"),
    "not assigned left out of the specificity": await irisWith("const total = sum(counts.map(sum));", "const total = sum(counts.map((row) => sum(row.slice(0, 3))));", "simca"),
    "the accuracy of another set": await irisWith("accuracy: correct / truth.length", "accuracy: correct / 74"),
    "Q alone as the distance": await irisWith("both: Math.max", "both: (a) => a", "simca"),
    "a cross-validation taken for the calibration": await irisWith("predicted: cv.values }", "predicted: texts(ofCal.labels) }", "simca"),
    "a report that holds nothing back": await leaksIn("const heldBack = confirmation.heldBack && Boolean(test);", "const heldBack = false;"),
    "the classes left in the held-back copy": await leaksIn("responseUnit: \"\", X, y: new", "responseUnit: \"\", classes: test.classes, className: test.className, X, y: new"),
  })) check(`found: ${what}`, list.length > 0);
}

// ------------------------------------------------ the report of a validation

console.log("\nThe report of a validation\n");
{
  const { writeValidationReport, crossValidate, makeSplits, gridSearch, nestedValidate, regressionStatistics } = engine;
  /** A CSV file of a report by its name, as objects: a number where the cell is one. */
  const table = ({ files }, name) => {
    const { names, rows } = csvRows(files[name] ?? "none\n");
    return rows.map((row) => Object.fromEntries(names.map((key, k) => [key, row[k] !== "" && !Number.isNaN(Number(row[k])) ? Number(row[k]) : row[k]])));
  };
  const column = (rows, key) => rows.map((row) => row[key]).join();
  const json = (report) => JSON.parse(report.files["validation.json"]);
  const said = (report) => seen(report.html.split("</head>")[1]);
  const held = (ids, values, more = {}) => ({ ids, values: Float64Array.from(values), responseName: "", responseUnit: "", ...more });
  const small = (y, ids, more = {}) => new Dataset({ name: "made", axis: [1, 2], axisName: "", axisUnit: "", responseName: "", responseUnit: "", X: Float64Array.from({ length: 2 * ids.length }, (_, k) => k), y: Float64Array.from(y), ids, roles: Array(ids.length).fill("calibration"), sourceRows: range(0, ids.length), source: {}, ...more });

  // repeatedResult of ValidationReportTest.m in the form of this API: rows from 0.
  const ids = ["cal-1", "cal-2", "sample,three", "cal-4", "future"];
  const five = small([1, 2, 3, 4, 5], ids, { groups: ["1", "1", "2", "2", "3"] });
  const repeatedRun = { method: "splits", splits: [{ trainIndices: [3, 0], testIndices: [2, 1] }, { trainIndices: [0], testIndices: [2] }], foldIds: null, testCounts: [0, 1, 2, 0, 0], scoring: "rmse", foldScores: [Math.sqrt(2 / 3), 2], meanScore: (Math.sqrt(2 / 3) + 2) / 2, pooledScore: Math.SQRT2, predictions: null, splitPredictions: [held([ids[2], ids[1]], [4, 2]), held([ids[2]], [5])], pooledPredictions: held([ids[2], ids[1], ids[2]], [4, 2, 5]), pooledSampleIndices: [2, 1, 2] };
  const repeated = await writeValidationReport(repeatedRun, five, { title: "<checks & scores>" });
  const [pred, rows, member, scores] = ["predictions.csv", "samples.csv", "membership.csv", "fold-scores.csv"].map((name) => table(repeated, name));
  check("PATworks' repeatedTestsAndUnusedRowsSurviveCSV: its rows, counted from 1, in the order of the splits", column(pred, "OriginalRow") === "3,2,3" && column(pred, "SampleID") === [2, 1, 2].map((i) => ids[i]).join() && column(pred, "Group") === "2,1,2" && column(pred, "Observed1") === "3,2,3" && column(pred, "Predicted1") === "4,2,5" && column(rows, "TestAppearances") === "0,1,2,0,0" && column(rows, "TrainAppearances") === "2,0,0,1,0" && column(rows, "WasTested") === "0,1,1,0,0" && column(member, "OriginalRow") === "4,1,3,2,1,3" && column(member, "Position") === "1,2,1,2,1,1" && column(member, "Role") === "train,train,test,test,train,test" && scores.every(({ Score }, k) => Math.abs(Score - repeatedRun.foldScores[k]) < 1e-12) && repeated.html.includes("&lt;checks &amp; scores&gt;"), JSON.stringify([pred, member]));
  check("... and its counts and scores in validation.json", json(repeated).NeverTested === 3 && json(repeated).RepeatedTestRows === 1 && json(repeated).TestAppearances === 3 && json(repeated).PooledScore === Math.SQRT2 && json(repeated).MeanFoldScore === repeatedRun.meanScore && json(repeated).ModelRefitted === false && said(repeated).includes("3 rows were never tested. 1 row was tested more than once."));
  check("the page asks for nothing from elsewhere, and its links hold the files", !reaches(repeated.html).length && repeated.tables.every((name) => linked(repeated.html, name) === repeated.files[name]) && Object.keys(repeated.files).join() === "validation.html,validation.json,fold-scores.csv,predictions.csv,samples.csv,membership.csv" && repeated.files["validation.html"] === repeated.html && !/\b(?:NaN|undefined|null)\b/.test(said(repeated)), Object.keys(repeated.files).join());

  // nestedResult: inner splits by their places in the outer training rows.
  const four = small([1, 2, 3, 4], ["a", "b", "c", "d"]);
  const inner = [{ trainIndices: [0], testIndices: [1] }, { trainIndices: [1], testIndices: [0] }];
  const chose = (k) => ({ results: [], bestParameters: { components: k, setting: Math.sin }, optimalIndex: 4, scoreTolerance: 0.05, optimalAtUpperComponentLimit: true, bestEstimator: { handle: { free() {} }, modelType: "pls1" } });
  const nestedRun = { outerFolds: [{ trainIds: ["c", "a"], testIds: ["d", "b"], innerSplits: inner, search: chose(2) }, { trainIds: ["d", "b"], testIds: ["c", "a"], innerSplits: inner, search: chose(3) }], foldScores: [0, 0], meanScore: 0, pooledScore: 0, score: 0, scoring: "mae", aggregation: "pooled", foldIds: [1, 0, 1, 0], predictions: held(["a", "b", "c", "d"], [1, 2, 3, 4]) };
  const nested = await writeValidationReport(nestedRun, four);
  const first = table(nested, "inner-membership.csv").filter((row) => row.OuterFold === 1 && row.Fold === 1);
  const settings = json(nested).SelectedSettings;
  check("PATworks' nestedInnerMapsUseOuterTrainingOrderAndRetainSettings: inner folds by the rows of the dataset, the settings of each outer fold, no engine object", column(first, "OriginalRow") === "3,1" && column(first, "Role") === "train,test" && settings[0].Parameters.BestParameters.components === 2 && settings[1].Parameters.BestParameters.components === 3 && settings[0].Parameters.BestParameters.setting.Function === "sin" && settings[1].Parameters.OptimalAtUpperComponentLimit === true && settings[0].EstimatorClass === "pls1" && !/free|handle/.test(nested.files["validation.json"]) && column(table(nested, "predictions.csv"), "OriginalRow") === "4,2,3,1" && json(nested).InnerMembershipFile === "inner-membership.csv", JSON.stringify(settings));

  // Fold ids that are no count, and labels.
  const labelled = small([0, 0, 0, 0], ["a", "b", "c", "d"], { classes: ["B", "A", "B", "B"], className: "Kind" });
  const old = await writeValidationReport({ results: [], bestIndex: 1, bestParameters: { setting: Math.sin }, foldIds: [9, 2, 9, 2], scoring: "accuracy", bestCV: { foldScores: [0.5, 1], meanScore: 0.75, predictions: { ids: ["a", "b", "c", "d"], labels: ["B", "A", "B", "A"] } } }, labelled);
  check("PATworks' completedSearchWithOldFoldIDsKeepsClassifierLabels: folds in the order of their ids, labels as they are", column(table(old, "predictions.csv"), "OriginalRow") === "2,4,1,3" && column(table(old, "predictions.csv"), "Observed1") === "A,B,B,B" && column(table(old, "predictions.csv"), "Predicted1") === "A,A,B,B" && column(table(old, "fold-scores.csv"), "FoldValue") === "2,9" && json(old).PooledScore === null && json(old).Type === "selected search candidate");

  // Runs of the engine.
  const cal = made(24, { groups: range(0, 24).map((i) => `B${i >> 2}`), groupName: "Batch" });
  const cv = await crossValidate(template, cal, { folds: 4 });
  const [plain, scored] = [cv, await crossValidate(template, cal, { folds: 4, scoring: "rmse" })];
  const [own, theirs] = await Promise.all([plain, scored].map((run) => writeValidationReport(run, cal)));
  check("a run without scores of its folds: worked out here as crossValidate({ scoring }) has them, which is said", table(own, "fold-scores.csv").every(({ Score }, k) => Math.abs(Score - scored.foldScores[k]) < 1e-12) && Math.abs(json(own).PooledScore - scored.pooledScore) < 1e-12 && json(own).FoldScoresWorkedOutHere && !json(theirs).FoldScoresWorkedOutHere && said(own).includes("it is worked out here from the predictions"));
  const counted = (report, role) => { const n = Array(24).fill(0); table(report, "membership.csv").filter((row) => row.Role === role).forEach((row) => n[row.OriginalRow - 1]++); return n.join(); };
  check("the counts of samples.csv are those of membership.csv, counted again", column(table(own, "samples.csv"), "TrainAppearances") === counted(own, "train") && column(table(own, "samples.csv"), "TestAppearances") === counted(own, "test") && column(table(own, "samples.csv"), "Group") === cal.groups.join());
  const design = await makeSplits(24, { method: "kfold", numFolds: 4, numRepeats: 2 });
  const twice = await crossValidate(template, cal, { splits: design });
  const byRepeat = await writeValidationReport(twice, cal, { splits: design });
  const squares = table(byRepeat, "predictions.csv").reduce((sum, row) => sum + (row.Observed1 - row.Predicted1) ** 2, 0);
  check("repeated folds, with the repeat of each when the design is given: every prediction, and their error", table(byRepeat, "predictions.csv").length === 48 && column(table(byRepeat, "fold-scores.csv"), "Repeat") === "1,1,1,1,2,2,2,2" && column(table(byRepeat, "fold-scores.csv"), "FoldInRepeat") === "1,2,3,4,1,2,3,4" && Math.abs(Math.sqrt(squares / 48) - twice.pooledScore) < 1e-12);
  const line = made(14);
  const time = await makeSplits(14, { method: "time", numFolds: 2, initialTrainSize: 4, testSize: 3, gap: 1 });
  const inTime = await crossValidate(template, line, { splits: time });
  const timed = await writeValidationReport(inTime, line);
  check("PATworks' chronologicalGapAndNeverTestedRowsArePreserved", !table(timed, "membership.csv").some((row) => row.Fold === 1 && row.OriginalRow === 5) && column(table(timed, "predictions.csv"), "OriginalRow") === "6,7,8,9,10,11" && table(timed, "samples.csv").flatMap((row) => (row.TestAppearances ? [] : [row.OriginalRow])).join() === "1,2,3,4,5,12,13,14");
  const gaps = { splits: time.splits.map((split, k) => ({ ...split, gapIndices: [[4], [7]][k].filter((i) => !split.trainIndices.includes(i) && !split.testIndices.includes(i)) })) };
  check("... the rows of a gap, where the design names them", table(await writeValidationReport(inTime, line, { splits: gaps }), "membership.csv").filter(({ Role }) => Role === "gap").map((row) => `${row.Fold}:${row.OriginalRow}`).join() === "1:5,2:8");
  const listed = (list, parts) => ({ splits: list.map((split) => Object.fromEntries(parts.map((part) => [part, split[part]]))) });
  const BOTH = ["trainIndices", "testIndices"];
  const spaced = await makeSplits(24, { method: "group-time", groups: cal.groups, numFolds: 2, gap: 1 });
  const inGroups = await crossValidate(template, cal, { splits: spaced });
  const gapRows = async (more) => table(await writeValidationReport(inGroups, cal, more), "membership.csv").filter(({ Role }) => Role === "gap").map((row) => `${row.Fold}:${row.OriginalRow}`).join();
  const spacedRows = spaced.splits.flatMap(({ gapIndices }, k) => gapIndices.map((i) => `${k + 1}:${i + 1}`)).join();
  check("... those that the run itself names, also beside a design that names none", spacedRows.length > 0 && (await gapRows({})) === spacedRows && (await gapRows({ splits: listed(spaced.splits, BOTH) })) === spacedRows);
  const numbered = { ...twice, splits: design.splits };
  check("... and the repeats of a run that names them", column(table(await writeValidationReport(numbered, cal, { splits: listed(design.splits, BOTH) }), "fold-scores.csv"), "Repeat") === "1,1,1,1,2,2,2,2");

  // Scores and reference values that belong together (sameObserved() of writeValidationReport.m).
  const moved = new Dataset({ ...cal, y: cal.y.map((v) => v + 40) });
  const heavy = { sampleWeights: Float64Array.from(cal.y, (_, i) => 1 + (i % 3)) };
  const flagOf = async (run, data) => /Flag: The score that the run states is not that of its predictions/.test(said(await writeValidationReport(await run, data)));
  check("a weighted run is taken, and flagged, as a result does not say that it is; one without weights is not", (await flagOf(crossValidate(template, cal, { folds: 4, ...heavy }), cal)) && (await flagOf(crossValidate(template, cal, { folds: 4, scoring: "r2", ...heavy }), cal)) && !(await flagOf(cv, cal)) && !(await flagOf(scored, cal)) && !(await flagOf(twice, cal)) && !(await flagOf(crossValidate(template, cal, { folds: 4, scoring: "mae" }), cal)));
  const ratio = await writeValidationReport(await crossValidate(template, cal, { folds: 4, scoring: "rpdsep" }), cal);
  check("a ratio says what it divides by", said(ratio).includes("Score: RPDCV (SD/SEP)") && json(ratio).Scoring === "rpdsep");

  // Rows without every reference are predicted and not scored (missingY: "omit").
  const pairOf = (holes) => { const { y, responseName, responseUnit, ...rest } = { ...cal }; return new Dataset({ ...rest, Y: Float64Array.from({ length: 48 }, (_, k) => (holes.includes(k) ? NaN : k % 2 ? 60 - 2 * y[k >> 1] + Math.sin(k) : y[k >> 1])), responseNames: ["Protein", "Moisture"], responseUnits: ["%", "%"] }); };
  const partly = pipeline(snv(), pls({ components: 2, missingY: "omit" }));
  const holed = pairOf([0, 11, 12, 13, 47]);
  for (const [what, how] of Object.entries({ "in folds": { folds: 4 }, "leave-one-out, where some folds have no score": { method: "loo" }, "repeated": { splits: design }, "in part": { splits: await makeSplits(24, { method: "holdout", testFraction: 0.4, numRepeats: 3 }) } })) {
    const [bare, named, absolute] = [await crossValidate(partly, holed, how), await crossValidate(partly, holed, { ...how, scoring: "rmse" }), await crossValidate(partly, holed, { ...how, scoring: "mae" })];
    const reports = await Promise.all([bare, named, absolute].map((run) => writeValidationReport(run, holed)));
    const [mine, wanted] = [table(reports[0], "fold-scores.csv"), named.foldScores];
    check(`two responses with missing references, ${what}: taken without a flag, with the scores of crossValidate(), and what is not scored is said`, reports.every((report) => !report.checks.length && json(report).RowsNotScored === 4 && said(report).includes("4 rows lack a reference value of one response or more: the scores of the run leave such a row out, and the tables count it for the responses that it has.")) && mine.every(({ Score }, k) => (Number.isNaN(wanted[k]) ? Score === "NaN" : Math.abs(Score - wanted[k]) < 1e-12)) && Math.abs(json(reports[0]).PooledScore - named.pooledScore) < 1e-12 && Math.abs(json(reports[0]).MeanFoldScore - named.meanScore) < 1e-12, JSON.stringify([reports.map(({ checks }) => checks), json(reports[0]).MeanFoldScore, named.meanScore]));
  }
  const holedRun = await crossValidate(partly, holed, { folds: 4 });
  check("... references that were filled in since: refused", /ValidationAlignment.*scores of the run/.test(await refusal(() => writeValidationReport(holedRun, pairOf([])))));
  const gapped = new Dataset({ ...cal, y: cal.y.map((v, i) => (i === 6 ? NaN : v)) });
  const oneRun = await crossValidate(partly, gapped, { folds: 4 });
  check("... and of one response alike", !(await writeValidationReport(oneRun, gapped)).checks.length && /ValidationAlignment.*scores of the run/.test(await refusal(() => writeValidationReport(oneRun, cal))));
  for (const [what, run] of Object.entries({ intervalPLSSearch: await engine.intervalPLSSearch(cal, { width: 20, components: [1, 2], folds: 4 }), multiIntervalPLSSearch: await engine.multiIntervalPLSSearch(cal, { width: 20, components: [1, 2], folds: 4 }) })) {
    const report = await writeValidationReport(run, cal);
    check(`${what}(): the score over all left-out rows is there, and it is the one that judged`, json(report).PooledScore === run.bestScore && json(report).SelectedScore === run.bestScore && json(report).Aggregation === "pooled" && Math.abs(json(report).MeanFoldScore - run.bestCV.foldScores.reduce((a, b) => a + b) / 4) < 1e-12 && !report.checks.length);
  }

  const search = (train, how) => gridSearch(({ k }) => pipeline(snv(), pls({ components: k })), { k: [1, 2] }, train, how);
  const outer = await nestedValidate(search, cal, { method: "groups" });
  const byGroups = await writeValidationReport(outer, cal);
  const innerRows = table(byGroups, "inner-membership.csv");
  const groupsOf = (role) => new Set(innerRows.filter((row) => row.OuterFold === 1 && row.Fold === 1 && row.Role === role).map(({ Group }) => Group));
  check("PATworks' nestedGroupSearchCanBeExportedWithoutNewFits: no group in both parts of an inner fold, inner rows from the outer training set", [...groupsOf("train")].every((group) => !groupsOf("test").has(group)) && innerRows.every((row) => table(byGroups, "membership.csv").length && outer.outerFolds[row.OuterFold - 1].trainIds.includes(row.SampleID)) && column(table(byGroups, "fold-scores.csv"), "FoldValue") === outer.foldNames.join() && column(table(byGroups, "selected-settings.csv"), "BestParameters") === outer.outerFolds.map(({ bestParameters }) => `k: ${bestParameters.k}`).join());
  const searched = await search(cal, { folds: 4 });
  const found = await writeValidationReport(searched, cal);
  check("a search: its best cross-validation, and what it chose", json(found).Type === "selected search candidate" && json(found).SelectedSettings[0].Parameters.BestParameters.k === searched.bestParameters.k && table(found, "predictions.csv").length === 24);
  const kinds = engine.datasets.withClasses(cal, cal.y.map((v, i) => i % 2), { name: "Kind" });
  for (const [name, model] of Object.entries({ "plsda()": engine.plsda({ components: 2 }), "simca(), which leaves some unassigned": engine.simca({ components: 1 }), "knn()": engine.knn({ neighbors: 3 }) })) {
    const run = await crossValidate(pipeline(model), kinds, { folds: 4 });
    const report = await writeValidationReport(run, kinds);
    const byRow = new Map(table(report, "predictions.csv").map((row) => [row.OriginalRow - 1, row]));
    check(`classes by ${name}: true and predicted, and the score of every fold`, run.predictions.labels.every((label, i) => byRow.get(i).Predicted1 === (label ?? "") && byRow.get(i).Observed1 === kinds.classes[i]) && table(report, "fold-scores.csv").every(({ Score }) => Score >= 0 && Score <= 1) && Math.abs(json(report).PooledScore - (run.pooledScore ?? run.score)) < 1e-12 && !unclean({ ...report, warnings: [] }).length, `${unclean({ ...report, warnings: [] }).join()} ${json(report).PooledScore} ${run.pooledScore} ${run.score} ${JSON.stringify(table(report, "fold-scores.csv"))}`);
  }
  // Classes changed since, for a model that leaves some samples in none.
  const turned = engine.datasets.withClasses(cal, cal.y.map((v, i) => (i < 8 ? 1 - (i % 2) : i % 2)), { name: "Kind" });
  for (const scoring of ["accuracy", "mcc"]) {
    const run = await crossValidate(pipeline(engine.simca({ components: 1 })), kinds, { folds: 4, scoring });
    check(`simca() by ${scoring}, classes changed since: flagged, and not when they are as they were`, run.predictions.labels.includes(null) && (await flagOf(run, turned)) && !(await flagOf(run, kinds)));
  }
  // The form that a classifier has on splits which test some rows twice.
  const labels = (list) => ({ ids: list.map((i) => kinds.ids[i]), labels: list.map((i) => (i ? kinds.classes[i] : null)), classes: ["0", "1"] });
  const classRun = { method: "splits", splits: [{ trainIndices: [4, 5, 6], testIndices: [0, 1] }, { trainIndices: [6, 7], testIndices: [1, 2, 3] }], foldIds: null, scoring: "accuracy", foldScores: [0.5, 1], meanScore: 0.75, pooledScore: 0.8, predictions: null, splitPredictions: [labels([0, 1]), labels([1, 2, 3])], pooledPredictions: labels([0, 1, 1, 2, 3]), pooledSampleIndices: [0, 1, 1, 2, 3] };
  check("classes on splits that overlap", column(table(await writeValidationReport(classRun, kinds), "predictions.csv"), "Predicted1") === ["", 1, 1, 0, 1].join());
  const several = (names) => { const { y, responseName, responseUnit, ...rest } = { ...cal }; return new Dataset({ ...rest, Y: Float64Array.from({ length: 48 }, (_, k) => (k % 2 ? 60 - 2 * y[k >> 1] : y[k >> 1])), responseNames: names, responseUnits: ["g", "%"] }); };
  const both = several(["Protein", "Moisture"]);
  const bothRun = await crossValidate(template, both, { folds: 4 });
  const bothScored = await crossValidate(template, both, { folds: 4, scoring: "rmse" });
  const [pair, one] = [await writeValidationReport(bothRun, both), await writeValidationReport(await crossValidate(template, both.response("Moisture"), { folds: 4 }), both)];
  check("several responses, each with its reference and prediction; of a run of one of them, that one", table(pair, "predictions.csv").every((row) => { const i = row.OriginalRow - 1; return [0, 1].every((j) => Math.abs(row[`Observed${j + 1}`] - both.Y[2 * i + j]) < 1e-9 && Math.abs(row[`Predicted${j + 1}`] - bothRun.predictions.values[2 * i + j]) < 1e-9); }) && json(pair).ResponseNames.join() === "Protein,Moisture" && Math.abs(json(pair).PooledScore - bothRun.rmse) < 1e-12 && bothScored.foldScores.every((v, k) => Math.abs(v - table(pair, "fold-scores.csv")[k].Score) < 1e-12) && json(one).ResponseNames.join() === "Moisture" && Math.abs(table(one, "samples.csv")[3].Observed1 - both.Y[7]) < 1e-9, `${json(pair).PooledScore} ${bothRun.rmse}`);
  const alone = await crossValidate(template, made(60), { method: "loo" });
  check("leave-one-out: a row a fold, and pairs counted", table(await writeValidationReport(alone, made(60)), "membership.csv").length === 3600 && column(table(await writeValidationReport(alone, made(60)), "fold-scores.csv"), "TestRows") === Array(60).fill(1).join());
  const n = 600;
  const many = small(range(0, n), range(0, n).map(String));
  const cut = await writeValidationReport({ foldIds: range(0, n), scoring: "rmse", foldScores: Array(n).fill(0), meanScore: 0, pooledScore: 0, predictions: held(many.ids, many.y) }, many);
  check("... of 600 samples: the test rows alone, which is said", table(cut, "membership.csv").length === n && said(cut).includes("the test rows alone, as all 360000 entries are too many"));

  // Statistics per specimen, batch and condition (validationDiagnostics.m): those of regressionStatistics().
  const specimen = range(0, 24).map((i) => `P${Math.floor(i / 3)}`);
  const batch = specimen.map((name) => `L${Number(name.slice(1)) % 2}`);
  const scans = new Dataset({ ...cal, y: cal.y.map((_, i) => cal.y[3 * Math.floor(i / 3)]), groups: null, groupName: null }).withSamples([{ name: "Specimen", values: specimen }, { name: "Lot", values: batch }, { name: "Day", values: range(0, 24).map((i) => `D${i % 3 ? 1 : 0}`) }]);
  const NAMES = [["scan-statistics.csv", "summary"], ["batch-statistics.csv", "byBatch"], ["specimen-statistics.csv", "specimenSummary"], ["specimen-means.csv", "specimenMeans"], ["repeatability.csv", "repeatability"]];
  const statFaults = async (run, order, cohorts, report) => {
    const own = await regressionStatistics(order.map((i) => scans.y[i]), order.map((_, k) => table(report, "predictions.csv")[k].Predicted1), { specimenIds: order.map((i) => specimen[i]), batches: order.map((i) => batch[i]), conditions: order.map((i) => `D${i % 3 ? 1 : 0}`), scanIds: order, cohorts });
    return NAMES.flatMap(([file, key]) => {
      const got = table(report, file);
      const plainNames = (row) => Object.values(row).map((v) => (typeof v === "number" && !Number.isNaN(v) ? v.toPrecision(9) : v === null || Number.isNaN(v) || v === "NaN" ? "NaN" : v === "Response 1" ? "Protein" : String(v))).join();
      return got.length === own[key].length && got.every((row, k) => plainNames(row) === plainNames(own[key][k])) ? [] : [`${file}: ${JSON.stringify(got[0])} not ${JSON.stringify(own[key][0])}`];
    });
  };
  const ask = { specimenIds: "Specimen", batches: "Lot", conditions: "Day" };
  const whole = await crossValidate(template, scans, { foldIds: specimen.map((name) => Number(name.slice(1)) % 4) });
  const wholeReport = await writeValidationReport(whole, scans, ask);
  const order = range(0, 4).flatMap((fold) => range(0, 24).filter((i) => Number(specimen[i].slice(1)) % 4 === fold));
  let faults = await statFaults(whole, order, Array(24).fill("Held-out scans"), wholeReport);
  check("whole specimens in one fold: each scan counts once, and the five tables are those of regressionStatistics()", !faults.length && json(wholeReport).Diagnostics.Scope === "pooled distinct held-out scans" && json(wholeReport).Diagnostics.FoldsWithSharedSpecimens === 0 && !said(wholeReport).includes("Flag:"), faults.join("; "));
  const across = await crossValidate(template, scans, { folds: 4 });
  const acrossReport = await writeValidationReport(across, scans, ask);
  const spread = range(0, 4).flatMap((fold) => range(0, 24).filter((i) => i % 4 === fold));
  faults = await statFaults(across, spread, spread.map((i) => `Fold ${(i % 4) + 1}`), acrossReport);
  check("specimens that folds divide: by fold, and flagged", !faults.length && json(acrossReport).Diagnostics.Scope === "per fold" && json(acrossReport).Diagnostics.FoldsWithSharedSpecimens === 4 && said(acrossReport).includes("Flag: 4 folds have scans of one specimen in training and test"), faults.join("; "));
  // specimenRun of SpecimenRegressionTest.m; its row 3 is never tested.
  const quartet = small([2, 2, 5, 8], ["a", "b", "c", "d"], { responseName: "A < B" });
  const scanned = { method: "splits", splits: [{ trainIndices: [3], testIndices: [0, 1] }, { trainIndices: [1, 2], testIndices: [0, 3] }], foldIds: null, testCounts: [2, 1, 0, 1], scoring: "rmse", foldScores: [1, 1], meanScore: 1, predictions: null, splitPredictions: [held(["a", "b"], [1, 3], { responseName: "A < B" }), held(["a", "d"], [2, 9], { responseName: "A < B" })] };
  const perFold = await writeValidationReport(scanned, quartet, { specimenIds: ["stable", "stable", "other", "last"], conditions: ["A", "A", "A", "B"] });
  const [scatter, means] = ["repeatability.csv", "specimen-means.csv"].map((name) => table(perFold, name));
  check("PATworks' repeatedCVReportsNeverCountTestAppearancesAsPhysicalReplicates: its numbers", json(perFold).Diagnostics.Scope === "per fold" && json(perFold).Diagnostics.FoldsWithSharedSpecimens === 1 && column(scatter, "DegreesOfFreedom") === "1,0,0" && column(scatter, "WithinSumSquares") === "2,0,0" && column(means, "Scans") === "2,1,1" && column(means, "MeanPrediction") === "2,2,9", JSON.stringify([scatter, means]));
  const single = await writeValidationReport({ ...scanned, splits: [{ ...scanned.splits[0], gapIndices: [2] }], foldScores: [1], splitPredictions: scanned.splitPredictions.slice(0, 1), testCounts: [1, 1, 0, 0] }, quartet, { specimenIds: [1, 1, 2, 3], includePlots: true });
  const [ofSpecimens] = table(single, "specimen-statistics.csv");
  check("PATworks' visualReportMatchesModelPredictionsAndExportsTheGap, with its two figures", single.figures.map(({ caption }) => caption).join() === "Validation split membership and sample coverage,Specimen residuals for A < B" && json(single).Diagnostics.SplitFigureData in single.files && json(single).Diagnostics.ResidualFigureData.every((name) => name in single.files) && json(single).Diagnostics.Scope === "pooled distinct held-out scans" && table(single, "membership.csv").filter(({ Role }) => Role === "gap").map((row) => row.OriginalRow).join() === "3" && ofSpecimens.N === 1 && ofSpecimens.RMSE === 0 && single.html.includes("A &lt; B") && !single.html.includes("A < B"), JSON.stringify(ofSpecimens));
  // (Here the run says that it predicts numbers, so that a scoring without a name of its own has the residuals too.)
  for (const scoring of ["rpd", "rpdsep", (y, p) => Math.abs(y[0] - p[0])]) {
    const rated = await writeValidationReport({ ...scanned, scoring }, quartet, { includePlots: true });
    check(`PATworks' rpdScoringWritesRegressionDiagnostics, ${typeof scoring === "string" ? scoring : "and a function"}: the statistics per scan and the residuals come with the figures`, json(rated).Diagnostics.ScanStatistics === "scan-statistics.csv" && rated.figures.length === 2 && rated.files["scan-statistics.csv"].split("\n")[0].includes("RPD (SD/RMSE)") && said(rated).includes("Statistics per scan and specimen"), JSON.stringify(rated.notShown));
  }
  const [header] = wholeReport.files["scan-statistics.csv"].split("\n");
  check("the header of a CSV file says what RPD divides by (rpdScoringWritesRegressionDiagnostics)", header.includes("RPD (SD/RMSE)") && !/(^|,)"?RPD"?(,|$)/.test(header), header);
  const batchesOnly = await writeValidationReport(whole, scans, { batches: batch });
  check("batches alone: no table of specimens", batchesOnly.tables.join() === "fold-scores.csv,scan-statistics.csv,batch-statistics.csv,predictions.csv,samples.csv,membership.csv" && table(batchesOnly, "samples.csv")[0].Batch === "L0");

  for (const [what, run, words] of [
    ["another dataset", () => writeValidationReport(cv, made(20)), /ValidationAlignment.*24 fold ids, and the dataset 20 rows/],
    ["the same rows in another order", () => writeValidationReport(cv, cal.take(range(0, 24).reverse())), /ValidationAlignment.*other samples than the dataset, or of the same in another order/],
    ["pooled rows in another order (mismatchedTruthOrPooledRowOrderProducesNoReport)", () => writeValidationReport({ ...repeatedRun, pooledSampleIndices: [1, 2, 2] }, five), /ValidationAlignment.*order of the pooled predictions/],
    ["reference values changed since (mismatchedTruthOrPooledRowOrderProducesNoReport)", () => writeValidationReport(repeatedRun, small([0, 0, 0, 0, 0], ids)), /ValidationAlignment.*scores of the run are not those of its predictions against the reference values/],
    ["... of a run without scores of its folds", () => writeValidationReport(cv, moved), /ValidationAlignment.*scores of the run/],
    ["... of a weighted one, whose weights cannot explain it", async () => writeValidationReport(await crossValidate(template, cal, { folds: 4, ...heavy }), moved), /ValidationAlignment.*scores of the run/],
    ["... of a search", async () => writeValidationReport(searched, moved), /ValidationAlignment.*scores of the run/],
    ["predictions of the splits that are not the pooled ones", () => writeValidationReport({ ...repeatedRun, pooledPredictions: held([ids[2], ids[1], ids[2]], [4, 2, 6]) }, five), /ValidationAlignment.*predictions of the splits and the pooled predictions/],
    ["another gap than that of the run", () => writeValidationReport(inGroups, cal, { splits: spaced.splits.map((split) => ({ ...split, gapIndices: split.gapIndices.slice(1) })) }), /ValidationAlignment.*split 1 has another gap/],
    ["another repeat", () => writeValidationReport(numbered, cal, { splits: design.splits.map((split) => ({ ...split, repeat: 1 - split.repeat })) }), /ValidationAlignment.*split 1 has another repeat/],
    ["groups that are not those of the run", async () => writeValidationReport(await crossValidate(template, cal, { method: "groups" }), cal, { groups: cal.ids.map((_, i) => `Z${i % 3}`) }), /ValidationAlignment.*fold 1 is "B0"/],
    ["scores of another number of folds", () => writeValidationReport({ ...repeatedRun, foldScores: [1] }, five), /ValidationAlignment.*1 fold score for 2 splits/],
    ["counts that are not those of the splits", () => writeValidationReport({ ...repeatedRun, testCounts: [1, 1, 1, 0, 0] }, five), /ValidationAlignment.*counts other test rows/],
    ["a row in both parts of a split", () => writeValidationReport({ ...repeatedRun, splits: [{ trainIndices: [2], testIndices: [2, 1] }, repeatedRun.splits[1]] }, five), /ValidationAlignment.*a row in two of its parts/],
    ["an inner split outside its outer training set (rejectedNestedDesignPreservesEmptyDestination)", () => writeValidationReport({ ...nestedRun, outerFolds: [{ ...nestedRun.outerFolds[0], innerSplits: [{ trainIndices: [3], testIndices: [1] }] }, nestedRun.outerFolds[1]] }, four), /ValidationAlignment.*from 0 to 1/],
    ["a nested run without its inner folds", () => writeValidationReport({ ...nestedRun, outerFolds: nestedRun.outerFolds.map(({ innerSplits, ...fold }) => fold) }, four), /ValidationEvidence.*inner folds/],
    ["another design than that of the run", () => writeValidationReport(cv, cal, { splits: design }), /ValidationAlignment.*another design/],
    ["the best cross-validation without its search (legacyExplicitSplitsMustRetainTrainingMembership)", async () => writeValidationReport((await search(cal, { folds: 4 })).bestCV, cal), /ValidationEvidence.*whole result of the search/],
    ["a screen, which keeps no predictions", async () => writeValidationReport(await engine.screenPLS({ prep: [null, snv()] }, [1], cal, { folds: 4 }), cal), /ValidationEvidence.*crossValidate/],
    ["a run that is not finished", () => writeValidationReport(crossValidate(template, cal, { folds: 4 }), cal), /ValidationEvidence.*write await/],
    ["a number", () => writeValidationReport(3, cal), /ValidationEvidence.*got 3/],
    ["no dataset", () => writeValidationReport(cv), /ValidationEvidence.*second argument/],
    ["a run of another response", () => writeValidationReport(cv, new Dataset({ ...cal, responseName: "Ash" })), /patworks:plot:ResponseMismatch/],
    ["labels for some rows", () => writeValidationReport(cv, cal, { batches: ["a"] }), /ValidationAlignment.*one label per row \(24\).*got 1/],
    ["an empty label", () => writeValidationReport(cv, cal, { groups: cal.ids.map((id, i) => (i === 2 ? " " : id)) }), /ValidationAlignment.*no label for row 3/],
    ["conditions without specimens", () => writeValidationReport(whole, scans, { conditions: "Day" }), /ValidationSpecimens/],
    ["statistics of classes", async () => writeValidationReport(await crossValidate(pipeline(engine.plsda({ components: 1 })), kinds, { folds: 4 }), kinds, { batches: cal.groups }), /UNSUPPORTED_MODEL patworks:validation:RegressionDiagnostics/],
    ["a specimen with two reference values", () => writeValidationReport(cv, cal, { specimenIds: specimen }), /patworks:metrics:SpecimenReference/],
    ["includePlots that is no yes or no", () => writeValidationReport(cv, cal, { includePlots: "yes" }), /INVALID_OPTION: includePlots .*must be true or false/],
  ]) {
    const answer = await refusal(run);
    check(`${what}: refused`, words.test(answer), answer);
  }

  // Hostile text, and results that are held back.
  const evil = `</td></section><script>alert(1)</script><img src=x onerror=alert(1)> **"'&amp;`;
  const rough = new Dataset({ ...cal, name: evil, responseName: evil, ids: cal.ids.map((id, i) => (i ? `${evil}${i}` : "=1+1")), groups: cal.groups.map((g, i) => (i % 2 ? evil : "@g")) });
  const roughRun = { ...(await gridSearch(({ [evil]: k }) => pipeline(snv(), pls({ components: k })), { [evil]: [1, 2] }, rough, { folds: 4 })), warnings: [evil] };
  const written = await writeValidationReport(roughRun, rough, { title: evil, batches: rough.groups });
  check("hostile names are shown as they are written, nothing of them runs, and a formula in a file has an apostrophe in front", !reaches(written.html).length && !/<(?:script|img)\b/i.test(written.html) && times(said(written), evil) > 40 && csvRows(written.files["samples.csv"]).rows[0][1] === "'=1+1" && csvRows(written.files["samples.csv"]).rows[0][2] === "'@g", `${times(said(written), evil)} ${reaches(written.html).slice(0, 2)}`);
  const all = joinedSets(batchCal, twins[1]);
  const allRun = await crossValidate(template, all, { folds: 4 });
  const record = pageRecord(twins[0].ids, [batchCal]);
  for (const [what, run] of [
    ["rows whose results the page hides", () => inCell(record, () => writeValidationReport(allRun, all))],
    ["... told to hold back", () => inCell(record, () => writeValidationReport(allRun, all, { confirmation: { testResultsShown: false } }))],
    ["rows with the role test, told to hold back", async () => writeValidationReport(allRun, new Dataset({ ...all, roles: all.roles.map((_, i) => (i > 27 ? "test" : "calibration")) }), hidden)],
  ]) {
    const answer = await refusal(run);
    check(`${what}: refused, no value named`, /patworks:report:Data.*held back/.test(answer) && !/7654/.test(answer), answer);
  }
  const allowed = await inCell(record, () => writeValidationReport(allRun, all, { confirmation: false }));
  check("... that the script says are others: made, with a flag", said(allowed).includes("Flag: The page hides the results of samples with the IDs of 12 calibration rows"));
  check("a run of the calibration samples is not touched by what the page hides", !said(await inCell(record, async () => writeValidationReport(await crossValidate(template, batchCal, { folds: 4 }), batchCal))).includes("Flag: The page"));

  const validationWith = async (was, is) => {
    const text = readFileSync(`${folder}/report-validation.js`, "utf8");
    if (text.split(was).length !== 2) throw new Error(`report-validation.js has not once: ${was}`);
    writeFileSync(`${folder}/report-validation-${++copies}.js`, text.replace(was, () => is));
    return (await reportsWith('"./report-validation.js"', `"./report-validation-${copies}.js"`)).writeValidationReport;
  };
  for (const [what, call] of Object.entries({
    "rows from 0": async () => column(table(await (await validationWith("OriginalRow: i + 1", "OriginalRow: i"))(repeatedRun, five), "predictions.csv"), "OriginalRow") !== "3,2,3",
    "predictions in the order of the rows": async () => column(table(await (await validationWith("      order = rows;\n", "      order = rows.map((_, k) => k);\n"))({ results: [], bestIndex: 1, foldIds: [9, 2, 9, 2], scoring: "accuracy", bestCV: { foldScores: [0.5, 1], predictions: { ids: ["a", "b", "c", "d"], labels: ["B", "A", "B", "A"] } } }, labelled).catch(() => ({ files: {} })), "predictions.csv"), "Predicted1") !== "A,A,B,B",
    "inner folds that are not taken back to the dataset": async () => column(table(await (await validationWith("split[part].map((i) => outer.train[i])", "split[part]"))(nestedRun, four), "inner-membership.csv").slice(0, 2), "OriginalRow") !== "3,1",
    "hidden rows let in": async () => (await inCell(record, async () => refusal(async () => (await validationWith("noHidden(NAME, dataset, options.confirmation)", "{ checks: [], shared: new Set(), hides: false, byRows: () => null, wayOut: \"\" }"))(allRun, all)))) === "no error",
  })) check(`found: ${what}`, await call());
}

// ------------------------------------------------ the report of a finished PLS model

console.log("\nThe report of a finished PLS model\n");
{
  const { writeModelReport } = engine;
  const { createHash } = await import("node:crypto");
  const rowsOf = ({ files }, name) => { const { names, rows } = csvRows(files[name]); return rows.map((row) => Object.fromEntries(names.map((key, k) => [key, row[k]]))); };
  const report = await writeModelReport(beerFit, beerCal, beerTest, { crossValidation: beerCV, provenance: { Source: "beer", Split: { by: "supplier" } }, groups: beerCal.ids.map((_, i) => `B${i % 4}`) });
  const json = JSON.parse(report.files["report.json"]);
  const near = (a, b, tolerance = 1e-9) => Math.abs(Number(a) - b) <= tolerance * Math.max(1e-3, Math.abs(b));
  const KEYS = { RMSE: "rmse", Bias: "bias", SEP: "sep", Syx: "syx", R2: "r2", Slope: "slope", Intercept: "intercept" };
  const faultsOf = (one) => [["train", "calibration"], ["test", "test"]].flatMap(([split, key]) => Object.entries(KEYS).flatMap(([name, own]) => {
    const wanted = split === "train" && own === "bias" ? 0 : reference[key][own];
    const row = rowsOf(one, "metrics.csv").find(({ Split }) => Split === split);
    return near(row?.[name], wanted, 1e-8) && near(JSON.parse(one.files["report.json"]).Splits[split][name][0], wanted, 1e-8) ? [] : [`${name} of ${split}: ${row?.[name]}, not ${wanted}`];
  }));
  check("beer: RMSE, bias, SEP, Syx, R², slope and intercept of both sets are NumPy's, in metrics.csv and report.json", !faultsOf(report).length && json.Splits.train.Samples === 40 && json.Splits.test.Samples === 20, faultsOf(report).join("; "));
  const errors = await beerFit.predict(beerTest);
  check("... and MAE from its definition", near(json.Splits.test.MAE[0], errors.values.reduce((sum, v, i) => sum + Math.abs(v - beerTest.y[i]), 0) / 20));
  const text = report.files["model-description.json"];
  const model = JSON.parse(text);
  check("the fingerprint is the SHA-256 of model-description.json, on the page and in report.json", json.ModelDescriptionSHA256 === createHash("sha256").update(text).digest("hex") && seen(report.html).includes(json.ModelDescriptionSHA256));
  // The description predicts by itself: SNV, less the means, times the coefficients; and by rotations and loadings.
  const byHand = range(0, 20).map((i) => {
    const x = beerTest.X.subarray(i * 926, (i + 1) * 926);
    const mean = x.reduce((a, b) => a + b) / 926;
    const sd = Math.sqrt(x.reduce((a, b) => a + (b - mean) ** 2, 0) / 926);
    const z = Array.from(x, (v, j) => (v - mean) / sd - model.XMean[j]);
    return [model.YMean[0] + z.reduce((sum, v, j) => sum + v * model.Coef[0][j], 0), model.YMean[0] + model.YLoadings[0].reduce((sum, q, a) => sum + q * z.reduce((t, v, j) => t + v * model.XRotations[j][a], 0), 0)];
  });
  check("the model as it is described predicts what the model predicts, by its coefficients and by its rotations and loadings", byHand.every((pair, i) => pair.every((v) => Math.abs(v - errors.values[i]) < 1e-8)) && model.NumComponents === 4 && model.NumFeatures === 926 && model.PreprocessingTypes.join() === "SNV" && /not full model serialization/.test(model.Scope), JSON.stringify(byHand[0]));
  const coefficients = rowsOf(report, "coefficients.csv");
  check("coefficients.csv: a row per variable", coefficients.length === 926 && coefficients.every((row, j) => near(row.Coefficient, model.Coef[0][j], 1e-12) && near(row.Mean, model.XMean[j], 1e-12) && Number(row.Axis) === beerCal.axis[j]));
  const alone = await engine.writeValidationReport(beerCV, beerCal, { groups: beerCal.ids.map((_, i) => `B${i % 4}`) });
  check("PATworks' modelReportLinksPublishedEvidence: with the cross-validation the files of its report", ["samples.csv", "predictions.csv", "fold-scores.csv", "membership.csv"].every((name) => report.files[`validation-${name}`] === alone.files[name]) && report.files["validation.json"] === alone.files["validation.json"] && json.ValidationReport === "validation.html" && report.tables.every((name) => name in report.files), Object.keys(report.files).join());
  check("provenance as it was given, and nothing asked for from elsewhere", json.Provenance.Split.by === "supplier" && blocksOf(report.html).length > 2 && seen(report.html).includes("supplier") && !unclean({ ...report, warnings: [] }).length && report.name === "model-report.html", unclean({ ...report, warnings: [] }).join());
  const theirs = await engine.report.calibration(beerFit, beerCal, beerTest, { sections: ["performance"] });
  check("its errors are those of report.calibration()", ["calibration", "test"].every((set, k) => { const row = theirs.metrics.find((one) => one.set === set); return Object.entries(KEYS).every(([name, own]) => near(report.metrics[k][name], row[own], 1e-12)); }));

  // Several responses.
  const { y, responseName, responseUnit, ...rest } = { ...made(24) };
  const both = new Dataset({ ...rest, Y: Float64Array.from({ length: 48 }, (_, k) => (k % 2 ? 60 - 2 * y[k >> 1] : y[k >> 1])), responseNames: ["Protein", "Moisture"], responseUnits: ["g", "%"] });
  const pair = await writeModelReport(await template.fit(both), both, both.response(["Moisture", "Protein"]).take([0, 1, 2, 3]));
  const four = rowsOf(pair, "metrics.csv");
  // Its description: from the prepared spectra by rotations, loadings and scales to the predictions of each.
  for (const scale of [false, true]) {
    const own = await pipeline(pls({ components: 3, scale })).fit(both);
    const told = JSON.parse((await writeModelReport(own, both)).files["model-description.json"]);
    const { values } = await own.predict(both);
    const off = both.ids.flatMap((_, i) => {
      const z = told.XMean.map((m, j) => (both.X[i * both.cols + j] - m) / told.XScale[j]);
      const t = told.XRotations[0].map((_, a) => z.reduce((sum, v, j) => sum + v * told.XRotations[j][a], 0));
      return [0, 1].map((k) => Math.abs(told.YMean[k] + told.YScale[k] * t.reduce((sum, v, a) => sum + v * told.YLoadings[k][a], 0) - values[2 * i + k]));
    });
    check(`the description of a model of several${scale ? " scaled" : ""} responses predicts them by its rotations, loadings and scales`, Math.max(...off) < 1e-9 && told.YLoadings.length === 2 && told.YScale.every((v) => (v !== 1) === scale), String(Math.max(...off)));
  }
  const evaluated = await engine.evaluate(both.response("Moisture"), (await (await template.fit(both)).predict(both)).response("Moisture"));
  check("several responses: a row each, those of the test set found by name", four.map((row) => `${row.Split} ${row.Response}`).join() === "train Protein,train Moisture,test Protein,test Moisture" && near(four[1].RMSE, evaluated.rmse) && near(four[3].RMSE, 2 * four[2].RMSE) && Object.keys(rowsOf(pair, "coefficients.csv")[0]).join() === "Variable,Axis,Mean,Coefficient1,Coefficient2", JSON.stringify(four.map(({ RMSE }) => RMSE)));

  // WriteModelReportModelGuardTest.m, and what else is refused.
  const cal = made(24);
  const kinds = engine.datasets.withClasses(cal, cal.ids.map((_, i) => (i % 2 ? "a" : "b")));
  const three = cal.window(1100, 1150);
  const gap = new Dataset({ ...cal, y: cal.y.map((v, i) => (i === 3 ? NaN : v)) });
  const fit = await template.fit(cal);
  for (const [what, run, words] of [
    ["pcr()", async () => writeModelReport(await pipeline(engine.pcr({ components: 2 })).fit(cal), cal), /UNSUPPORTED_MODEL patworks:validation:InvalidModel.*got pcr/],
    ["mlr()", async () => writeModelReport(await pipeline(engine.mlr()).fit(three), three), /patworks:validation:InvalidModel.*got mlr/],
    ["plsda()", async () => writeModelReport(await pipeline(engine.plsda({ components: 2 })).fit(kinds), kinds), /patworks:validation:InvalidModel.*got plsda/],
    ["lssvm()", async () => writeModelReport(await pipeline(engine.lssvm()).fit(cal), cal), /patworks:validation:InvalidModel.*got LSSVM/],
    ["a template of pcr()", () => writeModelReport(pipeline(engine.pcr({ components: 2 })), cal), /patworks:validation:InvalidModel/],
    ["an object of its own", () => writeModelReport({ IsFitted: true }, cal), /patworks:validation:InvalidModel/],
    ["a number", () => writeModelReport(42, cal), /patworks:validation:InvalidModel.*got 42/],
    ["a pls() that is not fitted (unfittedPLSIsNotFitted)", () => writeModelReport(template, cal), /patworks:estimator:NotFitted/],
    ["groups without a cross-validation", () => writeModelReport(fit, cal, null, { groups: cal.ids }), /patworks:validation:ValidationEvidence.*groups/],
    ["a reference value that is missing", () => writeModelReport(fit, gap), /patworks:validation:InvalidResponses.*row 4 \(S4\)/],
    ["a test set without reference values", () => writeModelReport(fit, cal, new Dataset({ ...made(3, {}, 30), y: new Float64Array(3).fill(NaN) })), /patworks:validation:MissingResponses/],
    ["a cross-validation of other samples", async () => writeModelReport(fit, cal, null, { crossValidation: await engine.crossValidate(template, cal.take(range(0, 20)), { folds: 4 }) }), /patworks:validation:ValidationAlignment/],
    ["a text as provenance", () => writeModelReport(fit, cal, null, { provenance: "here" }), /INVALID_OPTION.*provenance/],
  ]) {
    const answer = await refusal(run);
    check(`${what}: refused`, words.test(answer), answer);
  }

  // PATworks' tests of this writer: ImportReportHandoffExpansionTest.m, SepSyxSlopeReportingTest.m, ValidationReportTest.m.
  const setOf = (t, spectrum, y, first = 1) => new Dataset({ name: "analytical mixture", axis: Float64Array.from(spectrum(0), (_, j) => j + 1), axisUnit: "", X: Float64Array.from(t.flatMap(spectrum)), y: Float64Array.from(y), ids: t.map((_, i) => String(first + i)), roles: t.map(() => "calibration"), sourceRows: t.map((_, i) => i), source: {} });
  const line = (n, end) => range(0, n).map((i) => -end + (2 * end * i) / (n - 1));
  const five = (v) => [v, v * v, Math.sin(2 * v), Math.cos(3 * v), Math.exp(0.4 * v)];
  const truth = (v) => 2 * v - 0.1 * v * v + 0.6 * Math.sin(2 * v);
  const splitsOf = (one) => JSON.parse(one.files["report.json"]).Splits;
  {
    // regressionData(): four calibration rows, moved a little, are the test set.
    const t = line(30, 1);
    const calibration = setOf(t, five, t.map(truth));
    const picked = [2, 7, 16, 29].map((i) => t[i - 1]);
    const held = setOf(picked, (v) => five(v).map((x) => x + 0.001), picked.map((v) => truth(v) + 0.02), 101);
    const own = await pipeline(pls({ components: 3 })).fit(calibration);
    const made = await writeModelReport(own, calibration, held, { title: "<calibration & test>", provenance: { Dataset: "analytical mixture" } });
    const { values } = await own.predict(held);
    const expected = Math.sqrt(values.reduce((sum, v, i) => sum + (v - held.y[i]) ** 2, 0) / 4);
    const summary = JSON.parse(made.files["report.json"]);
    check("PATworks' reportContainsActualHeldoutMetricsAndEscapedTitle", Math.abs(summary.Splits.test.RMSE[0] - expected) < 1e-12 && made.html.includes("&lt;calibration &amp; test&gt;") && !made.html.includes("<calibration & test>") && summary.ModelDescriptionSHA256.length === 64 && summary.Provenance.Dataset === "analytical mixture", JSON.stringify(summary.Splits.test));
  }
  {
    // pipelineData(): MeanCenter + PLS, one spectrum with a fault. The numbers of predictionMetrics() from their definitions.
    const six = (v) => [...five(v), v ** 3];
    const t = line(30, 1);
    const calibration = setOf(t, six, t.map((v) => truth(v) + 0.01 * Math.cos(17 * v)));
    calibration.X[6 * 6 + 2] += 0.4;
    const s = line(8, 0.9);
    const held = setOf(s, six, s.map((v) => truth(v) + 0.02), 101);
    const own = await pipeline(engine.meanCenter(), pls({ components: 3 })).fit(calibration);
    const made = await writeModelReport(own, calibration, held);
    const byDefinition = async (data) => {
      const { values: p } = await own.predict(data);
      const [y, n] = [data.y, data.rows];
      const mean = (list) => list.reduce((a, b) => a + b, 0) / n;
      const errors = Array.from(p, (v, i) => v - y[i]);
      const [mx, my, bias] = [mean(y), mean(p), mean(errors)];
      const sxx = y.reduce((sum, v) => sum + (v - mx) ** 2, 0);
      const Slope = y.reduce((sum, v, i) => sum + (v - mx) * (p[i] - my), 0) / sxx;
      const Intercept = my - Slope * mx;
      const squares = errors.reduce((sum, e) => sum + e * e, 0);
      return { RMSE: Math.sqrt(squares / n), MAE: mean(errors.map(Math.abs)), Bias: bias, SEP: Math.sqrt(errors.reduce((sum, e) => sum + (e - bias) ** 2, 0) / (n - 1)), Syx: Math.sqrt(p.reduce((sum, v, i) => sum + (v - Intercept - Slope * y[i]) ** 2, 0) / (n - 2)), R2: 1 - squares / sxx, Slope, Intercept };
    };
    const wrong = [];
    for (const [split, data] of [["train", calibration], ["test", held]]) for (const [name, value] of Object.entries(await byDefinition(data))) if (!(Math.abs(splitsOf(made)[split][name][0] - value) <= 1e-12 * Math.max(1, Math.abs(value)))) wrong.push(`${split} ${name}: ${splitsOf(made)[split][name][0]}, not ${value}`);
    check("PATworks' reportMatchesTheInspectorNumbers and SepSyxSlopeReportingTest: all eight numbers of both sets, by their definitions", !wrong.length && splitsOf(made).train.Samples === 30 && splitsOf(made).test.Samples === 8 && ["SEP", "Syx", "Slope", "Intercept"].every((name) => new RegExp(`<th[^>]*>${name}</th>`).test(made.html)), wrong.join("; "));
    const narrow = setOf(s, five, held.y, 101);
    const answers = [await refusal(() => writeModelReport(own, calibration, new Dataset({ ...held, y: new Float64Array(8).fill(NaN) }))), await refusal(() => writeModelReport(own, calibration, narrow))];
    check("PATworks' reportRejectsWhatTheInspectorRejected", /patworks:validation:MissingResponses/.test(answers[0]) && /AXIS_MISMATCH patworks:validation:FeatureMismatch.*5 variables; cal has 6/.test(answers[1]), answers.join("; "));

    // Few or equal reference values (predictionMetrics.m): what cannot be computed is no number, in the file null.
    const few = async (rows, y) => splitsOf(await writeModelReport(own, calibration, new Dataset({ ...held.take(rows), ...(y ? { y: Float64Array.from(y) } : {}) }))).test;
    const [one, two, equal] = [await few([0]), await few([0, 5]), await few([0, 2, 5], [1, 1, 1])];
    const missing = (split) => Object.keys(split).filter((key) => key !== "Samples" && split[key][0] === null).join();
    check("a test set of one or two samples, or with equal references: PATworks' gaps, and R² 0", missing(one) === "SEP,Syx,R2,Slope,Intercept" && missing(two) === "Syx" && missing(equal) === "Syx,Slope,Intercept" && equal.R2[0] === 0, [one, two, equal].map(missing).join(" | "));
  }
  {
    // modelReportLinksPublishedEvidence: SampleIDs = 101 to 112.
    const t = range(1, 13).map((i) => i / 6);
    const calibration = setOf(t, (v) => [v, v * v, Math.sin(v), Math.cos(v)], t.map((v) => v + v * v), 101);
    const recipe = pipeline(pls({ components: 2 }));
    const run = await engine.crossValidate(recipe, calibration, { foldIds: t.map((_, i) => 1 + (i % 3)), scoring: "rmse" });
    const made = await writeModelReport(await recipe.fit(calibration), calibration, null, { crossValidation: run });
    const rows = rowsOf(made, "validation-predictions.csv");
    check("PATworks' modelReportLinksPublishedEvidence, with its sample numbers", rows.length === 12 && rows.every((row) => Number(row.SampleID) === 100 + Number(row.OriginalRow)) && made.files["report.html"].includes("validation.html") && "validation.html" in made.files && !made.checks.some(({ flagged }) => flagged), JSON.stringify(made.checks));

    // (Two scans of each specimen, which has one reference value.)
    const scans = setOf(t, (v) => [v, v * v, Math.sin(v), Math.cos(v)], t.map((_, i) => t[i - (i % 2)] ** 2), 101);
    const ofScans = await engine.crossValidate(recipe, scans, { foldIds: t.map((_, i) => 1 + (i % 3)), scoring: "rmse" });
    const nameless = await engine.writeValidationReport(ofScans, scans, { specimenIds: t.map((_, i) => `P${i >> 1}`), batches: t.map((_, i) => `B${i % 2}`) });
    check("a response without a name: writeValidationReport() has its statistics as those of Response 1", ["scan-statistics.csv", "batch-statistics.csv", "specimen-statistics.csv"].every((name) => rowsOf(nameless, name).length && rowsOf(nameless, name).every((row) => row.Response === "Response 1")) && nameless.checks.length === 1, nameless.files["scan-statistics.csv"]?.slice(0, 200));

    // What makes the evidence doubtful stands beside its score, on the page of the model too.
    const weighted = await engine.crossValidate(recipe, scans, { foldIds: t.map((_, i) => 1 + (i % 3)), scoring: "rmse", weights: t.map((_, i) => 1 + (i % 4)) });
    const doubtful = await writeModelReport(await pipeline(pls({ components: 1 })).fit(scans), scans, null, { crossValidation: weighted, specimenIds: t.map((_, i) => `P${i >> 1}`) });
    const flagged = doubtful.checks.filter((one) => one.flagged).map(({ sentence }) => sentence);
    check("a doubtful cross-validation is flagged on this page too: its score, its specimens, another number of components", [/^Cross-validation: The score that the run states/, /^Cross-validation: 3 folds have scans of one specimen/, /cross-validation is of 2 components, the model has 1/].every((words) => flagged.some((one) => words.test(one))) && flagged.every((one) => seen(doubtful.html).includes(one)), flagged.join(" | "));
  }
  {
    // The description of a scaled model, for every algorithm: XScale and YScale (XStd, YStd) take its rotations to its predictions.
    const deviation = (list) => { const m = list.reduce((a, b) => a + b, 0) / list.length; return Math.sqrt(list.reduce((sum, v) => sum + (v - m) ** 2, 0) / (list.length - 1)); };
    const faultsIn = async (write) => {
      const wrong = [];
      for (const scale of [true, false]) for (const algorithm of ["ikpls1", "ikpls2", "simpls", "dspls"]) {
        const own = await pipeline(pls({ components: 3, scale, algorithm })).fit(cal);
        const d = JSON.parse((await write(own, cal)).files["model-description.json"]);
        const { values } = await own.predict(cal);
        const scales = scale ? range(0, cal.cols).map((j) => deviation(range(0, cal.rows).map((i) => cal.X[i * cal.cols + j]))) : cal.axis.map(() => 1);
        const apart = (d.XScale ?? []).length !== cal.cols || d.XScale.some((v, j) => Math.abs(v / scales[j] - 1) > 1e-12) || Math.abs(d.YScale?.[0] / (scale ? deviation(Array.from(cal.y)) : 1) - 1) > 1e-12;
        const off = range(0, cal.rows).some((i) => {
          const z = d.XMean.map((m, j) => (cal.X[i * cal.cols + j] - m) / (d.XScale?.[j] ?? 1));
          const sum = d.YLoadings[0].reduce((total, load, a) => total + load * z.reduce((score, v, j) => score + v * d.XRotations[j][a], 0), 0);
          return Math.abs(d.YMean[0] + sum * (d.YScale?.[0] ?? 1) - values[i]) > 1e-9;
        });
        if (apart || off) wrong.push(`${algorithm}${scale ? ", scaled" : ""}: ${apart ? "scales" : "predictions"}`);
      }
      return wrong;
    };
    const wrong = await faultsIn(writeModelReport);
    check("the description of a scaled model has its standard deviations, and predicts by its rotations with them (all four algorithms)", !wrong.length, wrong.join("; "));
    const source = readFileSync(`${folder}/report-validation.js`, "utf8");
    const was = "XScale: xScale, YScale: yScale,";
    if (source.split(was).length !== 2) throw new Error("report-validation.js has another text");
    writeFileSync(`${folder}/report-validation-${++copies}.js`, source.replace(was, ""));
    check("found: a description without the scales", (await faultsIn((await reportsWith('"./report-validation.js"', `"./report-validation-${copies}.js"`)).writeModelReport)).filter((one) => /scaled/.test(one)).length === 4);
  }

  // Values that stand for none, and what a file cannot hold.
  check("null is none, for every option about a cross-validation", (await writeModelReport(fit, cal, null, { crossValidation: null, groups: null, specimenIds: null, conditions: null, batches: null, splits: null })).tables.length === 3);
  const loop = { a: [1] };
  loop.a.push(loop);
  for (const [what, run, words] of [
    ["a rotated pls()", async () => writeModelReport(await engine.rotatedPredictor(fit, new Float64Array([0.6, -0.8, 0.8, 0.6])), cal), /UNSUPPORTED_MODEL patworks:diagnostics:RotatedInnerRelations.*\.base/],
    ["false as cross-validation", () => writeModelReport(fit, cal, null, { crossValidation: false }), /ValidationEvidence.*got false/],
    ["provenance that holds itself", () => writeModelReport(fit, cal, null, { provenance: loop }), /INVALID_OPTION: provenance\.a\[1\] .*holds itself/],
    ["... a function", () => writeModelReport(fit, cal, null, { provenance: { how: () => 1 } }), /INVALID_OPTION: provenance\.how .*is a function/],
    ["... a Map", () => writeModelReport(fit, cal, null, { provenance: { lots: [new Map([["a", 1]])] } }), /INVALID_OPTION: provenance\.lots\[0\] .*is a Map/],
    ["... ten levels", () => writeModelReport(fit, cal, null, { provenance: range(0, 10).reduce((inside) => ({ in: inside }), {}) }), /INVALID_OPTION: .*8 levels/],
  ]) {
    const answer = await refusal(run);
    check(`${what}: refused`, words.test(answer), answer);
  }

  // Held-back results: the twins.
  const leaking = async (write) => {
    const found = [];
    for (const [what, options, run] of [["by option", hidden, (go) => go()], ["by the page", {}, (go) => inCell(pageRecord(twins[0].ids, [batchCal]), go)]]) {
      const texts = [];
      for (const [k, twin] of twins.entries()) texts.push(timeless(await run(() => write(batchFit, batchCal, new Dataset({ ...twin, name: `lot ${k} 7654.321` }), options))));
      if (texts[0] !== texts[1] || /7654\.3|fails|"test"/.test(texts[1])) found.push(what);
    }
    return found;
  };
  const found = await leaking(writeModelReport);
  const blind = await writeModelReport(batchFit, batchCal, twins[1], hidden);
  check("two test sets that differ only in their results give the same report, to the byte; it says that they are held back", !found.length && blind.heldBack && blind.name === "model-report-blind.html" && seen(blind.html).includes("Held back: the test references were not used for this report.") && !blind.metrics.some(({ Split }) => Split === "test"), found.join());
  check("... and once they are shown it has them", (await writeModelReport(batchFit, batchCal, twins[1], shownNow)).metrics[1].RMSE > 1000);
  const alikeTest = new Dataset({ ...batchCal, X: batchCal.X.map((v, k) => v * (1 + 0.01 * Math.sin(k))), y: batchCal.y.map((v, k) => v + Math.cos(k)), roles: batchCal.roles.map(() => "test") });
  const ofTheTest = await writeModelReport(batchFit, batchCal, alikeTest, { confirmation: { testResultsShown: false }, crossValidation: await engine.crossValidate(engine.pipeline(engine.pls({ components: 2 })), alikeTest, { folds: 3 }) }).then(() => "taken", ({ message }) => message);
  check("a cross-validation of the test set is refused while its results are held back, in whole sentences", ofTheTest !== "taken" && /of (other rows than|the test samples)/.test(ofTheTest) && !/undefined/.test(ofTheTest), ofTheTest);
  // How often the test results were looked at.
  const evilEntry = { at: "2026-12-01T10:00:00.000Z", how: `</td><script>alert(1)</script>`, model: "=1+1" };
  const exposures = [evilEntry, { at: "2026-12-02T10:00:00.000Z", how: "results shown", model: "PLS, 3 LV" }];
  const useOf = (one) => sectionOf(one.html, "Use of the test set");
  const looked = await writeModelReport(batchFit, batchCal, twins[1], { confirmation: { testResultsShown: true, exposures } });
  const entries = csvRows(looked.files["test-set-log.csv"] ?? "none\n").rows;
  check("the log of looks at the test results is printed, every entry, on the page and as a file, as text", entries.map(([time]) => time).join() === exposures.map(({ at }) => at).join() && entries[0][1] === evilEntry.how && entries[0][2] === "'=1+1" && blockOf(looked.html, "Entries of the log (2)")?.rows.length === 2 && !/<script/i.test(looked.html) && looked.tables.includes("test-set-log.csv"), JSON.stringify(entries));
  const ofPage = await inCell(pageRecord(null, [], { testResultsShown: true, exposures }), async () => [await writeModelReport(batchFit, batchCal, twins[1]), await writeModelReport(batchFit, batchCal, twins[1], { confirmation: false }), await engine.report.calibration(batchFit, batchCal, twins[1])]);
  check("... that of the page too, as in report.calibration(); without its log the page says so", [ofPage[0], ofPage[2]].every((one) => blockOf(one.html, "Entries of the log (2)")?.rows[1][0] === exposures[1].at && useOf(one).includes("The page's own log")) && /No log was given.*2 of its 2 entries are not in this report/s.test(useOf(ofPage[1])));
  check("... while results are held back too; without a log it is said that there is none, and without a test set nothing", useOf(blind).includes("script run while blind") && useOf(await writeModelReport(batchFit, batchCal, twins[1])).includes("No log was given") && !useOf(await writeModelReport(batchFit, batchCal, null)));

  // A search as the cross-validation: the number of components that it chose.
  const oneComponent = { "gridSearch()": await engine.gridSearch(({ k }) => pipeline(snv(), pls({ components: k })), { k: [1] }, batchCal, { folds: 4 }), "plsPathSearch()": await engine.plsPathSearch([[snv()]], [1], batchCal, { folds: 4 }), "plsPathSearch() without its model": await engine.plsPathSearch([[snv()]], [1], batchCal, { folds: 4, refit: false }), "intervalPLSSearch()": await engine.intervalPLSSearch(batchCal, { width: 60, components: [1], folds: 4 }) };
  for (const [what, run] of Object.entries(oneComponent)) {
    const pages = [await writeModelReport(batchFit, batchCal, null, { crossValidation: run }), await engine.report.calibration(batchFit, batchCal, null, { crossValidation: run })];
    check(`${what} that chose another number of components: flagged here and in report.calibration()`, pages.every(({ checks }) => checks.some(({ rule, flagged, sentence }) => rule === "components" && flagged && sentence.startsWith("The cross-validation is of 1 component, the model has 2:"))), JSON.stringify(pages.map(({ checks }) => checks)));
  }
  const same2 = await engine.intervalPLSSearch(batchCal, { width: 60, components: [2], folds: 4 });
  const tried = { ...same2, components: [1, 2] };
  check("... and not one that chose the same number, whatever it tried", !(await writeModelReport(batchFit, batchCal, null, { crossValidation: tried })).checks.some(({ rule }) => rule === "components"));

  const all = joinedSets(batchCal, twins[1]);
  const answer = await refusal(async () => writeModelReport(await template.fit(all), batchCal, twins[1], hidden));
  check("a model that was fitted on them: refused", /held back/.test(answer) && !/7654/.test(answer), answer);
  const evil = `</td></section><script>alert(1)</script><img src=x onerror=alert(1)> **"'&amp;`;
  const rough = new Dataset({ ...cal, name: evil, responseName: evil, ids: cal.ids.map((id) => evil + id) });
  const written = await writeModelReport(await template.fit(rough), rough, null, { title: evil, provenance: { [evil]: evil, deep: { [evil]: [evil] } } });
  check("hostile text is shown as it is written, and nothing of it runs", !reaches(written.html).length && !/<(?:script|img)\b/i.test(written.html) && times(seen(written.html), evil) >= 6, `${times(seen(written.html), evil)}`);
  check("found: the bias and SEP with each other's names", faultsOf(await (await (async () => {
    const source = readFileSync(`${folder}/report-validation.js`, "utf8");
    const was = "SEP: s.sep, Syx";
    if (source.split(was).length !== 2) throw new Error("report-validation.js has another text");
    writeFileSync(`${folder}/report-validation-${++copies}.js`, source.replace(was, "SEP: s.bias, Syx"));
    return reportsWith('"./report-validation.js"', `"./report-validation-${copies}.js"`);
  })()).writeModelReport(beerFit, beerCal, beerTest)).length > 0);
}

finish();
