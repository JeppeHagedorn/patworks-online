#!/usr/bin/env node
// Reports as one file (web/reports.js): that of a method's performance
// (pw.writeMethodPerformanceReport), those that a script builds
// (pw.report.create), and the evidence of a calibration's
// (pw.report.calibration of PATworks), so far as data without a page.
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

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { familyChecks, loadEngine } from "./family_checks.mjs";
import { opened, saidBy, without } from "./later_parts.mjs";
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
  const ours = ["html", "head", "meta", "title", "style", "body", "h1", "h2", "p", "div", "table", "thead", "tbody", "tr", "th", "td", "wbr", "ul", "ol", "li", "a", "header", "nav", "section", "footer", "h3", "code", "strong"];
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

// It has no function of the API yet: a copy of web/ whose patworks.js also gives what it hands to reports.js.
const { pw: engine, folder, handed } = await opened("reportPart");
/** calibrationEvidence() of a reports.js in which `was` is replaced by `is`. */
let copies = 0;
async function evidenceWith(was, is) {
  const text = readFileSync(`${folder}/reports.js`, "utf8");
  if (text.split(was).length !== 2) throw new Error(`reports.js has not once: ${was}`);
  const file = `${folder}/reports-${++copies}.js`;
  writeFileSync(file, text.replace(was, () => is));
  return (await import(pathToFileURL(file))).functions(handed()).calibrationEvidence;
}
const evidence = (await import(pathToFileURL(`${folder}/reports.js`))).functions(handed()).calibrationEvidence;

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
  check("a model without T² and Q: the reason, as an item that is expected", plain.limits === null && said(plain, "T² and Q").startsWith("T² and Q are not available for this model: diagnostics() needs a latent-variable model") && plain.notShown.length === 1 && plain.notShown[0].expected && !plain.warnings.length && !("t2" in plain.samples[0]), sentences(plain));
  const broken = Object.assign(await template.fit(cal), { diagnostics: async () => { throw Object.assign(new Error("index\n out of range"), { code: "SOME_BUG" }); } });
  const failed = await evidence(broken, cal, test);
  check("an unexpected error in one item does not lose the evidence: it is named there and in warnings", rowOf(failed, "RMSEP").n === 12 && failed.notShown[0].expected === false && failed.notShown[0].reason === "it could not be produced because of an unexpected error (SOME_BUG): index out of range" && failed.warnings.length === 1 && failed.warnings[0].endsWith("(patworks:report:BlockFailed)") && /SOME_BUG/.test(said(failed, "T² and Q")), JSON.stringify(failed.notShown));
  const bumpy = new Dataset({ ...cal, X: cal.X.map((v, i) => (i === 65 ? NaN : v)) });
  const gapped = await pipeline(pls({ components: 2, missingX: "em" })).fit(bumpy);
  check("calibration spectra whose gaps the model filled are the rows of its fit", (await evidence(gapped, bumpy, test)).limits.ofFit);
  const corrected = await engine.correctBias(fit, test, {});
  check("a model that does not keep its rows is said to be one", /does not record the rows it was fitted on/.test(said(await evidence(corrected.model, cal, null), "rows of the fit")));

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
  ]) {
    const answer = await refusal(() => evidence(model, cal, twins[1], hidden));
    check(`${what}: refused, and no value named`, words.test(answer) && !/7654/.test(answer), answer);
  }
}

console.log("\nDeliberate faults in the evidence\n");
{
  const beerWith = async (was, is) => beerFaults(await (await evidenceWith(was, is))(beerFit, beerCal, beerTest, { crossValidation: beerCV }));
  const found = {
    "the sign of the bias turned": await beerWith("bias: cleaned(s.bias, scale)", "bias: cleaned(-s.bias, scale)"),
    "RMSEC and RMSECV with each other's names": await beerWith('metricsRow("calibration", "RMSEC", cal.y, predicted)', 'metricsRow("calibration", "RMSEC", cal.y, cv.values)'),
    "calibration samples against the limit for new ones": await beerWith('{ cohort: "calibration" }', '{ cohort: "new" }'),
    "one standard error for two": await beerWith("off > 2 * se + 1e-12", "off > 8 * se"),
    "a confirmation that nobody reads": await leaks(await evidenceWith("heldBack: !testResultsShown", "heldBack: false")),
    "one column left in the held-back copy": await leaks(await evidenceWith("y: new Float64Array(ids.length).fill(NaN), ids", "y: test.y, ids")),
    "names of groups while held back": await leaks(await evidenceWith("else if (test && heldBack) add(", "else if (test && heldBack && !testNames) add(")),
    "a table of groups while held back": await leaks(await evidenceWith("test && theirs.labels && !heldBack", "test && theirs.labels")),
  };
  for (const [what, list] of Object.entries(found)) check(`found: ${what}`, list.length > 0);
  const across = await (await evidenceWith("[...folds].filter(([, own]) => own.size > 1)", "[...folds].filter(([, own]) => own.size > 4)"))(batchFit, batchCal, null, { crossValidation: await engine.crossValidate(template, batchCal, { folds: 4 }) });
  check("found: folds that divide a batch without a flag", !flags(across).includes("folds"));
}

finish();
