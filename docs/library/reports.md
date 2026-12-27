# Reports

## writeMethodPerformanceReport

- Title: Report of a method's performance
- Stage: validate
- Purpose: Writes accuracy, precision and range of a method, with your limits and the verdict, as one page to send, its tables inside it.
- Use it when: You have done assessMethodPerformance, and others must see and check the evidence. The page is one file that loads nothing: a browser shows it without a network, and prints it on A4. It has the tables of the result as links, each a CSV file with all digits, the rows of your study among them, so that a reader can do the sums again; settings.json has the limits and the seed.
- Not when: You want to hide a level or a limit that failed: all of them are in it, and in settings.json. It does not say how the samples were chosen or when the limits were set: write that beside it. There are no pictures in it yet. Whether its links save a table on an iPad was not tried, and a table above 2 MB is not in the page: save those of report.files too. It holds every row of your study, with your own columns: look before you send it.
- Also called: report, validation report, ich q2, html, csv, print, pdf, document, export, record
- Needs: repeats
- Compare with: assessMethodPerformance, writeSpectralPrecisionReport, writePairedModelReport, exportModel
- Evidence: performance_patworks.json#assessments

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| title | The heading of the page | | "Analytical method performance" | the method, the sample and the month |

<!-- expect: outside criterion: [\w ,]+ -->
<!-- expect: method-performance\.html, \d+ kB, with 15 files in it -->
```js
// A made-up study: 3 levels in 3 laboratories, 4 results each; the highest level reads 1.6 too low. Put your own here, see assessMethodPerformance.
const study = [];
[80, 100, 120].forEach((level, l) => ["A", "B", "C"].forEach((lab, m) => [1, 2, 3, 4].forEach((day) => {
  const error = [0.1, 0, -1.6][l] + [0.2, -0.1, -0.1][m] + [-0.15, 0.05, 0.15, -0.05][(day + l + m) % 4];
  study.push({ Reference: level, Result: level + error, Lab: lab, Day: `${lab}${day}` });
})));
const a = await pw.assessMethodPerformance(study, { units: "mg", scope: "intermediate", independentUnit: "Lab", biasLimit: 1, linearityLimit: 0.4 });
const failed = a.criteria.filter((c) => c.status === "outside criterion");
print(`${a.conclusion}: ${failed.map((c) => (Number.isNaN(c.reference) ? c.characteristic : `${c.characteristic} at ${c.reference} mg`)).join(", ") || "none"}`);
const report = await pw.writeMethodPerformanceReport(a, { title: "Content of tablets, March" });
save(report.name, report.html); // one file: open it, print it, or send it
const parts = report["files"]; // the same page and its tables, each by itself
print(`${report.name}, ${Math.round(report.html.length / 1000)} kB, with ${Object.keys(parts).length - 1} files in it`);
print(parts["testedlevels.csv"]);
```

## Report

- Title: A report you put together yourself
- Script name: report.create
- Stage: validate
- Purpose: Puts your own text, tables and numbers together as one page to send, with a CSV file for every table.
- Use it when: What you want to hand over is not one of the ready reports: a comparison of five models, a stability study, the reasons for a choice. Add things in reading order: addSection, addText, addTable (a list of rows), addMetrics (a few numbers as tiles), addKeyValue (names with their values), addNotShown (what is missing, and why). content() gives the page. It is one file that loads nothing, and each table is in it with all its digits, as a link.
- Not when: The report is of a method's performance: the ready one checks more. A report of your own says only what you put in it: say how many samples each error is from, whether they were new to the model, and what you left out. While you keep the test results hidden, nothing here knows it: do not add them yourself. There are no pictures in it yet. If a table is above 2 MB, the page only names it: save it from report.files.
- Also called: report, own report, custom report, builder, html, document, summary, export, text, table, note
- Needs: response
- Compare with: writeMethodPerformanceReport, summarizeWorkflow, exportModel
- Evidence: check_reports.mjs[PATworks' smallReport] the page, its files and report.json against what PATworks' own test looks for

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| subtitle | A muted line under the heading | | none | the data and the question |
| author | Your name, in front of the time | | none | who answers questions about it |

<!-- expect: components \d+: RMSECV \d+(\.\d+)?(e[+-]?\d+)? -->
<!-- expect: report\.html, \d+ kB, with 1 table -->
```js
// Two sizes of one model, compared by cross-validation, as a page to send.
const rows = [];
for (const components of [1, 2]) {
  const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components })), cal, folds);
  rows.push({ Components: components, Samples: cal.rows, RMSECV: cv.rmse });
}
const best = rows.reduce((a, b) => (b.RMSECV < a.RMSECV ? b : a));
const mine = await pw.report.create(`One component or two for ${cal.name}?`, { subtitle: "PLS after SNV, cross-validated" });
mine
  .addSection("Result")
  .addText(["RMSECV is the error on samples that were left out. The smaller of two is a little too good.", "", "- The test set was **not** used."])
  .addMetrics({ Components: best.Components, RMSECV: best.RMSECV }, { caption: "The smaller error" })
  .addTable(rows, { caption: `Error per number of components${cal.responseUnit ? ` (${cal.responseUnit})` : ""}` })
  .addKeyValue(["Data", "Samples from"], [cal.name, whole ? "whole batches left out" : "samples left out one by one or in folds"])
  .addNotShown("Curve of the error", "pictures are not drawn yet");
const page = mine.content();
save(page.name, page.html);
for (const row of rows) print(`components ${row.Components}: RMSECV ${row.RMSECV.toPrecision(3)}`);
print(`${page.name}, ${Math.round(page.html.length / 1000)} kB, with ${page.tables.length} table`);
```

## calibration

- Title: Report of a calibration
- Stage: validate
- Purpose: Writes the errors of a fitted model, the checks that raise a flag, its steps and where the data come from, as one page to hand over.
- Use it when: A model is chosen and others must judge it. Give the calibration samples it was fitted on, a test set it never saw, and its cross-validation. The page says whether batches were divided between training and test, whether more test samples lie outside T² or Q than chance explains, and whether the slope differs from 1. Nothing is refitted. A script can read the same in report.checks.
- Not when: You are still choosing: every look at the test errors makes them less honest. While the page hides them, a report made in the Script cell holds them back, and those of any test set that it does not know: for other samples say confirmation: false. No flag does not mean that the model is good enough: that depends on your use. Pictures, outlier maps, coefficients and searches are not in it yet, and the page says so.
- Also called: report, calibration report, model report, validation, rmsep, html, print, pdf, document, evidence, hand over
- Needs: response
- Compare with: Report, crossValidate, exportModel, regressionStatistics
- Evidence: check_reports.mjs[beer: every error, its RPD] every number of the page against NumPy and SciPy

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| crossValidation | The result of crossValidate, nestedValidate or a search on the same samples in the same order. Without it there is no RMSECV | | none | that of the model you report |
| response | Which response the report is of, where the data have several: its name, or its place from 0 | | 0 | the name |
| units | The unit of the response, instead of that of the data | | none | leave out |
| groupColumn | The column about the samples that says which belong together. Without it: the batches of the data, a column Batch, BatchID or Group, or repeated entries of SampleID | | none | leave out |
| confirmation | Whether the test results may be shown, and the log of looks at them: { testResultsShown, exposures }, as in a recipe. With testResultsShown: false they are held back. Without it the log of the page counts, in the Script cell; false: these are other samples | | none | leave out |
| title | The heading. Without it, Calibration report: and the response | | none | leave out |
| author | Your name, in front of the time | | none | who answers questions about it |
| notes | A text, or a list of its lines, under the checks | | none | what you tried and left out |
| sections | Which parts, of "summary", "data", "pipeline", "performance", "provenance" | | none | leave out |

<!-- expect: (calibration-report\.html: RMSEP \d|too few samples) -->
```js
// Every third batch, or sample, is set apart to test the model; the others make it.
const unit = whole ? cal.groups : cal.ids;
const apart = new Set([...new Set(unit)].filter((_, i) => i % 3 === 1));
const rows = (tested) => unit.flatMap((name, i) => (apart.has(name) === tested ? [i] : []));
if (rows(false).length < 6) print("too few samples to set some apart");
else {
  const [mine, test] = [cal.take(rows(false)), cal.take(rows(true))];
  const model = pw.pipeline(pw.snv(), pw.pls({ components: 2 }));
  const batches = whole && new Set(mine.groups).size > 2;
  const cv = whole && !batches ? undefined : await pw.crossValidate(model, mine, batches ? { method: "groups" } : { folds: 3 });
  const report = await pw.report.calibration(await model.fit(mine), mine, test, { crossValidation: cv, notes: "Two components, not compared with other numbers." });
  save(report.name, report.html); // one file: open it, print it, or send it
  const rmsep = report.metrics.find((row) => row.metric === "RMSEP");
  print(`${report.name}: RMSEP ${rmsep.rmse.toPrecision(3)} on ${rmsep.n} samples`);
  for (const { sentence } of report.checks.filter((c) => c.flagged)) print(`Flag: ${sentence}`);
}
```
