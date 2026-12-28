#!/usr/bin/env node
// The figures of the reports (web/report-figures.js; addFigure() and
// withFigures() of web/reports.js):
//
//   node tools/check_report_figures.mjs
//
// - A builder keeps a copy of a figure, its CSV files are what is linked in the
//   page, and withFigures() leaves every other line of a report as it is.
// - Here, where no page is, a report says of each picture that it is missing.
//   Whether the page puts them in is in tools/check_reports_page.mjs.

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { familyChecks, loadEngine } from "./family_checks.mjs";
import { opened } from "./later_parts.mjs";
import { faultOf } from "../web/figure.js";

const { check, refusal, finish } = familyChecks(await loadEngine());
// (A copy of web/ whose files can be given faults.)
const { pw, folder, handed } = await opened("modelReportPart");
const { Dataset, pipeline, pls, snv } = pw;
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(new URL("../web/data/beer.json", import.meta.url), "utf8")));
const [cal, test] = ["calibration", "test"].map((role) => beer.role(role));
const template = pipeline(snv(), pls({ components: 4 }));
const fitted = await template.fit(cal);

const seen = (html) => html.replace(/<[^>]*>/g, "").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const times = (text, part) => text.split(part).length - 1;
/** A CSV file without quotes in it, as rows by the names of their columns. */
const rowsOf = (text) => {
  const [head, ...lines] = text.trimEnd().split("\n").map((line) => line.split(","));
  return lines.map((cells) => Object.fromEntries(head.map((name, k) => [name, cells[k]])));
};
/** The file of the table whose first columns are these. */
const tableOf = (report, head) => rowsOf(report.files[report.tables.find((name) => report.files[name].startsWith(head))] ?? "");
const figureOf = (report, caption) => report.figures.find((one) => one.caption.startsWith(caption));
const values = (figure, name, table = 0) => Array.from(figure.tables[table].columns.find((column) => column.name === name).values);
const near = (a, b) => a.length === b.length && a.length > 0 && a.every((v, i) => (Number.isNaN(v) ? Number.isNaN(Number(b[i])) : Math.abs(v - Number(b[i])) <= 1e-9 * Math.max(1e-3, Math.abs(v))));
const told = ({ figures }) => figures.map(({ caption, width }) => `${caption} | ${width}`);
const same = (what, got, wanted) => check(what, JSON.stringify(got) === JSON.stringify(wanted), JSON.stringify(got));
/** The section that each figure stands in. */
const placesOf = ({ html }) => html.split(/<section id="section-\d+">/).slice(1).flatMap((part) => Array(times(part, "<figure ")).fill(seen(/<h[23]>(.*?)<\/h[23]>/.exec(part)[1])));
const hidden = { confirmation: { testResultsShown: false } };

console.log("\nFigures that a script adds\n");
const figure = await pw.plots.spectra(cal, { colorBy: "response" });
{
  // smallReport of ReportTest.m, with a figure of ours in the place of its line.
  const own = await pw.plots.spectra(cal.take([0, 1]));
  const builder = (await pw.report.create("Builder test")).addSection("Text and figure").addFigure(own, { caption: `A <line> & "more"`, width: 50 }).addSection("Numbers", { level: 2 }).addTable([{ a: 1 }], { caption: "T" }).addFigure(figure);
  const first = builder.content();
  own.panels[0].marks[0].y[0] = 7654;
  own.title = "7654";
  const { html, files, figures, tables } = builder.content();
  check("addFigure(): a copy, with its caption as text, its width, and its numbers as a file", html === first.html && !/7654/.test(JSON.stringify(figures[0].figure.title)) && figures[0].figure.panels[0].marks[0].y[0] === cal.X[0] && html.includes('<figure id="figure-1" style="max-width:50%">') && html.includes("<figcaption>A &lt;line&gt; &amp; &quot;more&quot;<br>") && html.includes('<figure id="figure-2" style="max-width:100%">') && Object.keys(files).join() === "report.html,report.json,table-01.csv,figure-01-data.csv,figure-02-data.csv" && tables.join() === "table-01.csv", Object.keys(files).join());
  const [row] = rowsOf(files["figure-01-data.csv"]);
  check("... with 15 digits, the wide part by its places on the axis", row.Sample === "C1" && near([cal.X[0], cal.X[925]], [row["400"], row["2250"]]) && Object.keys(row).length === 927);
  check("a list that the marks and the table share is one still", figures[1].figure.panels[0].marks.find(({ mark }) => mark === "lines").y === figures[1].figure.tables[0].matrix.values);
  same("report.json has them in their sections", JSON.parse(files["report.json"]).Sections.map(({ Figures }) => Figures), [[{ Caption: `A <line> & "more"`, File: "", DataFile: "figure-01-data.csv" }], [{ Caption: "", File: "", DataFile: "figure-02-data.csv" }]]);
  const made = async () => (await pw.report.create("Refused")).addSection("One");
  for (const [what, run, words] of [
    ["a number (builderValidatesInput)", async () => (await made()).addFigure(42), /INVALID_INPUT.*patworks:report:Figure/],
    ["a figure before the first section", async () => (await pw.report.create("a")).addFigure(figure), /patworks:report:NoSection/],
    ["one that is still being made", async () => (await made()).addFigure(pw.plots.spectra(cal)), /patworks:report:Figure.*write await/],
    ["a dataset", async () => (await made()).addFigure(cal), /patworks:report:Figure/],
    ["a list of figures", async () => (await made()).addFigure([figure]), /patworks:report:Figure.*got a list/],
    ["one that holds a function", async () => (await made()).addFigure({ ...figure, info: { run: () => 1 } }), /patworks:report:Figure.*figure\.info\.run is none of these/],
    ["a width of 0", async () => (await made()).addFigure(figure, { width: 0 }), /INVALID_OPTION: width/],
    ["Close, as no window is open", async () => (await made()).addFigure(figure, { close: true }), /INVALID_OPTION/],
  ]) {
    const answer = await refusal(run);
    check(`${what}: refused`, words.test(answer), answer);
  }
}
{
  const small = (await pw.report.create("Small")).addSection("One").addText("a <h2> of a user's").addSection("Last").addText("end").addSection("Below", { level: 2 }).content();
  const before = JSON.stringify(small);
  const more = await pw.report.withFigures(small, [{ figure, caption: "Added", width: 60 }, { figure }]);
  const [head, rest] = more.html.split('<section id="section-figures"><h2>Figures</h2>\n');
  check("withFigures(): a section before the last heading, in the contents too, every other line as it was", rest.split("</section>\n")[1].startsWith('<section id="section-2"><h2>Last</h2>') && head.includes('<li class="pw-level-1"><a href="#section-figures">Figures</a></li>\n<li class="pw-level-1"><a href="#section-2">Last</a></li>') && small.html.split("\n").every((line) => more.html.includes(line)) && more.files["report.html"] === more.html && more.figures.map(({ id, width }) => `${id} ${width}`).join() === "figure-1 60,figure-2 100" && more.files["figure-02-data.csv"].length > 1e5);
  check("... the report that was given stays as it is", JSON.stringify(small) === before);
  const whole = await pw.report.withFigures(small, [{ figure }, { figure }]);
  const twice = await pw.report.withFigures(whole, [{ figure, caption: "One more" }]);
  check("... after figures that are there it counts on", twice.figures.map(({ id }) => id).join() === "figure-1,figure-2,figure-3");
  const blind = await pw.report.withFigures(await pw.report.calibration(fitted, cal, test, { sections: ["summary"], ...hidden }), [{ figure }]);
  check("... in a report that holds results back it says that it cannot tell what they show", seen(blind.html).includes("Whether they show any of them, the report cannot tell.") && !seen(twice.html).includes("cannot tell"));

  const scans = { X: Float64Array.from({ length: 16 }, (_, k) => 1 + 0.1 * Math.sin(k * 3 + (k >> 2))), rows: 8, cols: 2 };
  const precision = await pw.assessSpectralPrecision(scans, { Material: Array(8).fill("m"), Preparation: ["1", "1", "2", "2", "3", "3", "4", "4"] }, { numSimulations: 0 });
  const older = pw.writeSpectralPrecisionReport(precision);
  const drawn = await pw.report.withFigures(older, [{ figure: await pw.plots.spectralPrecision(precision), caption: "By source" }]);
  check("the older writers too: writeSpectralPrecisionReport()", drawn.html.includes('</section>\n<h2>Evidence and settings</h2>') && drawn.files["index.html"] === drawn.html && drawn.figures.length === 1 && times(drawn.html, "<style>") === 2, drawn.html.slice(-400));
  for (const [what, run, words] of [
    ["a report that is still being made", () => pw.report.withFigures(pw.report.calibration(fitted, cal, test), [{ figure }]), /INVALID_INPUT.*write await/],
    ["a builder", async () => pw.report.withFigures(await pw.report.create("a"), [{ figure }]), /give its content\(\)/],
    ["no figures", () => pw.report.withFigures(small, []), /patworks:report:Figure/],
    ["a figure by itself", () => pw.report.withFigures(small, [figure]), /patworks:report:Figure.*a figure by itself/],
    ["another option", () => pw.report.withFigures(small, [{ figure, title: "a" }]), /INVALID_OPTION.*title/],
  ]) {
    const answer = await refusal(run);
    check(`${what}: refused`, words.test(answer), answer);
  }
}
finish();
