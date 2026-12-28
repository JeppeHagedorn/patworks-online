# Reports

## writeMethodPerformanceReport

- Title: Report of a method's performance
- Stage: validate
- Purpose: Writes accuracy, precision and range of a method, with your limits and the verdict, as one page to send, with pictures, its tables inside it.
- Use it when: You have done assessMethodPerformance, and others must see and check the evidence. The page is one file that loads nothing: a browser shows it without a network, and prints it on A4. For each condition a picture shows the error at every level and the precision (plots.methodPerformance). It has the tables of the result as links, each a CSV file with all digits, the rows of your study among them, so that a reader can do the sums again; settings.json has the limits and the seed.
- Not when: You want to hide a level or a limit that failed: all of them are in it, and in settings.json. It does not say how the samples were chosen or when the limits were set: write that beside it. report.html saved as text has no pictures. Whether its links save a table on an iPad was not tried, and a table above 2 MB is not in the page: save those of report.files too. It holds every row of your study, with your own columns: look before you send it.
- Also called: report, validation report, ich q2, html, csv, print, pdf, document, export, record
- Needs: repeats
- Compare with: assessMethodPerformance, writeSpectralPrecisionReport, writePairedModelReport, exportModel
- Evidence: performance_patworks.json#assessments

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| title | The heading of the page | | "Analytical method performance" | the method, the sample and the month |
| includePlots | Whether the pictures are in it | | true | true |

<!-- expect: outside criterion: [\w ,]+ -->
<!-- expect: method-performance\.html, \d+ kB, with 14 tables in it -->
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
save(report.name, report); // one file with its picture: open it, print it, or send it
const parts = report["files"]; // the same page and its tables, each by itself
print(`${report.name}, ${Math.round(report.html.length / 1000)} kB, with ${report["tables"].length} tables in it`);
print(parts["testedlevels.csv"]);
```

## Report

- Title: A report you put together yourself
- Script name: report.create
- Stage: validate
- Purpose: Puts your own text, tables, figures and numbers together as one page to send, with a CSV file for every table and figure.
- Use it when: What you want to hand over is not one of the ready reports: a comparison of five models, a stability study, the reasons for a choice. In reading order: addSection, addText, addTable (a list of rows), addMetrics (a few numbers as tiles), addKeyValue (names with their values), addFigure (one of pw.plots, with caption and width), addNotShown (what is missing, and why). Save what content() gives, not its html: then the page puts the pictures in. report.withFigures(report, [{ figure, caption }]) adds figures to a finished report.
- Not when: The report is of a method's performance: the ready one checks more. A report of your own says only what you put in it: say how many samples each error is from, whether they were new to the model, and what you left out. While you keep the test results hidden, nothing here knows it: do not add them yourself, in a figure neither. If a table is above 2 MB, the page only names it: save it from report.files.
- Also called: report, own report, custom report, builder, picture, figure in a report, png, html, document, summary, export, text, table, note
- Needs: response
- Compare with: writeMethodPerformanceReport, summarizeWorkflow, exportModel
- Evidence: check_reports.mjs[PATworks' smallReport] the page, its files and report.json against what PATworks' own test looks for; check_report_figures.mjs[addFigure(): a copy] its figures

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| subtitle | A muted line under the heading | | none | the data and the question |
| author | Your name, in front of the time | | none | who answers questions about it |

<!-- expect: components \d+: RMSECV \d+(\.\d+)?(e[+-]?\d+)? -->
<!-- expect: report\.html, \d+ kB, with 1 table and 1 figure -->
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
  .addFigure(await pw.plots.spectra(cal), { caption: "The spectra", width: 80 })
  .addNotShown("The test set", "it is kept for the model that is chosen in the end");
const page = mine.content();
save(page.name, page); // the report itself, so that the picture is in the file
for (const row of rows) print(`components ${row.Components}: RMSECV ${row.RMSECV.toPrecision(3)}`);
print(`${page.name}, ${Math.round(page.html.length / 1000)} kB, with ${page.tables.length} table and ${page.figures.length} figure`);
```

## calibration

- Title: Report of a calibration
- Stage: validate
- Purpose: Writes the errors of a fitted model, the checks that raise a flag, its steps and where the data come from, as one page to hand over.
- Use it when: A model is chosen and others must judge it. Give the calibration samples it was fitted on, a test set it never saw, and its cross-validation. The page says whether batches were divided between training and test, whether more test samples lie outside T² or Q than chance explains, and whether the slope differs from 1. It shows the spectra, unusual samples and the wavelengths the model goes by; with search how it was chosen, with bootstrap how steady it is. Save the report itself, not its html, and its pictures are in the file. A script can read report.checks.
- Not when: You are still choosing: every look at the test errors makes them less honest. While the page hides them, a report made in the Script cell holds them back, and those of any test set that it does not know: for other samples say confirmation: false. No flag does not mean that the model is good enough: that depends on your use. The file has the names and results of your samples: look before you send it.
- Also called: report, calibration report, model report, validation, rmsep, html, print, pdf, document, evidence, hand over
- Needs: response
- Compare with: Report, crossValidate, exportModel, regressionStatistics
- Evidence: check_reports.mjs[beer: every error, its RPD] every number of the page against NumPy and SciPy; check_reports.mjs[beer: regression vector, VIP, its regions] the sections beyond the errors against NumPy; check_report_figures.mjs[the numbers of the figures are those of the tables] its figures

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| crossValidation | The result of crossValidate, nestedValidate or a search on the same samples in the same order. Without it there is no RMSECV | | none | that of the model you report |
| search | The result of plsPathSearch, gridSearch, randomSearch, screenPLS or an interval search on the same samples: the section Model selection. One given as crossValidation is shown too. While test results are held back it must have kept its model (refit), or a score by which it can be told | | none | the search that chose the model |
| bootstrap | The result of bootstrapPLS on the same samples: the section Uncertainty, with an interval for every variable | | none | leave out |
| response | Which response the report is of, where the data have several: its name, or its place from 0 | | 0 | the name |
| units | The unit of the response, instead of that of the data | | none | leave out |
| groupColumn | The column about the samples that says which belong together. Without it: the batches of the data, a column Batch, BatchID or Group, or repeated entries of SampleID | | none | leave out |
| confirmation | Whether the test results may be shown, and the log of looks at them: { testResultsShown, exposures }, as in a recipe. With testResultsShown: false they are held back. Without it the log of the page counts, in the Script cell; false: these are other samples | | none | leave out |
| title | The heading. Without it, Calibration report: and the response | | none | leave out |
| author | Your name, in front of the time | | none | who answers questions about it |
| notes | A text, or a list of its lines, under the checks | | none | what you tried and left out |
| sections | Which parts, of "summary", "data", "pipeline", "preprocessing", "selection", "performance", "diagnostics", "interpretation", "uncertainty", "provenance" | | none | leave out |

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
  save(report.name, report); // one file with its pictures: open it, print it, or send it
  const rmsep = report.metrics.find((row) => row.metric === "RMSEP");
  print(`${report.name}: RMSEP ${rmsep.rmse.toPrecision(3)} on ${rmsep.n} samples`);
  for (const { sentence } of report.checks.filter((c) => c.flagged)) print(`Flag: ${sentence}`);
}
```

## writeModelReport

- Title: Record of a finished PLS model
- Stage: validate
- Purpose: Writes the errors of a fitted PLS model, its coefficients and a description with a fingerprint, as one short page with two pictures and as files.
- Use it when: A PLS model goes into an archive or to someone who must recognise it later. The file model-description.json holds its means, scales, coefficients, rotations and settings; its SHA-256 is on the page, so that a changed number shows. Give provenance in your own words: where the spectra are from, how the test set was chosen. The pictures are the predictions and the inner relation of each component. With crossValidation the evidence of every fold comes along as files.
- Not when: Others must judge the model: calibration has the checks, the limits, every sample and any kind of model. This one takes pls() alone and needs a reference value for every sample. The description is no copy that can be opened: save a recipe for that. The errors on the calibration samples are too small, and no flag on the page says whether the model is good enough.
- Also called: report, model report, pls report, model description, archive, record, fingerprint, sha256, hash, coefficients, export, html, json
- Needs: response
- Compare with: calibration, writeValidationReport, exportModel, recipe
- Evidence: check_reports.mjs[beer: RMSE, bias, SEP, Syx] the errors against NumPy, and the description against the predictions of the model

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| title | The heading of the page | | "PLS model validation" | what the model is for |
| provenance | Where the data are from and how they were divided, as an object with names and values of your own: texts, numbers, lists and plain objects | | none | Source, Split |
| crossValidation | The result of crossValidate, nestedValidate or a search on the same samples: adds the files of writeValidationReport | | none | that of this model |
| confirmation | As in calibration: whether the test results may be shown, and the log of looks at them, which the page prints | | none | leave out |
| groups | With crossValidation: which samples belong together | | none | leave out |
| specimenIds | With crossValidation: the physical specimen of each scan | | none | leave out |
| conditions | With crossValidation: the condition of each scan; needs specimenIds | | none | leave out |
| batches | With crossValidation: the batch of each sample | | none | leave out |
| splits | With crossValidation: what makeSplits gave for it | | none | leave out |
| maxPlotComponents | Of how many components the picture shows the inner relation, 1 to 12 | | 6 | 6 |
| includeValidationPlots | With crossValidation: puts the pictures of writeValidationReport into its page, which report.validation has, to be saved by itself | | false | leave out |

<!-- expect: model-report\.html: RMSEC \d.*, fingerprint ([0-9a-f]{12}|not available) -->
```js
// A PLS model with one component after SNV, fitted on all calibration samples, and its cross-validation, for the archive.
const recipe = pw.pipeline(pw.snv(), pw.pls({ components: 1 }));
const crossValidation = await pw.crossValidate(recipe, cal, folds);
const provenance = { Source: cal.name, Split: "no test set was used" };
const report = await pw.writeModelReport(await recipe.fit(cal), cal, null, { title: `PLS for ${cal.name}`, provenance, crossValidation, ...(whole ? { groups: cal.groups } : {}) });
save(report.name, report); // the page with its two pictures
save("model-description.json", report.files["model-description.json"]); // the file that the fingerprint is of
const { ModelDescriptionSHA256: sum } = JSON.parse(report.files["report.json"]);
print(`${report.name}: RMSEC ${report.metrics[0].RMSE.toPrecision(3)} on ${report.metrics[0].N} samples, fingerprint ${sum ? sum.slice(0, 12) : "not available"}`);
```

## writeValidationReport

- Title: Report of a cross-validation
- Stage: validate
- Purpose: Writes who was in which fold, every prediction of a left-out sample and the score of every fold, as one page, with pictures if you ask for them, and as tables (CSV).
- Use it when: Others must be able to check a cross-validation, or do its sums again. It takes what crossValidate, nestedValidate or a search gives, with the dataset it was made with, and refits nothing. The page counts the samples that were never tested and those tested more than once. Of a nested validation it shows what each outer fold chose. With specimenIds, batches or conditions it adds errors per specimen, batch and condition, and flags folds that hold scans of one specimen in training and test.
- Not when: You want to hand over a model: calibration shows its test set, limits and steps too. The best score of a search is a little too good, and a list of every fold does not mend that. It holds the names and reference values of all samples: look before you send it. While the page hides test results, a run with these samples in it is refused.
- Also called: report, validation report, cross-validation report, folds, fold membership, split, samples per fold, evidence, audit, csv, html, export, record
- Needs: response
- Compare with: crossValidate, nestedValidate, calibration, regressionStatistics, writePairedModelReport
- Evidence: check_reports.mjs[PATworks' repeatedTestsAndUnusedRowsSurviveCSV] the rows and counts that PATworks' own test states

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| title | The heading of the page | | "Cross-validation evidence" | the model and the question |
| groups | Which samples belong together: a label per sample, or the name of a column. Without it the batches of the data, if it has them. For a run that left out whole batches it must name the same ones | | none | leave out |
| specimenIds | The physical specimen of each scan, as a label per sample, the name of a column, or true for the groups of the data: adds errors of the means of the specimens and the scatter within them | | none | "SampleID" |
| conditions | The condition under which each scan was taken; needs specimenIds | | none | leave out |
| batches | The batch of each sample: adds errors per batch | | none | leave out |
| splits | What makeSplits gave for this run: names the repeat of each fold | | none | leave out |
| includePlots | Puts in a map of who was in which fold and, of numbers, the residuals of the left-out samples, with the errors per scan as a table | | false | true |
| confirmation | As in calibration: false says that samples with IDs of hidden test samples are others | | none | leave out |

<!-- expect: validation\.html: \d+ folds, \d+ predictions of left-out samples, RMSE \d -->
```js
// A cross-validation with the folds of the page: every prediction and who was in which fold.
const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 1 })), cal, folds);
const report = await pw.writeValidationReport(cv, cal, { includePlots: true, ...(whole ? { groups: cal.groups, batches: cal.groups } : {}) });
save(report.name, report); // one page with its pictures, and every table inside it as a link
save("predictions.csv", report.files["predictions.csv"]); // or one table by itself
const { Folds, TestAppearances, PooledScore } = JSON.parse(report.files["validation.json"]);
print(`${report.name}: ${Folds} folds, ${TestAppearances} predictions of left-out samples, RMSE ${PooledScore.toPrecision(3)}`);
print(report.files["fold-scores.csv"]);
```

## classification

- Title: Report of a classification
- Stage: validate
- Purpose: Writes how many samples a fitted classifier puts in the right class, which classes it confuses and which samples are wrong, as one page to hand over.
- Use it when: A classifier is chosen and others must judge it. Give the calibration samples with their true classes, a test set it never saw, and its cross-validation. The page has a confusion matrix per set, spectra and scores by class, sensitivity, specificity and precision per class, and every wrong sample by name. It flags a class that is never found, one that the test set lacks and one that the model does not know, and folds that divide batches. A test set without classes is predicted and counted. A script can read report.checks and report.confusion.
- Not when: You are still choosing: every look at the test results makes them less honest. While the page hides them, a report made in the Script cell holds them back, and those of any test set that it does not know: for other samples say confirmation: false. One accuracy says little when a class is rare: read the sensitivity of each class. How common the classes are in your test set decides the precision. Its figure of the distances has the first two classes, the table all. Save the report itself, not its html, or its pictures are missing.
- Also called: report, classification report, confusion matrix, accuracy, sensitivity, specificity, misclassified, html, print, pdf, evidence, hand over
- Needs: classes
- Compare with: calibration, classificationReport, PLSDA, Report
- Evidence: check_reports.mjs[a test set of one class: the others have no sensitivity] what PATworks' own test states

| Option | What it does | Unit | Default | Start with |
| --- | --- | --- | --- | --- |
| crossValidation | The result of crossValidate on the same samples in the same order. Without it there is no cross-validated accuracy | | none | that of the model you report |
| groupColumn | The column about the samples that says which belong together. Without it: the batches of the data, a column Batch, BatchID or Group, or repeated entries of SampleID | | none | leave out |
| confirmation | Whether the test results may be shown, and the log of looks at them: { testResultsShown, exposures }, as in a recipe. With testResultsShown: false they are held back. Without it the log of the page counts, in the Script cell; false: these are other samples | | none | leave out |
| title | The heading of the page | | "Classification report" | the question that the classes answer |
| author | Your name, in front of the time | | none | who answers questions about it |
| notes | A text, or a list of its lines, under the checks | | none | what you tried and left out |
| sections | Which parts, of "summary", "data", "performance", "distances", "scores", "misclassified", "provenance" | | none | leave out |

<!-- expect: (classification-report\.html: \d+ of \d+ test samples right|too few samples or classes) -->
```js
// Every third batch, or sample, is set apart to test the model; the others make it.
const unit = whole ? cal.groups : cal.ids;
const apart = new Set([...new Set(unit)].filter((_, i) => i % 3 === 1));
const rows = (tested) => unit.flatMap((name, i) => (apart.has(name) === tested ? [i] : []));
const learnt = new Set(rows(false).map((i) => cal.classes[i]));
const missing = [...new Set(cal.classes)].filter((name) => !learnt.has(name));
if (rows(false).length < 4 || !apart.size || learnt.size < 2) print("too few samples or classes to set some apart");
else {
  if (missing.length) print(`Not in the training set, so never found: ${missing.join(", ")}`);
  const [mine, test] = [cal.take(rows(false)), cal.take(rows(true))];
  const model = await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(mine);
  const report = await pw.report.classification(model, mine, test, { notes: "Two components, not compared with other numbers." });
  save(report.name, report); // one file with its pictures: open it, print it, or send it
  const { correct, n } = report.metrics.find((row) => row.set === "test");
  print(`${report.name}: ${correct} of ${n} test samples right`);
  for (const { sentence } of report.checks.filter((c) => c.flagged)) print(`Flag: ${sentence}`);
}
```
